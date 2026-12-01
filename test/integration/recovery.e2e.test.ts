import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { join } from "node:path";
import {
  e2eEnabled,
  removeTestProfile,
  testConfig,
  testProfilePath,
} from "./helpers.js";
import { isPortOpen, terminateZenProcess, waitForProcessExit } from "../../src/zen/launcher.js";
import { SystemProcessProbe } from "../../src/zen/process-identity.js";
import { ZenRuntime } from "../../src/zen/runtime.js";

describe(
  "owned browser recovery against a real browser",
  { skip: e2eEnabled() ? false : "set ZEN_MCP_E2E=1 to run" },
  () => {
    let runtime: ZenRuntime;
    let profile = "";
    let browserPid: number | null = null;
    let browserIdentity: Awaited<ReturnType<SystemProcessProbe["probe"]>> | null = null;
    const probe = new SystemProcessProbe();

    before(async () => {
      assert.equal(
        process.env.ZEN_MCP_TEST_PROFILE,
        undefined,
        "recovery test refuses a caller-selected profile; use a generated disposable profile"
      );
      profile = testProfilePath();
      assert.equal(await isPortOpen(2828), false, "Marionette port 2828 must be free");
      const config = testConfig();
      runtime = new ZenRuntime({
        config,
        bridgeScriptPath: join(process.cwd(), "dist", "bridge.js"),
      });
      await runtime.start();
      const cancelled = new AbortController();
      cancelled.abort();
      await assert.rejects(
        runtime.connect({ allowLaunch: true, signal: cancelled.signal }),
        /cancelled/
      );
      assert.equal(runtime.sessionInfo().ownsBrowser, false);
      assert.equal(await isPortOpen(2828), false, "pre-cancelled connect must not launch Zen");
      await runtime.connect({ allowLaunch: true });
      const session = runtime.sessionInfo();
      assert.equal(session.profile, profile);
      assert.equal(session.ownsBrowser, true);
      assert.equal(session.lockedDown, true);
      browserPid = session.browserPid;
      assert.ok(browserPid);
      browserIdentity = await probe.probe(browserPid);
      assert.equal(browserIdentity.status, "alive");
    });

    after(async () => {
      const session = runtime?.sessionInfo();
      const ownedPid = session?.ownsBrowser && session.lockedDown
        ? session.browserPid
        : null;
      await runtime?.shutdown().catch(() => undefined);
      if (ownedPid && !(await waitForProcessExit(ownedPid, 20_000))) {
        // `ownedPid` comes only from this runtime's nonce-verified, locked-down session.
        terminateZenProcess(ownedPid);
      }
      if (profile) removeTestProfile(profile);
    });

    it("reproduces abrupt loss, blocks unsafe retries, and checks repeated recovery", async () => {
      const session = runtime.sessionInfo();
      assert.equal(session.ownsBrowser, true);
      assert.equal(session.lockedDown, true);
      assert.ok(session.browserPid);
      const firstIdentity = browserIdentity;
      assert.ok(firstIdentity && firstIdentity.status === "alive");
      const sameProcess = await probe.verify(firstIdentity.identity);
      assert.equal(sameProcess.status, "alive", "only terminate the verified owned PID");

      terminateZenProcess(session.browserPid);
      assert.equal(await waitForProcessExit(session.browserPid, 15_000), true);

      let lossObserved = false;
      for (let i = 0; i < 100; i += 1) {
        const state = runtime.sessionInfo().lifecycle;
        if (state === "confirmed_exited" || state === "recovery_failed") {
          lossObserved = true;
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      assert.equal(lossObserved, true, "runtime should classify the lost owned session");

      const ordinaryCall = await runtime.connect().then(
        () => null,
        (error: unknown) => error
      );
      assert.ok(ordinaryCall, "ordinary calls must not relaunch after owned-session loss");
      assert.equal(runtime.sessionInfo().ownsBrowser, false);

      const attempts: string[] = [];
      for (let attempt = 0; attempt < 2; attempt += 1) {
        try {
          await runtime.connect({ allowLaunch: true, explicitLaunch: true });
          assert.equal(runtime.sessionInfo().ownsBrowser, true);
          assert.equal(runtime.sessionInfo().lockedDown, true);
          attempts.push("recovered");
          // Exercise a second loss/recovery cycle after a successful first recovery.
          if (attempt === 0) {
            const recovered = runtime.sessionInfo();
            assert.equal(recovered.ownsBrowser, true);
            assert.equal(recovered.lockedDown, true);
            assert.ok(recovered.browserPid);
            const identity = await probe.probe(recovered.browserPid);
            assert.ok(identity.status === "alive");
            assert.equal((await probe.verify(identity.identity)).status, "alive");
            terminateZenProcess(recovered.browserPid);
            assert.equal(await waitForProcessExit(recovered.browserPid, 15_000), true);
            let secondLossObserved = false;
            for (let i = 0; i < 100; i += 1) {
              if (["confirmed_exited", "recovery_failed"].includes(runtime.sessionInfo().lifecycle)) {
                secondLossObserved = true;
                break;
              }
              await new Promise((resolve) => setTimeout(resolve, 100));
            }
            assert.equal(secondLossObserved, true);
          } else {
            break;
          }
        } catch (error) {
          attempts.push(String((error as Error)?.message ?? error));
          assert.equal(runtime.sessionInfo().ownsBrowser, false);
          assert.ok(
            ["recovery_failed", "confirmed_exited", "lost_process_unknown"].includes(
              runtime.sessionInfo().lifecycle
            ),
            "failed recovery must not claim ownership"
          );
        }
      }
      assert.equal(attempts.length, 2, "perform two explicit recovery attempts/cycles");
      assert.ok(attempts.every((result) => result.length > 0));
    });
  }
);
