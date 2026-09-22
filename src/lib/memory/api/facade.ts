/**
 * M5.10 – Unified memory facade.
 * Single typed entry point over the existing M5 modules:
 * M5.9 recall, M5.2 ingestion, M5.6 lifecycle, M5.7 maintenance,
 * M5.8 versioning, M5.5 store. The facade owns no storage, implements
 * no ranking/retrieval/versioning/cleanup logic, and never bypasses
 * validation: every write flows through the established M5 paths.
 */

import { nowIso } from "../util";
import { ingest } from "../ingestion";
import type { IngestRequest } from "../ingestion";
import { assembleContext, recall } from "../recall";
import type { RecallRequest } from "../recall/types";
import { transitionStatus } from "../lifecycle/status";
import { runMaintenance } from "../maintenance/maintenance";
import {
  addVersionToLineage,
  createLineage,
  createVersionRecord,
  reviseMemory,
} from "../versioning";
import type { VersionLineage } from "../versioning/types";
import type { MemoryStore } from "../store/store";
import { MemoryStoreError } from "../store/validation";
import { MemoryValidationError } from "../validation";
import {
  validateIngestRequest,
  validateLifecycleInput,
  validateMaintenanceOptions,
  validateMemoryId,
  validateOperationContext,
  validateRecallRequest,
  validateReviseInput,
} from "./validation";
import type {
  FacadeIngestResult,
  FacadeMaintenanceOptions,
  FacadeMaintenanceResult,
  FacadeRecallRequest,
  FacadeRecallResult,
  FacadeRevisionResult,
  LifecycleTransitionInput,
  MemoryApiErrorCode,
  MemoryApiOperation,
  MemoryApiResult,
  MemoryAuditMetadata,
  MemoryFacade,
  MemoryOperationContext,
  ResolvedMemoryOperationContext,
  ReviseOperationInput,
} from "./types";

function makeAudit(
  operation: MemoryApiOperation,
  context: ResolvedMemoryOperationContext,
  success: boolean,
  errorCode?: MemoryApiErrorCode
): MemoryAuditMetadata {
  return {
    operationId: context.operationId,
    operation,
    actor: context.actor,
    source: context.source,
    correlationId: context.correlationId,
    provenance: context.provenance,
    requestedAt: context.requestedAt,
    success,
    errorCode,
  };
}

function failure<T>(
  operation: MemoryApiOperation,
  context: ResolvedMemoryOperationContext,
  code: MemoryApiErrorCode,
  message: string,
  issues?: { path: string; message: string }[]
): MemoryApiResult<T> {
  return {
    ok: false,
    error: { code, message, issues, operationId: context.operationId },
    audit: makeAudit(operation, context, false, code),
  };
}

function success<T>(
  operation: MemoryApiOperation,
  context: ResolvedMemoryOperationContext,
  data: T
): MemoryApiResult<T> {
  return { ok: true, data, audit: makeAudit(operation, context, true) };
}

function unresolvedContext(): ResolvedMemoryOperationContext {
  return { operationId: "unresolved", requestedAt: nowIso() };
}

function mapStoreError(error: unknown): { code: MemoryApiErrorCode; message: string } {
  if (error instanceof MemoryStoreError) {
    if (error.code === "duplicate-id") {
      return { code: "CONFLICT", message: error.message };
    }
    if (error.code === "capacity-exceeded") {
      return { code: "LIMIT_EXCEEDED", message: error.message };
    }
    return { code: "VALIDATION_FAILED", message: error.message };
  }
  return {
    code: "OPERATION_FAILED",
    message: error instanceof Error ? error.message : "memory operation failed",
  };
}

function mapRecallCode(code: string): MemoryApiErrorCode {
  if (code === "query-too-long" || code === "budget-exceeded") return "LIMIT_EXCEEDED";
  if (code === "invalid-query" || code === "empty-query" || code === "invalid-input") {
    return "INVALID_INPUT";
  }
  return "OPERATION_FAILED";
}

