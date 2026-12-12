import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";

/**
 * The SDK keeps registered tools in a plain map and exposes the validation and
 * execution helpers the discovery gateway needs. This module is the only place
 * that reaches into that private surface, so an SDK upgrade has one file to
 * adapt instead of several.
 */
export type RegisteredToolEntry = {
  description?: string;
  inputSchema?: unknown;
  outputSchema?: unknown;
  handler: (args: unknown, extra: unknown) => unknown;
  enabled: boolean;
};

export type McpServerInternals = {
  _registeredTools: Record<string, RegisteredToolEntry>;
  _registeredPrompts: Record<string, { description?: string }>;
  _registeredResources: Record<string, { title?: string; name?: string }>;
  validateToolInput: (
    tool: RegisteredToolEntry,
    args: unknown,
    name: string
  ) => Promise<Record<string, unknown>>;
  executeToolHandler: (
    tool: RegisteredToolEntry,
    args: Record<string, unknown>,
    extra: unknown
  ) => Promise<unknown>;
};

export type ProtocolInternals = {
  _requestHandlers: Map<
    string,
    (request: unknown, extra: unknown) => unknown
  >;
};

export function createSdkInternals(server: McpServer): McpServerInternals {
  return server as unknown as McpServerInternals;
}

export function protocolInternals(server: McpServer): ProtocolInternals {
  return server.server as unknown as ProtocolInternals;
}

/**
 * The SDK adds `$schema` and the default `additionalProperties: {}` to every
 * node of a converted schema. Neither changes validation, and both are repeated
 * in every tool definition an agent has to carry, so drop them from the
 * `tools/list` view only. Calling a tool still validates against the Zod
 * schemas.
 */
export function compactSchemaNode(node: unknown): void {
  if (Array.isArray(node)) {
    for (const entry of node) compactSchemaNode(entry);
    return;
  }
  if (!node || typeof node !== "object") return;
  const record = node as Record<string, unknown>;
  delete record.$schema;
  const additional = record.additionalProperties;
  if (
    additional &&
    typeof additional === "object" &&
    Object.keys(additional).length === 0
  ) {
    delete record.additionalProperties;
  }
  for (const value of Object.values(record)) compactSchemaNode(value);
}

export function compactSchemaLists(server: McpServer): void {
  const protocol = protocolInternals(server);
  const original = protocol._requestHandlers.get("tools/list");
  if (!original) return;
  server.server.setRequestHandler(ListToolsRequestSchema, async (request, extra) => {
    const result = (await original(request, extra)) as {
      tools?: Array<{ inputSchema?: unknown; outputSchema?: unknown }>;
    };
    for (const tool of result.tools ?? []) {
      compactSchemaNode(tool.inputSchema);
      compactSchemaNode(tool.outputSchema);
    }
    return result as never;
  });
}

export function invalidArgsMessage(tool: string, error: unknown): string {
  const raw = String((error as Error)?.message ?? error).slice(0, 1_000);
  return raw || `Invalid arguments for tool "${tool}".`;
}
