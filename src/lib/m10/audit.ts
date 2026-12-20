/**
 * M10.1 — M10 Audit / Evidence Layer
 * Immutable record of all M10 decisions with SHA-256 integrity.
 *
 * INTEGRITY MODEL
 * Each entry's `integrityHash` covers its own canonical fields plus the
 * hash of its predecessor, forming a SHA-256 chain.
 *
 * Retention is bounded (M10_LIMITS.MAX_AUDIT_RECORDS). When the oldest
 * entry is evicted, the retained head still references its evicted
 * predecessor's hash. Verification therefore restarts from an ANCHOR —
 * the hash of the most recently evicted entry — instead of the genesis
 * constant. This preserves correct verification of the retained segment
 * and keeps it cryptographically bound to the evicted history's endpoint.
 *
 * LIMITATION (never implied otherwise): once the log is anchored,
 * `verifyChain() === true` proves the integrity of the RETAINED SEGMENT
 * only. It cannot prove the integrity of evicted history, which is no
 * longer held and is never re-verified. Callers must consult
 * `getChainAnchor()` to learn whether `anchored` is true. Entries exported
 * from an anchored log are marked accordingly and are never presented as
 * proof of evicted history.
 *
 * LIMITATION: the log is in-memory only and does NOT survive process
 * restarts. Nothing here is durable storage.
 *
 * ENTRY VALIDATION: `record()` and `recordConverted()` validate the complete
 * canonical entry before appending it. Invalid entries raise
 * `M10AuditValidationError` and nothing is stored. The legacy
 * `validateM10AuditEntry` in `audit/index.ts` remains a separate validator for
 * legacy entries. Values outside the canonical domain below are likewise
 * rejected before they can enter the log.
 *
 * READ ACCESS: `getEvents()` and `getEvent()` return detached deep copies.
 * Callers cannot mutate the retained log through a returned object. The
 * same applies to the entry returned by `record()`. There is no production
 * mutation API for stored entries.
 *
 * BEHAVIOR CHANGE (2026 audit-integrity hardening): the digest now covers
 * the generated event id and timestamp, the predecessor hash, and all
 * nested content. Values outside the documented JSON-compatible domain are
 * rejected instead of being coerced. Digests produced by earlier revisions
 * are therefore NOT comparable with digests produced now. This is safe
 * today because the audit log is in-memory only — there is no durable audit
 * history to migrate. Any future persistence must be introduced AFTER this
 * change.
 */

import crypto from "crypto";
import {
  M10AuditEntry,
  M10EventType,
  M10_LIMITS,
  createValidationIssue,
} from "./types";
import type {
  AuthorizationRef,
  EvidenceType,
  Result,
  ValidationIssue,
  ValidationResult,
} from "./types";

export type M10AuditEntryContent = Omit<
  M10AuditEntry,
  "eventId" | "timestamp" | "integrityHash"
>;

/**
 * Canonical draft with preserved identity, used when importing a legacy entry.
 * The writer still computes the integrity hash; callers cannot supply it.
 */
export type M10CanonicalAuditDraft = M10AuditEntryContent &
  Pick<M10AuditEntry, "eventId" | "timestamp">;

export interface M10AuditLayer {
  record(entry: M10AuditEntryContent): M10AuditEntry;
  /**
   * Record a converted entry while preserving its original event id and
   * timestamp. Used by the legacy compatibility adapter only; identity is
   * still validated and the integrity hash is still computed by this writer.
   */
  recordConverted(entry: M10CanonicalAuditDraft): M10AuditEntry;
  getEvents(filter?: AuditFilter): M10AuditEntry[];
  getEvent(eventId: string): M10AuditEntry | undefined;
  verifyIntegrity(eventId: string): boolean;
  verifyChain(): boolean;
  exportAudit(): string;
  /**
   * Chain anchor state. `anchored` is true once eviction occurred; the
   * retained segment is then verified from `anchorHash` and says nothing
   * about evicted history.
   */
  getChainAnchor(): M10AuditAnchor;
}

export interface M10AuditAnchor {
  /** False until the first eviction. */
  readonly anchored: boolean;
  /** Hash the retained chain restarts from (genesis value when unanchored). */
  readonly anchorHash: string;
  /** Number of evicted entries no longer retained. */
  readonly evictedCount: number;
}

export interface AuditFilter {
  eventType?: M10EventType;
  actor?: string;
  objectiveId?: string;
  taskId?: string;
  correlationId?: string;
  cycleId?: string;
  attemptId?: string;
  idempotencyKey?: string;
  fromTimestamp?: string;
  toTimestamp?: string;
  limit?: number;
}

