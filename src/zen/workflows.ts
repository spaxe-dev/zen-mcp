import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { z } from "zod";
import { atomicWritePrivate, lstatIfExists, readFileTextBounded } from "../utils/safe-file.js";
import {
  resolveWorkflowLimits,
  workflowLimitsInputSchema,
  workflowLimitsSchema,
  WORKFLOW_LIMIT_CEILINGS,
  type WorkflowLimits,
} from "./workflow-limits.js";
import {
  assertWorkflowOutput,
  workflowOutputKeys,
  workflowOutputSchema,
  type WorkflowOutput,
} from "./workflow-values.js";

export const WORKFLOW_MAX_ITEMS = 50;
export const WORKFLOW_MAX_STEPS = 30;
export const WORKFLOW_MAX_DEPENDENCIES = 10;
export const WORKFLOW_MAX_ATTEMPTS = 10;
const WORKFLOW_MAX_BYTES = 4 * 1024 * 1024;

export const WORKFLOW_TOOLS = [
  "zen_status",
  "zen_spaces_list",
  "zen_space_create",
  "zen_tabs_list",
  "zen_tabs_open",
  "zen_read_pages",
  "zen_folder_create",
  "zen_tabs_group",
  "zen_show_evidence_batch",
  "zen_research_projects",
  "zen_research_save",
  "zen_session_save",
] as const;

export const workflowToolSchema = z.enum(WORKFLOW_TOOLS);
export const workflowCheckpointStateSchema = z.enum(["active", "cancelled"]);
export const workflowStepStatusSchema = z.enum([
  "pending",
  "running",
  "completed",
  "failed",
  "unknown",
  "skipped",
]);

export const workflowRunOutcomeSchema = z.enum([
  "completed",
  "partial",
  "failed",
  "cancelled",
  "timed_out",
  "paused",
  "blocked",
]);

/**
 * The latest run's observable state. It carries counts and bounds only; no
 * page content, URLs, arguments or tool results.
 */
export const workflowRunStateSchema = z
  .object({
    startedAt: z.string().min(1).max(40),
    finishedAt: z.string().min(1).max(40).nullable(),
    outcome: workflowRunOutcomeSchema.nullable(),
    stopReason: z.string().max(80).nullable(),
    cancelRequestedAt: z.string().min(1).max(40).nullable(),
    stepsExecuted: z.number().int().min(0).max(1_000_000),
    retriesUsed: z.number().int().min(0).max(1_000_000),
    tabsCreated: z.number().int().min(0).max(1_000_000),
    sourcesCollected: z.number().int().min(0).max(1_000_000),
    limits: workflowLimitsSchema,
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.outcome === null && value.finishedAt !== null) {
      ctx.addIssue({
        code: "custom",
        message: "An unfinished run cannot have finishedAt.",
      });
    }
    if (value.outcome !== null && value.finishedAt === null) {
      ctx.addIssue({
        code: "custom",
        message: "A finished run needs finishedAt.",
      });
    }
  });

export type WorkflowRunOutcome = z.infer<typeof workflowRunOutcomeSchema>;
export type WorkflowRunState = z.infer<typeof workflowRunStateSchema>;

export const workflowResultReferenceInputSchema = z.object({
  kind: z.enum(["space", "research", "session"]),
  id: z.string().min(1).max(200).refine(
    (value) => !/[\u0000-\u001f\u007f]/.test(value) && !/^[a-z][a-z0-9+.-]*:\/\//i.test(value),
    "must be an opaque identifier, not a URL or control string"
  ),
}).strict();

export const workflowStepInputSchema = z.object({
  id: z.string().min(1).max(48).regex(/^[a-z0-9][a-z0-9._-]*$/i),
  tool: workflowToolSchema,
  dependsOn: z.array(z.string().min(1).max(48)).max(WORKFLOW_MAX_DEPENDENCIES),
  status: workflowStepStatusSchema,
  resultReference: workflowResultReferenceInputSchema.optional(),
  failureCode: z.string().max(60).optional(),
  resolution: z.enum([
    "observed_completed",
    "observed_not_applied",
    "operator_reviewed",
  ]).optional(),
  maxRetries: z
    .number()
    .int()
    .min(0)
    .max(WORKFLOW_LIMIT_CEILINGS.maxRetriesPerStep)
    .optional(),
  attempts: z.number().int().min(0).max(WORKFLOW_MAX_ATTEMPTS).optional(),
  outputs: workflowOutputSchema.optional(),
}).strict();

