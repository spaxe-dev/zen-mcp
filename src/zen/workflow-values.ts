import { z } from "zod";

/**
 * Values a workflow may persist as a projected step result.
 *
 * The shape is deliberately small: strings, finite numbers, booleans, null and
 * arrays of those. There is no object nesting, so page text, quotations,
 * credentials and arbitrary tool arguments cannot be smuggled into a
 * checkpoint through an "output" field.
 */
export type WorkflowOutputValue =
  | string
  | number
  | boolean
  | null
  | WorkflowOutputValue[];

export type WorkflowOutput = Record<string, WorkflowOutputValue>;

export const WORKFLOW_MAX_OUTPUT_BYTES = 4 * 1024;
export const WORKFLOW_MAX_OUTPUT_KEYS = 12;
export const WORKFLOW_MAX_OUTPUT_ARRAY = 100;
export const WORKFLOW_MAX_OUTPUT_STRING = 200;

/**
 * The only keys a projected result may store for each allowlisted tool.
 * Keeping this explicit means a change to a tool's result cannot silently
 * widen a durable checkpoint.
 */
export const WORKFLOW_OUTPUT_KEYS: Record<string, readonly string[]> = {
  zen_status: ["windowId", "tabCount", "spaceCount", "folderCount"],
  zen_spaces_list: ["spaceCount", "activeSpaceId"],
  zen_space_create: ["spaceId", "spaceName", "created"],
  zen_tabs_list: ["tabCount"],
  zen_tabs_open: ["spaceId", "tabIds", "tabCount"],
  zen_read_pages: ["tabIds", "pagesRead", "pagesFailed"],
  zen_folder_create: ["folderId", "created", "tabCount"],
  zen_tabs_group: ["spaceId", "foldersCreated", "groupedTabs"],
  zen_show_evidence_batch: [
    "total",
    "verified",
    "failed",
    "openedTabs",
    "reusedTabs",
  ],
  zen_research_projects: [
    "projectId",
    "revision",
    "sourceCount",
    "claimCount",
    "projectCount",
  ],
  zen_research_save: [
    "projectId",
    "revision",
    "sourceCount",
    "claimCount",
    "verifiedQuotes",
    "unverifiedQuotes",
  ],
  zen_session_save: ["sessionName", "spaces", "tabs", "essentials"],
};

export function workflowOutputKeys(tool: string): readonly string[] {
  return WORKFLOW_OUTPUT_KEYS[tool] ?? [];
}
export const WORKFLOW_MAX_INPUT_BYTES = 256 * 1024;
export const WORKFLOW_MAX_INPUT_DEPTH = 10;
export const WORKFLOW_MAX_INPUT_NODES = 5_000;
export const WORKFLOW_MAX_REF_SEGMENTS = 6;
export const WORKFLOW_MAX_REFS = 32;

const outputValueSchema: z.ZodType<WorkflowOutputValue> = z.lazy(() =>
  z.union([
    z.string().max(WORKFLOW_MAX_OUTPUT_STRING),
    z.number().finite(),
    z.boolean(),
    z.null(),
    z.array(outputValueSchema).max(WORKFLOW_MAX_OUTPUT_ARRAY),
  ])
);

const unsafeOutputString = (value: string): boolean =>
  /[\u0000-\u001f\u007f]/.test(value) ||
  /^[a-z][a-z0-9+.-]*:/i.test(value);

/**
 * A bounded projected result. The allowed key set is supplied by the caller so
 * this module does not depend on the tool catalogue.
 */
