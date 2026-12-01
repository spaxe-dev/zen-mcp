# Real-agent surface benchmark: research report

**Date:** 2026-12-01  
**Status:** No real-agent trials run; evidence audit and reproducible protocol only.  
**Checkout:** clean isolated worktree at `d5d6021238108f297f8171b3c47bc3ce0d9712e9`.

## Result

There is no measured comparison of completion, correctness, citations, tool calls, provider tokens, elapsed time, failures, or human intervention. This environment has no Zen MCP server/tool connection and exposes no per-run provider input/output token trace. It therefore cannot execute the requested paired real-agent runs or score workspace state. No outcome is inferred from scripted results or character counts.

The ten task prompts referred to in the assignment were not present in the available task context. The read-only protocol at `D:\Projects\zen-mcp\docs\context\real-agent-benchmark.md` defines four task classes (research brief, source comparison, quote verification, workspace handoff), not ten frozen prompts. A run should not begin until the actual ten prompts and evaluator criteria are supplied or located.

## Baseline and count reconciliation

These are three distinct snapshots and should not be combined:

| Source | Commit / timestamp | Research | Full | Context data |
| --- | --- | ---: | ---: | --- |
| Clean benchmark worktree catalog | `d5d6021` | 17 | 56 | Catalog code; no matching generated context snapshot |
| Clean worktree `docs/context/current.json` | `c43cc58`, generated 2026-11-20 | 17 | 55 | 35,636 Research combined chars; 82,100 Full combined chars; tokenizer label `chars/4 fallback` |
| Shared dirty root snapshot, read-only | `d5d6021`, generated 2026-12-01 | 19 | 58 | 45,066 Research combined chars; 94,550 Full combined chars; tokenizer label `chars/4 fallback` |

The requested 17/55 matches only the stale `c43cc58` JSON snapshot, not the clean `d5d6021` catalog. The shared root has concurrent uncommitted changes and a matching current snapshot that reports 19/58. The counts and context values are therefore not a coherent same-commit pair for the requested comparison. The shared root and its benchmark brief were not modified.

For reference only, the stale `c43cc58` snapshot's combined characters differ by 56.6% (`1 - 35,636 / 82,100`). The shared-root `d5d6021` snapshot differs by 52.3% (`1 - 45,066 / 94,550`). These are character-count differences in tool definitions plus server instructions, not provider tokens and not a real-agent context measurement. Its `chars/4` fields are estimates and must not appear in a provider-token result column.

## Implementation and methodology findings

- `src/mcp/catalog.ts` in the clean `d5d6021` checkout partitions tools into 17 Research, 22 Core-only, and 17 Full-only tools (56 total). Research includes `zen_tools_search` and `zen_tools_use` for on-demand access to the full catalog.
- In the shared root, the read-only `current.json` snapshot reports 19 Research / 58 total and adds `zen_research_projects` and `zen_research_save` to the Research set. It should be benchmarked as its own exact code state if that surface is the intended product candidate.
- The discovery path is keyword/category search via `zen_tools_search`; exact-name lookup returns a tool description and input schema. `zen_tools_use` invokes a hidden capability through the normal validation, policy, audit, and result paths. `publish=true` can add it to `tools/list` when the client supports list changes. This makes Research capable of reaching tools omitted from its initial surface, with discovery/invocation overhead that should be measured per task.
- The existing `scripts/benchmark-surfaces.mjs` is a scripted local-fixture benchmark. In the inspected root version it disables normal consent (`requireConsent: false`, `ZEN_MCP_REQUIRE_CONSENT=0`) and fixes `ZEN_MCP_TOOL_SURFACE` to `research`; it cannot by itself produce the required compliant Full-vs-Research real-agent comparison. Its local synthetic tasks cover single-page reading, multi-source reading, comparison, evidence lookup, audit, interaction, and one discovery call.
- `scripts/agent-eval.mjs` explicitly uses deterministic policies and has no LLM evaluation. Neither script measures model quality or actual provider tokens.

## Available agent/provider configuration

| Field | Available value |
| --- | --- |
| Provider/runtime | Codex through T3 Code |
| Model | `gpt-6-luna` |
| Agent | Research sub-agent for this task |
| OS | Windows |
| Zen MCP server/client | Not connected in this task environment; no Zen tools are exposed |
| Zen version / account / consent profile | Not available; no Zen session was started |
| Provider usage telemetry | No per-run input/output usage record is exposed here |
| Node version | Not recorded; no benchmark process was run |

This identifies the environment used for the source audit only. It is not a benchmark-run configuration because there were no model-to-Zen trials.

## Raw benchmark data

| Condition | Runs | Completion / rubric | Citation checks | Calls / failures / recovery | Provider tokens | Wall time / intervention |
| --- | ---: | --- | --- | --- | --- | --- |
| Full | 0 | Not measured | Not measured | Not measured | Unavailable | Not measured |
| Research | 0 | Not measured | Not measured | Not measured | Unavailable | Not measured |

No model answer, score, source claim, elapsed time, or token count has been fabricated. There are no skipped or failed trial records because no trial was started.

## Reproducible next run

1. Freeze the exact source commit and regenerate `docs/context/current.json` from that commit. Verify tool names and counts from `tools/list`; keep Research and Full on the same commit, package version, Node, Zen, OS, MCP client, model version, account settings, policy, consent, and network setup.
2. Obtain the ten prompts referenced by the assignment (or formally adopt the four classes from the checked-in protocol). Freeze prompts, source URLs, expected claims, and blind scoring rubrics before running. Record source versions and rerun both sides of a pair if sources change.
3. Run five paired trials per task (100 task runs total for ten tasks), randomized across Full→Research and Research→Full. Start fresh agent conversations and disposable browser profiles for every run. Keep normal consent behavior and use human-operated consent. Do not use a signed-in profile or weaken policy.
4. Capture client traces and audit logs for calls, arguments (redacted), errors, retries, cancellations, recovery, and interventions. Record task submission/final-answer timestamps. Preserve only reviewed, necessary data; do not store cookies, account data, browsing history, full page bodies, or private URLs.
5. Have a condition-blind reviewer score completion, correctness, citation support, Evidence Mode use, and workspace state on the fixed rubric. Report every raw paired result, plus medians/ranges for context and time.
6. Record provider-reported input/output token counts only when returned by the provider. If unavailable, mark them unavailable. Keep tool-definition/instruction characters and any tokenizer estimates in separate fields.
7. Pre-register the decision threshold. The protocol's suggested threshold is at least 25% lower median initial context for Research, with completion and citation accuracy within five percentage points of Full and no increase in human intervention. Treat five pairs per task as exploratory, not statistically significant.

A dedicated agent runner is still needed: it must connect the same actual model/client to both Zen configurations, expose provider usage metadata, and support a disposable Zen profile plus human consent. Do not adapt the current local script by disabling consent or label deterministic fixture results as real-agent measurements.

## Recommendation

Do not change the default surface or make a quality/token claim from these artifacts. First resolve which exact commit/count pair is under study and provide the ten frozen prompts. Then run the paired protocol with a real connected Zen MCP client and provider usage telemetry. The available data supports only a descriptive initial-definition-size comparison, and even that requires matching the snapshot to its source commit.
