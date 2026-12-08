"""배포 워크플로가 실패하면 실패 정보를 모아 클러스터 안의 트리아지 봇(POST /deploy-failures)에 보낸다.

deploy-baseline.yml의 report-failure job(self-hosted runner)에서 실행한다. 표준 라이브러리 + kubectl만 쓴다.

1. GitHub API로 이번 실행(attempt)의 실패한 job/step과 로그 발췌(첫 ##[error] 앞부분)를 가져온다.
2. deploy job이 롤백 전에 보관한 클러스터 상태(collect-cluster.sh → Secret)를 읽고 지운다.
3. kubectl exec로 봇 Pod 안의 localhost:8080에 보낸다 (NetworkPolicy를 넓히지 않고, API 키도 CI에 두지 않는다).
4. 봇에 보내지 못하거나 일일 상한 등으로 분석이 건너뛰어지면, 분석 없이 짧은 실패 알림을 Discord에 직접 보낸다
   (webhook은 alertmanager-discord Secret에서 읽는다). 배포 실패가 조용히 묻히지 않게 하는 것이 목적이다.

환경변수: GITHUB_REPOSITORY, GITHUB_RUN_ID, GITHUB_RUN_ATTEMPT, GITHUB_SHA, GITHUB_REF_NAME, GITHUB_ACTOR,
         GITHUB_TOKEN(actions: read), NEEDS_JSON(toJSON(needs)), COMMIT_MESSAGE, CONTEXT_SECRET,
         MON_NAMESPACE(기본 monitoring), DRY_RUN(true면 보내지 않고 출력만)
"""
import base64
import json
import os
import re
import subprocess
import sys
import urllib.error
import urllib.request

API_TIMEOUT = 20
MAX_LOG_BYTES = 5 * 1024 * 1024
EXCERPT_BEFORE = 50          # 첫 ##[error] 앞에서 가져올 줄 수
EXCERPT_LIMIT = 6000
MAX_FAILED_JOBS = 4
CONTEXT_LABEL = "app.kubernetes.io/name=deploy-failure-context"
USER_AGENT = "deploy-failure-report (Realtime-Auction-Service)"
# 봇 Pod 안에서 실행: stdin의 JSON을 localhost의 봇에 그대로 보내고 응답을 출력한다
SEND_IN_POD = ("import sys,urllib.request as u;"
               "r=u.urlopen(u.Request('http://127.0.0.1:8080/deploy-failures',data=sys.stdin.buffer.read(),"
               "headers={'Content-Type':'application/json'}),timeout=15);sys.stdout.write(r.read().decode())")
# 분석이 예약된 경우와, 같은 실행을 이미 보고한 경우는 직접 알리지 않는다
BOT_OK = {"queued", "skipped_cooldown"}

_TIMESTAMP = re.compile(r"^﻿?\d{4}-\d\d-\d\dT[\d:.]+Z ?")
_ANSI = re.compile(r"\x1b\[[0-9;]*[A-Za-z]")


# --- GitHub ---------------------------------------------------------------
def _github(path: str, token: str, raw: bool = False):
    api = os.environ.get("GITHUB_API_URL", "https://api.github.com").rstrip("/")
    request = urllib.request.Request(api + path, headers={
        "Accept": "application/vnd.github+json", "User-Agent": USER_AGENT, "X-GitHub-Api-Version": "2022-11-28"})
    # 로그 다운로드는 외부 저장소 URL로 리다이렉트된다 - 토큰이 따라가지 않게 unredirected 헤더로 넣는다
    request.add_unredirected_header("Authorization", f"Bearer {token}")
    with urllib.request.urlopen(request, timeout=API_TIMEOUT) as response:
        body = response.read(MAX_LOG_BYTES)
    return body.decode("utf-8", "replace") if raw else json.loads(body)


def log_excerpt(text: str) -> str:
    """job 로그에서 실패 지점 주변만 남긴다: 첫 ##[error] 앞 EXCERPT_BEFORE줄 + 이후의 ##[error] 줄들."""
    lines = []
    for line in text.splitlines():
        line = _ANSI.sub("", _TIMESTAMP.sub("", line)).rstrip()
        if not line or line == "##[endgroup]":
            continue
        if lines and lines[-1] == line:          # rollout 대기 메시지 같은 반복 줄은 한 번만
            continue
        lines.append(line)
    errors = [i for i, line in enumerate(lines) if line.startswith("##[error]")]
    if not errors:
        excerpt = lines[-EXCERPT_BEFORE:]
    else:
        first = errors[0]
        excerpt = lines[max(0, first - EXCERPT_BEFORE):first + 1]
        later = [lines[i] for i in errors[1:]]
        if later:
            excerpt += ["..."] + list(dict.fromkeys(later))[:8]
    text = "\n".join(excerpt)
    return text if len(text) <= EXCERPT_LIMIT else "…" + text[-EXCERPT_LIMIT:]


