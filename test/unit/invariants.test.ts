/**
 * Property and invariant tests for the pure policy layers.
 *
 * The browser-facing fixes in the history (tab activation, split-view cleanup,
 * essentials, frames, Glance, reconnect) need a real Zen process and stay in
 * the live suite. Everything that can be decided from data is exercised here:
 * URL policy, capability policy, audit redaction, evidence matching, bounded
 * inputs and config parsing.
 *
 * The finite domains (policy modes, capability ids, guard sets, config
 * booleans) are enumerated exhaustively, so those sections are proofs over the
 * whole domain rather than samples. String inputs use a seeded generator; a
 * failure prints the exact counterexample.
 */
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { ALL_TOOL_NAMES } from "../../src/mcp/catalog.js";
import {
  MUTATING_TOOLS,
  auditOutcomeForResult,
  extractToolUrls,
  redactUrlForAudit,
  summarizeArgs,
} from "../../src/mcp/guard.js";
import { loadConfig, saveConfig } from "../../src/config.js";
import {
  canonicalizeEvidenceText,
  decodeHtmlEntities,
  findEvidenceQuote,
} from "../../src/shared/evidence.js";
import {
  CAPABILITIES,
  CAPABILITY_BY_TOOL,
  CAPABILITY_IDS,
  INVALID_POLICY_ALLOWED,
  LEGACY_READ_ONLY_CAPABILITIES,
  MODE_MATRIX,
  POLICY_MODES,
  createPolicy,
  evaluate,
  evaluateCapability,
  isPermanentDeny,
  modeAllows,
  policyFromLegacyConfig,
  siteDecision,
} from "../../src/shared/policy.js";
import { findLiteralMatches } from "../../src/shared/search.js";
import {
  SNAPSHOT_MAX_ELEMENTS,
  SNAPSHOT_MAX_LIMITATIONS,
  clampSnapshotElements,
  snapshotCompleteness,
} from "../../src/shared/snapshot.js";
import {
  TARGET_MAX_CANDIDATES,
  TARGET_REF_CHARS,
  TARGET_SELECTOR_CHARS,
  TARGET_TEXT_CHARS,
  TargetInputError,
  normalizeTargetInput,
  normalizeTargetText,
  targetTextMatches,
} from "../../src/shared/target.js";
import {
  hostMatchesRule,
  isUrlAllowed,
  normalizeDomainEntry,
  normalizeDomainList,
  normalizeHostRule,
  normalizeWebUrl,
} from "../../src/shared/url-policy.js";
import { snapshotOfPolicy } from "./policy-fixtures.js";

function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x1_0000_0000;
  };
}

function randomString(
  random: () => number,
  alphabet: readonly string[],
  maxLength: number
): string {
  const length = Math.floor(random() * (maxLength + 1));
  let value = "";
  for (let index = 0; index < length; index += 1) {
    value += alphabet[Math.floor(random() * alphabet.length)];
  }
  return value;
}

/** Runs a check over generated values and reports the first counterexample. */
function forAll<T>(
  count: number,
  generate: (index: number) => T,
  check: (value: T) => void
): void {
  for (let index = 0; index < count; index += 1) {
    const value = generate(index);
    try {
      check(value);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      throw new Error(
        `Counterexample at case ${index}: ${JSON.stringify(value)}\n${detail}`
      );
    }
  }
}

function snapshot(
  options: Parameters<typeof createPolicy>[0] = {},
  source: Parameters<typeof snapshotOfPolicy>[1] = "file"
) {
  return snapshotOfPolicy(
    createPolicy({ now: new Date("2026-01-01T00:00:00.000Z"), ...options }),
    source
  );
}