export const workflowSaveInputSchema = z.object({
  workflowId: z.string().uuid().optional(),
  expectedRevision: z.number().int().min(1).max(1_000_000).optional(),
  name: z.string().min(1).max(80),
  objective: z.string().min(1).max(1_000),
  checkpointState: workflowCheckpointStateSchema,
  spaceId: z.string().max(200).optional(),
  spaceName: z.string().max(64).optional(),
  researchProjectId: z.string().uuid().optional(),
  sessionName: z.string().max(64).optional(),
  limits: workflowLimitsInputSchema.optional(),
  run: workflowRunStateSchema.optional(),
  steps: z.array(workflowStepInputSchema).min(1).max(WORKFLOW_MAX_STEPS),
}).strict();

/** Public checkpoint edits cannot author executor-owned run accounting. */
export const workflowAgentSaveInputSchema = workflowSaveInputSchema.omit({ run: true });

export type WorkflowSaveInput = z.infer<typeof workflowSaveInputSchema>;
export type WorkflowStepStatus = z.infer<typeof workflowStepStatusSchema>;
export type WorkflowTool = z.infer<typeof workflowToolSchema>;

export type WorkflowResultReference = z.infer<
  typeof workflowResultReferenceInputSchema
>;

export type WorkflowStep = {
  id: string;
  tool: WorkflowTool;
  dependsOn: string[];
  status: WorkflowStepStatus;
  statusProvenance: "agent_reported";
  resultReference: WorkflowResultReference | null;
  failureCode: string | null;
  resolution:
    | "observed_completed"
    | "observed_not_applied"
    | "operator_reviewed"
    | null;
  /** Additional attempts the workflow definition allows for this step. */
  maxRetries: number;
  /** Attempts already started, persisted so resume cannot reset the budget. */
  attempts: number;
  /** Bounded, projected result used by dependent steps. Never page data. */
  outputs: WorkflowOutput | null;
  startedAt: string | null;
  completedAt: string | null;
};

export type WorkflowStatus =
  | "planned"
  | "in_progress"
  | "recovery_required"
  | "partial"
  | "cancelled"
  | "completed"
  | "paused"
  | "blocked";

export type WorkflowRecord = {
  id: string;
  revision: number;
  name: string;
  objective: string;
  checkpointState: "active" | "cancelled";
  status: WorkflowStatus;
  statusProvenance: "agent_reported";
  recoveryRequired: boolean;
  interruptedStepIds: string[];
  spaceId: string | null;
  spaceName: string | null;
  researchProjectId: string | null;
  sessionName: string | null;
  limits: WorkflowLimits;
  run: WorkflowRunState | null;
  createdAt: string;
  updatedAt: string;
  steps: WorkflowStep[];
};

export type WorkflowSummary = {
  id: string;
  revision: number;
  name: string;
  objective: string;
  status: WorkflowStatus;
  updatedAt: string;
  completedSteps: number;
  totalSteps: number;
  recoveryRequired: boolean;
  runOutcome: WorkflowRunOutcome | null;
  stopReason: string | null;
};

export type PreparedWorkflowSave = {
  input: WorkflowSaveInput;
  orderedStepIds: string[];
};

function sameLimits(left: WorkflowLimits, right: WorkflowLimits): boolean {
  return (Object.keys(left) as Array<keyof WorkflowLimits>).every(
    (key) => left[key] === right[key]
  );
}

/** A run may tighten the workflow's bounds but never widen them. */
function limitsWithin(run: WorkflowLimits, workflow: WorkflowLimits): boolean {
  return (Object.keys(run) as Array<keyof WorkflowLimits>).every(
    (key) => run[key] <= workflow[key]
  );
}

