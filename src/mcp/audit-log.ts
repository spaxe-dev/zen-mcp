import { createHash } from "node:crypto";
import {
  chmodSync,
  constants,
  closeSync,
  existsSync,
  fstatSync,
  fsyncSync,
  lstatSync,
  openSync,
  readSync,
  renameSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import { dirname, join } from "node:path";
import type { PolicyAuditFields } from "../shared/policy.js";
import {
  PRIVATE_FILE_MODE,
  ensurePrivateDir,
} from "../utils/safe-file.js";

/** Verification outcome of an evidence batch, when the result carries counts. */
export type AuditOutcome = "success" | "partial" | "failed";

/**
 * Truthful execution state. A terminal record for a started handler never
 * reports `executed:false`; `execution` distinguishes how it ended.
 */
export type AuditExecution =
  | "rejected_before_execution"
  | "started"
  | "completed"
  | "partial"
  | "failed"
  | "cancelled_before_mutation"
  | "cancelled_after_mutation"
  | "timed_out_running"
  | "outcome_unknown"
  | "connection_lost"
  | "committed_unconfirmed";

export type AuditMutation =
  | "none"
  | "started"
  | "committed"
  | "partial"
  | "unknown";

/** Outcome fields derived from a handler result and stored on the audit line. */
export interface AuditOutcomeFields {
  /** True when the tool's structured result succeeded. */
  ok: boolean;
  /** True when the handler returned a result rather than being blocked or throwing. */
  executed: boolean;
  /** Citations that verified, for evidence batch results. */
  citationsVerified?: number;
  /** Citations that failed, for evidence batch results. */
  citationsFailed?: number;
  /** Batch verification outcome when citation counts are present. */
  outcome?: AuditOutcome;
  /** Correlation id shared by start, terminal and late-settlement records. */
  operationId?: string;
  /** Truthful terminal execution state; absent on the durable start record. */
  execution?: AuditExecution;
  /** What is known about browser mutation. */
  mutation?: AuditMutation;
}

export interface AuditRecord extends AuditOutcomeFields {
  /** ISO timestamp of when the call finished. */
  at: string;
  /** started is written before a guarded operation; completed records its outcome. */
  phase?: "started" | "completed" | "abandoned" | "settled";
  tool: string;
  durationMs: number;
  args?: unknown;
  error?: { code?: string; message: string };
  urls?: string[];
  /** Primary capability for the call, when the tool is in the registry. */
  capability?: string;
  mode?: PolicyAuditFields["mode"];
  policyRevision?: number;
  policySource?: PolicyAuditFields["policySource"];
}

/**
 * Derives the audit flags for a handler result without inspecting page text or
 * quote content. Tools that return no structured `ok` field keep the previous
 * behavior: a returned result is a success. Evidence batch results add the
 * verified and failed citation counts and a coarse outcome.
 */
export function auditOutcomeForResult(
  tool: string,
  value: unknown
): AuditOutcomeFields {
  const result =
    value !== null && typeof value === "object"
      ? (value as Record<string, unknown>)
      : undefined;
  const structuredOk =
    result && typeof result.ok === "boolean" ? result.ok : undefined;
  const fields: AuditOutcomeFields = {
    ok: structuredOk ?? true,
    executed: true,
  };
  if (!result) {
    return fields;
  }

  const total = result.total;
  const verified = result.verified;
  const failed = result.failed;
  const batchShaped =
    tool === "zen_show_evidence_batch" ||
    total !== undefined ||
    verified !== undefined ||
    failed !== undefined;
  if (
    !batchShaped ||
    typeof total !== "number" ||
    !Number.isFinite(total) ||
    typeof verified !== "number" ||
    !Number.isFinite(verified) ||
    typeof failed !== "number" ||
    !Number.isFinite(failed)
  ) {
    return fields;
  }

  fields.citationsVerified = verified;
  fields.citationsFailed = failed;
  fields.outcome =
    fields.ok && failed === 0
      ? "success"
      : verified > 0
        ? "partial"
        : "failed";
  return fields;
}

const MAX_STRING_CHARS = 500;
const MAX_ARRAY_ENTRIES = 20;
const MAX_DEPTH = 3;
const MAX_ARGS_JSON = 2048;
const MAX_AUDIT_URLS = 30;
const MAX_AUDIT_URL_CHARS = 300;
const MAX_AUDIT_LINE_BYTES = 16 * 1024;
const MAX_AUDIT_BYTES = 5 * 1024 * 1024;
const AUDIT_TAIL_BYTES = 4 * 1024 * 1024;
const AUDIT_BACKUP = ".1";

/**
 * Arguments that routinely carry user secrets or page text. They are stored as
 * a length and digest so the log stays useful without retaining the content.
 */
const SENSITIVE_ARG_KEYS = new Set([
  "answer",
  "citations",
  "claim",
  "context",
  "freeform",
  "options",
  "project",
  "workflow",
  "query",
  "question",
  "quote",
  "sourceTitle",
  "source_title",
  "target",
  "text",
]);

/** Absolute path of the append-only audit log. */
export function auditFilePath(dataDir: string): string {
  return join(dataDir, "audit.jsonl");
}

function digestOf(value: string): string {
  return createHash("sha256").update(value).digest("hex").slice(0, 12);
}

/**
 * Removes userinfo, the query string and the fragment from a URL. Audit lines
 * should identify a destination, not retain tokens, searches or credentials.
 */
export function redactUrlForAudit(raw: string): string {
  const value = String(raw ?? "").trim();
  if (!value) return "";
  const candidates = [value];
  if (!/^[a-z][a-z0-9+.-]*:/i.test(value)) {
    candidates.push(`https://${value}`);
  }
  for (const candidate of candidates) {
    try {
      const url = new URL(candidate);
      if (url.protocol !== "http:" && url.protocol !== "https:") {
        return `${url.protocol.replace(/:$/, "")}:<redacted>`;
      }
      const path =
        url.pathname.length > MAX_AUDIT_URL_CHARS
          ? `${url.pathname.slice(0, MAX_AUDIT_URL_CHARS)}...`
          : url.pathname;
      return path && path !== "/"
        ? `${url.protocol}//${url.host}${path}`
        : `${url.protocol}//${url.host}`;
    } catch {
      // Try the next candidate.
    }
  }
  return `<unparseable url: ${value.length} chars>`;
}

function redactUrlsInText(text: string): string {
  return text.replace(
    /\b[a-z][a-z0-9+.-]*:\/\/[^\s"'<>()]+/gi,
    (match) => redactUrlForAudit(match)
  );
}

function redactValue(value: unknown, digest: string): string {
  let text: string;
  try {
    text =
      typeof value === "string"
        ? value
        : (JSON.stringify(value) ?? String(value));
  } catch {
    text = "";
  }
  return `<redacted ${text.length} chars sha256:${digest}>`;
}

function summarizeValue(
  value: unknown,
  depth: number,
  sensitive = false
): unknown {
  if (value === null) {
    return null;
  }
  if (typeof value === "string") {
    if (sensitive) return redactValue(value, digestOf(value));
    return value.length > MAX_STRING_CHARS
      ? `sha256:${digestOf(value)} (${value.length} chars)`
      : value;
  }
  if (
    typeof value === "number" ||
    typeof value === "boolean"
  ) {
    return value;
  }
  if (value === undefined) {
    return undefined;
  }
  if (typeof value === "bigint") {
    return value.toString();
  }
  if (typeof value === "function" || typeof value === "symbol") {
    return `[${typeof value}]`;
  }
  if (value instanceof Error) {
    return { name: value.name, message: truncateString(value.message) };
  }
  if (depth >= MAX_DEPTH) {
    return "[max depth]";
  }
  if (sensitive) {
    return redactValue(value, digestOf(JSON.stringify(value) ?? ""));
  }
  if (Array.isArray(value)) {
    const items = value
      .slice(0, MAX_ARRAY_ENTRIES)
      .map((entry) => summarizeValue(entry, depth + 1));
    if (value.length > MAX_ARRAY_ENTRIES) {
      items.push(`<${value.length - MAX_ARRAY_ENTRIES} more>`);
    }
    return items;
  }
  const out: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (SENSITIVE_ARG_KEYS.has(key)) {
      out[key] =
        typeof entry === "string"
          ? redactValue(entry, digestOf(entry))
          : redactValue(entry, digestOf(JSON.stringify(entry) ?? ""));
      continue;
    }
    const summarized =
      (key === "url" || key === "urlContains") && typeof entry === "string"
        ? redactUrlForAudit(entry)
        : key === "urls" && Array.isArray(entry)
          ? entry
              .slice(0, MAX_ARRAY_ENTRIES)
              .map((item) => summarizeValue(redactUrlForAudit(String(item)), depth + 1))
          : summarizeValue(entry, depth + 1);
    if (summarized !== undefined) {
      out[key] = summarized;
    }
  }
  return out;
}

function truncateString(value: string): string {
  if (value.length <= MAX_STRING_CHARS) return value;
  return `sha256:${digestOf(value)} (${value.length} chars)`;
}

/** Keeps the audit line small: short strings, bounded arrays and depth. */
export function summarizeArgs(args: unknown): unknown {
  if (args === undefined) {
    return undefined;
  }
  try {
    const summarized = summarizeValue(args, 0);
    const text = JSON.stringify(summarized);
    if (text !== undefined && text.length > MAX_ARGS_JSON) {
      return {
        truncated: true,
        size: text.length,
        preview: text.slice(0, MAX_ARGS_JSON - 96),
      };
    }
    return summarized;
  } catch {
    return { truncated: true, error: "unserializable arguments" };
  }
}

function describeError(error: unknown): string {
  return String((error as Error)?.message ?? error);
}

/**
 * Owns the append-only audit log: redaction, durable append, rotation and the
 * bounded tail read. Policy decisions stay in ToolGuard.
 */
export class AuditLog {
  readonly path: string;
  readonly #enabled: boolean;
  #warnedWriteFailure = false;

  constructor(options: { dataDir: string; enabled: boolean }) {
    this.path = auditFilePath(options.dataDir);
    this.#enabled = options.enabled;
  }

  /**
   * Appends one JSON line and reports whether it reached disk. Guarded browser
   * operations require a durable start record before execution.
   */
  append(record: AuditRecord): boolean {
    if (!this.#enabled) {
      return true;
    }
    try {
      const next: AuditRecord = { ...record };
      if (next.args !== undefined) {
        next.args = summarizeArgs(next.args);
      }
      if (next.urls !== undefined) {
        next.urls = [
          ...new Set(
            next.urls
              .slice(0, MAX_AUDIT_URLS)
              .map((url) => redactUrlForAudit(url))
              .filter(Boolean)
          ),
        ];
      }
      if (next.error) {
        next.error = {
          ...next.error,
          message: truncateString(redactUrlsInText(next.error.message)),
        };
      }
      let line = `${JSON.stringify(next)}\n`;
      if (Buffer.byteLength(line, "utf8") > MAX_AUDIT_LINE_BYTES) {
        line = `${JSON.stringify({
          at: next.at,
          tool: next.tool,
          ...(next.phase ? { phase: next.phase } : {}),
          ok: next.ok,
          executed: next.executed,
          durationMs: next.durationMs,
          ...(next.citationsVerified !== undefined
            ? { citationsVerified: next.citationsVerified }
            : {}),
          ...(next.citationsFailed !== undefined
            ? { citationsFailed: next.citationsFailed }
            : {}),
          ...(next.outcome !== undefined ? { outcome: next.outcome } : {}),
          urls: next.urls,
          args: { truncated: true },
          ...(next.error ? { error: next.error } : {}),
        })}\n`;
      }
      ensurePrivateDir(dirname(this.path));
      this.#rotateFor(Buffer.byteLength(line, "utf8"));
      this.#appendAuditLine(line);
      try {
        chmodSync(this.path, PRIVATE_FILE_MODE);
      } catch {
        // Windows does not apply POSIX mode bits the same way.
      }
      return true;
    } catch (error) {
      if (!this.#warnedWriteFailure) {
        this.#warnedWriteFailure = true;
        console.error(
          `zen-mcp: could not write the audit log at ${this.path}: ${describeError(error)}`
        );
      }
      return false;
    }
  }

  #appendAuditLine(line: string): void {
    const noFollow = constants.O_NOFOLLOW ?? 0;
    const fd = openSync(
      this.path,
      constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | noFollow,
      PRIVATE_FILE_MODE
    );
    try {
      const opened = fstatSync(fd, { bigint: true });
      const named = lstatSync(this.path, { bigint: true });
      if (
        !opened.isFile() ||
        named.isSymbolicLink() ||
        !named.isFile() ||
        opened.ino !== named.ino ||
        (named.dev !== 0n && opened.dev !== named.dev)
      ) {
        throw new Error("The audit log path changed while it was opened.");
      }
      const bytes = Buffer.from(line, "utf8");
      let written = 0;
      while (written < bytes.length) {
        const count = writeSync(
          fd,
          bytes,
          written,
          bytes.length - written
        );
        if (count <= 0) throw new Error("The audit log write was incomplete.");
        written += count;
      }
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
  }

  /**
   * Keeps the active log under MAX_AUDIT_BYTES by moving it to a single
   * `.1` backup before the next append.
   */
  #rotateFor(incoming: number): void {
    try {
      const stat = lstatSync(this.path);
      if (stat.isSymbolicLink() || !stat.isFile()) {
        throw new Error("The audit log is not a regular file.");
      }
      if (stat.size + incoming <= MAX_AUDIT_BYTES) return;
      const backup = `${this.path}${AUDIT_BACKUP}`;
      try {
        unlinkSync(backup);
      } catch (error) {
        if ((error as NodeJS.ErrnoException)?.code !== "ENOENT") throw error;
      }
      renameSync(this.path, backup);
      try {
        chmodSync(backup, PRIVATE_FILE_MODE);
      } catch {
        // Best effort on platforms without POSIX modes.
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code !== "ENOENT") throw error;
    }
  }

  /** Returns the last `limit` valid records in chronological order. */
  tail(limit = 50): AuditRecord[] {
    const capped = Math.max(0, Math.floor(limit));
    if (capped === 0 || !existsSync(this.path)) {
      return [];
    }
    let text: string;
    try {
      const noFollow = constants.O_NOFOLLOW ?? 0;
      const fd = openSync(this.path, constants.O_RDONLY | noFollow);
      try {
        const opened = fstatSync(fd, { bigint: true });
        const named = lstatSync(this.path, { bigint: true });
        if (
          !opened.isFile() ||
          named.isSymbolicLink() ||
          !named.isFile() ||
          opened.ino !== named.ino ||
          (named.dev !== 0n && opened.dev !== named.dev)
        ) {
          return [];
        }
        const size = Number(opened.size);
        const start = Math.max(0, size - AUDIT_TAIL_BYTES);
        const length = size - start;
        const buffer = Buffer.alloc(length);
        let read = 0;
        while (read < length) {
          const bytes = readSync(fd, buffer, read, length - read, start + read);
          if (bytes <= 0) break;
          read += bytes;
        }
        text = buffer.subarray(0, read).toString("utf8");
        if (start > 0) {
          // The window can start mid-record; drop that partial first line.
          const firstNewline = text.indexOf("\n");
          text = firstNewline === -1 ? "" : text.slice(firstNewline + 1);
        }
      } finally {
        closeSync(fd);
      }
    } catch {
      return [];
    }
    const lines = text.split(/\r?\n/);
    const records: AuditRecord[] = [];
    for (let index = lines.length - 1; index >= 0 && records.length < capped; index -= 1) {
      const line = lines[index]?.trim();
      if (!line) {
        continue;
      }
      try {
        const parsed = JSON.parse(line) as unknown;
        if (
          parsed !== null &&
          typeof parsed === "object" &&
          typeof (parsed as AuditRecord).tool === "string" &&
          typeof (parsed as AuditRecord).at === "string"
        ) {
          records.push(parsed as AuditRecord);
        }
      } catch {
        // Skip corrupt lines rather than failing the whole tail.
      }
    }
    return records.reverse();
  }
}