/** The complete canonical M10 event vocabulary. */
export const M10_CANONICAL_EVENT_TYPES = [
  "EVALUATION_COMPLETED",
  "FAILURE_DETECTED",
  "DIAGNOSIS_GENERATED",
  "RECOVERY_PLANNED",
  "RECOVERY_EXECUTED",
  "VERIFICATION_COMPLETED",
  "LESSON_RECORDED",
  "PROPOSAL_CREATED",
  "PROPOSAL_APPROVED",
  "PROPOSAL_REJECTED",
  "ESCALATION_TRIGGERED",
  "STATE_TRANSITION",
  "LIMIT_ENFORCED",
  "LIMIT_EXCEEDED",
  "ROLLBACK_EXECUTED",
  "CHECKPOINT_CREATED",
  "EVIDENCE_RECORDED",
] as const satisfies readonly M10EventType[];

const EVIDENCE_TYPES: readonly EvidenceType[] = [
  "LOG",
  "METRIC",
  "SNAPSHOT",
  "CHECKPOINT",
  "AUDIT",
  "MEMORY",
  "CODE_DIFF",
  "EXECUTION_TRACE",
  "TEST_RESULT",
  "BUILD_OUTPUT",
];

const RESULT_OUTCOMES: readonly Result["outcome"][] = [
  "SUCCESS",
  "FAILURE",
  "PARTIAL",
  "ESCALATED",
  "PENDING",
  "INCONCLUSIVE",
];

const AUTHORIZATION_TYPES: readonly AuthorizationRef["type"][] = [
  "M6_POLICY_GRANT",
  "M6_APPROVAL",
  "NONE",
];

const SHA256_HEX = /^[0-9a-f]{64}$/;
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

function isCanonicalEventType(value: unknown): value is M10EventType {
  return (
    typeof value === "string" &&
    (M10_CANONICAL_EVENT_TYPES as readonly string[]).includes(value)
  );
}

function validateEvidenceRef(
  value: unknown,
  path: string,
  issues: ValidationIssue[]
): void {
  if (!isPlainRecord(value)) {
    issues.push(createValidationIssue(path, "Evidence reference must be a plain object"));
    return;
  }
  if (!isNonEmptyString(value.refId)) {
    issues.push(createValidationIssue(`${path}.refId`, "Evidence reference ID is required"));
  }
  if (
    typeof value.type !== "string" ||
    !(EVIDENCE_TYPES as readonly string[]).includes(value.type)
  ) {
    issues.push(createValidationIssue(`${path}.type`, `Invalid evidence type: ${String(value.type)}`));
  }
  if (!isNonEmptyString(value.location)) {
    issues.push(createValidationIssue(`${path}.location`, "Evidence location is required"));
  }
  if (!isIsoTimestamp(value.timestamp)) {
    issues.push(
      createValidationIssue(`${path}.timestamp`, "Evidence timestamp must be an ISO-8601 UTC string")
    );
  }
  if (!isNonEmptyString(value.integrityHash)) {
    issues.push(
      createValidationIssue(`${path}.integrityHash`, "Evidence reference must have an integrity hash")
    );
  }
  if (
    value.sizeBytes !== undefined &&
    (!isFiniteNumber(value.sizeBytes) || value.sizeBytes < 0)
  ) {
    issues.push(
      createValidationIssue(`${path}.sizeBytes`, "Evidence size must be a non-negative finite number")
    );
  }
  if (value.contentType !== undefined && !isNonEmptyString(value.contentType)) {
    issues.push(
      createValidationIssue(`${path}.contentType`, "Evidence content type must be a non-empty string")
    );
  }
}

function validateDecision(
  value: unknown,
  issues: ValidationIssue[]
): void {
  if (!isPlainRecord(value)) {
    issues.push(createValidationIssue("decision", "Decision must be a plain object"));
    return;
  }
  if (!isNonEmptyString(value.action)) {
    issues.push(createValidationIssue("decision.action", "Decision action is required"));
  }
  if (typeof value.rationale !== "string") {
    issues.push(createValidationIssue("decision.rationale", "Decision rationale must be a string"));
  }
  if (
    !isFiniteNumber(value.confidence) ||
    value.confidence < 0 ||
    value.confidence > 1
  ) {
    issues.push(
      createValidationIssue(
        "decision.confidence",
        "Decision confidence must be a finite number between 0 and 1"
      )
    );
  }
  if (value.alternativesConsidered !== undefined) {
    if (
      !Array.isArray(value.alternativesConsidered) ||
      !value.alternativesConsidered.every((item) => typeof item === "string")
    ) {
      issues.push(
        createValidationIssue(
          "decision.alternativesConsidered",
          "Alternatives considered must be an array of strings"
        )
      );
    }
  }
}

