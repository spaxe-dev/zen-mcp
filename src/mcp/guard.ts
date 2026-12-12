import { normalizeWebUrl } from "../shared/url-policy.js";
import {
  capabilitiesForTool,
  evaluate,
  type PolicyAuditFields,
  type PolicyDenyCode,
  type PolicySnapshot,
} from "../shared/policy.js";
import { AuditLog, type AuditRecord } from "./audit-log.js";

export {
  auditFilePath,
  auditOutcomeForResult,
  redactUrlForAudit,
  summarizeArgs,
} from "./audit-log.js";
export type {
  AuditExecution,
  AuditMutation,
  AuditOutcome,
  AuditOutcomeFields,
  AuditRecord,
} from "./audit-log.js";

export type ToolGuardErrorCode = PolicyDenyCode | "invalid_args";

export class ToolGuardError extends Error {
  readonly code: ToolGuardErrorCode;
  readonly capability?: string;
  readonly mode?: PolicyAuditFields["mode"];
  readonly policyRevision?: number;
  readonly policySource?: PolicyAuditFields["policySource"];

  constructor(
    code: ToolGuardErrorCode,
    message: string,
    policy?: PolicyAuditFields
  ) {
    super(message);
    this.name = "ToolGuardError";
    this.code = code;
    if (policy) {
      this.capability = policy.capability;
      this.mode = policy.mode;
      this.policyRevision = policy.policyRevision;
      this.policySource = policy.policySource;
    }
  }
}

/**
 * Tools that change browser, server, persisted or on-screen state. Everything
 * else (status, lists, reads, history, bookmarks, containers, answers, events,
 * audit) stays available in read-only mode.
 */
export const MUTATING_TOOLS: ReadonlySet<string> = new Set([
  "zen_launch",
  "zen_space_create",
  "zen_space_switch",
  "zen_space_delete",
  "zen_tabs_open",
  "zen_tabs_close",
  "zen_tab_select",
  "zen_folder_create",
  "zen_folder_add_tabs",
  "zen_pin_tabs",
  "zen_essentials",
  "zen_glance",
  "zen_split_view",
  "zen_split_close",
  "zen_clipboard_write",
  "zen_watch_add",
  "zen_watch_remove",
  "zen_session_save",
  "zen_session_restore",
  "zen_session_delete",
  "zen_workflow_save",
  "zen_workflow_run",
  "zen_template_save",
  "zen_template_delete",
  "zen_template_apply",
  "zen_tabs_group",
  "zen_click",
  "zen_type",
  "zen_show_evidence",
  "zen_show_evidence_batch",
  "zen_clear_evidence",
  "zen_research_save",
  "zen_research_delete",
  "zen_progress",
  "zen_ask",
  "zen_notify",
]);

export interface GuardOptions {
  policy: PolicySnapshot;
  auditLog: boolean;
  dataDir: string;
}

/**
 * Pulls the URLs a tool is about to touch. Every URL is normalized the same
 * way the opener normalizes it. Only tools that open or preview a URL
 * contribute; session, template and space tools return [].
 */
export function extractToolUrls(
  tool: string,
  args: Record<string, unknown> | undefined
): string[] {
  if (!args) {
    return [];
  }
  const collected: string[] = [];
  const push = (value: unknown): void => {
    if (typeof value !== "string") return;
    const normalized = normalizeWebUrl(value);
    collected.push(normalized ? normalized.href : value.trim());
  };

  if (tool === "zen_tabs_open") {
    const urls = args.urls;
    if (Array.isArray(urls)) {
      for (const entry of urls) {
        push(entry);
      }
    } else {
      push(urls);
    }
  } else if (tool === "zen_glance") {
    push(args.url);
  } else if (tool === "zen_show_evidence") {
    push(args.url);
  } else if (tool === "zen_show_evidence_batch") {
    const citations = args.citations;
    if (Array.isArray(citations)) {
      for (const entry of citations) {
        if (!entry || typeof entry !== "object") continue;
        push((entry as Record<string, unknown>).url);
      }
    }
  } else if (tool === "zen_research_save") {
    const project = args.project;
    if (project && typeof project === "object") {
      const sources = (project as Record<string, unknown>).sources;
      if (Array.isArray(sources)) {
        for (const source of sources) {
          if (!source || typeof source !== "object") continue;
          push((source as Record<string, unknown>).url);
        }
      }
    }
  }

  return collected;
}

/**
 * Enforces the capability policy for one tool call and owns the audit log it
 * writes to. Audit persistence lives in AuditLog; this class only decides
 * whether a call is allowed and delegates the record append.
 */
export class ToolGuard {
  readonly auditPath: string;
  readonly #options: GuardOptions;
  readonly #auditLog: AuditLog;

  constructor(options: GuardOptions) {
    this.#options = { ...options };
    this.#auditLog = new AuditLog({
      dataDir: options.dataDir,
      enabled: options.auditLog,
    });
    this.auditPath = this.#auditLog.path;
  }

  get policySnapshot(): PolicySnapshot {
    return this.#options.policy;
  }

  /** Applies a reloaded policy to subsequent tool calls. */
  setPolicy(snapshot: PolicySnapshot): void {
    this.#options.policy = snapshot;
  }

  /**
   * Throws when the capability policy denies the call. Every tool must be in
   * the registry; an unmapped tool is denied rather than silently allowed.
   */
  check(
    tool: string,
    args?: Record<string, unknown>,
    urls?: string[]
  ): PolicyAuditFields {
    const capabilities = capabilitiesForTool(tool, args);
    if (capabilities.length === 0) {
      const policy = this.#auditFields(tool, args);
      throw new ToolGuardError(
        "unknown_capability",
        `Tool "${tool}" has no capability in the Zen MCP policy registry, so ` +
          "it is denied. This is a server bug; update Zen MCP.",
        policy
      );
    }
    const candidates = urls ?? extractToolUrls(tool, args);
    const fields = this.#auditFields(tool, args);
    for (const capability of capabilities) {
      const decision = evaluate(this.#options.policy, {
        capability,
        urls: candidates,
      });
      if (decision.allowed) {
        continue;
      }
      const detail =
        decision.site?.reason ??
        decision.reason ??
        `Capability "${capability}" is denied.`;
      throw new ToolGuardError(
        decision.site?.code ?? decision.code ?? "capability_denied",
        `Blocked by Zen MCP policy (${decision.mode} mode) for "${tool}": ${detail}`,
        fields
      );
    }
    return fields;
  }

  #auditFields(
    tool: string,
    args?: Record<string, unknown>
  ): PolicyAuditFields {
    const capability = capabilitiesForTool(tool, args)[0];
    return {
      ...(capability ? { capability } : {}),
      mode: this.#options.policy.policy.mode,
      policyRevision: this.#options.policy.revision,
      policySource: this.#options.policy.source,
    };
  }

  audit(record: AuditRecord): boolean {
    return this.#auditLog.append(record);
  }

  tail(limit = 50): AuditRecord[] {
    return this.#auditLog.tail(limit);
  }
}
