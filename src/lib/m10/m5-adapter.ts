/**
 * M10.1 — M5 Memory Integration Adapter
 * Integrates M10 learning with M5 memory facade.
 */

import {
  MemoryFacade,
  MemoryOperationContext,
  FacadeIngestResult,
  FacadeRecallRequest,
  FacadeRecallResult,
  MemoryApiResult,
} from "../memory/api/types";
import type { IngestRequest } from "../memory/ingestion";
import {
  LearningRecord,
  KnowledgeType,
  ValidationStatus,
  EvidenceRef,
  TaskReference,
  EvaluationReference,
  ProvenanceChain,
  M10MemoryRecordType,
  M10MemoryMetadata,
  M10MemoryOperationContext,
} from "./types";

export interface M10MemoryAdapter {
  storeLearningRecord(record: LearningRecord): Promise<MemoryApiResult<FacadeIngestResult>>;
  recallLearningRecords(query: LearningRecallQuery): Promise<MemoryApiResult<FacadeRecallResult>>;
  getValidatedKnowledge(): Promise<LearningRecord[]>;
  getProposalsByStatus(status: string): Promise<LearningRecord[]>;
}

export interface LearningRecallQuery {
  type?: KnowledgeType;
  validationStatus?: ValidationStatus;
  tags?: string[];
  taskId?: string;
  limit?: number;
}

function toM10MemoryContext(context: Partial<M10MemoryOperationContext>): MemoryOperationContext {
  return {
    operationId: context.operationId,
    actor: context.actor,
    source: "M10",
    correlationId: context.correlationId,
    provenance: context.provenance,
    requestedAt: context.requestedAt,
  };
}

function buildMetadata(record: LearningRecord): M10MemoryMetadata {
  return {
    type: `M10_${record.type}` as M10MemoryRecordType,
    source: record.provenance.originatingTask.includes("evaluation") ? "evaluation" :
            record.provenance.originatingTask.includes("diagnosis") ? "diagnosis" :
            record.provenance.originatingTask.includes("recovery") ? "recovery" : "learning",
    confidence: record.confidence,
    validationStatus: record.validationStatus,
    proposalId: record.type === "PROPOSAL" ? record.id : undefined,
  };
}

export function createM10MemoryAdapter(memoryFacade: MemoryFacade): M10MemoryAdapter {
  return {
    async storeLearningRecord(record: LearningRecord): Promise<MemoryApiResult<FacadeIngestResult>> {
      const context: M10MemoryOperationContext = {
        operationId: `m10-learn-${record.id}`,
        actor: record.provenance.actor,
        source: "M10",
        correlationId: record.provenance.correlationId,
        provenance: JSON.stringify(record.provenance),
        m10Operation: "learning",
      };

      // M5.2 ingestion shape: sources carry id/kind/text/tags. The full
      // learning record (including numeric confidence) is preserved in text.
      const ingestRequest: IngestRequest = {
        sources: [
          {
            id: record.id,
            kind: "lesson",
            text: JSON.stringify(record),
            tags: ["m10", "learning", record.type.toLowerCase(), ...record.tags],
          },
        ],
      };

      return memoryFacade.ingest(ingestRequest, toM10MemoryContext(context));
    },

    async recallLearningRecords(query: LearningRecallQuery): Promise<MemoryApiResult<FacadeRecallResult>> {
      const context: M10MemoryOperationContext = {
        operationId: `m10-recall-${Date.now()}`,
        source: "M10",
        m10Operation: "learning",
      };

      // M5.9 recall shape: free-text query plus tag/limit/budget filters.
      const recallRequest: FacadeRecallRequest = {
        text: JSON.stringify({ type: query.type, validationStatus: query.validationStatus, tags: query.tags, taskId: query.taskId }),
        limit: query.limit ?? 50,
        tags: ["m10", ...(query.tags ?? [])],
        contextBudget: 10000,
      };

      return memoryFacade.recall(recallRequest, toM10MemoryContext(context));
    },

    async getValidatedKnowledge(): Promise<LearningRecord[]> {
      const result = await this.recallLearningRecords({
        type: "VALIDATED_KNOWLEDGE",
        validationStatus: "VALIDATED",
        limit: 100,
      });

      if (!result.ok) return [];

      return result.data.deduplicated
        .map((r) => {
          try {
            return JSON.parse(r.memory.content) as LearningRecord;
          } catch {
            return null;
          }
        })
        .filter((r): r is LearningRecord => r !== null);
    },

    async getProposalsByStatus(status: string): Promise<LearningRecord[]> {
      const result = await this.recallLearningRecords({
        type: "PROPOSAL",
        tags: [status.toLowerCase()],
        limit: 50,
      });

      if (!result.ok) return [];

      return result.data.deduplicated
        .map((r) => {
          try {
            return JSON.parse(r.memory.content) as LearningRecord;
          } catch {
            return null;
          }
        })
        .filter((r): r is LearningRecord => r !== null);
    },
  };
}