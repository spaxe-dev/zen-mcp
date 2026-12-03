import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, it } from "node:test";
import {
  workflowAgentSaveInputSchema,
  prepareWorkflowSave,
  WorkflowStore,
  workflowSaveInputFromRecord,
  type WorkflowRecord,
  type WorkflowSaveInput,
  type WorkflowStep,
  type WorkflowTool,
} from "../../src/zen/workflows.js";
import {
  WorkflowExecutor,
  type WorkflowStepInvoker,
  type WorkflowStepOutcome,
} from "../../src/zen/workflow-executor.js";

const dirs: string[] = [];
let counter = 0;

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function newStore(): WorkflowStore {
  const dir = mkdtempSync(join(tmpdir(), "zen-mcp-workflow-exec-"));
  dirs.push(dir);
  return new WorkflowStore(dir);
}

type StepSpec = {
  id: string;
  tool: WorkflowTool;
  dependsOn?: string[];
  maxRetries?: number;
};

function saveWorkflow(
  store: WorkflowStore,
  steps: StepSpec[],
  extra: Partial<WorkflowSaveInput> = {}
): WorkflowRecord {
  counter += 1;
  return store.save(
    prepareWorkflowSave({
      name: `Workflow ${counter}`,
      objective: "Exercise the workflow executor.",
      checkpointState: "active",
      ...extra,
      steps: steps.map((step) => ({
        id: step.id,
        tool: step.tool,
        dependsOn: step.dependsOn ?? [],
        status: "pending",
        ...(step.maxRetries !== undefined ? { maxRetries: step.maxRetries } : {}),
      })),
    })
  );
}

function resolveUnknown(
  store: WorkflowStore,
  record: WorkflowRecord,
  stepId: string
): WorkflowRecord {
  const input = workflowSaveInputFromRecord(record);
  input.checkpointState = "active";
  const step = input.steps.find((candidate) => candidate.id === stepId);
  assert.ok(step, `step ${stepId} exists`);
  step.status = "pending";
  step.resolution = "observed_not_applied";
  delete step.outputs;
  return store.save(prepareWorkflowSave(input));
}

const completedStatus = (step: WorkflowStep) => step.status === "completed";

