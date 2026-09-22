import type { MemoryFacade } from "@/lib/memory/api";
import type { MemoryOperationContext } from "@/lib/memory/api";

export function createMemoryContext(
  operationId: string,
  actor: string,
  provenance: string
): MemoryOperationContext {
  return {
    operationId,
    actor,
    source: "project-factory",
    provenance,
    requestedAt: new Date().toISOString(),
  };
}

export async function recallProjectContext(
  facade: MemoryFacade,
  text: string,
  operationId: string,
  actor: string
) {
  return facade.recall(
    { text, limit: 50 },
    createMemoryContext(operationId, actor, "project-factory/recall")
  );
}

export async function ingestProjectResult(
  facade: MemoryFacade,
  sourceId: string,
  text: string,
  operationId: string,
  actor: string
) {
  return facade.ingest(
    {
      sources: [
        {
          id: sourceId,
          kind: "text",
          text,
        },
      ],
    },
    createMemoryContext(operationId, actor, "project-factory/result")
  );
}