def failed_jobs(repository: str, run_id: str, attempt: str, token: str) -> list[dict]:
    data = _github(f"/repos/{repository}/actions/runs/{run_id}/attempts/{attempt}/jobs?per_page=100", token)
    jobs = []
    for job in data.get("jobs", []):
        if job.get("conclusion") != "failure":
            continue
        steps = [s.get("name", "?") for s in job.get("steps", []) if s.get("conclusion") == "failure"]
        try:
            excerpt = log_excerpt(_github(f"/repos/{repository}/actions/jobs/{job['id']}/logs", token, raw=True))
        except (urllib.error.URLError, TimeoutError, OSError) as exc:
            excerpt = f"(로그를 가져오지 못함: {type(exc).__name__})"
        jobs.append({"name": job.get("name", "?"), "result": "failure", "failed_steps": steps, "log_excerpt": excerpt})
        if len(jobs) >= MAX_FAILED_JOBS:
            break
    return jobs


def jobs_from_needs(needs: dict) -> list[dict]:
    """GitHub API를 못 쓸 때: needs 결과만으로 실패한 job 이름을 만든다."""
    return [{"name": name, "result": info.get("result", ""), "failed_steps": [], "log_excerpt": ""}
            for name, info in needs.items() if info.get("result") == "failure"]


# --- kubectl --------------------------------------------------------------
def _kubectl(*args: str, stdin: bytes | None = None, timeout: int = 60) -> str:
    result = subprocess.run(["kubectl", *args], input=stdin, capture_output=True, timeout=timeout)
    if result.returncode != 0:
        raise RuntimeError(result.stderr.decode("utf-8", "replace").strip()[-300:] or f"exit {result.returncode}")
    return result.stdout.decode("utf-8", "replace")


CONTEXT_TITLES = {"pods.txt": "Pod 상태 (롤백 전)", "events.txt": "Warning 이벤트 (롤백 전)",
                  "workloads.txt": "Deployment/StatefulSet (롤백 전)"}


def context_sections(secret_data: dict) -> list[dict]:
    """collect-cluster.sh가 만든 Secret data → [{title, text}], 중요한 것부터."""
    files = {name: base64.b64decode(value).decode("utf-8", "replace") for name, value in secret_data.items()}
    order = ["pods.txt", "events.txt"] + sorted(n for n in files if n.startswith("pod-")) + ["workloads.txt"]
    sections = []
    for name in order:
        if files.get(name, "").strip():
            title = CONTEXT_TITLES.get(name) or f"Ready가 아닌 Pod: {name.removeprefix('pod-').removesuffix('.txt')}"
            sections.append({"title": title, "text": files[name]})
    return sections


def read_context(namespace: str, secret: str) -> list[dict]:
    try:
        data = json.loads(_kubectl("-n", namespace, "get", "secret", secret, "-o", "json")).get("data") or {}
    except Exception as exc:     # build 단계 실패 등으로 수집하지 않았으면 없다
        print(f"롤백 전 클러스터 상태 없음: {exc}")
        return []
    finally:
        try:
            _kubectl("-n", namespace, "delete", "secret", "-l", CONTEXT_LABEL, "--ignore-not-found")
        except Exception as exc:
            print(f"::warning::보관한 클러스터 상태 Secret을 지우지 못했습니다: {exc}")
    return context_sections(data)


def send_to_bot(namespace: str, payload: dict) -> str:
    out = _kubectl("-n", namespace, "exec", "-i", "deploy/triage-bot", "--", "python", "-c", SEND_IN_POD,
                   stdin=json.dumps(payload, ensure_ascii=False).encode("utf-8"))
    return json.loads(out).get("result", "unknown")


# --- Discord 직접 알림 (봇에 못 보냈을 때) -----------------------------------
def fallback_message(payload: dict, reason: str) -> dict:
    run_url = (f"https://github.com/{payload['repository']}/actions/runs/{payload['run_id']}"
               f"/attempts/{payload['run_attempt']}")
    steps = [f"{j['name']} › {s}" for j in payload["jobs"] for s in j["failed_steps"]] or \
            [j["name"] for j in payload["jobs"]] or ["?"]
    lines = [f"트리아지 봇이 분석하지 못해 자동 분석 없이 알립니다 ({reason}).", "",
             "• 실패: " + ", ".join(steps), f"• 자동 롤백: {payload.get('rollback') or '-'}", "",
             f"🔗 [GitHub Actions 실행 로그]({run_url})",
             f"📘 [DeployFailed Runbook](https://github.com/{payload['repository']}/blob/{payload['sha']}"
             "/docs/runbooks/DeployFailed.md)"]
    excerpt = next((j["log_excerpt"] for j in payload["jobs"] if j["log_excerpt"]), "")
    if excerpt:
        lines += ["", "**로그 끝부분**", "```", excerpt[-1200:].replace("```", "'''"), "```"]
    title = f"🚨 배포 실패: {payload['sha'][:7]} {payload.get('commit_title', '')}".rstrip()
    return {"username": "triage-bot", "allowed_mentions": {"parse": []},
            "embeds": [{"title": title[:256], "description": "\n".join(lines)[:4000], "color": 0xED4245,
                        "footer": {"text": "deploy-baseline · report-failure"}}]}


