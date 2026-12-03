# Invariants and hardening record

This file records the implicit invariants found in the pure layers, how each
one is checked, the counterexamples found while checking them, and the measured
effect of the canonicalization work. It is a working record, not a claim that
the browser-facing system is formally verified.

## Method

Three levels of evidence are used, and they are labelled separately:

1. **Exhaustive over a finite domain.** Every value in the domain is checked,
   so the result is a proof for that domain. Examples: every policy mode times
   every capability id, every mutating tool, and every string up to a fixed
   length over a small alphabet.
2. **Seeded property test.** A deterministic generator produces inputs; a
   failure prints the exact counterexample. This is falsification, not proof.
3. **Parity against the previous implementation.** The optimized canonicalizer
   was compared with the pre-change implementation over an exhaustive ASCII
   corpus, Unicode edge cases, and 20,000 generated mixed strings.

No proof assistant is used. Nothing here proves DOM behavior, process launch,
private-window behavior, network behavior, or concurrency.

Run the property suite directly:

```bash
npx tsx --test test/unit/invariants.test.ts
```

## Invariant catalog

| Area | Invariant | Evidence |
| --- | --- | --- |
| URL parsing | A normalized URL is http(s) or rejected; normalization is idempotent. | Exhaustive over every string up to length 3 over a 13-character alphabet, plus seeded samples. |
| Host matching | A bare rule matches the host and its subdomains; a `*.` rule matches subdomains only; a lookalike such as `example.com.evil.com` never matches. | Seeded samples and fixed boundary cases. |
| Domain normalization | Trimming, wildcard removal and dot removal are idempotent; malformed wildcard placement fails closed instead of becoming a broader bare host. | Exhaustive over every string up to length 4 over `a . * - space A`, plus fail-closed cases. |
| Site policy | Block wins over rule and allow; a matching deny rule wins over a matching allow rule; the default applies last; `about:blank` is allowed only for `nav.open`. | Fixed cases plus exhaustive capability checks. |
| Capability modes | `evaluateCapability` agrees with `modeAllows` for every mode and capability with no overrides. | Exhaustive 4 x 54 domain. |
| Permanent deny | A permanent deny cannot be allowed by mode or override. | Exhaustive capability domain. |
| Restrictions | A `deny` restriction cannot be overridden by `capabilities[id] = allow`. | Exhaustive capability domain. |
| Invalid policy | An invalid policy allows only `INVALID_POLICY_ALLOWED`. | Exhaustive capability domain. |
| URL requirement | A site-scoped capability without a URL is allowed exactly when it does not set `requireUrl`. | Exhaustive over site-scoped capabilities. |
| Guard coverage | Every mutating tool exists in the catalog and maps to a capability. | Exhaustive over `MUTATING_TOOLS`. |
| Legacy read-only | Legacy `readOnly` is expressed exactly by the restriction set, not by a second code path. | Exhaustive capability domain. |
| Audit redaction | Sensitive argument values, URL credentials, query strings and fragments never survive summarization. | Seeded samples and fixed cases. |
| Audit outcome | Batch outcome is `success` only with zero failures, `partial` when some verified, otherwise `failed`. | Fixed cases. |
| Evidence mapping | `text`, `starts`, `ends` and `folds` have equal length; spans are ordered, in bounds and non-inverted; folds are 0, 1 or 2. | 2,000 seeded strings plus 20,157-case parity corpus. |
| Evidence idempotence | Canonicalizing canonical text changes nothing; composed and decomposed accents agree. | 1,000 seeded strings and fixed cases. |
| Literal search | Matches are ordered, non-overlapping, in bounds, case-insensitively equal to the query, and capped at 50. | 500 seeded pages. |
| Evidence matching | Identical passages without context are ambiguous, never picked arbitrarily; context can select one; absent and overlong quotes never invent a candidate. | Fixed cases plus 300 seeded pages. |
| Snapshot caps | Element caps are integers in 1..200; `snapshotComplete` equals `framesComplete`; limitations are capped. | Fixed case matrix. |
| Target input | Exactly one strategy is accepted; mixed forms and over-cap fields are rejected; text matching is whitespace/case normalized. | Fixed cases and cap boundaries. |
| Config safety | Wrong safety-boolean types, malformed arrays and unknown tool surfaces throw; numeric values clamp; environment overrides are not saved. | Fixed case matrix with a temporary config file. |

