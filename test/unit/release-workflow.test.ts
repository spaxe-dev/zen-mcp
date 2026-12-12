import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";

const workflow = readFileSync(
  fileURLToPath(
    new URL("../../.github/workflows/release.yml", import.meta.url)
  ),
  "utf8"
);

describe("release workflow", () => {
  it("verifies the tag matches the package version before publishing", () => {
    const guard = workflow.indexOf("Verify tag matches the package version");
    assert.ok(guard >= 0, "tag/version guard is present");

    // The guard must run before either publish step, and must fail the job
    // rather than warn.
    assert.ok(guard < workflow.indexOf("Create GitHub Release"));
    assert.ok(guard < workflow.indexOf("Publish to npm"));
    assert.match(workflow, /github\.ref_name/);
    assert.match(workflow, /require\('\.\/package\.json'\)\.version/);
    assert.match(workflow, /exit 1/);
  });

  it("keeps the publish steps limited to tag refs", () => {
    const publish = workflow.indexOf("Publish to npm");
    assert.ok(publish >= 0);
    const before = workflow.slice(0, publish);
    assert.match(before, /if: startsWith\(github\.ref, 'refs\/tags\/'\)/);
  });

  it("runs the context and skill checks before packing", () => {
    const pack = workflow.indexOf("Pack tarball and checksums");
    assert.ok(pack >= 0);
    const before = workflow.slice(0, pack);
    assert.match(before, /run: npm run context:check/);
    assert.match(before, /run: npm run check:skill/);
  });
});
