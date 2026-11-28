# FORGE project growth playbook

This is the practical launch and discovery plan for FORGE, adapted from [The Ultimate Playbook for Getting More GitHub Stars](https://hackernoon.com/the-ultimate-playbook-for-getting-more-github-stars) by Zevi Reinitz (14 August 2023). The article's core sequence is useful: make the repository healthy and understandable first, then earn attention through useful content and relevant distribution.

The goal is **more relevant users and contributors**, not a vanity star number. Never buy stars, automate starring, join star exchanges, scrape personal emails or send unsolicited bulk messages. Ask for a star only as an honest optional call to action after someone has found the project useful.

## 1. Position FORGE clearly

**One-line description:** A local-first developer workbench CLI for repository readiness, project verification, automation guardrails, webhook signatures and execution evidence.

**Who should care:** open-source maintainers, Node.js developers, DevOps engineers, security-minded teams and people building local developer automation.

**The problem to demonstrate:** project checks, repo readiness, tool decisions and webhook signatures are often split across scripts and one-off utilities. FORGE puts a small, inspectable set of these workflows behind one local CLI.

Do not advertise roadmap items as shipped. Current policy evaluation is not process sandboxing; webhook verification does not implement replay prevention; `forge verify` executes the scripts the project owner configured.

## 2. Keep the repository conversion-ready

Before promoting a release, run:

```bash
npm ci
npm run check
npm pack --dry-run
forge inspect .
```

Keep these items accurate and easy to find:

- A direct README opening, real command examples and clear supported Node.js range.
- Current screenshots or a terminal recording that shows commands actually running.
- A working website, command reference, security model and roadmap.
- Security policy, contribution guide, issue templates and code of conduct.
- CI, CodeQL, dependency review and scheduled dependency audits.
- A release with tested package contents and install instructions.
- Honest status labels for features that are planned rather than available.

The `forge inspect` command gives a local checklist for common repository basics. It does not submit changes or make network requests.

## 3. Publish useful technical content

Use four repeatable content formats:

1. **Show the tool:** explain what FORGE does, who it helps and how to try one command.
2. **Teach a workflow:** show a real use case such as auditing an open-source repository before a release.
3. **Curate useful projects:** publish a genuinely useful list of related open-source tools; include FORGE only where it fits.
4. **Build in public:** share implementation decisions, real test results, limitations and lessons from releases.

Every article should have a short summary near the top, concrete headings, a runnable example and a low-pressure link to the repository. Avoid generic launch hype.

### Suggested first articles

- "Audit an Open-Source Repository Before You Ask People to Use It"
- "A Local-First Node.js CLI for Project Verification and Repository Readiness"
- "Why a Tool Policy Evaluator Is Not a Sandbox"
- "What We Learned Building Webhook HMAC Verification Without a Runtime Dependency"

Write the canonical version on the FORGE site or organisation blog, then adapt it for Dev.to, Hashnode, HackerNoon and Medium where the audience and publication rules are a fit. Do not cross-post thin duplicates; add platform-specific context and canonical links.

## 4. Distribute where developers already learn

- **GitHub Topics:** keep the repository description and topics accurate. Ask independent users to suggest the project for topics only if they genuinely think it belongs.
- **Awesome Lists:** identify lists relevant to developer tooling, local-first utilities, Node.js and security. Read each list's inclusion criteria and submit a small, factual pull request only when FORGE qualifies.
- **Communities:** participate in relevant GitHub Discussions, Reddit communities, Discord/Slack groups and local developer meetups. Follow each community's self-promotion rules and contribute helpfully outside launch posts.
- **Show HN:** publish only when the CLI is demonstrably useful and the README has a clear quick start. Explain the problem, the implementation and known limitations in the first comment.
- **Newsletters and directories:** prepare a concise factual submission for developer-tool newsletters and directories. Verify their editorial criteria and whether submissions are free or paid.
- **Collaborations:** offer a real demo, guest tutorial or technical interview with maintainers and creators whose audience overlaps with the product. Do not buy undisclosed endorsements.

## 5. Launch sequence

### Before launch

- [ ] Run the full CI checks and inspect the package archive.
- [ ] Test the install instructions in a clean environment.
- [ ] Add a real terminal demo and a social preview card.
- [ ] Prepare the website, README, release notes and security policy.
- [ ] Verify the npm publisher, GitHub Pages settings and release workflow.
- [ ] Prepare a short technical article and two platform-specific versions.

### Launch week

- [ ] Publish the tested release and release notes.
- [ ] Announce the actual use case and working commands on the project channels.
- [ ] Publish the technical article with the repository link.
- [ ] Submit to relevant weekly launch threads and directories that permit it.
- [ ] Invite maintainers and early users to test one specific workflow and open issues with feedback.

### After launch

- [ ] Respond to every useful bug report and discussion.
- [ ] Turn repeated questions into docs and examples.
- [ ] Publish one meaningful technical update each week.
- [ ] Celebrate real milestones with changelogs and contributor thanks.
- [ ] Review repository traffic, unique visitors, clones, forks, issues, PRs and repeat usage monthly.

## 6. Measure useful growth

Track these signals together rather than treating stars as the product:

| Signal | What it tells us |
| --- | --- |
| Stars over time | Whether the project is being saved for later |
| Unique visitors and clones | Whether content is creating repository visits |
| Forks and external PRs | Whether users want to experiment or contribute |
| Repeat issues and discussions | Which workflows people actually need |
| Release installs and usage feedback | Whether discovery turns into adoption |
| Time to first successful command | Whether the README and install path work |

Do not invent metrics or imply an increase without checking GitHub's Insights and registry data.

## 7. Ready-to-adapt launch copy

### Short post

> We’re building FORGE: a local-first developer workbench CLI for repository readiness, project verification, automation guardrails and webhook signature checks.
>
> The first workflows are runnable today, with tests and docs in the repository. We’re looking for maintainers and Node.js developers to try `forge inspect` and `forge verify`, then tell us what is missing.
>
> Source: https://github.com/NetCore-Technologies/FORGE

### Show HN title

`Show HN: FORGE – a local-first CLI for repository readiness and project checks`

Explain that the command is dependency-free, show a short real terminal session, disclose the pre-1.0 status and invite technical feedback. Avoid asking people to upvote.

### Milestone post

Share the actual milestone, link the release notes, name the contributors and explain what changed. Never round up, invent users or manufacture social proof.

## Source notes

The source article was published on 14 August 2023. It describes the author's experience growing Preevy through repository hygiene, content, distribution, communities, lists/topics, launch posts, collaborations and milestone celebrations. Its numbers and results describe that project, not a guaranteed outcome for FORGE.