export function prepareWorkflowSave(input: WorkflowSaveInput): PreparedWorkflowSave {
  const parsed = workflowSaveInputSchema.safeParse(input);
  if (!parsed.success) {
    throw new Error(
      `Invalid workflow checkpoint: ${parsed.error.issues[0]?.message ?? "invalid input"}`
    );
  }
  const value = parsed.data;
  const limits = resolveWorkflowLimits(value.limits ?? null);
  if (value.workflowId === undefined && value.expectedRevision !== undefined) {
    throw new Error("expectedRevision is only valid when updating a workflow.");
  }
  if (value.workflowId !== undefined && value.expectedRevision === undefined) {
    throw new Error("Updating a workflow requires expectedRevision from the latest read.");
  }
  if (value.checkpointState === "cancelled" && value.steps.some((step) => step.status === "running")) {
    throw new Error("A cancelled workflow cannot contain a running step; record its outcome as unknown first.");
  }
  if (value.steps.length > limits.maxSteps) {
    throw new Error(`This workflow allows at most ${limits.maxSteps} steps.`);
  }
  if (value.workflowId === undefined && value.steps.some((step) =>
    step.status !== "pending" ||
    step.resolution !== undefined ||
    step.failureCode !== undefined ||
    step.outputs !== undefined ||
    (step.attempts ?? 0) !== 0
  )) {
    throw new Error("A new workflow must start with pending steps and no outcome metadata.");
  }
  if (value.run !== undefined && !limitsWithin(value.run.limits, limits)) {
    throw new Error("Run limits cannot exceed the workflow limits.");
  }
  const stepById = new Map<string, WorkflowSaveInput["steps"][number]>();
  for (const step of value.steps) {
    const maxRetries = step.maxRetries ?? 0;
    const attempts = step.attempts ?? 0;
    // One extra attempt beyond the retry budget is allowed when the step was
    // proven `observed_not_applied`: that dispatch never reached its mutation,
    // so a resumed run may spend it once without resetting the retry budget.
    const maxAttempts = maxRetries + 2;
    if (attempts > maxAttempts) {
      throw new Error(
        `Step ${step.id} recorded ${attempts} attempts but allows ${maxAttempts}.`
      );
    }
    if (step.failureCode !== undefined && step.status !== "failed") {
      throw new Error(`Step ${step.id} can carry failureCode only when failed.`);
    }
    if (step.resultReference !== undefined && step.status !== "completed") {
      throw new Error(`Step ${step.id} can carry a result reference only when completed.`);
    }
    if (step.outputs !== undefined && !["completed", "unknown"].includes(step.status)) {
      throw new Error(`Step ${step.id} can carry outputs only when completed or unresolved.`);
    }
    if (step.outputs !== undefined) {
      assertWorkflowOutput(step.outputs, workflowOutputKeys(step.tool));
    }
    if (stepById.has(step.id)) throw new Error(`Duplicate workflow step id: ${step.id}`);
    stepById.set(step.id, step);
    if (new Set(step.dependsOn).size !== step.dependsOn.length) {
      throw new Error(`Workflow step ${step.id} repeats a dependency.`);
    }
    if (step.dependsOn.includes(step.id)) {
      throw new Error(`Workflow step ${step.id} cannot depend on itself.`);
    }
  }
  for (const step of value.steps) {
    for (const dependency of step.dependsOn) {
      if (!stepById.has(dependency)) {
        throw new Error(`Workflow step ${step.id} has an unknown dependency: ${dependency}`);
      }
    }
  }
  for (const step of value.steps) {
    if (step.status === "running" || step.status === "completed") {
      const unfinished = step.dependsOn.filter((id) => {
        const dependency = stepById.get(id);
        return dependency?.status !== "completed" && dependency?.status !== "skipped";
      });
      if (unfinished.length > 0) {
        throw new Error(`Workflow step ${step.id} cannot run before dependencies complete: ${unfinished.join(", ")}`);
      }
    }
    if (step.resolution === "observed_completed" && step.status !== "completed") {
      throw new Error(`Step ${step.id} must be completed for resolution observed_completed.`);
    }
    if (step.resolution === "observed_not_applied" && step.status !== "pending") {
      throw new Error(`Step ${step.id} must be pending for resolution observed_not_applied.`);
    }
    if (step.resolution === "operator_reviewed" &&
        !["completed", "failed", "skipped"].includes(step.status)) {
      throw new Error(`Step ${step.id} needs a resolved final status for operator_reviewed.`);
    }
  }
  const orderedStepIds = topologicalOrder(value.steps);
  return {
    input: {
      ...value,
      limits,
    },
    orderedStepIds,
  };
}

