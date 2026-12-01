# Roadmap continuation: recovery and workspace workflow

**Date:** 2026-12-01. **Checkout:** `main` at `d5d6021` before local edits.
This report records only this continuation; it does not replace the checkpoint
snapshot or its pre-existing work.

## Warm-profile recovery

The reproduction used the opt-in recovery integration test and its generated
disposable profile. Marionette port 2828 was confirmed free immediately before
launch. The test refused a caller-selected profile, recorded the nonce-verified
and locked-down browser PID, checked its process start identity, and terminated
only that process. The everyday Zen process and profile were not touched.

On Windows 11, Node 22.15.1 and Zen 1.24.3b (file version 160.0.1), abrupt
termination was classified as `confirmed_exited`. The test then completed two
explicit recovery launches in the same profile; both established a Marionette
session, bridge connection, ownership and lockdown. Ordinary connect did not
launch after loss. The checkpoint's chrome-scope failure did not reproduce,
so no runtime recovery change was justified. This is one machine/build result,
not proof that every warm-profile failure is fixed.

Coverage added in this continuation also checks pre-cancelled connect without
launch, launcher timeout cleanup, stale PID behavior, PID reuse, and live/stale
POSIX lock targets. The POSIX lock and `pgrep -x` regression tests were not run
on this Windows host; they are intended to run in the CI matrix. The warm
profile recovery test passed twice in this continuation, each time establishing
fresh Marionette ownership and lockdown after an explicit relaunch. The
complete live suite passed 66/66 checks on Windows; unit tests passed 651 with
13 skipped and none failing. Typecheck, build and context-budget checks passed.
Port 2828 was free before the live run and free afterward. Only generated test
profiles were used.

If a future recovery attempt reports `recovery_failed`, keep the browser
boundary intact: stop the MCP server cleanly, inspect whether Marionette 2828
is still occupied, and identify the owning application before closing it. Do
not force-kill a PID based only on its name or a stale recovery record. If the
owned browser is confirmed exited but its existing profile cannot be reopened,
restart Zen MCP with a fresh dedicated agent profile; preserve the old profile
for diagnosis instead of deleting its lock or user data. Retry `zen_launch`
only after the port is free and the selected profile is not in use.

## Issue #15

- The launcher contains POSIX symlink PID detection and the exact process-name
  allowlist: `zen`, `zen-bin`, `zen-browser`, `zen_browser`, `zenbrowser`.
- Regression tests now exercise each exact-name attempt and live/stale lock
  symlinks, including legacy `lock` and `parent.lock` names.
- CI now requests Windows, Ubuntu and macOS with Node 20 and 22. The package
  engine remains `>=22`; Node 20 is a requested CI compatibility check, not a
  change to the supported runtime minimum.
- macOS and Linux desktop launch, consent and shutdown remain unverified.
  This checkout did not run the remote GitHub Actions matrix.

## Real-agent benchmark

The controlled A/B was not run. This session has no connected MCP agent or
provider execution tool for independently running the Full and Research
surfaces, and no provider token telemetry. No token counts, scores, completion
rates or citation accuracy were estimated or fabricated. A dependency-free
record validator and summary script was added; its empty input validates and
reports zero records, with all rates and token totals unavailable. The
benchmark remains pending access to the same agent/provider for both
conditions.

## Roadmap work

Phase 6 adds evidence-backed research snapshots linked to Zen Spaces, including
policy-filtered reads, bounded claims and sources, quote-match provenance,
revision checks, explicit deletion and a research brief prompt. Quote matching
does not establish that a claim is true or logically supported; source quality
and claim relationships remain agent assessments.

Phase 7 adds a bounded, revisioned workflow checkpoint ledger and the
`zen_workspace_handoff` prompt. The ledger stores allowlisted step names and
agent-reported outcomes, flags an interrupted in-flight step for explicit
recovery, and never replays or executes steps. The handoff connects Spaces,
background source tabs, citations, a Sources Folder and a saved session into a
coherent workspace flow. The live suite checkpointed a research workflow; it
did not test cancellation and resume of an in-flight workflow.

Phases 8 and 9 remain roadmap work. The real-agent A/B remains pending provider
and Zen MCP agent access. Windows is live-verified; macOS and Linux desktop
behavior remain unverified. Local Windows testing covered the T3 cross-platform
regressions, but GitHub Actions has not yet run the matrix.
