/**
 * M6 – Memory binding tests: definitions validate, handlers delegate to
 * the M5.10 facade, end-to-end execution through the capability pipeline.
 */

import { InMemoryMemoryStore } from "@/lib/memory/store/in-memory";
import { createMemoryFacade } from "@/lib/memory/api";
import { constructMemory } from "@/lib/memory/validation";
import { validateToolDefinition } from "@/lib/capabilities/tools";
import { createCapabilityRegistry } from "@/lib/capabilities/registry";
import { createApprovalStore } from "@/lib/capabilities/approvals";
import { createAuditLog } from "@/lib/capabilities/audit";
import { executeTool } from "@/lib/capabilities/execution";
import type { ExecutionDeps } from "@/lib/capabilities/execution";
import {
  MEMORY_RECALL_TOOL_ID,
  MEMORY_INGEST_TOOL_ID,
  createMemoryBindings,
} from "@/lib/capabilities/memory";
import type { ToolPermission } from "@/lib/control-plane/types";
import { allowPolicy } from "./fixtures";

const NOW = "2026-09-15T12:00:00.000Z";

function boundEnvironment() {
  const store = new InMemoryMemoryStore({ capacity: 100 });
  const facade = createMemoryFacade(store);
  const bindings = createMemoryBindings(facade);
  const registry = createCapabilityRegistry();
  for (const definition of bindings.definitions) {
    const registered = registry.registerTool(definition);
    if (!registered.ok) throw new Error("memory tool registration failed");
    const handler = bindings.handlers[definition.id];
    registry.registerToolImplementation({ toolId: definition.id, handler });
  }
  const policy = allowPolicy([
    { resource: "memory", action: "read" },
    { resource: "memory", action: "write" },
  ]);
  const deps: ExecutionDeps = {
    registry,
    approvals: createApprovalStore(),
    audit: createAuditLog(),
    policy,
    online: true,
    now: NOW,
  };
  return { store, facade, deps };
}

function grants(): ToolPermission[] {
  return [
    { toolId: MEMORY_RECALL_TOOL_ID, effect: "allow" },
    { toolId: MEMORY_INGEST_TOOL_ID, effect: "allow" },
  ];
}

describe("M6 – memory bindings", () => {
  it("ships valid tool definitions", () => {
    const { facade } = boundEnvironment();
    for (const definition of createMemoryBindings(facade).definitions) {
      expect(validateToolDefinition(definition)).toEqual([]);
    }
  });

  it("ingests through the facade and recalls through the M5 pipeline", async () => {
    const { store, deps } = boundEnvironment();
    // Seed one lifecycle-eligible record: M5.2 ingests as "candidate",
    // which M5.9 recall correctly excludes until activated.
    store.save(
      constructMemory(
        {
          content: "stored round-trip reference notes",
          provenance: { sourceKind: "text", ingestedAt: "2026-09-15T00:00:00.000Z" },
          metadata: { scope: "global", tags: [], extra: {} },
          status: "stored",
        },
        { now: "2026-09-15T00:00:00.000Z", id: "mem-seeded-1" }
      )
    );
    const ingested = await executeTool(
      {
        toolId: MEMORY_INGEST_TOOL_ID,
        input: { sourceId: "src-1", text: "capability memory staging notes", sourceKind: "text" },
        context: { operationId: "op-1", caller: "agent-a", callerPermissions: grants() },
      },
      deps
    );
    expect(ingested.ok).toBe(true);
    expect(store.count()).toBe(2);

    const recalled = await executeTool(
      {
        toolId: MEMORY_RECALL_TOOL_ID,
        input: { text: "round-trip" },
        context: { operationId: "op-2", caller: "agent-a", callerPermissions: grants() },
      },
      deps
    );
    expect(recalled.ok).toBe(true);
    if (!recalled.ok) return;
    const data = recalled.data as { ok: boolean; data: { totalRecalled: number } };
    expect(data.ok).toBe(true);
    expect(data.data.totalRecalled).toBe(1);
  });

  it("denies memory tools without caller grants", async () => {
    const { deps } = boundEnvironment();
    const result = await executeTool(
      {
        toolId: MEMORY_RECALL_TOOL_ID,
        input: { text: "anything" },
        context: { operationId: "op-1", caller: "agent-a", callerPermissions: [] },
      },
      deps
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("PERMISSION_DENIED");
  });

  it("defaults unknown source kinds to text without failing", async () => {
    const { store, deps } = boundEnvironment();
    const result = await executeTool(
      {
        toolId: MEMORY_INGEST_TOOL_ID,
        input: { sourceId: "src-9", text: "mystery kind content", sourceKind: "carrier-pigeon" },
        context: { operationId: "op-1", caller: "agent-a", callerPermissions: grants() },
      },
      deps
    );
    expect(result.ok).toBe(true);
    expect(store.list()[0].provenance.sourceKind).toBe("text");
  });
});
