import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { DEFAULT_CONFIG } from "../../src/config.js";
import { SERVER_VERSION } from "../../src/shared/brand.js";
import { ZenRuntime } from "../../src/zen/runtime.js";
import { PACKAGE_NAME, writeUpdatePromptState } from "../../src/zen/updates.js";

function makeEntryPoint(root: string, version: string): string {
  const packageRoot = join(root, "node_modules", "@spaxe-dev", "zen-mcp");
  const entry = join(packageRoot, "dist", "cli.js");
  mkdirSync(join(packageRoot, "dist"), { recursive: true });
  writeFileSync(
    join(packageRoot, "package.json"),
    JSON.stringify({ name: PACKAGE_NAME, version })
  );
  writeFileSync(entry, "");
  return entry;
}

describe("update startup verification", () => {
  it("reports verified only when restarted code and package metadata match", async () => {
    const root = mkdtempSync(join(tmpdir(), "zen-mcp-update-verified-"));
    const statePath = join(root, "update.json");
    const entry = makeEntryPoint(root, SERVER_VERSION);
    const oldEntry = process.argv[1];
    const runtime = new ZenRuntime({
      config: { ...DEFAULT_CONFIG, dataDir: root },
      checkUpdate: async () => {
        throw new Error("registry must not be needed to verify a completed install");
      },
    });
    try {
      writeUpdatePromptState(statePath, {
        promptedVersion: SERVER_VERSION,
        pendingInstall: { version: SERVER_VERSION, phase: "restart_required" },
      });
      process.argv[1] = entry;
      await runtime.checkForUpdates({ statePath });
      assert.equal(runtime.hub.updateNotice?.state, "verified");
      assert.equal(runtime.hub.updateNotice?.latestVersion, SERVER_VERSION);
      assert.equal(
        JSON.parse(readFileSync(statePath, "utf8")).pendingInstall,
        undefined
      );
    } finally {
      if (oldEntry === undefined) delete process.argv[1];
      else process.argv[1] = oldEntry;
      await runtime.shutdown();
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("reports an interrupted update when either version differs", async () => {
    const root = mkdtempSync(join(tmpdir(), "zen-mcp-update-interrupted-"));
    const statePath = join(root, "update.json");
    const entry = makeEntryPoint(root, "9.8.7");
    const oldEntry = process.argv[1];
    const runtime = new ZenRuntime({
      config: { ...DEFAULT_CONFIG, dataDir: root },
      checkUpdate: async () => {
        throw new Error("registry must not be needed to report an interrupted install");
      },
    });
    try {
      writeUpdatePromptState(statePath, {
        pendingInstall: { version: "9.8.7", phase: "running" },
      });
      process.argv[1] = entry;
      await runtime.checkForUpdates({ statePath });
      assert.equal(runtime.hub.updateNotice?.state, "interrupted");
      assert.match(runtime.hub.updateNotice?.message ?? "", /Confirm no package-manager install/);
      assert.equal(
        JSON.parse(readFileSync(statePath, "utf8")).pendingInstall.phase,
        "interrupted"
      );
    } finally {
      if (oldEntry === undefined) delete process.argv[1];
      else process.argv[1] = oldEntry;
      await runtime.shutdown();
      rmSync(root, { recursive: true, force: true });
    }
  });
});