describe("workflow executor validation", () => {
  it("does not let public checkpoint inputs author run accounting", () => {
    const store = newStore();
    const record = saveWorkflow(store, [{ id: "a", tool: "zen_status" }]);
    const internalInput = workflowSaveInputFromRecord(record);
    internalInput.run = {
      startedAt: new Date().toISOString(),
      finishedAt: null,
      outcome: null,
      stopReason: null,
      cancelRequestedAt: null,
      stepsExecuted: 0,
      retriesUsed: 0,
      tabsCreated: 0,
      sourcesCollected: 0,
      limits: record.limits,
    };
    assert.equal(workflowAgentSaveInputSchema.safeParse(internalInput).success, false);
  });

  it("rejects cycles, duplicates, unknown dependencies and unknown tools", () => {
    const store = newStore();
    assert.throws(
      () =>
        saveWorkflow(store, [
          { id: "a", tool: "zen_status", dependsOn: ["b"] },
          { id: "b", tool: "zen_status", dependsOn: ["a"] },
        ]),
      /acyclic/
    );
    assert.throws(
      () =>
        saveWorkflow(store, [
          { id: "a", tool: "zen_status" },
          { id: "a", tool: "zen_status" },
        ]),
      /Duplicate/
    );
    assert.throws(
      () => saveWorkflow(store, [{ id: "a", tool: "zen_status", dependsOn: ["missing"] }]),
      /unknown dependency/
    );
    assert.throws(
      () =>
        store.save(
          prepareWorkflowSave({
            name: "Bad tool",
            objective: "Reject an unknown tool.",
            checkpointState: "active",
            steps: [
              {
                id: "a",
                // @ts-expect-error deliberately outside the allowlist
                tool: "zen_click",
                dependsOn: [],
                status: "pending",
              },
            ],
          })
        ),
      /Invalid workflow checkpoint/
    );
  });

  it("rejects a retry budget above the hard ceiling and too many steps", () => {
    const store = newStore();
    assert.throws(
      () =>
        saveWorkflow(store, [{ id: "a", tool: "zen_status", maxRetries: 4 }]),
      /Invalid workflow checkpoint/
    );
    const steps = Array.from({ length: 31 }, (_, index) => ({
      id: `s${index}`,
      tool: "zen_status" as const,
    }));
    assert.throws(() => saveWorkflow(store, steps), /Invalid workflow checkpoint/);
  });

  it("rejects outputs outside the per-tool allowlist and URLs in results", () => {
    const store = newStore();
    const record = saveWorkflow(store, [{ id: "a", tool: "zen_tabs_open" }]);
    const input = workflowSaveInputFromRecord(record);
    const step = input.steps[0];
    step.status = "completed";
    step.resolution = "observed_completed";
    step.outputs = { tabIds: ["https://evil.example"] };
    assert.throws(() => prepareWorkflowSave(input), /URLs or control characters/);

    const input2 = workflowSaveInputFromRecord(record);
    input2.steps[0].status = "completed";
    input2.steps[0].resolution = "observed_completed";
    input2.steps[0].outputs = { unexpected: "value" };
    assert.throws(() => prepareWorkflowSave(input2), /not allowed/);
  });

  it("keeps limits and retry budgets immutable and attempts monotonic", () => {
    const store = newStore();
    const record = saveWorkflow(
      store,
      [{ id: "a", tool: "zen_status", maxRetries: 2 }],
      { limits: { maxConcurrency: 2 } }
    );
    const changedLimits = workflowSaveInputFromRecord(record);
    changedLimits.limits = { ...record.limits, maxConcurrency: 1 };
    assert.throws(
      () => store.save(prepareWorkflowSave(changedLimits)),
      /limits are fixed/
    );

    const changedRetries = workflowSaveInputFromRecord(record);
    changedRetries.steps[0].maxRetries = 1;
    assert.throws(
      () => store.save(prepareWorkflowSave(changedRetries)),
      /retry budget is immutable/
    );

    const running = workflowSaveInputFromRecord(record);
    running.steps[0].status = "running";
    running.steps[0].attempts = 2;
    const saved = store.save(prepareWorkflowSave(running));
    const lower = workflowSaveInputFromRecord(saved);
    lower.steps[0].attempts = 1;
    assert.throws(
      () => store.save(prepareWorkflowSave(lower)),
      /attempts cannot decrease/
    );
  });

  it("requires an observed settlement before leaving running", () => {
    const store = newStore();
    const record = saveWorkflow(store, [{ id: "a", tool: "zen_status" }]);
    const running = workflowSaveInputFromRecord(record);
    running.steps[0].status = "running";
    const saved = store.save(prepareWorkflowSave(running));
    const completed = workflowSaveInputFromRecord(saved);
    completed.steps[0].status = "completed";
    assert.throws(
      () => store.save(prepareWorkflowSave(completed)),
      /observed settlement/
    );
  });

  it("rejects a cancelled workflow with a running step", () => {
    const store = newStore();
    const record = saveWorkflow(store, [{ id: "a", tool: "zen_status" }]);
    const running = workflowSaveInputFromRecord(record);
    running.steps[0].status = "running";
    const saved = store.save(prepareWorkflowSave(running));
    const cancelled = workflowSaveInputFromRecord(saved);
    cancelled.checkpointState = "cancelled";
    assert.throws(
      () => prepareWorkflowSave(cancelled),
      /cannot contain a running step/
    );
  });

  it("rejects resuming a cancelled workflow while a step is still unknown", () => {
    const store = newStore();
    const record = saveWorkflow(store, [{ id: "a", tool: "zen_status" }]);
    const running = workflowSaveInputFromRecord(record);
    running.steps[0].status = "running";
    const saved = store.save(prepareWorkflowSave(running));
    const unknown = workflowSaveInputFromRecord(saved);
    unknown.steps[0].status = "unknown";
    const cancelled = workflowSaveInputFromRecord(
      store.save(prepareWorkflowSave(unknown))
    );
    cancelled.checkpointState = "cancelled";
    const savedCancelled = store.save(prepareWorkflowSave(cancelled));
    const resumed = workflowSaveInputFromRecord(savedCancelled);
    resumed.checkpointState = "active";
    assert.throws(
      () => store.save(prepareWorkflowSave(resumed)),
      /Resolve every uncertain step/
    );
  });
});

