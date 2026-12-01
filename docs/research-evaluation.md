# Research evaluation fixtures

`docs/research-evaluation.json` contains five fixed, synthetic tasks spanning
technical comparison, product investigation, science, policy and conflicting
reports. The `.invalid` URLs are identifiers only; the quoted page text is the
offline fixture source. This keeps ordinary fixture validation independent of
live websites.

The dataset is not an agent result. Its integrity test checks that every task
has at least two sources, expected claim strings, relationship labels and
unknowns. No model has
been scored against it yet.

For an agent run, score completion, factual correctness, citation correctness,
quote verification rate, unsupported-claim rate, contradiction precision,
source relevance and task completion. Record tool calls and elapsed time from
the client trace. Save provider-reported input/output token counts only when
the provider returns them; record estimates in separate fields. Review claims
and citations against the fixture text with condition labels hidden. Do not
combine fixture checks with the separate Full-versus-Research A/B benchmark in
`docs/context/real-agent-benchmark.md`.

## Result status

The fixture dataset is checked into the repository. No automated agent
evaluation, live-agent result, completion percentage, citation score or token
count is claimed for it.
