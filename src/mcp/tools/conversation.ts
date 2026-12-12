import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { TOOL_DESCRIPTIONS } from "../descriptions.js";
import { TOOL_OUTPUT_SCHEMAS } from "../output-schemas.js";
import type { ActivityTone, UiOption } from "../../shared/protocol.js";
import type { ToolDeps } from "../tool-context.js";

/** In-browser conversation tools. */
export function registerConversationTools(
  server: McpServer,
  deps: ToolDeps
): void {
  const { runtime, guarded, config } = deps;

  server.registerTool(
    "zen_ask",
    {
      outputSchema: TOOL_OUTPUT_SCHEMAS.zen_ask,
      title: "Ask the user in Zen",
      description:
        TOOL_DESCRIPTIONS.zen_ask,
      inputSchema: {
        question: z.string().min(1).max(500).describe("The question, one or two sentences."),
        options: z
          .array(
            z.object({
              label: z.string().min(1).max(120).describe("Option text."),
              description: z.string().max(300).optional().describe("Optional helper text."),
              value: z
                .string()
                .max(500)
                .optional()
                .describe("Value sent back instead of the label."),
            })
          )
          .max(6)
          .optional()
          .describe("Answer choices. Omit for a freeform-only question."),
        context: z
          .string()
          .max(600)
          .optional()
          .describe("Short background shown above the question."),
        waitSeconds: z
          .number()
          .int()
          .min(0)
          .max(600)
          .optional()
          .describe(
            `How long to wait for an answer. Defaults to ${config.askTimeoutSeconds}s; 0 returns immediately.`
          ),
        allowFreeform: z
          .boolean()
          .optional()
          .describe("Let the user type an answer. Defaults to true."),
        multiSelect: z
          .boolean()
          .optional()
          .describe("Allow selecting several options. Defaults to false."),
      },
      annotations: { readOnlyHint: false, openWorldHint: false },
    },
    ({ question, options, context, waitSeconds, allowFreeform, multiSelect }, extra) =>
      guarded(
        "zen_ask",
        { question, options, context, waitSeconds, allowFreeform, multiSelect },
        () =>
          runtime.ask(question, (options ?? []) as UiOption[], {
            context,
            waitSeconds: waitSeconds ?? config.askTimeoutSeconds,
            allowFreeform,
            multiSelect,
          }),
        { extra }
      )
  );

  server.registerTool(
    "zen_answers",
    {
      outputSchema: TOOL_OUTPUT_SCHEMAS.zen_answers,
      title: "Collect in-browser answers",
      description:
        TOOL_DESCRIPTIONS.zen_answers,
      inputSchema: {},
      annotations: { readOnlyHint: true },
    },
    (_args, extra) =>
      guarded("zen_answers", {}, () => runtime.answers(), { extra })
  );

  server.registerTool(
    "zen_notify",
    {
      outputSchema: TOOL_OUTPUT_SCHEMAS.zen_notify,
      title: "Show a status card in Zen",
      description:
        TOOL_DESCRIPTIONS.zen_notify,
      inputSchema: {
        title: z.string().min(1).max(160).describe("Short headline."),
        detail: z.string().max(600).optional().describe("One or two lines of detail."),
        tone: z
          .enum(["info", "success", "warning"])
          .optional()
          .describe("Visual tone. Defaults to info."),
        space: z
          .string()
          .optional()
          .describe("Space id or name for the action button."),
        actionLabel: z
          .string()
          .max(60)
          .optional()
          .describe("Button text, for example \"Open PR space\"."),
        autoHideMs: z
          .number()
          .int()
          .min(0)
          .max(120000)
          .optional()
          .describe("Hide after this long. Defaults to 12000; 0 keeps it until dismissed."),
      },
      annotations: { readOnlyHint: false, openWorldHint: false },
    },
    ({ title, detail, tone, space, actionLabel, autoHideMs }, extra) =>
      guarded(
        "zen_notify",
        { title, detail, tone, space, actionLabel, autoHideMs },
        () =>
          runtime.notify({
            title,
            detail,
            tone: tone as ActivityTone | undefined,
            action: space ? { label: actionLabel ?? "Open space", space } : undefined,
            autoHideMs,
          }),
        { extra }
      )
  );

}
