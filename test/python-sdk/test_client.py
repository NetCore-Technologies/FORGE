import pathlib
import sys
import tempfile
import unittest
from unittest.mock import Mock, patch

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[2] / "python"))

from forge_sdk import ForgeClient, ForgeError
from forge_sdk.cli import build_parser


class ForgeClientTests(unittest.TestCase):
    def test_save_cookies_fails_closed_when_directory_permissions_cannot_be_restricted(self):
        with tempfile.TemporaryDirectory() as directory:
            cookie_file = pathlib.Path(directory) / "private" / "session.cookies"
            client = ForgeClient(cookie_file=cookie_file)
            with patch("forge_sdk.client.os.chmod", side_effect=PermissionError("chmod denied")):
                with self.assertRaisesRegex(ForgeError, "cookie directory permissions"):
                    client._save_cookies()
            self.assertFalse(cookie_file.exists())

    def test_save_cookies_removes_cookie_file_when_file_permissions_cannot_be_restricted(self):
        with tempfile.TemporaryDirectory() as directory:
            cookie_file = pathlib.Path(directory) / "private" / "session.cookies"
            client = ForgeClient(cookie_file=cookie_file)
            with patch(
                "forge_sdk.client.os.chmod",
                side_effect=[None, PermissionError("chmod denied")],
            ):
                with self.assertRaisesRegex(ForgeError, "cookie persistence was removed"):
                    client._save_cookies()
            self.assertFalse(cookie_file.exists())

    def test_clear_saved_session_is_idempotent_when_cookie_file_is_absent(self):
        with tempfile.TemporaryDirectory() as directory:
            cookie_file = pathlib.Path(directory) / "missing.cookies"
            client = ForgeClient(cookie_file=cookie_file)
            client._clear_saved_session()
            self.assertFalse(cookie_file.exists())

    def test_cancel_run_posts_only_to_the_validated_loopback_run_endpoint(self):
        client = ForgeClient()
        run_id = "7a568ef1-b76c-4237-a8d3-785bcb2d9341"
        client._request = Mock(return_value={"run": {"id": run_id, "status": "cancelling"}})
        result = client.cancel_run(run_id)
        self.assertEqual(result["status"], "cancelling")
        client._request.assert_called_once_with(
            "/api/verification-runs/" + run_id + "/cancel",
            method="POST",
            payload={},
        )
        client._request.reset_mock()
        with self.assertRaisesRegex(ValueError, "UUID"):
            client.cancel_run("../etc/passwd")
        client._request.assert_not_called()

    def test_python_cli_exposes_cancel_command(self):
        args = build_parser().parse_args(["cancel", "7a568ef1-b76c-4237-a8d3-785bcb2d9341"])
        self.assertEqual(args.command, "cancel")
        self.assertEqual(args.run_id, "7a568ef1-b76c-4237-a8d3-785bcb2d9341")

    def test_wait_for_run_polls_until_terminal_state_and_returns_full_result(self):
        client = ForgeClient()
        run_id = "7a568ef1-b76c-4237-a8d3-785bcb2d9341"
        client._request = Mock(side_effect=[
            {"run": {"id": run_id, "status": "queued"}},
            {"run": {"id": run_id, "status": "running"}},
            {"run": {"id": run_id, "status": "passed", "evaluation": {"qualityGate": True}}},
        ])
        from unittest.mock import patch
        with patch("forge_sdk.client.time.sleep") as sleep:
            result = client.wait_for_run(run_id, timeout_seconds=30, poll_interval=0.1)
        self.assertEqual(result["status"], "passed")
        self.assertTrue(result["evaluation"]["qualityGate"])
        self.assertEqual(client._request.call_count, 3)
        self.assertEqual(
            client._request.call_args_list[0].args[0],
            "/api/verification-runs/" + run_id,
        )
        self.assertEqual(sleep.call_count, 2)

    def test_wait_for_run_rejects_invalid_ids_and_unknown_states(self):
        client = ForgeClient()
        client._request = Mock()
        with self.assertRaisesRegex(ValueError, "UUID"):
            client.run_status("../secrets")
        client._request.assert_not_called()
        with self.assertRaisesRegex(ValueError, "UUID"):
            client.wait_for_run("not-a-run")
        client._request.assert_not_called()

        client._request.return_value = {"run": {"id": "7a568ef1-b76c-4237-a8d3-785bcb2d9341", "status": "mystery"}}
        with self.assertRaisesRegex(Exception, "unknown execution state"):
            client.wait_for_run("7a568ef1-b76c-4237-a8d3-785bcb2d9341")

    def test_python_cli_run_and_plan_support_retries_and_check_selection(self):
        parser = build_parser()
        plan = parser.parse_args([
            "plan", "--profile", "quick", "--timeout", "45", "--retries", "2", "--concurrency", "3",
            "--only", "node:test", "--only", "python:tests",
        ])
        self.assertEqual(plan.timeout, 45)
        self.assertEqual(plan.retries, 2)
        self.assertEqual(plan.concurrency, 3)
        self.assertEqual(plan.only, ["node:test", "python:tests"])

        run = parser.parse_args([
            "run", "--profile", "quick", "--timeout", "30", "--retries", "1", "--concurrency", "2",
            "--only", "node:test", "--only", "python:tests",
        ])
        self.assertFalse(run.no_wait)
        self.assertEqual(run.wait_timeout, 3600)
        self.assertEqual(run.concurrency, 2)
        self.assertEqual(run.only, ["node:test", "python:tests"])
        immediate = parser.parse_args(["run", "--no-wait"])
        self.assertTrue(immediate.no_wait)
        self.assertEqual(immediate.wait_timeout, 3600)

    def test_python_cli_script_runner_exposes_timeout_and_retry_options(self):
        parsed = build_parser().parse_args([
            "run-script", "test", "--timeout", "900", "--retries", "2", "--no-wait",
        ])
        self.assertEqual(parsed.timeout, 900)
        self.assertEqual(parsed.retries, 2)
        self.assertTrue(parsed.no_wait)

    def test_client_accepts_only_explicit_ipv4_loopback_urls(self):
        client = ForgeClient("http://127.0.0.1:4820")
        self.assertEqual(client.base_url, "http://127.0.0.1:4820")

        for address in (
            "https://127.0.0.1:4820",
            "http://localhost:4820",
            "http://0.0.0.0:4820",
            "http://192.168.1.10:4820",
            "http://user:pass@127.0.0.1:4820",
            "http://127.0.0.1",
            "http://127.0.0.1:0",
            "http://127.0.0.1:99999",
        ):
            with self.subTest(address=address):
                with self.assertRaises(ValueError):
                    ForgeClient(address)

    def test_run_script_requires_explicit_confirmation_before_network_call(self):
        client = ForgeClient()
        client._request = Mock(return_value={"run": {"id": "run-1"}})

        with self.assertRaisesRegex(ValueError, "confirmed=True"):
            client.run_script("test")

        client._request.assert_not_called()
        result = client.run_script("test", confirmed=True, timeout_seconds=300)
        self.assertEqual(result["id"], "run-1")
        client._request.assert_called_once_with(
            "/api/tasks/run",
            method="POST",
            payload={
                "name": "test",
                "confirmed": True,
                "timeoutSeconds": 300,
                "retries": 0,
            },
        )

    def test_trace_limit_is_bounded(self):
        client = ForgeClient()
        client._request = Mock(return_value={"traces": []})
        self.assertEqual(client.traces(100), [])
        client._request.assert_called_once_with("/api/traces?limit=100")
        for limit in (0, 101, -1):
            with self.subTest(limit=limit):
                with self.assertRaises(ValueError):
                    client.traces(limit)

    def test_execution_options_are_validated_before_network_requests(self):
        client = ForgeClient()
        client._request = Mock()
        invalid = [
            {"profile": "unknown"},
            {"timeout": 0},
            {"timeout": True},
            {"timeout": 1801},
            {"retries": -1},
            {"retries": 4},
            {"retries": True},
            {"concurrency": 0},
            {"concurrency": 9},
            {"concurrency": True},
            {"only": "node:test"},
            {"only": ["node:test", "node:test"]},
            {"only": ["node:test,python:tests"]},
            {"only": ["bad check name"]},
        ]
        for options in invalid:
            with self.subTest(options=options):
                with self.assertRaises(ValueError):
                    client.plan(**options)
        with self.assertRaises(ValueError):
            client.run_verification(timeout_seconds=0)
        with self.assertRaises(ValueError):
            client.run_verification(retries=4)
        with self.assertRaisesRegex(ValueError, "concurrency"):
            client.run_verification(concurrency=0)
        client._request.assert_not_called()

    def test_plan_and_run_send_the_same_reviewed_check_selection(self):
        client = ForgeClient()
        client._request = Mock(side_effect=[
            {"checks": [{"name": "node:test"}]},
            {"run": {"id": "run-1", "status": "queued"}},
        ])
        selected = ["node:test", "python:tests"]
        plan = client.plan(profile="quick", timeout=45, retries=1, concurrency=2, only=selected)
        self.assertEqual(plan["checks"][0]["name"], "node:test")
        self.assertIn("only=node%3Atest%2Cpython%3Atests", client._request.call_args_list[0].args[0])
        self.assertIn("concurrency=2", client._request.call_args_list[0].args[0])
        run = client.run_verification(profile="quick", timeout_seconds=45, retries=1, concurrency=3, only=selected)
        self.assertEqual(run["id"], "run-1")
        self.assertEqual(client._request.call_args_list[1].kwargs["payload"], {
            "profile": "quick",
            "timeoutSeconds": 45,
            "retries": 1,
            "concurrency": 3,
            "only": "node:test,python:tests",
        })

    def test_run_script_validates_declared_identifier_and_runtime_limits(self):
        client = ForgeClient()
        client._request = Mock()
        invalid = [
            {"name": "../test"},
            {"name": "script with spaces"},
            {"timeout_seconds": 0},
            {"timeout_seconds": 1801},
            {"retries": -1},
            {"retries": 4},
        ]
        for options in invalid:
            with self.subTest(options=options):
                arguments = {"name": "test", **options}
                with self.assertRaises(ValueError):
                    client.run_script(confirmed=True, **arguments)
        with self.assertRaisesRegex(ValueError, "confirmed=True"):
            client.run_script("test", confirmed=1)
        client._request.assert_not_called()

    def test_plan_encodes_selected_checks_as_query_parameters(self):
        client = ForgeClient()
        client._request = Mock(return_value={"checks": []})
        result = client.plan(profile="quick", timeout=30, retries=1, only=["node:test", "python:tests"])
        self.assertEqual(result, {"checks": []})
        endpoint = client._request.call_args.args[0]
        self.assertIn("profile=quick", endpoint)
        self.assertIn("timeout=30", endpoint)
        self.assertIn("retries=1", endpoint)
        self.assertIn("concurrency=1", endpoint)
        self.assertIn("only=node%3Atest%2Cpython%3Atests", endpoint)

    def test_only_loopback_endpoint_is_used_for_all_requests(self):
        client = ForgeClient()
        requested = []

        def fake_request(endpoint, **kwargs):
            requested.append(client.base_url + endpoint)
            return {"provider": "ollama", "endpoint": "http://127.0.0.1:11434"}

        client._request = fake_request
        result = client.ai_status()
        self.assertEqual(result["provider"], "ollama")
        self.assertTrue(all(url.startswith("http://127.0.0.1:4820/") for url in requested))

    def test_credentials_sdk_reauthenticates_for_list_reveal_save_and_delete(self):
        client = ForgeClient()
        client._request = Mock(side_effect=[
            {"credentials": [{"id": "cred-1", "label": "GitHub token"}]},
            {"credential": {"id": "cred-1", "label": "GitHub token", "secretLength": 8}},
            {"credential": {"id": "cred-1", "secret": "secret-1"}},
            {"deleted": True, "id": "cred-1"},
        ])
        self.assertEqual(client.credentials("owner-password")[0]["id"], "cred-1")
        saved = client.save_credential(
            "owner-password", "GitHub token", "secret-1", username="forge-bot",
        )
        self.assertEqual(saved["id"], "cred-1")
        self.assertEqual(client.reveal_credential("owner-password", "cred-1")["secret"], "secret-1")
        self.assertTrue(client.delete_credential("owner-password", "cred-1")["deleted"])
        calls = client._request.call_args_list
        self.assertEqual(calls[0].args[0], "/api/credentials/list")
        self.assertEqual(calls[1].args[0], "/api/credentials")
        self.assertEqual(calls[1].kwargs["payload"]["secret"], "secret-1")
        self.assertEqual(calls[2].args[0], "/api/credentials/reveal")
        self.assertEqual(calls[3].args[0], "/api/credentials/delete")
        self.assertTrue(all(call.kwargs["payload"]["currentPassword"] == "owner-password" for call in calls))

    def test_credential_sdk_validates_entry_bounds_before_network_calls(self):
        client = ForgeClient()
        client._request = Mock()
        with self.assertRaisesRegex(ValueError, "secret"):
            client.save_credential("owner-password", "API token", "")
        with self.assertRaisesRegex(ValueError, "label"):
            client.save_credential("owner-password", " " * 81, "secret")
        with self.assertRaisesRegex(ValueError, "username"):
            client.save_credential("owner-password", "API token", "secret", username="u" * 161)
        client._request.assert_not_called()

    def test_release_candidate_build_requires_explicit_confirmation(self):
        client = ForgeClient()
        client._request = Mock(return_value={"candidate": {"candidateId": "candidate-1"}})
        with self.assertRaisesRegex(ValueError, "confirmed=True"):
            client.build_release_candidate()
        client._request.assert_not_called()
        result = client.build_release_candidate(confirmed=True, include_debian=False)
        self.assertEqual(result["candidateId"], "candidate-1")
        client._request.assert_called_once_with(
            "/api/deployment/build",
            method="POST",
            payload={"confirmed": True, "includeDebian": False},
        )

    def test_release_candidate_plan_and_history_share_the_local_api(self):
        client = ForgeClient()
        client._request = Mock(side_effect=[
            {"ready": True, "mode": "local-candidate"},
            {"candidates": [{"candidateId": "candidate-1"}]},
        ])
        self.assertTrue(client.release_candidate_plan()["ready"])
        self.assertEqual(client.release_candidates()[0]["candidateId"], "candidate-1")
        self.assertEqual(client._request.call_args_list[0].args[0], "/api/deployment/candidate-plan")
        self.assertEqual(client._request.call_args_list[1].args[0], "/api/deployment/candidates")

    def test_verify_candidate_uses_authenticated_verification_api(self):
        client = ForgeClient()
        client._request = Mock(return_value={"verification": {"valid": True, "candidateId": "candidate-1"}})
        result = client.verify_release_candidate("candidate-1")
        self.assertTrue(result["valid"])
        client._request.assert_called_once_with(
            "/api/deployment/verify-candidate",
            method="POST",
            payload={"candidateId": "candidate-1"},
        )

    def test_compare_traces_uses_authenticated_local_trace_api(self):
        client = ForgeClient()
        client._request = Mock(return_value={
            "comparison": {
                "scoreDelta": -25,
                "qualityGateRegressed": True,
                "summary": {"regressions": 1, "improvements": 0},
            }
        })
        result = client.compare_traces("baseline-trace-id", "candidate-trace-id")
        self.assertTrue(result["qualityGateRegressed"])
        self.assertEqual(result["scoreDelta"], -25)
        endpoint = client._request.call_args.args[0]
        self.assertTrue(endpoint.startswith("/api/traces/compare?"))
        self.assertIn("baseline=baseline-trace-id", endpoint)
        self.assertIn("candidate=candidate-trace-id", endpoint)

    def test_compare_traces_requires_both_trace_ids(self):
        client = ForgeClient()
        client._request = Mock()
        for baseline, candidate in (("", "candidate"), ("baseline", "")):
            with self.subTest(baseline=baseline, candidate=candidate):
                with self.assertRaisesRegex(ValueError, "Both baseline and candidate"):
                    client.compare_traces(baseline, candidate)
        client._request.assert_not_called()

    def test_compare_traces_uses_local_baseline_and_candidate_parameters(self):
        client = ForgeClient()
        client._request = Mock(return_value={
            "comparison": {
                "scoreDelta": -25,
                "qualityGateRegressed": True,
                "summary": {"regressions": 1, "improvements": 0},
            }
        })
        result = client.compare_traces(
            "baseline-id",
            "candidate-id",
            max_regressions=1,
            max_score_drop=40,
            max_runtime_increase_percent=250,
        )
        self.assertTrue(result["qualityGateRegressed"])
        self.assertEqual(result["scoreDelta"], -25)
        endpoint = client._request.call_args.args[0]
        self.assertTrue(endpoint.startswith("/api/traces/compare?"))
        self.assertIn("baseline=baseline-id", endpoint)
        self.assertIn("candidate=candidate-id", endpoint)
        self.assertIn("maxRegressions=1", endpoint)
        self.assertIn("maxScoreDrop=40", endpoint)
        self.assertIn("maxRuntimeIncreasePercent=250", endpoint)

    def test_compare_traces_requires_both_distinct_trace_ids(self):
        client = ForgeClient()
        client._request = Mock()
        for baseline, candidate in (("", "candidate"), ("baseline", "")):
            with self.subTest(baseline=baseline, candidate=candidate):
                with self.assertRaisesRegex(ValueError, "Both baseline and candidate"):
                    client.compare_traces(baseline, candidate)
        client._request.assert_not_called()

    def test_compare_traces_validates_thresholds_before_network_calls(self):
        client = ForgeClient()
        client._request = Mock()
        invalid = (
            {"max_regressions": -1},
            {"max_regressions": 1001},
            {"max_score_drop": 101},
            {"max_runtime_increase_percent": 10001},
            {"max_score_drop": True},
            {"max_regressions": "1"},
            {"max_score_drop": 1.5},
            {"max_runtime_increase_percent": "100"},
        )
        for options in invalid:
            with self.subTest(options=options):
                with self.assertRaises(ValueError):
                    client.compare_traces("baseline-id", "candidate-id", **options)
        client._request.assert_not_called()

    def test_invalid_timeout_is_rejected(self):
        with self.assertRaises(ValueError):
            ForgeClient(timeout=0)

    def test_file_save_requires_explicit_review_confirmation(self):
        client = ForgeClient()
        client._request = Mock(return_value={"saved": True, "file": {"path": "README.md"}})
        with self.assertRaisesRegex(ValueError, "confirmed=True"):
            client.save_file("README.md", "edited", expected_sha256="a" * 64)
        client._request.assert_not_called()
        result = client.save_file(
            "README.md",
            "edited",
            expected_sha256="a" * 64,
            confirmed=True,
        )
        self.assertTrue(result["saved"])
        client._request.assert_called_once_with(
            "/api/files/save",
            method="POST",
            payload={
                "path": "README.md",
                "content": "edited",
                "expectedSha256": "a" * 64,
                "confirmed": True,
            },
        )

    def test_file_editor_rejects_nul_and_oversized_content_before_network_calls(self):
        client = ForgeClient()
        client._request = Mock()
        with self.assertRaisesRegex(ValueError, "NUL bytes"):
            client.preview_file("app.js", "bad\x00content", expected_sha256="a" * 64)
        with self.assertRaisesRegex(ValueError, "512 KiB"):
            client.preview_file("app.js", "x" * (512 * 1024 + 1), expected_sha256="a" * 64)
        with self.assertRaisesRegex(ValueError, "NUL bytes"):
            client.save_file("app.js", "bad\x00content", expected_sha256="a" * 64, confirmed=True)
        client._request.assert_not_called()

    def test_file_listing_and_diff_preview_use_the_shared_local_api(self):
        client = ForgeClient()
        client._request = Mock(side_effect=[
            {"path": "", "directories": [], "files": []},
            {"path": "README.md", "content": "old", "sha256": "a" * 64},
            {"diff": "--- a/README.md\\n+++ b/README.md"},
        ])
        self.assertEqual(client.files()["path"], "")
        self.assertEqual(client.read_file("README.md")["sha256"], "a" * 64)
        self.assertIn("README.md", client.preview_file(
            "README.md",
            "new",
            expected_sha256="a" * 64,
        )["diff"])
        self.assertEqual(client._request.call_count, 3)


    def test_profile_update_and_password_rotation_share_authenticated_api(self):
        client = ForgeClient()
        client._request = Mock(side_effect=[
            {"user": {"username": "forge-owner", "displayName": "Build Owner"}},
            {"passwordChanged": True, "signInRequired": True},
        ])
        self.assertEqual(client.update_profile("Build Owner")["displayName"], "Build Owner")
        result = client.change_password(
            "old-owner-password",
            "new-owner-password-strong",
            confirm_password="new-owner-password-strong",
        )
        self.assertTrue(result["signInRequired"])
        calls = client._request.call_args_list
        self.assertEqual(calls[0].args[0], "/api/auth/profile")
        self.assertEqual(calls[0].kwargs["method"], "PUT")
        self.assertEqual(calls[0].kwargs["payload"], {"displayName": "Build Owner"})
        self.assertEqual(calls[1].args[0], "/api/auth/password")
        self.assertEqual(calls[1].kwargs["payload"], {
            "currentPassword": "old-owner-password",
            "newPassword": "new-owner-password-strong",
            "confirmPassword": "new-owner-password-strong",
        })
        self.assertEqual(len(client.cookie_jar), 0)

    def test_password_rotation_validates_confirmation_before_network_calls(self):
        client = ForgeClient()
        client._request = Mock()
        with self.assertRaisesRegex(ValueError, "12–256"):
            client.change_password("old", "short")
        with self.assertRaisesRegex(ValueError, "match"):
            client.change_password("old", "a-new-password-that-is-long", confirm_password="different")
        client._request.assert_not_called()

    def test_policy_evaluation_and_mutation_use_validated_local_api_routes(self):
        client = ForgeClient()
        client._request = Mock(side_effect=[
            {"tool": "filesystem.read", "allowed": False},
            {"policy": {"default": "deny", "allow": ["filesystem.read"], "deny": []}},
        ])
        decision = client.evaluate_policy("filesystem.read")
        self.assertFalse(decision["allowed"])
        policy = client.update_policy_rule("allow", "add", "FILESYSTEM.READ")
        self.assertEqual(policy["allow"], ["filesystem.read"])
        calls = client._request.call_args_list
        self.assertEqual(calls[0].args[0], "/api/policy/evaluate?tool=filesystem.read")
        self.assertEqual(calls[1].args[0], "/api/policy/rules")
        self.assertEqual(calls[1].kwargs["payload"], {
            "effect": "allow", "operation": "add", "pattern": "filesystem.read",
        })

    def test_policy_mutation_and_profile_validate_without_network_calls(self):
        client = ForgeClient()
        client._request = Mock()
        for args in (
            ("invalid", "add", "x"),
            ("allow", "execute", "x"),
            ("deny", "remove", ""),
        ):
            with self.subTest(args=args):
                with self.assertRaises(ValueError):
                    client.update_policy_rule(*args)
        with self.assertRaises(ValueError):
            client.evaluate_policy("x" * 129)
        with self.assertRaises(ValueError):
            client.update_profile("")
        client._request.assert_not_called()

    def test_roadmap_reads_the_authenticated_product_catalog_and_validates_filters(self):
        client = ForgeClient()
        client._request = Mock(return_value={
            "totalFeatures": 1000,
            "completedFeatures": 62,
            "matchedFeatures": 1,
            "domains": [{"number": 3, "features": [{"featureId": "F0136"}]}],
        })
        result = client.roadmap(query="F0136", status="complete", domain=3, limit=25)
        self.assertEqual(result["totalFeatures"], 1000)
        self.assertEqual(result["domains"][0]["features"][0]["featureId"], "F0136")
        self.assertEqual(
            client._request.call_args.args[0],
            "/api/roadmap?q=F0136&status=complete&limit=25&domain=3",
        )
        for options in [
            {"query": "x" * 161}, {"status": "unknown"}, {"domain": 0},
            {"domain": True}, {"domain": 21}, {"limit": 0},
            {"limit": True}, {"limit": 1001},
        ]:
            with self.subTest(options=options):
                with self.assertRaises(ValueError):
                    client.roadmap(**options)
        self.assertEqual(client._request.call_count, 1)

    def test_python_cli_exposes_roadmap_filters(self):
        args = build_parser().parse_args([
            "roadmap", "--search", "F0136", "--status", "complete", "--domain", "3", "--limit", "25",
        ])
        self.assertEqual(args.command, "roadmap")
        self.assertEqual(args.search, "F0136")
        self.assertEqual(args.status, "complete")
        self.assertEqual(args.domain, 3)
        self.assertEqual(args.limit, 25)

    def test_recommendations_reads_deterministic_local_assistant_endpoint(self):
        client = ForgeClient()
        client._request = Mock(return_value={"recommendations": [
            {"id": "first-verification", "priority": "high", "route": "/planner"},
        ]})
        items = client.recommendations()
        self.assertEqual(items[0]["id"], "first-verification")
        self.assertEqual(client._request.call_args.args[0], "/api/assistant/recommendations")

    def test_python_cli_exposes_recommendations_command(self):
        parsed = build_parser().parse_args(["recommendations"])
        self.assertEqual(parsed.command, "recommendations")

    def test_ai_plan_draft_uses_local_review_route_and_validates_inputs(self):
        client = ForgeClient()
        client._request = Mock(return_value={"draft": {
            "profile": "quick", "executed": False, "approvalRequired": True,
            "selectedChecks": [{"name": "node:test"}],
        }})
        result = client.ai_plan_draft("qwen2.5-coder:7b", "Run focused tests", profile="quick")
        self.assertFalse(result["executed"])
        self.assertTrue(result["approvalRequired"])
        self.assertEqual(client._request.call_args.args[0], "/api/ai/plan-draft")
        self.assertEqual(client._request.call_args.kwargs["payload"], {
            "model": "qwen2.5-coder:7b", "goal": "Run focused tests", "profile": "quick",
        })
        for args in [
            ("", "Run tests", "quick"),
            ("qwen", "", "quick"),
            ("qwen", "Run tests", "unknown"),
        ]:
            with self.subTest(args=args):
                with self.assertRaises(ValueError):
                    client.ai_plan_draft(args[0], args[1], profile=args[2])

    def test_python_cli_exposes_ai_plan_draft_command(self):
        parser = build_parser()
        parsed = parser.parse_args([
            "ai-plan", "--model", "qwen2.5-coder:7b", "--profile", "quick", "--goal", "Run tests",
        ])
        self.assertEqual(parsed.command, "ai-plan")
        self.assertEqual(parsed.model, "qwen2.5-coder:7b")
        self.assertEqual(parsed.profile, "quick")
        self.assertEqual(parsed.goal, "Run tests")

    def test_python_cli_exposes_matching_control_plane_commands(self):
        parser = build_parser()
        parsed = parser.parse_args(["compare-traces", "baseline", "candidate", "--max-regressions", "2"])
        self.assertEqual(parsed.command, "compare-traces")
        self.assertEqual(parsed.max_regressions, 2)
        parsed = parser.parse_args(["policy-rule", "deny", "add", "shell.exec", "--yes"])
        self.assertEqual(parsed.effect, "deny")
        self.assertTrue(parsed.yes)
        parsed = parser.parse_args(["candidate-build", "--no-debian", "--yes"])
        self.assertEqual(parsed.command, "candidate-build")
        self.assertTrue(parsed.no_debian)
        parsed = parser.parse_args([
            "settings", "--theme", "afternoon", "--afternoon-start", "13:30",
        ])
        self.assertEqual(parsed.theme, "afternoon")
        self.assertEqual(parsed.afternoon_start, "13:30")



    def test_save_execution_profile_persists_worker_limit(self):
        client = ForgeClient()
        client._request = Mock(return_value={"profile": {"name": "pre-merge", "concurrency": 4}})
        result = client.save_execution_profile(
            "pre-merge",
            profile="quick",
            timeout_seconds=45,
            retries=1,
            concurrency=4,
            only=["node:test"],
        )
        self.assertEqual(result["concurrency"], 4)
        client._request.assert_called_once_with(
            "/api/profiles",
            method="POST",
            payload={
                "name": "pre-merge",
                "description": "",
                "profile": "quick",
                "timeoutSeconds": 45,
                "retries": 1,
                "concurrency": 4,
                "only": ["node:test"],
            },
        )
        client._request.reset_mock()
        with self.assertRaisesRegex(ValueError, "concurrency"):
            client.save_execution_profile("invalid", concurrency=9, only=["node:test"])
        client._request.assert_not_called()


    def test_resource_budget_client_validates_and_updates_workspace_limits(self):
        client = ForgeClient()
        current = {
            "maxConcurrency": 8,
            "maxCheckTimeoutSeconds": 1800,
            "maxOutputBytes": 2097152,
            "maxChecksPerRun": 500,
        }
        client._request = Mock(return_value={"resourceBudget": current})
        self.assertEqual(client.resource_budget(), current)
        client._request.assert_called_once_with("/api/resource-budget")
        client._request.reset_mock()
        updated = {**current, "maxConcurrency": 3, "maxOutputBytes": 4096}
        client._request.return_value = {"resourceBudget": updated}
        self.assertEqual(
            client.update_resource_budget(maxConcurrency=3, maxOutputBytes=4096),
            updated,
        )
        client._request.assert_called_once_with(
            "/api/resource-budget",
            method="PUT",
            payload={"maxConcurrency": 3, "maxOutputBytes": 4096},
        )
        client._request.reset_mock()
        for changes in (
            {"maxConcurrency": 0},
            {"maxConcurrency": 9},
            {"maxOutputBytes": 100},
            {"unknownLimit": 1},
            {},
        ):
            with self.subTest(changes=changes):
                with self.assertRaises(ValueError):
                    client.update_resource_budget(**changes)
        client._request.assert_not_called()

    def test_python_cli_exposes_resource_budget_management(self):
        parsed = build_parser().parse_args([
            "resource-budget",
            "--max-concurrency", "3",
            "--max-check-timeout-seconds", "90",
            "--max-output-bytes", "8192",
            "--max-checks-per-run", "25",
        ])
        self.assertEqual(parsed.command, "resource-budget")
        self.assertEqual(parsed.max_concurrency, 3)
        self.assertEqual(parsed.max_check_timeout_seconds, 90)
        self.assertEqual(parsed.max_output_bytes, 8192)
        self.assertEqual(parsed.max_checks_per_run, 25)


    def test_plan_and_trace_exports_return_portable_content(self):
        client = ForgeClient()
        trace_id = "7a568ef1-b76c-4237-a8d3-785bcb2d9341"
        client._request = Mock(side_effect=[
            {"filename": "forge-execution-plan.json", "content": '{"type":"forge.execution-plan"}'},
            {"filename": "forge-execution-" + trace_id + ".csv", "content": "traceId,check,status\\n"},
        ])
        plan = client.export_plan(
            profile="quick", timeout=45, retries=1, concurrency=3, only=["node:test"],
        )
        self.assertIn("forge.execution-plan", plan)
        exported = client.export_trace(trace_id, format="csv")
        self.assertIn("traceId,check,status", exported)
        self.assertIn("/api/export/plan?", client._request.call_args_list[0].args[0])
        self.assertIn("concurrency=3", client._request.call_args_list[0].args[0])
        self.assertEqual(
            client._request.call_args_list[1].args[0],
            "/api/export/traces/" + trace_id + "?format=csv",
        )

    def test_export_methods_reject_invalid_inputs_before_network(self):
        client = ForgeClient()
        client._request = Mock()
        with self.assertRaisesRegex(ValueError, "UUID"):
            client.export_trace("../secrets")
        with self.assertRaisesRegex(ValueError, "format"):
            client.export_trace("7a568ef1-b76c-4237-a8d3-785bcb2d9341", format="yaml")
        with self.assertRaisesRegex(ValueError, "concurrency"):
            client.export_plan(concurrency=9)
        with self.assertRaisesRegex(ValueError, "selected check"):
            client.export_plan(only=["../secret"])
        client._request.assert_not_called()

    def test_python_cli_exposes_export_plan_and_trace_formats(self):
        parser = build_parser()
        plan = parser.parse_args(["export", "plan", "--profile", "release", "--concurrency", "4"])
        self.assertEqual(plan.export_action, "plan")
        self.assertEqual(plan.profile, "release")
        self.assertEqual(plan.concurrency, 4)
        trace = parser.parse_args([
            "export", "trace", "7a568ef1-b76c-4237-a8d3-785bcb2d9341", "--format", "junit",
        ])
        self.assertEqual(trace.export_action, "trace")
        self.assertEqual(trace.format, "junit")

if __name__ == "__main__":
    unittest.main()