describe("URL policy invariants", () => {
  it("accepts only http(s) and is idempotent", () => {
    const random = seededRandom(1);
    const pieces = [
      "example.com",
      "https://example.com/a?b=1#c",
      "http://sub.example.com:8080/x",
      "javascript:alert(1)",
      "data:text/html,hi",
      "//example.com",
      "file:///etc/passwd",
      "https://example.com.evil.com",
      "https://user:pass@example.com/",
      "not a url",
      "",
      "  https://example.com  ",
      "ftp://example.com",
      "https://xn--exmple-cua.com",
    ];
    forAll(
      500,
      () =>
        pieces[Math.floor(random() * pieces.length)] +
        (random() > 0.7 ? `/${randomString(random, ["a", "b", "/", "?"], 8)}` : ""),
      (value) => {
        const parsed = normalizeWebUrl(value);
        if (!parsed) return;
        assert.equal(
          parsed.protocol === "http:" || parsed.protocol === "https:",
          true
        );
        const again = normalizeWebUrl(parsed.href);
        assert.ok(again);
        assert.equal(again.href, parsed.href);
      }
    );
  });

  it("never allows a host outside the allowlist on a label boundary", () => {
    const allowed = ["example.com"];
    for (const url of [
      "https://example.com",
      "https://a.example.com",
      "https://a.b.example.com",
    ]) {
      assert.equal(isUrlAllowed(url, allowed), true, url);
    }
    for (const url of [
      "https://example.com.evil.com",
      "https://notexample.com",
      "https://example.co",
      "https://example.com@evil.com",
      "javascript:alert(1)",
    ]) {
      assert.equal(isUrlAllowed(url, allowed), false, url);
    }
    assert.equal(isUrlAllowed("https://anything.test", []), true);
    assert.equal(isUrlAllowed("https://anything.test", ["..."]), false);
  });

  it("is idempotent over every short URL-shaped string (bounded exhaustive proof)", () => {
    const alphabet = ["a", ".", ":", "/", "?", "#", "@", " ", "h", "t", "p", "s", "1"];
    const visit = (prefix: string, depth: number): void => {
      if (depth === 0) return;
      for (const character of alphabet) {
        const value = prefix + character;
        const parsed = normalizeWebUrl(value);
        if (parsed) {
          assert.ok(
            parsed.protocol === "http:" || parsed.protocol === "https:",
            value
          );
          assert.equal(normalizeWebUrl(parsed.href)?.href, parsed.href, value);
        }
        visit(value, depth - 1);
      }
    };
    visit("", 3);
  });

  it("normalizes domain rules idempotently over short strings", () => {
    const alphabet = ["a", ".", "*", "-", " ", "A"];
    const visit = (prefix: string, depth: number): void => {
      if (depth === 0) return;
      for (const character of alphabet) {
        const value = prefix + character;
        const entry = normalizeDomainEntry(value);
        assert.equal(normalizeDomainEntry(entry), entry, value);
        const rule = normalizeHostRule(value);
        assert.equal(normalizeHostRule(rule), rule, value);
        visit(value, depth - 1);
      }
    };
    visit("", 4);
  });

  it("keeps wildcard rules subdomain-only and bare rules inclusive", () => {
    assert.equal(hostMatchesRule("example.com", "*.example.com"), false);
    assert.equal(hostMatchesRule("a.example.com", "*.example.com"), true);
    assert.equal(hostMatchesRule("example.com", "example.com"), true);
    assert.equal(hostMatchesRule("a.example.com", "example.com"), true);
    assert.equal(hostMatchesRule("notexample.com", "example.com"), false);
    assert.equal(normalizeDomainEntry("  *.Example.COM.  "), "example.com");
    assert.deepEqual(normalizeDomainList(["*.A.com", ".b.com.", ""]), [
      "a.com",
      "b.com",
    ]);
  });

  it("fails closed on malformed wildcard placement", () => {
    assert.equal(normalizeDomainEntry(".*.a"), "");
    assert.equal(normalizeDomainEntry("*.*.a"), "");
    assert.equal(normalizeDomainEntry("a.*.b"), "");
    assert.equal(normalizeHostRule(".*.a"), "");
    assert.equal(normalizeHostRule("*.*.a"), "");
    assert.deepEqual(normalizeDomainList([".*.a", "*.example.com"]), [
      "example.com",
    ]);
    // A configured list that normalizes entirely away must deny, not allow.
    assert.equal(isUrlAllowed("https://a.test", [".*.a"]), false);
  });

  it("removes credentials, query and fragment from audit URLs", () => {
    const secrets = [
      "https://user:pass@example.com/path?token=SECRET#frag",
      "https://example.com/path?q=SECRET",
      "example.com/path?token=SECRET",
    ];
    for (const raw of secrets) {
      const redacted = redactUrlForAudit(raw);
      assert.equal(redacted.includes("SECRET"), false, redacted);
      assert.equal(redacted.includes("user"), false, redacted);
      assert.equal(redacted.includes("pass"), false, redacted);
      assert.equal(redacted.includes("?"), false, redacted);
      assert.equal(redacted.includes("#"), false, redacted);
      assert.equal(redactUrlForAudit(redacted), redacted);
    }
    assert.equal(redactUrlForAudit("javascript:alert(1)"), "javascript:<redacted>");
  });

  it("extracts URLs only for the tools that open or preview a page", () => {
    assert.deepEqual(extractToolUrls("zen_status", { url: "https://a.test" }), []);
    assert.deepEqual(
      extractToolUrls("zen_tabs_open", { urls: ["example.com", "https://b.test"] }),
      ["https://example.com/", "https://b.test/"]
    );
    assert.deepEqual(
      extractToolUrls("zen_show_evidence_batch", {
        citations: [{ url: "https://a.test" }, { url: "javascript:alert(1)" }, null],
      }),
      ["https://a.test/", "javascript:alert(1)"]
    );
  });
});