function topologicalOrder(steps: WorkflowSaveInput["steps"]): string[] {
  const byId = new Map(steps.map((step) => [step.id, step]));
  const visiting = new Set<string>();
  const visited = new Set<string>();
  const ordered: string[] = [];
  const visit = (id: string): void => {
    if (visiting.has(id)) throw new Error("Workflow dependencies must be acyclic.");
    if (visited.has(id)) return;
    visiting.add(id);
    for (const dependency of byId.get(id)?.dependsOn ?? []) visit(dependency);
    visiting.delete(id);
    visited.add(id);
    ordered.push(id);
  };
  for (const step of steps) visit(step.id);
  return ordered;
}

const workflowStepSchema = z.object({
  id: z.string(),
  tool: workflowToolSchema,
  dependsOn: z.array(z.string()),
  status: workflowStepStatusSchema,
  statusProvenance: z.literal("agent_reported"),
  resultReference: workflowResultReferenceInputSchema.nullable(),
  failureCode: z.string().nullable(),
  resolution: z.enum([
    "observed_completed",
    "observed_not_applied",
    "operator_reviewed",
  ]).nullable(),
  maxRetries: z.number().int().min(0).optional(),
  attempts: z.number().int().min(0).optional(),
  outputs: workflowOutputSchema.nullable().optional(),
  startedAt: z.string().nullable(),
  completedAt: z.string().nullable(),
});

const workflowFileRecordSchema = z.object({
  id: z.string().uuid(),
  revision: z.number().int().min(1),
  name: z.string().min(1).max(80),
  objective: z.string().min(1).max(1_000),
  checkpointState: workflowCheckpointStateSchema,
  spaceId: z.string().max(200).nullable(),
  spaceName: z.string().max(64).nullable(),
  researchProjectId: z.string().uuid().nullable(),
  sessionName: z.string().max(64).nullable(),
  limits: workflowLimitsSchema.optional(),
  run: workflowRunStateSchema.nullable().optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
  steps: z.array(workflowStepSchema).max(WORKFLOW_MAX_STEPS),
});

const workflowFileSchema = z.object({
  version: z.literal(1),
  workflows: z.array(workflowFileRecordSchema).max(WORKFLOW_MAX_ITEMS),
});

type WorkflowFileRecord = z.infer<typeof workflowFileRecordSchema>;
type NormalizedWorkflowRecord = WorkflowFileRecord & {
  limits: WorkflowLimits;
  run: WorkflowRunState | null;
  steps: Array<
    WorkflowFileRecord["steps"][number] & {
      maxRetries: number;
      attempts: number;
      outputs: WorkflowOutput | null;
    }
  >;
};

function normalizeRecord(record: WorkflowFileRecord): NormalizedWorkflowRecord {
  return {
    ...record,
    limits: resolveWorkflowLimits(record.limits ?? null),
    run: record.run ?? null,
    steps: record.steps.map((step) => ({
      ...step,
      maxRetries: step.maxRetries ?? 0,
      attempts: step.attempts ?? 0,
      outputs: step.outputs ?? null,
    })),
  };
}

export class WorkflowStore {
  readonly path: string;

  constructor(dir: string) {
    this.path = join(dir, "workflows.json");
  }

