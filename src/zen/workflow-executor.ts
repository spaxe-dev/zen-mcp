import type {
  WorkflowRecord,
  WorkflowResultReference,
  WorkflowRunOutcome,
  WorkflowRunState,
  WorkflowStep,
  WorkflowStepStatus,
  WorkflowSummary,
} from "./workflows.js";
import {
  prepareWorkflowSave,
  workflowSaveInputFromRecord,
  workflowSummary,
  WorkflowStore,
} from "./workflows.js";
import {
  clampWorkflowLimits,
  type WorkflowLimits,
} from "./workflow-limits.js";
import {
  assertWorkflowInputRefs,
  resolveWorkflowInput,
  type WorkflowOutput,
} from "./workflow-values.js";

/** Per-step resource usage reported back by the invoker. */
export type WorkflowStepUsage = {
  tabsCreated?: number;
  sourcesCollected?: number;
};

/**
 * The result of one step attempt.
 *
 * `completed` means the invoker verified the operation's outcome. It must not
 * be returned merely because a call returned without throwing. `unknown` means
 * the outcome is uncertain and must never be replayed automatically;
 * `not_applied` may only be returned when the invoker proved the operation did
 * not reach its mutation.
 */
export type WorkflowStepOutcome =
  | {
      status: "completed";
      outputs: WorkflowOutput;
      resultReference?: WorkflowResultReference | null;
      usage?: WorkflowStepUsage;
    }
  | {
      status: "not_applied";
      failureCode: string;
      retryable?: boolean;
      stop?: boolean;
      usage?: WorkflowStepUsage;
    }
  | {
      status: "unknown";
      failureCode: string;
      outputs?: WorkflowOutput;
      usage?: WorkflowStepUsage;
    };

export type WorkflowStepInvocation = {
  step: WorkflowStep;
  attempt: number;
  /** Aborted when the run is cancelled, times out, or shuts down. */
  signal: AbortSignal;
  /** Ids of the dependencies that completed before this step started. */
  dependencies: string[];
  /** Bounded, reference-resolved arguments for this attempt. */
  inputs: Record<string, unknown>;
  /** Remaining aggregate resource allowances at dispatch time. */
  remaining: { tabsCreated: number; sourcesCollected: number };
};

const RESOURCE_PRODUCING_TOOLS = new Set<WorkflowStep["tool"]>([
  "zen_tabs_open",
  "zen_show_evidence_batch",
  "zen_research_save",
]);

/** Executes exactly one allowlisted step. Supplied by the host (MCP server). */
export type WorkflowStepInvoker = (
  invocation: WorkflowStepInvocation
) => Promise<WorkflowStepOutcome>;

export type WorkflowProgressEvent = {
  stepId: string;
  tool: WorkflowRecord["steps"][number]["tool"];
  status: WorkflowStepStatus | "retrying" | "blocked";
  completed: number;
  total: number;
  message: string;
};

export type WorkflowRunResult = {
  workflowId: string;
  revision: number;
  outcome: WorkflowRunOutcome;
  stopReason: string | null;
  steps: Array<{
    id: string;
    tool: WorkflowStep["tool"];
    status: WorkflowStepStatus;
    attempts: number;
    failureCode: string | null;
  }>;
  usage: {
    stepsExecuted: number;
    stepsCompleted: number;
    stepsUnknown: number;
    retriesUsed: number;
    durationMs: number;
    tabsCreated: number;
    sourcesCollected: number;
  };
  limits: WorkflowLimits;
  workflow: WorkflowSummary;
};

export type WorkflowExecutorOptions = {
  store: WorkflowStore;
  invoke: WorkflowStepInvoker;
  /** Injectable clock for deterministic limit tests. */
  now?: () => number;
  /**
   * Injectable deadline timer. The returned function cancels the timer. The
   * default schedules a real timeout; tests can supply a controllable one.
   */
  setDeadline?: (fire: () => void, ms: number) => () => void;
  /** How long to wait for aborted in-flight steps before declaring them unknown. */
  graceMs?: number;
};

