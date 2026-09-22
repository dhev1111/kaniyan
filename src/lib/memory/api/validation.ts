/**
 * M5.10 – Facade boundary validation.
 * Total functions: invalid input yields issues, never throws.
 * All bounds reuse MEMORY_LIMITS; no duplicated constants.
 */

import { MEMORY_LIMITS } from "../limits";
import { isIsoDate, memoryId, nowIso } from "../util";
import {
  isMemoryConfidence,
  isMemoryImportance,
  isMemoryScope,
  isMemorySourceKind,
  isMemoryStatus,
  isMemoryType,
} from "../validation";
import type { ValidationIssue } from "../validation";
import type { FacadeRecallRequest, MemoryOperationContext } from "./types";
import type { IngestRequest } from "../ingestion";
import type { MaintenanceOptions } from "../maintenance/maintenance";
import type { LifecycleTransitionInput, ReviseOperationInput } from "./types";
import type { ResolvedMemoryOperationContext } from "./types";

const MAX_CONTEXT_FIELD_CHARS = MEMORY_LIMITS.MAX_SOURCE_ID_CHARS;

function issue(issues: ValidationIssue[], path: string, message: string): void {
  issues.push({ path, message });
}

function checkContextField(
  issues: ValidationIssue[],
  context: MemoryOperationContext,
  field: "operationId" | "actor" | "source" | "correlationId" | "provenance"
): void {
  const value = context[field];
  if (value === undefined) return;
  if (typeof value !== "string" || value.trim() === "") {
    issue(issues, `context.${field}`, `context.${field} must be a non-empty string`);
  } else if (value.length > MAX_CONTEXT_FIELD_CHARS) {
    issue(issues, `context.${field}`, `context.${field} exceeds the length bound`);
  }
}

export type ContextValidation =
  | { ok: true; context: ResolvedMemoryOperationContext }
  | { ok: false; issues: ValidationIssue[] };

/**
 * Validates an operation context and resolves defaults.
 * operationId defaults to a deterministic hash of the remaining fields;
 * requestedAt defaults to the current ISO timestamp.
 */
export function validateOperationContext(
  raw: unknown
): ContextValidation {
  if (raw === undefined) {
    const requestedAt = nowIso();
    return {
      ok: true,
      context: {
        operationId: memoryId("op", "anonymous", requestedAt),
        requestedAt,
      },
    };
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, issues: [{ path: "context", message: "context must be an object" }] };
  }
  const context = raw as MemoryOperationContext;
  const issues: ValidationIssue[] = [];
  checkContextField(issues, context, "operationId");
  checkContextField(issues, context, "actor");
  checkContextField(issues, context, "source");
  checkContextField(issues, context, "correlationId");
  checkContextField(issues, context, "provenance");
  if (context.requestedAt !== undefined && !isIsoDate(context.requestedAt)) {
    issue(issues, "context.requestedAt", "context.requestedAt must be an ISO date");
  }
  if (issues.length > 0) return { ok: false, issues };
  const requestedAt = context.requestedAt ?? nowIso();
  return {
    ok: true,
    context: {
      operationId:
        context.operationId ??
        memoryId(
          "op",
          context.actor ?? "anonymous",
          context.source ?? "facade",
          context.correlationId ?? requestedAt
        ),
      actor: context.actor,
      source: context.source,
      correlationId: context.correlationId,
      provenance: context.provenance,
      requestedAt,
    },
  };
}

export type RequestValidation =
  | { ok: true }
  | { ok: false; issues: ValidationIssue[]; limitExceeded: boolean };

function fail(path: string, message: string, limitExceeded = false): RequestValidation {
  return { ok: false, issues: [{ path, message }], limitExceeded };
}

function checkStringArray(
  values: unknown,
  path: string,
  element: (value: string) => boolean,
  elementMessage: string
): RequestValidation | null {
  if (!Array.isArray(values)) return fail(path, `${path} must be an array`);
  for (const value of values) {
    if (typeof value !== "string" || !element(value)) {
      return fail(path, `${path}: ${elementMessage}: ${String(value)}`);
    }
  }
  return null;
}

function checkNonEmptyStringArray(values: unknown, path: string): RequestValidation | null {
  if (!Array.isArray(values)) return fail(path, `${path} must be an array`);
  for (const value of values) {
    if (typeof value !== "string" || value.trim() === "") {
      return fail(path, `${path} entries must be non-empty strings`);
    }
  }
  return null;
}

