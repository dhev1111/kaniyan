/**
 * M6 – Memory tool bindings.
 * Thin, explicit bindings from capability tools onto the existing M5.10
 * Memory Facade. No direct store access, no recall/ranking/versioning
 * duplication. Memory stays the single M5 system.
 */

import type { MemoryFacade } from "../memory/api";
import type { ToolDefinition, ToolHandler } from "./types";

export const MEMORY_RECALL_TOOL_ID = "memory.recall";
export const MEMORY_INGEST_TOOL_ID = "memory.ingest";

const STAMP = "2026-09-15T00:00:00.000Z";

export function createMemoryToolDefinitions(): ToolDefinition[] {
  return [
    {
      id: MEMORY_RECALL_TOOL_ID,
      version: 1,
      name: "Memory Recall",
      description: "Recalls relevant memories through the M5.10 facade. Read-only.",
      inputSchema: {
        fields: [
          { name: "text", type: "string", required: true, maxChars: 4096 },
          { name: "limit", type: "number", required: false, min: 1, max: 500 },
          { name: "contextBudget", type: "number", required: false, min: 1, max: 100000 },
        ],
      },
      outputSchema: { fields: [], allowUnknown: true },
      permissions: ["memory:read"],
      risk: "low",
      constraints: {
        timeoutMs: 10000,
        maxResultChars: 100000,
        allowNetwork: false,
        allowFilesystem: false,
        destructive: false,
      },
      enabled: true,
      provider: { kind: "builtin" },
      trust: "builtin",
      onlineRequired: false,
      metadata: { scope: "memory", mode: "read" },
      createdAt: STAMP,
      updatedAt: STAMP,
    },
    {
      id: MEMORY_INGEST_TOOL_ID,
      version: 1,
      name: "Memory Ingest",
      description: "Ingests a source into memory through the M5.10 facade.",
      inputSchema: {
        fields: [
          { name: "sourceId", type: "string", required: true, maxChars: 128 },
          { name: "text", type: "string", required: true, maxChars: 200000 },
          { name: "sourceKind", type: "string", required: false, maxChars: 32 },
        ],
      },
      outputSchema: { fields: [], allowUnknown: true },
      permissions: ["memory:write"],
      risk: "medium",
      constraints: {
        timeoutMs: 15000,
        maxResultChars: 20000,
        allowNetwork: false,
        allowFilesystem: false,
        destructive: false,
      },
      enabled: true,
      provider: { kind: "builtin" },
      trust: "builtin",
      onlineRequired: false,
      metadata: { scope: "memory", mode: "write" },
      createdAt: STAMP,
      updatedAt: STAMP,
    },
  ];
}

function asRecord(input: unknown): Record<string, unknown> {
  if (input !== null && typeof input === "object" && !Array.isArray(input)) {
    return input as Record<string, unknown>;
  }
  return {};
}

const SOURCE_KINDS = ["web", "github", "research", "synthesis", "document", "text", "user", "system", "lesson", "project-artifact", "unknown"];

/**
 * Builds handlers bound to one facade instance. The facade owns all
 * validation, limits, versioning and provenance; handlers only translate
 * between the tool input shape and facade requests.
 */
export function createMemoryToolHandlers(facade: MemoryFacade): Record<string, ToolHandler> {
  const recall: ToolHandler = async (input, ctx) => {
    const args = asRecord(input);
    return facade.recall(
      {
        text: String(args.text ?? ""),
        limit: typeof args.limit === "number" ? args.limit : undefined,
        contextBudget: typeof args.contextBudget === "number" ? args.contextBudget : undefined,
      },
      { operationId: ctx.operationId, actor: ctx.caller, provenance: "capability/memory.recall" }
    );
  };
  const ingest: ToolHandler = async (input, ctx) => {
    const args = asRecord(input);
    const kind = typeof args.sourceKind === "string" && (SOURCE_KINDS as string[]).includes(args.sourceKind)
      ? (args.sourceKind as "text")
      : "text";
    return facade.ingest(
      {
        sources: [
          {
            id: String(args.sourceId ?? ""),
            kind,
            text: String(args.text ?? ""),
          },
        ],
      },
      { operationId: ctx.operationId, actor: ctx.caller, provenance: "capability/memory.ingest" }
    );
  };
  return {
    [MEMORY_RECALL_TOOL_ID]: recall,
    [MEMORY_INGEST_TOOL_ID]: ingest,
  };
}

export interface MemoryBindingRegistration {
  definitions: ToolDefinition[];
  handlers: Record<string, ToolHandler>;
}

/** Convenience bundle: definitions + handlers for one facade instance. */
export function createMemoryBindings(facade: MemoryFacade): MemoryBindingRegistration {
  return {
    definitions: createMemoryToolDefinitions(),
    handlers: createMemoryToolHandlers(facade),
  };
}
