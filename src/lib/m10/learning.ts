/**
 * M10.1 — Learning Engine
 * Records outcomes and extracts validated lessons with knowledge hierarchy.
 */

import {
  LearningRecord,
  KnowledgeType,
  ValidationStatus,
  EvidenceRef,
  TaskReference,
  EvaluationReference,
  ProvenanceChain,
  M10_LIMITS,
  M10MemoryRecordType,
  M10MemoryMetadata,
} from "./types";
import { createEvidenceRef } from "./evaluation";
import type { MemoryFacade } from "../memory/api/types";

export interface LearningEngine {
  record(record: LearningRecordInput): LearningRecord;
  promote(id: string, targetType: KnowledgeType): LearningRecord | null;
  getRecord(id: string): LearningRecord | undefined;
  getRecordsByType(type: KnowledgeType): LearningRecord[];
  getValidatedKnowledge(): LearningRecord[];
}

export interface LearningRecordInput {
  type: KnowledgeType;
  sourceEvidence: EvidenceRef[];
  originatingTask: TaskReference;
  evaluationResult: EvaluationReference;
  confidence: number;
  provenance: ProvenanceChain;
  tags: string[];
  validUntil?: string;
}

const KNOWLEDGE_HIERARCHY: KnowledgeType[] = [
  "OBSERVATION",
  "LESSON",
  "HYPOTHESIS",
  "VALIDATED_KNOWLEDGE",
  "PROPOSAL",
];

function canPromote(currentType: KnowledgeType, targetType: KnowledgeType): boolean {
  const currentIndex = KNOWLEDGE_HIERARCHY.indexOf(currentType);
  const targetIndex = KNOWLEDGE_HIERARCHY.indexOf(targetType);
  return targetIndex === currentIndex + 1;
}

function generateId(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}

export function createLearningEngine(memoryFacade?: MemoryFacade): LearningEngine {
  const records = new Map<string, LearningRecord>();
  const observationsByContext = new Map<string, LearningRecord[]>();

  function findSimilarObservations(record: LearningRecord): LearningRecord[] {
    const key = `${record.originatingTask.taskId}:${record.tags.join(",")}`;
    return observationsByContext.get(key) ?? [];
  }

  return {
    record(input: LearningRecordInput): LearningRecord {
      const record: LearningRecord = {
        id: generateId("learn"),
        type: input.type,
        sourceEvidence: input.sourceEvidence,
        originatingTask: input.originatingTask,
        evaluationResult: input.evaluationResult,
        confidence: input.confidence,
        provenance: input.provenance,
        timestamp: new Date().toISOString(),
        version: "1.0.0",
        validationStatus: input.type === "OBSERVATION" ? "UNVALIDATED" : "PENDING",
        tags: input.tags,
        validUntil: input.validUntil,
      };

      records.set(record.id, record);

      // Track observations for lesson promotion
      if (input.type === "OBSERVATION") {
        const key = `${input.originatingTask.taskId}:${input.tags.join(",")}`;
        const existing = observationsByContext.get(key) ?? [];
        existing.push(record);
        observationsByContext.set(key, existing);
      }

      // Store in M5 memory if facade available
      if (memoryFacade) {
        const metadata: M10MemoryMetadata = {
          type: `M10_${input.type}` as M10MemoryRecordType,
          source: input.provenance.originatingTask.includes("evaluation") ? "evaluation" :
                  input.provenance.originatingTask.includes("diagnosis") ? "diagnosis" :
                  input.provenance.originatingTask.includes("recovery") ? "recovery" : "learning",
          confidence: input.confidence,
          validationStatus: record.validationStatus,
        };
        // Would call memoryFacade.ingest() here
      }

      return record;
    },

    promote(id: string, targetType: KnowledgeType): LearningRecord | null {
      const record = records.get(id);
      if (!record) return null;

      if (!canPromote(record.type, targetType)) {
        throw new Error(`Cannot promote from ${record.type} to ${targetType}`);
      }

      // Validation gates
      switch (targetType) {
        case "LESSON": {
          const similar = findSimilarObservations(record);
          if (similar.length < M10_LIMITS.MIN_OBSERVATIONS_FOR_LESSON) {
            throw new Error(`Insufficient observations for lesson (need ${M10_LIMITS.MIN_OBSERVATIONS_FOR_LESSON}, have ${similar.length})`);
          }
          break;
        }
        case "HYPOTHESIS": {
          if (!record.provenance.parentKnowledgeIds.length) {
            throw new Error("Hypothesis requires causal model (parent knowledge)");
          }
          break;
        }
        case "VALIDATED_KNOWLEDGE": {
          if (record.validationStatus !== "PENDING") {
            throw new Error("Knowledge must be independently verified");
          }
          break;
        }
        case "PROPOSAL": {
          if (record.validationStatus !== "VALIDATED") {
            throw new Error("Only validated knowledge can become proposals");
          }
          break;
        }
      }

      const promoted: LearningRecord = {
        ...record,
        id: generateId("learn"),
        type: targetType,
        version: `${parseFloat(record.version) + 1}.0.0`,
        validationStatus: targetType === "PROPOSAL" ? "PENDING" : "UNVALIDATED",
        provenance: {
          ...record.provenance,
          parentKnowledgeIds: [...record.provenance.parentKnowledgeIds, record.id],
        },
        timestamp: new Date().toISOString(),
      };

      records.set(promoted.id, promoted);
      return promoted;
    },

    getRecord(id: string): LearningRecord | undefined {
      return records.get(id);
    },

    getRecordsByType(type: KnowledgeType): LearningRecord[] {
      return [...records.values()].filter((r) => r.type === type);
    },

    getValidatedKnowledge(): LearningRecord[] {
      return [...records.values()].filter((r) => r.validationStatus === "VALIDATED");
    },
  };
}