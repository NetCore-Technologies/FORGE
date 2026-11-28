<div align="center">

<img src="assets/forge-mark.svg" alt="FORGE mark" width="104" />

# FORGE

**Build with confidence.**

One open-source developer platform for verifying software, securing automation, understanding execution, and testing integrations.

[Platform](#the-platform) · [How it fits together](#one-platform-not-five-unrelated-tools) · [CLI](#the-command-line) · [Architecture](#architecture) · [Roadmap](#roadmap) · [Contributing](#contributing)

[![Status](https://img.shields.io/badge/status-early_development-f0ad4e?style=flat-square&labelColor=111923)](https://github.com/NetCore-Technologies/FORGE)
[![GitHub issues](https://img.shields.io/github/issues/NetCore-Technologies/FORGE?style=flat-square&labelColor=111923)](https://github.com/NetCore-Technologies/FORGE/issues)
[![GitHub stars](https://img.shields.io/github/stars/NetCore-Technologies/FORGE?style=flat-square&labelColor=111923)](https://github.com/NetCore-Technologies/FORGE/stargazers)
[![Maintained by NetCore Technologies](https://img.shields.io/badge/maintained%20by-NetCore%20Technologies-7890a8?style=flat-square&labelColor=111923)](https://github.com/NetCore-Technologies)

</div>

---

Software teams use more tools than ever: test runners, security scanners, CI pipelines, webhook services, observability stacks, and coding agents. Each solves one part of the job. The hard part is making them work together—and knowing whether the result is safe to ship.

**FORGE is being built to bring that work into one place.**

It combines code verification, automation guardrails, execution traces, webhook tooling, and a unified developer CLI around shared projects, policies, and evidence. Run it on your own infrastructure, connect the tools you already use, and keep a clear record of what happened.

> **One workspace. One policy layer. One view of the work.**

## The platform

| Area | What FORGE is being built to do |
| --- | --- |
| **Verify** | Check code changes with tests, quality rules, security checks, dependency analysis, and evidence-backed results. |
| **Guard** | Control what agents, integrations, and automated workflows are allowed to do—with scoped permissions, approvals, and audit records. |
| **Trace** | Follow jobs and tool executions across a timeline; inspect inputs, outputs, latency, failures, and related events. |
| **Hooks** | Receive, inspect, validate, replay, and troubleshoot webhooks without losing the context of a delivery. |
| **CLI** | Make the platform scriptable and accessible from the terminal, local development, and CI. |
| **Control Center** | Bring projects, policies, checks, traces, integrations, and team activity into one interface. |

These are parts of the same platform, not separate products bundled under one name. They are intended to share a common project model, permission system, event format, and audit history.

## One platform, not five unrelated tools

A code change can trigger verification. An agent can request access to a tool. A webhook can start a workflow. Every part should be governed by the same policies and leave evidence that can be inspected later.

```mermaid
flowchart TD
    A[Developers, CI and coding agents] --> B[FORGE CLI and API]
    B --> C[Shared project and policy core]
    C --> D[Verify]
    C --> E[Guard]
    C --> F[Hooks]
    D --> G[Shared event and evidence store]
    E --> G
    F --> G
    G --> H[Trace and Control Center]
```

The goal is to make the connections between tools as useful as the tools themselves.

## What makes FORGE different

- **Evidence over guesses.** Checks should produce inspectable results, not vague confidence scores.
- **Permission before action.** Integrations should receive only the access they need. Sensitive operations should have explicit policy and approval paths.
- **Useful on one machine.** Local development and self-hosted operation are first-class design goals, not afterthoughts.
- **Composable, not locked in.** Connect existing tools through stable interfaces instead of forcing teams to replace their entire stack.
- **One record of what happened.** Verification results, approvals, webhook deliveries, and execution events should be traceable together.
- **A real CLI and a real interface.** Terminal workflows, automation, and a visual Control Center should work together.

## The command line

The CLI is intended to be the quickest way to use FORGE locally and in automation.

The following examples show the **planned command shape**. They are not available in the current repository yet.

```bash
# Check the local environment
forge doctor

# Verify the current change
forge verify .

# Inspect configured security policies
forge guard policy list

# Review recent executions
forge trace list

# Start a local webhook listener
forge hooks listen
```

The command surface will be designed around sensible defaults, readable output, structured JSON for automation, and predictable exit codes for CI.

## Architecture

FORGE is planned around a small shared core with independent modules.

| Layer | Responsibility |
| --- | --- |
| **CLI, API and Control Center** | User entry points for local, automated, and team workflows. |
| **Core runtime** | Configuration, project context, module lifecycle, and shared service contracts. |
| **Policy and identity** | Principals, permissions, approval rules, and policy evaluation. |
| **Module interfaces** | Verification, agent/tool controls, webhook handling, and integrations. |
| **Events and evidence** | Structured execution events, check results, audit records, and trace relationships. |
| **Storage adapters** | Local-first storage with deployment options for shared environments. |

Modules should be useful on their own while becoming more powerful when connected. Stable interfaces will allow new checks, integrations, policy providers, and event consumers to be added without turning the core into a collection of special cases.

## Integrations

FORGE is intended to work alongside the tools developers already use, including:

- Git repositories and pull-request workflows.
- CI systems and build pipelines.
- MCP-compatible clients and tool servers.
- Coding agents and automation runners.
- HTTP APIs and webhook providers.
- Local development environments and self-hosted deployments.

Integrations will be added behind documented interfaces. A name in this list describes an intended integration area, not a claim that it is supported today.

## Design principles

**Local-first by default**  
Keep routine development data and execution local where practical. Any remote service or external provider should be explicit and configurable.

**Secure defaults**  
Use least privilege, bounded operations, secret redaction, clear approval boundaries, and auditable policy decisions.

**Observable by design**  
Make actions explainable. A user should be able to see what ran, why it ran, what it touched, and what happened.

**Small core, useful modules**  
Keep the foundation understandable. Put domain-specific behaviour behind stable contracts.

**Automation-friendly**  
Provide machine-readable output, reliable exit codes, configuration files, and CI integration—not just a dashboard.

## Roadmap

FORGE is at the beginning of development. This roadmap describes the intended delivery order; unchecked items are not implemented features.

- [ ] **Foundation** — repository structure, configuration, core contracts, CLI shell, test and release workflows.
- [ ] **Verification** — change inspection, deterministic check runner, result model, reusable quality policies.
- [ ] **Guard** — tool and agent permissions, default-deny policy model, approvals, audit events.
- [ ] **Trace** — shared event schema, execution timelines, filtering, and diagnostic views.
- [ ] **Hooks** — local webhook endpoints, request inspection, signature validation, and safe replay.
- [ ] **Control Center** — project overview, policy management, verification results, and trace exploration.
- [ ] **Integrations** — GitHub and CI workflows, MCP-compatible tools, and extensible adapters.
- [ ] **Team and enterprise capabilities** — shared policy administration, access controls, retention, and deployment management.

Work will be delivered in usable increments. A module will be marked complete only when its implementation, tests, documentation, and operational behaviour are verified.

## Project status

<sub><strong>Early development — not production-ready.</strong></sub>

The repository is being established and the platform contracts are still being designed. There is no supported installer or stable release yet. The CLI examples and roadmap above are direction, not available functionality.

Do not rely on FORGE as a security boundary or production control until the relevant module has been implemented, tested, documented, and released.

Follow development and report problems in [GitHub Issues](https://github.com/NetCore-Technologies/FORGE/issues).

## Contributing

FORGE is intended to be built in the open. Early feedback on architecture, module boundaries, command design, and real developer workflows is especially useful.

- Open an [issue](https://github.com/NetCore-Technologies/FORGE/issues) to report a problem or propose a capability.
- Include the use case, expected behaviour, and constraints in feature proposals.
- Keep changes focused and include tests and documentation with implementation changes.
- Avoid claiming support for an integration or feature until it has been verified.

Detailed contribution, security-reporting, and development guides will be added as the initial project structure lands.

## Built by

FORGE is an open-source project from **[NetCore Technologies](https://github.com/NetCore-Technologies)**.

The aim is straightforward: give developers and teams a dependable place to verify changes, control automation, inspect execution, and connect their tools—without forcing them into a single vendor's cloud.

---

<div align="center">

**FORGE — Build with confidence.**

<sub>Made for the people who build and ship software.</sub>

</div>
