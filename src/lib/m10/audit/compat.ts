/**
 * M10.1 — Legacy → canonical audit compatibility adapter.
 *
 * The legacy `M10AuditLog` in `./index.ts` remains available for callers that
 * have not migrated yet. This adapter converts its entries into the canonical
 * contract (`../types.ts` + `../audit.ts`) without mutating the source entry.
 *
 * Conversion rules:
 * - `eventId`, `timestamp`, `actor`, `objectiveId`, `taskId`, `evidenceRefs`,
 *   `authorization`, `result`, `rollbackCheckpoint`, `correlationId`, and
 *   `schemaVersion` are preserved.
 * - The legacy string `decision` is mapped through an explicit table to a
 *   canonical `decision.action`; the legacy result details become the
 *   rationale. Confidence is taken from `result.metrics.confidence` when it is
 *   a valid 0..1 value, otherwise 0 because the legacy decision carries no
 *   confidence of its own.
 * - Unknown fields, unknown decisions, missing identity, and structurally
 *   unsupported values are rejected instead of silently dropped.
 *
 * This module does not write, migrate, or dual-write. The canonical writer
 * still computes the integrity hash and validates the resulting entry.
 */

import { M10_CANONICAL_EVENT_TYPES } from "../audit";
import type { M10CanonicalAuditDraft } from "../audit";
import type {
  M10AuditEntry as LegacyM10AuditEntry,
  Decision as LegacyDecision,
} from "./index";
import type {
  AuthorizationRef,
  CheckpointReference,
  EvidenceRef,
  Result,
} from "../types";

export const LEGACY_DECISION_ACTIONS: Readonly<Record<LegacyDecision, string>> = {
  EVALUATION_COMPLETED: "m10.evaluation.completed",
  FAILURE_CLASSIFIED: "m10.failure.classified",
  DIAGNOSIS_GENERATED: "m10.diagnosis.generated",
  RECOVERY_PLAN_CREATED: "m10.recovery.planCreated",
  RECOVERY_AUTHORIZED: "m10.recovery.authorized",
  RECOVERY_EXECUTED: "m10.recovery.executed",
  RECOVERY_VERIFIED: "m10.recovery.verified",
  RECOVERY_ROLLED_BACK: "m10.recovery.rolledBack",
  LESSON_RECORDED: "m10.lesson.recorded",
  PROPOSAL_CREATED: "m10.proposal.created",
  PROPOSAL_APPROVED: "m10.proposal.approved",
  PROPOSAL_REJECTED: "m10.proposal.rejected",
  ESCALATION_TRIGGERED: "m10.escalation.triggered",
  LIMIT_EXCEEDED: "m10.limit.exceeded",
};

export class LegacyAuditConversionError extends Error {
  readonly path: string;

  constructor(path: string, message: string) {
    super(`[LegacyAuditConversionError] ${path}: ${message}`);
    this.name = "LegacyAuditConversionError";
    this.path = path;
  }
}

const LEGACY_FIELDS = new Set([
  "eventId",
  "eventType",
  "timestamp",
  "actor",
  "objectiveId",
  "taskId",
  "evidenceRefs",
  "decision",
  "authorization",
  "result",
  "rollbackCheckpoint",
  "correlationId",
  "schemaVersion",
]);

const ISO_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function isIsoTimestamp(value: unknown): value is string {
  return (
    typeof value === "string" &&
    ISO_TIMESTAMP.test(value) &&
    !Number.isNaN(Date.parse(value))
  );
}

function convertEvidenceRef(value: unknown, path: string): EvidenceRef {
  if (!isPlainRecord(value)) {
    throw new LegacyAuditConversionError(path, "Evidence reference must be a plain object");
  }
  if (!isNonEmptyString(value.refId)) {
    throw new LegacyAuditConversionError(`${path}.refId`, "Evidence reference ID is required");
  }
  if (!isNonEmptyString(value.type)) {
    throw new LegacyAuditConversionError(`${path}.type`, "Evidence type is required");
  }
  if (!isNonEmptyString(value.location)) {
    throw new LegacyAuditConversionError(`${path}.location`, "Evidence location is required");
  }
  if (!isIsoTimestamp(value.timestamp)) {
    throw new LegacyAuditConversionError(
      `${path}.timestamp`,
      "Evidence timestamp must be an ISO-8601 UTC string"
    );
  }
  if (!isNonEmptyString(value.integrityHash)) {
    throw new LegacyAuditConversionError(
      `${path}.integrityHash`,
      "Evidence integrity hash is required"
    );
  }

  const converted: EvidenceRef = {
    refId: value.refId,
    type: value.type as EvidenceRef["type"],
    location: value.location,
    timestamp: value.timestamp,
    integrityHash: value.integrityHash,
  };
  if (value.sizeBytes !== undefined) {
    if (!isFiniteNumber(value.sizeBytes) || value.sizeBytes < 0) {
      throw new LegacyAuditConversionError(
        `${path}.sizeBytes`,
        "Evidence size must be a non-negative finite number"
      );
    }
    converted.sizeBytes = value.sizeBytes;
  }
  if (value.contentType !== undefined) {
    if (!isNonEmptyString(value.contentType)) {
      throw new LegacyAuditConversionError(
        `${path}.contentType`,
        "Evidence content type must be a non-empty string"
      );
    }
    converted.contentType = value.contentType;
  }
  return converted;
}