  list(limit = WORKFLOW_MAX_ITEMS): WorkflowSummary[] {
    return this.#read().workflows
      .map(toPublicWorkflow)
      .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))
      .slice(0, limit)
      .map(workflowSummary);
  }

  get(id: string): WorkflowRecord | null {
    const workflow = this.#read().workflows.find((entry) => entry.id === id);
    return workflow ? toPublicWorkflow(workflow) : null;
  }

  save(draft: PreparedWorkflowSave): WorkflowRecord {
    const file = this.#read();
    const existing = draft.input.workflowId
      ? file.workflows.find((workflow) => workflow.id === draft.input.workflowId)
      : undefined;
    if (draft.input.workflowId && !existing) {
      throw new Error("The requested workflow was not found.");
    }
    if (existing && draft.input.expectedRevision !== existing.revision) {
      throw new Error("Workflow revision changed; read the latest checkpoint before updating it.");
    }
    if (!existing && draft.input.expectedRevision !== undefined) {
      throw new Error("expectedRevision is only valid when updating a workflow.");
    }
    const named = file.workflows.find(
      (workflow) => workflow.name.toLowerCase() === draft.input.name.trim().toLowerCase()
    );
    if (named && named.id !== existing?.id) {
      throw new Error("A workflow with this name already exists; read it and use its id to update it.");
    }
    if (!existing && file.workflows.length >= WORKFLOW_MAX_ITEMS) {
      throw new Error(`The workflow store holds at most ${WORKFLOW_MAX_ITEMS} workflows.`);
    }
    assertCompatibleRevision(existing, draft.input);

    const now = new Date().toISOString();
    const priorSteps = new Map(existing?.steps.map((step) => [step.id, step]) ?? []);
    const steps: NormalizedWorkflowRecord["steps"] = draft.input.steps.map((step) => {
      const prior = priorSteps.get(step.id);
      const startedAt = prior?.startedAt ??
        (step.status === "running" || step.status === "completed" ? now : null);
      const completedAt = prior?.completedAt ??
        (step.status === "completed" ? now : null);
      return {
        id: step.id,
        tool: step.tool,
        dependsOn: [...step.dependsOn],
        status: step.status,
        statusProvenance: "agent_reported",
        resultReference: step.resultReference ?? null,
        failureCode: step.failureCode ?? null,
        resolution: step.resolution ?? null,
        maxRetries: step.maxRetries ?? prior?.maxRetries ?? 0,
        attempts: step.attempts ?? prior?.attempts ?? 0,
        outputs: step.outputs ?? prior?.outputs ?? null,
        startedAt,
        completedAt,
      };
    });
    const workflow: NormalizedWorkflowRecord = {
      id: existing?.id ?? randomUUID(),
      revision: (existing?.revision ?? 0) + 1,
      name: draft.input.name.trim(),
      objective: draft.input.objective.trim(),
      checkpointState: draft.input.checkpointState,
      spaceId: draft.input.spaceId?.trim() || null,
      spaceName: draft.input.spaceName?.trim() || null,
      researchProjectId: draft.input.researchProjectId ?? null,
      sessionName: draft.input.sessionName?.trim() || null,
      limits: resolveWorkflowLimits(draft.input.limits ?? existing?.limits ?? null),
      run: draft.input.run ?? existing?.run ?? null,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
      steps,
    };
    // Measured against the exact pretty-printed form written to disk (the same
    // `null, 2` indentation `#write` uses), so a checkpoint that fits here also
    // fits the persisted file instead of silently expanding past the limit.
    const serialized = `${JSON.stringify({ version: 1, workflows: [workflow] }, null, 2)}\n`;
    if (Buffer.byteLength(serialized, "utf8") > workflow.limits.maxCheckpointBytes) {
      throw new Error(
        `This workflow checkpoint would exceed ${workflow.limits.maxCheckpointBytes} bytes.`
      );
    }
    const workflows = existing
      ? file.workflows.map((entry) => entry.id === existing.id ? workflow : entry)
      : [...file.workflows, workflow];
    this.#write(workflows);
    return toPublicWorkflow(workflow);
  }

  #read(): { workflows: NormalizedWorkflowRecord[] } {
    if (!lstatIfExists(this.path)) return { workflows: [] };
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileTextBounded(this.path, WORKFLOW_MAX_BYTES));
    } catch (error) {
      throw new Error(`Could not read the workflow store: ${(error as Error).message}`);
    }
    const result = workflowFileSchema.safeParse(parsed);
    if (!result.success) throw new Error("Could not read the workflow store: invalid file structure.");
    const ids = new Set<string>();
    const names = new Set<string>();
    const workflows: NormalizedWorkflowRecord[] = [];
    for (const raw of result.data.workflows) {
      const workflow = normalizeRecord(raw);
      if (ids.has(workflow.id) || names.has(workflow.name.toLowerCase())) {
        throw new Error("Could not read the workflow store: duplicate workflow identity.");
      }
      ids.add(workflow.id);
      names.add(workflow.name.toLowerCase());
      prepareWorkflowSave(workflowToInput(workflow));
      workflows.push(workflow);
    }
    return { workflows };
  }

  #write(workflows: NormalizedWorkflowRecord[]): void {
    const text = `${JSON.stringify(workflowFileSchema.parse({ version: 1, workflows }), null, 2)}\n`;
    if (Buffer.byteLength(text, "utf8") > WORKFLOW_MAX_BYTES) {
      throw new Error(`The workflow store would exceed ${WORKFLOW_MAX_BYTES} bytes.`);
    }
    atomicWritePrivate(this.path, text);
  }
}

