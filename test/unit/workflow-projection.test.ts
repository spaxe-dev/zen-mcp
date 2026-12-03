import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  projectWorkflowResult,
  validateProjectedOutput,
} from "../../src/zen/workflow-projection.js";

describe("workflow result projection usage", () => {
  it("records tabs actually opened by an evidence batch, not its citation count", () => {
    const projection = projectWorkflowResult(
      "zen_show_evidence_batch",
      { citations: [{}, {}, {}, {}] },
      {
        ok: true,
        total: 4,
        matched: 4,
        verified: 4,
        failed: 0,
        openedTabs: 1,
        reusedTabs: 3,
        focused: false,
        results: [],
      }
    );
    assert.equal(projection.kind, "completed");
    assert.deepEqual(projection.usage, { tabsCreated: 1 });
  });

  it("counts Evidence Mode tabs opened by a research save as tab usage", () => {
    const projection = projectWorkflowResult(
      "zen_research_save",
      { project: { sources: [], claims: [] } },
      {
        projectId: "11111111-1111-4111-8111-111111111111",
        revision: 2,
        name: "EV pricing",
        status: "complete",
        sourceCount: 3,
        claimCount: 2,
        verifiedQuotes: 2,
        unverifiedQuotes: 0,
        openedTabs: 2,
        reusedTabs: 1,
        verification: [],
        verificationLimit: "text match only",
      }
    );
    assert.equal(projection.kind, "completed");
    if (projection.kind !== "completed") return;
    assert.deepEqual(projection.usage, { sourcesCollected: 3, tabsCreated: 2 });
    assert.equal(projection.outputs.openedTabs, 2);
    assert.equal(projection.outputs.reusedTabs, 1);
    assert.doesNotThrow(() =>
      validateProjectedOutput("zen_research_save", projection.outputs)
    );
  });

  it("treats a research save without Evidence Mode as opening no tabs", () => {
    const projection = projectWorkflowResult("zen_research_save", {}, {
      projectId: "11111111-1111-4111-8111-111111111111",
      revision: 1,
      name: "No evidence",
      status: "in_progress",
      sourceCount: 1,
      claimCount: 0,
      verifiedQuotes: 0,
      unverifiedQuotes: 0,
      openedTabs: 0,
      reusedTabs: 0,
      verification: [],
      verificationLimit: "text match only",
    });
    assert.equal(projection.kind, "completed");
    assert.deepEqual(projection.usage, { sourcesCollected: 1, tabsCreated: 0 });
  });
});
