"""배포 실패 분석(POST /deploy-failures) 테스트. Claude는 가짜 클라이언트로 대체한다."""
import json
import logging
import sys
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(Path(__file__).resolve().parent))

import test_claude  # noqa: E402  (모듈로 가져온다 - 클래스를 직접 import하면 그 테스트가 여기서 한 번 더 돈다)
import test_triage_bot  # noqa: E402
from test_claude import FakeClient, final, response, tool_use  # noqa: E402
from test_triage_bot import FakeDiscord, NoToolbox  # noqa: E402
from triage_bot import deploy  # noqa: E402
from triage_bot.alerts import PayloadError  # noqa: E402
from triage_bot.config import Config  # noqa: E402
from triage_bot.dedup import ACCEPT, SKIP_COOLDOWN, Gate  # noqa: E402
from triage_bot.server import TriageBot  # noqa: E402
from triage_bot.tools import Toolbox  # noqa: E402

SHA = "0123456789abcdef0123456789abcdef01234567"
RUNBOOK_DIR = str(Path(__file__).resolve().parents[3] / "docs/runbooks")


def deploy_payload(**overrides):
    body = {
        "repository": "ThreeRoun/Realtime-Auction-Service", "run_id": "987", "run_attempt": "1",
        "sha": SHA, "ref": "baseline", "actor": "dev", "commit_title": "feat: 입찰 취소 @everyone",
        "rollback": "success",
        "jobs": [{"name": "deploy", "result": "failure", "failed_steps": ["Wait for rollout"],
                  "log_excerpt": "Waiting for deployment \"auction-engine\" rollout to finish\n"
                                 "##[error]timed out waiting for the condition token=sk-ant-abcdefghijklmnop"}],
        "context": [{"title": "Pod 상태 (롤백 전)",
                     "text": "auction-engine-7d9-abc   0/1   CrashLoopBackOff   4   3m"}],
    }
    body.update(overrides)
    return body


class ParseTest(unittest.TestCase):
    def test_parses_and_masks(self):
        job = deploy.parse_payload(deploy_payload())
        self.assertEqual(job.title, "배포 실패 0123456")
        self.assertEqual(job.failed_steps, ["deploy › Wait for rollout"])
        self.assertEqual(job.run_url, "https://github.com/ThreeRoun/Realtime-Auction-Service/actions/runs/987/attempts/1")
        self.assertIn(f"/blob/{SHA}/docs/runbooks/DeployFailed.md", job.runbook_url)
        self.assertNotIn("sk-ant-abcdefghijklmnop", job.jobs[0].log_excerpt)
        self.assertEqual(job.context[0][0], "Pod 상태 (롤백 전)")

    def test_rejects_invalid_identifiers(self):
        # 링크(run_url, runbook_url)를 만드는 값은 형식을 검사한다
        for bad in ({"sha": "not-a-sha"}, {"repository": "https://evil.example/x"}, {"run_id": "1; rm"},
                    {"jobs": []}, {"jobs": "deploy"}):
            with self.subTest(bad=bad), self.assertRaises(PayloadError):
                deploy.parse_payload(deploy_payload(**bad))
        with self.assertRaises(PayloadError):
            deploy.parse_payload([1, 2])

    def test_long_log_keeps_tail(self):
        log = "앞부분\n" + "x" * 10000 + "\n##[error]마지막 에러"
        job = deploy.parse_payload(deploy_payload(jobs=[{"name": "deploy", "result": "failure", "log_excerpt": log}]))
        excerpt = job.jobs[0].log_excerpt
        self.assertLessEqual(len(excerpt), deploy.LOG_LIMIT + 1)
        self.assertTrue(excerpt.endswith("마지막 에러"))
        self.assertEqual(job.failed_steps, ["deploy (failure)"])     # step 정보가 없으면 job 이름으로

    def test_rerun_is_analyzed_again_but_duplicate_is_skipped(self):
        gate = Gate(timedelta(minutes=30), 10)
        now = datetime(2026, 12, 3, 3, 0, tzinfo=timezone.utc)
        first = deploy.parse_payload(deploy_payload())
        self.assertEqual(gate.check(first, now), ACCEPT)
        self.assertEqual(gate.check(deploy.parse_payload(deploy_payload()), now), SKIP_COOLDOWN)
        self.assertEqual(gate.check(deploy.parse_payload(deploy_payload(run_attempt="2")), now), ACCEPT)