describe("capability policy invariants", () => {
  it("matches the mode matrix exhaustively", () => {
    for (const mode of POLICY_MODES) {
      const base = snapshot({ mode });
      for (const capability of CAPABILITY_IDS) {
        assert.equal(
          evaluateCapability(base, capability).allowed,
          modeAllows(mode, capability),
          `${mode}/${capability}`
        );
      }
    }
  });

  it("cannot override permanent denies or explicit restrictions", () => {
    for (const capability of CAPABILITY_IDS) {
      if (isPermanentDeny(capability)) {
        const decision = evaluateCapability(
          snapshot({ mode: "full", capabilities: { [capability]: "allow" } }),
          capability
        );
        assert.equal(decision.allowed, false, capability);
        assert.equal(decision.code, "permanently_denied");
        continue;
      }
      const restricted = evaluateCapability(
        snapshot({
          mode: "full",
          capabilities: { [capability]: "allow" },
          restrictions: { [capability]: "deny" },
        }),
        capability
      );
      assert.equal(restricted.allowed, false, capability);
      assert.equal(restricted.code, "restricted");
    }
  });

  it("never enables an explicit-only capability by mode alone", () => {
    for (const capability of CAPABILITY_IDS) {
      if (!CAPABILITIES[capability].explicitOnly) continue;
      for (const mode of POLICY_MODES) {
        assert.equal(MODE_MATRIX[mode][capability], false, `${mode}/${capability}`);
        const decision = evaluateCapability(snapshot({ mode }), capability);
        assert.equal(decision.allowed, false, `${mode}/${capability}`);
        assert.equal(decision.code, "explicit_allow_required");
      }
      const allowed = evaluateCapability(
        snapshot({ mode: "restricted", capabilities: { [capability]: "allow" } }),
        capability
      );
      assert.equal(allowed.allowed, true, capability);
    }
  });

  it("denies everything outside the invalid-policy allowlist", () => {
    const invalid = snapshot({ mode: "full" }, "invalid");
    for (const capability of CAPABILITY_IDS) {
      assert.equal(
        evaluateCapability(invalid, capability).allowed,
        INVALID_POLICY_ALLOWED.has(capability),
        capability
      );
    }
  });

  it("applies block, deny rule, allow rule and default in that order", () => {
    const websites = {
      default: "deny" as const,
      allow: ["example.com"],
      block: ["bad.example.com"],
      rules: [
        { host: "example.com", capabilities: { "page.read": "deny" as const } },
        { host: "allowed.example.com", capabilities: { "page.read": "allow" as const } },
      ],
    };
    assert.equal(siteDecision(websites, "https://bad.example.com/x", "page.read").code, "site_blocked");
    assert.equal(siteDecision(websites, "https://example.com/x", "page.read").code, "site_rule_denied");
    assert.equal(
      siteDecision(websites, "https://allowed.example.com/x", "page.read").code,
      "site_rule_denied"
    );
    assert.equal(siteDecision(websites, "https://other.test/x", "page.read").code, "site_default_denied");
    assert.equal(siteDecision(websites, "about:blank", "nav.open").allowed, true);
    assert.equal(siteDecision(websites, "about:blank", "page.read").allowed, false);
    assert.equal(siteDecision(websites, "javascript:alert(1)", "nav.open").code, "internal_page");
    const allowOnly = {
      default: "deny" as const,
      allow: [],
      block: [],
      rules: [
        { host: "allowed.test", capabilities: { "page.read": "allow" as const } },
      ],
    };
    assert.equal(siteDecision(allowOnly, "https://allowed.test/x", "page.read").allowed, true);
  });

  it("requires a URL only when the capability declares one", () => {
    const base = snapshot({ mode: "full" });
    for (const capability of CAPABILITY_IDS) {
      const meta = CAPABILITIES[capability];
      if (!meta.siteScoped || meta.permanentDeny) continue;
      if (!evaluateCapability(base, capability).allowed) continue;
      const decision = evaluate(base, { capability });
      assert.equal(
        decision.allowed,
        !meta.requireUrl,
        `${capability} without a URL`
      );
      if (meta.requireUrl) assert.equal(decision.code, "unscoped_url");
    }
  });

  it("keeps every mutating tool mapped to a capability", () => {
    for (const tool of MUTATING_TOOLS) {
      assert.equal(ALL_TOOL_NAMES.includes(tool), true, `${tool} missing from catalog`);
      assert.ok(CAPABILITY_BY_TOOL.has(tool), `${tool} missing from capability registry`);
    }
  });

  it("expresses legacy read-only exactly as restrictions", () => {
    const policy = policyFromLegacyConfig({ readOnly: true }, new Date(0));
    for (const capability of CAPABILITY_IDS) {
      const decision = evaluateCapability(
        snapshotOfPolicy(policy, "legacy"),
        capability
      );
      const expected = LEGACY_READ_ONLY_CAPABILITIES.includes(capability);
      assert.equal(decision.code === "restricted", expected, capability);
    }
  });
});