export type WorkflowRunOptions = {
  /** MCP cancellation signal. Aborting requests a graceful workflow cancel. */
  signal?: AbortSignal;
  /** Per-step arguments, keyed by step id. Never persisted. */
  inputs?: Record<string, Record<string, unknown>>;
  /** Tightens the workflow's fixed bounds for this run only. */
  limits?: Partial<WorkflowLimits>;
  onProgress?: (event: WorkflowProgressEvent) => void;
};

type StepRuntime = {
  attempts: number;
  failureCode: string | null;
};

type ActiveRun = {
  controller: AbortController;
  cancelRequested: boolean;
};

/**
 * Tracks the single in-flight run per workflow id. It lets a control surface
 * request cancellation of a run started by another request without granting it
 * any policy authority: the run still enforces guards step by step.
 */
class WorkflowExecutionRegistry {
  readonly #runs = new Map<string, ActiveRun>();

  isRunning(workflowId: string): boolean {
    return this.#runs.has(workflowId);
  }

  register(workflowId: string, controller: AbortController): () => void {
    if (this.#runs.has(workflowId)) {
      throw new Error("This workflow is already running.");
    }
    const run: ActiveRun = { controller, cancelRequested: false };
    this.#runs.set(workflowId, run);
    return () => {
      if (this.#runs.get(workflowId) === run) this.#runs.delete(workflowId);
    };
  }

  /** Requests a graceful cancel of the named run. Returns false if none is active. */
  cancel(workflowId: string): boolean {
    const run = this.#runs.get(workflowId);
    if (!run) return false;
    run.cancelRequested = true;
    run.controller.abort();
    return true;
  }

  cancelRequested(workflowId: string): boolean {
    return this.#runs.get(workflowId)?.cancelRequested ?? false;
  }
}

export const workflowExecutionRegistry = new WorkflowExecutionRegistry();

function defaultSetDeadline(fire: () => void, ms: number): () => void {
  const timer = setTimeout(fire, ms);
  if (typeof timer.unref === "function") timer.unref();
  return () => clearTimeout(timer);
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    if (typeof timer.unref === "function") timer.unref();
  });
}

/**
 * A bounded, dependency-aware executor over the durable workflow ledger.
 *
 * It never talks to the browser itself. Each step is executed by the injected
 * `invoke`, which the server builds over the same guarded tool path used by
 * ordinary MCP calls, so policy, read-only mode, consent, Pause, audit and
 * cancellation stay authoritative for every step.
 *
 * Invariants:
 * - Only steps whose dependencies are all `completed` become eligible.
 * - `running` is persisted before a step is invoked, so an abrupt exit leaves a
 *   detectable, non-replayable checkpoint.
 * - A step is recorded `completed` only when the invoker reports a verified
 *   outcome. Every other outcome is recorded `unknown` and requires explicit
 *   recovery. The executor never writes `failed` or `skipped`, because the
 *   ledger reserves those for an operator's observed resolution.
 * - Cancellation and timeouts stop scheduling immediately. In-flight steps are
 *   aborted where supported; any whose settlement is not observed are recorded
 *   `unknown`, never silently retried or described as rolled back.
 */
export class WorkflowExecutor {
  readonly #store: WorkflowStore;
  readonly #invoke: WorkflowStepInvoker;
  readonly #now: () => number;
  readonly #setDeadline: (fire: () => void, ms: number) => () => void;
  readonly #graceMs: number;

  constructor(options: WorkflowExecutorOptions) {
    this.#store = options.store;
    this.#invoke = options.invoke;
    this.#now = options.now ?? (() => Date.now());
    this.#setDeadline = options.setDeadline ?? defaultSetDeadline;
    this.#graceMs = Math.max(0, options.graceMs ?? 5_000);
  }

