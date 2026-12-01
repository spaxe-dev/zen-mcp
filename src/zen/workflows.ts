import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { atomicWritePrivate, readFileTextBounded } from "../utils/safe-file.js";

export const WORKFLOW_MAX_ITEMS = 50;
export const WORKFLOW_MAX_STEPS = 30;
export const WORKFLOW_MAX_DEPENDENCIES = 10;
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
  steps: z.array(workflowStepInputSchema).min(1).max(WORKFLOW_MAX_STEPS),
}).strict();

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
  startedAt: string | null;
  completedAt: string | null;
};

export type WorkflowStatus =
  | "planned"
  | "in_progress"
  | "recovery_required"
  | "partial"
  | "cancelled"
  | "completed";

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
};

export type PreparedWorkflowSave = {
  input: WorkflowSaveInput;
  orderedStepIds: string[];
};

export function prepareWorkflowSave(input: WorkflowSaveInput): PreparedWorkflowSave {
  const parsed = workflowSaveInputSchema.safeParse(input);
  if (!parsed.success) {
    throw new Error(
      `Invalid workflow checkpoint: ${parsed.error.issues[0]?.message ?? "invalid input"}`
    );
  }
  const value = parsed.data;
  if (value.workflowId === undefined && value.expectedRevision !== undefined) {
    throw new Error("expectedRevision is only valid when updating a workflow.");
  }
  if (value.workflowId !== undefined && value.expectedRevision === undefined) {
    throw new Error("Updating a workflow requires expectedRevision from the latest read.");
  }
  if (value.checkpointState === "cancelled" && value.steps.some((step) => step.status === "running")) {
    throw new Error("A cancelled workflow cannot contain a running step; record its outcome as unknown first.");
  }
  if (value.workflowId === undefined && value.steps.some((step) =>
    step.status !== "pending" || step.resolution !== undefined || step.failureCode !== undefined
  )) {
    throw new Error("A new workflow must start with pending steps and no outcome metadata.");
  }
  const stepById = new Map<string, WorkflowSaveInput["steps"][number]>();
  for (const step of value.steps) {
    if (step.failureCode !== undefined && step.status !== "failed") {
      throw new Error(`Step ${step.id} can carry failureCode only when failed.`);
    }
    if (step.resultReference !== undefined && step.status !== "completed") {
      throw new Error(`Step ${step.id} can carry a result reference only when completed.`);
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
  return { input: value, orderedStepIds };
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
  createdAt: z.string(),
  updatedAt: z.string(),
  steps: z.array(workflowStepSchema).max(WORKFLOW_MAX_STEPS),
});

const workflowFileSchema = z.object({
  version: z.literal(1),
  workflows: z.array(workflowFileRecordSchema).max(WORKFLOW_MAX_ITEMS),
});

type WorkflowFileRecord = z.infer<typeof workflowFileRecordSchema>;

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
    const steps: WorkflowFileRecord["steps"] = draft.input.steps.map((step) => {
      const prior = priorSteps.get(step.id);
      const startedAt = prior?.startedAt ?? (step.status === "running" || step.status === "completed" ? now : null);
      const completedAt = prior?.completedAt ?? (step.status === "completed" ? now : null);
      return {
        id: step.id,
        tool: step.tool,
        dependsOn: [...step.dependsOn],
        status: step.status,
        statusProvenance: "agent_reported",
        resultReference: step.resultReference ?? null,
        failureCode: step.failureCode ?? null,
        resolution: step.resolution ?? null,
        startedAt,
        completedAt,
      };
    });
    const workflow: WorkflowFileRecord = {
      id: existing?.id ?? randomUUID(),
      revision: (existing?.revision ?? 0) + 1,
      name: draft.input.name.trim(),
      objective: draft.input.objective.trim(),
      checkpointState: draft.input.checkpointState,
      spaceId: draft.input.spaceId?.trim() || null,
      spaceName: draft.input.spaceName?.trim() || null,
      researchProjectId: draft.input.researchProjectId ?? null,
      sessionName: draft.input.sessionName?.trim() || null,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
      steps,
    };
    const workflows = existing
      ? file.workflows.map((entry) => entry.id === existing.id ? workflow : entry)
      : [...file.workflows, workflow];
    this.#write(workflows);
    return toPublicWorkflow(workflow);
  }

  #read(): { workflows: WorkflowFileRecord[] } {
    if (!existsSync(this.path)) return { workflows: [] };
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
    for (const workflow of result.data.workflows) {
      if (ids.has(workflow.id) || names.has(workflow.name.toLowerCase())) {
        throw new Error("Could not read the workflow store: duplicate workflow identity.");
      }
      ids.add(workflow.id);
      names.add(workflow.name.toLowerCase());
      prepareWorkflowSave(workflowToInput(workflow));
    }
    return { workflows: result.data.workflows };
  }

  #write(workflows: WorkflowFileRecord[]): void {
    const text = `${JSON.stringify(workflowFileSchema.parse({ version: 1, workflows }), null, 2)}\n`;
    if (Buffer.byteLength(text, "utf8") > WORKFLOW_MAX_BYTES) {
      throw new Error(`The workflow store would exceed ${WORKFLOW_MAX_BYTES} bytes.`);
    }
    atomicWritePrivate(this.path, text);
  }
}

function workflowToInput(workflow: WorkflowFileRecord): WorkflowSaveInput {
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
    steps: workflow.steps.map((step) => ({
      id: step.id,
      tool: step.tool,
      dependsOn: step.dependsOn,
      status: step.status,
      resultReference: step.resultReference ?? undefined,
      failureCode: step.failureCode ?? undefined,
      resolution: step.resolution ?? undefined,
    })),
  });
}

function assertCompatibleRevision(
  existing: WorkflowFileRecord | undefined,
  input: WorkflowSaveInput
): void {
  if (!existing) return;
  if (existing.checkpointState === "cancelled" && input.checkpointState === "active" &&
      existing.steps.some((step) => step.status === "running" || step.status === "unknown")) {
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
    if (["completed", "failed", "skipped"].includes(prior.status) &&
        next.status !== prior.status) {
      throw new Error(`Terminal workflow step ${prior.id} cannot be replayed or reset.`);
    }
    if (prior.status === "pending" && next.status === "unknown") {
      throw new Error(`Pending step ${prior.id} cannot be marked unknown before it was running.`);
    }
    if (prior.status === "running" && next.status !== "running" &&
        next.status !== "unknown") {
      const verifiedSettled =
        (next.status === "completed" && next.resolution === "observed_completed") ||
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

function toPublicWorkflow(workflow: WorkflowFileRecord): WorkflowRecord {
  const interruptedStepIds = workflow.steps
    .filter((step) => step.status === "running" || step.status === "unknown")
    .map((step) => step.id);
  const recoveryRequired = workflow.checkpointState === "active" && interruptedStepIds.length > 0;
  const allTerminal = workflow.steps.every((step) =>
    ["completed", "failed", "skipped"].includes(step.status)
  );
  const status: WorkflowStatus = workflow.checkpointState === "cancelled"
    ? "cancelled"
    : recoveryRequired
      ? "recovery_required"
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
  };
}