def post_discord(namespace: str, message: dict) -> None:
    encoded = _kubectl("-n", namespace, "get", "secret", "alertmanager-discord",
                       "-o", "jsonpath={.data.discord-webhook-url}")
    url = base64.b64decode(encoded).decode().strip()
    request = urllib.request.Request(url, data=json.dumps(message, ensure_ascii=False).encode("utf-8"),
                                     method="POST", headers={"Content-Type": "application/json",
                                                             "User-Agent": USER_AGENT})
    try:
        with urllib.request.urlopen(request, timeout=API_TIMEOUT):
            pass
    except urllib.error.HTTPError as exc:      # URL이 에러 메시지에 남지 않게 상태 코드만
        raise RuntimeError(f"Discord 응답 {exc.code}") from None
    except urllib.error.URLError as exc:
        raise RuntimeError(f"Discord 연결 실패: {type(exc.reason).__name__}") from None


# --- main -----------------------------------------------------------------
def build_payload(env: dict, needs: dict, jobs: list[dict], context: list[dict]) -> dict:
    deploy = needs.get("deploy") or {}
    rollback = (deploy.get("outputs") or {}).get("rollback") or ""
    if not rollback and deploy.get("result") in ("skipped", "success"):
        rollback = "skipped"
    message = (env.get("COMMIT_MESSAGE") or "").strip()
    return {
        "repository": env["GITHUB_REPOSITORY"],
        "run_id": env["GITHUB_RUN_ID"],
        "run_attempt": env.get("GITHUB_RUN_ATTEMPT", "1"),
        "sha": env["GITHUB_SHA"],
        "ref": env.get("GITHUB_REF_NAME", ""),
        "actor": env.get("GITHUB_ACTOR", ""),
        "commit_title": message.splitlines()[0][:150] if message else "",
        "rollback": rollback,
        "jobs": jobs,
        "context": context,
    }


def _summary(text: str) -> None:
    path = os.environ.get("GITHUB_STEP_SUMMARY")
    if path:
        with open(path, "a", encoding="utf-8") as f:
            f.write(text + "\n")


def main() -> int:
    env = dict(os.environ)
    needs = json.loads(env.get("NEEDS_JSON") or "{}")
    namespace = env.get("MON_NAMESPACE", "monitoring")
    dry_run = env.get("DRY_RUN", "").lower() in {"1", "true", "yes"}

    try:
        jobs = failed_jobs(env["GITHUB_REPOSITORY"], env["GITHUB_RUN_ID"],
                           env.get("GITHUB_RUN_ATTEMPT", "1"), env.get("GITHUB_TOKEN", ""))
    except Exception as exc:
        print(f"::warning::GitHub API로 실패 job을 조회하지 못했습니다 ({type(exc).__name__}: {exc}). needs 결과만 보냅니다")
        jobs = []
    jobs = jobs or jobs_from_needs(needs)
    context = read_context(namespace, env["CONTEXT_SECRET"]) if env.get("CONTEXT_SECRET") else []
    payload = build_payload(env, needs, jobs, context)
    print(f"실패 job: {[(j['name'], j['failed_steps']) for j in jobs]}, 롤백: {payload['rollback'] or '-'}, "
          f"클러스터 상태 {len(context)}개")

    if dry_run:
        print(json.dumps(payload, ensure_ascii=False, indent=2))
        return 0

    try:
        result = send_to_bot(namespace, payload)
        reason = f"봇 응답: {result}"
    except Exception as exc:
        result, reason = "error", f"봇에 보내지 못함: {exc}"[:300]
    print(reason)
    if result in BOT_OK:
        _summary(f"### 배포 실패 보고\n트리아지 봇에 보냈습니다 (`{result}`). 분석 결과는 Discord에 게시됩니다.")
        return 0

    print(f"::warning::{reason} - Discord에 직접 알립니다")
    try:
        post_discord(namespace, fallback_message(payload, reason[:150]))
    except Exception as exc:
        print(f"::error::Discord 직접 알림도 실패했습니다: {exc}")
        _summary(f"### 배포 실패 보고\n⚠️ 트리아지 봇과 Discord 모두에 알리지 못했습니다 ({reason}).")
        return 1
    _summary(f"### 배포 실패 보고\n트리아지 봇 분석 없이 Discord에 직접 알렸습니다 ({reason}).")
    return 0


if __name__ == "__main__":
    sys.exit(main())
