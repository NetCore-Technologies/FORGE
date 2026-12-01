"""Standard-library client for the local FORGE Control Center."""

from __future__ import annotations

import http.cookiejar
import json
import os
import pathlib
import re
import time
import urllib.error
import urllib.parse
import urllib.request
from typing import Any


class ForgeError(RuntimeError):
    """Raised when the local FORGE API rejects a request."""


def _validate_execution_options(
    profile: str,
    timeout: int,
    retries: int,
    only: list[str] | None,
) -> list[str] | None:
    """Validate execution limits before sending a request to the local API."""
    if profile not in ("quick", "standard", "release"):
        raise ValueError("profile must be quick, standard or release.")
    if isinstance(timeout, bool) or not isinstance(timeout, int) or not 1 <= timeout <= 1800:
        raise ValueError("timeout must be an integer between 1 and 1800 seconds.")
    if isinstance(retries, bool) or not isinstance(retries, int) or not 0 <= retries <= 3:
        raise ValueError("retries must be an integer between 0 and 3.")
    if only is None:
        return None
    if not isinstance(only, list) or len(only) > 100:
        raise ValueError("only must be a list containing at most 100 check names.")
    normalized: list[str] = []
    for name in only:
        if (
            not isinstance(name, str)
            or not name
            or name != name.strip()
            or len(name) > 128
            or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9:_-]{0,127}", name)
        ):
            raise ValueError("each selected check must be a safe discovered identifier of at most 128 characters.")
        if name in normalized:
            raise ValueError("selected check names must be unique.")
        normalized.append(name)
    return normalized or None


def _validate_concurrency(concurrency: int) -> int:
    """Validate the maximum number of simultaneously running project checks."""
    if isinstance(concurrency, bool) or not isinstance(concurrency, int) or not 1 <= concurrency <= 8:
        raise ValueError("concurrency must be an integer between 1 and 8.")
    return concurrency