export const workflowOutputSchema = z
  .record(
    z.string().regex(/^[a-z][a-zA-Z0-9]{0,31}$/),
    outputValueSchema
  )
  .superRefine((value, ctx) => {
    const keys = Object.keys(value);
    if (keys.length > WORKFLOW_MAX_OUTPUT_KEYS) {
      ctx.addIssue({
        code: "custom",
        message: `A workflow result may carry at most ${WORKFLOW_MAX_OUTPUT_KEYS} keys.`,
      });
    }
    const walk = (entry: WorkflowOutputValue): void => {
      if (typeof entry === "string") {
        if (unsafeOutputString(entry)) {
          ctx.addIssue({
            code: "custom",
            message: "Workflow results cannot contain URLs or control characters.",
          });
        }
        return;
      }
      if (Array.isArray(entry)) {
        for (const item of entry) walk(item);
      }
    };
    for (const entry of Object.values(value)) walk(entry);
    if (Buffer.byteLength(JSON.stringify(value), "utf8") > WORKFLOW_MAX_OUTPUT_BYTES) {
      ctx.addIssue({
        code: "custom",
        message: `A workflow result may be at most ${WORKFLOW_MAX_OUTPUT_BYTES} bytes.`,
      });
    }
  });

/**
 * Validates a projected result and enforces the per-tool key allowlist. This
 * is intentionally strict: a projection bug must not leak page text or a URL
 * into a durable checkpoint.
 */
export function assertWorkflowOutput(
  output: unknown,
  allowedKeys: readonly string[]
): WorkflowOutput {
  const parsed = workflowOutputSchema.parse(output);
  const allowed = new Set(allowedKeys);
  for (const key of Object.keys(parsed)) {
    if (!allowed.has(key)) {
      throw new Error(`Workflow result key "${key}" is not allowed for this operation.`);
    }
  }
  return parsed;
}

export class WorkflowInputResolutionError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "WorkflowInputResolutionError";
    this.code = code;
  }
}

const DANGEROUS_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function assertBoundedValue(
  value: unknown,
  depth: number,
  state: { nodes: number }
): void {
  state.nodes += 1;
  if (state.nodes > WORKFLOW_MAX_INPUT_NODES) {
    throw new WorkflowInputResolutionError(
      "input_too_large",
      `Workflow inputs may contain at most ${WORKFLOW_MAX_INPUT_NODES} values.`
    );
  }
  if (depth > WORKFLOW_MAX_INPUT_DEPTH) {
    throw new WorkflowInputResolutionError(
      "input_too_deep",
      `Workflow inputs may nest at most ${WORKFLOW_MAX_INPUT_DEPTH} levels.`
    );
  }
  if (value === null || value === undefined) return;
  if (typeof value === "string") {
    if (value.length > 20_000) {
      throw new WorkflowInputResolutionError(
        "input_too_large",
        "A workflow input string may be at most 20,000 characters."
      );
    }
    return;
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new WorkflowInputResolutionError(
        "input_invalid",
        "Workflow inputs cannot contain non-finite numbers."
      );
    }
    return;
  }
  if (typeof value === "boolean") return;
  if (typeof value === "bigint" || typeof value === "function" || typeof value === "symbol") {
    throw new WorkflowInputResolutionError(
      "input_invalid",
      "Workflow inputs must be JSON values."
    );
  }
  if (Array.isArray(value)) {
    for (const entry of value) assertBoundedValue(entry, depth + 1, state);
    return;
  }
  if (typeof value === "object") {
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      if (DANGEROUS_KEYS.has(key)) {
        throw new WorkflowInputResolutionError(
          "input_invalid",
          "Workflow inputs cannot contain prototype keys."
        );
      }
      assertBoundedValue(entry, depth + 1, state);
    }
    return;
  }
  throw new WorkflowInputResolutionError(
    "input_invalid",
    "Workflow inputs must be JSON values."
  );
}

/** Validates size, depth, node count and prototype safety. */
export function assertBoundedWorkflowInput(value: unknown, label = "inputs"): void {
  const state = { nodes: 0 };
  assertBoundedValue(value, 0, state);
  let encoded: string;
  try {
    encoded = JSON.stringify(value) ?? "";
  } catch {
    throw new WorkflowInputResolutionError(
      "input_invalid",
      `${label} must be JSON-serializable.`
    );
  }
  if (Buffer.byteLength(encoded, "utf8") > WORKFLOW_MAX_INPUT_BYTES) {
    throw new WorkflowInputResolutionError(
      "input_too_large",
      `${label} may be at most ${WORKFLOW_MAX_INPUT_BYTES} bytes.`
    );
  }
}