function convertAuthorization(value: unknown): AuthorizationRef {
  if (!isPlainRecord(value)) {
    throw new LegacyAuditConversionError(
      "authorization",
      "Authorization must be a plain object"
    );
  }
  if (!isNonEmptyString(value.type)) {
    throw new LegacyAuditConversionError(
      "authorization.type",
      "Authorization type is required"
    );
  }

  const converted: AuthorizationRef = {
    type: value.type as AuthorizationRef["type"],
  };
  if (value.approvalId !== undefined) {
    if (!isNonEmptyString(value.approvalId)) {
      throw new LegacyAuditConversionError(
        "authorization.approvalId",
        "Approval ID must be a non-empty string"
      );
    }
    converted.approvalId = value.approvalId;
  }
  if (value.policyDecision !== undefined) {
    if (typeof value.policyDecision !== "string") {
      throw new LegacyAuditConversionError(
        "authorization.policyDecision",
        "Policy decision must be a string"
      );
    }
    converted.policyDecision = value.policyDecision;
  }
  if (value.permissions !== undefined) {
    if (
      !Array.isArray(value.permissions) ||
      !value.permissions.every((permission) => typeof permission === "string")
    ) {
      throw new LegacyAuditConversionError(
        "authorization.permissions",
        "Permissions must be an array of strings"
      );
    }
    converted.permissions = [...value.permissions] as AuthorizationRef["permissions"];
  }
  if (value.m6AuditSeq !== undefined) {
    if (
      !isFiniteNumber(value.m6AuditSeq) ||
      !Number.isInteger(value.m6AuditSeq) ||
      value.m6AuditSeq < 0
    ) {
      throw new LegacyAuditConversionError(
        "authorization.m6AuditSeq",
        "M6 audit sequence must be a non-negative integer"
      );
    }
    converted.m6AuditSeq = value.m6AuditSeq;
  }
  if (value.correlationId !== undefined) {
    if (!isNonEmptyString(value.correlationId)) {
      throw new LegacyAuditConversionError(
        "authorization.correlationId",
        "Authorization correlation ID must be a non-empty string"
      );
    }
    converted.correlationId = value.correlationId;
  }
  return converted;
}

function convertResult(value: unknown): Result {
  if (!isPlainRecord(value)) {
    throw new LegacyAuditConversionError("result", "Result must be a plain object");
  }
  if (typeof value.outcome !== "string") {
    throw new LegacyAuditConversionError("result.outcome", "Result outcome is required");
  }
  if (typeof value.details !== "string") {
    throw new LegacyAuditConversionError("result.details", "Result details must be a string");
  }

  const converted: Result = {
    outcome: value.outcome as Result["outcome"],
    details: value.details,
  };
  if (value.metrics !== undefined) {
    if (!isPlainRecord(value.metrics)) {
      throw new LegacyAuditConversionError("result.metrics", "Result metrics must be a plain object");
    }
    const metrics: Record<string, number> = {};
    for (const [key, metric] of Object.entries(value.metrics)) {
      if (!isFiniteNumber(metric)) {
        throw new LegacyAuditConversionError(
          `result.metrics.${key}`,
          "Result metrics must be finite numbers"
        );
      }
      metrics[key] = metric;
    }
    converted.metrics = metrics;
  }
  return converted;
}

function convertCheckpoint(value: unknown): CheckpointReference {
  if (!isPlainRecord(value)) {
    throw new LegacyAuditConversionError(
      "rollbackCheckpoint",
      "Rollback checkpoint must be a plain object"
    );
  }
  if (!isNonEmptyString(value.checkpointId)) {
    throw new LegacyAuditConversionError(
      "rollbackCheckpoint.checkpointId",
      "Checkpoint ID is required"
    );
  }
  if (!isNonEmptyString(value.projectId)) {
    throw new LegacyAuditConversionError(
      "rollbackCheckpoint.projectId",
      "Checkpoint project ID is required"
    );
  }
  if (!isNonEmptyString(value.integrityHash)) {
    throw new LegacyAuditConversionError(
      "rollbackCheckpoint.integrityHash",
      "Checkpoint integrity hash is required"
    );
  }
  if (!isIsoTimestamp(value.timestamp)) {
    throw new LegacyAuditConversionError(
      "rollbackCheckpoint.timestamp",
      "Checkpoint timestamp must be an ISO-8601 UTC string"
    );
  }
  return {
    checkpointId: value.checkpointId,
    projectId: value.projectId,
    integrityHash: value.integrityHash,
    timestamp: value.timestamp,
  };
}

