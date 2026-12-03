import type {
  WorkflowResultReference,
  WorkflowTool,
} from "./workflows.js";
import {
  assertWorkflowOutput,
  workflowOutputKeys,
  type WorkflowOutput,
} from "./workflow-values.js";

/**
 * Codes that prove an operation did not reach its mutation. They are raised by
 * the tool guard, the bridge boundary, or the bridge before a command is sent.
 */
export const WORKFLOW_PRE_EXECUTION_CODES: ReadonlySet<string> = new Set([
  "paused",
  "consent_required",
  "capability_denied",
  "restricted",
  "mode_denied",
  "site_blocked",
  "site_rule_denied",
  "site_default_denied",
  "domain_not_allowed",
  "invalid_url",
  "unscoped_url",
  "internal_page",
  "policy_denied",
  "unknown_capability",
  "invalid_args",
  "cancelled",
  "bridge_unavailable",
  "recovery_required",
  "tab_not_found",
  "space_not_found",
  "research_not_found",
  "workflow_not_found",
]);

/** Codes that should stop the workflow rather than retry the step. */
export const WORKFLOW_STOP_CODES: ReadonlySet<string> = new Set([
  ...WORKFLOW_PRE_EXECUTION_CODES,
]);

/** Internal provenance attached to a guarded tool error result. */
export type WorkflowToolErrorAttribution = {
  code: string;
  execution: "rejected_before_execution" | "after_dispatch";
};

/**
 * Classifies a guarded tool error result for the workflow executor.
 *
 * The guard proves the dispatch boundary itself: a denial raised before the
 * handler runs never reached a mutation (`not_applied`), while a cancellation
 * observed after dispatch may still commit late browser work (`unknown`). When
 * no attribution is available, only a known pre-execution code is trusted; any
 * other code stays `unknown` so an unproven outcome is never replayed.
 */
export function classifyWorkflowToolError(
  attribution: WorkflowToolErrorAttribution | null,
  parsedCode: string | null
): { notApplied: boolean; failureCode: string } {
  const failureCode = attribution?.code ?? parsedCode ?? "tool_error";
  const notApplied = attribution
    ? attribution.execution === "rejected_before_execution"
    : WORKFLOW_PRE_EXECUTION_CODES.has(failureCode);
  return { notApplied, failureCode };
}

export type WorkflowStepUsage = {
  tabsCreated?: number;
  sourcesCollected?: number;
  resultBytes?: number;
};

export type WorkflowProjection =
  | {
      kind: "completed";
      status: "completed" | "partial";
      outputs: WorkflowOutput;
      resultReference?: WorkflowResultReference;
      usage: WorkflowStepUsage;
    }
  | {
      kind: "not_applied";
      failureCode: string;
      retryable?: boolean;
      stop?: boolean;
      usage?: WorkflowStepUsage;
    }
  | {
      kind: "unknown";
      failureCode: string;
      usage?: WorkflowStepUsage;
    };

/**
 * The only keys a projection may store for each allowlisted tool. The table
 * lives in `workflow-values.ts` so the ledger can validate a persisted result
 * without importing the projection code.
 */

class ProjectionError extends Error {}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function recordAt(value: unknown, label: string): Record<string, unknown> {
  const record = asRecord(value);
  if (!record) throw new ProjectionError(`${label} was not an object.`);
  return record;
}

function stringAt(record: Record<string, unknown>, key: string): string {
  const value = record[key];
  if (typeof value !== "string" || value.length === 0) {
    throw new ProjectionError(`${key} was not a non-empty string.`);
  }
  return value;
}

function optionalStringAt(
  record: Record<string, unknown>,
  key: string
): string | undefined {
  const value = record[key];
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function numberAt(record: Record<string, unknown>, key: string): number {
  const value = record[key];
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new ProjectionError(`${key} was not a finite number.`);
  }
  return value;
}

function booleanAt(record: Record<string, unknown>, key: string): boolean {
  const value = record[key];
  if (typeof value !== "boolean") {
    throw new ProjectionError(`${key} was not a boolean.`);
  }
  return value;
}

function arrayAt(record: Record<string, unknown>, key: string): unknown[] {
  const value = record[key];
  if (!Array.isArray(value)) {
    throw new ProjectionError(`${key} was not an array.`);
  }
  return value;
}

