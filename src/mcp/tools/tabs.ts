import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { TOOL_DESCRIPTIONS } from "../descriptions.js";
import { TOOL_OUTPUT_SCHEMAS } from "../output-schemas.js";
import { MAX_TAB_IDS_PER_CALL, type ToolDeps } from "../tool-context.js";

/** Tabs tools. */
export function registerTabTools(
  server: McpServer,
  deps: ToolDeps
): void {
  const { runtime, guarded } = deps;

  server.registerTool(
    "zen_tabs_list",
    {
      outputSchema: TOOL_OUTPUT_SCHEMAS.zen_tabs_list,
      title: "List Zen tabs",
      description:
        TOOL_DESCRIPTIONS.zen_tabs_list,
      inputSchema: {
        space: z
          .string()
          .optional()
          .describe("Only tabs in this space, by id or name."),
        query: z
          .string()
          .optional()
          .describe("Case-insensitive substring matched against title and URL."),
        pinnedOnly: z
          .boolean()
          .optional()
          .describe("Only tabs that are pinned or inside a folder."),
        limit: z.number().int().min(1).max(2000).optional(),
      },
      annotations: { readOnlyHint: false },
    },
    ({ space, query, pinnedOnly, limit }, extra) =>
      guarded(
        "zen_tabs_list",
        { space, query, pinnedOnly, limit },
        async () => {
          await runtime.connect();
          return runtime.hub.listTabs({ space, query, pinnedOnly, limit });
        },
        { extra }
      )
  );

  server.registerTool(
    "zen_tabs_open",
    {
      outputSchema: TOOL_OUTPUT_SCHEMAS.zen_tabs_open,
      title: "Open tabs in a space",
      description:
        TOOL_DESCRIPTIONS.zen_tabs_open,
      inputSchema: {
        urls: z
          .array(z.string().min(1))
          .min(1)
          .max(30)
          .describe("HTTP(S) or about: URLs."),
        space: z
          .string()
          .optional()
          .describe("Space id or name. Defaults to the active space."),
        background: z
          .boolean()
          .optional()
          .describe("Do not select the new tabs. Defaults to true."),
        switchTo: z
          .boolean()
          .optional()
          .describe("Switch to the target space after opening. Defaults to false."),
        folderId: z
          .string()
          .optional()
          .describe("Put the new tabs into this folder (same space required)."),
        container: z
          .union([z.string(), z.number().int()])
          .optional()
          .describe("Firefox container name or id for the new tabs."),
      },
      annotations: { readOnlyHint: false },
    },
    ({ urls, space, background, switchTo, folderId, container }, extra) =>
      guarded(
        "zen_tabs_open",
        { urls, space, background, switchTo, folderId, container },
        async () => {
          await runtime.connect();
          return runtime.hub.openTabs({
            urls,
            space,
            background: background !== false,
            switchTo,
            folderId,
            container,
          });
        },
        { extra }
      )
  );

  server.registerTool(
    "zen_tabs_close",
    {
      outputSchema: TOOL_OUTPUT_SCHEMAS.zen_tabs_close,
      title: "Close tabs",
      description:
        TOOL_DESCRIPTIONS.zen_tabs_close,
      inputSchema: {
        tabIds: z
          .array(z.string().min(1))
          .min(1)
          .max(MAX_TAB_IDS_PER_CALL)
          .describe(`Tab ids from zen_tabs_list. At most ${MAX_TAB_IDS_PER_CALL} per call.`),
      },
      annotations: { readOnlyHint: false, destructiveHint: true },
    },
    ({ tabIds }, extra) =>
      guarded(
        "zen_tabs_close",
        { tabIds },
        async () => {
          await runtime.connect();
          return runtime.hub.closeTabs({ tabIds });
        },
        { extra }
      )
  );

  server.registerTool(
    "zen_tab_select",
    {
      outputSchema: TOOL_OUTPUT_SCHEMAS.zen_tab_select,
      title: "Select a tab",
      description:
        TOOL_DESCRIPTIONS.zen_tab_select,
      inputSchema: {
        tabId: z.string().min(1).describe("Tab id from zen_tabs_list."),
        focusWindow: z
          .boolean()
          .optional()
          .describe("Also raise the Zen window. Defaults to false."),
      },
      annotations: { readOnlyHint: false },
    },
    ({ tabId, focusWindow }, extra) =>
      guarded(
        "zen_tab_select",
        { tabId, focusWindow },
        async () => {
          await runtime.connect();
          return runtime.hub.selectTab({ tabId, focusWindow });
        },
        { extra }
      )
  );

  server.registerTool(
    "zen_glance",
    {
      outputSchema: TOOL_OUTPUT_SCHEMAS.zen_glance,
      title: "Preview a URL in Zen Glance",
      description:
        TOOL_DESCRIPTIONS.zen_glance,
      inputSchema: {
        url: z
          .string()
          .optional()
          .describe("HTTP(S) URL to preview."),
        tabId: z
          .string()
          .optional()
          .describe("Preview this open tab's URL instead."),
        container: z
          .union([z.string(), z.number().int()])
          .optional()
          .describe("Firefox container name or id for a new URL."),
        width: z.number().int().min(320).max(2560).optional(),
        height: z.number().int().min(240).max(1600).optional(),
      },
      annotations: { readOnlyHint: false },
    },
    ({ url, tabId, container, width, height }, extra) =>
      guarded(
        "zen_glance",
        { url, tabId, container },
        async () => {
          if (!url && !tabId) {
            throw new Error("Provide either a url or a tabId to preview");
          }
          await runtime.connect();
          return runtime.hub.openGlance({
            url,
            tabId,
            container,
            width,
            height,
          });
        },
        {
          urls: async () => {
            const resolved: string[] = [];
            if (url) resolved.push(url);
            if (tabId) {
              await runtime.connect();
              const found = await runtime.findTab(tabId);
              if (found) resolved.push(found.tab.url);
            }
            return resolved;
          },
          extra,
        }
      )
  );

  server.registerTool(
    "zen_split_view",
    {
      outputSchema: TOOL_OUTPUT_SCHEMAS.zen_split_view,
      title: "Split tabs side by side",
      description:
        TOOL_DESCRIPTIONS.zen_split_view,
      inputSchema: {
        tabIds: z
          .array(z.string().min(1))
          .min(2)
          .max(4)
          .describe("Tabs from the active space."),
        gridType: z
          .enum(["grid", "hsep", "vsep"])
          .optional()
          .describe("Layout. Defaults to grid."),
        activate: z
          .boolean()
          .optional()
          .describe("Show the split immediately. Defaults to true."),
      },
      annotations: { readOnlyHint: false },
    },
    ({ tabIds, gridType, activate }, extra) =>
      guarded(
        "zen_split_view",
        { tabIds, gridType, activate },
        async () => {
          await runtime.connect();
          return runtime.hub.openSplit({ tabIds, gridType, activate });
        },
        { extra }
      )
  );

  server.registerTool(
    "zen_split_close",
    {
      outputSchema: TOOL_OUTPUT_SCHEMAS.zen_split_close,
      title: "Close a split view",
      description:
        TOOL_DESCRIPTIONS.zen_split_close,
      inputSchema: {
        tabId: z
          .string()
          .optional()
          .describe("A tab in the split. Defaults to the selected tab."),
      },
      annotations: { readOnlyHint: false },
    },
    ({ tabId }, extra) =>
      guarded(
        "zen_split_close",
        { tabId },
        async () => {
          await runtime.connect();
          return runtime.hub.closeSplit({ tabId });
        },
        { extra }
      )
  );

  server.registerTool(
    "zen_pin_tabs",
    {
      outputSchema: TOOL_OUTPUT_SCHEMAS.zen_pin_tabs,
      title: "Pin or unpin tabs",
      description:
        TOOL_DESCRIPTIONS.zen_pin_tabs,
      inputSchema: {
        tabIds: z.array(z.string().min(1)).min(1).max(30),
        pinned: z.boolean().optional().describe("Defaults to true."),
      },
      annotations: { readOnlyHint: false },
    },
    ({ tabIds, pinned }, extra) =>
      guarded(
        "zen_pin_tabs",
        { tabIds, pinned },
        async () => {
          await runtime.connect();
          return runtime.hub.pinTabs({ tabIds, pinned: pinned !== false });
        },
        { extra }
      )
  );

  server.registerTool(
    "zen_essentials",
    {
      outputSchema: TOOL_OUTPUT_SCHEMAS.zen_essentials,
      title: "Add or remove essentials",
      description:
        TOOL_DESCRIPTIONS.zen_essentials,
      inputSchema: {
        action: z.enum(["add", "remove"]),
        tabIds: z.array(z.string().min(1)).min(1).max(20),
      },
      annotations: { readOnlyHint: false },
    },
    ({ action, tabIds }, extra) =>
      guarded(
        "zen_essentials",
        { action, tabIds },
        async () => {
          await runtime.connect();
          return action === "add"
            ? runtime.hub.addEssentials({ tabIds })
            : runtime.hub.removeEssentials({ tabIds });
        },
        { extra }
      )
  );

  server.registerTool(
    "zen_containers_list",
    {
      outputSchema: TOOL_OUTPUT_SCHEMAS.zen_containers_list,
      title: "List Firefox containers",
      description:
        TOOL_DESCRIPTIONS.zen_containers_list,
      inputSchema: {},
      annotations: { readOnlyHint: false },
    },
    (_args, extra) =>
      guarded(
        "zen_containers_list",
        {},
        async () => {
          await runtime.connect();
          return runtime.hub.listContainers();
        },
        { extra }
      )
  );

}
