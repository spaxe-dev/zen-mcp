import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { TOOL_DESCRIPTIONS } from "../descriptions.js";
import { TOOL_OUTPUT_SCHEMAS } from "../output-schemas.js";
import type { ToolDeps } from "../tool-context.js";

/**
 * Evidence Mode tools: show and verify citations, batch verification and
 * clearing marks. Registration receives the guarded wrapper and runtime from
 * createZenMcpServer so policy, pause and audit stay in one place.
 */
export function registerEvidenceTools(
  server: McpServer,
  deps: ToolDeps
): void {
  const { runtime, guarded } = deps;

  server.registerTool(
    "zen_show_evidence",
    {
      outputSchema: TOOL_OUTPUT_SCHEMAS.zen_show_evidence,
      title: "Show evidence in the source",
      description:
        TOOL_DESCRIPTIONS.zen_show_evidence,
      inputSchema: {
        url: z
          .string()
          .min(1)
          .max(4000)
          .describe(
            "Source URL; http(s) only."
          ),
        quote: z
          .string()
          .min(1)
          .max(20000)
          .describe("Exact passage to find."),
        claim: z
          .string()
          .max(1000)
          .optional()
          .describe(
            "The claim this passage supports. Shown as the card title in Zen."
          ),
        context: z
          .string()
          .max(2000)
          .optional()
          .describe(
            "Nearby text for disambiguation."
          ),
        source_title: z
          .string()
          .max(300)
          .optional()
          .describe("Card title for the source."),
        tab_id: z
          .string()
          .max(200)
          .optional()
          .describe(
            "Existing tab id to reuse, if it still shows the same URL."
          ),
        min_confidence: z
          .number()
          .min(0.5)
          .max(1)
          .optional()
          .describe(
            "Fuzzy-match floor. Defaults to 0.85."
          ),
        highlight_ms: z
          .number()
          .int()
          .min(1000)
          .max(120000)
          .optional()
          .describe("Overlay lifetime in ms. Defaults to 20000."),
        focus: z
          .boolean()
          .optional()
          .describe(
            "Bring the source to the front. Defaults to false."
          ),
      },
      annotations: { readOnlyHint: false },
    },
    ({ url, quote, claim, context, source_title, tab_id, min_confidence, highlight_ms, focus }, extra) =>
      guarded(
        "zen_show_evidence",
        {
          url,
          quote,
          claim,
          context,
          source_title,
          tab_id,
          min_confidence,
          highlight_ms,
          focus,
        },
        ({ signal }) =>
          runtime.showEvidence({
            url,
            quote,
            claim,
            context,
            sourceTitle: source_title,
            tabId: tab_id,
            minConfidence: min_confidence,
            highlightMs: highlight_ms,
            focus,
            signal,
          }),
        { extra }
      )
  );

  server.registerTool(
    "zen_show_evidence_batch",
    {
      outputSchema: TOOL_OUTPUT_SCHEMAS.zen_show_evidence_batch,
      title: "Verify several citations",
      description:
        TOOL_DESCRIPTIONS.zen_show_evidence_batch,
      inputSchema: {
        citations: z
          .array(
            z.object({
              url: z
                .string()
                .min(1)
                .max(4000)
                .describe(
                  "Source URL; http(s) only."
                ),
              quote: z
                .string()
                .min(1)
                .max(20000)
                .describe("Exact passage to find."),
              claim: z
                .string()
                .max(1000)
                .optional()
                .describe("The claim this passage supports."),
              context: z
                .string()
                .max(2000)
                .optional()
                .describe(
                  "Nearby text for disambiguation."
                ),
              source_title: z
                .string()
                .max(300)
                .optional()
                .describe("Card title for the source."),
              tab_id: z
                .string()
                .max(200)
                .optional()
                .describe(
                  "Existing tab id to reuse, if it still shows the same URL."
                ),
            })
          )
          .min(1)
          .max(20)
          .describe("Citations to verify."),
        focus: z
          .boolean()
          .optional()
          .describe(
            "Bring the first source to the front. Defaults to false."
          ),
        min_confidence: z
          .number()
          .min(0.5)
          .max(1)
          .optional()
          .describe(
            "Fuzzy-match floor. Defaults to 0.85."
          ),
        highlight_ms: z
          .number()
          .int()
          .min(1000)
          .max(120000)
          .optional()
          .describe("Overlay lifetime in ms. Defaults to 20000."),
        concurrency: z
          .number()
          .int()
          .min(1)
          .max(3)
          .optional()
          .describe(
            "Sources verified at the same time. Defaults to 2, maximum 3."
          ),
      },
      annotations: { readOnlyHint: false },
    },
    ({ citations, focus, min_confidence, highlight_ms, concurrency }, extra) =>
      guarded(
        "zen_show_evidence_batch",
        { citations, focus, min_confidence, highlight_ms, concurrency },
        ({ signal, report }) =>
          runtime.showEvidenceBatch({
            citations: citations.map((citation) => ({
              url: citation.url,
              quote: citation.quote,
              claim: citation.claim,
              context: citation.context,
              sourceTitle: citation.source_title,
              tabId: citation.tab_id,
            })),
            focus,
            minConfidence: min_confidence,
            highlightMs: highlight_ms,
            concurrency,
            signal,
            onProgress: (completed, total) =>
              report.report(
                completed,
                total,
                `verified ${completed} of ${total} citations`
              ),
          }),
        { extra }
      )
  );

  server.registerTool(
    "zen_clear_evidence",
    {
      outputSchema: TOOL_OUTPUT_SCHEMAS.zen_clear_evidence,
      title: "Clear evidence marks",
      description:
        TOOL_DESCRIPTIONS.zen_clear_evidence,
      inputSchema: {
        tab_id: z
          .string()
          .max(200)
          .optional()
          .describe("Tab whose marks to clear. Defaults to all marked tabs."),
      },
      annotations: { readOnlyHint: false },
    },
    ({ tab_id }, extra) =>
      guarded(
        "zen_clear_evidence",
        { tab_id },
        () => runtime.clearEvidence({ tabId: tab_id }),
        { extra }
      )
  );

}
