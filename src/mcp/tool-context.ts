import type { ToolExtra, ProgressReporter } from "./progress.js";
import type { ZenRuntime } from "../zen/runtime.js";

export type ToolResult = {
  content: Array<{ type: "text"; text: string }>;
  /** Mirrors the text block for clients that read structured output. */
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
};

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
};