describe("workflow executor execution", () => {
  it("runs dependencies in order and resolves references from projected outputs", async () => {
    const store = newStore();
    const record = saveWorkflow(store, [
      { id: "open", tool: "zen_tabs_open" },
      { id: "read", tool: "zen_read_pages", dependsOn: ["open"] },
    ]);
    const calls: string[] = [];
    const invoke: WorkflowStepInvoker = async ({
      step,
      inputs,
    }): Promise<WorkflowStepOutcome> => {
      calls.push(step.id);
      if (step.id === "open") {
        return {
          status: "completed",
          outputs: { tabIds: ["t1", "t2"], tabCount: 2 },
          usage: { tabsCreated: 2, sourcesCollected: 2 },
        };
      }
      assert.deepEqual(inputs.tabIds, ["t1", "t2"]);
      return {
        status: "completed",
        outputs: { tabIds: ["t1", "t2"], pagesRead: 2, pagesFailed: 0 },
      };
    };
    const executor = new WorkflowExecutor({ store, invoke });
    const result = await executor.run(record.id, {
      inputs: { read: { tabIds: { $ref: "open:tabIds" } } },
    });
    assert.equal(result.outcome, "completed");
    assert.deepEqual(calls, ["open", "read"]);
    assert.equal(result.usage.tabsCreated, 2);
    assert.equal(result.usage.sourcesCollected, 2);
    const saved = store.get(record.id)!;
    assert.ok(saved.steps.every(completedStatus));
    assert.deepEqual(saved.steps[0].outputs, {
      tabIds: ["t1", "t2"],
      tabCount: 2,
    });
    assert.equal(saved.run?.outcome, "completed");
    assert.equal(saved.revision, result.revision);
  });

  it("prevents public checkpoint edits from lowering persisted run counters", async () => {
    const store = newStore();
    const record = saveWorkflow(store, [{ id: "open", tool: "zen_tabs_open" }]);
    const executor = new WorkflowExecutor({
      store,
      invoke: async () => ({
        status: "completed",
        outputs: { tabIds: ["t1"], tabCount: 1 },
        usage: { tabsCreated: 1, sourcesCollected: 1 },
      }),
    });
    await executor.run(record.id);
    const saved = store.get(record.id)!;
    const edited = workflowSaveInputFromRecord(saved);
    assert.ok(edited.run);
    edited.run.tabsCreated = 0;
    edited.run.sourcesCollected = 0;
    assert.throws(
      () => store.save(prepareWorkflowSave(edited)),
      /resource counters cannot decrease/
    );
  });

  it("marks a step unknown and stops when the invoker cannot verify the outcome", async () => {
    const store = newStore();
    const record = saveWorkflow(store, [
      { id: "a", tool: "zen_status" },
      { id: "b", tool: "zen_status", dependsOn: ["a"] },
    ]);
    let calls = 0;
    const invoke: WorkflowStepInvoker = async () => {
      calls += 1;
      return { status: "unknown", failureCode: "connection_lost" };
    };
    const executor = new WorkflowExecutor({ store, invoke });
    const result = await executor.run(record.id);
    assert.equal(calls, 1);
    assert.equal(result.outcome, "failed");
    assert.equal(result.stopReason, "connection_lost");
    assert.equal(result.steps[0].status, "unknown");
    assert.equal(result.steps[1].status, "pending");
    const saved = store.get(record.id)!;
    assert.equal(saved.recoveryRequired, true);
    assert.deepEqual(saved.interruptedStepIds, ["a"]);
  });

  it("keeps a proven pre-execution denial pending instead of requiring recovery", async () => {
    const store = newStore();
    const record = saveWorkflow(store, [{ id: "open", tool: "zen_tabs_open" }]);
    const executor = new WorkflowExecutor({
      store,
      invoke: async () => ({
        status: "not_applied",
        failureCode: "workflow_resource_limit",
        stop: true,
      }),
    });
    const result = await executor.run(record.id);
    assert.equal(result.outcome, "blocked");
    assert.equal(result.stopReason, "workflow_resource_limit");
    assert.equal(result.steps[0].status, "pending");
    assert.equal(store.get(record.id)?.recoveryRequired, false);
  });

  it("retries only a proven non-application and stops at the per-step budget", async () => {
    const store = newStore();
    const record = saveWorkflow(store, [
      { id: "a", tool: "zen_status", maxRetries: 2 },
    ]);
    let calls = 0;
    const invoke: WorkflowStepInvoker = async () => {
      calls += 1;
      if (calls < 3) {
        return {
          status: "not_applied",
          failureCode: "temporarily_unavailable",
          retryable: true,
        };
      }
      return { status: "completed", outputs: { windowId: "w1" } };
    };
    const executor = new WorkflowExecutor({ store, invoke });
    const result = await executor.run(record.id);
    assert.equal(calls, 3);
    assert.equal(result.outcome, "completed");
    assert.equal(result.usage.retriesUsed, 2);
    assert.equal(result.steps[0].attempts, 3);
  });

  it("never retries an unknown outcome", async () => {
    const store = newStore();
    const record = saveWorkflow(store, [
      { id: "a", tool: "zen_status", maxRetries: 3 },
    ]);
    let calls = 0;
    const invoke: WorkflowStepInvoker = async () => {
      calls += 1;
      return { status: "unknown", failureCode: "outcome_unknown" };
    };
    const executor = new WorkflowExecutor({ store, invoke });
    const result = await executor.run(record.id);
    assert.equal(calls, 1);
    assert.equal(result.steps[0].attempts, 1);
    assert.equal(result.outcome, "failed");
  });

  it("enforces the workflow-wide retry budget", async () => {
    const store = newStore();
    const record = saveWorkflow(
      store,
      [
        { id: "a", tool: "zen_status", maxRetries: 3 },
        { id: "b", tool: "zen_status", maxRetries: 3, dependsOn: ["a"] },
      ],
      { limits: { maxRetriesPerStep: 3, maxTotalRetries: 1 } }
    );
    const attempts = new Map<string, number>();
    const invoke: WorkflowStepInvoker = async ({ step }) => {
      const attempt = (attempts.get(step.id) ?? 0) + 1;
      attempts.set(step.id, attempt);
      if (step.id === "a" && attempt === 1) {
        return {
          status: "not_applied",
          failureCode: "temporarily_unavailable",
          retryable: true,
        };
      }
      if (step.id === "a") {
        return { status: "completed", outputs: { windowId: "w1" } };
      }
      return {
        status: "not_applied",
        failureCode: "temporarily_unavailable",
        retryable: true,
      };
    };
    const executor = new WorkflowExecutor({ store, invoke });
    const result = await executor.run(record.id);
    assert.equal(result.usage.retriesUsed, 1);
    assert.equal(result.steps[0].status, "completed");
    assert.equal(result.steps[1].status, "pending");
    assert.equal(result.outcome, "blocked");
  });

  it("never exceeds the configured concurrency", async () => {
    const store = newStore();
    const record = saveWorkflow(
      store,
      [
        { id: "a", tool: "zen_status" },
        { id: "b", tool: "zen_status" },
        { id: "c", tool: "zen_status" },
      ],
      { limits: { maxConcurrency: 2 } }
    );
    let inFlight = 0;
    let maxInFlight = 0;
    const invoke: WorkflowStepInvoker = async () => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise<void>((resolve) => setTimeout(resolve, 10));
      inFlight -= 1;
      return { status: "completed", outputs: { windowId: "w1" } };
    };
    const executor = new WorkflowExecutor({ store, invoke });
    const result = await executor.run(record.id);
    assert.equal(result.outcome, "completed");
    assert.equal(maxInFlight, 2);
  });

  it("stops at the tab and source budgets", async () => {
    const store = newStore();
    const record = saveWorkflow(
      store,
      [
        { id: "a", tool: "zen_tabs_open" },
        { id: "b", tool: "zen_tabs_open" },
      ],
      { limits: { maxConcurrency: 1, maxTabsCreated: 1, maxSourcesCollected: 1 } }
    );
    let calls = 0;
    const invoke: WorkflowStepInvoker = async () => {
      calls += 1;
      return {
        status: "completed",
        outputs: { tabIds: ["t1"], tabCount: 1 },
        usage: { tabsCreated: 1, sourcesCollected: 1 },
      };
    };
    const executor = new WorkflowExecutor({ store, invoke });
    const result = await executor.run(record.id);
    assert.equal(calls, 1);
    assert.equal(result.outcome, "blocked");
    assert.equal(result.stopReason, "resource_limit");
    assert.equal(result.steps[1].status, "pending");
  });

  it("serializes resource-producing steps so concurrent calls cannot spend the same budget", async () => {
    const store = newStore();
    const record = saveWorkflow(
      store,
      [
        { id: "a", tool: "zen_tabs_open" },
        { id: "b", tool: "zen_tabs_open" },
        { id: "c", tool: "zen_tabs_open" },
      ],
      { limits: { maxConcurrency: 4, maxTabsCreated: 2, maxSourcesCollected: 2 } }
    );
    let inFlight = 0;
    let maxInFlight = 0;
    let calls = 0;
    const executor = new WorkflowExecutor({
      store,
      invoke: async ({ remaining }): Promise<WorkflowStepOutcome> => {
        calls += 1;
        assert.ok(remaining.tabsCreated >= 1);
        assert.ok(remaining.sourcesCollected >= 1);
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await new Promise<void>((resolve) => setTimeout(resolve, 5));
        inFlight -= 1;
        return {
          status: "completed",
          outputs: { tabIds: [`t${calls}`], tabCount: 1 },
          usage: { tabsCreated: 1, sourcesCollected: 1 },
        };
      },
    });
    const result = await executor.run(record.id);
    assert.equal(maxInFlight, 1);
    assert.equal(calls, 2);
    assert.equal(result.usage.tabsCreated, 2);
    assert.equal(result.usage.sourcesCollected, 2);
    assert.equal(result.stopReason, "resource_limit");
    assert.equal(result.steps[2].status, "pending");
  });

  it("refuses a projected result larger than the run allows", async () => {
    const store = newStore();
    const record = saveWorkflow(
      store,
      [{ id: "a", tool: "zen_tabs_open" }],
      { limits: { maxIntermediateResultBytes: 1_024 } }
    );
    const invoke: WorkflowStepInvoker = async () => ({
      status: "completed",
      outputs: {
        tabIds: Array.from({ length: 20 }, (_, index) => `tab-${index}-${"x".repeat(80)}`),
        tabCount: 20,
      },
    });
    const executor = new WorkflowExecutor({ store, invoke });
    const result = await executor.run(record.id);
    assert.equal(result.outcome, "failed");
    assert.equal(result.stopReason, "result_too_large");
    assert.equal(result.steps[0].status, "unknown");
  });

  it("times out a run and leaves in-flight work unknown", async () => {
    const store = newStore();
    const record = saveWorkflow(store, [{ id: "a", tool: "zen_status" }]);
    let fire: (() => void) | null = null;
    const invoke: WorkflowStepInvoker = async ({ signal }) => {
      fire?.();
      await new Promise<void>((resolve) => {
        if (signal.aborted) resolve();
        else signal.addEventListener("abort", () => resolve(), { once: true });
      });
      return { status: "unknown", failureCode: "cancelled" };
    };
    const executor = new WorkflowExecutor({
      store,
      invoke,
      graceMs: 50,
      setDeadline: (callback) => {
        fire = callback;
        return () => undefined;
      },
    });
    const result = await executor.run(record.id);
    assert.equal(result.outcome, "timed_out");
    assert.equal(result.stopReason, "duration_limit");
    assert.equal(result.steps[0].status, "unknown");
    const saved = store.get(record.id)!;
    assert.equal(saved.checkpointState, "active");
    assert.equal(saved.recoveryRequired, true);
  });

  it("emits progress for each transition", async () => {
    const store = newStore();
    const record = saveWorkflow(store, [
      { id: "a", tool: "zen_status" },
      { id: "b", tool: "zen_status", dependsOn: ["a"] },
    ]);
    const events: string[] = [];
    const invoke: WorkflowStepInvoker = async ({ step }) => ({
      status: "completed",
      outputs: { windowId: step.id },
    });
    const executor = new WorkflowExecutor({ store, invoke });
    await executor.run(record.id, {
      onProgress: (event) => events.push(`${event.stepId}:${event.status}`),
    });
    assert.deepEqual(events, [
      "a:running",
      "a:completed",
      "b:running",
      "b:completed",
    ]);
  });
});

