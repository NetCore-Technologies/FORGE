"""Small command-line client for a local FORGE Control Center."""

from __future__ import annotations

import argparse
import getpass
import json
import os
import pathlib
import sys
from typing import Any

from .client import ForgeClient, ForgeError


def cookie_path() -> pathlib.Path:
    if os.name == "nt":
        root = pathlib.Path(os.environ.get("APPDATA", pathlib.Path.home() / "AppData" / "Roaming"))
    else:
        root = pathlib.Path(os.environ.get("XDG_CONFIG_HOME", pathlib.Path.home() / ".config"))
    return root / "forge" / "python-cookies.txt"


def output(value: Any) -> None:
    print(json.dumps(value, indent=2, sort_keys=True))


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="forge-sdk", description="Python client for the local FORGE Control Center")
    parser.add_argument("--url", default="http://127.0.0.1:4820", help="Local Control Center URL")
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("status", help="Check first-boot and sign-in status")
    commands.add_parser("login", help="Sign in and save a protected local session cookie")
    setup = commands.add_parser("setup", help="Create the first local owner account")
    setup.add_argument("--username", required=True)
    setup.add_argument("--display-name", required=True)
    setup.add_argument("--workspace", default=str(pathlib.Path.cwd()))
    plan = commands.add_parser("plan", help="Infer a project verification plan")
    plan.add_argument("--profile", choices=("quick", "standard", "release"), default="standard")
    run = commands.add_parser("run", help="Start a project verification run")
    run.add_argument("--profile", choices=("quick", "standard", "release"), default="standard")
    run.add_argument("--timeout", type=int, default=120)
    traces = commands.add_parser("traces", help="List recent execution traces")
    traces.add_argument("--limit", type=int, default=20)
    trace = commands.add_parser("trace", help="Inspect one execution trace")
    trace.add_argument("trace_id")
    commands.add_parser("deploy", help="Inspect deployment readiness without publishing")
    commands.add_parser("scripts", help="List the package scripts available in the workspace")
    script = commands.add_parser("run-script", help="Run a declared project script after explicit confirmation")
    script.add_argument("name")
    commands.add_parser("logout", help="End the saved local session")
    return parser


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    client = ForgeClient(args.url, cookie_file=cookie_path())
    try:
        if args.command == "status":
            output(client.status())
        elif args.command == "setup":
            password = getpass.getpass("Choose a password (12+ characters): ")
            confirm = getpass.getpass("Confirm password: ")
            output(client.setup(args.username, args.display_name, password,
                                workspace_path=args.workspace, confirm_password=confirm))
        elif args.command == "login":
            username = input("Username: ").strip()
            password = getpass.getpass("Password: ")
            output(client.login(username, password))
        elif args.command == "plan":
            output(client.plan(profile=args.profile))
        elif args.command == "run":
            output(client.run_verification(profile=args.profile, timeout_seconds=args.timeout))
        elif args.command == "traces":
            output(client.traces(args.limit))
        elif args.command == "trace":
            output(client.trace(args.trace_id))
        elif args.command == "deploy":
            output(client.deployment_plan())
        elif args.command == "scripts":
            output(client.scripts())
        elif args.command == "run-script":
            scripts = {item["name"]: item for item in client.scripts()}
            if args.name not in scripts:
                raise ForgeError("That script is not declared in the selected workspace.")
            script = scripts[args.name]
            print("Command:", script.get("name"), script.get("command"))
            approval = input("Run this project script? [y/N] ").strip().lower()
            if approval not in ("y", "yes"):
                print("Cancelled.")
                return 0
            output(client.run_script(args.name, confirmed=True))
        elif args.command == "logout":
            output(client.logout())
        return 0
    except (ForgeError, ValueError) as error:
        print("forge-sdk:", error, file=sys.stderr)
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