describe("evidence canonicalization invariants", () => {
  const alphabet = [
    "a", "Z", "0", " ", "\t", "\n", ".", ",", "'", '"',
    "é", "e\u0301", "—", "…", "\u200b", "\u0000", "日", "😀", "①", "ß",
  ];

  it("keeps every canonical unit inside a monotonic raw span", () => {
    const random = seededRandom(2);
    forAll(
      2_000,
      () => randomString(random, alphabet, 80),
      (input) => {
        const canonical = canonicalizeEvidenceText(input);
        assert.equal(canonical.text.length, canonical.starts.length);
        assert.equal(canonical.text.length, canonical.ends.length);
        assert.equal(canonical.text.length, canonical.folds.length);
        assert.equal(canonical.text, canonical.text.trim());
        assert.equal(/ {2,}/.test(canonical.text), false);
        let previousStart = 0;
        let previousEnd = 0;
        for (let index = 0; index < canonical.text.length; index += 1) {
          const start = canonical.starts[index];
          const end = canonical.ends[index];
          assert.ok(start >= 0 && end <= input.length, `span ${index}`);
          assert.ok(start <= end, `inverted span ${index}`);
          assert.ok(start >= previousStart && end >= previousEnd, `order ${index}`);
          assert.ok([0, 1, 2].includes(canonical.folds[index]), `fold ${index}`);
          previousStart = start;
          previousEnd = end;
        }
      }
    );
  });

  it("is idempotent on canonical text and folds composed/decomposed accents alike", () => {
    const random = seededRandom(3);
    forAll(
      1_000,
      () => randomString(random, alphabet, 60),
      (input) => {
        const once = canonicalizeEvidenceText(input).text;
        const twice = canonicalizeEvidenceText(once).text;
        assert.equal(twice, once);
      }
    );
    assert.equal(
      canonicalizeEvidenceText("café").text,
      canonicalizeEvidenceText("cafe\u0301").text
    );
  });

  it("keeps the exact reference mapping for fixed Unicode and whitespace cases", () => {
    const cases = [
      {
        input: "A  café\n",
        text: "a cafe",
        starts: [0, 1, 3, 4, 5, 6],
        ends: [1, 2, 4, 5, 6, 7],
        folds: [0, 1, 0, 0, 0, 2],
      },
      {
        input: "a\tb\nc",
        text: "a b c",
        starts: [0, 1, 2, 3, 4],
        ends: [1, 2, 3, 4, 5],
        folds: [0, 1, 0, 1, 0],
      },
      {
        input: "  x  ",
        text: "x",
        starts: [2],
        ends: [3],
        folds: [0],
      },
      {
        input: "cafe\u0301",
        text: "cafe",
        starts: [0, 1, 2, 3],
        ends: [1, 2, 3, 5],
        folds: [0, 0, 0, 2],
      },
      {
        input: "\u2026",
        text: "...",
        starts: [0, 0, 0],
        ends: [1, 1, 1],
        folds: [1, 1, 1],
      },
      {
        input: "\u{1f600}",
        text: "\u{1f600}",
        starts: [0, 0],
        ends: [2, 2],
        folds: [0, 0],
      },
      {
        input: "a\u200bb",
        text: "ab",
        starts: [0, 2],
        ends: [1, 3],
        folds: [0, 0],
      },
      {
        input: "\u2460",
        text: "1",
        starts: [0],
        ends: [1],
        folds: [2],
      },
      {
        input: "\uff21\uff22\uff23",
        text: "abc",
        starts: [0, 1, 2],
        ends: [1, 2, 3],
        folds: [2, 2, 2],
      },
      {
        input: "x\u00a0y",
        text: "x y",
        starts: [0, 1, 2],
        ends: [1, 2, 3],
        folds: [0, 1, 0],
      },
    ];
    for (const expected of cases) {
      const canonical = canonicalizeEvidenceText(expected.input);
      assert.deepEqual(
        {
          text: canonical.text,
          starts: canonical.starts,
          ends: canonical.ends,
          folds: canonical.folds,
        },
        {
          text: expected.text,
          starts: expected.starts,
          ends: expected.ends,
          folds: expected.folds,
        },
        JSON.stringify(expected.input)
      );
    }
  });

  it("decodes entities idempotently and preserves unknown ones", () => {
    for (const input of [
      "Tom &amp; Jerry",
      "&copy; 2026",
      "&#65;&#x42;",
      "&unknown; &amp;",
    ]) {
      const once = decodeHtmlEntities(input);
      assert.equal(decodeHtmlEntities(once), once);
    }
    assert.equal(decodeHtmlEntities("&unknown;"), "&unknown;");
  });
});