describe("workflow executor cancellation and resume", () => {
  it("cancels, preserves completed steps, records in-flight work unknown and requires recovery", async () => {
    const store = newStore();
    const record = saveWorkflow(store, [
      { id: "a", tool: "zen_status" },
      { id: "b", tool: "zen_tabs_open", dependsOn: ["a"] },
    ]);
    const controller = new AbortController();
    const calls: string[] = [];
    const invoke: WorkflowStepInvoker = async ({ step, signal }) => {
      calls.push(step.id);
      if (step.id === "a") {
        return { status: "completed", outputs: { windowId: "w1" } };
      }
      await new Promise<void>((resolve) => {
        if (signal.aborted) resolve();
        else signal.addEventListener("abort", () => resolve(), { once: true });
      });
      return { status: "unknown", failureCode: "cancelled" };
    };
    const executor = new WorkflowExecutor({ store, invoke });
    const running = executor.run(record.id, { signal: controller.signal });
    await new Promise((resolve) => setTimeout(resolve, 20));
    controller.abort();
    const result = await running;
    assert.deepEqual(calls, ["a", "b"]);
    assert.equal(result.outcome, "cancelled");
    assert.equal(result.steps[0].status, "completed");
    assert.equal(result.steps[1].status, "unknown");
    const saved = store.get(record.id)!;
    assert.equal(saved.checkpointState, "cancelled");
    assert.deepEqual(saved.interruptedStepIds, ["b"]);
    assert.equal(saved.steps[0].status, "completed");
  });

  it("refuses to run a workflow with unresolved steps", async () => {
    const store = newStore();
    const record = saveWorkflow(store, [{ id: "a", tool: "zen_status" }]);
    const running = workflowSaveInputFromRecord(record);
    running.steps[0].status = "running";
    const saved = store.save(prepareWorkflowSave(running));
    const unknown = workflowSaveInputFromRecord(saved);
    unknown.steps[0].status = "unknown";
    store.save(prepareWorkflowSave(unknown));
    const executor = new WorkflowExecutor({
      store,
      invoke: async () => ({ status: "completed", outputs: { windowId: "w1" } }),
    });
    await assert.rejects(() => executor.run(record.id), /uncertain|unknown/i);
  });

  it("resumes only pending work after an explicit non-application resolution", async () => {
    const store = newStore();
    const record = saveWorkflow(store, [
      { id: "a", tool: "zen_status" },
      { id: "b", tool: "zen_tabs_open", dependsOn: ["a"], maxRetries: 1 },
    ]);
    const controller = new AbortController();
    const firstCalls: string[] = [];
    const firstInvoke: WorkflowStepInvoker = async ({ step, signal }) => {
      firstCalls.push(step.id);
      if (step.id === "a") {
        return { status: "completed", outputs: { windowId: "w1" } };
      }
      await new Promise<void>((resolve) => {
        if (signal.aborted) resolve();
        else signal.addEventListener("abort", () => resolve(), { once: true });
      });
      return { status: "unknown", failureCode: "cancelled" };
    };
    const first = new WorkflowExecutor({ store, invoke: firstInvoke });
    const running = first.run(record.id, { signal: controller.signal });
    await new Promise((resolve) => setTimeout(resolve, 20));
    controller.abort();
    await running;
    const cancelled = store.get(record.id)!;
    assert.equal(cancelled.checkpointState, "cancelled");

    const resolved = resolveUnknown(store, cancelled, "b");
    const secondCalls: string[] = [];
    const secondInvoke: WorkflowStepInvoker = async ({ step, inputs }) => {
      secondCalls.push(step.id);
      if (step.id === "a") {
        throw new Error("a completed step must not run again");
      }
      assert.deepEqual(inputs, { tabIds: ["t1"] });
      return {
        status: "completed",
        outputs: { tabIds: ["t1"], tabCount: 1 },
        usage: { tabsCreated: 1 },
      };
    };
    const second = new WorkflowExecutor({ store, invoke: secondInvoke });
    const result = await second.run(resolved.id, {
      inputs: { b: { tabIds: ["t1"] } },
    });
    assert.deepEqual(secondCalls, ["b"]);
    assert.equal(result.outcome, "completed");
    const final = store.get(record.id)!;
    assert.ok(final.steps.every(completedStatus));
    assert.equal(final.checkpointState, "active");
  });

  it("rejects references that are not transitive dependencies", async () => {
    const store = newStore();
    const record = saveWorkflow(store, [
      { id: "a", tool: "zen_tabs_open" },
      { id: "b", tool: "zen_tabs_open" },
    ]);
    const executor = new WorkflowExecutor({
      store,
      invoke: async () => ({
        status: "completed",
        outputs: { tabIds: ["t1"], tabCount: 1 },
      }),
    });
    await assert.rejects(
      () =>
        executor.run(record.id, {
          inputs: { b: { tabIds: { $ref: "a:tabIds" } } },
        }),
      /not one/
    );
  });

  it("cancels a run started by another caller through the registry", async () => {
    const store = newStore();
    const record = saveWorkflow(store, [{ id: "a", tool: "zen_status" }]);
    const invoke: WorkflowStepInvoker = async ({ signal }) => {
      await new Promise<void>((resolve) => {
        if (signal.aborted) resolve();
        else signal.addEventListener("abort", () => resolve(), { once: true });
      });
      return { status: "unknown", failureCode: "cancelled" };
    };
    const executor = new WorkflowExecutor({ store, invoke });
    const running = executor.run(record.id);
    await new Promise((resolve) => setTimeout(resolve, 20));
    const { cancelWorkflowRun, isWorkflowRunning } = await import(
      "../../src/zen/workflow-executor.js"
    );
    assert.equal(isWorkflowRunning(record.id), true);
    assert.equal(cancelWorkflowRun(record.id), true);
    const result = await running;
    assert.equal(result.outcome, "cancelled");
    assert.equal(isWorkflowRunning(record.id), false);
  });
});