function validateAuthorization(
  value: unknown,
  issues: ValidationIssue[]
): void {
  if (!isPlainRecord(value)) {
    issues.push(createValidationIssue("authorization", "Authorization must be a plain object"));
    return;
  }
  if (
    typeof value.type !== "string" ||
    !(AUTHORIZATION_TYPES as readonly string[]).includes(value.type)
  ) {
    issues.push(
      createValidationIssue(
        "authorization.type",
        `Invalid authorization type: ${String(value.type)}`
      )
    );
  }
  if (value.type === "M6_APPROVAL" && !isNonEmptyString(value.approvalId)) {
    issues.push(
      createValidationIssue(
        "authorization.approvalId",
        "M6 approval authorization requires an approval ID"
      )
    );
  }
  if (value.approvalId !== undefined && !isNonEmptyString(value.approvalId)) {
    issues.push(
      createValidationIssue("authorization.approvalId", "Approval ID must be a non-empty string")
    );
  }
  if (value.policyDecision !== undefined && typeof value.policyDecision !== "string") {
    issues.push(
      createValidationIssue("authorization.policyDecision", "Policy decision must be a string")
    );
  }
  if (
    value.permissions !== undefined &&
    (!Array.isArray(value.permissions) ||
      !value.permissions.every((permission) => typeof permission === "string"))
  ) {
    issues.push(
      createValidationIssue("authorization.permissions", "Permissions must be an array of strings")
    );
  }
  if (
    value.m6AuditSeq !== undefined &&
    (!isFiniteNumber(value.m6AuditSeq) ||
      !Number.isInteger(value.m6AuditSeq) ||
      value.m6AuditSeq < 0)
  ) {
    issues.push(
      createValidationIssue(
        "authorization.m6AuditSeq",
        "M6 audit sequence must be a non-negative integer"
      )
    );
  }
  if (value.correlationId !== undefined && !isNonEmptyString(value.correlationId)) {
    issues.push(
      createValidationIssue(
        "authorization.correlationId",
        "Authorization correlation ID must be a non-empty string"
      )
    );
  }
}

function validateResult(
  value: unknown,
  issues: ValidationIssue[]
): void {
  if (!isPlainRecord(value)) {
    issues.push(createValidationIssue("result", "Result must be a plain object"));
    return;
  }
  if (
    typeof value.outcome !== "string" ||
    !(RESULT_OUTCOMES as readonly string[]).includes(value.outcome)
  ) {
    issues.push(
      createValidationIssue("result.outcome", `Invalid result outcome: ${String(value.outcome)}`)
    );
  }
  if (typeof value.details !== "string") {
    issues.push(createValidationIssue("result.details", "Result details must be a string"));
  }
  if (value.metrics !== undefined && !isPlainRecord(value.metrics)) {
    issues.push(createValidationIssue("result.metrics", "Result metrics must be a plain object"));
  }
}

function validateCheckpoint(
  value: unknown,
  issues: ValidationIssue[]
): void {
  if (!isPlainRecord(value)) {
    issues.push(
      createValidationIssue("rollbackCheckpoint", "Rollback checkpoint must be a plain object")
    );
    return;
  }
  if (!isNonEmptyString(value.checkpointId)) {
    issues.push(
      createValidationIssue("rollbackCheckpoint.checkpointId", "Checkpoint ID is required")
    );
  }
  if (!isNonEmptyString(value.projectId)) {
    issues.push(
      createValidationIssue("rollbackCheckpoint.projectId", "Checkpoint project ID is required")
    );
  }
  if (!isNonEmptyString(value.integrityHash)) {
    issues.push(
      createValidationIssue("rollbackCheckpoint.integrityHash", "Checkpoint integrity hash is required")
    );
  }
  if (!isIsoTimestamp(value.timestamp)) {
    issues.push(
      createValidationIssue(
        "rollbackCheckpoint.timestamp",
        "Checkpoint timestamp must be an ISO-8601 UTC string"
      )
    );
  }
}

/**
 * Validate a complete canonical M10 audit entry, including its generated
 * identity and integrity hash. Returns every issue it can find and never
 * throws on malformed input.
 */
