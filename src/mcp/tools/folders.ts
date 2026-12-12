import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { TOOL_DESCRIPTIONS } from "../descriptions.js";
import { TOOL_OUTPUT_SCHEMAS } from "../output-schemas.js";
import { MAX_TAB_IDS_PER_CALL, type ToolDeps } from "../tool-context.js";

/** Folders tools. */
export function registerFolderTools(
  server: McpServer,
  deps: ToolDeps
): void {
  const { runtime, guarded } = deps;

  server.registerTool(
    "zen_folders_list",
    {
      outputSchema: TOOL_OUTPUT_SCHEMAS.zen_folders_list,
      title: "List Zen folders",
      description:
        TOOL_DESCRIPTIONS.zen_folders_list,
      inputSchema: {},
      annotations: { readOnlyHint: false },
    },
    (_args, extra) =>
      guarded(
        "zen_folders_list",
        {},
        async () => {
          await runtime.connect();
          return runtime.hub.listFolders();
        },
        { extra }
      )
  );

  server.registerTool(
    "zen_folder_create",
    {
      outputSchema: TOOL_OUTPUT_SCHEMAS.zen_folder_create,
      title: "Create a folder",
      description:
        TOOL_DESCRIPTIONS.zen_folder_create,
      inputSchema: {
        label: z.string().min(1).describe("Folder label."),
        tabIds: z
          .array(z.string().min(1))
          .max(MAX_TAB_IDS_PER_CALL)
          .optional()
          .describe(
            `Tabs to move into the folder. At most ${MAX_TAB_IDS_PER_CALL} per call.`
          ),
        space: z
          .string()
          .optional()
          .describe("Space id or name. Defaults to the tabs' space or the active space."),
        collapsed: z.boolean().optional().describe("Create the folder collapsed."),
      },
      annotations: { readOnlyHint: false },
    },
    ({ label, tabIds, space, collapsed }, extra) =>
      guarded(
        "zen_folder_create",
        { label, tabIds, space, collapsed },
        async () => {
          await runtime.connect();
          return runtime.hub.createFolder({ label, tabIds, space, collapsed });
        },
        { extra }
      )
  );

  server.registerTool(
    "zen_folder_add_tabs",
    {
      outputSchema: TOOL_OUTPUT_SCHEMAS.zen_folder_add_tabs,
      title: "Add tabs to a folder",
      description:
        TOOL_DESCRIPTIONS.zen_folder_add_tabs,
      inputSchema: {
        folderId: z.string().min(1).describe("Folder id from zen_folders_list."),
        tabIds: z
          .array(z.string().min(1))
          .min(1)
          .max(MAX_TAB_IDS_PER_CALL)
          .describe(
            `Tab ids to move. At most ${MAX_TAB_IDS_PER_CALL} per call.`
          ),
      },
      annotations: { readOnlyHint: false },
    },
    ({ folderId, tabIds }, extra) =>
      guarded(
        "zen_folder_add_tabs",
        { folderId, tabIds },
        async () => {
          await runtime.connect();
          return runtime.hub.addTabsToFolder({ folderId, tabIds });
        },
        { extra }
      )
  );

}