class ForgeClient:
    """Authenticated client for a loopback FORGE Control Center.

    The base URL is deliberately restricted to 127.0.0.1. The client stores
    only the session cookie (never the password) in an optional 0600 cookie
    jar so the command-line entry point can reuse a login.
    """

    def __init__(
        self,
        base_url: str = "http://127.0.0.1:4820",
        *,
        timeout: float = 30.0,
        cookie_file: str | os.PathLike[str] | None = None,
    ) -> None:
        parsed = urllib.parse.urlsplit(base_url)
        if (
            parsed.scheme != "http"
            or parsed.hostname != "127.0.0.1"
            or parsed.username is not None
            or parsed.password is not None
            or parsed.path not in ("", "/")
            or parsed.query
            or parsed.fragment
            or parsed.port is None
        ):
            raise ValueError("FORGE SDK accepts only http://127.0.0.1:<port> loopback URLs.")
        if not 0 < parsed.port < 65536:
            raise ValueError("Control Center port must be between 1 and 65535.")
        if timeout <= 0:
            raise ValueError("timeout must be greater than zero.")

        self.base_url = f"http://127.0.0.1:{parsed.port}"
        self.timeout = float(timeout)
        self.cookie_file = pathlib.Path(cookie_file).expanduser() if cookie_file else None
        self.cookie_jar = http.cookiejar.CookieJar()
        if self.cookie_file and self.cookie_file.exists():
            self._load_cookies()
        self.opener = urllib.request.build_opener(
            urllib.request.HTTPCookieProcessor(self.cookie_jar)
        )

    def _load_cookies(self) -> None:
        assert self.cookie_file is not None
        # MozillaCookieJar is compatible with the standard CookieJar handler.
        jar = http.cookiejar.MozillaCookieJar(str(self.cookie_file))
        try:
            jar.load(ignore_discard=True, ignore_expires=True)
        except (OSError, http.cookiejar.LoadError):
            # An unreadable or absent cookie file is an empty session; login can recreate it.
            return
        for cookie in jar:
            self.cookie_jar.set_cookie(cookie)

    def _save_cookies(self) -> None:
        if not self.cookie_file:
            return
        self.cookie_file.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        try:
            os.chmod(self.cookie_file.parent, 0o700)
        except OSError as cause:
            raise ForgeError(
                "Cannot secure the saved cookie directory permissions; cookie persistence was skipped."
            ) from cause
        jar = http.cookiejar.MozillaCookieJar(str(self.cookie_file))
        for cookie in self.cookie_jar:
            jar.set_cookie(cookie)
        jar.save(ignore_discard=True, ignore_expires=True)
        try:
            os.chmod(self.cookie_file, 0o600)
        except OSError as cause:
            try:
                self.cookie_file.unlink(missing_ok=True)
            except OSError as cleanup_error:
                raise ForgeError(
                    "Cannot secure saved cookie permissions and could not remove the cookie file."
                ) from cleanup_error
            raise ForgeError(
                "Cannot secure saved cookie permissions; cookie persistence was removed."
            ) from cause

    def _request(
        self,
        endpoint: str,
        *,
        method: str = "GET",
        payload: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        if not endpoint.startswith("/") or endpoint.startswith("//"):
            raise ValueError("API endpoint must be an absolute local path.")
        body = None if payload is None else json.dumps(payload).encode("utf-8")
        headers = {
            "Accept": "application/json",
            "Origin": self.base_url,
        }
        if body is not None:
            headers["Content-Type"] = "application/json"
        request = urllib.request.Request(
            self.base_url + endpoint,
            data=body,
            headers=headers,
            method=method,
        )
        try:
            with self.opener.open(request, timeout=self.timeout) as response:
                content = response.read(2 * 1024 * 1024 + 1)
                if len(content) > 2 * 1024 * 1024:
                    raise ForgeError("FORGE API response exceeded the 2 MiB client safety limit.")
                result = json.loads(content.decode("utf-8")) if content else {}
                self._save_cookies()
                if not isinstance(result, dict):
                    raise ForgeError("FORGE API returned an unexpected response.")
                return result
        except urllib.error.HTTPError as error:
            content = error.read(64 * 1024)
            try:
                details = json.loads(content.decode("utf-8"))
            except (UnicodeDecodeError, json.JSONDecodeError):
                details = {}
            message = details.get("error") if isinstance(details, dict) else None
            if error.code == 401:
                raise ForgeError(message or "Sign in to the local FORGE Control Center first.") from error
            raise ForgeError(message or f"FORGE API returned HTTP {error.code}.") from error
        except urllib.error.URLError as error:
            raise ForgeError(f"Could not connect to {self.base_url}: {error.reason}") from error

    def status(self) -> dict[str, Any]:
        return self._request("/api/auth/status")

    def setup(
        self,
        username: str,
        display_name: str,
        password: str,
        *,
        workspace_path: str | os.PathLike[str] | None = None,
        theme: str = "auto",
        session_timeout_minutes: int = 60,
        confirm_password: str | None = None,
    ) -> dict[str, Any]:
        selected_path = str(pathlib.Path(workspace_path or pathlib.Path.cwd()).expanduser().resolve())
        return self._request(
            "/api/auth/setup",
            method="POST",
            payload={
                "username": username,
                "displayName": display_name,
                "password": password,
                "confirmPassword": confirm_password if confirm_password is not None else password,
                "settings": {
                    "workspacePath": selected_path,
                    "theme": theme,
                    "sessionTimeoutMinutes": session_timeout_minutes,
                },
            },
        )

    def login(self, username: str, password: str) -> dict[str, Any]:
        return self._request(
            "/api/auth/login",
            method="POST",
            payload={"username": username, "password": password},
        )

    def _clear_saved_session(self) -> None:
        self.cookie_jar.clear()
        if self.cookie_file:
            self.cookie_file.unlink(missing_ok=True)

    def logout(self) -> dict[str, Any]:
        result = self._request("/api/auth/logout", method="POST", payload={})
        self._clear_saved_session()
        return result

    def update_profile(self, display_name: str) -> dict[str, Any]:
        """Update the local owner's display name."""
        if not isinstance(display_name, str) or not display_name.strip() or len(display_name) > 80:
            raise ValueError("display_name must contain 1–80 characters.")
        return self._request(
            "/api/auth/profile",
            method="PUT",
            payload={"displayName": display_name.strip()},
        )["user"]

    def change_password(
        self,
        current_password: str,
        new_password: str,
        *,
        confirm_password: str | None = None,
    ) -> dict[str, Any]:
        """Change the owner password and clear this client's revoked session."""
        confirmation = confirm_password if confirm_password is not None else new_password
        if not isinstance(new_password, str) or len(new_password) < 12 or len(new_password) > 256:
            raise ValueError("new_password must contain 12–256 characters.")
        if confirmation != new_password:
            raise ValueError("confirm_password must match new_password.")
        result = self._request(
            "/api/auth/password",
            method="POST",
            payload={
                "currentPassword": current_password,
                "newPassword": new_password,
                "confirmPassword": confirmation,
            },
        )
        self._clear_saved_session()
        return result

    def me(self) -> dict[str, Any]:
        return self._request("/api/auth/me")

    def overview(self) -> dict[str, Any]:
        return self._request("/api/overview")

    def settings(self) -> dict[str, Any]:
        return self._request("/api/settings")["settings"]

    def resource_budget(self) -> dict[str, int]:
        """Return the current workspace execution resource limits."""
        return self._request("/api/resource-budget")["resourceBudget"]

    def update_resource_budget(self, **limits: int) -> dict[str, int]:
        """Update one or more bounded workspace execution resource limits."""
        bounds = {
            "maxConcurrency": (1, 8),
            "maxCheckTimeoutSeconds": (1, 1800),
            "maxOutputBytes": (1024, 16 * 1024 * 1024),
            "maxChecksPerRun": (1, 500),
        }
        if not limits:
            raise ValueError("Provide at least one resource budget limit.")
        unexpected = set(limits) - set(bounds)
        if unexpected:
            raise ValueError("Unsupported resource budget field(s): " + ", ".join(sorted(unexpected)))
        for key, value in limits.items():
            minimum, maximum = bounds[key]
            if isinstance(value, bool) or not isinstance(value, int) or not minimum <= value <= maximum:
                raise ValueError(f"{key} must be an integer between {minimum} and {maximum}.")
        return self._request("/api/resource-budget", method="PUT", payload=limits)["resourceBudget"]

    def update_settings(self, **settings: Any) -> dict[str, Any]:
        return self._request("/api/settings", method="PUT", payload=settings)["settings"]

    def evaluate_policy(self, tool: str) -> dict[str, Any]:
        """Evaluate one tool identifier against the local default-deny policy."""
        if not isinstance(tool, str) or len(tool) > 128:
            raise ValueError("tool must be a string of at most 128 characters.")
        endpoint = "/api/policy/evaluate?" + urllib.parse.urlencode({"tool": tool})
        return self._request(endpoint)

    def update_policy_rule(self, effect: str, operation: str, pattern: str) -> dict[str, Any]:
        """Add or remove one allow/deny pattern from the local policy."""
        if effect not in ("allow", "deny"):
            raise ValueError("effect must be allow or deny.")
        if operation not in ("add", "remove"):
            raise ValueError("operation must be add or remove.")
        if not isinstance(pattern, str) or not pattern.strip() or len(pattern) > 128:
            raise ValueError("pattern must contain 1–128 characters.")
        return self._request(
            "/api/policy/rules",
            method="POST",
            payload={"effect": effect, "operation": operation, "pattern": pattern.strip().lower()},
        )["policy"]

    def plan(
        self,
        *,
        profile: str = "standard",
        timeout: int = 120,
        retries: int = 0,
        concurrency: int = 1,
        only: list[str] | None = None,
    ) -> dict[str, Any]:
        selected = _validate_execution_options(profile, timeout, retries, only)
        _validate_concurrency(concurrency)
        query = urllib.parse.urlencode({
            "profile": profile,
            "timeout": timeout,
            "retries": retries,
            "concurrency": concurrency,
            **({"only": ",".join(selected)} if selected else {}),
        })
        return self._request("/api/engine/plan?" + query)

    def run_verification(
        self,
        *,
        profile: str = "standard",
        timeout_seconds: int = 120,
        retries: int = 0,
        concurrency: int = 1,
        only: list[str] | None = None,
        approved: bool = False,
    ) -> dict[str, Any]:
        if not isinstance(approved, bool):
            raise ValueError("approved must be a boolean; set it to True only after reviewing the inferred plan.")
        selected = _validate_execution_options(profile, timeout_seconds, retries, only)
        _validate_concurrency(concurrency)
        return self._request(
            "/api/verification-runs",
            method="POST",
            payload={
                "profile": profile,
                "timeoutSeconds": timeout_seconds,
                "retries": retries,
                "concurrency": concurrency,
                **({"only": ",".join(selected)} if selected else {}),
                **({"approvalGranted": True, "approvalMethod": "python-sdk"} if approved else {}),
            },
        )["run"]

    def cancel_run(self, run_id: str) -> dict[str, Any]:
        """Request cancellation of a queued or running verification task."""
        if not isinstance(run_id, str) or not re.fullmatch(
            r"[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}",
            run_id,
            re.IGNORECASE,
        ):
            raise ValueError("run_id must be a valid FORGE execution UUID.")
        return self._request(
            "/api/verification-runs/" + urllib.parse.quote(run_id, safe="-") + "/cancel",
            method="POST",
            payload={},
        )["run"]

    def run_status(self, run_id: str) -> dict[str, Any]:
        """Read one queued, active or completed execution by its UUID."""
        if not isinstance(run_id, str) or not re.fullmatch(
            r"[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}",
            run_id,
            re.IGNORECASE,
        ):
            raise ValueError("run_id must be a valid FORGE execution UUID.")
        return self._request(
            "/api/verification-runs/" + urllib.parse.quote(run_id, safe="-")
        )["run"]

    def wait_for_run(
        self,
        run_id: str,
        *,
        timeout_seconds: int = 3600,
        poll_interval: float = 0.5,
    ) -> dict[str, Any]:
        """Wait for a queued execution to finish; raise TimeoutError at the deadline."""
        if isinstance(timeout_seconds, bool) or not isinstance(timeout_seconds, int) or not 1 <= timeout_seconds <= 86400:
            raise ValueError("timeout_seconds must be an integer between 1 and 86400.")
        if isinstance(poll_interval, bool) or not isinstance(poll_interval, (int, float)) or not 0.05 <= poll_interval <= 10:
            raise ValueError("poll_interval must be between 0.05 and 10 seconds.")
        # Validate before entering the polling loop so invalid identifiers never reach the API.
        if not isinstance(run_id, str) or not re.fullmatch(
            r"[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}",
            run_id,
            re.IGNORECASE,
        ):
            raise ValueError("run_id must be a valid FORGE execution UUID.")
        deadline = time.monotonic() + timeout_seconds
        active = {"queued", "running", "cancelling"}
        terminal = {"passed", "failed", "cancelled", "error"}
        while True:
            run = self.run_status(run_id)
            if not isinstance(run, dict):
                raise ForgeError("FORGE returned an invalid execution status.")
            status = run.get("status")
            if status in terminal:
                return run
            if status not in active:
                raise ForgeError("FORGE returned an unknown execution state: " + str(status))
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise TimeoutError("FORGE execution " + run_id + " did not finish before the wait deadline.")
            time.sleep(min(float(poll_interval), remaining))

    def runs(self) -> list[dict[str, Any]]:
        return self._request("/api/verification-runs").get("runs", [])


    def execution_profiles(self) -> list[dict[str, Any]]:
        """List named execution profiles saved in the selected workspace."""
        return self._request("/api/profiles").get("profiles", [])

    def save_execution_profile(
        self,
        name: str,
        *,
        description: str = "",
        profile: str = "standard",
        timeout_seconds: int = 120,
        retries: int = 0,
        concurrency: int = 1,
        only: list[str] | None = None,
    ) -> dict[str, Any]:
        """Save a named reusable check pack from the current project's discovered checks."""
        if not isinstance(name, str) or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]{0,47}", name):
            raise ValueError("name must be 1–48 safe letters, numbers, dots, underscores or hyphens.")
        if not isinstance(description, str) or len(description) > 240:
            raise ValueError("description must be a string of at most 240 characters.")
        selected = _validate_execution_options(profile, timeout_seconds, retries, only)
        _validate_concurrency(concurrency)
        if selected is None:
            plan = self.plan(profile=profile, timeout=timeout_seconds, retries=retries, concurrency=concurrency)
            selected = [item["name"] for item in plan.get("checks", [])]
        if not selected:
            raise ValueError("The selected base profile discovered no checks to save.")
        if len(selected) > 100:
            raise ValueError("a saved execution profile can include at most 100 checks.")
        if any(not isinstance(check, str) or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9:_-]{0,127}", check)
               for check in selected):
            raise ValueError("each saved check must be a safe discovered check identifier.")
        return self._request(
            "/api/profiles",
            method="POST",
            payload={
                "name": name,
                "description": description,
                "profile": profile,
                "timeoutSeconds": timeout_seconds,
                "retries": retries,
                "concurrency": concurrency,
                "only": selected,
            },
        )["profile"]

    def delete_execution_profile(self, name: str) -> dict[str, Any]:
        """Delete a saved profile by its validated identifier."""
        if not isinstance(name, str) or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]{0,47}", name):
            raise ValueError("name must be a valid saved execution profile identifier.")
        return self._request(
            "/api/profiles/" + urllib.parse.quote(name, safe="._-"),
            method="DELETE",
        )

    def run_execution_profile(self, name: str, *, approved: bool = False) -> dict[str, Any]:
        """Queue a saved profile; pass approved=True only after reviewing its current plan."""
        if not isinstance(name, str) or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]{0,47}", name):
            raise ValueError("name must be a valid saved execution profile identifier.")
        if not isinstance(approved, bool):
            raise ValueError("approved must be a boolean.")
        payload = {"profileName": name}
        if approved:
            payload.update({"approvalGranted": True, "approvalMethod": "python-sdk"})
        return self._request(
            "/api/verification-runs",
            method="POST",
            payload=payload,
        )["run"]

    def export_plan(
        self,
        *,
        profile: str = "standard",
        timeout: int = 120,
        retries: int = 0,
        concurrency: int = 1,
        only: list[str] | None = None,
    ) -> str:
        """Export the deterministic inferred plan as portable JSON text."""
        selected = _validate_execution_options(profile, timeout, retries, only)
        _validate_concurrency(concurrency)
        query = urllib.parse.urlencode({
            "profile": profile,
            "timeout": timeout,
            "retries": retries,
            "concurrency": concurrency,
            **({"only": ",".join(selected)} if selected else {}),
        })
        response = self._request("/api/export/plan?" + query)
        content = response.get("content")
        if not isinstance(content, str):
            raise ForgeError("FORGE returned an invalid plan export.")
        return content

    def export_trace(self, trace_id: str, *, format: str = "json") -> str:
        """Export a redacted execution trace as JSON, CSV or JUnit XML."""
        if not isinstance(trace_id, str) or not re.fullmatch(
            r"[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}",
            trace_id,
            re.IGNORECASE,
        ):
            raise ValueError("trace_id must be a valid FORGE execution UUID.")
        if format not in ("json", "csv", "junit"):
            raise ValueError("format must be json, csv or junit.")
        response = self._request(
            "/api/export/traces/" + urllib.parse.quote(trace_id, safe="-")
            + "?format=" + urllib.parse.quote(format, safe=""),
        )
        content = response.get("content")
        if not isinstance(content, str):
            raise ForgeError("FORGE returned an invalid trace export.")
        return content

    def traces(self, limit: int = 20) -> list[dict[str, Any]]:
        if not 1 <= limit <= 100:
            raise ValueError("limit must be between 1 and 100.")
        return self._request("/api/traces?limit=" + str(limit)).get("traces", [])

    def trace(self, trace_id: str) -> dict[str, Any]:
        return self._request("/api/traces/" + urllib.parse.quote(trace_id, safe="-"))["trace"]

    def compare_traces(
        self,
        baseline_trace_id: str,
        candidate_trace_id: str,
        *,
        max_regressions: int = 0,
        max_score_drop: int = 0,
        max_runtime_increase_percent: int = 100,
    ) -> dict[str, Any]:
        """Compare two traces with explicit per-check, score and runtime budgets."""
        if not baseline_trace_id or not candidate_trace_id:
            raise ValueError("Both baseline and candidate trace IDs are required.")
        if isinstance(max_regressions, bool) or not isinstance(max_regressions, int) or not 0 <= max_regressions <= 1000:
            raise ValueError("max_regressions must be between 0 and 1000.")
        if isinstance(max_score_drop, bool) or not isinstance(max_score_drop, int) or not 0 <= max_score_drop <= 100:
            raise ValueError("max_score_drop must be between 0 and 100.")
        if (isinstance(max_runtime_increase_percent, bool)
                or not isinstance(max_runtime_increase_percent, int)
                or not 0 <= max_runtime_increase_percent <= 10000):
            raise ValueError("max_runtime_increase_percent must be between 0 and 10000.")
        query = urllib.parse.urlencode({
            "baseline": baseline_trace_id,
            "candidate": candidate_trace_id,
            "maxRegressions": max_regressions,
            "maxScoreDrop": max_score_drop,
            "maxRuntimeIncreasePercent": max_runtime_increase_percent,
        })
        return self._request("/api/traces/compare?" + query)["comparison"]

    def deployment_plan(self) -> dict[str, Any]:
        return self._request("/api/deployment/plan")

    def release_candidate_plan(self) -> dict[str, Any]:
        """Check local candidate build gates separately from protected publish gates."""
        return self._request("/api/deployment/candidate-plan")

    def release_candidates(self) -> list[dict[str, Any]]:
        """List validated local candidate manifests and artifact checksums."""
        return self._request("/api/deployment/candidates").get("candidates", [])

    def verify_release_candidate(self, candidate_id: str) -> dict[str, Any]:
        """Re-hash a local candidate and validate its CycloneDX and SLSA metadata."""
        if not candidate_id or len(candidate_id) > 64:
            raise ValueError("candidate_id must be a valid candidate identifier.")
        return self._request(
            "/api/deployment/verify-candidate",
            method="POST",
            payload={"candidateId": candidate_id},
        )["verification"]

    def build_release_candidate(
        self,
        *,
        confirmed: bool = False,
        include_debian: bool = True,
    ) -> dict[str, Any]:
        """Build an unsigned local candidate only after explicit confirmation."""
        if not confirmed:
            raise ValueError("Set confirmed=True only after reviewing release_candidate_plan().")
        return self._request(
            "/api/deployment/build",
            method="POST",
            payload={"confirmed": True, "includeDebian": bool(include_debian)},
        )["candidate"]


    def scripts(self) -> list[dict[str, Any]]:
        return self._request("/api/tasks").get("scripts", [])

    def run_script(
        self,
        name: str,
        *,
        confirmed: bool = False,
        timeout_seconds: int = 600,
        retries: int = 0,
    ) -> dict[str, Any]:
        if confirmed is not True:
            raise ValueError("Set confirmed=True after reviewing the declared script command.")
        if not isinstance(name, str) or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9:_-]{0,79}", name):
            raise ValueError("name must match a declared project script identifier.")
        if isinstance(timeout_seconds, bool) or not isinstance(timeout_seconds, int) or not 1 <= timeout_seconds <= 1800:
            raise ValueError("timeout_seconds must be an integer between 1 and 1800.")
        if isinstance(retries, bool) or not isinstance(retries, int) or not 0 <= retries <= 3:
            raise ValueError("retries must be an integer between 0 and 3.")
        return self._request(
            "/api/tasks/run",
            method="POST",
            payload={
                "name": name,
                "confirmed": True,
                "timeoutSeconds": timeout_seconds,
                "retries": retries,
            },
        )["run"]

    def files(self, path: str = "") -> dict[str, Any]:
        """List workspace directories and text files without reading file contents."""
        return self._request("/api/files?" + urllib.parse.urlencode({"path": path}))

    def read_file(self, path: str) -> dict[str, Any]:
        """Read a bounded, non-sensitive UTF-8 workspace file."""
        return self._request("/api/files/read?" + urllib.parse.urlencode({"path": path}))

    def preview_file(
        self,
        path: str,
        content: str,
        *,
        expected_sha256: str,
    ) -> dict[str, Any]:
        """Ask the server for a diff preview; this never writes the file."""
        if not isinstance(content, str) or "\x00" in content:
            raise ValueError("File content must be UTF-8 text without NUL bytes.")
        if len(content.encode("utf-8")) > 512 * 1024:
            raise ValueError("Edited text must not exceed 512 KiB.")
        return self._request(
            "/api/files/preview",
            method="POST",
            payload={
                "path": path,
                "content": content,
                "expectedSha256": expected_sha256,
            },
        )

    def save_file(
        self,
        path: str,
        content: str,
        *,
        expected_sha256: str,
        confirmed: bool = False,
    ) -> dict[str, Any]:
        """Save a previously reviewed text edit with an explicit confirmation."""
        if not confirmed:
            raise ValueError("Set confirmed=True only after reviewing preview_file(...).")
        if not isinstance(content, str) or "\x00" in content:
            raise ValueError("File content must be UTF-8 text without NUL bytes.")
        if len(content.encode("utf-8")) > 512 * 1024:
            raise ValueError("Edited text must not exceed 512 KiB.")
        return self._request(
            "/api/files/save",
            method="POST",
            payload={
                "path": path,
                "content": content,
                "expectedSha256": expected_sha256,
                "confirmed": True,
            },
        )

    def credentials(self, current_password: str) -> list[dict[str, Any]]:
        """List encrypted vault metadata after owner-password re-authentication."""
        return self._request(
            "/api/credentials/list",
            method="POST",
            payload={"currentPassword": current_password},
        ).get("credentials", [])

    def save_credential(
        self,
        current_password: str,
        label: str,
        secret: str,
        *,
        username: str = "",
        notes: str = "",
        credential_id: str | None = None,
    ) -> dict[str, Any]:
        """Create or update a credential; plaintext secret is never persisted by the SDK."""
        if not isinstance(secret, str) or not secret or len(secret) > 4096:
            raise ValueError("secret must contain 1–4096 characters.")
        if len(label.strip()) == 0 or len(label) > 80:
            raise ValueError("label must contain 1–80 characters.")
        if len(username) > 160 or len(notes) > 500:
            raise ValueError("username must be <=160 and notes <=500 characters.")
        result = self._request(
            "/api/credentials",
            method="POST",
            payload={
                "currentPassword": current_password,
                "label": label,
                "username": username,
                "secret": secret,
                "notes": notes,
                **({"id": credential_id} if credential_id else {}),
            },
        )
        return result["credential"]

    def reveal_credential(self, current_password: str, credential_id: str) -> dict[str, Any]:
        """Reveal one secret only after owner-password re-authentication."""
        return self._request(
            "/api/credentials/reveal",
            method="POST",
            payload={"currentPassword": current_password, "id": credential_id},
        )["credential"]

    def delete_credential(self, current_password: str, credential_id: str) -> dict[str, Any]:
        """Delete one encrypted credential after owner-password re-authentication."""
        return self._request(
            "/api/credentials/delete",
            method="POST",
            payload={"currentPassword": current_password, "id": credential_id},
        )

    def roadmap(
        self,
        *,
        query: str = "",
        status: str = "all",
        domain: int | None = None,
        limit: int = 1000,
    ) -> dict[str, Any]:
        """Read the canonical 1,000-feature roadmap through the authenticated local API."""
        if not isinstance(query, str) or len(query) > 160:
            raise ValueError("query must be a string no longer than 160 characters.")
        if status not in ("all", "complete", "planned"):
            raise ValueError("status must be all, complete or planned.")
        if domain is not None and (
            isinstance(domain, bool) or not isinstance(domain, int) or not 1 <= domain <= 20
        ):
            raise ValueError("domain must be an integer between 1 and 20.")
        if isinstance(limit, bool) or not isinstance(limit, int) or not 1 <= limit <= 1000:
            raise ValueError("limit must be an integer between 1 and 1000.")
        params: dict[str, str | int] = {"q": query, "status": status, "limit": limit}
        if domain is not None:
            params["domain"] = domain
        return self._request("/api/roadmap?" + urllib.parse.urlencode(params))

    def recommendations(self) -> list[dict[str, Any]]:
        """Return deterministic next-step recommendations from the local workspace."""
        return self._request("/api/assistant/recommendations")["recommendations"]

    def ai_plan_draft(self, model: str, goal: str, *, profile: str = "standard") -> dict[str, Any]:
        """Draft a human-reviewed verification selection using local Ollama only."""
        if not isinstance(model, str) or not model.strip() or len(model) > 101:
            raise ValueError("model must be a valid local model name.")
        if not isinstance(goal, str) or not goal.strip() or len(goal) > 4000:
            raise ValueError("goal must contain 1–4000 characters.")
        if profile not in ("quick", "standard", "release"):
            raise ValueError("profile must be quick, standard or release.")
        return self._request(
            "/api/ai/plan-draft",
            method="POST",
            payload={"model": model, "goal": goal, "profile": profile},
        )["draft"]

    def ai_status(self) -> dict[str, Any]:
        return self._request("/api/ai/status")

    def ai_explain(self, model: str, prompt: str) -> str:
        result = self._request(
            "/api/ai/explain",
            method="POST",
            payload={"model": model, "prompt": prompt},
        )
        return str(result.get("response", ""))
