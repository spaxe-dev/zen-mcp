import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";

type FixtureTask = {
  id: string;
  type: string;
  question: string;
  sources: Array<{ url: string; text: string }>;
  expectedClaims: string[];
  expectedRelations: string[];
  expectedUnknowns: string[];
};

const fixture = JSON.parse(
  readFileSync(join(process.cwd(), "docs", "research-evaluation.json"), "utf8")
) as { status: string; tasks: FixtureTask[] };

describe("research evaluation fixture set", () => {
  it("covers five distinct research task types without claiming agent scores", () => {
    assert.equal(fixture.status, "fixture_set_only_not_agent_results");
    assert.equal(fixture.tasks.length, 5);
    assert.equal(new Set(fixture.tasks.map((task) => task.id)).size, 5);
    assert.equal(new Set(fixture.tasks.map((task) => task.type)).size, 5);
    for (const task of fixture.tasks) {
      assert.ok(task.question.length > 0, task.id);
      assert.ok(task.sources.length >= 2, task.id);
      assert.ok(task.expectedClaims.length >= 2, task.id);
      assert.ok(task.expectedUnknowns.length > 0, task.id);
      assert.ok(task.sources.every((source) => new URL(source.url).hostname.endsWith(".invalid") && source.text.length > 0), task.id);
      assert.ok(task.expectedClaims.every((claim) => claim.length > 20), task.id);
    }
  });
});
