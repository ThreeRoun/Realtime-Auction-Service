"""report.py 테스트 (CI: ci-baseline.yml의 triage-bot-test). GitHub API, kubectl, Discord는 가짜로 대체한다.

    python -m unittest discover -s scripts/deploy-failure -v
"""
import base64
import io
import json
import os
import sys
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent))

import report  # noqa: E402

SHA = "0123456789abcdef0123456789abcdef01234567"
ENV = {"GITHUB_REPOSITORY": "ThreeRoun/Realtime-Auction-Service", "GITHUB_RUN_ID": "987", "GITHUB_RUN_ATTEMPT": "2",
       "GITHUB_SHA": SHA, "GITHUB_REF_NAME": "baseline", "GITHUB_ACTOR": "dev", "GITHUB_TOKEN": "t",
       "COMMIT_MESSAGE": "feat: 입찰 취소 (#200)\n\n본문", "CONTEXT_SECRET": "deploy-failure-987-2",
       "NEEDS_JSON": json.dumps({
           "build-and-push": {"result": "success", "outputs": {}},
           "deploy": {"result": "failure", "outputs": {"rollback": "success"}},
           "deploy-monitoring": {"result": "success", "outputs": {}}})}

JOB_LOG = "\n".join(
    [f"2026-12-03T01:00:{i:02d}.1234567Z line {i}" for i in range(80)]
    + ["2026-12-03T01:01:00.0000000Z Waiting for rollout"] * 5
    + ["2026-12-03T01:02:00.0000000Z \x1b[31m##[error]timed out waiting for the condition\x1b[0m",
       "2026-12-03T01:02:01.0000000Z ##[group]Run echo rollback",
       "2026-12-03T01:02:02.0000000Z ##[endgroup]",
       "2026-12-03T01:02:03.0000000Z ##[error]배포 실패 - 배포 직전 이미지로 롤백합니다",
       "2026-12-03T01:02:04.0000000Z ##[error]배포 실패 - 배포 직전 이미지로 롤백합니다"])


class LogExcerptTest(unittest.TestCase):
    def test_window_before_first_error(self):
        excerpt = report.log_excerpt(JOB_LOG)
        lines = excerpt.splitlines()
        self.assertNotIn("2026-12-03T", excerpt)                 # 타임스탬프 제거
        self.assertNotIn("\x1b[", excerpt)                       # 색상 코드 제거
        self.assertEqual(excerpt.count("Waiting for rollout"), 1)   # 반복 줄은 한 번
        self.assertIn("##[error]timed out waiting for the condition", lines)
        self.assertNotIn("line 0", lines)                        # 첫 에러 앞 50줄만
        self.assertEqual(lines[-2:], ["...", "##[error]배포 실패 - 배포 직전 이미지로 롤백합니다"])

    def test_without_error_keeps_tail(self):
        excerpt = report.log_excerpt("\n".join(f"line {i}" for i in range(200)))
        self.assertTrue(excerpt.endswith("line 199"))
        self.assertNotIn("line 100\n", excerpt)


class PayloadTest(unittest.TestCase):
    def test_build_payload(self):
        payload = report.build_payload(ENV, json.loads(ENV["NEEDS_JSON"]), [], [])
        self.assertEqual(payload["commit_title"], "feat: 입찰 취소 (#200)")
        self.assertEqual((payload["rollback"], payload["run_attempt"]), ("success", "2"))

    def test_rollback_when_deploy_did_not_run(self):
        needs = {"build-and-push": {"result": "failure"}, "deploy": {"result": "skipped", "outputs": {}}}
        self.assertEqual(report.build_payload(ENV, needs, [], [])["rollback"], "skipped")
        self.assertEqual(report.jobs_from_needs(needs)[0]["name"], "build-and-push")

    def test_context_sections_order(self):
        data = {name: base64.b64encode(text.encode()).decode() for name, text in {
            "workloads.txt": "deploy", "pod-auction-engine-x.txt": "CrashLoopBackOff",
            "events.txt": "BackOff", "pods.txt": "pods", "empty.txt": ""}.items()}
        titles = [s["title"] for s in report.context_sections(data)]
        self.assertEqual(titles, ["Pod 상태 (롤백 전)", "Warning 이벤트 (롤백 전)",
                                  "Ready가 아닌 Pod: auction-engine-x", "Deployment/StatefulSet (롤백 전)"])

    def test_fallback_message_blocks_mentions(self):
        payload = report.build_payload(ENV, json.loads(ENV["NEEDS_JSON"]), [
            {"name": "deploy", "result": "failure", "failed_steps": ["Smoke test"], "log_excerpt": "```curl: (22)"}], [])
        message = report.fallback_message(payload, "봇에 보내지 못함")
        description = message["embeds"][0]["description"]
        self.assertEqual(message["allowed_mentions"], {"parse": []})
        self.assertIn("deploy › Smoke test", description)
        self.assertIn("/actions/runs/987/attempts/2", description)
        self.assertNotIn("```curl", description)                 # 코드 블록이 깨지지 않게


class MainTest(unittest.TestCase):
    def run_main(self, bot_result=None, bot_error=None, discord_error=None):
        jobs = [{"name": "deploy", "result": "failure", "failed_steps": ["Wait for rollout"], "log_excerpt": "x"}]
        send = mock.Mock(return_value=bot_result, side_effect=bot_error)
        post = mock.Mock(side_effect=discord_error)
        with mock.patch.dict(os.environ, ENV, clear=True), \
                mock.patch.object(report, "failed_jobs", return_value=jobs), \
                mock.patch.object(report, "read_context", return_value=[]) as read_context, \
                mock.patch.object(report, "send_to_bot", send), \
                mock.patch.object(report, "post_discord", post), \
                redirect_stdout(io.StringIO()):
            code = report.main()
        read_context.assert_called_once_with("monitoring", "deploy-failure-987-2")
        return code, send, post

    def test_queued_does_not_post_directly(self):
        code, send, post = self.run_main(bot_result="queued")
        self.assertEqual(code, 0)
        self.assertEqual(send.call_args.args[1]["jobs"][0]["failed_steps"], ["Wait for rollout"])
        post.assert_not_called()

    def test_skipped_by_daily_limit_posts_directly(self):
        code, _, post = self.run_main(bot_result="skipped_daily_limit")
        self.assertEqual(code, 0)
        post.assert_called_once()

    def test_bot_unreachable_posts_directly(self):
        code, _, post = self.run_main(bot_error=RuntimeError("deployments.apps \"triage-bot\" not found"))
        self.assertEqual(code, 0)
        self.assertIn("봇에 보내지 못함", post.call_args.args[1]["embeds"][0]["description"])

    def test_both_fail_returns_error(self):
        code, _, _ = self.run_main(bot_error=RuntimeError("x"), discord_error=RuntimeError("Discord 응답 404"))
        self.assertEqual(code, 1)


if __name__ == "__main__":
    unittest.main()
