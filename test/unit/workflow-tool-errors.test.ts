import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { DEFAULT_CONFIG, type ZenMcpConfig } from "../../src/config.js";
import { createZenMcpServer } from "../../src/mcp/server.js";
import {
  attributeToolError,
  toolErrorAttribution,
} from "../../src/mcp/tool-error-attribution.js";
import {
  classifyWorkflowToolError,
  WORKFLOW_PRE_EXECUTION_CODES,
} from "../../src/zen/workflow-projection.js";
import {
  workflowExecutionRegistry,
} from "../../src/zen/workflow-executor.js";
import { ZenRuntime } from "../../src/zen/runtime.js";
import { fullPolicySnapshot } from "./policy-fixtures.js";

type ToolResult = {
  content: Array<{ type: string; text?: string }>;
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
};

interface Harness {
  client: Client;
  server: McpServer;
  runtime: ZenRuntime;
  close: () => Promise<void>;
}

async function createHarness(): Promise<Harness> {
  const dataDir = mkdtempSync(join(tmpdir(), "zen-mcp-workflow-tool-errors-"));
  const config: ZenMcpConfig = {
    ...DEFAULT_CONFIG,
    auditLog: false,
    autoLaunch: false,
    dataDir,
    toolSurface: "full",
  };
  const runtime = new ZenRuntime({ config });
  // Deny only opening tabs; workflow reads and writes stay allowed so a run
  // reaches the denied step and the invoker sees a pre-dispatch denial.
  const policy = fullPolicySnapshot({ capabilities: { "nav.open": "deny" } });
  const server = createZenMcpServer(runtime, config, policy);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "zen-mcp-workflow-tool-errors", version: "0.0.0" });
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  return {
    client,
    server,
    runtime,
    close: async () => {
      await client.close().catch(() => undefined);
      await server.close().catch(() => undefined);
      await runtime.shutdown().catch(() => undefined);
      rmSync(dataDir, { recursive: true, force: true });
    },
  };
}

async function callTool(
  client: Client,
  name: string,
  args: Record<string, unknown>
): Promise<ToolResult> {
  const result = await client.callTool({ name, arguments: args });
  assert.ok("content" in result, `${name} returned no content`);
  return result as unknown as ToolResult;
}

function textOf(result: ToolResult): string {
  return String(result.content[0]?.text ?? "");
}

describe("workflow tool error classification", () => {
  it("trusts a proven pre-dispatch attribution over the parsed code", () => {
    const pre = classifyWorkflowToolError(
      { code: "capability_denied", execution: "rejected_before_execution" },
      "capability_denied"
    );
    assert.deepEqual(pre, { notApplied: true, failureCode: "capability_denied" });
  });

  it("keeps a dispatched cancellation unknown even when its code is otherwise pre-execution", () => {
    // `cancelled` is in the pre-execution set, but this attempt already
    // dispatched, so late browser work may still commit.
    assert.ok(WORKFLOW_PRE_EXECUTION_CODES.has("cancelled"));
    const dispatched = classifyWorkflowToolError(
      { code: "cancelled", execution: "after_dispatch" },
      "cancelled"
    );
    assert.deepEqual(dispatched, { notApplied: false, failureCode: "cancelled" });
  });

  it("falls back to the known pre-execution codes when no attribution exists", () => {
    assert.deepEqual(
      classifyWorkflowToolError(null, "paused"),
      { notApplied: true, failureCode: "paused" }
    );
    assert.deepEqual(
      classifyWorkflowToolError(null, "connection_lost"),
      { notApplied: false, failureCode: "connection_lost" }
    );
    assert.deepEqual(classifyWorkflowToolError(null, null), {
      notApplied: false,
      failureCode: "tool_error",
    });
  });

  it("stores attribution on the exact result object without exposing a field", () => {
    const result = { content: [], isError: true };
    attributeToolError(result, "policy_denied", "rejected_before_execution");
    assert.deepEqual(toolErrorAttribution(result), {
      code: "policy_denied",
      execution: "rejected_before_execution",
    });
    assert.deepEqual(Object.keys(result), ["content", "isError"]);
    assert.equal(toolErrorAttribution({ content: [] }), null);
    assert.equal(toolErrorAttribution(null), null);
    assert.equal(toolErrorAttribution("text"), null);
  });
});

