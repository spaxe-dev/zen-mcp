# Phase 6 research architecture

## Decision

Keep Zen's existing Spaces, Folders, tabs and session snapshots authoritative
for browser workspace state. Add a small local `research.json` store under the
configured Zen MCP data directory for the research objective, source metadata,
claims, quote observations and relationship assessments. Link the record to a
Space by id/name; do not copy its tabs or create a second workspace manager.
Use the existing atomic owner-only writer and bounded safe reader. No database,
graph service, bridge operation or background process is needed for this first
version.

## Trust model

- The save operation invokes the existing Evidence Mode batch verifier for
  supplied source URLs and quotations. The server derives `quote_verified` only
  when Evidence Mode returns both `ok: true` and `verified: true`.
- Quote presence is not proof that the quote logically supports a claim or that
  the claim is true. Persist that distinction explicitly.
- Source type, quality, relevance, metadata provenance and claim relationships
  are agent assessments. Preserve their rationale and label them as such;
  missing facts stay unknown.
- Saved sources are filtered against the current website policy when read.
  Every save requires research-write. Saves with quotations also require
  page-evidence and navigation capabilities; source URLs still pass through
  the shared website policy before verification.
- Audit summaries redact the complete research payload. The private artifact
  stores only bounded user-requested research content and short quotations.

## Initial bounds

- At most 100 projects and an 8 MiB store.
- Per project: 20 sources, 20 claims, 20 evidence quotations, and 50
  relationships.
- Names, questions, metadata, rationales, claims, quotes, and context each have
  explicit character limits. One save verifies at most 20 quotations.
- A save replaces one named project's research snapshot. Delete is explicit.
  Session snapshots remain a separate, user-controlled operation.

## Surface

Add three tools: a read-only project list/get tool, a mutating snapshot
save/update tool, and an explicit revision-checked delete tool. The write tool
returns quote verification outcomes and the stored project id; it never accepts
an agent-supplied verified flag. The read tool exposes claims and relationships
only with currently permitted source evidence.

The `zen_research_brief` prompt uses these tools to persist and resume the
research workflow after it has organized the browser workspace. It specifies a
structured final report with verified quotations, source-reported findings,
agent inferences, disputed relationships, and unknowns. Automated fixture
checks remain separate from live and real-agent measurements.

## Implementation and validation

Implemented on the existing working tree without changing its branch or
creating a commit. The MCP surface is now 19 Research, 40 Core and 58 Full
tools. The live Windows flow created a disposable Space and Sources Folder,
saved a project linked to the Space, verified a local fixture quotation,
resumed at the current revision, then deleted by that revision.

Validation on Windows: 654 unit tests (641 passed, 13 skipped, 0 failed),
TypeScript typecheck passed, build passed, and the three-surface context budget
check passed. A four-case live MCP run (Space setup, source tab, Folder setup,
research save/read/update/delete) passed. The symlink store test is skipped on
Windows; macOS/Linux desktop behavior has not been verified live.

The Research surface is 45,066 combined definition and instruction characters
(11,273 `chars/4` estimated tokens); Full is 94,550 characters. The measured
Research reduction is 52.3%. The provider A/B benchmark and the five-task
agent evaluation have not been run. No model scores or provider token counts
are claimed.

Remaining limits: quote verification proves only that text matched a page.
Source quality, relevance, claim interpretation and claim relationships remain
agent assessments. Dynamic sources can change after capture; saved reads
reapply current website policy and may hide newly blocked sources or claims.
