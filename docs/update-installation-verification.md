# Update installation verification

**Checked:** 2026-12-01  
**Scope:** Update discovery, package-manager installation, restart verification
and interrupted-install display. No release was published and no everyday
installation or browser profile was modified.

## Result

The browser banner starts a package-manager install only after an authenticated
user click. The requested version and an `AbortSignal` are passed through the
bridge callback to the runtime. The package manager fetches and installs the
global package in one operation; Zen MCP does not separately pin an artifact
digest or verify a publisher signature.

The install intent is saved in the owner-only `update.json` before the process
starts. A zero exit records `restart_required`, and the banner asks the user to
restart the MCP client. On the next startup, Zen MCP compares both its running
build version and installed package metadata with the requested version. A
match reports `verified` and clears the pending record. A mismatch or an intent
left in the `running` phase reports `interrupted` with recovery guidance.
Interrupted and verified notices have no install or retry action. Dismissing
either clears only the current notice; a still-pending interrupted intent is
reported again on the next startup. Ordinary installer failures remain
retryable from the banner.

The updater UI type mismatch was fixed: `verified` and `interrupted` are now
part of the shared notice contract and have explicit render behavior. A
cancelled installer result maps to `interrupted`; it never becomes a retryable
`failed` notice.

## Implementation path

1. `src/zen/updates.ts` checks npm release metadata, selects npm, pnpm, yarn or
   bun, builds a fixed global install command for the requested version,
   tracks the bounded install phase, and reads the installed package version.
2. `src/cli.ts` and `src/zen/runtime.ts` persist a pending intent before an
   install, pass cancellation to the child process, record its result, and
   reconcile the requested, running and package versions after restart.
3. `src/bridge/host.ts` accepts the version and abort signal at the installer
   boundary. It starts installs only from `prompt` or ordinary `failed` states,
   and ignores repeated clicks while one is in flight.
4. `src/bridge/ui.ts` renders `prompt`, `icon`, `installing`,
   `restart_required`, `verified`, `interrupted` and `failed`. Interrupted and
   verified states are informational and do not expose an install button.

No MCP tool can install software. Installer output is kept off MCP stdout.
Restarting the MCP client/server loads the installed package; Zen Browser does
not need to restart for the updater itself.

## Validation

- Harmless local Node child-process tests verify installer exit codes and
  cancellation reporting without contacting a package registry.
- Runtime tests verify matching versions produce `verified`, and a pending
  install with a version mismatch produces `interrupted` without another
  registry check.
- The Windows live update-banner suite passed with injected results for
  successful install, ordinary failure/retry, and interrupted install with no
  retry action. It did not invoke a real package manager.
- Windows Node 22 typecheck, build, 664 unit tests (651 passed, 13 skipped),
  context-budget check and all 66 live integration checks passed. The live
  browser used a generated disposable profile; port 2828 was free before and
  after the suite.

The production registry-to-global-install-to-restart lifecycle has not been
run. The host currently creates an abort signal for the installer callback,
but the browser banner has no cancel control. Filesystem failure paths are
covered by deterministic state-write tests, not by a real global install.