describe("workflow run over the guarded tool path", () => {
  it("blocks on a pre-dispatch policy denial instead of marking the step unknown", async () => {
    const harness = await createHarness();
    try {
      const saved = await callTool(harness.client, "zen_workflow_save", {
        workflow: {
          name: "Denied open",
          objective: "Prove a policy denial stays pending.",
          checkpointState: "active",
          steps: [
            { id: "open", tool: "zen_tabs_open", dependsOn: [], status: "pending" },
          ],
        },
      });
      assert.equal(saved.isError, undefined, textOf(saved));
      const workflow = saved.structuredContent?.workflow as
        | { id: string; revision: number }
        | undefined;
      assert.ok(workflow?.id);

      const result = await callTool(harness.client, "zen_workflow_run", {
        action: "run",
        workflowId: workflow.id,
        expectedRevision: workflow.revision,
        inputs: { open: { urls: ["https://example.com/article"] } },
      });
      assert.equal(result.isError, undefined, textOf(result));
      const content = result.structuredContent as Record<string, unknown>;
      assert.equal(content.outcome, "blocked");
      assert.equal(content.stopReason, "capability_denied");
      const steps = content.steps as Array<{ id: string; status: string }>;
      assert.equal(steps[0]?.status, "pending");
      const usage = content.usage as { stepsExecuted: number; stepsUnknown: number };
      assert.equal(usage.stepsExecuted, 1);
      assert.equal(usage.stepsUnknown, 0);
      const summary = content.workflow as {
        status: string;
        recoveryRequired: boolean;
      };
      assert.equal(summary.status, "blocked");
      assert.equal(summary.recoveryRequired, false);
    } finally {
      await harness.close();
    }
  });

  it("blocks a research save whose Evidence Mode citations exceed the tab budget", async () => {
    const harness = await createHarness();
    try {
      const saved = await callTool(harness.client, "zen_workflow_save", {
        workflow: {
          name: "Evidence tab budget",
          objective: "Prove Evidence Mode tabs are gated before dispatch.",
          checkpointState: "active",
          limits: { maxTabsCreated: 0, maxSourcesCollected: 10 },
          steps: [
            { id: "save", tool: "zen_research_save", dependsOn: [], status: "pending" },
          ],
        },
      });
      assert.equal(saved.isError, undefined, textOf(saved));
      const workflow = saved.structuredContent?.workflow as
        | { id: string; revision: number }
        | undefined;
      assert.ok(workflow?.id);

      const result = await callTool(harness.client, "zen_workflow_run", {
        action: "run",
        workflowId: workflow.id,
        expectedRevision: workflow.revision,
        inputs: {
          save: {
            project: {
              name: "Budget check",
              question: "Are Evidence Mode tabs budgeted?",
              status: "in_progress",
              sources: [
                {
                  url: "https://example.com/article",
                  sourceType: "primary",
                  quality: "unknown",
                  relevance: "unknown",
                },
              ],
              claims: [
                {
                  id: "c1",
                  text: "A claim with one quotation.",
                  kind: "source_reported",
                  evidence: [
                    {
                      sourceUrl: "https://example.com/article",
                      quote: "An exact quotation.",
                    },
                  ],
                },
              ],
              relationships: [],
            },
          },
        },
      });
      assert.equal(result.isError, undefined, textOf(result));
      const content = result.structuredContent as Record<string, unknown>;
      assert.equal(content.outcome, "blocked");
      assert.equal(content.stopReason, "workflow_resource_limit");
      const steps = content.steps as Array<{ id: string; status: string }>;
      assert.equal(steps[0]?.status, "pending");
      const usage = content.usage as { stepsExecuted: number; tabsCreated: number };
      assert.equal(usage.stepsExecuted, 1);
      assert.equal(usage.tabsCreated, 0);
    } finally {
      await harness.close();
    }
  });

  it("rejects an agent checkpoint edit while a local run owns the workflow", async () => {
    const harness = await createHarness();
    try {
      const saved = await callTool(harness.client, "zen_workflow_save", {
        workflow: {
          name: "Running edit guard",
          objective: "Prove an edit cannot race the executor.",
          checkpointState: "active",
          steps: [
            { id: "status", tool: "zen_status", dependsOn: [], status: "pending" },
          ],
        },
      });
      assert.equal(saved.isError, undefined, textOf(saved));
      const workflow = saved.structuredContent?.workflow as
        | { id: string; revision: number; name: string; objective: string }
        | undefined;
      assert.ok(workflow?.id);

      const unregister = workflowExecutionRegistry.register(
        workflow.id,
        new AbortController()
      );
      try {
        const edited = await callTool(harness.client, "zen_workflow_save", {
          workflow: {
            workflowId: workflow.id,
            expectedRevision: workflow.revision,
            name: workflow.name,
            objective: workflow.objective,
            checkpointState: "active",
            steps: [
              {
                id: "status",
                tool: "zen_status",
                dependsOn: [],
                status: "completed",
                resolution: "observed_completed",
                outputs: { windowId: "w1" },
              },
            ],
          },
        });
        assert.equal(edited.isError, true);
        assert.match(textOf(edited), /running locally/);
      } finally {
        unregister();
      }

      const after = await callTool(harness.client, "zen_workflow_save", {
        workflow: {
          workflowId: workflow.id,
          expectedRevision: workflow.revision,
          name: workflow.name,
          objective: workflow.objective,
          checkpointState: "active",
          steps: [
            {
              id: "status",
              tool: "zen_status",
              dependsOn: [],
              status: "completed",
              resolution: "observed_completed",
              outputs: { windowId: "w1" },
            },
          ],
        },
      });
      assert.equal(after.isError, undefined, textOf(after));
    } finally {
      await harness.close();
    }
  });
});
