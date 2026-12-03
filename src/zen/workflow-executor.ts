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

type WorkflowResource = "tabs" | "sources";

/**
 * What each resource-producing tool always spends. `zen_tabs_open` consumes
 * both tab and source budget because the opened tabs' URLs also count as
 * collected sources; an evidence batch consumes tabs only; a research save
 * always consumes sources. A research save's Evidence Mode may also open tabs;
 * that part depends on its citations, so the tool path checks it per dispatch,
 * and the observed `openedTabs` is recorded as tab usage. The scheduler gates
 * each step on exactly these resources, so an exhausted budget for one kind
 * never blocks a step that does not use it.
 */
const RESOURCE_REQUIREMENTS: Partial<
  Record<WorkflowStep["tool"], readonly WorkflowResource[]>
> = {
  zen_tabs_open: ["tabs", "sources"],
  zen_show_evidence_batch: ["tabs"],
  zen_research_save: ["sources"],
};

const resourceRequirements = (
  tool: WorkflowStep["tool"]
): readonly WorkflowResource[] => RESOURCE_REQUIREMENTS[tool] ?? [];

function arrayLengthAt(inputs: Record<string, unknown>, key: string): number {
  const value = inputs[key];
  return Array.isArray(value) ? value.length : 0;
}

/**
 * The most a dispatched step can spend, derived from its resolved inputs.
 *
 * Used only when a step's settlement is never observed (cancellation, timeout
 * or a bounded abort grace): an unobserved mutation must not be under-counted
 * across resumes. It is always an upper bound, never a guess at the exact
 * result, and an observed outcome replaces it. Evidence Mode opens at most one
 * tab per citation and reuses existing tabs, so citation counts bound tabs but
 * do not equal them.
 */