/**
 * Rebuilds a full save input from a public record so an executor can checkpoint
 * a single status transition. It carries only fields the ledger persists and
 * re-validates them through `workflowSaveInputSchema`.
 */
export function workflowSaveInputFromRecord(record: WorkflowRecord): WorkflowSaveInput {
  return workflowSaveInputSchema.parse({
    workflowId: record.id,
    expectedRevision: record.revision,
    name: record.name,
    objective: record.objective,
    checkpointState: record.checkpointState,
    ...(record.spaceId !== null ? { spaceId: record.spaceId } : {}),
    ...(record.spaceName !== null ? { spaceName: record.spaceName } : {}),
    ...(record.researchProjectId !== null ? { researchProjectId: record.researchProjectId } : {}),
    ...(record.sessionName !== null ? { sessionName: record.sessionName } : {}),
    limits: record.limits,
    ...(record.run !== null ? { run: record.run } : {}),
    steps: record.steps.map((step) => ({
      id: step.id,
      tool: step.tool,
      dependsOn: [...step.dependsOn],
      status: step.status,
      ...(step.resultReference !== null ? { resultReference: step.resultReference } : {}),
      ...(step.failureCode !== null ? { failureCode: step.failureCode } : {}),
      ...(step.resolution !== null ? { resolution: step.resolution } : {}),
      maxRetries: step.maxRetries,
      attempts: step.attempts,
      ...(step.outputs !== null ? { outputs: step.outputs } : {}),
    })),
  });
}

function workflowToInput(workflow: NormalizedWorkflowRecord): WorkflowSaveInput {
  return workflowSaveInputSchema.parse({
    workflowId: workflow.id,
    expectedRevision: workflow.revision,
    name: workflow.name,
    objective: workflow.objective,
    checkpointState: workflow.checkpointState,
    spaceId: workflow.spaceId ?? undefined,
    spaceName: workflow.spaceName ?? undefined,
    researchProjectId: workflow.researchProjectId ?? undefined,
    sessionName: workflow.sessionName ?? undefined,
    limits: workflow.limits,
    run: workflow.run ?? undefined,
    steps: workflow.steps.map((step) => ({
      id: step.id,
      tool: step.tool,
      dependsOn: step.dependsOn,
      status: step.status,
      resultReference: step.resultReference ?? undefined,
      failureCode: step.failureCode ?? undefined,
      resolution: step.resolution ?? undefined,
      maxRetries: step.maxRetries,
      attempts: step.attempts,
      outputs: step.outputs ?? undefined,
    })),
  });
}