type RefValue = { $ref: string };

function isRef(value: unknown): value is RefValue {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record);
  return keys.length === 1 && keys[0] === "$ref" && typeof record.$ref === "string";
}

/** True when any nested value is a workflow reference. */
export function containsWorkflowRef(value: unknown): boolean {
  if (isRef(value)) return true;
  if (Array.isArray(value)) return value.some(containsWorkflowRef);
  if (value && typeof value === "object") {
    return Object.values(value as Record<string, unknown>).some(containsWorkflowRef);
  }
  return false;
}

export type WorkflowValueStep = {
  id: string;
  status: string;
  dependsOn: readonly string[];
  outputs: WorkflowOutput | null;
};

export type WorkflowValueRecord = {
  steps: readonly WorkflowValueStep[];
};

function dependencyIds(
  stepId: string,
  record: WorkflowValueRecord
): Set<string> {
  const byId = new Map(record.steps.map((step) => [step.id, step]));
  const result = new Set<string>();
  const queue = [...(byId.get(stepId)?.dependsOn ?? [])];
  while (queue.length > 0) {
    const id = queue.shift()!;
    if (result.has(id)) continue;
    result.add(id);
    const dependency = byId.get(id);
    if (dependency) queue.push(...dependency.dependsOn);
  }
  return result;
}

function readPath(value: unknown, path: string, ref: string): unknown {
  if (!path) return value;
  const segments = path.split(".");
  if (
    segments.length === 0 ||
    segments.length > WORKFLOW_MAX_REF_SEGMENTS ||
    segments.some((segment) => segment.length === 0)
  ) {
    throw new WorkflowInputResolutionError(
      "reference_invalid",
      `Workflow reference "${ref}" has an invalid path.`
    );
  }
  let current = value;
  for (const segment of segments) {
    if (Array.isArray(current)) {
      if (!/^\d+$/.test(segment)) {
        throw new WorkflowInputResolutionError(
          "reference_invalid",
          `Workflow reference "${ref}" expects an array index at "${segment}".`
        );
      }
      const index = Number(segment);
      if (index >= current.length) {
        throw new WorkflowInputResolutionError(
          "reference_missing",
          `Workflow reference "${ref}" points past the end of an array.`
        );
      }
      current = current[index];
      continue;
    }
    if (!current || typeof current !== "object") {
      throw new WorkflowInputResolutionError(
        "reference_missing",
        `Workflow reference "${ref}" points into a value that is not an object.`
      );
    }
    const record = current as Record<string, unknown>;
    if (!Object.hasOwn(record, segment)) {
      throw new WorkflowInputResolutionError(
        "reference_missing",
        `Workflow reference "${ref}" has no value at "${segment}".`
      );
    }
    current = record[segment];
  }
  return current;
}

/**
 * Validates every `$ref` token in a step's inputs without resolving it.
 *
 * This is the pre-execution check: a reference must name a transitive
 * dependency, use a bounded path, and stay within the per-step reference
 * budget. Values are resolved later, once the dependency has completed.
 */