function stringArrayAt(
  record: Record<string, unknown>,
  key: string
): string[] {
  return arrayAt(record, key).map((entry) => {
    if (typeof entry !== "string" || entry.length === 0) {
      throw new ProjectionError(`${key} contained a non-string entry.`);
    }
    return entry;
  });
}

function boundedString(value: string, max = 200): string {
  return value.length > max ? value.slice(0, max) : value;
}

function completed(
  outputs: WorkflowOutput,
  usage: WorkflowStepUsage = {},
  status: "completed" | "partial" = "completed",
  resultReference?: WorkflowResultReference
): WorkflowProjection {
  return {
    kind: "completed",
    status,
    outputs,
    usage,
    ...(resultReference ? { resultReference } : {}),
  };
}

function notApplied(
  failureCode: string,
  options: { retryable?: boolean; stop?: boolean; usage?: WorkflowStepUsage } = {}
): WorkflowProjection {
  return { kind: "not_applied", failureCode, ...options };
}

function unknown(failureCode: string): WorkflowProjection {
  return { kind: "unknown", failureCode };
}

function errorCodeOf(value: unknown): string | null {
  const record = asRecord(value);
  if (!record) return null;
  const code = record.code;
  return typeof code === "string" && code.length > 0 ? code : null;
}

function tabIdsFromArgs(args: Record<string, unknown>): string[] {
  const value = args.tabIds;
  if (!Array.isArray(value)) return [];
  return value.filter((entry): entry is string => typeof entry === "string");
}

/**
 * Turns a successful MCP tool result into a bounded, verified step outcome.
 *
 * The projection only reads fields that prove the operation's outcome. It
 * never copies page text, titles, URLs, quotations or tool arguments. A shape
 * mismatch is `unknown`, not `completed`, because the operation may have run.
 */
