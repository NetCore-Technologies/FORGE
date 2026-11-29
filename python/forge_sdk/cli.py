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
    plan.add_argument("--timeout", type=int, default=120)
    plan.add_argument("--retries", type=int, default=0)
    plan.add_argument("--concurrency", type=int, default=1, help="Maximum simultaneous checks (1..8)")
    plan.add_argument("--only", action="append", metavar="CHECK", help="Include one discovered check (repeat to select multiple)")
    run = commands.add_parser("run", help="Start a project verification run")
    run.add_argument("--profile", choices=("quick", "standard", "release"), default="standard")
    run.add_argument("--timeout", type=int, default=120)
    run.add_argument("--retries", type=int, default=0)
    run.add_argument("--concurrency", type=int, default=1, help="Maximum simultaneous checks (1..8)")
    run.add_argument("--approve", action="store_true", help="Approve a workspace-protected run after reviewing its plan")
    run.add_argument("--only", action="append", metavar="CHECK", help="Run one discovered check (repeat to select multiple)")
    run.add_argument("--no-wait", action="store_true", help="Return immediately after queuing the execution")
    run.add_argument("--wait-timeout", type=int, default=3600, help="Maximum seconds to wait for completion (default: 3600)")
    cancel = commands.add_parser("cancel", help="Request cancellation of an active verification run")
    cancel.add_argument("run_id")
    traces = commands.add_parser("traces", help="List recent execution traces")
    traces.add_argument("--limit", type=int, default=20)
    trace = commands.add_parser("trace", help="Inspect one execution trace")
    trace.add_argument("trace_id")
    roadmap = commands.add_parser("roadmap", help="Search the canonical 1,000-feature product roadmap")
    roadmap.add_argument("--search", default="", help="Search by feature ID or title")
    roadmap.add_argument("--status", choices=("all", "complete", "planned"), default="all")
    roadmap.add_argument("--domain", type=int, choices=range(1, 21), metavar="1..20")
    roadmap.add_argument("--limit", type=int, default=1000, help="Maximum returned features (1..1000)")
    commands.add_parser("recommendations", help="Suggest next steps from local project, trace and deployment state")
    commands.add_parser("deploy", help="Inspect deployment readiness without publishing")
    commands.add_parser("scripts", help="List the package scripts available in the workspace")
    script = commands.add_parser("run-script", help="Run a declared project script after explicit confirmation")
    script.add_argument("name")
    script.add_argument("--timeout", type=int, default=600)
    script.add_argument("--retries", type=int, default=0)
    script.add_argument("--no-wait", action="store_true", help="Return immediately after queuing the script")
    script.add_argument("--wait-timeout", type=int, default=3600, help="Maximum seconds to wait for completion (default: 3600)")
    export = commands.add_parser("export", help="Export a portable plan or redacted execution result")
    export_commands = export.add_subparsers(dest="export_action", required=True)
    export_plan = export_commands.add_parser("plan", help="Export the inferred plan as JSON")
    export_plan.add_argument("--profile", choices=("quick", "standard", "release"), default="standard")
    export_plan.add_argument("--timeout", type=int, default=120)
    export_plan.add_argument("--retries", type=int, default=0)
    export_plan.add_argument("--concurrency", type=int, choices=range(1, 9), default=1)
    export_plan.add_argument("--only", action="append", metavar="CHECK")
    export_trace = export_commands.add_parser("trace", help="Export a trace as JSON, CSV or JUnit XML")
    export_trace.add_argument("trace_id")
    export_trace.add_argument("--format", choices=("json", "csv", "junit"), default="json")
    compare = commands.add_parser("compare-traces", help="Compare two execution traces against regression budgets")
    compare.add_argument("baseline")
    compare.add_argument("candidate")
    compare.add_argument("--max-regressions", type=int, default=0)
    compare.add_argument("--max-score-drop", type=int, default=0)
    compare.add_argument("--max-runtime-increase-percent", type=int, default=100)
    policy_check = commands.add_parser("policy-evaluate", help="Evaluate a tool against the local policy")
    policy_check.add_argument("tool")
    policy_rule = commands.add_parser("policy-rule", help="Add or remove a local allow/deny rule")
    policy_rule.add_argument("effect", choices=("allow", "deny"))
    policy_rule.add_argument("operation", choices=("add", "remove"))
    policy_rule.add_argument("pattern")
    policy_rule.add_argument("--yes", action="store_true", help="Confirm the policy change without prompting")
    exec_profiles = commands.add_parser("profiles", help="Manage reusable named execution profiles")
    profile_commands = exec_profiles.add_subparsers(dest="profiles_action", required=True)
    profile_commands.add_parser("list", help="List saved execution profiles")
    save_profile = profile_commands.add_parser("save", help="Save a named pack of discovered checks")
    save_profile.add_argument("name")
    save_profile.add_argument("--description", default="")
    save_profile.add_argument("--profile", choices=("quick", "standard", "release"), default="standard")
    save_profile.add_argument("--timeout", type=int, default=120)
    save_profile.add_argument("--retries", type=int, default=0)
    save_profile.add_argument("--concurrency", type=int, choices=range(1, 9), default=1, help="Maximum checks running in parallel (1–8)")
    save_profile.add_argument("--only", action="append", metavar="CHECK", help="Include one discovered check (repeat to select multiple)")
    run_profile = profile_commands.add_parser("run", help="Run a saved execution profile")
    run_profile.add_argument("name")
    run_profile.add_argument("--no-wait", action="store_true")
    run_profile.add_argument("--approve", action="store_true", help="Approve a workspace-protected saved profile run")
    run_profile.add_argument("--wait-timeout", type=int, default=3600)
    delete_profile = profile_commands.add_parser("delete", help="Delete a saved execution profile")
    delete_profile.add_argument("name")
    profile = commands.add_parser("profile", help="Update the local owner display name")
    profile.add_argument("--display-name", required=True)
    commands.add_parser("password", help="Change the local owner password and revoke active sessions")
    settings = commands.add_parser("settings", help="Show or update Control Center settings")
    settings.add_argument("--theme", choices=("auto", "morning", "afternoon", "evening"))
    settings.add_argument("--morning-start")
    settings.add_argument("--afternoon-start")
    settings.add_argument("--evening-start")
    settings.add_argument("--session-timeout", type=int)
    settings.add_argument("--workspace")
    ai_plan = commands.add_parser("ai-plan", help="Draft a human-reviewed verification plan with local Ollama")
    ai_plan.add_argument("--model", required=True)
    ai_plan.add_argument("--profile", choices=("quick", "standard", "release"), default="standard")
    ai_plan.add_argument("--goal", help="Planning goal text (defaults to stdin)")
    budget = commands.add_parser("resource-budget", help="Show or update this workspace's execution limits")
    budget.add_argument("--max-concurrency", type=int, choices=range(1, 9))
    budget.add_argument("--max-check-timeout-seconds", type=int)
    budget.add_argument("--max-output-bytes", type=int)
    budget.add_argument("--max-checks-per-run", type=int, choices=range(1, 501))
    commands.add_parser("ai-status", help="Inspect the local Ollama provider")
    ai_explain = commands.add_parser("ai-explain", help="Ask a local Ollama model for an explanation")
    ai_explain.add_argument("--model", required=True)
    ai_explain.add_argument("--prompt", help="Prompt text (defaults to stdin)")
    commands.add_parser("candidate-plan", help="Review local release-candidate build gates")
    commands.add_parser("candidates", help="List local unsigned release candidates")
    candidate_verify = commands.add_parser("candidate-verify", help="Verify a local candidate by ID")
    candidate_verify.add_argument("candidate_id")
    candidate_build = commands.add_parser("candidate-build", help="Build a local unsigned release candidate")
    candidate_build.add_argument("--no-debian", action="store_true")
    candidate_build.add_argument("--yes", action="store_true", help="Confirm the local build without prompting")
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
            output(client.plan(
                profile=args.profile, timeout=args.timeout, retries=args.retries,
                concurrency=args.concurrency, only=args.only,
            ))
        elif args.command == "run":
            if not 1 <= args.wait_timeout <= 86400:
                raise ForgeError("--wait-timeout must be between 1 and 86400 seconds.")
            accepted = client.run_verification(
                profile=args.profile,
                timeout_seconds=args.timeout,
                retries=args.retries,
                concurrency=args.concurrency,
                only=args.only,
                approved=args.approve,
            )
            result = accepted if args.no_wait else client.wait_for_run(
                accepted["id"], timeout_seconds=args.wait_timeout
            )
            output(result)
            if result.get("status") in ("failed", "cancelled", "error"):
                return 1
        elif args.command == "cancel":
            output(client.cancel_run(args.run_id))
        elif args.command == "traces":
            output(client.traces(args.limit))
        elif args.command == "trace":
            output(client.trace(args.trace_id))
        elif args.command == "resource-budget":
            limits = {
                "maxConcurrency": args.max_concurrency,
                "maxCheckTimeoutSeconds": args.max_check_timeout_seconds,
                "maxOutputBytes": args.max_output_bytes,
                "maxChecksPerRun": args.max_checks_per_run,
            }
            changes = {key: value for key, value in limits.items() if value is not None}
            output(client.update_resource_budget(**changes) if changes else client.resource_budget())
        elif args.command == "deploy":
            output(client.deployment_plan())
        elif args.command == "scripts":
            output(client.scripts())
        elif args.command == "run-script":
            if not 1 <= args.wait_timeout <= 86400:
                raise ForgeError("--wait-timeout must be between 1 and 86400 seconds.")
            if not 1 <= args.timeout <= 1800 or not 0 <= args.retries <= 3:
                raise ForgeError("--timeout must be 1–1800 seconds and --retries must be 0–3.")
            scripts = {item["name"]: item for item in client.scripts()}
            if args.name not in scripts:
                raise ForgeError("That script is not declared in the selected workspace.")
            script = scripts[args.name]
            print("Command:", script.get("name"), script.get("command"))
            approval = input("Run this project script? [y/N] ").strip().lower()
            if approval not in ("y", "yes"):
                print("Cancelled.")
                return 0
            accepted = client.run_script(
                args.name, confirmed=True, timeout_seconds=args.timeout, retries=args.retries,
            )
            result = accepted if args.no_wait else client.wait_for_run(
                accepted["id"], timeout_seconds=args.wait_timeout
            )
            output(result)
            if result.get("status") in ("failed", "cancelled", "error"):
                return 1
        elif args.command == "export":
            if args.export_action == "plan":
                content = client.export_plan(
                    profile=args.profile,
                    timeout=args.timeout,
                    retries=args.retries,
                    concurrency=args.concurrency,
                    only=args.only,
                )
            else:
                content = client.export_trace(args.trace_id, format=args.format)
            sys.stdout.write(content)
        elif args.command == "compare-traces":
            output(client.compare_traces(
                args.baseline,
                args.candidate,
                max_regressions=args.max_regressions,
                max_score_drop=args.max_score_drop,
                max_runtime_increase_percent=args.max_runtime_increase_percent,
            ))
        elif args.command == "policy-evaluate":
            output(client.evaluate_policy(args.tool))
        elif args.command == "policy-rule":
            print(f"{args.operation.upper()} {args.effect} rule: {args.pattern}")
            approval = "yes" if args.yes else input("Apply this policy change? [y/N] ").strip().lower()
            if approval not in ("y", "yes"):
                print("Cancelled.")
                return 0
            output(client.update_policy_rule(args.effect, args.operation, args.pattern))
        elif args.command == "profiles":
            if args.profiles_action == "list":
                output(client.execution_profiles())
            elif args.profiles_action == "save":
                output(client.save_execution_profile(
                    args.name,
                    description=args.description,
                    profile=args.profile,
                    timeout_seconds=args.timeout,
                    retries=args.retries,
                    concurrency=args.concurrency,
                    only=args.only,
                ))
            elif args.profiles_action == "delete":
                output(client.delete_execution_profile(args.name))
            elif args.profiles_action == "run":
                if not 1 <= args.wait_timeout <= 86400:
                    raise ForgeError("--wait-timeout must be between 1 and 86400 seconds.")
                accepted = client.run_execution_profile(args.name, approved=args.approve)
                result = accepted if args.no_wait else client.wait_for_run(
                    accepted["id"], timeout_seconds=args.wait_timeout,
                )
                output(result)
                if result.get("status") in ("failed", "cancelled", "error"):
                    return 1
        elif args.command == "profile":
            output(client.update_profile(args.display_name))
        elif args.command == "password":
            current = getpass.getpass("Current password: ")
            new = getpass.getpass("New password (12+ characters): ")
            confirm = getpass.getpass("Confirm new password: ")
            output(client.change_password(current, new, confirm_password=confirm))
        elif args.command == "settings":
            changes = {
                key: value for key, value in {
                    "theme": args.theme,
                    "morningStart": args.morning_start,
                    "afternoonStart": args.afternoon_start,
                    "eveningStart": args.evening_start,
                    "sessionTimeoutMinutes": args.session_timeout,
                    "workspacePath": args.workspace,
                }.items() if value is not None
            }
            output(client.update_settings(**changes) if changes else client.settings())
        elif args.command == "roadmap":
            output(client.roadmap(
                query=args.search, status=args.status, domain=args.domain, limit=args.limit,
            ))
        elif args.command == "recommendations":
            output(client.recommendations())
        elif args.command == "ai-plan":
            goal = args.goal if args.goal is not None else sys.stdin.read()
            if not goal.strip():
                raise ForgeError("Provide a planning goal with --goal or standard input.")
            output(client.ai_plan_draft(args.model, goal, profile=args.profile))
        elif args.command == "ai-status":
            output(client.ai_status())
        elif args.command == "ai-explain":
            prompt = args.prompt if args.prompt is not None else sys.stdin.read()
            if not prompt.strip():
                raise ForgeError("Provide a prompt with --prompt or standard input.")
            output({"model": args.model, "provider": "ollama", "localOnly": True,
                    "response": client.ai_explain(args.model, prompt)})
        elif args.command == "candidate-plan":
            output(client.release_candidate_plan())
        elif args.command == "candidates":
            output(client.release_candidates())
        elif args.command == "candidate-verify":
            output(client.verify_release_candidate(args.candidate_id))
        elif args.command == "candidate-build":
            approval = "yes" if args.yes else input(
                "Build a local unsigned candidate only (no release or publication)? [y/N] "
            ).strip().lower()
            if approval not in ("y", "yes"):
                print("Cancelled.")
                return 0
            output(client.build_release_candidate(confirmed=True, include_debian=not args.no_debian))
        elif args.command == "logout":
            output(client.logout())
        return 0
    except (ForgeError, ValueError) as error:
        print("forge-sdk:", error, file=sys.stderr)
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
