"""Discord webhook으로 분석 결과를 게시한다.

- webhook URL은 매번 파일에서 읽는다 (Secret을 바꾸면 재시작 없이 반영).
- 멘션(@everyone 등)은 allowed_mentions로 막는다 - 알람/로그 내용이 메시지에 섞이기 때문.
- 429(rate limit)와 5xx는 몇 번 재시도한다.
"""
import json
import logging
import time
import urllib.error
import urllib.request
from pathlib import Path

from .alerts import Job
from .analyzer import Analysis

log = logging.getLogger(__name__)

DESCRIPTION_LIMIT = 4000     # Discord embed description 최대 4096자
TITLE_LIMIT = 256           # Discord embed title 최대 256자
COLOR = {"ok": 0xF0B232, "disabled": 0x5865F2, "failed": 0x99AAB5}
USER_AGENT = "triage-bot (Realtime-Auction-Service)"


class DiscordError(RuntimeError):
    pass


CONFIDENCE = {"high": "높음", "medium": "보통", "low": "낮음"}


def claude_lines(analysis: Analysis) -> list[str]:
    finding = analysis.claude.finding
    lines = [f"**판단** {finding.summary}",
             f"**추정 원인** (확신도 {CONFIDENCE.get(finding.confidence, finding.confidence)}) {finding.likely_cause}"]
    for title, items in (("근거", finding.evidence), ("권장 조치 (Runbook)", finding.actions),
                         ("사람이 확인할 것", finding.human_checks)):
        if items:
            lines += ["", f"**{title}**"] + [f"• {item}" for item in items]
    return lines


def footer(job_id: str, analysis: Analysis) -> str:
    text = f"triage-bot · job {job_id}"
    result = analysis.claude
    if result:
        text += (f" · {result.model} · 도구 {result.tool_calls}회 · {result.seconds:.0f}초"
                 " · AI 분석이므로 조치 전에 확인하세요")
    return text


def code_block(heading: str, text: str) -> list[str]:
    # 결과 안에 ``` 가 있으면 코드 블록이 깨지므로 바꾼다
    return ["", heading, "```", text.replace("```", "'''"), "```"]


def embed_message(title: str, lines: list[str], color: int, footer_text: str) -> dict:
    """Discord webhook 메시지. 길이 제한에 맞춰 자르고, 멘션(@everyone 등)은 막는다."""
    description = "\n".join(lines)
    if len(description) > DESCRIPTION_LIMIT:
        description = description[:DESCRIPTION_LIMIT - 6]
        if description.count("```") % 2:      # 잘린 코드 블록은 닫아 준다
            description += "\n```"
        description += "\n…"
    return {
        "username": "triage-bot",
        "allowed_mentions": {"parse": []},
        "embeds": [{
            "title": title[:TITLE_LIMIT],
            "description": description,
            "color": color,
            "footer": {"text": footer_text},
        }],
    }


def build_message(job: Job, analysis: Analysis) -> dict:
    lines = claude_lines(analysis) if analysis.claude else [analysis.summary]
    lines += ["", "**알람**"] + [f"• {d}" for d in analysis.details]
    if analysis.runbooks:
        lines.append("")
        lines += [f"📘 [{name} Runbook]({url})" for name, url in sorted(analysis.runbooks.items())]
    for title, result in analysis.snapshot:
        lines += code_block(f"**{title}** (자동 조회)", result)
    return embed_message(f"🔎 트리아지: {job.title}", lines,
                         COLOR.get(analysis.status, COLOR["disabled"]), footer(job.job_id, analysis))


class DiscordClient:
    def __init__(self, webhook_url_file: str, max_attempts: int = 3, timeout: float = 10.0,
                 sleep=time.sleep):
        self._url_file = Path(webhook_url_file)
        self._max_attempts = max_attempts
        self._timeout = timeout
        self._sleep = sleep

    def _url(self) -> str:
        try:
            url = self._url_file.read_text(encoding="utf-8").strip()
        except OSError as exc:
            raise DiscordError(f"webhook URL 파일을 읽을 수 없음: {self._url_file}") from exc
        if not url.startswith(("https://", "http://")):
            raise DiscordError("webhook URL 형식이 올바르지 않음")
        return url

    def post(self, message: dict) -> None:
        url = self._url()
        body = json.dumps(message, ensure_ascii=False).encode("utf-8")
        for attempt in range(1, self._max_attempts + 1):
            request = urllib.request.Request(url, data=body, method="POST", headers={
                "Content-Type": "application/json", "User-Agent": USER_AGENT})
            try:
                with urllib.request.urlopen(request, timeout=self._timeout):
                    return
            except urllib.error.HTTPError as exc:
                retryable = exc.code == 429 or exc.code >= 500
                if not retryable or attempt == self._max_attempts:
                    raise DiscordError(f"Discord 응답 {exc.code}") from None
                self._sleep(min(_retry_after(exc), 10.0))
            except (urllib.error.URLError, TimeoutError) as exc:
                if attempt == self._max_attempts:
                    raise DiscordError(f"Discord 연결 실패: {type(exc).__name__}") from None
                self._sleep(2.0 * attempt)


def _retry_after(exc: urllib.error.HTTPError) -> float:
    try:
        return float(json.loads(exc.read() or b"{}").get("retry_after", 1.0))
    except (ValueError, AttributeError):
        return 1.0
