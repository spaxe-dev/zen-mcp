import { z } from "zod";

/**
 * Server-side bounds for one workflow and for each run of it.
 *
 * The defaults are conservative. A workflow may request lower values, and a
 * run may lower them again, but neither can exceed the ceilings here. The
 * executor clamps a second time so a hand-edited store cannot widen a bound.
 */
export type WorkflowLimits = {
  /** Steps in the workflow. */
  maxSteps: number;
  /** Steps invoked at once. */
  maxConcurrency: number;
  /** Whole-run wall-clock budget. */
  maxDurationMs: number;
  /** Additional attempts after the first, for a step proved not to apply. */
  maxRetriesPerStep: number;
  /** Additional attempts across the whole workflow, including earlier runs. */
  maxTotalRetries: number;
  /** Tabs the workflow may create across all runs. */
  maxTabsCreated: number;
  /** Sources the workflow may open or save across all runs. */
  maxSourcesCollected: number;
  /** Largest projected step result stored in a checkpoint. */
  maxIntermediateResultBytes: number;
  /** Largest serialized checkpoint for one workflow. */
  maxCheckpointBytes: number;
};

export const WORKFLOW_LIMIT_CEILINGS: WorkflowLimits = {
  maxSteps: 30,
  maxConcurrency: 8,
  maxDurationMs: 60 * 60 * 1000,
  maxRetriesPerStep: 3,
  maxTotalRetries: 30,
  maxTabsCreated: 200,
  maxSourcesCollected: 500,
  maxIntermediateResultBytes: 1024 * 1024,
  maxCheckpointBytes: 4 * 1024 * 1024,
};

export const WORKFLOW_LIMIT_DEFAULTS: WorkflowLimits = {
  maxSteps: 30,
  maxConcurrency: 4,
  maxDurationMs: 10 * 60 * 1000,
  maxRetriesPerStep: 3,
  maxTotalRetries: 10,
  maxTabsCreated: 60,
  maxSourcesCollected: 100,
  maxIntermediateResultBytes: 64 * 1024,
  maxCheckpointBytes: 256 * 1024,
};

const boundedInt = (min: number, max: number) =>
  z.number().int().min(min).max(max);

/**
 * Agent-facing limits. Every field is optional, so a caller can lower one
 * bound without restating the rest. Out-of-range values are rejected rather
 * than silently clamped; the ceilings are part of the contract.
 */
export const workflowLimitsInputSchema = z
  .object({
    maxSteps: boundedInt(1, WORKFLOW_LIMIT_CEILINGS.maxSteps),
    maxConcurrency: boundedInt(1, WORKFLOW_LIMIT_CEILINGS.maxConcurrency),
    maxDurationMs: boundedInt(1_000, WORKFLOW_LIMIT_CEILINGS.maxDurationMs),
    maxRetriesPerStep: boundedInt(0, WORKFLOW_LIMIT_CEILINGS.maxRetriesPerStep),
    maxTotalRetries: boundedInt(0, WORKFLOW_LIMIT_CEILINGS.maxTotalRetries),
    maxTabsCreated: boundedInt(0, WORKFLOW_LIMIT_CEILINGS.maxTabsCreated),
    maxSourcesCollected: boundedInt(0, WORKFLOW_LIMIT_CEILINGS.maxSourcesCollected),
    maxIntermediateResultBytes: boundedInt(
      1_024,
      WORKFLOW_LIMIT_CEILINGS.maxIntermediateResultBytes
    ),
    maxCheckpointBytes: boundedInt(
      4_096,
      WORKFLOW_LIMIT_CEILINGS.maxCheckpointBytes
    ),
  })
  .partial()
  .strict();