class MessageTest(unittest.TestCase):
    def test_message_without_claude(self):
        job = deploy.parse_payload(deploy_payload())
        analysis = deploy.analyze(job, NoToolbox(), None)
        self.assertEqual(analysis.status, "disabled")
        message = deploy.build_message(job, analysis)
        embed = message["embeds"][0]
        self.assertEqual(message["allowed_mentions"], {"parse": []})
        self.assertTrue(embed["title"].startswith("🚨 배포 실패: 0123456 feat: 입찰 취소"))
        for expected in ("deploy › Wait for rollout", "성공 - 배포 직전 이미지로 복구됨", job.run_url,
                         "DeployFailed Runbook", "timed out waiting", "CrashLoopBackOff"):
            self.assertIn(expected, embed["description"])

    def test_unknown_rollback_value_is_shown_as_is(self):
        job = deploy.parse_payload(deploy_payload(rollback=""))
        description = deploy.build_message(job, deploy.analyze(job, None, None))["embeds"][0]["description"]
        self.assertIn("자동 롤백: -", description)


class DeployClaudeTest(test_claude.ClaudeTestBase):
    def test_analysis_uses_deploy_prompt_and_runbook(self):
        client = FakeClient(
            response("tool_use", tool_use("k8s_status", {"namespace": "auction", "kind": "events"})),
            final())
        job = deploy.parse_payload(deploy_payload())
        analysis = deploy.analyze(job, self.toolbox, self.analyst(client))

        self.assertEqual(analysis.status, "ok")
        self.assertEqual(analysis.claude.tool_calls, 1)
        first = client.requests[0]
        self.assertEqual(first["system"], deploy.SYSTEM_PROMPT)
        prompt = first["messages"][0]["content"]
        for expected in ("## Runbook: DeployFailed", "Wait for rollout", "timed out waiting",
                         "## 롤백 전 클러스터 상태", "CrashLoopBackOff", "자동 롤백: 성공"):
            self.assertIn(expected, prompt)
        self.assertNotIn("sk-ant-abcdefghijklmnop", prompt)
        self.assertIn(("get_runbook", {"alertname": "DeployFailed"}), self.toolbox.calls)

        description = deploy.build_message(job, analysis)["embeds"][0]["description"]
        self.assertIn("**판단**", description)
        self.assertNotIn("CrashLoopBackOff   4", description)      # 분석이 있으면 원문 발췌는 붙이지 않는다

    def test_analysis_failure_still_posts_excerpt(self):
        client = FakeClient(response("refusal", stop_details=None))
        job = deploy.parse_payload(deploy_payload())
        analysis = deploy.analyze(job, self.toolbox, self.analyst(client))
        self.assertEqual(analysis.status, "failed")
        self.assertIn("자동 분석 실패", analysis.summary)
        self.assertTrue(analysis.snapshot)

    def test_real_runbook_is_found(self):
        toolbox = Toolbox("http://prom", "http://loki", RUNBOOK_DIR, kube=object())
        text, is_error = toolbox.run("get_runbook", {"alertname": "DeployFailed"})
        self.assertFalse(is_error)
        self.assertIn("## 조치", text)


class DeployServerTest(unittest.TestCase):
    """실제 HTTP 서버로 /deploy-failures 수신 → 큐 → 게시. (알람 ServerTest의 서버 준비/요청 함수를 재사용)"""
    setUp = test_triage_bot.ServerTest.setUp
    tearDown = test_triage_bot.ServerTest.tearDown
    request = test_triage_bot.ServerTest.request
    drain = test_triage_bot.ServerTest.drain

    def test_deploy_failure_is_posted_once(self):
        status, body = self.request("POST", "/deploy-failures", deploy_payload())
        self.assertEqual((status, json.loads(body)["result"]), (200, "queued"))
        _, body = self.request("POST", "/deploy-failures", deploy_payload())
        self.assertEqual(json.loads(body)["result"], "skipped_cooldown")
        self.drain()
        self.assertEqual(len(self.discord.messages), 1)
        self.assertIn("배포 실패", self.discord.messages[0]["embeds"][0]["title"])

    def test_invalid_deploy_payload(self):
        self.assertEqual(self.request("POST", "/deploy-failures", {"jobs": []})[0], 400)

    def test_shares_daily_limit_with_alerts(self):
        logging.disable(logging.CRITICAL)
        bot = TriageBot(Config(daily_limit=1), discord=FakeDiscord(), toolbox=NoToolbox())
        self.assertEqual(bot.receive_deploy_failure(deploy_payload()), "queued")
        self.assertEqual(bot.receive_deploy_failure(deploy_payload(sha="a" * 40)), "skipped_daily_limit")



if __name__ == "__main__":
    unittest.main()