function reservedUsage(
  step: WorkflowStep,
  inputs: Record<string, unknown>
): WorkflowStepUsage {
  switch (step.tool) {
    case "zen_tabs_open": {
      const urls = arrayLengthAt(inputs, "urls");
      return { tabsCreated: urls, sourcesCollected: urls };
    }
    case "zen_show_evidence_batch":
      return { tabsCreated: arrayLengthAt(inputs, "citations") };
    case "zen_research_save": {
      const project =
        inputs.project !== null &&
        typeof inputs.project === "object" &&
        !Array.isArray(inputs.project)
          ? (inputs.project as Record<string, unknown>)
          : {};
      const sources = Array.isArray(project.sources) ? project.sources.length : 0;
      let evidence = 0;
      for (const claim of Array.isArray(project.claims) ? project.claims : []) {
        if (!claim || typeof claim !== "object" || Array.isArray(claim)) continue;
        const items = (claim as Record<string, unknown>).evidence;
        if (Array.isArray(items)) evidence += items.length;
      }
      return { tabsCreated: evidence, sourcesCollected: sources };
    }
    default:
      return {};
  }
}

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
    /** Always agent-reported; a run never upgrades a checkpoint's provenance. */
    statusProvenance: WorkflowStep["statusProvenance"];
    /** True only when this run dispatched the step; false for pre-existing state. */
    executed: boolean;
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
  // Referenced on purpose: the bounded abort grace must be allowed to finish
  // (and finalize the run) even when an invoker never settles and nothing else
  // keeps the event loop alive.
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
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
 * - Cancellation and timeouts wake the scheduler directly, stop scheduling
 *   immediately and abort in-flight steps. An invoker that ignores the signal
 *   cannot delay the run: only a bounded grace is awaited, after which the
 *   unsettled steps are recorded `unknown` (never silently retried, never
 *   described as rolled back) and their pre-dispatch resource bounds are
 *   reserved so a resume cannot under-count late work.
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
    // A checkpoint can arrive with steps already marked completed by an agent or
    // a prior run. Running it would execute nothing yet report "completed", so
    // refuse a run with no pending work instead of claiming a zero-step success.
    if (!initial.steps.some((step) => step.status === "pending")) {
      throw new Error(
        "This workflow has no pending steps to execute. A fully completed or " +
          "resolved workflow cannot be re-run."
      );
    }
    // Checkpoint size is measured against the workflow's fixed creation limit;
    // there is no per-run override, so refuse one rather than silently ignore it.
    if (options.limits?.maxCheckpointBytes !== undefined) {
      throw new Error(
        "maxCheckpointBytes is fixed when the workflow is created and cannot be set per run."
      );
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
      // References are validated and resolved per step, just before dispatch, so
      // a bad `$ref` blocks that step instead of aborting the whole call.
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
    const dispatchedSteps = new Set<string>();
    const settled = new Set<string>();
    const usageReservations = new Map<string, WorkflowStepUsage>();
    let cancelRequested = false;
    let cancelRequestedAt: string | null = null;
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

    // Wakes the scheduler the moment the run is aborted. Without it a
    // cancellation is invisible until the deadline when an invoker ignores the
    // signal, which would keep the run registered and unsettled for the whole
    // duration budget.
    let fireAbort: () => void = () => {};
    const abortPromise = new Promise<void>((resolve) => {
      fireAbort = resolve;
    });
    const markCancelRequested = (): void => {
      // The first observable event wins the cancellation/deadline ordering.
      // Once the deadline has fired the run is finalizing as timed_out, so a
      // later cancellation request must not fabricate a request time for it
      // (`cancelRequestedAt` stays null for a duration stop).
      if (timedOut) return;
      cancelRequested = true;
      cancelRequestedAt ??= new Date(this.#now()).toISOString();
    };
    const onControllerAbort = (): void => {
      fireAbort();
      if (timedOut) return;
      markCancelRequested();
    };
    controller.signal.addEventListener("abort", onControllerAbort, { once: true });
    const onExternalAbort = (): void => {
      if (timedOut) return;
      markCancelRequested();
      controller.abort();
    };
    if (options.signal) {
      if (options.signal.aborted) onExternalAbort();
      else options.signal.addEventListener("abort", onExternalAbort, { once: true });
    }

    const clearDeadline = this.#setDeadline(() => {
      // Cancellation observed first wins: the deadline timer may still fire
      // after the request (for example during the bounded abort grace while an
      // uncooperative invoker is pending) and must not relabel the run as
      // timed_out. A deadline that fires first still ends the run as timed_out.
      if (finished || cancelRequested) return;
      timedOut = true;
      controller.abort();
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
      // A step proven `observed_not_applied` may be dispatched once beyond its
      // per-step retry budget: that prior attempt never reached its mutation.
      // The credit comes from the stored resolution, never a caller counter, so
      // it grants at most one extra dispatch; the dispatch is still charged
      // against (and capped by) the workflow-wide retry budget below.
      const notAppliedCredit = step.resolution === "observed_not_applied" ? 1 : 0;
      const maxAttempts =
        Math.min(step.maxRetries, limits.maxRetriesPerStep) + 1 + notAppliedCredit;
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
          // Resolution runs before dispatch, so a bad `$ref` leaves the step
          // pending: the run is blocked truthfully and no recovery is needed.
          runtime.failureCode =
            (error as { code?: string }).code ?? "input_resolution_failed";
          patch(step.id, {
            status: "pending",
            resultReference: null,
            failureCode: null,
            resolution: null,
            outputs: null,
          });
          stopCode = runtime.failureCode;
          await persist();
          report(step, "blocked", `blocked: ${runtime.failureCode}`);
          return;
        }

        // Count and cap each step once, right before its first dispatch, so a
        // pre-dispatch failure never counts as executed and a tightened
        // run-level maxSteps cannot be exceeded.
        const firstDispatch = !dispatchedSteps.has(step.id);
        if (firstDispatch) {
          if (stepsExecuted >= limits.maxSteps) {
            runtime.failureCode = "step_limit";
            stopCode = "step_limit";
            report(step, "blocked", "blocked: step_limit");
            return;
          }
          dispatchedSteps.add(step.id);
          stepsExecuted += 1;
        }

        // Every dispatch after a step's first is a retry. Charge it against the
        // workflow-wide budget (which includes earlier runs) before dispatch, so
        // an explicit observed_not_applied resume cannot bypass the cap.
        let chargedRetry = false;
        if (attempt > 1) {
          if (retriesUsed >= limits.maxTotalRetries) {
            if (firstDispatch) {
              dispatchedSteps.delete(step.id);
              stepsExecuted = Math.max(0, stepsExecuted - 1);
            }
            runtime.failureCode = "retry_budget_exhausted";
            stopCode = "retry_budget_exhausted";
            report(step, "blocked", "blocked: retry_budget_exhausted");
            return;
          }
          retriesUsed += 1;
          chargedRetry = true;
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
        // A cancel or deadline that lands during the checkpoint write must not
        // dispatch. Nothing reached the tool, so undo the pre-dispatch counting
        // and leave the step pending rather than pretending it is uncertain.
        if (controller.signal.aborted) {
          if (firstDispatch) {
            dispatchedSteps.delete(step.id);
            stepsExecuted = Math.max(0, stepsExecuted - 1);
          }
          if (chargedRetry) retriesUsed = Math.max(0, retriesUsed - 1);
          runtime.attempts = Math.max(0, attempt - 1);
          runtime.failureCode = cancelRequested ? "cancel_requested" : "duration_limit";
          if (!finished && accepting) {
            patch(step.id, {
              status: "pending",
              resultReference: null,
              failureCode: null,
              resolution: null,
              outputs: null,
              attempts: Math.max(0, attempt - 1),
            });
            await persist();
          }
          return;
        }
        report(step, attempt > 1 ? "retrying" : "running", `running ${step.tool}`);
        usageReservations.set(step.id, reservedUsage(step, resolved));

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
        // An observed outcome supersedes the conservative reservation.
        usageReservations.delete(step.id);
        applyUsage(outcome.usage);

        if (outcome.status === "completed") {
          // A successful retry clears the failure code of the earlier attempt.
          runtime.failureCode = null;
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
      if (resourceRequirements(step.tool).length > 0) {
        resourceProducingRunning.add(step.id);
      }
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

    /** True when this step's own resources are exhausted (nothing else). */
    const resourceExhausted = (step: WorkflowStep): boolean =>
      resourceRequirements(step.tool).some((resource) =>
        resource === "tabs"
          ? tabsCreated >= limits.maxTabsCreated
          : sourcesCollected >= limits.maxSourcesCollected
      );

    try {
      for (;;) {
        if (finished) break;
        if (workflowExecutionRegistry.cancelRequested(workflowId)) {
          markCancelRequested();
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
            if (resourceRequirements(step.tool).length === 0) return true;
            return !resourceExhausted(step) && resourceProducingRunning.size === 0;
          });
          if (nextIndex < 0) {
            if (
              resourceProducingRunning.size === 0 &&
              queue.some((step) => resourceExhausted(step))
            ) {
              stopCode = "resource_limit";
            }
            break;
          }
          startStep(queue.splice(nextIndex, 1)[0]);
        }
        if (running.size === 0) break;
        await Promise.race([...running.values(), abortPromise]);
      }

      if (cancelRequested || timedOut) {
        controller.abort();
        // Give aborted steps a bounded chance to report their true outcome.
        // A step that ignores the signal must not hold the run (or its
        // registry entry) open until the duration deadline.
        await Promise.race([
          Promise.allSettled([...running.values()]),
          delay(this.#graceMs),
        ]);
      } else if (running.size > 0) {
        // Let in-flight work settle, but wake on a deadline or a cancellation
        // that arrives after scheduling stopped.
        await Promise.race([
          Promise.allSettled([...running.values()]),
          abortPromise,
        ]);
        if (cancelRequested || timedOut) {
          controller.abort();
          await Promise.race([
            Promise.allSettled([...running.values()]),
            delay(this.#graceMs),
          ]);
        }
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

      // A dispatched step whose settlement was never observed may still have
      // mutated the browser. Reserve its pre-dispatch upper bound so the
      // persisted usage cannot under-count late work on a resume. Observed
      // outcomes already deleted their reservation and reported exact usage.
      for (const [stepId, reservation] of usageReservations) {
        const step = record.steps.find((candidate) => candidate.id === stepId);
        if (!step || (step.status !== "unknown" && step.status !== "running")) continue;
        tabsCreated += Math.max(0, reservation.tabsCreated ?? 0);
        sourcesCollected += Math.max(0, reservation.sourcesCollected ?? 0);
      }
      usageReservations.clear();

      if (cancelRequested && !timedOut) {
        record = { ...record, checkpointState: "cancelled" };
        stopCode ??= "cancel_requested";
      }

      runState.finishedAt = new Date(this.#now()).toISOString();
      runState.stepsExecuted = stepsExecuted;
      runState.retriesUsed = retriesUsed;
      runState.tabsCreated = tabsCreated;
      runState.sourcesCollected = sourcesCollected;
      // The request time, not the time the run finished unwinding: a bounded
      // abort grace can separate them, and callers need both.
      runState.cancelRequestedAt = cancelRequestedAt;
      if (cancelRequested && !timedOut) {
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
    const steps = finalRecord.steps.map((step) => {
      const attempts = info.get(step.id)?.attempts ?? step.attempts;
      return {
        id: step.id,
        tool: step.tool,
        status: step.status,
        statusProvenance: step.statusProvenance,
        executed: attempts > 0,
        attempts,
        failureCode: info.get(step.id)?.failureCode ?? null,
      };
    });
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
