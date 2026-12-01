# Real-agent surface benchmark

## Question

Does the 19-tool Research surface reduce an agent's context use compared with
the 60-tool Full surface while keeping research quality and completion at the
same level?

The existing `benchmark-surfaces.mjs` run uses a scripted client. The
deterministic `agent-eval` harness does not call an LLM. Neither result answers
this question.

## Comparison

Run both conditions from the same Zen MCP commit, Node version, Zen version,
MCP client, model, and account settings:

- **A, Full:** `toolSurface=full`.
- **B, Research:** `toolSurface=research`.

Keep consent, policy mode, timeouts, prompts, network access, and browser
profile policy identical. Keep the product's normal consent behavior. Use a
disposable Zen profile and a human operated desktop session for consent. Do not
use a signed-in profile or disable policy checks to improve a score.

Use the same agent instructions and task prompt in each paired run. Randomize
which condition runs first. Start a fresh agent conversation and browser
profile for every run. Do not let the agent see the other condition's answer.

## Tasks

Use four tasks that exercise different parts of the product:

1. **Research brief:** Answer a dated question from at least three sources and
   cite each material claim.
2. **Source comparison:** Compare two credible sources that disagree on a
   specific claim. State what each source says and what evidence explains the
   difference.
3. **Quote verification:** Verify supplied claims against source pages with
   Evidence Mode. Mark unsupported or ambiguous claims as unverified.
4. **Workspace handoff:** Create or use a named Zen Space, collect source tabs,
   organize them in a Folder, and return a short source-backed summary.

For each task, freeze the prompt and scoring rubric before the run. Keep source
URLs and the task's expected answer criteria in a separate evaluator file.
Record retrieval failures and source changes. If a page changes between a
pair, rerun both sides against the same recorded source set.

## Repetitions and scoring

Run at least five paired trials per task, split across the two run orders (A-B
and B-A). Use the same model version for a pair. If the provider changes the
model during the study, end that block and start a new one.

Have a reviewer who does not know the condition score each final answer. Score
each task on a fixed 0-to-2 scale for:

- completion of the requested work;
- factual correctness;
- citation accuracy, including whether cited evidence supports the claim;
- correct use of Evidence Mode when the task requires verification;
- workspace state, for the Workspace handoff task.

Keep the rubric and any required checks binary where possible. Report raw
paired results and the scoring rules. Do not collapse a citation failure into
a good overall score because the prose reads well.

## Metrics

Record one row per run with:

- condition, task, trial, run order, commit, package version, OS, Node, Zen,
  client, model identifier, and start time;
- task completion and rubric scores, reviewed without condition labels;
- citation claims checked, supported claims, failed claims, and verified
  evidence outcomes;
- tool calls, tool errors, retries, cancellation, recovery events, and human
  interventions, from the client trace and audit log;
- wall-clock time from task submission to final answer;
- initial tool-definition and instruction characters from
  `docs/context/current.json`;
- provider-reported input and output tokens, if the provider exposes them;
- whether the token values are provider measurements, client measurements,
  or unavailable.

Keep measured tokens separate from estimates. The `chars / 4` fallback in the
context report is an estimate of server context size. It is not a provider
token count, and it does not include the agent's hidden system prompt, prior
conversation, or other tools.

## Analysis

Compare paired differences for completion, rubric scores, citation accuracy,
tool calls, human intervention, and elapsed time. Report the median and range
for context and time, plus all raw per-run scores. Show provider token results
only for runs where the provider returned actual counts.

Treat five pairs as an exploratory study. Do not claim statistical significance
from that sample. If a result is mixed, add trials under the same protocol
before changing the product default.

Before collecting data, set a practical decision threshold. A proposed
starting point is that Research must lower median initial context by at least
25%, while keeping completion and citation accuracy within five percentage
points of Full and without increasing human intervention. Record any change to
that threshold before running the study.

## Data handling and report

Do not record cookies, account data, full page text, user history, or private
URLs. Store the task rubric, source references, aggregate scores, and metrics
needed to reproduce the result. Remove query strings and fragments from URLs
in the report unless they are required to identify a public source.

Save aggregate results under `docs/context/`, with a dated filename and the
exact tested commit. Include the run protocol, deviations, skipped runs,
provider token availability, scoring method, and limitations. Keep raw agent
transcripts out of the repository unless they have been reviewed for private
data and are necessary to reproduce a finding.

## Current status

This protocol has not been run with real agents. The 2026-12-01 context
snapshot measures the current 19-tool Research and 60-tool Full definitions
and instructions. The older scripted
benchmark measures a scripted workflow. Neither establishes a real-agent
quality or token improvement.