export function validateCanonicalM10AuditEntry(entry: unknown): ValidationResult {
  const issues: ValidationIssue[] = [];
  const add = (path: string, message: string): void => {
    issues.push(createValidationIssue(path, message));
  };

  if (!isPlainRecord(entry)) {
    add("entry", "M10 audit entry must be a plain object");
    return { valid: false, issues };
  }

  if (!isNonEmptyString(entry.eventId)) add("eventId", "Event ID is required");
  if (!isCanonicalEventType(entry.eventType)) {
    add("eventType", `Invalid event type: ${String(entry.eventType)}`);
  }
  if (!isIsoTimestamp(entry.timestamp)) {
    add("timestamp", "Timestamp must be an ISO-8601 UTC string");
  }
  if (!isNonEmptyString(entry.actor)) add("actor", "Actor is required");
  if (!isNonEmptyString(entry.objectiveId)) add("objectiveId", "Objective ID is required");
  if (!isNonEmptyString(entry.correlationId)) {
    add("correlationId", "Correlation ID is required");
  }
  if (entry.taskId !== undefined && !isNonEmptyString(entry.taskId)) {
    add("taskId", "Task ID must be a non-empty string");
  }
  if (entry.schemaVersion !== undefined && !isNonEmptyString(entry.schemaVersion)) {
    add("schemaVersion", "Schema version must be a non-empty string");
  }
  if (entry.cycleId !== undefined && !isNonEmptyString(entry.cycleId)) {
    add("cycleId", "Cycle ID must be a non-empty string");
  }
  if (entry.attemptId !== undefined && !isNonEmptyString(entry.attemptId)) {
    add("attemptId", "Attempt ID must be a non-empty string");
  }
  if (entry.idempotencyKey !== undefined && !isNonEmptyString(entry.idempotencyKey)) {
    add("idempotencyKey", "Idempotency key must be a non-empty string");
  }
  if (
    entry.sequence !== undefined &&
    (!isFiniteNumber(entry.sequence) ||
      !Number.isInteger(entry.sequence) ||
      entry.sequence < 0)
  ) {
    add("sequence", "Sequence must be a non-negative integer");
  }
  if (
    !isNonEmptyString(entry.integrityHash) ||
    !SHA256_HEX.test(entry.integrityHash)
  ) {
    add("integrityHash", "Integrity hash must be a SHA-256 hex digest");
  }

  if (!Array.isArray(entry.evidenceRefs)) {
    add("evidenceRefs", "Evidence references must be an array");
  } else {
    if (entry.evidenceRefs.length > M10_LIMITS.MAX_EVIDENCE_REFS_PER_EVENT) {
      add(
        "evidenceRefs",
        `Evidence references exceed maximum ${M10_LIMITS.MAX_EVIDENCE_REFS_PER_EVENT}`
      );
    }
    for (let index = 0; index < entry.evidenceRefs.length; index++) {
      const ref = entry.evidenceRefs[index];
      if (ref === undefined) {
        add(`evidenceRefs[${index}]`, "Evidence reference is required");
      } else {
        validateEvidenceRef(ref, `evidenceRefs[${index}]`, issues);
      }
    }
  }

  validateDecision(entry.decision, issues);
  validateAuthorization(entry.authorization, issues);
  validateResult(entry.result, issues);
  if (entry.rollbackCheckpoint !== undefined) {
    validateCheckpoint(entry.rollbackCheckpoint, issues);
  }

  return { valid: issues.length === 0, issues };
}