export function projectWorkflowResult(
  tool: WorkflowTool,
  args: Record<string, unknown>,
  value: unknown
): WorkflowProjection {
  const result = recordAt(value, "tool result");
  switch (tool) {
    case "zen_status": {
      const windowId = stringAt(result, "windowId");
      const outputs: WorkflowOutput = {
        windowId,
        ...(typeof result.tabCount === "number" ? { tabCount: result.tabCount } : {}),
        ...(Array.isArray(result.spaces) ? { spaceCount: result.spaces.length } : {}),
        ...(typeof result.folderCount === "number" ? { folderCount: result.folderCount } : {}),
      };
      return completed(outputs);
    }
    case "zen_spaces_list": {
      const spaces = arrayAt(result, "spaces");
      const active = result.activeSpaceId;
      return completed({
        spaceCount: spaces.length,
        activeSpaceId: typeof active === "string" ? active : null,
      });
    }
    case "zen_space_create": {
      const space = recordAt(result.space, "space");
      const spaceId = stringAt(space, "id");
      const created = booleanAt(result, "created");
      const spaceName = optionalStringAt(space, "name");
      return completed(
        {
          spaceId,
          created,
          ...(spaceName ? { spaceName: boundedString(spaceName, 64) } : {}),
        },
        {},
        "completed",
        { kind: "space", id: spaceId }
      );
    }
    case "zen_tabs_list": {
      return completed({ tabCount: arrayAt(result, "tabs").length });
    }
    case "zen_tabs_open": {
      const tabs = arrayAt(result, "tabs");
      const tabIds = tabs.map((entry) => stringAt(recordAt(entry, "tab"), "id"));
      const space = asRecord(result.space);
      const spaceId = space ? optionalStringAt(space, "id") : undefined;
      const urls = Array.isArray(args.urls) ? args.urls.length : 0;
      const outputs: WorkflowOutput = {
        tabIds,
        tabCount: tabIds.length,
        ...(spaceId ? { spaceId } : {}),
      };
      return completed(
        outputs,
        { tabsCreated: tabIds.length, sourcesCollected: urls },
        tabIds.length > 0 ? "completed" : "partial"
      );
    }
    case "zen_read_pages": {
      const pages = arrayAt(result, "pages");
      let pagesRead = 0;
      let pagesFailed = 0;
      for (const entry of pages) {
        const page = recordAt(entry, "page");
        if (page.ok === true) pagesRead += 1;
        else pagesFailed += 1;
      }
      const outputs: WorkflowOutput = {
        tabIds: tabIdsFromArgs(args),
        pagesRead,
        pagesFailed,
      };
      return completed(
        outputs,
        {},
        pagesFailed === 0 && pagesRead > 0 ? "completed" : "partial"
      );
    }
    case "zen_folder_create": {
      const folder = recordAt(result.folder, "folder");
      const folderId = stringAt(folder, "id");
      const tabIds = tabIdsFromArgs(args);
      return completed({
        folderId,
        created: booleanAt(result, "created"),
        tabCount: tabIds.length,
      });
    }
    case "zen_tabs_group": {
      const spaceId = stringAt(result, "spaceId");
      const created = arrayAt(result, "created");
      const groupedTabs = numberAt(result, "groupedTabs");
      return completed({
        spaceId,
        foldersCreated: created.length,
        groupedTabs,
      });
    }
    case "zen_show_evidence_batch": {
      const errorCode = errorCodeOf(result.error);
      if (errorCode) {
        return notApplied(errorCode, {
          stop: WORKFLOW_STOP_CODES.has(errorCode),
          retryable: false,
        });
      }
      const total = numberAt(result, "total");
      const verified = numberAt(result, "verified");
      const failed = numberAt(result, "failed");
      const ok = booleanAt(result, "ok");
      const openedTabs =
        typeof result.openedTabs === "number" ? result.openedTabs : 0;
      const reusedTabs =
        typeof result.reusedTabs === "number" ? result.reusedTabs : 0;
      return completed(
        { total, verified, failed, openedTabs, reusedTabs },
        { tabsCreated: openedTabs },
        ok ? "completed" : "partial"
      );
    }
    case "zen_research_projects": {
      const action = String(args.action ?? "list");
      if (action === "list") {
        return completed({
          projectCount: Array.isArray(result.projects) ? result.projects.length : 0,
        });
      }
      if (result.found !== true) {
        return notApplied("research_not_found", { stop: true });
      }
      const project = recordAt(result.project, "project");
      const projectId = stringAt(project, "id");
      const revision = numberAt(project, "revision");
      const sourceCount = Array.isArray(project.sources) ? project.sources.length : 0;
      const claimCount = Array.isArray(project.claims) ? project.claims.length : 0;
      return completed(
        { projectId, revision, sourceCount, claimCount },
        {},
        "completed",
        { kind: "research", id: projectId }
      );
    }
    case "zen_research_save": {
      const projectId = stringAt(result, "projectId");
      const revision = numberAt(result, "revision");
      const sourceCount = numberAt(result, "sourceCount");
      const claimCount = numberAt(result, "claimCount");
      const verifiedQuotes = numberAt(result, "verifiedQuotes");
      const unverifiedQuotes = numberAt(result, "unverifiedQuotes");
      // Evidence Mode checks quotations in the background and may open source
      // tabs. `openedTabs` is the observed count; the citation count is only an
      // upper bound because existing tabs are reused, so it must not be used as
      // usage.
      const openedTabs =
        typeof result.openedTabs === "number" ? result.openedTabs : 0;
      const reusedTabs =
        typeof result.reusedTabs === "number" ? result.reusedTabs : 0;
      return completed(
        {
          projectId,
          revision,
          sourceCount,
          claimCount,
          verifiedQuotes,
          unverifiedQuotes,
          openedTabs,
          reusedTabs,
        },
        { sourcesCollected: sourceCount, tabsCreated: openedTabs },
        "completed",
        { kind: "research", id: projectId }
      );
    }
    case "zen_session_save": {
      const name = stringAt(result, "name");
      return completed(
        {
          sessionName: boundedString(name, 64),
          spaces: typeof result.spaces === "number" ? result.spaces : 0,
          tabs: typeof result.tabs === "number" ? result.tabs : 0,
          essentials: typeof result.essentials === "number" ? result.essentials : 0,
        },
        {},
        "completed",
        { kind: "session", id: name }
      );
    }
    default:
      return unknown("unsupported_workflow_tool");
  }
}

/** Validates a projection against the tool's output allowlist. */
export function validateProjectedOutput(
  tool: WorkflowTool,
  output: WorkflowOutput
): WorkflowOutput {
  return assertWorkflowOutput(output, workflowOutputKeys(tool));
}