  async run(
    workflowId: string,
    options: WorkflowRunOptions = {}
  ): Promise<WorkflowRunResult> {
    const initial = this.#store.get(workflowId);
    if (!initial) throw new Error("The requested workflow was not found.");
    if (workflowExecutionRegistry.isRunning(workflowId)) {
      throw new Error("This workflow is already running.");
    }
    if (initial.checkpointState === "cancelled") {
      throw new Error(
        "This workflow is cancelled; resolve uncertain steps and save it as active before running it."
      );
    }
    if (initial.recoveryRequired) {
      throw new Error(
        "This workflow has running or unknown steps. Resolve every uncertain step before running it again."
      );
    }
    if (initial.steps.length === 0) {
      throw new Error("This workflow has no steps to execute.");
    }
    const limits = clampWorkflowLimits(
      { ...initial.limits, ...options.limits },
      initial.limits
    );
    const inputs = options.inputs ?? {};
    const knownStepIds = new Set(initial.steps.map((step) => step.id));
    for (const [stepId, value] of Object.entries(inputs)) {
      if (!knownStepIds.has(stepId)) {
        throw new Error(`Run inputs name an unknown workflow step: ${stepId}`);
      }
      if (value === null || typeof value !== "object" || Array.isArray(value)) {
        throw new Error(`Run inputs for step ${stepId} must be an object.`);
      }
      assertWorkflowInputRefs(value, stepId, initial);
    }

    let record: WorkflowRecord = initial;
    const controller = new AbortController();
    const unregister = workflowExecutionRegistry.register(workflowId, controller);
    const startedAtMs = this.#now();
    const deadline = startedAtMs + limits.maxDurationMs;
    const startedAt = new Date(startedAtMs).toISOString();

    const info = new Map<string, StepRuntime>(
      record.steps.map((step) => [step.id, { attempts: step.attempts, failureCode: null }])
    );
    const running = new Map<string, Promise<void>>();
    const resourceProducingRunning = new Set<string>();
    const settled = new Set<string>();
    let cancelRequested = false;
    let timedOut = false;
    let finished = false;
    let accepting = true;
    let stopCode: string | null = null;
    let stepsExecuted = 0;
    let retriesUsed = record.steps.reduce(
      (total, step) => total + Math.max(0, step.attempts - 1),
      0
    );
    let tabsCreated = record.run?.tabsCreated ?? 0;
    let sourcesCollected = record.run?.sourcesCollected ?? 0;

    const runState: WorkflowRunState = {
      startedAt,
      finishedAt: null,
      outcome: null,
      stopReason: null,
      cancelRequestedAt: null,
      stepsExecuted: 0,
      retriesUsed,
      tabsCreated,
      sourcesCollected,
      limits,
    };
    record = { ...record, run: { ...runState } };

    const onExternalAbort = (): void => {
      if (timedOut) return;
      cancelRequested = true;
      controller.abort();
    };
    if (options.signal) {
      if (options.signal.aborted) onExternalAbort();
      else options.signal.addEventListener("abort", onExternalAbort, { once: true });
    }
    const onControllerAbort = (): void => {
      if (timedOut) return;
      cancelRequested = true;
    };
    controller.signal.addEventListener("abort", onControllerAbort, { once: true });

    let fireDeadline: () => void = () => {};
    const deadlinePromise = new Promise<void>((resolve) => {
      fireDeadline = resolve;
    });
    const clearDeadline = this.#setDeadline(() => {
      if (finished) return;
      timedOut = true;
      controller.abort();
      fireDeadline();
    }, limits.maxDurationMs);

    const patch = (
      stepId: string,
      update: Partial<
        Pick<
          WorkflowStep,
          | "status"
          | "resultReference"
          | "failureCode"
          | "resolution"
          | "attempts"
          | "outputs"
        >
      >
    ): void => {
      record = {
        ...record,
        steps: record.steps.map((step) =>
          step.id === stepId ? { ...step, ...update } : step
        ),
      };
    };

    // Serializes checkpoints so concurrent step transitions never lose a write
    // or fight over the optimistic revision.
    let persistQueue: Promise<void> = Promise.resolve();
    const persist = (): Promise<void> => {
      const write = async (): Promise<void> => {
        if (finished) return;
        record = { ...record, run: { ...runState } };
        record = this.#store.save(prepareWorkflowSave(workflowSaveInputFromRecord(record)));
      };
      const next = persistQueue.then(write, write);
      persistQueue = next.catch(() => undefined);
      return next;
    };

    const report = (
      step: WorkflowStep,
      status: WorkflowProgressEvent["status"],
      message: string
    ): void => {
      if (!options.onProgress) return;
      const completed = record.steps.filter(
        (candidate) => candidate.status === "completed" || candidate.status === "skipped"
      ).length;
      options.onProgress({
        stepId: step.id,
        tool: step.tool,
        status,
        completed,
        total: record.steps.length,
        message,
      });
    };

    const applyUsage = (usage: WorkflowStepUsage | undefined): void => {
      if (!usage) return;
      tabsCreated += Math.max(0, usage.tabsCreated ?? 0);
      sourcesCollected += Math.max(0, usage.sourcesCollected ?? 0);
    };

    const resolveInputs = (step: WorkflowStep): Record<string, unknown> => {
      const supplied = inputs[step.id] ?? {};
      return resolveWorkflowInput(supplied, step.id, record);
    };

    const invokeStep = async (step: WorkflowStep): Promise<void> => {
      const runtime = info.get(step.id)!;
      const maxAttempts = Math.min(step.maxRetries, limits.maxRetriesPerStep) + 1;
      let attempt = Math.max(1, step.attempts + 1);
      for (;;) {
        if (finished) return;
        if (controller.signal.aborted) {
          runtime.failureCode = cancelRequested ? "cancel_requested" : "duration_limit";
          return;
        }
        if (attempt > maxAttempts) {
          runtime.failureCode = "retry_budget_exhausted";
          stopCode = "retry_budget_exhausted";
          report(step, "blocked", "blocked: retry_budget_exhausted");
          return;
        }
        let resolved: Record<string, unknown>;
        try {
          resolved = resolveInputs(step);
        } catch (error) {
          runtime.failureCode =
            (error as { code?: string }).code ?? "input_resolution_failed";
          patch(step.id, {
            status: "unknown",
            failureCode: null,
            resolution: null,
            outputs: null,
          });
          stopCode = runtime.failureCode;
          await persist();
          report(step, "blocked", `blocked: ${runtime.failureCode}`);
          return;
        }

        runtime.attempts = attempt;
        patch(step.id, {
          status: "running",
          resultReference: null,
          failureCode: null,
          resolution: null,
          outputs: null,
          attempts: attempt,
        });
        await persist();
        report(step, attempt > 1 ? "retrying" : "running", `running ${step.tool}`);

        let outcome: WorkflowStepOutcome;
        try {
          outcome = await this.#invoke({
            step,
            attempt,
            signal: controller.signal,
            dependencies: [...step.dependsOn],
            inputs: resolved,
            remaining: {
              tabsCreated: Math.max(0, limits.maxTabsCreated - tabsCreated),
              sourcesCollected: Math.max(0, limits.maxSourcesCollected - sourcesCollected),
            },
          });
        } catch (error) {
          outcome = {
            status: "unknown",
            failureCode:
              (error as { code?: string }).code ?? "invoker_error",
          };
        }
        if (finished) return;
        if (!accepting) return;
        applyUsage(outcome.usage);

        if (outcome.status === "completed") {
          const bytes = Buffer.byteLength(
            JSON.stringify(outcome.outputs),
            "utf8"
          );
          if (bytes > limits.maxIntermediateResultBytes) {
            runtime.failureCode = "result_too_large";
            patch(step.id, {
              status: "unknown",
              failureCode: null,
              resolution: null,
              outputs: null,
            });
            stopCode = "result_too_large";
            await persist();
            report(step, "blocked", "blocked: result_too_large");
            return;
          }
          patch(step.id, {
            status: "completed",
            resultReference: outcome.resultReference ?? null,
            failureCode: null,
            resolution: "observed_completed",
            outputs: outcome.outputs,
          });
          settled.add(step.id);
          await persist();
          report(step, "completed", `completed ${step.tool}`);
          return;
        }

        runtime.failureCode = outcome.failureCode;
        const canRetry =
          outcome.status === "not_applied" &&
          outcome.retryable === true &&
          !controller.signal.aborted &&
          attempt < maxAttempts &&
          retriesUsed < limits.maxTotalRetries;
        if (canRetry) {
          retriesUsed += 1;
          attempt += 1;
          continue;
        }

        if (outcome.status === "not_applied") {
          patch(step.id, {
            status: "pending",
            resultReference: null,
            failureCode: null,
            resolution: "observed_not_applied",
            outputs: null,
          });
          stopCode = outcome.failureCode;
          await persist();
          report(step, "blocked", `blocked: ${outcome.failureCode}`);
          return;
        }

        patch(step.id, {
          status: "unknown",
          failureCode: null,
          resolution: null,
          outputs: outcome.status === "unknown" ? outcome.outputs ?? null : null,
        });
        stopCode = outcome.failureCode;
        await persist();
        report(step, "blocked", `blocked: ${outcome.failureCode}`);
        return;
      }
    };

    const startStep = (step: WorkflowStep): void => {
      const resourceProducing = RESOURCE_PRODUCING_TOOLS.has(step.tool);
      if (resourceProducing) resourceProducingRunning.add(step.id);
      stepsExecuted += 1;
      const promise = (async () => {
        try {
          await invokeStep(step);
        } catch (error) {
          if (!finished) {
            info.get(step.id)!.failureCode =
              (error as { code?: string }).code ?? "executor_error";
            patch(step.id, {
              status: "unknown",
              failureCode: null,
              resolution: null,
              outputs: null,
            });
            stopCode = "executor_error";
            await persist().catch(() => undefined);
          }
        }
      })().finally(() => {
        running.delete(step.id);
        resourceProducingRunning.delete(step.id);
      });
      running.set(step.id, promise);
    };

    const eligible = (): WorkflowStep[] =>
      record.steps.filter((step) => {
        if (step.status !== "pending") return false;
        if (running.has(step.id)) return false;
        return step.dependsOn.every((id) => {
          const dependency = record.steps.find((candidate) => candidate.id === id);
          return dependency?.status === "completed" || dependency?.status === "skipped";
        });
      });

    const resourceExhausted = (): boolean =>
      tabsCreated >= limits.maxTabsCreated ||
      sourcesCollected >= limits.maxSourcesCollected;

    try {
      for (;;) {
        if (finished) break;
        if (workflowExecutionRegistry.cancelRequested(workflowId)) {
          cancelRequested = true;
          controller.abort();
        }
        if (cancelRequested || timedOut) break;
        if (this.#now() >= deadline) {
          timedOut = true;
          controller.abort();
          break;
        }
        if (stopCode !== null) break;
        const queue = eligible();
        while (queue.length > 0 && running.size < limits.maxConcurrency) {
          const nextIndex = queue.findIndex((step) => {
            if (!RESOURCE_PRODUCING_TOOLS.has(step.tool)) return true;
            return !resourceExhausted() && resourceProducingRunning.size === 0;
          });
          if (nextIndex < 0) {
            if (
              resourceProducingRunning.size === 0 &&
              queue.some((step) => RESOURCE_PRODUCING_TOOLS.has(step.tool))
            ) {
              stopCode = "resource_limit";
            }
            break;
          }
          startStep(queue.splice(nextIndex, 1)[0]);
        }
        if (running.size === 0) break;
        await Promise.race([...running.values(), deadlinePromise]);
      }

      if (cancelRequested || timedOut) {
        controller.abort();
        // Give aborted steps a bounded chance to report their true outcome.
        await Promise.race([
          Promise.allSettled([...running.values()]),
          delay(this.#graceMs),
        ]);
      } else if (running.size > 0) {
        await Promise.allSettled([...running.values()]);
      }
      accepting = false;

      // Any step still marked running has an unobserved settlement.
      for (const step of record.steps) {
        if (step.status === "running") {
          patch(step.id, {
            status: "unknown",
            failureCode: null,
            resolution: null,
            outputs: null,
          });
          if (!info.get(step.id)?.failureCode) {
            info.set(step.id, {
              attempts: info.get(step.id)?.attempts ?? step.attempts,
              failureCode: "interrupted_unobserved",
            });
          }
          stopCode ??= "interrupted_unobserved";
        }
      }

      if (cancelRequested && !timedOut) {
        record = { ...record, checkpointState: "cancelled" };
        stopCode ??= "cancel_requested";
      }

      runState.finishedAt = new Date(this.#now()).toISOString();
      runState.stepsExecuted = stepsExecuted;
      runState.retriesUsed = retriesUsed;
      runState.tabsCreated = tabsCreated;
      runState.sourcesCollected = sourcesCollected;
      if (cancelRequested && !timedOut) {
        runState.cancelRequestedAt = runState.finishedAt;
        runState.outcome = "cancelled";
        runState.stopReason = stopCode ?? "cancel_requested";
      } else if (timedOut) {
        runState.outcome = "timed_out";
        runState.stopReason = "duration_limit";
      } else if (stopCode === "paused") {
        runState.outcome = "paused";
        runState.stopReason = "paused";
      } else if (
        stopCode !== null &&
        !record.steps.some((step) => step.status === "unknown")
      ) {
        runState.outcome = "blocked";
        runState.stopReason = stopCode;
      } else {
        runState.outcome = this.#outcomeFor(record);
        runState.stopReason = stopCode;
      }
      await persist();
    } finally {
      finished = true;
      clearDeadline();
      unregister();
      if (options.signal) options.signal.removeEventListener("abort", onExternalAbort);
      controller.signal.removeEventListener("abort", onControllerAbort);
    }

    const finalRecord = this.#store.get(workflowId) ?? record;
    const steps = finalRecord.steps.map((step) => ({
      id: step.id,
      tool: step.tool,
      status: step.status,
      attempts: info.get(step.id)?.attempts ?? step.attempts,
      failureCode: info.get(step.id)?.failureCode ?? null,
    }));
    return {
      workflowId,
      revision: finalRecord.revision,
      outcome: finalRecord.run?.outcome ?? runState.outcome ?? "failed",
      stopReason: finalRecord.run?.stopReason ?? runState.stopReason,
      steps,
      usage: {
        stepsExecuted,
        stepsCompleted: steps.filter((step) => step.status === "completed").length,
        stepsUnknown: steps.filter((step) => step.status === "unknown").length,
        retriesUsed,
        durationMs: Math.max(0, this.#now() - startedAtMs),
        tabsCreated,
        sourcesCollected,
      },
      limits,
      workflow: workflowSummary(finalRecord),
    };
  }

  #outcomeFor(record: WorkflowRecord): WorkflowRunOutcome {
    if (record.steps.some((step) => step.status === "running" || step.status === "unknown")) {
      return "failed";
    }
    if (record.steps.every((step) => step.status === "completed" || step.status === "skipped")) {
      return "completed";
    }
    if (record.steps.some((step) => step.status === "completed")) {
      return "partial";
    }
    return "failed";
  }
}

/** Requests cancellation of a run started by another request. */
export function cancelWorkflowRun(workflowId: string): boolean {
  return workflowExecutionRegistry.cancel(workflowId);
}

/** True when a run for this workflow is currently active. */
export function isWorkflowRunning(workflowId: string): boolean {
  return workflowExecutionRegistry.isRunning(workflowId);
}
