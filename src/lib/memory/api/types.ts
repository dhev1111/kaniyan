/**
 * M5.10 – Unified memory facade types.
 * One memory system, one facade, many internally separated capabilities.
 * The facade integrates existing M5 modules (ingestion, lifecycle,
 * maintenance, versioning, recall) behind a single typed boundary.
 * It owns no storage and implements no ranking, retrieval, versioning,
 * or cleanup logic of its own.
 */

import type {
  MemoryConfidence,
  MemoryReference,
  MemoryStatus,
} from "../types";
import type { ValidationIssue } from "../validation";
import type { IngestRequest, IngestResult } from "../ingestion";
import type { RecallRequest, RecallResult } from "../recall/types";
import type {
  MaintenanceOptions,
  MaintenanceResult,
} from "../maintenance/maintenance";
import type {
  VersionDiff,
  VersionLineage,
  VersionRecord,
} from "../versioning/types";

/** Operations exposed by the memory facade. Reads never mutate. */
export type MemoryApiOperation =
  | "recall"
  | "ingest"
  | "get"
  | "revise"
  | "transitionLifecycle"
  | "runMaintenance";

/**
 * Deterministic error taxonomy for the facade boundary.
 * - INVALID_INPUT: malformed request/context (wrong shape, unknown enums).
 * - LIMIT_EXCEEDED: well-formed but exceeds a configured M5 bound.
 * - NOT_FOUND: target memory id does not exist.
 * - CONFLICT: target exists but its current state rejects the change
 *   (invalid lifecycle transition, version chain error, duplicate id).
 * - VALIDATION_FAILED: well-formed request rejected by downstream M5
 *   domain validation (e.g. store record validation).
 * - OPERATION_FAILED: unexpected internal failure; never leaks internals.
 */
export type MemoryApiErrorCode =
  | "INVALID_INPUT"
  | "LIMIT_EXCEEDED"
  | "NOT_FOUND"
  | "CONFLICT"
  | "VALIDATION_FAILED"
  | "OPERATION_FAILED";

export interface MemoryApiError {
  code: MemoryApiErrorCode;
  message: string;
  issues?: ValidationIssue[];
  operationId: string;
}

/**
 * Structured operation context for attribution by future M8/M10 systems.
 * All fields are optional; the facade resolves defaults deterministically
 * and never fabricates provenance for the underlying memory records.
 */
export interface MemoryOperationContext {
  operationId?: string;
  actor?: string;
  source?: string;
  correlationId?: string;
  provenance?: string;
  requestedAt?: string;
}

/** Context with defaults resolved; operationId/requestedAt always present. */
export interface ResolvedMemoryOperationContext {
  operationId: string;
  actor?: string;
  source?: string;
  correlationId?: string;
  provenance?: string;
  requestedAt: string;
}

/** Audit metadata attached to every facade result (success or failure). */
export interface MemoryAuditMetadata {
  operationId: string;
  operation: MemoryApiOperation;
  actor?: string;
  source?: string;
  correlationId?: string;
  provenance?: string;
  requestedAt: string;
  success: boolean;
  errorCode?: MemoryApiErrorCode;
}

export type MemoryApiResult<T> =
  | { ok: true; data: T; audit: MemoryAuditMetadata }
  | { ok: false; error: MemoryApiError; audit: MemoryAuditMetadata };

/** Recall reuses the M5.9 request type; the facade adds boundary checks. */
export type FacadeRecallRequest = RecallRequest;

export type FacadeRecallResult = RecallResult;

/**
 * Ingest reuses the M5.2 result shape and adds the count of records
 * actually persisted. Per-source problems stay in `rejected` following
 * the M5.2 partial-success convention; only store-level failures that
 * cannot be attributed per source become top-level errors.
 */
export interface FacadeIngestResult extends IngestResult {
  saved: number;
}

export interface ReviseOperationInput {
  memoryId: string;
  content?: string;
  confidence?: MemoryConfidence;
  status?: MemoryStatus;
  changeNote?: string;
}

export interface FacadeRevisionResult {
  lineage: VersionLineage;
  record: VersionRecord;
  diff: VersionDiff;
  memory: MemoryReference;
}

export interface LifecycleTransitionInput {
  memoryId: string;
  to: MemoryStatus;
}

export type FacadeMaintenanceOptions = MaintenanceOptions;

export type FacadeMaintenanceResult = MaintenanceResult;

export type FacadeGetResult = MemoryReference;

/**
 * The unified memory facade. Created per store via createMemoryFacade.
 * Read operations (recall, get) never mutate. Write operations
 * (ingest, revise, transitionLifecycle, runMaintenance) mutate only
 * through the existing validated M5 paths.
 */
export interface MemoryFacade {
  recall(
    request: FacadeRecallRequest,
    context?: MemoryOperationContext
  ): MemoryApiResult<FacadeRecallResult>;
  ingest(
    request: IngestRequest,
    context?: MemoryOperationContext
  ): MemoryApiResult<FacadeIngestResult>;
  get(
    id: string,
    context?: MemoryOperationContext
  ): MemoryApiResult<FacadeGetResult>;
  revise(
    input: ReviseOperationInput,
    context?: MemoryOperationContext
  ): MemoryApiResult<FacadeRevisionResult>;
  transitionLifecycle(
    input: LifecycleTransitionInput,
    context?: MemoryOperationContext
  ): MemoryApiResult<MemoryReference>;
  runMaintenance(
    options: FacadeMaintenanceOptions,
    context?: MemoryOperationContext
  ): MemoryApiResult<FacadeMaintenanceResult>;
}