describe("literal search invariants", () => {
  it("returns ordered, non-overlapping, in-bounds matches", () => {
    const random = seededRandom(4);
    const words = ["alpha", "beta", "gamma", "delta", "needle", "hay"];
    forAll(
      500,
      () => {
        let page = "";
        for (let index = 0; index < 60; index += 1) {
          page += `${words[Math.floor(random() * words.length)]} `;
        }
        return { page, query: words[Math.floor(random() * words.length)] };
      },
      ({ page, query }) => {
        const outcome = findLiteralMatches(page, { query });
        assert.ok(outcome.matches.length <= 50);
        assert.ok(outcome.totalMatches >= outcome.matches.length);
        let previousEnd = 0;
        for (const match of outcome.matches) {
          assert.ok(match.start >= previousEnd, "overlap or disorder");
          assert.ok(match.end <= page.length && match.start < match.end);
          assert.equal(
            page.slice(match.start, match.end).toLowerCase(),
            query.toLowerCase()
          );
          previousEnd = match.end;
        }
        if (outcome.scanStopped) assert.ok(outcome.totalMatches >= 5_000);
      }
    );
  });

  it("treats an empty query as no matches", () => {
    assert.deepEqual(findLiteralMatches("anything", { query: "   " }), {
      matches: [],
      totalMatches: 0,
      scanStopped: false,
    });
  });
});

