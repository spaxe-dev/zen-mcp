import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";
import { ALL_TOOL_NAMES, toolsForSurface } from "../../src/mcp/catalog.js";

const read = (relative: string): string =>
  readFileSync(
    fileURLToPath(new URL(`../../${relative}`, import.meta.url)),
    "utf8"
  );

describe("documentation consistency", () => {
  it("keeps the README and tool docs counts in step with the catalog", () => {
    const full = ALL_TOOL_NAMES.length;
    const research = toolsForSurface("research").size;
    const core = toolsForSurface("core").size;
    const readme = read("README.md");
    const tools = read("docs/tools.md");

    assert.ok(readme.includes(`There are ${full} tools,`));
    assert.ok(tools.includes(`exposes ${full} tools over MCP`));
    assert.ok(tools.includes(`lists ${research} of them`));
    assert.ok(
      tools.includes(`\`core\` lists ${core} and \`full\` lists all ${full}`)
    );
  });

  it("keeps the configuration surface table in step with the catalog", () => {
    const config = read("docs/configuration.md");
    for (const surface of ["research", "core", "full"] as const) {
      const count = toolsForSurface(surface).size;
      assert.ok(
        config.includes(`| \`${surface}\` | ${count} |`),
        `${surface} lists ${count} tools`
      );
    }
  });

  it("keeps the README status line at the package version", () => {
    const pkg = JSON.parse(read("package.json")) as { version: string };
    assert.ok(
      read("README.md").includes(`Status: **${pkg.version}, pre-1.0.**`)
    );
  });
});
