import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";

const ci = readFileSync(
  fileURLToPath(new URL("../../.github/workflows/ci.yml", import.meta.url)),
  "utf8"
);

describe("CI workflow", () => {
  it("runs the skill documentation check", () => {
    assert.match(ci, /run: npm run check:skill/);
  });
});
