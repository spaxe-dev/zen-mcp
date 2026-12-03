import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { prepareWorkflowSave, WorkflowStore, workflowSaveInputSchema } from "../../src/zen/workflows.js";

function input(overrides: Record<string, unknown> = {}) {
  return workflowSaveInputSchema.parse({
    name: "Compare approaches",
    objective: "Compare three approaches using source evidence.",
    checkpointState: "active",
    steps: [
      { id: "space", tool: "zen_space_create", dependsOn: [], status: "pending" },
      { id: "sources", tool: "zen_tabs_open", dependsOn: ["space"], status: "pending" },
      { id: "read", tool: "zen_read_pages", dependsOn: ["sources"], status: "pending" },
    ],
    ...overrides,
  });
}

function withStore(run: (store: WorkflowStore, dir: string) => void): void {
  const root = existsOnD() ? "D:/Temp" : tmpdir();
  const dir = mkdtempSync(join(root, "zen-mcp-workflows-"));
  try {
    run(new WorkflowStore(dir), dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function existsOnD(): boolean {
  return process.platform === "win32" && existsSync("D:/Temp");
}

describe("workflow checkpoint preparation", () => {
  it("validates topological dependencies and rejects unknown operations or arguments", () => {
    assert.deepEqual(prepareWorkflowSave(input()).orderedStepIds, ["space", "sources", "read"]);
    assert.throws(() => workflowSaveInputSchema.parse({
      ...input(), steps: [{ id: "bad", tool: "zen_click", dependsOn: [], status: "pending" }],
    }), /Invalid option/);
    assert.throws(() => workflowSaveInputSchema.parse({
      ...input(), steps: [{ ...input().steps[0], args: { url: "https://example.com" } }],
    }), /Unrecognized key/);
    assert.throws(() => prepareWorkflowSave(input({
      steps: [
        { id: "a", tool: "zen_status", dependsOn: ["b"], status: "pending" },
        { id: "b", tool: "zen_status", dependsOn: ["a"], status: "pending" },
      ],
    })), /acyclic/);
    assert.throws(() => prepareWorkflowSave(input({
      steps: [{ id: "a", tool: "zen_status", dependsOn: ["missing"], status: "pending" }],
    })), /unknown dependency/);
    assert.throws(() => prepareWorkflowSave(input({
      steps: [
        { id: "a", tool: "zen_status", dependsOn: [], status: "pending" },
        { id: "a", tool: "zen_status", dependsOn: [], status: "pending" },
      ],
    })), /Duplicate/);
    assert.throws(() => prepareWorkflowSave(input({
      steps: [{ id: "a", tool: "zen_status", dependsOn: [], status: "running" }],
    })), /new workflow must start/);
  });
});

describe("WorkflowStore", () => {
  it("persists bounded plans, optimistic revisions and agent-reported outcomes", () => {
    withStore((store, dir) => {
      const first = store.save(prepareWorkflowSave(input()));
      assert.equal(first.revision, 1);
      assert.equal(first.status, "planned");
      assert.deepEqual(store.list().map((entry) => entry.id), [first.id]);
      const markedSpace = store.save(prepareWorkflowSave(input({
        workflowId: first.id,
        expectedRevision: first.revision,
        spaceId: "space-123",
        steps: [
          { ...input().steps[0], status: "completed", resultReference: { kind: "space", id: "space-123" } },
          input().steps[1],
          input().steps[2],
        ],
      })));
      assert.equal(markedSpace.revision, 2);
      assert.equal(markedSpace.status, "in_progress");
      assert.equal(markedSpace.steps[0]?.statusProvenance, "agent_reported");
      assert.throws(() => store.save(prepareWorkflowSave(input({
        workflowId: first.id, expectedRevision: 1,
      }))), /revision changed/);
      assert.throws(() => store.save(prepareWorkflowSave(input({
        workflowId: first.id, expectedRevision: 2,
        steps: [
          { ...input().steps[0], status: "completed" },
          { ...input().steps[1], status: "completed" },
        ],
      }))), /cannot be removed/);
      const text = readFileSync(join(dir, "workflows.json"), "utf8");
      assert.doesNotMatch(text, /"args"|https:\/\//);
      assert.equal(JSON.parse(text).workflows[0].revision, 2);
    });
  });

  it("requires explicit recovery resolution and never resets a completed step", () => {
    withStore((store) => {
      const first = store.save(prepareWorkflowSave(input()));
      const running = store.save(prepareWorkflowSave(input({
        workflowId: first.id,
        expectedRevision: 1,
        steps: [
          { ...input().steps[0], status: "completed" },
          { ...input().steps[1], status: "running" },
          input().steps[2],
        ],
      })));
      assert.equal(running.status, "recovery_required");
      assert.deepEqual(running.interruptedStepIds, ["sources"]);
      assert.throws(() => store.save(prepareWorkflowSave(input({
        workflowId: first.id, expectedRevision: 2,
        steps: [
          { ...input().steps[0], status: "completed" },
          { ...input().steps[1], status: "completed" },
          input().steps[2],
        ],
      }))), /needs an observed settlement/);

      const unknown = store.save(prepareWorkflowSave(input({
        workflowId: first.id,
        expectedRevision: 2,
        steps: [
          { ...input().steps[0], status: "completed" },
          { ...input().steps[1], status: "unknown" },
          input().steps[2],
        ],
      })));
      assert.equal(unknown.status, "recovery_required");
      assert.throws(() => store.save(prepareWorkflowSave(input({
        workflowId: first.id,
        expectedRevision: 3,
        steps: [
          { ...input().steps[0], status: "completed" },
          { ...input().steps[1], status: "pending" },
          input().steps[2],
        ],
      }))), /explicit resolution/);

      const resolved = store.save(prepareWorkflowSave(input({
        workflowId: first.id,
        expectedRevision: 3,
        steps: [
          { ...input().steps[0], status: "completed" },
          { ...input().steps[1], status: "pending", resolution: "observed_not_applied" },
          input().steps[2],
        ],
      })));
      assert.equal(resolved.status, "in_progress");
      assert.throws(() => store.save(prepareWorkflowSave(input({
        workflowId: first.id,
        expectedRevision: 4,
        steps: [
          { ...input().steps[0], status: "pending" },
          { ...input().steps[1], status: "pending" },
          input().steps[2],
        ],
      }))), /Terminal workflow step space cannot be replayed or reset/);
    });
  });

  it("allows one resume attempt beyond the retry budget and no more", () => {
    const workflowId = "00000000-0000-4000-8000-000000000000";
    const steps = (attempts: number) => [
      { id: "space", tool: "zen_space_create" as const, dependsOn: [], status: "pending" as const, attempts },
    ];
    prepareWorkflowSave(input({ workflowId, expectedRevision: 1, steps: steps(2) }));
    assert.throws(
      () => prepareWorkflowSave(input({ workflowId, expectedRevision: 1, steps: steps(3) })),
      /allows 2/
    );
  });

  it("enforces the checkpoint limit against the exact pretty-written form", () => {
    withStore((store, dir) => {
      const steps = Array.from({ length: 25 }, (_, index) => ({
        id: `s${index}`,
        tool: "zen_status" as const,
        dependsOn: [],
        status: "pending" as const,
      }));
      const objective = `Size the checkpoint against its persisted form. ${"x".repeat(850)}`;
      store.save(prepareWorkflowSave(input({ objective, steps })));
      const raw = (JSON.parse(readFileSync(join(dir, "workflows.json"), "utf8")) as {
        workflows: Array<Record<string, unknown> & { limits: Record<string, number> }>;
      }).workflows[0]!;
      const sizes = (limit: number) => {
        const copy = JSON.parse(JSON.stringify(raw)) as typeof raw;
        copy.limits = { ...copy.limits, maxCheckpointBytes: limit };
        const wrapper = { version: 1, workflows: [copy] };
        return {
          compact: Buffer.byteLength(JSON.stringify(wrapper), "utf8"),
          pretty: Buffer.byteLength(`${JSON.stringify(wrapper, null, 2)}\n`, "utf8"),
        };
      };
      // Find a byte limit between the compact and pretty sizes, so only a
      // pretty-form measurement rejects it.
      let limit = 4_096;
      for (let index = 0; index < 6; index += 1) {
        const { compact, pretty } = sizes(limit);
        limit = Math.floor((compact + pretty) / 2);
      }
      const chosen = sizes(limit);
      assert.ok(chosen.compact < limit && limit < chosen.pretty);
      assert.ok(limit >= 4_096);

      const tight = new WorkflowStore(mkdtempSync(join(dir, "tight-")));
      assert.throws(
        () => tight.save(prepareWorkflowSave(input({
          objective,
          steps,
          limits: { maxCheckpointBytes: limit },
        }))),
        /would exceed/
      );
    });
  });

  it("rejects cancellation while a step is in flight and detects corrupt persistence", () => {
    withStore((store, dir) => {
      assert.throws(() => prepareWorkflowSave(input({
        checkpointState: "cancelled",
        steps: [{ id: "a", tool: "zen_status", dependsOn: [], status: "running" }],
      })), /cannot contain a running step/);
      writeFileSync(join(dir, "workflows.json"), "{invalid");
      assert.throws(() => store.list(), /Could not read the workflow store/);
    });
  });

  it("records cancellation without rolling back and resumes when no step is uncertain", () => {
    withStore((store) => {
      const first = store.save(prepareWorkflowSave(input()));
      const cancelled = store.save(prepareWorkflowSave(input({
        workflowId: first.id,
        expectedRevision: 1,
        checkpointState: "cancelled",
      })));
      assert.equal(cancelled.status, "cancelled");
      assert.equal(cancelled.steps.filter((step) => step.status === "completed").length, 0);
      const resumed = store.save(prepareWorkflowSave(input({
        workflowId: first.id,
        expectedRevision: 2,
        checkpointState: "active",
      })));
      assert.equal(resumed.revision, 3);
      assert.equal(resumed.status, "planned");
    });

    withStore((store) => {
      const first = store.save(prepareWorkflowSave(input({
        steps: [{ id: "space", tool: "zen_space_create", dependsOn: [], status: "pending" }],
      })));
      const running = store.save(prepareWorkflowSave(input({
        workflowId: first.id,
        expectedRevision: 1,
        steps: [{ id: "space", tool: "zen_space_create", dependsOn: [], status: "running" }],
      })));
      const unknown = store.save(prepareWorkflowSave(input({
        workflowId: first.id,
        expectedRevision: running.revision,
        steps: [{ id: "space", tool: "zen_space_create", dependsOn: [], status: "unknown" }],
      })));
      const cancelled = store.save(prepareWorkflowSave(input({
        workflowId: first.id,
        expectedRevision: unknown.revision,
        checkpointState: "cancelled",
        steps: [{ id: "space", tool: "zen_space_create", dependsOn: [], status: "unknown" }],
      })));
      assert.equal(cancelled.status, "cancelled");
      assert.throws(() => store.save(prepareWorkflowSave(input({
        workflowId: first.id,
        expectedRevision: cancelled.revision,
        checkpointState: "active",
        steps: [{ id: "space", tool: "zen_space_create", dependsOn: [], status: "unknown" }],
      }))), /Resolve every uncertain step/);
    });
  });
});
