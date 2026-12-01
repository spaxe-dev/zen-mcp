# Phase 7 workflow ledger

## Existing orchestration

Zen MCP already exposes progress cards and browser events, forwards MCP
cancellation signals to long operations, and audits abandoned operations with a
later settlement under the same operation id. Session restore is bounded and
returns partial results instead of claiming rollback. Phase 6 research records
and Zen sessions persist their own state.

What is missing is a compact, durable record that connects a multi-call agent
task to those existing records. This milestone adds that checkpoint ledger.

## Design

- Add a read-only list/get tool and one revisioned checkpoint-save tool. Keep
  them on the Core surface so the default Research definitions stay unchanged.
- Store only the workflow objective, a bounded list of allowlisted tool step
  names, dependency ids, step status, a small result reference (Space,
  research project, or session), and timestamps. Do not persist step arguments,
  URLs, quotes, page output, credentials, cookies, or authentication tokens.
- Validate unique step ids, known operation names, dependency existence,
  acyclic ordering, step caps, workflow revision, and legal state transitions.
- Mark all checkpoint status as agent-reported. The ledger does not assert
  that the named browser operation succeeded; each operation remains guarded
  and audited by its existing MCP tool.
- If a server restarts while a step is recorded as running, read it as
  `recovery_required`. The first checkpoint must mark that step `unknown`.
  Resolving an unknown step needs an explicit resolution code; the server never
  retries it automatically. Browser tab ids are not durable result references.
- The agent continues to execute steps through existing tools, preserving
  their individual policy checks, consent, pause, audit, and cancellation
  semantics. A workflow cancellation checkpoint is recorded only after the
  current tool call has settled or the MCP client has cancelled it. The ledger
  does not claim to abort another outstanding call or to roll back mutations.

## Bounds

- 50 stored workflows, 30 steps each, 4 MiB total file size.
- Objective 1,000 characters; names and ids have fixed bounds; at most 10
  dependencies per step.
- Full snapshots use the atomic owner-only writer. Updates require the current
  revision. Completed steps cannot regress, and dependencies must be completed
  before a step is marked running or complete.

## Validation and limits

Unit coverage exercises the DAG, bounds, revision checks, transition rules,
unknown in-flight steps, cancellation and corrupt persistence. A disposable
in-memory MCP client creates and reads a checkpoint without opening Zen. The
Windows live MCP suite also checkpointed a disposable-profile research flow
across a Space reference, evidence-backed save and readback. The ledger stays
agent-reported; this is not evidence of an autonomous runner. No macOS or
Linux live verification is claimed.

The ledger is not a server-side workflow executor. It does not invoke tools,
enforce elapsed-time/tab/source/concurrency budgets across calls, schedule
parallel steps, hold cross-call abort controllers, cancel unrelated in-flight
MCP requests, or roll back browser changes. Existing per-call MCP cancellation
is the cancellation mechanism. After cancellation the agent must record the
settled result or an unknown outcome. The live test did not cancel and resume
an in-flight browser workflow. Resume is manual: the agent revalidates
browser ownership, current policy, Space/tab/source references and research
revision before deciding what to do. Do not imply these features exist through
`zen_workflows` or the research prompt.

The real-agent A/B benchmark remains unrun because provider-reported token
telemetry was unavailable. No token counts or workflow success rates are
estimated or claimed.