describe("evidence matching invariants", () => {
  it("never picks one of several identical passages without context", () => {
    const page = "alpha beta gamma alpha beta gamma";
    const outcome = findEvidenceQuote(page, { quote: "alpha beta" });
    assert.equal(outcome.status, "ambiguous");
    if (outcome.status !== "ambiguous") return;
    assert.equal(outcome.occurrences, 2);
    for (const candidate of outcome.candidates) {
      assert.equal(page.slice(candidate.start, candidate.end), "alpha beta");
    }
  });

  it("uses context to select one of several identical passages", () => {
    const page =
      "alpha beta gamma " +
      "x ".repeat(300) +
      "filler delta epsilon " +
      "y ".repeat(300) +
      "filler omega";
    const outcome = findEvidenceQuote(page, {
      quote: "filler",
      context: "delta epsilon",
    });
    assert.equal(outcome.status, "matched");
    if (outcome.status !== "matched") return;
    assert.equal(outcome.candidate.method, "context");
    assert.equal(page.slice(outcome.candidate.start, outcome.candidate.end), "filler");
  });

  it("reports absent and overlong quotes without inventing a candidate", () => {
    assert.equal(
      findEvidenceQuote("The quick brown fox", { quote: "missing phrase" }).status,
      "not_found"
    );
    assert.equal(
      findEvidenceQuote("b".repeat(400), { quote: "a".repeat(301) }).status,
      "not_found"
    );
  });

  it("keeps matched offsets valid for exact and fuzzy matches", () => {
    const random = seededRandom(5);
    const words = ["alpha", "beta", "gamma", "delta", "epsilon"];
    forAll(
      300,
      () => {
        let page = "";
        for (let index = 0; index < 80; index += 1) {
          page += `${words[Math.floor(random() * words.length)]} `;
        }
        const start = Math.floor(random() * (page.length - 20));
        return { page, quote: page.slice(start, start + 12).trim() };
      },
      ({ page, quote }) => {
        if (!quote) return;
        const outcome = findEvidenceQuote(page, { quote });
        if (outcome.status === "matched" || outcome.status === "low_confidence") {
          const candidate = outcome.candidate;
          assert.ok(candidate.start >= 0 && candidate.end <= page.length);
          assert.ok(candidate.start < candidate.end);
          assert.ok(candidate.excerpt.length > 0);
        }
      }
    );
  });
});

describe("audit redaction invariants", () => {
  it("never retains sensitive argument values", () => {
    const secret = "correct horse battery staple";
    const summary = summarizeArgs({
      quote: secret,
      context: secret,
      text: secret,
      nested: { answer: secret, question: secret },
      url: "https://user:pass@example.com/path?token=SECRET#frag",
      urls: ["https://example.com/a?token=SECRET"],
    });
    const serialized = JSON.stringify(summary);
    assert.equal(serialized.includes(secret), false);
    assert.equal(serialized.includes("SECRET"), false);
    assert.equal(serialized.includes("user:pass"), false);
    assert.match(serialized, /<redacted \d+ chars sha256:[0-9a-f]{12}>/);
  });

  it("bounds arrays, depth and long strings", () => {
    const summary = summarizeArgs({
      items: Array.from({ length: 25 }, (_, index) => `item-${index}`),
      deep: { a: { b: { c: { d: "too deep" } } } },
      long: "x".repeat(600),
    }) as Record<string, unknown>;
    assert.equal((summary.items as unknown[]).length, 21);
    assert.equal((summary.items as unknown[])[20], "<5 more>");
    assert.equal(JSON.stringify(summary).includes("too deep"), false);
    assert.match(JSON.stringify(summary.long), /^"sha256:[0-9a-f]{12} \(600 chars\)"$/);
  });

  it("derives batch outcomes consistently", () => {
    assert.equal(
      auditOutcomeForResult("zen_show_evidence_batch", {
        ok: true, total: 3, verified: 3, failed: 0,
      }).outcome,
      "success"
    );
    assert.equal(
      auditOutcomeForResult("zen_show_evidence_batch", {
        ok: true, total: 3, verified: 2, failed: 1,
      }).outcome,
      "partial"
    );
    assert.equal(
      auditOutcomeForResult("zen_show_evidence_batch", {
        ok: false, total: 3, verified: 0, failed: 3,
      }).outcome,
      "failed"
    );
    const plain = auditOutcomeForResult("zen_status", { ok: false });
    assert.equal(plain.ok, false);
    assert.equal(plain.executed, true);
    assert.equal(plain.outcome, undefined);
  });
});