## Fix-history coverage

The repository has many fix commits. At the time of this work, `origin/main`
has 36 commits whose subject starts with `fix`, and PR #26 adds two more. Not
all of them can become property tests: several fix browser chrome behavior
that only a live Zen process can exercise. The split is:

| Theme | Representative fixes | Covered by |
| --- | --- | --- |
| URL and site policy | `02b361c`, `c608629`, `52505f6`, `49fd208` | Property tests above. |
| Read-only, guard and audit | `49fd208`, `fc80339` | Property tests above; existing guard tests. |
| Config fail-closed | `49fd208`, `02b361c` | Property tests above. |
| Evidence semantics | `46fd4c5`, `601608b` | Property tests above. |
| Evidence concurrency | `ee534b1` | Existing unit tests; live behavior remains in the live suite. |
| Tabs, spaces, essentials, split view | `168fed4`, `1c4af10`, `767a92c` | Existing unit tests and live suite. |
| Frames and refs | `1ae60a0`, `224ee9d` | Existing unit tests and live suite. |
| Bridge reconnect and identity | `fb6f409`, `1e397c0`, `c6c9c21` | Existing unit tests and live suite. |
| Updates and version | `e5ac4f4`, `9c783f6` | Existing unit tests. |
| Onboarding and skill offer | `a6c83cc`, `3475031`, `e01f733`, `c43cc58` | Existing unit and integration tests. |
| Platform and process detection | `09c909d`, `c4ea1eb` | Existing unit tests; live verification remains open. |
| Research projects and updates | `5343df8`, `c64bbfe`, `434ad39` | Existing unit and integration tests; not direct property targets. |
| Workflow execution (PR #26) | `bc29824`, `1417a6a`, `e703a0d` | PR #26's own tests; this branch was merged with PR #26 and re-run. |
| Packaging and symlinks | `d5d6021` | Existing unit tests. |
| CI and dependency updates | `0a833f1`, `9ecaa3a` | CI only. |

The honest statement is "every fix that has a pure, data-level invariant now
has a property test", not "every fix is property-tested".

## Counterexamples found

1. **Domain normalization was not idempotent.** `normalizeDomainEntry(".*.a")`
   produced `"*.a"`, and a second pass produced `"a"`. Trailing forms such as
   `"a. ."` had the same problem. A first fix made normalization idempotent but
   turned the malformed `".*.a"` into the bare host `"a"`, which broadens a
   legacy allowlist from subdomains to the apex. The final fix trims mixed
   edges, accepts only a leading `*.` wildcard, and returns an empty string for
   any other wildcard placement. A list that normalizes entirely away denies
   everything. The bounded exhaustive proof and the fail-closed cases pass.
2. **`config.ts` used a second domain parser.** It stripped a leading wildcard
   or dot but left a trailing dot, so `".foo."` persisted as `"foo."`. Config
   now uses the shared `normalizeDomainEntry`; the property test asserts
   `"*.Example.com"` and `".foo."` become `"example.com"` and `"foo"`.
3. **The first fast canonicalizer had two parity bugs.** It kept leading
   whitespace and used the end of a collapsed whitespace run instead of the
   first character's end. Both were found by comparing against the pre-change
   implementation and fixed; parity is now exact on 20,157 cases.
4. **Deny precedence is broader than specificity.** A deny rule for
   `example.com` also denies `allowed.example.com`, even if a narrower allow
   rule exists. This is intended deny-first behavior and is now asserted.

## Performance result

Measured on Windows 11 with Node v22.15.1 (win32/x64), an AMD Ryzen 7 4800H
(16 logical CPUs) and 23.4 GiB RAM. The harness is
`npm run bench:evidence`: 3 warmup runs, 15 measured iterations (5 MB uses 5),
median and p95 reported. The same harness was run in a detached `origin/main`
worktree for the baseline.

Inputs: a repeated 70-character ASCII sentence, and a mixed sentence with
accented Latin, curly quotes, an em dash and an apostrophe. Times are medians;
p95 is in the text below.

| Operation | Before | After | Speedup |
| --- | ---: | ---: | ---: |
| Canonicalize 1 MB | 575 ms | 2.4 ms | ~245x |
| Canonicalize 5 MB | 2,932 ms | 11.6 ms | ~253x |
| Case-insensitive literal search, 1 MB | 594 ms | 4.6 ms | ~129x |
| Case-insensitive literal search, 5 MB | 2,662 ms | 14.8 ms | ~180x |
| Normalized evidence match, 1 MB | 555 ms | 2.7 ms | ~209x |
| Normalized evidence match, 5 MB | 2,587 ms | 13.6 ms | ~190x |
| Exact evidence match, 1 MB | 0.10 ms | 0.08 ms | unchanged |
| Fuzzy evidence match, 1 MB | 612 ms | 70.6 ms | ~8.7x |

The 1 MB p95 values were 688 ms to 6.0 ms for canonicalization, 669 ms to
6.6 ms for literal search, 594 ms to 4.8 ms for normalized evidence, and
622 ms to 94 ms for fuzzy evidence. The 5 MB p95 values were 3,513 ms to
13.2 ms, 3,046 ms to 16.7 ms, 2,791 ms to 14.8 ms, and 2,721 ms to 107 ms in
the same order.

The optimized path uses native scanning for printable ASCII runs and a compact
segment map, so it does not build three arrays or a one-million-element string
per call. The old per-character mapping arrays are still available as lazy
getters, which keeps the existing test contract.

A synthetic page with an accented character in almost every word measures
about 162 ms for 1 MB after the work, versus 529 ms before. Literal and
normalized evidence operations are about 3.4x faster there, and fuzzy evidence
about 2.7x. That is not 100x; per-character segments dominate mixed-script
pages. Real pages are usually mostly ASCII, but this limit should be stated
plainly.

Fuzzy matching is now dominated by bounded Levenshtein distance over the
candidate windows, not by canonicalization. It was not forced to 100x because
that would require changing the matching semantics.

## Safe deletion result

The compiler and an import-graph scan found:

- 2 files with no relative importer: `src/bridge/entry.ts` and
  `src/onboard/skill-offer-cli.ts`. Both are build entry points in
  `scripts/build.mjs`, so neither is dead.
- 10 exported symbols referenced only at their declaration site, and 9 unused
  locals, parameters or imports.

Removing them deleted 98 lines. The performance work adds the compact
canonicalizer, so net source size is slightly larger. The safe deletion ceiling
is about 0.25% of `src`, not 50%. Reaching 50% would mean deleting features, not
dead code: page extraction (`read-script.ts`, ~3.5k lines), bridge operations
(`ops.ts`, ~4.5k), tool registration (`server.ts`, ~4k), runtime orchestration
(`runtime.ts`, ~2.6k), bridge host (`host.ts`, ~2.5k), UI (`ui.ts`, ~1.6k), or
onboarding for 28 clients (`clients.ts`, ~1.5k).

## Remaining gaps

- Browser chrome behavior, live launch, private windows, split view, essentials
  and reconnect still need the live suite and, for macOS and Linux, issue #15.
- The exhaustive proofs cover only the stated short-string domains.
- The audit summary caps are tested, but a failing audit write still degrades
  to a single warning by design.
- Fuzzy matching is the remaining performance cost on large pages.