function assertLegacyEntry(value: unknown): asserts value is LegacyM10AuditEntry {
  if (!isPlainRecord(value)) {
    throw new LegacyAuditConversionError("entry", "Legacy audit entry must be a plain object");
  }
  if (Object.getOwnPropertySymbols(value).length > 0) {
    throw new LegacyAuditConversionError(
      "entry",
      "Symbol-keyed legacy audit properties are not supported"
    );
  }
  for (const key of Object.keys(value)) {
    if (!LEGACY_FIELDS.has(key)) {
      throw new LegacyAuditConversionError(key, "Unsupported legacy audit field");
    }
  }

  if (!isNonEmptyString(value.eventId)) {
    throw new LegacyAuditConversionError("eventId", "Event ID is required");
  }
  if (
    typeof value.eventType !== "string" ||
    !(M10_CANONICAL_EVENT_TYPES as readonly string[]).includes(value.eventType)
  ) {
    throw new LegacyAuditConversionError(
      "eventType",
      `Unsupported event type: ${String(value.eventType)}`
    );
  }
  if (!isIsoTimestamp(value.timestamp)) {
    throw new LegacyAuditConversionError(
      "timestamp",
      "Timestamp must be an ISO-8601 UTC string"
    );
  }
  if (!isNonEmptyString(value.actor)) {
    throw new LegacyAuditConversionError("actor", "Actor is required");
  }
  if (!isNonEmptyString(value.objectiveId)) {
    throw new LegacyAuditConversionError("objectiveId", "Objective ID is required");
  }
  if (!isNonEmptyString(value.correlationId)) {
    throw new LegacyAuditConversionError("correlationId", "Correlation ID is required");
  }
  if (value.taskId !== undefined && !isNonEmptyString(value.taskId)) {
    throw new LegacyAuditConversionError("taskId", "Task ID must be a non-empty string");
  }
  if (!isNonEmptyString(value.schemaVersion)) {
    throw new LegacyAuditConversionError("schemaVersion", "Schema version is required");
  }
  if (
    typeof value.decision !== "string" ||
    !Object.prototype.hasOwnProperty.call(LEGACY_DECISION_ACTIONS, value.decision)
  ) {
    throw new LegacyAuditConversionError(
      "decision",
      `Unsupported legacy decision: ${String(value.decision)}`
    );
  }
  if (!Array.isArray(value.evidenceRefs)) {
    throw new LegacyAuditConversionError("evidenceRefs", "Evidence references must be an array");
  }
  if (!isPlainRecord(value.authorization)) {
    throw new LegacyAuditConversionError(
      "authorization",
      "Authorization must be a plain object"
    );
  }
  if (!isPlainRecord(value.result)) {
    throw new LegacyAuditConversionError("result", "Result must be a plain object");
  }
}

/**
 * Convert one legacy audit entry into a canonical draft with preserved
 * identity. The source object and its nested values are never mutated.
 */
export function toCanonicalAuditDraft(
  legacy: LegacyM10AuditEntry
): M10CanonicalAuditDraft {
  assertLegacyEntry(legacy);

  const result = convertResult(legacy.result);
  const confidence = result.metrics?.confidence;
  if (
    confidence !== undefined &&
    (!isFiniteNumber(confidence) || confidence < 0 || confidence > 1)
  ) {
    throw new LegacyAuditConversionError(
      "result.metrics.confidence",
      "Legacy decision confidence must be a finite number between 0 and 1"
    );
  }

  const evidenceRefs = legacy.evidenceRefs.map((ref, index) =>
    convertEvidenceRef(ref, `evidenceRefs[${index}]`)
  );
  const authorization = convertAuthorization(legacy.authorization);
  const decision = {
    action: LEGACY_DECISION_ACTIONS[legacy.decision],
    rationale: result.details,
    confidence: confidence ?? 0,
  };

  return {
    eventId: legacy.eventId,
    timestamp: legacy.timestamp,
    eventType: legacy.eventType,
    actor: legacy.actor,
    objectiveId: legacy.objectiveId,
    ...(legacy.taskId !== undefined ? { taskId: legacy.taskId } : {}),
    evidenceRefs,
    decision,
    authorization,
    result,
    ...(legacy.rollbackCheckpoint !== undefined
      ? { rollbackCheckpoint: convertCheckpoint(legacy.rollbackCheckpoint) }
      : {}),
    correlationId: legacy.correlationId,
    schemaVersion: legacy.schemaVersion,
  };
}