export function assertWorkflowInputRefs(
  input: Record<string, unknown>,
  stepId: string,
  record: WorkflowValueRecord
): void {
  assertBoundedWorkflowInput(input, `inputs.${stepId}`);
  const dependencies = dependencyIds(stepId, record);
  let refs = 0;
  const walk = (value: unknown): void => {
    if (isRef(value)) {
      refs += 1;
      if (refs > WORKFLOW_MAX_REFS) {
        throw new WorkflowInputResolutionError(
          "reference_invalid",
          `A workflow step may use at most ${WORKFLOW_MAX_REFS} references.`
        );
      }
      const separator = value.$ref.indexOf(":");
      if (separator <= 0) {
        throw new WorkflowInputResolutionError(
          "reference_invalid",
          `Workflow reference "${value.$ref}" must name a step and an optional path.`
        );
      }
      const targetId = value.$ref.slice(0, separator);
      const path = value.$ref.slice(separator + 1);
      if (!dependencies.has(targetId)) {
        throw new WorkflowInputResolutionError(
          "reference_not_dependency",
          `Workflow step ${stepId} may only reference its own dependencies; "${targetId}" is not one.`
        );
      }
      if (path) {
        const segments = path.split(".");
        if (
          segments.length > WORKFLOW_MAX_REF_SEGMENTS ||
          segments.some((segment) => segment.length === 0)
        ) {
          throw new WorkflowInputResolutionError(
            "reference_invalid",
            `Workflow reference "${value.$ref}" has an invalid path.`
          );
        }
      }
      return;
    }
    if (Array.isArray(value)) {
      for (const entry of value) walk(entry);
      return;
    }
    if (value && typeof value === "object") {
      for (const entry of Object.values(value as Record<string, unknown>)) walk(entry);
    }
  };
  walk(input);
}

function cloneJson(value: unknown): unknown {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

function resolveRef(
  ref: string,
  stepId: string,
  record: WorkflowValueRecord,
  state: { refs: number }
): unknown {
  state.refs += 1;
  if (state.refs > WORKFLOW_MAX_REFS) {
    throw new WorkflowInputResolutionError(
      "reference_invalid",
      `A workflow step may use at most ${WORKFLOW_MAX_REFS} references.`
    );
  }
  const separator = ref.indexOf(":");
  if (separator <= 0) {
    throw new WorkflowInputResolutionError(
      "reference_invalid",
      `Workflow reference "${ref}" must name a step and an optional path.`
    );
  }
  const targetId = ref.slice(0, separator);
  const path = ref.slice(separator + 1);
  if (!dependencyIds(stepId, record).has(targetId)) {
    throw new WorkflowInputResolutionError(
      "reference_not_dependency",
      `Workflow step ${stepId} may only reference its own dependencies; "${targetId}" is not one.`
    );
  }
  const target = record.steps.find((step) => step.id === targetId);
  if (!target) {
    throw new WorkflowInputResolutionError(
      "reference_missing",
      `Workflow reference "${ref}" names an unknown step.`
    );
  }
  if (target.status !== "completed") {
    throw new WorkflowInputResolutionError(
      "reference_not_ready",
      `Workflow reference "${ref}" requires step ${targetId} to be completed.`
    );
  }
  if (!target.outputs) {
    throw new WorkflowInputResolutionError(
      "reference_missing",
      `Workflow step ${targetId} has no stored result to reference.`
    );
  }
  return cloneJson(readPath(target.outputs, path, ref));
}

function resolveValue(
  value: unknown,
  stepId: string,
  record: WorkflowValueRecord,
  state: { refs: number }
): unknown {
  if (isRef(value)) {
    return resolveValue(resolveRef(value.$ref, stepId, record, state), stepId, record, state);
  }
  if (Array.isArray(value)) {
    return value.map((entry) => resolveValue(entry, stepId, record, state));
  }
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      out[key] = resolveValue(entry, stepId, record, state);
    }
    return out;
  }
  return value;
}

/**
 * Resolves `{ "$ref": "stepId:path" }` tokens in one step's inputs.
 *
 * References may only name a transitive dependency that is completed and has a
 * stored projected result. This prevents cross-workflow or forward references
 * and makes the data flow explicit in the dependency graph.
 */
export function resolveWorkflowInput(
  input: Record<string, unknown>,
  stepId: string,
  record: WorkflowValueRecord
): Record<string, unknown> {
  assertBoundedWorkflowInput(input, `inputs.${stepId}`);
  const resolved = resolveValue(input, stepId, record, { refs: 0 });
  if (!resolved || typeof resolved !== "object" || Array.isArray(resolved)) {
    throw new WorkflowInputResolutionError(
      "input_invalid",
      "Workflow step inputs must resolve to an object."
    );
  }
  assertBoundedWorkflowInput(resolved, `inputs.${stepId}`);
  return resolved as Record<string, unknown>;
}
