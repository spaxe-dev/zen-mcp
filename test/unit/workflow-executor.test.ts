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
  cancelWorkflowRun,
  isWorkflowRunning,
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

async function waitFor(predicate: () => boolean, label: string): Promise<void> {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(`Timed out waiting for ${label}`);
}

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
    // A successful retry must not report the failure code of an earlier attempt.
    assert.equal(result.steps[0].failureCode, null);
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

  it("spends tab and source budgets independently per step", async () => {
    // A tab-only step must still run when the tab budget is exhausted but the
    // step does not spend tabs; likewise a sources-only step when sources are.
    const tabStore = newStore();
    const tabHeavy = saveWorkflow(
      tabStore,
      [
        { id: "tabs", tool: "zen_tabs_open" },
        { id: "save", tool: "zen_research_save" },
      ],
      { limits: { maxConcurrency: 1, maxTabsCreated: 1, maxSourcesCollected: 5 } }
    );
    const tabCalls: string[] = [];
    const tabRun = await new WorkflowExecutor({
      store: tabStore,
      invoke: async ({ step }): Promise<WorkflowStepOutcome> => {
        tabCalls.push(step.id);
        if (step.id === "tabs") {
          return {
            status: "completed",
            outputs: { tabIds: ["t1"], tabCount: 1 },
            usage: { tabsCreated: 1, sourcesCollected: 1 },
          };
        }
        return {
          status: "completed",
          outputs: { projectId: "p1", revision: 1, sourceCount: 1 },
        };
      },
    }).run(tabHeavy.id);
    assert.deepEqual(tabCalls, ["tabs", "save"]);
    assert.equal(tabRun.outcome, "completed");

    const sourceStore = newStore();
    const sourceHeavy = saveWorkflow(
      sourceStore,
      [
        { id: "save", tool: "zen_research_save" },
        { id: "evidence", tool: "zen_show_evidence_batch" },
      ],
      { limits: { maxConcurrency: 1, maxTabsCreated: 5, maxSourcesCollected: 1 } }
    );
    const sourceCalls: string[] = [];
    const sourceRun = await new WorkflowExecutor({
      store: sourceStore,
      invoke: async ({ step }): Promise<WorkflowStepOutcome> => {
        sourceCalls.push(step.id);
        if (step.id === "save") {
          return {
            status: "completed",
            outputs: { projectId: "p1", revision: 1, sourceCount: 1 },
            usage: { sourcesCollected: 1 },
          };
        }
        return {
          status: "completed",
          outputs: { total: 1, verified: 1, failed: 0 },
          usage: { tabsCreated: 1 },
        };
      },
    }).run(sourceHeavy.id);
    assert.deepEqual(sourceCalls, ["save", "evidence"]);
    assert.equal(sourceRun.outcome, "completed");
  });

  it("counts Evidence Mode tabs from a research save across resumes", async () => {
    const store = newStore();
    const record = saveWorkflow(
      store,
      [
        { id: "save", tool: "zen_research_save" },
        { id: "open", tool: "zen_tabs_open", dependsOn: ["save"] },
      ],
      { limits: { maxConcurrency: 1, maxTabsCreated: 2, maxSourcesCollected: 5 } }
    );
    const firstCalls: string[] = [];
    const first = await new WorkflowExecutor({
      store,
      invoke: async ({ step }): Promise<WorkflowStepOutcome> => {
        firstCalls.push(step.id);
        return {
          status: "completed",
          outputs: { projectId: "p1", revision: 1, sourceCount: 1 },
          // Evidence Mode opened two source tabs during the save.
          usage: { sourcesCollected: 1, tabsCreated: 2 },
        };
      },
    }).run(record.id, {
      inputs: { save: { project: { sources: [], claims: [] } } },
    });
    assert.deepEqual(firstCalls, ["save"]);
    assert.equal(first.usage.tabsCreated, 2);
    assert.equal(first.stopReason, "resource_limit");
    assert.equal(first.steps[1].status, "pending");

    const resumeCalls: string[] = [];
    const resumed = await new WorkflowExecutor({
      store,
      invoke: async ({ step }): Promise<WorkflowStepOutcome> => {
        resumeCalls.push(step.id);
        return { status: "completed", outputs: { tabIds: ["t1"], tabCount: 1 } };
      },
    }).run(record.id, {
      inputs: { save: { project: { sources: [], claims: [] } } },
    });
    assert.deepEqual(resumeCalls, [], "the spent tab budget must survive the resume");
    assert.equal(resumed.usage.tabsCreated, 2);
    assert.equal(resumed.stopReason, "resource_limit");
    assert.equal(resumed.steps[1].status, "pending");
  });

  it("enforces a run-level step cap", async () => {
    const store = newStore();
    const record = saveWorkflow(store, [
      { id: "a", tool: "zen_status" },
      { id: "b", tool: "zen_status", dependsOn: ["a"] },
      { id: "c", tool: "zen_status", dependsOn: ["b"] },
    ]);
    const calls: string[] = [];
    const executor = new WorkflowExecutor({
      store,
      invoke: async ({ step }) => {
        calls.push(step.id);
        return { status: "completed", outputs: { windowId: step.id } };
      },
    });
    const result = await executor.run(record.id, { limits: { maxSteps: 2 } });
    assert.deepEqual(calls, ["a", "b"]);
    assert.equal(result.usage.stepsExecuted, 2);
    assert.equal(result.outcome, "blocked");
    assert.equal(result.stopReason, "step_limit");
    assert.equal(result.steps[2].status, "pending");
  });

  it("refuses a per-run checkpoint size override", async () => {
    const store = newStore();
    const record = saveWorkflow(store, [{ id: "a", tool: "zen_status" }]);
    const executor = new WorkflowExecutor({
      store,
      invoke: async () => ({ status: "completed", outputs: { windowId: "w1" } }),
    });
    await assert.rejects(
      () => executor.run(record.id, { limits: { maxCheckpointBytes: 4_096 } }),
      /fixed when the workflow is created/
    );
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
    assert.equal(saved.run?.outcome, "timed_out");
    assert.equal(saved.run?.stopReason, "duration_limit");
    assert.equal(saved.run?.cancelRequestedAt, null);
    assert.ok(saved.run?.finishedAt);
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

  it("refuses to run when every step is already completed", async () => {
    const store = newStore();
    const record = saveWorkflow(store, [{ id: "a", tool: "zen_status" }]);
    const completed = workflowSaveInputFromRecord(record);
    completed.steps[0].status = "completed";
    completed.steps[0].resolution = "observed_completed";
    store.save(prepareWorkflowSave(completed));
    let invoked = 0;
    const executor = new WorkflowExecutor({
      store,
      invoke: async () => {
        invoked += 1;
        return { status: "completed", outputs: { windowId: "w1" } };
      },
    });
    // A zero-step run must never report "completed": nothing was verified here.
    await assert.rejects(() => executor.run(record.id), /no pending steps/i);
    assert.equal(invoked, 0);
  });

  it("exposes per-step provenance and whether this run executed it", async () => {
    const store = newStore();
    const record = saveWorkflow(store, [
      { id: "a", tool: "zen_status" },
      { id: "b", tool: "zen_status" },
    ]);
    const partiallyDone = workflowSaveInputFromRecord(record);
    partiallyDone.steps[0].status = "completed";
    partiallyDone.steps[0].resolution = "observed_completed";
    store.save(prepareWorkflowSave(partiallyDone));
    const executor = new WorkflowExecutor({
      store,
      invoke: async () => ({ status: "completed", outputs: { windowId: "w1" } }),
    });
    const result = await executor.run(record.id);
    const byId = new Map(result.steps.map((step) => [step.id, step]));
    assert.equal(byId.get("a")?.status, "completed");
    assert.equal(byId.get("a")?.statusProvenance, "agent_reported");
    assert.equal(byId.get("a")?.executed, false);
    assert.equal(byId.get("b")?.status, "completed");
    assert.equal(byId.get("b")?.executed, true);
    assert.equal(result.usage.stepsExecuted, 1);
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

  it("blocks a step whose reference is not a transitive dependency without marking it unknown", async () => {
    const store = newStore();
    const record = saveWorkflow(store, [
      { id: "a", tool: "zen_tabs_open" },
      { id: "b", tool: "zen_tabs_open" },
    ]);
    const calls: string[] = [];
    const executor = new WorkflowExecutor({
      store,
      invoke: async ({ step }) => {
        calls.push(step.id);
        return {
          status: "completed",
          outputs: { tabIds: ["t1"], tabCount: 1 },
        };
      },
    });
    const result = await executor.run(record.id, {
      inputs: { b: { tabIds: { $ref: "a:tabIds" } } },
    });
    assert.equal(result.outcome, "blocked");
    assert.equal(result.stopReason, "reference_not_dependency");
    assert.deepEqual(calls, ["a"]);
    assert.equal(result.steps[1].status, "pending");
    assert.equal(result.usage.stepsExecuted, 1);
    const saved = store.get(record.id)!;
    assert.equal(saved.recoveryRequired, false);
    assert.equal(saved.checkpointState, "active");
  });

  it("blocks a step whose reference is malformed or missing without dispatching it", async () => {
    const store = newStore();
    const record = saveWorkflow(store, [
      { id: "a", tool: "zen_tabs_open" },
      { id: "b", tool: "zen_read_pages", dependsOn: ["a"] },
    ]);
    const calls: string[] = [];
    const executor = new WorkflowExecutor({
      store,
      invoke: async ({ step }) => {
        calls.push(step.id);
        return {
          status: "completed",
          outputs: { tabIds: ["t1"], tabCount: 1 },
        };
      },
    });
    const malformed = await executor.run(record.id, {
      inputs: { b: { tabIds: { $ref: "nocolon" } } },
    });
    assert.equal(malformed.outcome, "blocked");
    assert.equal(malformed.stopReason, "reference_invalid");
    assert.deepEqual(calls, ["a"]);
    assert.equal(malformed.usage.stepsExecuted, 1);

    const missing = await executor.run(record.id, {
      inputs: { b: { tabIds: { $ref: "a:missing" } } },
    });
    assert.equal(missing.outcome, "blocked");
    assert.equal(missing.stopReason, "reference_missing");
    assert.deepEqual(calls, ["a"]);
    assert.equal(missing.usage.stepsExecuted, 0);
    assert.equal(store.get(record.id)?.recoveryRequired, false);
  });

  it("allows one safe resumed attempt after observed_not_applied with no retries configured", async () => {
    const store = newStore();
    const record = saveWorkflow(store, [{ id: "a", tool: "zen_status" }]);
    let firstCalls = 0;
    const first = new WorkflowExecutor({
      store,
      invoke: async () => {
        firstCalls += 1;
        return { status: "not_applied", failureCode: "bridge_unavailable", stop: true };
      },
    });
    const blocked = await first.run(record.id);
    assert.equal(firstCalls, 1);
    assert.equal(blocked.outcome, "blocked");
    assert.equal(blocked.steps[0].status, "pending");
    const checkpoint = store.get(record.id)!;
    assert.equal(checkpoint.steps[0].resolution, "observed_not_applied");
    assert.equal(checkpoint.steps[0].attempts, 1);
    assert.equal(checkpoint.recoveryRequired, false);

    const resumed: string[] = [];
    const second = new WorkflowExecutor({
      store,
      invoke: async () => {
        resumed.push("a");
        return { status: "completed", outputs: { windowId: "w1" } };
      },
    });
    const done = await second.run(record.id);
    assert.deepEqual(resumed, ["a"]);
    assert.equal(done.outcome, "completed");
    assert.equal(done.steps[0].attempts, 2);
  });

  it("does not grant more than one resume for observed_not_applied", async () => {
    const store = newStore();
    const record = saveWorkflow(store, [{ id: "a", tool: "zen_status" }]);
    let calls = 0;
    const executor = new WorkflowExecutor({
      store,
      invoke: async () => {
        calls += 1;
        return { status: "not_applied", failureCode: "bridge_unavailable", stop: true };
      },
    });
    const first = await executor.run(record.id);
    assert.equal(first.outcome, "blocked");
    assert.equal(calls, 1);
    // maxRetries=0 normally allows a single dispatch; the stored
    // observed_not_applied resolution buys exactly one more.
    const second = await executor.run(record.id);
    assert.equal(second.outcome, "blocked");
    assert.equal(calls, 2);
    const third = await executor.run(record.id);
    assert.equal(third.outcome, "blocked");
    assert.equal(third.stopReason, "retry_budget_exhausted");
    assert.equal(calls, 2);
    assert.equal(store.get(record.id)?.steps[0].attempts, 2);
  });

  it("charges an observed_not_applied resume against the total retry budget", async () => {
    const store = newStore();
    const record = saveWorkflow(store, [{ id: "a", tool: "zen_status" }]);
    let calls = 0;
    const executor = new WorkflowExecutor({
      store,
      invoke: async () => {
        calls += 1;
        return { status: "not_applied", failureCode: "bridge_unavailable", stop: true };
      },
    });
    const first = await executor.run(record.id, { limits: { maxTotalRetries: 0 } });
    assert.equal(first.outcome, "blocked");
    assert.equal(calls, 1);
    assert.equal(first.usage.retriesUsed, 0);

    const second = await executor.run(record.id, { limits: { maxTotalRetries: 0 } });
    assert.equal(second.outcome, "blocked");
    assert.equal(second.stopReason, "retry_budget_exhausted");
    assert.equal(calls, 1, "a zero total budget must refuse the resume dispatch");
    assert.equal(second.usage.retriesUsed, 0);
    const checkpoint = store.get(record.id)!;
    assert.equal(checkpoint.steps[0].status, "pending");
    assert.equal(checkpoint.recoveryRequired, false);
  });

  it("refuses a resume once the total retry budget is spent", async () => {
    const store = newStore();
    const record = saveWorkflow(store, [{ id: "a", tool: "zen_status", maxRetries: 1 }]);
    let calls = 0;
    const executor = new WorkflowExecutor({
      store,
      invoke: async () => {
        calls += 1;
        return {
          status: "not_applied",
          failureCode: "bridge_unavailable",
          retryable: true,
        };
      },
    });
    const limits = { maxRetriesPerStep: 1, maxTotalRetries: 1 };
    const first = await executor.run(record.id, { limits });
    assert.equal(first.outcome, "blocked");
    assert.equal(calls, 2);
    assert.equal(first.usage.retriesUsed, 1);
    assert.equal(store.get(record.id)?.steps[0].attempts, 2);

    const second = await executor.run(record.id, { limits });
    assert.equal(second.outcome, "blocked");
    assert.equal(second.stopReason, "retry_budget_exhausted");
    assert.equal(calls, 2, "the spent budget must refuse the resume dispatch");
    assert.equal(second.usage.retriesUsed, 1);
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

  it("wakes on cancellation even when the invoker ignores the abort signal", async () => {
    const store = newStore();
    const record = saveWorkflow(store, [{ id: "open", tool: "zen_tabs_open" }], {
      limits: { maxTabsCreated: 5, maxSourcesCollected: 5, maxDurationMs: 600_000 },
    });
    let settle: ((outcome: WorkflowStepOutcome) => void) | undefined;
    const pending = new Promise<WorkflowStepOutcome>((resolve) => {
      settle = resolve;
    });
    let deadlineCleared = false;
    let nowMs = Date.UTC(2030, 0, 1);
    const executor = new WorkflowExecutor({
      store,
      // Ignores the AbortSignal entirely: only an explicit settlement ends it.
      invoke: () => pending,
      now: () => nowMs,
      graceMs: 25,
      setDeadline: () => () => {
        deadlineCleared = true;
      },
    });
    const started = Date.now();
    const running = executor.run(record.id, {
      inputs: {
        open: { urls: ["https://example.com/one", "https://example.com/two"] },
      },
    });
    await waitFor(
      () => store.get(record.id)?.steps[0].status === "running",
      "the step to start"
    );
    nowMs += 1_000;
    const requestAt = new Date(nowMs).toISOString();
    assert.equal(cancelWorkflowRun(record.id), true);
    nowMs += 5_000;
    const result = await running;

    assert.ok(
      Date.now() - started < 5_000,
      "cancellation must not wait for the duration deadline"
    );
    assert.equal(deadlineCleared, true);
    assert.equal(result.outcome, "cancelled");
    assert.equal(result.steps[0].status, "unknown");
    assert.equal(isWorkflowRunning(record.id), false);
    // The unobserved tab open is reserved at its pre-dispatch upper bound.
    assert.equal(result.usage.tabsCreated, 2);
    assert.equal(result.usage.sourcesCollected, 2);

    const saved = store.get(record.id)!;
    assert.equal(saved.checkpointState, "cancelled");
    assert.equal(saved.run?.cancelRequestedAt, requestAt);
    assert.notEqual(saved.run?.cancelRequestedAt, saved.run?.finishedAt);
    assert.equal(saved.run?.tabsCreated, 2);
    assert.equal(saved.run?.sourcesCollected, 2);

    // A settlement after the bounded grace is ignored: it neither replays the
    // step nor double-counts the reserved usage.
    settle?.({
      status: "completed",
      outputs: { tabIds: ["t1", "t2"], tabCount: 2 },
      usage: { tabsCreated: 2, sourcesCollected: 2 },
    });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(store.get(record.id)?.run?.tabsCreated, 2);
    assert.equal(store.get(record.id)?.steps[0].status, "unknown");
  });

  it("keeps a cancellation requested first even when the deadline fires during the abort grace", async () => {
    const store = newStore();
    const record = saveWorkflow(store, [{ id: "open", tool: "zen_tabs_open" }], {
      limits: { maxTabsCreated: 5, maxSourcesCollected: 5, maxDurationMs: 600_000 },
    });
    let calls = 0;
    let fireDeadline: (() => void) | undefined;
    let nowMs = Date.UTC(2030, 0, 2);
    const executor = new WorkflowExecutor({
      store,
      // Ignores the AbortSignal entirely: only the bounded grace ends the run.
      invoke: () => {
        calls += 1;
        return new Promise<WorkflowStepOutcome>(() => {});
      },
      now: () => nowMs,
      graceMs: 25,
      setDeadline: (callback) => {
        fireDeadline = callback;
        return () => {
          fireDeadline = undefined;
        };
      },
    });
    const running = executor.run(record.id, {
      inputs: { open: { urls: ["https://example.com/one"] } },
    });
    await waitFor(
      () => store.get(record.id)?.steps[0].status === "running",
      "the step to start"
    );
    nowMs += 1_000;
    const requestAt = new Date(nowMs).toISOString();
    assert.equal(cancelWorkflowRun(record.id), true);
    // The injected clock passes the deadline while the uncooperative step is
    // still inside the bounded abort grace: the timer firing now must not
    // rewrite the already-requested cancellation into a timeout.
    nowMs += 600_000;
    fireDeadline?.();
    const result = await running;

    assert.equal(result.outcome, "cancelled");
    assert.notEqual(result.stopReason, "duration_limit");
    assert.equal(result.steps[0].status, "unknown");
    assert.equal(calls, 1, "the unknown step is never replayed");
    assert.equal(isWorkflowRunning(record.id), false);
    assert.equal(result.usage.tabsCreated, 1);

    const saved = store.get(record.id)!;
    assert.equal(saved.checkpointState, "cancelled");
    assert.equal(saved.run?.outcome, "cancelled");
    assert.notEqual(saved.run?.stopReason, "duration_limit");
    assert.equal(saved.run?.cancelRequestedAt, requestAt);
    assert.notEqual(saved.run?.cancelRequestedAt, saved.run?.finishedAt);
    assert.equal(saved.run?.tabsCreated, 1);
  });

  it("stays timed_out when the deadline fires before a cancellation request", async () => {
    const store = newStore();
    const record = saveWorkflow(store, [{ id: "open", tool: "zen_tabs_open" }], {
      limits: { maxTabsCreated: 5, maxSourcesCollected: 5, maxDurationMs: 600_000 },
    });
    let calls = 0;
    let fireDeadline: (() => void) | undefined;
    let nowMs = Date.UTC(2030, 0, 3);
    const executor = new WorkflowExecutor({
      store,
      invoke: () => {
        calls += 1;
        return new Promise<WorkflowStepOutcome>(() => {});
      },
      now: () => nowMs,
      graceMs: 25,
      setDeadline: (callback) => {
        fireDeadline = callback;
        return () => {
          fireDeadline = undefined;
        };
      },
    });
    const running = executor.run(record.id, {
      inputs: { open: { urls: ["https://example.com/one"] } },
    });
    await waitFor(
      () => store.get(record.id)?.steps[0].status === "running",
      "the step to start"
    );
    nowMs += 600_000;
    fireDeadline?.();
    // A cancellation arriving after the deadline fired is recorded as an
    // unsuccessful request only: the run finalizes as timed_out with no
    // claimed request time.
    assert.equal(cancelWorkflowRun(record.id), true);
    const result = await running;

    assert.equal(result.outcome, "timed_out");
    assert.equal(result.stopReason, "duration_limit");
    assert.equal(result.steps[0].status, "unknown");
    assert.equal(calls, 1, "the unknown step is never replayed");
    assert.equal(isWorkflowRunning(record.id), false);
    assert.equal(result.usage.tabsCreated, 1);

    const saved = store.get(record.id)!;
    assert.equal(saved.checkpointState, "active");
    assert.equal(saved.run?.outcome, "timed_out");
    assert.equal(saved.run?.stopReason, "duration_limit");
    assert.equal(saved.run?.cancelRequestedAt, null);
    assert.equal(saved.run?.tabsCreated, 1);
  });
});
