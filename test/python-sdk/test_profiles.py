import pathlib
import sys
import unittest
from unittest.mock import Mock

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[2] / "python"))

from forge_sdk import ForgeClient
from forge_sdk.cli import build_parser


class SavedExecutionProfileTests(unittest.TestCase):
    def test_client_lists_saves_runs_and_deletes_execution_profiles(self):
        client = ForgeClient()
        client._request = Mock(side_effect=[
            {"profiles": [{"name": "pre-merge"}]},
            {"profile": {"name": "pre-merge", "only": ["node:test"]}},
            {"run": {"id": "7a568ef1-b76c-4237-a8d3-785bcb2d9341", "status": "queued"}},
            {"deleted": True, "name": "pre-merge"},
        ])
        self.assertEqual(client.execution_profiles()[0]["name"], "pre-merge")
        saved = client.save_execution_profile(
            "pre-merge",
            description="Fast checks",
            profile="quick",
            timeout_seconds=45,
            retries=1,
            concurrency=4,
            only=["node:test"],
        )
        self.assertEqual(saved["name"], "pre-merge")
        run = client.run_execution_profile("pre-merge")
        self.assertEqual(run["status"], "queued")
        self.assertTrue(client.delete_execution_profile("pre-merge")["deleted"])

        calls = client._request.call_args_list
        self.assertEqual(calls[0].args[0], "/api/profiles")
        self.assertEqual(calls[1].args[0], "/api/profiles")
        self.assertEqual(calls[1].kwargs["payload"], {
            "name": "pre-merge",
            "description": "Fast checks",
            "profile": "quick",
            "timeoutSeconds": 45,
            "retries": 1,
            "concurrency": 4,
            "only": ["node:test"],
        })
        self.assertEqual(calls[2].kwargs["payload"], {"profileName": "pre-merge"})
        self.assertEqual(calls[3].kwargs["method"], "DELETE")
        self.assertEqual(calls[3].args[0], "/api/profiles/pre-merge")

    def test_save_profile_uses_discovered_checks_when_selection_is_omitted(self):
        client = ForgeClient()
        client._request = Mock(side_effect=[
            {"checks": [{"name": "node:lint"}, {"name": "node:test"}]},
            {"profile": {"name": "standard-pack", "only": ["node:lint", "node:test"]}},
        ])
        saved = client.save_execution_profile("standard-pack")
        self.assertEqual(saved["only"], ["node:lint", "node:test"])
        self.assertIn("/api/engine/plan?", client._request.call_args_list[0].args[0])
        self.assertEqual(client._request.call_args_list[1].kwargs["payload"]["only"], ["node:lint", "node:test"])

    def test_profile_validation_rejects_unsafe_values_before_network(self):
        client = ForgeClient()
        client._request = Mock()
        invalid = [
            {"name": "../escape"},
            {"name": "with space"},
            {"name": "valid", "description": "x" * 241},
            {"name": "valid", "only": ["node:test", "node:test"]},
            {"name": "valid", "only": ["../secret"]},
            {"name": "valid", "timeout_seconds": 0},
            {"name": "valid", "retries": 4},
            {"name": "valid", "concurrency": 0},
            {"name": "valid", "concurrency": 9},
        ]
        for entry in invalid:
            with self.subTest(entry=entry):
                options = {key: value for key, value in entry.items() if key not in ("name",)}
                with self.assertRaises(ValueError):
                    client.save_execution_profile(entry.get("name", "valid"), **options)
        with self.assertRaisesRegex(ValueError, "at most 100"):
            client.save_execution_profile(
                "too-many-checks",
                only=[f"safe-check-{index}" for index in range(101)],
            )
        for operation in (
            lambda: client.run_execution_profile("../secret"),
            lambda: client.delete_execution_profile("../secret"),
        ):
            with self.assertRaises(ValueError):
                operation()
        client._request.assert_not_called()

    def test_python_cli_has_named_profile_lifecycle_commands(self):
        parser = build_parser()
        listed = parser.parse_args(["profiles", "list"])
        self.assertEqual(listed.profiles_action, "list")

        saved = parser.parse_args([
            "profiles", "save", "pre-merge", "--profile", "quick",
            "--timeout", "45", "--retries", "1", "--concurrency", "3", "--only", "node:test",
        ])
        self.assertEqual(saved.name, "pre-merge")
        self.assertEqual(saved.only, ["node:test"])
        self.assertEqual(saved.concurrency, 3)

        run = parser.parse_args(["profiles", "run", "pre-merge", "--no-wait"])
        self.assertTrue(run.no_wait)
        deleted = parser.parse_args(["profiles", "delete", "pre-merge"])
        self.assertEqual(deleted.name, "pre-merge")


if __name__ == "__main__":
    unittest.main()
