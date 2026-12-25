import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { TOOL_DESCRIPTIONS } from "../descriptions.js";
import { TOOL_OUTPUT_SCHEMAS } from "../output-schemas.js";
import { imageResult, type ToolDeps } from "../tool-context.js";

/**
 * Opt-in viewport screenshot. The policy capability is explicit-allow only, and
 * the tab URL is checked before the capture. No image is persisted.
 */
export function registerScreenshotTools(
  server: McpServer,
  deps: ToolDeps
): void {
  const { runtime, guarded } = deps;

  server.registerTool(
    "zen_screenshot",
    {
      outputSchema: TOOL_OUTPUT_SCHEMAS.zen_screenshot,
      title: "Capture the visible tab",
      description: TOOL_DESCRIPTIONS.zen_screenshot,
      inputSchema: {
        tabId: z
          .string()
          .min(1)
          .max(200)
          .describe("Tab id from zen_tabs_list."),
        format: z
          .enum(["png", "jpeg"])
          .optional()
          .describe("Image format. Defaults to png."),
        maxWidth: z
          .number()
          .int()
          .min(320)
          .max(2560)
          .optional()
          .describe("Target width in CSS pixels. Defaults to 1600."),
        quality: z
          .number()
          .int()
          .min(10)
          .max(100)
          .optional()
          .describe("JPEG quality. Ignored for PNG."),
      },
      annotations: { readOnlyHint: true },
    },
    ({ tabId, format, maxWidth, quality }, extra) => {
      let resolvedUrl: string | undefined;
      return guarded(
        "zen_screenshot",
        { tabId, format, maxWidth, quality },
        async ({ signal }) => {
          const found = await runtime.findTab(tabId);
          if (!found) {
            throw new Error(
              "No open tab matches that id. Call zen_tabs_list again; tab ids are stable only while the tab is open."
            );
          }
          resolvedUrl = found.tab.url;
          const shot = await runtime.captureScreenshot({
            tabId,
            ...(format !== undefined ? { format } : {}),
            ...(maxWidth !== undefined ? { maxWidth } : {}),
            ...(quality !== undefined ? { quality } : {}),
            signal,
          });
          return imageResult(shot.data, shot.mimeType, {
            tabId,
            url: shot.url,
            title: shot.title,
            width: shot.width,
            height: shot.height,
            bytes: shot.bytes,
            format: shot.format,
            maxWidth: maxWidth ?? 1600,
          });
        },
        {
          extra,
          urls: async () => {
            if (resolvedUrl) return [resolvedUrl];
            const found = await runtime.findTab(tabId);
            return found ? [found.tab.url] : [];
          },
        }
      );
    }
  );
}