/** Boundary checks for M5.9 recall filters; ranking itself stays in M5.9. */
export function validateRecallRequest(request: unknown): RequestValidation {
  if (!request || typeof request !== "object" || Array.isArray(request)) {
    return fail("request", "recall request must be an object");
  }
  const candidate = request as Partial<FacadeRecallRequest>;
  if (typeof candidate.text !== "string") {
    return fail("text", "text must be a string");
  }
  if (candidate.limit !== undefined) {
    if (!Number.isInteger(candidate.limit) || candidate.limit < 1) {
      return fail("limit", "limit must be an integer >= 1");
    }
    if (candidate.limit > MEMORY_LIMITS.MAX_RECALL_CANDIDATES) {
      return fail(
        "limit",
        `limit exceeds ${MEMORY_LIMITS.MAX_RECALL_CANDIDATES}`,
        true
      );
    }
  }
  if (candidate.memoryTypes !== undefined) {
    const bad = checkStringArray(candidate.memoryTypes, "memoryTypes", isMemoryType, "unknown memory type");
    if (bad) return bad;
  }
  if (candidate.scopes !== undefined) {
    const bad = checkStringArray(candidate.scopes, "scopes", isMemoryScope, "unknown scope");
    if (bad) return bad;
  }
  if (candidate.statuses !== undefined) {
    const bad = checkStringArray(candidate.statuses, "statuses", isMemoryStatus, "unknown status");
    if (bad) return bad;
  }
  if (candidate.tags !== undefined) {
    const bad = checkNonEmptyStringArray(candidate.tags, "tags");
    if (bad) return bad;
  }
  if (candidate.confidence !== undefined) {
    const bad = checkStringArray(candidate.confidence, "confidence", isMemoryConfidence, "unknown confidence");
    if (bad) return bad;
  }
  if (candidate.minImportance !== undefined && !isMemoryImportance(candidate.minImportance)) {
    return fail("minImportance", `unknown importance: ${String(candidate.minImportance)}`);
  }
  if (candidate.sourceKinds !== undefined) {
    const bad = checkStringArray(candidate.sourceKinds, "sourceKinds", isMemorySourceKind, "unknown source kind");
    if (bad) return bad;
  }
  if (candidate.includeArchived !== undefined && typeof candidate.includeArchived !== "boolean") {
    return fail("includeArchived", "includeArchived must be a boolean");
  }
  if (candidate.contextBudget !== undefined) {
    if (!Number.isInteger(candidate.contextBudget) || candidate.contextBudget < 1) {
      return fail("contextBudget", "contextBudget must be an integer >= 1");
    }
    if (candidate.contextBudget > MEMORY_LIMITS.MAX_RECALL_CONTEXT_BUDGET) {
      return fail(
        "contextBudget",
        `contextBudget exceeds ${MEMORY_LIMITS.MAX_RECALL_CONTEXT_BUDGET}`,
        true
      );
    }
  }
  if (candidate.asOf !== undefined && !isIsoDate(candidate.asOf)) {
    return fail("asOf", "asOf must be an ISO date");
  }
  if (candidate.scoringWeights !== undefined) {
    const weights = candidate.scoringWeights as unknown as Record<string, unknown>;
    if (!weights || typeof weights !== "object" || Array.isArray(weights)) {
      return fail("scoringWeights", "scoringWeights must be an object");
    }
    for (const field of ["recency", "importance", "confidence", "accessFrequency"] as const) {
      const value = weights[field];
      if (value !== undefined && (typeof value !== "number" || !Number.isFinite(value))) {
        return fail("scoringWeights", `scoringWeights.${field} must be a finite number`);
      }
    }
  }
  if (candidate.resolveLineage !== undefined && typeof candidate.resolveLineage !== "function") {
    return fail("resolveLineage", "resolveLineage must be a function");
  }
  return { ok: true };
}

/** Boundary checks for M5.2 ingestion batches; chunking/dedup stay in M5.2. */
export function validateIngestRequest(request: unknown): RequestValidation {
  if (!request || typeof request !== "object" || Array.isArray(request)) {
    return fail("request", "ingest request must be an object");
  }
  const candidate = request as Partial<IngestRequest>;
  if (!Array.isArray(candidate.sources)) {
    return fail("sources", "sources must be an array");
  }
  if (candidate.sources.length === 0) {
    return fail("sources", "sources must be a non-empty array");
  }
  if (candidate.sources.length > MEMORY_LIMITS.MAX_MEMORY_PAGE_SIZE) {
    return fail(
      "sources",
      `sources exceed ${MEMORY_LIMITS.MAX_MEMORY_PAGE_SIZE}`,
      true
    );
  }
  if (candidate.options !== undefined) {
    if (!candidate.options || typeof candidate.options !== "object" || Array.isArray(candidate.options)) {
      return fail("options", "options must be an object");
    }
  }
  return { ok: true };
}

