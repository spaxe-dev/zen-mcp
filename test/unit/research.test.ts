import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import {
  prepareResearchSave,
  ResearchStore,
  researchSaveInputSchema,
  type PreparedResearchSave,
} from "../../src/zen/research.js";
import type { EvidenceBatchResult } from "../../src/shared/protocol.js";

function input(overrides: Record<string, unknown> = {}) {
  return researchSaveInputSchema.parse({
    name: "Climate sources",
    question: "What did the source report?",
    status: "in_progress",
    sources: [{
      url: "https://example.com/report#section",
      sourceType: "primary",
      quality: "unknown",
      relevance: "high",
      relevanceRationale: "Directly addresses the question.",
    }],
    claims: [{
      id: "claim-1",
      text: "The report states the result.",
      kind: "source_reported",
      evidence: [{ sourceUrl: "https://example.com/report", quote: "Result was 42." }],
    }],
    relationships: [],
    ...overrides,
  });
}

function batch(verified: boolean): EvidenceBatchResult {
  return {
    ok: true,
    total: 1,
    matched: 1,
    verified: verified ? 1 : 0,
    failed: 0,
    openedTabs: 0,
    reusedTabs: 1,
    focused: false,
    results: [{
      ok: true,
      tabId: "tab-1",
      url: "https://example.com/report",
      title: "Report title",
      sourceUrl: "https://example.com/report",
      tabReused: true,
      focused: false,
      verified,
      matchedQuote: verified ? "Result was 42." : undefined,
      matchMethod: verified ? "exact" : "fuzzy",
      confidence: 1,
    }],
  };
}

function createStore(allowsUrl: (url: string) => boolean = () => true) {
  const dir = mkdtempSync(join(tmpdir(), "zen-mcp-research-"));
  return { dir, store: new ResearchStore(dir, allowsUrl) };
}

describe("research project preparation", () => {
  it("normalizes credential-free URLs and rejects invalid graph references", () => {
    const prepared = prepareResearchSave(input());
    assert.equal(prepared.sources[0]?.url, "https://example.com/report");
    assert.equal(prepared.sources[0]?.domain, "example.com");
    assert.equal(prepared.citations.length, 1);
    assert.throws(() => prepareResearchSave(input({
      sources: [
        { url: "https://example.com/report", sourceType: "primary", quality: "unknown", relevance: "unknown" },
        { url: "https://example.com/report#duplicate", sourceType: "primary", quality: "unknown", relevance: "unknown" },
      ],
    })), /Duplicate source URL/);
    assert.throws(() => prepareResearchSave(input({
      sources: [{ url: "https://user:secret@example.com/report", sourceType: "primary", quality: "unknown", relevance: "unknown" }],
    })), /credential-free/);
    assert.throws(() => prepareResearchSave(input({
      relationships: [{ fromClaimId: "claim-1", toClaimId: "missing", type: "contradicts", rationale: "Compared claims." }],
    })), /refer to claims/);
  });

  it("requires rationale for non-unknown source assessments", () => {
    assert.throws(() => prepareResearchSave(input({
      sources: [{ url: "https://example.com", sourceType: "unknown", quality: "high", relevance: "unknown" }],
      claims: [],
    })), /needs a rationale/);
  });
});

describe("ResearchStore", () => {
  it("persists verified provenance, revisions, policy-filtered reads, and deletion", () => {
    const { dir, store } = createStore((url) => !url.includes("blocked.example"));
    try {
      const draft = prepareResearchSave(input());
      const first = store.save(draft, batch(true));
      assert.equal(first.project.revision, 1);
      assert.equal(first.project.sources[0]?.titleProvenance, "browser_observed");
      assert.equal(first.project.claims[0]?.evidenceStatus, "quote_verified");
      assert.equal(first.verification[0]?.status, "quote_verified");
      assert.equal(store.get(first.project.id)?.project.claims[0]?.evidence[0]?.verification, "quote_verified");

      const next = prepareResearchSave(input({ projectId: first.project.id, expectedRevision: 1, status: "complete" }));
      const second = store.save(next, batch(false));
      assert.equal(second.project.revision, 2);
      assert.equal(second.project.claims[0]?.evidenceStatus, "unverified");
      const stale = prepareResearchSave(input({
        projectId: first.project.id,
        expectedRevision: 1,
      }));
      assert.throws(() => store.save(stale, batch(true)), /revision changed/);

      const blockedDraft = prepareResearchSave(input({ name: "Blocked", sources: [{
        url: "https://blocked.example/report", sourceType: "primary", quality: "unknown", relevance: "unknown",
      }], claims: [] }));
      const blocked = store.save(blockedDraft, null).project;
      const visible = store.get(blocked.id);
      assert.equal(visible?.filteredSources, 1);
      assert.equal(visible?.project.sources.length, 0);
      assert.match(readFileSync(join(dir, "research.json"), "utf8"), /"version": 1/);
      assert.throws(() => store.delete(first.project.id, 1), /revision changed/);
      assert.equal(store.delete(first.project.id, 2), true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("never persists citations without complete verification results", () => {
    const { dir, store } = createStore();
    try {
      const draft: PreparedResearchSave = prepareResearchSave(input());
      assert.throws(() => store.save(draft, null), /results are required/);
      const incomplete = { ...batch(true), results: [] };
      assert.throws(() => store.save(draft, incomplete), /one result per quotation/);
      assert.equal(store.list().length, 0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("refuses symlinked store files", { skip: process.platform === "win32" }, () => {
    const { dir, store } = createStore();
    const target = join(dir, "target.json");
    try {
      symlinkSync(target, store.path);
      assert.throws(() => store.list(), /symbolic link/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
