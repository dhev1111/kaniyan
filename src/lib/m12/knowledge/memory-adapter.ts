/**
 * M12.4 — Fail-closed M5 memory adapter for formed knowledge.
 *
 * Only bounded claim/applicability text and provenance metadata are persisted.
 * Validated knowledge is tagged production; unvalidated/terminal knowledge is
 * tagged simulated so M5 never treats it as trusted production memory.
 */

import type {
  MemoryFacade,
  MemoryOperationContext,
} from "../../memory/api/types";
import { m12Fail, m12Ok } from "../types";
import type { KnowledgeRecord, M12Result } from "../types";
import { validateKnowledgeRecord } from "./validation";

export interface KnowledgeMemoryPersistence {
  readonly saved: number;
  readonly deduplicated: number;
  readonly memoryIds: readonly string[];
}

export function persistKnowledgeToMemory(
  facade: MemoryFacade,
  record: KnowledgeRecord,
  context?: MemoryOperationContext
): M12Result<KnowledgeMemoryPersistence> {
  const validation = validateKnowledgeRecord(record, {
    requireResolverForValidated: false,
  });
  if (!validation.ok) {
    return m12Fail(
      "VALIDATION_FAILED",
      validation.issues.map((entry) => `${entry.path}: ${entry.message}`).join("; ")
    );
  }

  const trusted = record.validationStatus === "VALIDATED";
  const text = `${record.claim}\nApplicability: ${record.applicability}`;

  let result: ReturnType<MemoryFacade["ingest"]>;
  try {
    result = facade.ingest(
      {
        sources: [
          {
            id: `m12-kn-${record.contentHash.slice(0, 32)}`,
            kind: "system",
            text,
            title: `M12 ${record.type} knowledge`,
            origin: `m12:knowledge:${record.knowledgeId}`,
            tags: [
              "m12",
              "knowledge",
              record.type,
              record.validationStatus,
              trusted ? "trusted" : "untrusted",
            ],
            ingestedAt: record.createdAt,
          },
        ],
      },
      context ?? {
        operationId: `m12-knowledge-${record.knowledgeId}`,
        source: "m12",
        provenance: trusted ? "production" : "simulated",
        requestedAt: record.createdAt,
      }
    );
  } catch (error) {
    return m12Fail(
      "OPERATION_FAILED",
      error instanceof Error ? error.message : "memory facade ingest failed"
    );
  }

  if (!result.ok) {
    return m12Fail(
      "OPERATION_FAILED",
      `memory facade rejected knowledge: ${result.error.code}`
    );
  }
  if (result.data.saved <= 0) {
    return m12Fail("OPERATION_FAILED", "memory facade persisted no knowledge record");
  }

  return m12Ok({
    saved: result.data.saved,
    deduplicated: result.data.stats.deduplicated,
    memoryIds: result.data.candidates.map((candidate) => candidate.reference.id),
  });
}
