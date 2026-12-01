# Agent browser research benchmark: harness and run status

Recorded 2026-12-01. This is a separate, standalone harness and report; the
existing benchmark documentation and runtime implementation were not changed.

## Run status

**Actual A/B trials: 0.** The previous run report states that neither a model
provider nor a Zen MCP connection was available. The original ten task prompt
texts and the exact A/B condition definitions were also unavailable in the
context supplied for this continuation. No task answers, scores, token counts,
durations, failures, or interventions have been invented. The machine-readable
raw file therefore has `records: []`; null metadata fields mean unavailable,
not zero.

The task names below are the exact ten task labels supplied for this
continuation. They are not represented as the missing full prompt wording.

1. multi-source research
2. product comparison
3. technical documentation investigation
4. GitHub repository investigation
5. finding specific information on a complex page
6. comparing conflicting sources
7. collecting and verifying quotations
8. multi-tab research
9. navigating dynamic websites
10. organizing sources into a Zen workspace

## Harness

[agent-browser-benchmark.mjs](../../scripts/agent-browser-benchmark.mjs) is a
dependency-free Node script for validating paired A/B JSON records and
summarizing only supplied rows. Every task/trial needs exactly one A row and
one B row. It checks metric types and rejects duplicate, unpaired, or invalid
records. Each row can hold the raw result or a pointer/structured raw artifact.

It summarizes completion, correctness, citation accuracy, calls, measured
provider tokens, separately labeled token estimates, duration, failures,
human interventions, and context consumption (measured tokens, estimates, and
characters). Rates include their numerators and denominators. Missing measured
tokens remain null and are never replaced with estimates; estimates remain in
a separate field with a required method. With no rows, aggregate values are
null and denominators are zero.

Commands:

```sh
node scripts/agent-browser-benchmark.mjs validate docs/context/agent-browser-benchmark-raw.json
node scripts/agent-browser-benchmark.mjs summarize docs/context/agent-browser-benchmark-raw.json
node scripts/agent-browser-benchmark.mjs summarize docs/context/agent-browser-benchmark-raw.json --out /tmp/agent-browser-benchmark-summary.json
```

The raw artifact is [agent-browser-benchmark-raw.json](agent-browser-benchmark-raw.json).
It contains the ten supplied task labels, required A/B metadata keys, a plain
blocker statement, and an empty actual-record array. Populate each condition's
metadata before a run; record all ten prompts verbatim and preserve captured
raw outputs in each row's `rawResult` field or artifact reference.
The generated empty summary is
[agent-browser-benchmark-summary-2026-12-01.json](agent-browser-benchmark-summary-2026-12-01.json).

### Required condition metadata

The raw record format requires these fields independently for A and B:

| Field | Current status |
| --- | --- |
| model, provider, agent, configuration | Unavailable; no provider run |
| surface | Unavailable; A/B conditions were not specified |
| commit | Unavailable for the proposed trial conditions |
| OS, Node, Zen, client | Unavailable for the proposed trial conditions |
| starting conditions | Unavailable; original protocol was not supplied |

For this harness-only work, the checkout was Windows with Node v22.15.1 at
commit `d5d6021238108f297f8171b3c47bc3ce0d9712e9`. That describes the local
validation environment, not an A/B benchmark condition. The repository's
existing benchmark harness describes a scripted MCP client, locally hosted
pages, and an owned headless Zen, but those settings are not assumed for this
different requested benchmark.

## Catalog count reconciliation

I counted the actual arrays in the clean checkout's
[`src/mcp/catalog.ts`](../../src/mcp/catalog.ts) at
`d5d6021238108f297f8171b3c47bc3ce0d9712e9`: Research has 17 names,
Core-only adds 21 (38 total), and Full-only adds 17 (55 total). Thus the
clean checked-out code confirms **17 / 38 / 55**. Its
[`docs/tools.md`](../tools.md) and existing context benchmark also say 17 / 38
/ 55. This does not verify 19 / 58 or the older 17 / 56 snapshot claim; those
refer to different reported states. The dirty project root was not used as the
source of counts and is known to have a different state, so no count is
asserted for it here.

## Validation and limits

The harness was run against the empty raw artifact with the `validate` and
`summarize` commands. Both commands exited 0. Validation printed
`{"valid":true,"records":0,"pairedTasks":0}`. The summary reported zero
source records and zero pairs; rates and unavailable totals are null. It makes
no performance claim. No runtime code was changed, and no live provider or Zen
benchmark was run.
