/**
 * M12.2 — Fail-closed M5 memory adapter for redacted experience records.
 *
 * The adapter writes only the already-redacted summary and provenance
 * metadata. A facade failure never upgrades an experience into trusted
 * knowledge and never mutates the experience store.
 */

import type {
  MemoryFacade,
  MemoryOperationContext,
} from "../../memory/api/types";
import { m12Fail, m12Ok } from "../types";
import type { ExperienceRecord, M12Result } from "../types";
import { validateExperienceRecord } from "./validation";

export interface ExperienceMemoryPersistence {
  readonly saved: number;
  readonly deduplicated: number;
  readonly memoryIds: readonly string[];
}

export function persistExperienceToMemory(
  facade: MemoryFacade,
  record: ExperienceRecord,
  context?: MemoryOperationContext
): M12Result<ExperienceMemoryPersistence> {
  const validation = validateExperienceRecord(record);
  if (!validation.ok) {
    return m12Fail(
      "VALIDATION_FAILED",
      validation.issues.map((entry) => `${entry.path}: ${entry.message}`).join("; ")
    );
  }

  let result: ReturnType<MemoryFacade["ingest"]>;
  try {
    result = facade.ingest(
      {
        sources: [
          {
            id: `m12-exp-${record.integrityHash.slice(0, 32)}`,
            kind: "system",
            text: record.summary,
            title: `M12 ${record.kind} experience`,
            origin: `m12:experience:${record.experienceId}`,
            projectId: record.projectId,
            taskId: record.taskId,
            tags: [
              "m12",
              "experience",
              record.kind,
              record.outcome,
              record.trusted ? "trusted" : "untrusted",
            ],
            ingestedAt: record.recordedAt,
          },
        ],
      },
      context ?? {
        operationId: `m12-experience-${record.experienceId}`,
        source: "m12",
        correlationId: record.correlationId,
        provenance: record.provenance,
        requestedAt: record.recordedAt,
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
      `memory facade rejected experience: ${result.error.code}`
    );
  }
  if (result.data.saved <= 0) {
    return m12Fail("OPERATION_FAILED", "memory facade persisted no experience record");
  }

  return m12Ok({
    saved: result.data.saved,
    deduplicated: result.data.stats.deduplicated,
    memoryIds: result.data.candidates.map((candidate) => candidate.reference.id),
  });
}
