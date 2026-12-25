import type { ToolExtra, ProgressReporter } from "./progress.js";
import type { ZenRuntime } from "../zen/runtime.js";
import type { ZenMcpConfig } from "../config.js";

/** Upper bound on tab ids accepted by one organisation tool call. */
export const MAX_TAB_IDS_PER_CALL = 100;

export type ToolResultContent =
  | { type: "text"; text: string }
  | { type: "image"; data: string; mimeType: string };

export type ToolResult = {
  content: ToolResultContent[];
  /** Mirrors the text block for clients that read structured output. */
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
};

/**
 * A handler can return an image block instead of the default JSON text block.
 * The structured metadata is still audited and mirrored as text.
 */
export type ToolImageResult = {
  image: { type: "image"; data: string; mimeType: string };
  structuredContent: Record<string, unknown>;
};

export function imageResult(
  data: string,
  mimeType: string,
  structuredContent: Record<string, unknown>
): ToolImageResult {
  return {
    image: { type: "image", data, mimeType },
    structuredContent,
  };
}

export function isImageResult(value: unknown): value is ToolImageResult {
  return (
    value !== null &&
    typeof value === "object" &&
    "image" in value &&
    "structuredContent" in value &&
    (value as ToolImageResult).image?.type === "image"
  );
}

export type HandlerContext = {
  signal: AbortSignal;
  report: ProgressReporter;
};

/**
 * The guarded wrapper built inside createZenMcpServer. Domain tool modules
 * receive it instead of re-implementing policy, pause, audit or cancellation.
 */
export type GuardedTool = (
  tool: string,
  args: Record<string, unknown> | undefined,
  handler: (ctx: HandlerContext) => Promise<unknown> | unknown,
  options?: {
    urls?: () => Promise<string[]>;
    extra?: ToolExtra;
  }
) => Promise<ToolResult>;

export type ToolDeps = {
  runtime: ZenRuntime;
  guarded: GuardedTool;
  config: ZenMcpConfig;
};