/** Boundary checks for memory ids; store semantics (non-empty, bounded). */
export function validateMemoryId(raw: unknown): RequestValidation {
  if (typeof raw !== "string" || raw.trim() === "") {
    return fail("memoryId", "memory id must be a non-empty string");
  }
  if (raw.length > MEMORY_LIMITS.MAX_SOURCE_ID_CHARS) {
    return fail("memoryId", "memory id exceeds the length bound", true);
  }
  return { ok: true };
}

/** Boundary checks for M5.8 revisions; versioning logic stays in M5.8. */
export function validateReviseInput(raw: unknown): RequestValidation {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return fail("input", "revise input must be an object");
  }
  const candidate = raw as Partial<ReviseOperationInput>;
  const idCheck = validateMemoryId(candidate.memoryId);
  if (!idCheck.ok) return idCheck;
  if (
    candidate.content === undefined &&
    candidate.confidence === undefined &&
    candidate.status === undefined
  ) {
    return fail("input", "at least one of content, confidence or status is required");
  }
  if (candidate.content !== undefined) {
    if (typeof candidate.content !== "string" || candidate.content.length === 0) {
      return fail("content", "content must be a non-empty string");
    }
    if (candidate.content.length > MEMORY_LIMITS.MAX_MEMORY_CONTENT_CHARS) {
      return fail(
        "content",
        `content exceeds ${MEMORY_LIMITS.MAX_MEMORY_CONTENT_CHARS}`,
        true
      );
    }
  }
  if (candidate.confidence !== undefined && !isMemoryConfidence(candidate.confidence)) {
    return fail("confidence", `unknown confidence: ${String(candidate.confidence)}`);
  }
  if (candidate.status !== undefined && !isMemoryStatus(candidate.status)) {
    return fail("status", `unknown status: ${String(candidate.status)}`);
  }
  if (candidate.changeNote !== undefined) {
    if (typeof candidate.changeNote !== "string" || candidate.changeNote.trim() === "") {
      return fail("changeNote", "changeNote must be a non-empty string");
    }
    if (candidate.changeNote.length > MEMORY_LIMITS.MAX_REASON_CHARS) {
      return fail(
        "changeNote",
        `changeNote exceeds ${MEMORY_LIMITS.MAX_REASON_CHARS}`,
        true
      );
    }
  }
  return { ok: true };
}

/** Boundary checks for M5.6 lifecycle transitions. */
export function validateLifecycleInput(raw: unknown): RequestValidation {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return fail("input", "lifecycle input must be an object");
  }
  const candidate = raw as Partial<LifecycleTransitionInput>;
  const idCheck = validateMemoryId(candidate.memoryId);
  if (!idCheck.ok) return idCheck;
  if (!isMemoryStatus(candidate.to ?? "")) {
    return fail("to", `unknown status: ${String(candidate.to)}`);
  }
  return { ok: true };
}

/** Boundary checks for M5.7 maintenance runs; execution stays in M5.7. */
export function validateMaintenanceOptions(raw: unknown): RequestValidation {
  if (raw === undefined) return { ok: true };
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return fail("options", "maintenance options must be an object");
  }
  const candidate = raw as Partial<MaintenanceOptions>;
  if (candidate.dryRun !== undefined && typeof candidate.dryRun !== "boolean") {
    return fail("dryRun", "dryRun must be a boolean");
  }
  if (candidate.asOf !== undefined && !isIsoDate(candidate.asOf)) {
    return fail("asOf", "asOf must be an ISO date");
  }
  if (candidate.maxOperations !== undefined) {
    if (!Number.isInteger(candidate.maxOperations) || candidate.maxOperations < 1) {
      return fail("maxOperations", "maxOperations must be an integer >= 1");
    }
    if (candidate.maxOperations > MEMORY_LIMITS.MAX_MAINTENANCE_RECORDS) {
      return fail(
        "maxOperations",
        `maxOperations exceeds ${MEMORY_LIMITS.MAX_MAINTENANCE_RECORDS}`,
        true
      );
    }
  }
  if (candidate.policy !== undefined) {
    if (!candidate.policy || typeof candidate.policy !== "object" || Array.isArray(candidate.policy)) {
      return fail("policy", "policy must be an object");
    }
  }
  return { ok: true };
}