function generateEventId(): string {
  return `m10-audit-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}

/** Maximum nesting depth accepted inside an audited entry. */
export const MAX_CANONICAL_DEPTH = 32;

export type AuditCanonicalErrorCode =
  | "UNDEFINED_VALUE"
  | "NON_FINITE_NUMBER"
  | "NEGATIVE_ZERO"
  | "UNSUPPORTED_TYPE"
  | "ACCESSOR_PROPERTY"
  | "SPARSE_ARRAY"
  | "CIRCULAR_REFERENCE"
  | "MAX_DEPTH_EXCEEDED";

/**
 * Raised when a value cannot be represented unambiguously in the audit
 * format. Callers receive it from `record()`; nothing is appended.
 */
export class AuditCanonicalizationError extends Error {
  readonly code: AuditCanonicalErrorCode;
  readonly path: string;

  constructor(code: AuditCanonicalErrorCode, path: string, detail: string) {
    super(`[${code}] ${path}: ${detail}`);
    this.name = "AuditCanonicalizationError";
    this.code = code;
    this.path = path;
  }
}

/**
 * Raised when a canonical entry fails schema validation. Nothing is appended.
 */
export class M10AuditValidationError extends Error {
  readonly issues: readonly ValidationIssue[];

  constructor(issues: readonly ValidationIssue[]) {
    super(
      `Invalid M10 audit entry: ${issues
        .map((issue) => `${issue.path}: ${issue.message}`)
        .join("; ")}`
    );
    this.name = "M10AuditValidationError";
    this.issues = issues.map((issue) => ({ ...issue }));
  }
}

/**
 * Deterministic, UNAMBIGUOUS canonicalization.
 *
 * Supported domain (everything else is rejected, never coerced):
 * - null, booleans, strings
 * - finite numbers except negative zero
 * - dense arrays of supported values with no extra own properties
 * - plain data objects (prototype `Object.prototype` or null) with supported
 *   values and data properties only
 *
 * Explicitly REJECTED (each has a distinct, documented reason):
 * - `undefined`      — no JSON representation; would collapse onto null
 * - `NaN`, `Infinity`, `-Infinity` — would collapse onto null
 * - negative zero    — JSON collapses `-0` to `0`; ambiguous
 * - `BigInt`         — not serializable by JSON.stringify
 * - functions, symbols — not data; symbols are also invisible to Object.keys
 * - `Date`, `Map`, `Set`, class instances — prototype is not a plain object,
 *   and their internal state would collapse onto `{}`
 * - sparse arrays    — holes would serialize as `null` or collapse onto `[]`
 * - arrays with extra own properties — those properties are not element data
 * - accessor properties (getters/setters) — reading them is not deterministic
 *   and can change between validation and storage
 * - circular references — cannot terminate
 * - anything deeper than MAX_CANONICAL_DEPTH — bounded traversal
 *
 * Object keys are sorted at every depth, so representation is deterministic
 * and independent of insertion order. Distinct supported values cannot
 * collide: strings are quoted, `[`/`{` distinguish arrays from objects, array
 * positions are explicit, and no value is coerced to another.
 */
function canonicalize(
  value: unknown,
  path: string,
  depth: number,
  ancestors: WeakSet<object>
): string {
  if (depth > MAX_CANONICAL_DEPTH) {
    throw new AuditCanonicalizationError(
      "MAX_DEPTH_EXCEEDED",
      path,
      `exceeds maximum depth ${MAX_CANONICAL_DEPTH}`
    );
  }

  if (value === null) return "null";

  const type = typeof value;

  if (type === "boolean") return value ? "true" : "false";
  if (type === "string") return JSON.stringify(value);

  if (type === "number") {
    const num = value as number;
    if (!Number.isFinite(num)) {
      throw new AuditCanonicalizationError(
        "NON_FINITE_NUMBER",
        path,
        "NaN and Infinity are not auditable"
      );
    }
    if (Object.is(num, -0)) {
      throw new AuditCanonicalizationError(
        "NEGATIVE_ZERO",
        path,
        "negative zero is ambiguous in JSON"
      );
    }
    return JSON.stringify(num);
  }

  if (type === "undefined") {
    throw new AuditCanonicalizationError(
      "UNDEFINED_VALUE",
      path,
      "undefined is not representable"
    );
  }
  if (type === "bigint") {
    throw new AuditCanonicalizationError(
      "UNSUPPORTED_TYPE",
      path,
      "BigInt is not supported"
    );
  }
  if (type === "function" || type === "symbol") {
    throw new AuditCanonicalizationError(
      "UNSUPPORTED_TYPE",
      path,
      `${type} values are not auditable data`
    );
  }

  const object = value as object;
  if (ancestors.has(object)) {
    throw new AuditCanonicalizationError(
      "CIRCULAR_REFERENCE",
      path,
      "circular references cannot be audited"
    );
  }

  if (Array.isArray(value)) {
    if (Object.getOwnPropertySymbols(value).length > 0) {
      throw new AuditCanonicalizationError(
        "UNSUPPORTED_TYPE",
        path,
        "symbol-keyed array properties are not auditable"
      );
    }

    const length = value.length;
    const ownNames = Object.getOwnPropertyNames(value);
    // A dense array has exactly `length` index properties plus `length`.
    // Fewer own names means at least one hole; more means extra properties.
    if (ownNames.length < length + 1) {
      throw new AuditCanonicalizationError(
        "SPARSE_ARRAY",
        path,
        "sparse arrays are not auditable"
      );
    }
    ancestors.add(object);
    const parts: string[] = [];
    for (let index = 0; index < length; index++) {
      const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
      if (descriptor === undefined) {
        throw new AuditCanonicalizationError(
          "SPARSE_ARRAY",
          `${path}[${index}]`,
          "sparse arrays are not auditable"
        );
      }
      if (descriptor.get !== undefined || descriptor.set !== undefined) {
        throw new AuditCanonicalizationError(
          "ACCESSOR_PROPERTY",
          `${path}[${index}]`,
          "accessor properties are not auditable data"
        );
      }
      if (!descriptor.enumerable) {
        throw new AuditCanonicalizationError(
          "UNSUPPORTED_TYPE",
          `${path}[${index}]`,
          "non-enumerable array elements are not auditable"
        );
      }
      parts.push(canonicalize(descriptor.value, `${path}[${index}]`, depth + 1, ancestors));
    }
    for (const name of ownNames) {
      if (name === "length") continue;
      const index = Number(name);
      if (!Number.isInteger(index) || index < 0 || index >= length || String(index) !== name) {
        throw new AuditCanonicalizationError(
          "UNSUPPORTED_TYPE",
          `${path}.${name}`,
          "extra array properties are not auditable"
        );
      }
    }
    ancestors.delete(object);
    return `[${parts.join(",")}]`;
  }

  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) {
    const name =
      (value as { constructor?: { name?: string } }).constructor?.name ?? "non-plain";
    throw new AuditCanonicalizationError(
      "UNSUPPORTED_TYPE",
      path,
      `${name} instances are not supported; use plain objects`
    );
  }

  const record = value as Record<string, unknown>;
  // Symbol-keyed and non-enumerable own properties are invisible to
  // Object.keys and would be silently dropped from both the digest and the
  // stored copy. Reject them instead of losing data.
  if (Object.getOwnPropertySymbols(record).length > 0) {
    throw new AuditCanonicalizationError(
      "UNSUPPORTED_TYPE",
      path,
      "symbol-keyed properties are not auditable"
    );
  }
  const ownNames = Object.getOwnPropertyNames(record);
  const hidden = ownNames.filter(
    (name) => !Object.prototype.propertyIsEnumerable.call(record, name)
  );
  if (hidden.length > 0) {
    throw new AuditCanonicalizationError(
      "UNSUPPORTED_TYPE",
      path,
      `non-enumerable properties are not auditable: ${hidden.join(", ")}`
    );
  }
  ancestors.add(object);
  const keys = [...ownNames].sort();
  const parts: string[] = [];
  for (const key of keys) {
    const descriptor = Object.getOwnPropertyDescriptor(record, key);
    if (descriptor === undefined) continue;
    if (descriptor.get !== undefined || descriptor.set !== undefined) {
      throw new AuditCanonicalizationError(
        "ACCESSOR_PROPERTY",
        `${path}.${key}`,
        "accessor properties are not auditable data"
      );
    }
    parts.push(
      `${JSON.stringify(key)}:${canonicalize(descriptor.value, `${path}.${key}`, depth + 1, ancestors)}`
    );
  }
  ancestors.delete(object);
  return `{${parts.join(",")}}`;
}

/** Validates that a value is inside the documented auditable domain. */
export function assertCanonicalizable(value: unknown, path = "entry"): void {
  canonicalize(value, path, 0, new WeakSet());
}

/**
 * Deep copy for values returned by the read API. Stored entries are always
 * canonical plain data; the generic object/array handling here additionally
 * keeps reads non-throwing if the retained array is ever corrupted internally
 * (for example by an integration test's mutation seam).
 */
function cloneDetached<T>(value: T, seen = new WeakMap<object, unknown>()): T {
  if (value === null || typeof value !== "object") return value;

  const object = value as object;
  if (seen.has(object)) return seen.get(object) as T;

  if (Array.isArray(value)) {
    const copy: unknown[] = [];
    seen.set(object, copy);
    for (let index = 0; index < value.length; index++) {
      copy[index] = cloneDetached(value[index], seen);
    }
    return copy as T;
  }

  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) {
    // Not canonical audit data. Preserve it by reference rather than
    // pretending it is a plain object copy.
    return value;
  }

  const copy: Record<string, unknown> = {};
  seen.set(object, copy);
  for (const key of Object.keys(value as Record<string, unknown>)) {
    copy[key] = cloneDetached((value as Record<string, unknown>)[key], seen);
  }
  return copy as T;
}

/**
 * Test-only mutation seam, active exclusively when NODE_ENV === "test".
 * Production layers do not expose it. It exists so corruption/retention tests
 * can alter stored state without a public API that permits mutation.
 */
const TEST_MUTATION_SEAM = Symbol.for("kaniyan.m10.audit.testMutationSeam");

/**
 * Hashes an entry's full content (nested payloads included) together with
 * its predecessor's hash.
 *
 * NOTE: the previous implementation passed a replacer ARRAY built from the
 * entry's top-level keys. A replacer array acts as a key whitelist at every
 * nesting level, so it dropped `previousHash` and every nested object
 * (`decision`, `authorization`, `result`, evidence entries). The result was
 * not a chain at all and nested audit content was not integrity-protected.
 * This canonicalization restores real chaining and full coverage.
 *
 * `eventId` and `timestamp` ARE included: they are generated before hashing
 * and are integrity-relevant fields. `integrityHash` is the only excluded
 * field (it is the digest being computed). `previousHash` and every nested
 * integrity-relevant field are included.
 */
function computeIntegrityHash(entry: M10AuditEntry, previousHash: string): string {
  const { integrityHash, ...content } = entry;
  void integrityHash;
  // Canonicalize content at depth 0 so the documented MAX_CANONICAL_DEPTH
  // applies to entry content consistently. The predecessor hash is included
  // as a separate, unambiguous field in the digest input.
  const contentData = canonicalize(content, "entry", 0, new WeakSet());
  const data = `{"previousHash":${JSON.stringify(previousHash)},"content":${contentData}}`;
  return crypto.createHash("sha256").update(data).digest("hex");
}

export function createM10AuditLayer(): M10AuditLayer {
  const events: M10AuditEntry[] = [];
  const GENESIS_HASH = "0".repeat(64);
  let previousHash = GENESIS_HASH;
  /** Hash the retained chain restarts from once eviction has occurred. */
  let anchorHash = GENESIS_HASH;
  let evictedCount = 0;

  /** Verification origin: genesis before eviction, the anchor afterwards. */
  function chainStart(): string {
    return evictedCount > 0 ? anchorHash : GENESIS_HASH;
  }

  // Bounded retention: evict the oldest entry and re-anchor the retained
  // chain to the evicted entry's hash. The retained head already references
  // that hash, so verification from the anchor stays correct. Eviction never
  // re-verifies and never fails a normal record() call.
  function evictOverflow(): void {
    while (events.length > M10_LIMITS.MAX_AUDIT_RECORDS) {
      const evicted = events.shift();
      if (evicted !== undefined) {
        anchorHash = evicted.integrityHash;
        evictedCount += 1;
      }
    }
  }

  function appendValidated(
    content: M10AuditEntryContent,
    eventId: string,
    timestamp: string
  ): M10AuditEntry {
    const tempEntry: M10AuditEntry = {
      ...content,
      eventId,
      timestamp,
      integrityHash: "", // placeholder
    };

    const integrityHash = computeIntegrityHash(tempEntry, previousHash);

    // Generated fields are applied LAST so no caller-supplied value can
    // override the event id, timestamp, or computed hash.
    const auditEntry: M10AuditEntry = {
      ...content,
      eventId,
      timestamp,
      integrityHash,
    };

    const validation = validateCanonicalM10AuditEntry(auditEntry);
    if (!validation.valid) {
      throw new M10AuditValidationError(validation.issues);
    }

    events.push(auditEntry);
    previousHash = integrityHash;
    evictOverflow();

    return cloneDetached(auditEntry);
  }

  const layer: M10AuditLayer = {
    record(entry): M10AuditEntry {
      const timestamp = new Date().toISOString();
      const eventId = generateEventId();

      // Validate the caller's object BEFORE spreading it. Object spread drops
      // non-enumerable properties silently; validating the source ensures
      // hidden or symbol-keyed data is rejected rather than discarded.
      assertCanonicalizable(entry, "entry");

      // Detach from the caller, then strip any untyped generated fields so
      // they can never become content or influence the digest.
      const ownedEntry = cloneDetached(entry as unknown as Record<string, unknown>);
      delete ownedEntry.eventId;
      delete ownedEntry.timestamp;
      delete ownedEntry.integrityHash;
      const content = ownedEntry as unknown as M10AuditEntryContent;

      return appendValidated(content, eventId, timestamp);
    },

    recordConverted(entry): M10AuditEntry {
      // Validate the caller's object before copying so hidden or symbol-keyed
      // data is rejected rather than silently dropped by the copy.
      assertCanonicalizable(entry, "entry");

      const ownedEntry = cloneDetached(entry as unknown as Record<string, unknown>);
      const eventId = ownedEntry.eventId;
      const timestamp = ownedEntry.timestamp;
      delete ownedEntry.eventId;
      delete ownedEntry.timestamp;
      delete ownedEntry.integrityHash;

      const identityIssues: ValidationIssue[] = [];
      if (!isNonEmptyString(eventId)) {
        identityIssues.push(createValidationIssue("eventId", "Event ID is required"));
      }
      if (!isIsoTimestamp(timestamp)) {
        identityIssues.push(
          createValidationIssue("timestamp", "Timestamp must be an ISO-8601 UTC string")
        );
      }
      if (identityIssues.length > 0) {
        throw new M10AuditValidationError(identityIssues);
      }
      if (events.some((stored) => stored.eventId === eventId)) {
        throw new M10AuditValidationError([
          createValidationIssue("eventId", `Duplicate event ID: ${String(eventId)}`),
        ]);
      }

      return appendValidated(
        ownedEntry as unknown as M10AuditEntryContent,
        eventId as string,
        timestamp as string
      );
    },

    getEvents(filter?: AuditFilter): M10AuditEntry[] {
      let filtered = [...events];

      if (filter) {
        if (filter.eventType) {
          filtered = filtered.filter((e) => e.eventType === filter.eventType);
        }
        if (filter.actor) {
          filtered = filtered.filter((e) => e.actor === filter.actor);
        }
        if (filter.objectiveId) {
          filtered = filtered.filter((e) => e.objectiveId === filter.objectiveId);
        }
        if (filter.taskId) {
          filtered = filtered.filter((e) => e.taskId === filter.taskId);
        }
        if (filter.correlationId) {
          filtered = filtered.filter((e) => e.correlationId === filter.correlationId);
        }
        if (filter.cycleId) {
          filtered = filtered.filter((e) => e.cycleId === filter.cycleId);
        }
        if (filter.attemptId) {
          filtered = filtered.filter((e) => e.attemptId === filter.attemptId);
        }
        if (filter.idempotencyKey) {
          filtered = filtered.filter((e) => e.idempotencyKey === filter.idempotencyKey);
        }
        if (filter.fromTimestamp) {
          filtered = filtered.filter((e) => e.timestamp >= filter.fromTimestamp!);
        }
        if (filter.toTimestamp) {
          filtered = filtered.filter((e) => e.timestamp <= filter.toTimestamp!);
        }
        if (filter.limit) {
          filtered = filtered.slice(-filter.limit);
        }
      }

      return filtered.map((stored) => cloneDetached(stored));
    },

    getEvent(eventId: string): M10AuditEntry | undefined {
      const found = events.find((e) => e.eventId === eventId);
      return found === undefined ? undefined : cloneDetached(found);
    },

    getChainAnchor(): M10AuditAnchor {
      return {
        anchored: evictedCount > 0,
        anchorHash,
        evictedCount,
      };
    },

    verifyIntegrity(eventId: string): boolean {
      const index = events.findIndex((e) => e.eventId === eventId);
      if (index === -1) return false;

      // Verification never throws: malformed stored data means integrity
      // cannot be established, which is reported as false.
      try {
        let hash = chainStart();
        for (let i = 0; i <= index; i++) {
          const e = events[i];
          const recomputed = computeIntegrityHash(e, hash);
          if (recomputed !== e.integrityHash) {
            return false;
          }
          hash = e.integrityHash;
        }
        return true;
      } catch {
        return false;
      }
    },

    verifyChain(): boolean {
      try {
        let hash = chainStart();
        for (const e of events) {
          const recomputed = computeIntegrityHash(e, hash);
          if (recomputed !== e.integrityHash) {
            return false;
          }
          hash = e.integrityHash;
        }
        return true;
      } catch {
        return false;
      }
    },

    exportAudit(): string {
      // `verified` reflects the verification actually performed, never a
      // hardcoded claim. `chainAnchored` tells consumers that, when true,
      // the verification covers only the retained segment and proves
      // nothing about evicted history.
      //
      // Uses the captured `layer` reference rather than `this` so the
      // method works when detached (destructured or passed as a callback).
      // The snapshot is taken before verification and is the exact data that
      // is serialized; `verified` therefore describes that snapshot's chain.
      const snapshot = layer.getEvents();
      const verified = layer.verifyChain();
      const { anchored, evictedCount } = layer.getChainAnchor();
      return JSON.stringify(
        snapshot.map((e) => ({
          ...e,
          verified,
          chainAnchored: anchored,
          evictedCount,
        })),
        null,
        2
      );
    },
  };

  if (process.env.NODE_ENV === "test") {
    Object.defineProperty(layer, TEST_MUTATION_SEAM, {
      value: (mutator: (stored: M10AuditEntry[]) => void) => {
        mutator(events);
      },
      enumerable: false,
      configurable: false,
      writable: false,
    });
  }

  return layer;
}

// Convenience function for recording common M10 events
export function createM10AuditRecorder(auditLayer: M10AuditLayer) {
  return {
    evaluationCompleted(entry: Omit<M10AuditEntry, "eventType" | "eventId" | "timestamp" | "integrityHash">) {
      return auditLayer.record({ ...entry, eventType: "EVALUATION_COMPLETED" });
    },
    failureDetected(entry: Omit<M10AuditEntry, "eventType" | "eventId" | "timestamp" | "integrityHash">) {
      return auditLayer.record({ ...entry, eventType: "FAILURE_DETECTED" });
    },
    diagnosisGenerated(entry: Omit<M10AuditEntry, "eventType" | "eventId" | "timestamp" | "integrityHash">) {
      return auditLayer.record({ ...entry, eventType: "DIAGNOSIS_GENERATED" });
    },
    recoveryPlanned(entry: Omit<M10AuditEntry, "eventType" | "eventId" | "timestamp" | "integrityHash">) {
      return auditLayer.record({ ...entry, eventType: "RECOVERY_PLANNED" });
    },
    recoveryExecuted(entry: Omit<M10AuditEntry, "eventType" | "eventId" | "timestamp" | "integrityHash">) {
      return auditLayer.record({ ...entry, eventType: "RECOVERY_EXECUTED" });
    },
    verificationCompleted(entry: Omit<M10AuditEntry, "eventType" | "eventId" | "timestamp" | "integrityHash">) {
      return auditLayer.record({ ...entry, eventType: "VERIFICATION_COMPLETED" });
    },
    lessonRecorded(entry: Omit<M10AuditEntry, "eventType" | "eventId" | "timestamp" | "integrityHash">) {
      return auditLayer.record({ ...entry, eventType: "LESSON_RECORDED" });
    },
    proposalCreated(entry: Omit<M10AuditEntry, "eventType" | "eventId" | "timestamp" | "integrityHash">) {
      return auditLayer.record({ ...entry, eventType: "PROPOSAL_CREATED" });
    },
    proposalApproved(entry: Omit<M10AuditEntry, "eventType" | "eventId" | "timestamp" | "integrityHash">) {
      return auditLayer.record({ ...entry, eventType: "PROPOSAL_APPROVED" });
    },
    escalationTriggered(entry: Omit<M10AuditEntry, "eventType" | "eventId" | "timestamp" | "integrityHash">) {
      return auditLayer.record({ ...entry, eventType: "ESCALATION_TRIGGERED" });
    },
    stateTransition(entry: Omit<M10AuditEntry, "eventType" | "eventId" | "timestamp" | "integrityHash">) {
      return auditLayer.record({ ...entry, eventType: "STATE_TRANSITION" });
    },
    limitEnforced(entry: Omit<M10AuditEntry, "eventType" | "eventId" | "timestamp" | "integrityHash">) {
      return auditLayer.record({ ...entry, eventType: "LIMIT_ENFORCED" });
    },
    rollbackExecuted(entry: Omit<M10AuditEntry, "eventType" | "eventId" | "timestamp" | "integrityHash">) {
      return auditLayer.record({ ...entry, eventType: "ROLLBACK_EXECUTED" });
    },
    checkpointCreated(entry: Omit<M10AuditEntry, "eventType" | "eventId" | "timestamp" | "integrityHash">) {
      return auditLayer.record({ ...entry, eventType: "CHECKPOINT_CREATED" });
    },
    evidenceRecorded(entry: Omit<M10AuditEntry, "eventType" | "eventId" | "timestamp" | "integrityHash">) {
      return auditLayer.record({ ...entry, eventType: "EVIDENCE_RECORDED" });
    },
  };
}