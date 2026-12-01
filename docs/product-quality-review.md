# Product experience review

Review scope: public onboarding, consumer skill, safety/consent explanations,
troubleshooting, contribution entry points, and a demo path. This is a review of
the checked-out documentation and repository metadata, not a live usability
study. No app launch or installation was performed for this review.

## Prioritized findings

### P1 — Make the first success reproducible

The README's first suggested job asks the agent to find the user's own pending
GitHub pull requests. That depends on account sign-in, available tabs, and what
the MCP client exposes. It is a useful personal workflow, but a poor first-run
validation because it may fail for reasons unrelated to setup. Keep it as an
example and offer a repeatable public-page walkthrough alongside it. The new
[demo script](demo-script.md) uses user-chosen public documentation URLs and
shows consent, a space, background reads, evidence, and Pause without promising
a particular result.

### P1 — Preserve the platform support distinction

The README explicitly says Windows is live-tested while macOS and Linux are
CI-only. Keep this distinction adjacent to install instructions and in any
release/demo copy. CI success does not establish that Zen launches, consent
appears, or shutdown works on those platforms. The existing wording is strong;
the ongoing product risk is that a short badge or install snippet can hide it.

### P2 — Clarify setup versus skill installation

The README and `docs/agent-skill.md` explain that server setup and the consumer
skill are separate, and that the skill comes from GitHub rather than the npm
package. Preserve that distinction in future install simplification. A useful
onboarding check is to confirm both: the MCP client lists Zen MCP as connected,
and the agent can describe the skill's first-move workflow.

### P2 — Keep consent and control claims precise

The docs state that consent is per server process, there are no per-action
approval cards, Pause blocks subsequent browser work, and an already-running
command may finish. These are material expectations. Keep the caveat next to
consent/Pause descriptions and avoid shorthand like “approve every action” or
“Stop cancels everything.” The demo script uses the existing limits.

### P2 — Reduce contribution onboarding friction

`CONTRIBUTING.md` requires an issue marked In progress on an organization
project before implementation, but the repository has no discussion link or
good-first-issue routing visible in the inspected files. This may be a
maintainer workflow decision. Consider adding a clear path for prospective
contributors to ask where to start and how to get an issue approved, especially
if project access is required. Do not promise that an issue is available or
approved without checking its current state.

### P3 — Keep bug reports privacy-safe and diagnosable

The bug template asks for OS, Zen/Node versions, launch mode, install method,
reproduction steps, and relevant diagnostics, and warns users to redact
sensitive material. This is a good foundation. Consider adding a short
instruction to run `zen-mcp doctor` and paste only the relevant summary, while
repeating that URLs, page text, tokens, and personal paths should be removed.

### P3 — Refresh visual proof as features evolve

The README's screenshots are explicitly from v0.2 while the current release is
0.6.3. They show the product's shape, but should not be treated as proof of the
current UI. Capture fresh screenshots when consent, Pause, or the progress card
changes, label older images clearly, and ensure the images do not expose account
data.

## Inspected entry points

- `README.md`: positioning, maturity, feature summary, install, onboarding,
  skill, consent, first task, profiles, policy, and update flow.
- `CONTRIBUTING.md`: project issue gate, build/check/live-suite instructions,
  coding expectations, and PR checklist.
- `SECURITY.md` and `docs/security.md`: disclosure and security details.
- `docs/troubleshooting.md`, `docs/configuration.md`, `docs/tools.md`, and
  `docs/agent-skill.md`: recovery, settings, tool reference, consumer skill.
- `.github/ISSUE_TEMPLATE/*`, `.github/pull_request_template.md`, and
  `.github/workflows/*`: issue intake, PR expectations, CI and releases.
- `skills/zen-mcp/SKILL.md` and linked references: consumer-agent instructions.

Repository entry points inspected did not include a Discussions link or a
good-first-issue process. This does not establish whether GitHub Discussions is
enabled or whether labels exist remotely.