function assertCompatibleRevision(
  existing: NormalizedWorkflowRecord | undefined,
  input: WorkflowSaveInput
): void {
  if (!existing) return;
  if (input.limits !== undefined &&
      !sameLimits(resolveWorkflowLimits(input.limits), existing.limits)) {
    throw new Error("Workflow limits are fixed when the workflow is created.");
  }
  if (existing.run && input.run) {
    const counters: Array<keyof Pick<
      WorkflowRunState,
      "retriesUsed" | "tabsCreated" | "sourcesCollected"
    >> = ["retriesUsed", "tabsCreated", "sourcesCollected"];
    if (counters.some((key) => input.run![key] < existing.run![key])) {
      throw new Error("Workflow run resource counters cannot decrease.");
    }
  }
  if (existing.checkpointState === "cancelled" && input.checkpointState === "active" &&
      input.steps.some((step) => step.status === "running" || step.status === "unknown")) {
    throw new Error("Resolve every uncertain step before resuming a cancelled workflow.");
  }
  const nextById = new Map(input.steps.map((step) => [step.id, step]));
  for (const prior of existing.steps) {
    const next = nextById.get(prior.id);
    if (!next) throw new Error(`Workflow step ${prior.id} cannot be removed from a checkpoint.`);
    if (next.tool !== prior.tool ||
        [...next.dependsOn].sort().join("\0") !== [...prior.dependsOn].sort().join("\0")) {
      throw new Error(`Workflow step ${prior.id} operation and dependencies are immutable.`);
    }
    if ((next.maxRetries ?? 0) !== prior.maxRetries) {
      throw new Error(`Workflow step ${prior.id} retry budget is immutable.`);
    }
    if ((next.attempts ?? 0) < prior.attempts) {
      throw new Error(`Workflow step ${prior.id} attempts cannot decrease.`);
    }
    if (["completed", "failed", "skipped"].includes(prior.status) &&
        next.status !== prior.status) {
      throw new Error(`Terminal workflow step ${prior.id} cannot be replayed or reset.`);
    }
    if (prior.status === "completed" && next.outputs !== undefined &&
        JSON.stringify(next.outputs) !== JSON.stringify(prior.outputs)) {
      throw new Error(`Completed workflow step ${prior.id} outputs are immutable.`);
    }
    if (prior.status === "pending" && next.status === "unknown") {
      throw new Error(`Pending step ${prior.id} cannot be marked unknown before it was running.`);
    }
    if (prior.status === "running" && next.status !== "running" &&
        next.status !== "unknown") {
      const verifiedSettled =
        (next.status === "completed" && next.resolution === "observed_completed") ||
        (next.status === "pending" && next.resolution === "observed_not_applied") ||
        (["failed", "skipped"].includes(next.status) && next.resolution === "operator_reviewed");
      if (!verifiedSettled) {
        throw new Error(`Running step ${prior.id} needs an observed settlement or must be checkpointed as unknown.`);
      }
    }
    if (prior.status === "unknown" && next.status !== "unknown" && !next.resolution) {
      throw new Error(`Unknown step ${prior.id} needs an explicit resolution before it can continue.`);
    }
    if (prior.status === "unknown" && next.status !== "unknown" &&
        next.resolution === "observed_not_applied" && next.status !== "pending") {
      throw new Error(`Step ${prior.id} must return to pending after observed_not_applied.`);
    }
    if (prior.status === "unknown" && next.status === "completed" &&
        next.resolution !== "observed_completed" && next.resolution !== "operator_reviewed") {
      throw new Error(`Step ${prior.id} needs an observed_completed or operator_reviewed resolution.`);
    }
  }
}

function toPublicWorkflow(workflow: NormalizedWorkflowRecord): WorkflowRecord {
  const interruptedStepIds = workflow.steps
    .filter((step) => step.status === "running" || step.status === "unknown")
    .map((step) => step.id);
  const recoveryRequired = interruptedStepIds.length > 0;
  const allTerminal = workflow.steps.every((step) =>
    ["completed", "failed", "skipped"].includes(step.status)
  );
  const status: WorkflowStatus = workflow.checkpointState === "cancelled"
    ? "cancelled"
    : recoveryRequired
      ? "recovery_required"
      : workflow.run?.outcome === "paused"
        ? "paused"
        : workflow.run?.outcome === "blocked"
          ? "blocked"
          : workflow.steps.every((step) => step.status === "completed" || step.status === "skipped")
            ? "completed"
            : allTerminal
              ? "partial"
              : workflow.steps.some((step) => step.status === "completed")
                ? "in_progress"
                : "planned";
  return {
    ...workflow,
    status,
    statusProvenance: "agent_reported",
    recoveryRequired,
    interruptedStepIds,
  };
}

export function workflowSummary(workflow: WorkflowRecord): WorkflowSummary {
  return {
    id: workflow.id,
    revision: workflow.revision,
    name: workflow.name,
    objective: workflow.objective,
    status: workflow.status,
    updatedAt: workflow.updatedAt,
    completedSteps: workflow.steps.filter((step) => step.status === "completed").length,
    totalSteps: workflow.steps.length,
    recoveryRequired: workflow.recoveryRequired,
    runOutcome: workflow.run?.outcome ?? null,
    stopReason: workflow.run?.stopReason ?? null,
  };
}