describe("bounded input invariants", () => {
  it("clamps snapshot element caps to 1-200", () => {
    for (const value of [
      undefined, null, "", 0, -1, 1, 100, 200, 201, 1_000,
      Number.NaN, Number.POSITIVE_INFINITY, "42", "nope", 3.9,
    ]) {
      const clamped = clampSnapshotElements(value);
      assert.equal(Number.isInteger(clamped), true, String(value));
      assert.ok(clamped >= 1 && clamped <= SNAPSHOT_MAX_ELEMENTS, String(value));
    }
    assert.equal(clampSnapshotElements(undefined), 100);
    assert.equal(clampSnapshotElements("nope"), 100);
    assert.equal(clampSnapshotElements(999), SNAPSHOT_MAX_ELEMENTS);
  });

  it("keeps snapshot completeness and its limitations consistent", () => {
    const cases = [
      { selectorUsed: false, relevantFrames: 0, scannedFrames: 0, failedFrames: 0, listedTruncated: false, listedSkipped: 0 },
      { selectorUsed: false, relevantFrames: 12, scannedFrames: 10, failedFrames: 0, listedTruncated: false, listedSkipped: 0 },
      { selectorUsed: false, relevantFrames: 2, scannedFrames: 2, failedFrames: 1, listedTruncated: false, listedSkipped: 0 },
      { selectorUsed: false, relevantFrames: 2, scannedFrames: 2, failedFrames: 0, listedTruncated: true, listedSkipped: 0 },
      { selectorUsed: false, relevantFrames: 2, scannedFrames: 2, failedFrames: 0, listedTruncated: false, listedSkipped: 2 },
      { selectorUsed: true, relevantFrames: 99, scannedFrames: 0, failedFrames: 9, listedTruncated: true, listedSkipped: 9 },
    ];
    for (const input of cases) {
      const result = snapshotCompleteness(input);
      assert.equal(result.snapshotComplete, result.framesComplete);
      assert.ok(result.limitations.length <= SNAPSHOT_MAX_LIMITATIONS);
      if (!result.framesComplete) assert.ok(result.limitations.length > 0);
    }
  });

  it("accepts exactly one target strategy and enforces its cap", () => {
    assert.deepEqual(normalizeTargetInput({ ref: " e12 " }), {
      kind: "ref", ref: "e12", legacy: true,
    });
    assert.deepEqual(
      normalizeTargetInput({ target: { role: "BUTTON", name: "  Save  " } }),
      { kind: "role", role: "button", name: "Save", match: "exact", legacy: false }
    );
    assert.throws(
      () => normalizeTargetInput({ ref: "e12", selector: "#x" }),
      TargetInputError
    );
    assert.throws(
      () => normalizeTargetInput({ target: { role: "button", name: "Save", text: "Save" } }),
      TargetInputError
    );
    assert.throws(
      () => normalizeTargetInput({ target: { selector: "#x", match: "contains" } }),
      TargetInputError
    );
    assert.throws(
      () => normalizeTargetInput({ ref: "x".repeat(TARGET_REF_CHARS + 1) }),
      TargetInputError
    );
    assert.throws(
      () => normalizeTargetInput({ selector: "x".repeat(TARGET_SELECTOR_CHARS + 1) }),
      TargetInputError
    );
    assert.throws(
      () => normalizeTargetInput({ target: { text: "x".repeat(TARGET_TEXT_CHARS + 1) } }),
      TargetInputError
    );
    assert.ok(TARGET_MAX_CANDIDATES >= 1);
  });

  it("matches normalized target text consistently", () => {
    assert.equal(normalizeTargetText("  Save\t Changes "), "save changes");
    assert.equal(targetTextMatches("  Save   changes ", "save changes", "exact"), true);
    assert.equal(targetTextMatches("Save changes now", "save changes", "contains"), true);
    assert.equal(targetTextMatches("Save changes now", "save changes", "exact"), false);
    assert.equal(targetTextMatches("anything", "   ", "contains"), false);
  });
});