export function createMemoryFacade(store: MemoryStore): MemoryFacade {
  /**
   * Version lineage registry. Holds M5.8 lineage objects for memories
   * revised through the facade, seeded from the stored record on first
   * use. Bounded: at most one entry per stored memory, and it stores
   * versioning metadata only — never a second copy of the memory system.
   */
  const lineages = new Map<string, VersionLineage>();

  function getOrSeedLineage(memoryId: string): VersionLineage | undefined {
    const existing = lineages.get(memoryId);
    if (existing) return existing;
    const memory = store.get(memoryId);
    if (!memory) return undefined;
    const seeded = createLineage(memoryId);
    const baseline = createVersionRecord(
      memoryId,
      1,
      memory.content,
      memory.confidence,
      memory.status,
      "content",
      undefined,
      "facade baseline"
    );
    const added = addVersionToLineage(seeded, baseline);
    if (!added.ok) return undefined;
    lineages.set(memoryId, added.lineage);
    return added.lineage;
  }

  function resolveContext(
    raw: MemoryOperationContext | undefined
  ): ResolvedMemoryOperationContext | { issues: { path: string; message: string }[] } {
    const validated = validateOperationContext(raw);
    if (!validated.ok) return { issues: validated.issues };
    return validated.context;
  }

  return {
    recall(request: FacadeRecallRequest, context?: MemoryOperationContext) {
      const resolved = resolveContext(context);
      if ("issues" in resolved) {
        return failure("recall", unresolvedContext(), "INVALID_INPUT", "invalid operation context", resolved.issues);
      }
      const checked = validateRecallRequest(request);
      if (!checked.ok) {
        return failure(
          "recall",
          resolved,
          checked.limitExceeded ? "LIMIT_EXCEEDED" : "INVALID_INPUT",
          checked.issues.map((entry) => entry.message).join("; "),
          checked.issues
        );
      }
      let pipeline: ReturnType<typeof recall>;
      try {
        pipeline = recall(store, request as RecallRequest);
      } catch (error) {
        const mapped = mapStoreError(error);
        return failure("recall", resolved, mapped.code, mapped.message);
      }
      if (!pipeline.ok) {
        return failure("recall", resolved, mapRecallCode(pipeline.code), pipeline.message);
      }
      let data: FacadeRecallResult = pipeline.result;
      if (request.limit !== undefined) {
        const sliced = pipeline.result.deduplicated.slice(0, request.limit);
        data = {
          ...pipeline.result,
          deduplicated: sliced,
          context: assembleContext(sliced, request.contextBudget),
          totalRecalled: sliced.length,
        };
      }
      return success("recall", resolved, data);
    },

    ingest(request: IngestRequest, context?: MemoryOperationContext) {
      const resolved = resolveContext(context);
      if ("issues" in resolved) {
        return failure("ingest", unresolvedContext(), "INVALID_INPUT", "invalid operation context", resolved.issues);
      }
      const checked = validateIngestRequest(request);
      if (!checked.ok) {
        return failure(
          "ingest",
          resolved,
          checked.limitExceeded ? "LIMIT_EXCEEDED" : "INVALID_INPUT",
          checked.issues.map((entry) => entry.message).join("; "),
          checked.issues
        );
      }
      let produced: ReturnType<typeof ingest>;
      try {
        produced = ingest(request);
      } catch (error) {
        if (error instanceof MemoryValidationError) {
          return failure(
            "ingest",
            resolved,
            "VALIDATION_FAILED",
            `ingestion validation failed: ${error.issues.map((entry) => entry.message).join("; ")}`,
            error.issues
          );
        }
        const mapped = mapStoreError(error);
        return failure("ingest", resolved, mapped.code, mapped.message);
      }
      const data: FacadeIngestResult = {
        candidates: produced.candidates,
        rejected: produced.rejected.slice(),
        stats: produced.stats,
        saved: 0,
      };
      for (const candidate of produced.candidates) {
        try {
          store.save(candidate.reference);
          data.saved += 1;
        } catch (error) {
          if (error instanceof MemoryStoreError && error.code === "duplicate-id") {
            data.rejected.push({
              sourceId: candidate.sourceRef,
              reason: `duplicate memory id: ${candidate.reference.id}`,
            });
            continue;
          }
          const mapped = mapStoreError(error);
          return failure("ingest", resolved, mapped.code, mapped.message);
        }
      }
      return success("ingest", resolved, data);
    },

    get(id: string, context?: MemoryOperationContext) {
      const resolved = resolveContext(context);
      if ("issues" in resolved) {
        return failure("get", unresolvedContext(), "INVALID_INPUT", "invalid operation context", resolved.issues);
      }
      const checked = validateMemoryId(id);
      if (!checked.ok) {
        return failure(
          "get",
          resolved,
          checked.limitExceeded ? "LIMIT_EXCEEDED" : "INVALID_INPUT",
          checked.issues.map((entry) => entry.message).join("; "),
          checked.issues
        );
      }
      let found: ReturnType<MemoryStore["get"]>;
      try {
        found = store.get(id);
      } catch (error) {
        const mapped = mapStoreError(error);
        return failure("get", resolved, mapped.code, mapped.message);
      }
      if (!found) {
        return failure("get", resolved, "NOT_FOUND", `memory "${id}" not found`);
      }
      return success("get", resolved, found);
    },

    revise(input: ReviseOperationInput, context?: MemoryOperationContext) {
      const resolved = resolveContext(context);
      if ("issues" in resolved) {
        return failure("revise", unresolvedContext(), "INVALID_INPUT", "invalid operation context", resolved.issues);
      }
      const checked = validateReviseInput(input);
      if (!checked.ok) {
        return failure(
          "revise",
          resolved,
          checked.limitExceeded ? "LIMIT_EXCEEDED" : "INVALID_INPUT",
          checked.issues.map((entry) => entry.message).join("; "),
          checked.issues
        );
      }
      let memory: ReturnType<MemoryStore["get"]>;
      try {
        memory = store.get(input.memoryId);
      } catch (error) {
        const mapped = mapStoreError(error);
        return failure("revise", resolved, mapped.code, mapped.message);
      }
      if (!memory) {
        return failure("revise", resolved, "NOT_FOUND", `memory "${input.memoryId}" not found`);
      }
      const lineage = getOrSeedLineage(input.memoryId);
      if (!lineage) {
        return failure("revise", resolved, "OPERATION_FAILED", "could not establish version lineage");
      }
      const revised = reviseMemory({
        lineage,
        content: input.content,
        confidence: input.confidence,
        status: input.status,
        changeNote: input.changeNote,
      });
      if (!revised.ok) {
        const code: MemoryApiErrorCode =
          revised.error.code === "LINEAGE_DEPTH_EXCEEDED" ? "LIMIT_EXCEEDED" : "CONFLICT";
        return failure("revise", resolved, code, revised.error.message);
      }
      const updated = {
        ...memory,
        content: revised.record.content,
        confidence: revised.record.confidence,
        status: revised.record.status,
        version: revised.record.versionNumber,
        contentHash: revised.record.contentHash,
        updatedAt: revised.record.createdAt,
      };
      try {
        const persisted = store.upsert(updated);
        lineages.set(input.memoryId, revised.lineage);
        const data: FacadeRevisionResult = {
          lineage: revised.lineage,
          record: revised.record,
          diff: revised.diff,
          memory: persisted,
        };
        return success("revise", resolved, data);
      } catch (error) {
        const mapped = mapStoreError(error);
        return failure("revise", resolved, mapped.code, mapped.message);
      }
    },

    transitionLifecycle(input: LifecycleTransitionInput, context?: MemoryOperationContext) {
      const resolved = resolveContext(context);
      if ("issues" in resolved) {
        return failure(
          "transitionLifecycle",
          unresolvedContext(),
          "INVALID_INPUT",
          "invalid operation context",
          resolved.issues
        );
      }
      const checked = validateLifecycleInput(input);
      if (!checked.ok) {
        return failure(
          "transitionLifecycle",
          resolved,
          checked.limitExceeded ? "LIMIT_EXCEEDED" : "INVALID_INPUT",
          checked.issues.map((entry) => entry.message).join("; "),
          checked.issues
        );
      }
      let memory: ReturnType<MemoryStore["get"]>;
      try {
        memory = store.get(input.memoryId);
      } catch (error) {
        const mapped = mapStoreError(error);
        return failure("transitionLifecycle", resolved, mapped.code, mapped.message);
      }
      if (!memory) {
        return failure("transitionLifecycle", resolved, "NOT_FOUND", `memory "${input.memoryId}" not found`);
      }
      let transitioned: typeof memory;
      try {
        transitioned = transitionStatus(memory, input.to);
      } catch (error) {
        return failure(
          "transitionLifecycle",
          resolved,
          "CONFLICT",
          error instanceof Error ? error.message : "invalid lifecycle transition"
        );
      }
      try {
        return success("transitionLifecycle", resolved, store.upsert(transitioned));
      } catch (error) {
        const mapped = mapStoreError(error);
        return failure("transitionLifecycle", resolved, mapped.code, mapped.message);
      }
    },

    runMaintenance(options: FacadeMaintenanceOptions, context?: MemoryOperationContext) {
      const resolved = resolveContext(context);
      if ("issues" in resolved) {
        return failure(
          "runMaintenance",
          unresolvedContext(),
          "INVALID_INPUT",
          "invalid operation context",
          resolved.issues
        );
      }
      const checked = validateMaintenanceOptions(options);
      if (!checked.ok) {
        return failure(
          "runMaintenance",
          resolved,
          checked.limitExceeded ? "LIMIT_EXCEEDED" : "INVALID_INPUT",
          checked.issues.map((entry) => entry.message).join("; "),
          checked.issues
        );
      }
      try {
        const data: FacadeMaintenanceResult = runMaintenance(store, options ?? {});
        return success("runMaintenance", resolved, data);
      } catch (error) {
        const mapped = mapStoreError(error);
        return failure("runMaintenance", resolved, mapped.code, mapped.message);
      }
    },
  };
}