/** A complete limits object as persisted in a checkpoint. */
export const workflowLimitsSchema = z
  .object({
    maxSteps: boundedInt(1, WORKFLOW_LIMIT_CEILINGS.maxSteps),
    maxConcurrency: boundedInt(1, WORKFLOW_LIMIT_CEILINGS.maxConcurrency),
    maxDurationMs: boundedInt(1_000, WORKFLOW_LIMIT_CEILINGS.maxDurationMs),
    maxRetriesPerStep: boundedInt(0, WORKFLOW_LIMIT_CEILINGS.maxRetriesPerStep),
    maxTotalRetries: boundedInt(0, WORKFLOW_LIMIT_CEILINGS.maxTotalRetries),
    maxTabsCreated: boundedInt(0, WORKFLOW_LIMIT_CEILINGS.maxTabsCreated),
    maxSourcesCollected: boundedInt(0, WORKFLOW_LIMIT_CEILINGS.maxSourcesCollected),
    maxIntermediateResultBytes: boundedInt(
      1_024,
      WORKFLOW_LIMIT_CEILINGS.maxIntermediateResultBytes
    ),
    maxCheckpointBytes: boundedInt(
      4_096,
      WORKFLOW_LIMIT_CEILINGS.maxCheckpointBytes
    ),
  })
  .strict();

function bounded(
  value: unknown,
  fallback: number,
  ceiling: number,
  minimum = 0
): number {
  const numeric = typeof value === "number" && Number.isFinite(value)
    ? Math.floor(value)
    : fallback;
  return Math.min(Math.max(numeric, minimum), ceiling);
}

/**
 * Resolves requested limits against hard ceilings. This is the last line of
 * defense for a hand-edited checkpoint or an older record without limits.
 */
export function clampWorkflowLimits(
  requested: Partial<WorkflowLimits> = {},
  ceilings: WorkflowLimits = WORKFLOW_LIMIT_CEILINGS
): WorkflowLimits {
  return {
    maxSteps: bounded(
      requested.maxSteps,
      Math.min(WORKFLOW_LIMIT_DEFAULTS.maxSteps, ceilings.maxSteps),
      ceilings.maxSteps,
      1
    ),
    maxConcurrency: bounded(
      requested.maxConcurrency,
      Math.min(WORKFLOW_LIMIT_DEFAULTS.maxConcurrency, ceilings.maxConcurrency),
      ceilings.maxConcurrency,
      1
    ),
    maxDurationMs: bounded(
      requested.maxDurationMs,
      Math.min(WORKFLOW_LIMIT_DEFAULTS.maxDurationMs, ceilings.maxDurationMs),
      ceilings.maxDurationMs,
      1_000
    ),
    maxRetriesPerStep: bounded(
      requested.maxRetriesPerStep,
      Math.min(
        WORKFLOW_LIMIT_DEFAULTS.maxRetriesPerStep,
        ceilings.maxRetriesPerStep
      ),
      ceilings.maxRetriesPerStep
    ),
    maxTotalRetries: bounded(
      requested.maxTotalRetries,
      Math.min(
        WORKFLOW_LIMIT_DEFAULTS.maxTotalRetries,
        ceilings.maxTotalRetries
      ),
      ceilings.maxTotalRetries
    ),
    maxTabsCreated: bounded(
      requested.maxTabsCreated,
      Math.min(WORKFLOW_LIMIT_DEFAULTS.maxTabsCreated, ceilings.maxTabsCreated),
      ceilings.maxTabsCreated
    ),
    maxSourcesCollected: bounded(
      requested.maxSourcesCollected,
      Math.min(
        WORKFLOW_LIMIT_DEFAULTS.maxSourcesCollected,
        ceilings.maxSourcesCollected
      ),
      ceilings.maxSourcesCollected
    ),
    maxIntermediateResultBytes: bounded(
      requested.maxIntermediateResultBytes,
      Math.min(
        WORKFLOW_LIMIT_DEFAULTS.maxIntermediateResultBytes,
        ceilings.maxIntermediateResultBytes
      ),
      ceilings.maxIntermediateResultBytes,
      1_024
    ),
    maxCheckpointBytes: bounded(
      requested.maxCheckpointBytes,
      Math.min(
        WORKFLOW_LIMIT_DEFAULTS.maxCheckpointBytes,
        ceilings.maxCheckpointBytes
      ),
      ceilings.maxCheckpointBytes,
      4_096
    ),
  };
}

/** Resolves a stored or requested limit set against the hard ceilings. */
export function resolveWorkflowLimits(
  requested?: Partial<WorkflowLimits> | null
): WorkflowLimits {
  return clampWorkflowLimits(requested ?? {}, WORKFLOW_LIMIT_CEILINGS);
}
