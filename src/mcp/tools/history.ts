import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { TOOL_DESCRIPTIONS } from "../descriptions.js";
import { TOOL_OUTPUT_SCHEMAS } from "../output-schemas.js";
import type { ToolDeps } from "../tool-context.js";

/** History and bookmarks tools. */
export function registerHistoryTools(
  server: McpServer,
  deps: ToolDeps
): void {
  const { runtime, guarded } = deps;

  server.registerTool(
    "zen_history_search",
    {
      outputSchema: TOOL_OUTPUT_SCHEMAS.zen_history_search,
      title: "Search history",
      description:
        TOOL_DESCRIPTIONS.zen_history_search,
      inputSchema: {
        query: z.string().optional().describe("Substring of the title or URL. Empty lists recent pages."),
        sinceDays: z
          .number()
          .int()
          .min(0)
          .optional()
          .describe("Only visits within this many days."),
        domain: z
          .string()
          .optional()
          .describe("Only entries on this domain, including its subdomains."),
        groupByDomain: z
          .boolean()
          .optional()
          .describe("Also return entries grouped by domain."),
        limit: z.number().int().min(1).max(100).optional(),
      },
      annotations: { readOnlyHint: false },
    },
    ({ query, sinceDays, domain, groupByDomain, limit }, extra) =>
      guarded(
        "zen_history_search",
        { query, sinceDays, domain, groupByDomain, limit },
        async () => {
          await runtime.connect();
          return runtime.hub.searchHistory({
            query,
            sinceDays,
            domain,
            groupByDomain,
            limit,
          });
        },
        { extra }
      )
  );

  server.registerTool(
    "zen_history_recently_closed",
    {
      outputSchema: TOOL_OUTPUT_SCHEMAS.zen_history_recently_closed,
      title: "Recently closed tabs",
      description:
        TOOL_DESCRIPTIONS.zen_history_recently_closed,
      inputSchema: {},
      annotations: { readOnlyHint: false },
    },
    (_args, extra) =>
      guarded(
        "zen_history_recently_closed",
        {},
        async () => {
          await runtime.connect();
          return runtime.hub.recentlyClosed();
        },
        { extra }
      )
  );

  server.registerTool(
    "zen_bookmarks_search",
    {
      outputSchema: TOOL_OUTPUT_SCHEMAS.zen_bookmarks_search,
      title: "Search bookmarks",
      description:
        TOOL_DESCRIPTIONS.zen_bookmarks_search,
      inputSchema: {
        query: z.string().optional().describe("Substring of the title or URL."),
        limit: z.number().int().min(1).max(100).optional(),
      },
      annotations: { readOnlyHint: false },
    },
    ({ query, limit }, extra) =>
      guarded(
        "zen_bookmarks_search",
        { query, limit },
        async () => {
          await runtime.connect();
          return runtime.hub.searchBookmarks({ query, limit });
        },
        { extra }
      )
  );

}
