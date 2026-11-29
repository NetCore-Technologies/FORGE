import pathlib
import sys
import unittest
from unittest.mock import Mock

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[2] / "python"))

from forge_sdk import ForgeClient
from forge_sdk.cli import build_parser


class ManualApprovalTests(unittest.TestCase):
    def test_sdk_verification_calls_attach_explicit_python_approval(self):
        client = ForgeClient()
        client._request = Mock(return_value={"run": {"id": "run-id", "status": "queued"}})

        client.run_verification(profile="quick", approved=True)
        self.assertEqual(client._request.call_args.kwargs["payload"]["approvalGranted"], True)
        self.assertEqual(client._request.call_args.kwargs["payload"]["approvalMethod"], "python-sdk")

        client.run_execution_profile("release-pack", approved=True)
        self.assertEqual(client._request.call_args.kwargs["payload"], {
            "profileName": "release-pack",
            "approvalGranted": True,
            "approvalMethod": "python-sdk",
        })

    def test_sdk_run_methods_do_not_claim_approval_by_default_and_validate_flag(self):
        client = ForgeClient()
        client._request = Mock(return_value={"run": {"id": "run-id", "status": "queued"}})
        client.run_verification(profile="quick")
        self.assertNotIn("approvalGranted", client._request.call_args.kwargs["payload"])

        client.run_execution_profile("quick-pack")
        self.assertNotIn("approvalGranted", client._request.call_args.kwargs["payload"])

        with self.assertRaises(ValueError):
            client.run_verification(approved="yes")
        with self.assertRaises(ValueError):
            client.run_execution_profile("quick-pack", approved=1)

    def test_python_cli_requires_explicit_approve_flag(self):
        parser = build_parser()
        run = parser.parse_args(["run", "--profile", "quick", "--approve"])
        self.assertTrue(run.approve)
        profile = parser.parse_args(["profiles", "run", "release-pack", "--approve"])
        self.assertTrue(profile.approve)


if __name__ == "__main__":
    unittest.main()