describe("config fail-closed invariants", () => {
  const ENV_KEYS = [
    "ZEN_MCP_CONFIG", "ZEN_MCP_DATA_DIR", "ZEN_MCP_MARIONETTE_PORT",
    "ZEN_MCP_READ_ONLY", "ZEN_MCP_AUDIT_LOG", "ZEN_MCP_ALLOWED_DOMAINS",
    "ZEN_MCP_WATCH_MIN_INTERVAL_SECONDS", "ZEN_MCP_USE_DEFAULT_PROFILE",
    "ZEN_MCP_REQUIRE_CONSENT", "ZEN_MCP_CONSENT_TIMEOUT_SECONDS",
    "ZEN_MCP_LAUNCH_ARGS", "ZEN_MCP_TOOL_SURFACE", "ZEN_MCP_ZEN_PATH",
    "ZEN_MCP_PROFILE",
  ];

  function withConfig(
    content: string | undefined,
    run: (file: string) => void
  ): void {
    const dir = mkdtempSync(join(tmpdir(), "zen-mcp-invariants-"));
    const file = join(dir, "config.json");
    if (content !== undefined) writeFileSync(file, content);
    const saved = new Map(ENV_KEYS.map((key) => [key, process.env[key]]));
    for (const key of ENV_KEYS) delete process.env[key];
    process.env.ZEN_MCP_CONFIG = file;
    try {
      run(file);
    } finally {
      for (const [key, value] of saved) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      rmSync(dir, { recursive: true, force: true });
    }
  }

  it("rejects wrong safety-boolean types instead of failing open", () => {
    for (const field of [
      "readOnly", "requireConsent", "autoLaunch", "auditLog",
      "useDefaultProfile", "autoAttachWindows",
    ]) {
      withConfig(JSON.stringify({ [field]: "yes" }), () => {
        assert.throws(() => loadConfig(), /must be true or false/, field);
      });
    }
    withConfig(JSON.stringify({ readOnly: 1 }), () => {
      assert.throws(() => loadConfig(), /must be true or false/);
    });
  });

  it("rejects malformed arrays and tool surfaces", () => {
    withConfig(JSON.stringify({ allowedDomains: "example.com" }), () => {
      assert.throws(() => loadConfig(), /array of strings/);
    });
    withConfig(JSON.stringify({ allowedDomains: ["ok", 3] }), () => {
      assert.throws(() => loadConfig(), /array of strings/);
    });
    withConfig(JSON.stringify({ toolSurface: "everything" }), () => {
      assert.throws(() => loadConfig(), /toolSurface/);
    });
    withConfig(JSON.stringify([1, 2]), () => {
      assert.throws(() => loadConfig(), /expected a JSON object/);
    });
  });

  it("clamps numeric settings and normalizes domains", () => {
    withConfig(
      JSON.stringify({
        marionettePort: 99_999,
        consentTimeoutSeconds: -5,
        watchMinIntervalSeconds: 0,
        launchTimeoutMs: "not-a-number",
        askTimeoutSeconds: 1e9,
        allowedDomains: ["*.Example.com", ".foo."],
      }),
      () => {
        const config = loadConfig();
        assert.equal(config.marionettePort, 65_535);
        assert.equal(config.consentTimeoutSeconds, 1);
        assert.equal(config.watchMinIntervalSeconds, 1);
        assert.equal(config.launchTimeoutMs, 45_000);
        assert.equal(config.askTimeoutSeconds, 3_600);
        assert.deepEqual(config.allowedDomains, ["example.com", "foo"]);
      }
    );
  });

  it("does not bake environment overrides into the saved file", () => {
    withConfig("{}", (file) => {
      process.env.ZEN_MCP_READ_ONLY = "1";
      process.env.ZEN_MCP_ALLOWED_DOMAINS = "env.example";
      assert.equal(loadConfig().readOnly, true);
      assert.deepEqual(loadConfig().allowedDomains, ["env.example"]);
      saveConfig({});
      const saved = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
      assert.equal(saved.readOnly, false);
      assert.deepEqual(saved.allowedDomains, []);
    });
  });
});
