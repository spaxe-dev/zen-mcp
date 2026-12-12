import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { TOOL_DESCRIPTIONS } from "../descriptions.js";
import { TOOL_OUTPUT_SCHEMAS } from "../output-schemas.js";
import { WAIT_ELEMENT_STATES, WAIT_UNTIL } from "../../shared/protocol.js";
import {
  pageTargetInputSchema,
  pageTargetShortcutRef,
  pageTargetShortcutSelector,
} from "../input-schemas.js";
import type { ToolDeps } from "../tool-context.js";

/**
 * Page reading tools: text and structured reads, literal search and cross-tab
 * search. The guarded wrapper, runtime and shared target schemas are supplied
 * by createZenMcpServer so policy, pause, audit and cancellation stay in one
 * place.
 */
export function registerPageReadingTools(
  server: McpServer,
  deps: ToolDeps
): void {
  const { runtime, guarded } = deps;

  server.registerTool(
    "zen_read_page",
    {
      outputSchema: TOOL_OUTPUT_SCHEMAS.zen_read_page,
      title: "Read a page",
      description:
        TOOL_DESCRIPTIONS.zen_read_page,
      inputSchema: {
        tabId: z
          .string()
          .optional()
          .describe("Tab id from zen_tabs_list. Defaults to the active tab."),
        maxChars: z
          .number()
          .int()
          .min(500)
          .max(60000)
          .optional()
          .describe("Maximum characters of page text to return. Defaults to 24000."),
        offset: z
          .number()
          .int()
          .min(0)
          .optional()
          .describe(
            "Character offset to continue a text or markdown read. Pass nextOffset."
          ),
        format: z
          .enum([
            "text",
            "markdown",
            "links",
            "tables",
            "metadata",
            "outline",
            "interactive",
            "snapshot",
            "semantic",
          ])
          .optional()
          .describe(
            "Output view. Defaults to text; snapshot, semantic and " +
              "interactive return structured views."
          ),
        selector: z
          .string()
          .max(500)
          .optional()
          .describe("CSS selector limiting the read to one element."),
        maxElements: z
          .number()
          .int()
          .min(1)
          .max(200)
          .optional()
          .describe(
            "Control cap for snapshot (1-200) or semantic (1-120) reads. Defaults to 100."
          ),
        framePath: z
          .array(z.number().int().min(0))
          .min(1)
          .max(3)
          .optional()
          .describe(
            "Child frame path, such as [0] or [0,1]. Every read lists reachable paths."
          ),
      },
      annotations: { readOnlyHint: false },
    },
    ({ tabId, maxChars, offset, format, selector, maxElements, framePath }, extra) =>
      guarded(
        "zen_read_page",
        { tabId, maxChars, offset, format, selector, maxElements, framePath },
        async ({ signal, report }) => {
          report.report(1, 2, "reading page");
          const page = await runtime.readPage({
            tabId,
            maxChars,
            offset,
            format,
            selector,
            maxElements,
            framePath,
            signal,
          });
          report.report(2, 2, "page read");
          return page;
        },
        { extra }
      )
  );

  server.registerTool(
    "zen_read_pages",
    {
      outputSchema: TOOL_OUTPUT_SCHEMAS.zen_read_pages,
      title: "Read several pages",
      description:
        TOOL_DESCRIPTIONS.zen_read_pages,
      inputSchema: {
        tabIds: z
          .array(z.string().min(1))
          .min(1)
          .max(10)
          .describe("Tab ids from zen_tabs_list."),
        maxChars: z
          .number()
          .int()
          .min(500)
          .max(60000)
          .optional()
          .describe("Maximum characters per page. Defaults to 24000."),
        offset: z
          .number()
          .int()
          .min(0)
          .optional()
          .describe(
            "Offset for every text or markdown read; structured formats ignore it."
          ),
        format: z
          .enum([
            "text",
            "markdown",
            "links",
            "tables",
            "metadata",
            "outline",
            "interactive",
          ])
          .optional(),
        selector: z.string().max(500).optional(),
      },
      annotations: { readOnlyHint: false },
    },
    ({ tabIds, maxChars, offset, format, selector }, extra) =>
      guarded(
        "zen_read_pages",
        { tabIds, maxChars, offset, format, selector },
        ({ signal, report }) =>
          runtime.readPages({
            tabIds,
            maxChars,
            offset,
            format,
            selector,
            signal,
            onProgress: (completed, total) =>
              report.report(
                completed,
                total,
                `read ${completed} of ${total} pages`
              ),
          }),
        { extra }
      )
  );

  server.registerTool(
    "zen_click",
    {
      outputSchema: TOOL_OUTPUT_SCHEMAS.zen_click,
      title: "Click an element",
      description:
        TOOL_DESCRIPTIONS.zen_click,
      inputSchema: {
        tabId: z.string().min(1).describe("Tab id from zen_tabs_list."),
        ref: pageTargetShortcutRef,
        selector: pageTargetShortcutSelector,
        target: pageTargetInputSchema,
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        openWorldHint: true,
      },
    },
    ({ tabId, ref, selector, target }, extra) =>
      guarded(
        "zen_click",
        { tabId, ref, selector, target },
        async ({ signal, report }) => {
          report.report(1, 2, "clicking element");
          const result = await runtime.clickElement({
            tabId,
            ref,
            selector,
            target,
            signal,
          });
          report.report(2, 2, "clicked");
          return result;
        },
        { extra }
      )
  );

  server.registerTool(
    "zen_type",
    {
      outputSchema: TOOL_OUTPUT_SCHEMAS.zen_type,
      title: "Type into an element",
      description:
        TOOL_DESCRIPTIONS.zen_type,
      inputSchema: {
        tabId: z.string().min(1).describe("Tab id from zen_tabs_list."),
        ref: pageTargetShortcutRef,
        selector: pageTargetShortcutSelector,
        target: pageTargetInputSchema,
        text: z
          .string()
          .max(10000)
          .describe("Text to type. Use clear=true to replace the current value."),
        clear: z
          .boolean()
          .optional()
          .describe("Empty the field before typing. Defaults to false."),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        openWorldHint: true,
      },
    },
    ({ tabId, ref, selector, target, text, clear }, extra) =>
      guarded(
        "zen_type",
        { tabId, ref, selector, target, text, clear },
        async ({ signal, report }) => {
          report.report(1, 2, "typing");
          const result = await runtime.typeText({
            tabId,
            ref,
            selector,
            target,
            text,
            clear,
            signal,
          });
          report.report(2, 2, "typed");
          return result;
        },
        { extra }
      )
  );

  server.registerTool(
    "zen_wait_for",
    {
      outputSchema: TOOL_OUTPUT_SCHEMAS.zen_wait_for,
      title: "Wait for a page condition",
      description:
        TOOL_DESCRIPTIONS.zen_wait_for,
      inputSchema: {
        tabId: z.string().min(1).max(200).describe("Tab id from zen_tabs_list."),
        selector: z
          .string()
          .max(500)
          .optional()
          .describe("CSS selector that should exist (or be absent)."),
        state: z
          .enum(WAIT_ELEMENT_STATES)
          .optional()
          .describe(
            "What must be true of the selector. Requires selector. Defaults to present."
          ),
        text: z
          .string()
          .max(1000)
          .optional()
          .describe("Case-insensitive text that should appear in the page."),
        url_contains: z
          .string()
          .max(1000)
          .optional()
          .describe("Case-insensitive substring of the document URL."),
        title_contains: z
          .string()
          .max(500)
          .optional()
          .describe("Case-insensitive substring of the document title."),
        document_changed: z
          .boolean()
          .optional()
          .describe(
            "Wait until the top-level document identity differs from document_id or from the wait's start."
          ),
        document_id: z
          .string()
          .max(80)
          .optional()
          .describe(
            "Identity to wait for from a read or event; combine with document_changed."
          ),
        new_tab: z
          .boolean()
          .optional()
          .describe("Wait until a tab opens in this window after the wait starts."),
        tab_closed: z
          .boolean()
          .optional()
          .describe("Wait until the given tab closes."),
        dialog: z
          .boolean()
          .optional()
          .describe(
            "Wait until a browser dialog appears after the wait starts. Dialog text is never read."
          ),
        until: z
          .enum(WAIT_UNTIL)
          .optional()
          .describe(
            "Wait for the condition to hold or to stop holding. Defaults to present."
          ),
        timeout_ms: z
          .number()
          .int()
          .min(0)
          .max(30000)
          .optional()
          .describe(
            "Maximum wait in milliseconds. 0 checks once. Defaults to 5000."
          ),
        poll_ms: z
          .number()
          .int()
          .min(100)
          .max(2000)
          .optional()
          .describe("Milliseconds between checks. Defaults to 250."),
        frame_path: z
          .array(z.number().int().min(0))
          .min(1)
          .max(3)
          .optional()
          .describe(
            "Frame path from zen_read_page frames, such as [0] or [0,1]."
          ),
      },
      annotations: { readOnlyHint: true },
    },
    (
      {
        tabId,
        selector,
        state,
        text,
        url_contains,
        title_contains,
        document_changed,
        document_id,
        new_tab,
        tab_closed,
        dialog,
        until,
        timeout_ms,
        poll_ms,
        frame_path,
      },
      extra
    ) =>
      guarded(
        "zen_wait_for",
        {
          tabId,
          selector,
          state,
          text,
          url_contains,
          title_contains,
          document_changed,
          document_id,
          new_tab,
          tab_closed,
          dialog,
          until,
          timeout_ms,
          poll_ms,
          frame_path,
        },
        ({ signal }) =>
          runtime.waitFor({
            tabId,
            selector,
            state,
            text,
            urlContains: url_contains,
            titleContains: title_contains,
            documentChanged: document_changed,
            documentId: document_id,
            newTab: new_tab,
            tabClosed: tab_closed,
            dialog,
            until,
            timeoutMs: timeout_ms,
            pollMs: poll_ms,
            framePath: frame_path,
            signal,
          }),
        { extra }
      )
  );

  server.registerTool(
    "zen_find_text",
    {
      outputSchema: TOOL_OUTPUT_SCHEMAS.zen_find_text,
      title: "Find text in a tab",
      description:
        TOOL_DESCRIPTIONS.zen_find_text,
      inputSchema: {
        tabId: z
          .string()
          .min(1)
          .max(200)
          .describe("Tab id from zen_tabs_list."),
        query: z
          .string()
          .min(1)
          .max(1000)
          .describe("Literal text to find."),
        case_sensitive: z
          .boolean()
          .optional()
          .describe(
            "Defaults to false, folding case, diacritics and typographic punctuation."
          ),
        max_matches: z
          .number()
          .int()
          .min(1)
          .max(50)
          .optional()
          .describe("Maximum matches to return. Defaults to 20."),
        context_chars: z
          .number()
          .int()
          .min(0)
          .max(300)
          .optional()
          .describe(
            "Characters of context on each side of a match. Defaults to 120."
          ),
      },
      annotations: { readOnlyHint: false },
    },
    ({ tabId, query, case_sensitive, max_matches, context_chars }, extra) =>
      guarded(
        "zen_find_text",
        { tabId, query, case_sensitive, max_matches, context_chars },
        () =>
          runtime.findText({
            tabId,
            query,
            caseSensitive: case_sensitive,
            maxMatches: max_matches,
            contextChars: context_chars,
          }),
        { extra }
      )
  );

  server.registerTool(
    "zen_search_tabs",
    {
      outputSchema: TOOL_OUTPUT_SCHEMAS.zen_search_tabs,
      title: "Search open tabs",
      description:
        TOOL_DESCRIPTIONS.zen_search_tabs,
      inputSchema: {
        query: z
          .string()
          .min(1)
          .max(1000)
          .describe("Literal text to find."),
        space: z
          .string()
          .max(200)
          .optional()
          .describe("Only search tabs in this space id or name."),
        tab_ids: z
          .array(z.string().min(1))
          .max(30)
          .optional()
          .describe("Search only these tab ids instead of every open tab."),
        max_tabs: z
          .number()
          .int()
          .min(1)
          .max(30)
          .optional()
          .describe("Maximum tabs to search. Defaults to 20."),
        max_matches_per_tab: z
          .number()
          .int()
          .min(1)
          .max(20)
          .optional()
          .describe("Maximum matches returned per tab. Defaults to 5."),
        context_chars: z
          .number()
          .int()
          .min(0)
          .max(300)
          .optional()
          .describe(
            "Characters of context on each side of a match. Defaults to 80."
          ),
        case_sensitive: z
          .boolean()
          .optional()
          .describe("Match exact case and characters. Defaults to false."),
      },
      annotations: { readOnlyHint: false },
    },
    ({
      query,
      space,
      tab_ids,
      max_tabs,
      max_matches_per_tab,
      context_chars,
      case_sensitive,
    }, extra) =>
      guarded(
        "zen_search_tabs",
        {
          query,
          space,
          tab_ids,
          max_tabs,
          max_matches_per_tab,
          context_chars,
          case_sensitive,
        },
        () =>
          runtime.searchTabs({
            query,
            space,
            tabIds: tab_ids,
            maxTabs: max_tabs,
            maxMatchesPerTab: max_matches_per_tab,
            contextChars: context_chars,
            caseSensitive: case_sensitive,
          }),
        { extra }
      )
  );

}
