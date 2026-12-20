/**
 * M12.1 — Strict, total validation for every foundation contract.
 *
 * All validators are total: malformed input produces a bounded issue list and
 * never accidentally becomes a valid authorization. Content hashes are
 * re-derived where the contract defines them, so a tampered record (including
 * a substituted evidence/baseline/experiment reference) fails closed.
 */

import type { EvidenceType } from "./types";
import {
  AUTHORIZATION_REQUEST_STATUSES,
  AUTHORIZATION_ROLES,
  EVOLUTION_LEDGER_KINDS,
  EVOLUTION_PROPOSAL_STATES,
  EXPERIMENT_STATES,
  M12_LEDGER_GENESIS_HASH,
} from "./types";
import type {
  AuthorizationRequest,
  AuthorizationRole,
  EvolutionLedgerEntry,
  ProposalIdentity,
  EvidenceReference,
} from "./types";
import { M12_LIMITS } from "./limits";
import { classifyTargetPath } from "./scope";
import {
  hashEquals,
  hashExcluding,
  m12ContentHash,
  m12Hash,
  verifyHashExcluding,
} from "./serialization";

export interface M12ValidationIssue {
  readonly path: string;
  readonly message: string;
}

export interface M12ValidationReport {
  readonly ok: boolean;
  readonly issues: readonly M12ValidationIssue[];
}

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

const ACTOR_KINDS = ["ai", "human", "system"] as const;
const ISO_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;
const SHA256_HEX = /^[a-f0-9]{64}$/;

function issue(
  issues: M12ValidationIssue[],
  path: string,
  message: string
): void {
  issues.push({ path, message });
}

function report(issues: M12ValidationIssue[]): M12ValidationReport {
  return { ok: issues.length === 0, issues };
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

export function isIsoTimestamp(value: unknown): value is string {
  return (
    typeof value === "string" &&
    ISO_TIMESTAMP.test(value) &&
    Number.isFinite(Date.parse(value))
  );
}

export function isSha256Hex(value: unknown): value is string {
  return typeof value === "string" && SHA256_HEX.test(value);
}

function isBoundedString(value: unknown, maxChars: number): value is string {
  return typeof value === "string" && value.trim().length > 0 && value.length <= maxChars;
}

function isNonNegativeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

function checkKnownKeys(
  issues: M12ValidationIssue[],
  path: string,
  value: Record<string, unknown>,
  allowed: readonly string[]
): void {
  const allowedSet = new Set(allowed);
  for (const key of Object.keys(value)) {
    if (!allowedSet.has(key)) {
      issue(issues, `${path}.${key}`, "unknown field is not permitted");
    }
  }
}

function checkObject(
  issues: M12ValidationIssue[],
  path: string,
  value: unknown
): value is Record<string, unknown> {
  if (!isPlainObject(value)) {
    issue(issues, path, "must be a plain object");
    return false;
  }
  return true;
}

function checkId(
  issues: M12ValidationIssue[],
  path: string,
  value: unknown,
  maxChars = M12_LIMITS.MAX_ID_CHARS
): boolean {
  if (!isBoundedString(value, maxChars)) {
    issue(issues, path, `must be a non-empty string of at most ${maxChars} characters`);
    return false;
  }
  return true;
}

function checkTimestamp(
  issues: M12ValidationIssue[],
  path: string,
  value: unknown
): boolean {
  if (!isIsoTimestamp(value)) {
    issue(issues, path, "must be an ISO-8601 UTC timestamp");
    return false;
  }
  return true;
}

function checkHash(issues: M12ValidationIssue[], path: string, value: unknown): boolean {
  if (!isSha256Hex(value)) {
    issue(issues, path, "must be a lowercase 64-character SHA-256 hex digest");
    return false;
  }
  return true;
}

function checkContentHash(
  issues: M12ValidationIssue[],
  path: string,
  value: Record<string, unknown>,
  field: string,
  lifecycleFields: readonly string[] = []
): void {
  const expected = value[field];
  if (!checkHash(issues, `${path}.${field}`, expected)) return;
  const expectedHash = expected as string;
  if (!verifyHashExcluding(value, expectedHash, [field, ...lifecycleFields])) {
    issue(issues, `${path}.${field}`, "content hash does not match the record");
  }
}

/** Validates an M11 actor. M12 never upgrades an actor's kind. */
export function validateM12Actor(value: unknown, path = "actor"): M12ValidationReport {
  const issues: M12ValidationIssue[] = [];
  if (!checkObject(issues, path, value)) return report(issues);
  checkKnownKeys(issues, path, value, ["id", "kind", "role"]);
  checkId(issues, `${path}.id`, value.id);
  if (
    typeof value.kind !== "string" ||
    !(ACTOR_KINDS as readonly string[]).includes(value.kind)
  ) {
    issue(issues, `${path}.kind`, "must be one of ai, human, system");
  }
  if (value.role !== undefined) {
    checkId(issues, `${path}.role`, value.role);
  }
  return report(issues);
}

/** Validates a proposal target scope and denies every referee/security path. */
export function validateProposalTargetScope(
  value: unknown,
  path = "targetScope"
): M12ValidationReport {
  const issues: M12ValidationIssue[] = [];
  if (!checkObject(issues, path, value)) return report(issues);
  checkKnownKeys(issues, path, value, ["files", "componentIds"]);

  if (!Array.isArray(value.files)) {
    issue(issues, `${path}.files`, "must be an array of relative paths");
  } else if (value.files.length === 0) {
    issue(issues, `${path}.files`, "must contain at least one target file");
  } else if (value.files.length > M12_LIMITS.MAX_TARGET_FILES) {
    issue(
      issues,
      `${path}.files`,
      `exceeds ${M12_LIMITS.MAX_TARGET_FILES} target files`
    );
  } else {
    const seen = new Set<string>();
    value.files.forEach((file, index) => {
      const decision = classifyTargetPath(file);
      if (!decision.allowed) {
        issue(issues, `${path}.files[${index}]`, decision.reason);
        return;
      }
      if (seen.has(decision.path)) {
        issue(issues, `${path}.files[${index}]`, "duplicate target path");
        return;
      }
      seen.add(decision.path);
    });
  }

  if (!Array.isArray(value.componentIds)) {
    issue(issues, `${path}.componentIds`, "must be an array of component ids");
  } else if (value.componentIds.length === 0) {
    issue(issues, `${path}.componentIds`, "must contain at least one component id");
  } else if (value.componentIds.length > M12_LIMITS.MAX_TARGET_COMPONENTS) {
    issue(
      issues,
      `${path}.componentIds`,
      `exceeds ${M12_LIMITS.MAX_TARGET_COMPONENTS} component ids`
    );
  } else {
    const seen = new Set<string>();
    value.componentIds.forEach((component, index) => {
      if (!checkId(issues, `${path}.componentIds[${index}]`, component)) return;
      if (seen.has(component as string)) {
        issue(issues, `${path}.componentIds[${index}]`, "duplicate component id");
        return;
      }
      seen.add(component as string);
    });
  }

  return report(issues);
}

const CHANGE_OPERATIONS = ["CREATE", "UPDATE", "DELETE"] as const;

/**
 * Validates the exact M11-compatible change set bound by a proposal identity.
 * This is structural only: M12 still has no mutation authority.
 */
export function validateProposalChanges(
  value: unknown,
  path = "changes"
): M12ValidationReport {
  const issues: M12ValidationIssue[] = [];
  if (!Array.isArray(value)) {
    issue(issues, path, "must be an array of file changes");
    return report(issues);
  }
  if (value.length === 0) {
    issue(issues, path, "must contain at least one change");
    return report(issues);
  }
  if (value.length > M12_LIMITS.MAX_CHANGES_PER_PROPOSAL) {
    issue(issues, path, `exceeds ${M12_LIMITS.MAX_CHANGES_PER_PROPOSAL} changes`);
    return report(issues);
  }

  const seen = new Set<string>();
  let totalBytes = 0;

  value.forEach((change, index) => {
    const changePath = `${path}[${index}]`;
    if (!checkObject(issues, changePath, change)) return;
    checkKnownKeys(issues, changePath, change, ["path", "operation", "content"]);

    const target = classifyTargetPath(change.path);
    if (!target.allowed) {
      issue(issues, `${changePath}.path`, target.reason);
    } else if (seen.has(target.path)) {
      issue(issues, `${changePath}.path`, "duplicate change path");
    } else {
      seen.add(target.path);
    }

    if (
      typeof change.operation !== "string" ||
      !(CHANGE_OPERATIONS as readonly string[]).includes(change.operation)
    ) {
      issue(issues, `${changePath}.operation`, "unknown change operation");
    }

    if (change.operation === "DELETE") {
      if (change.content !== undefined) {
        issue(issues, `${changePath}.content`, "content must be omitted for DELETE");
      }
      return;
    }

    if (typeof change.content !== "string") {
      issue(issues, `${changePath}.content`, "content is required for CREATE/UPDATE");
      return;
    }
    totalBytes += Buffer.byteLength(change.content, "utf8");
    if (totalBytes > M12_LIMITS.MAX_CHANGE_BYTES) {
      issue(
        issues,
        `${changePath}.content`,
        `change content exceeds ${M12_LIMITS.MAX_CHANGE_BYTES} bytes`
      );
    }
  });

  return report(issues);
}

export function validateEvidenceReferences(
  value: unknown,
  path = "evidenceRefs"
): M12ValidationReport {
  const issues: M12ValidationIssue[] = [];
  if (!Array.isArray(value)) {
    issue(issues, path, "must be an array of evidence references");
    return report(issues);
  }
  if (value.length === 0) {
    issue(issues, path, "must contain at least one evidence reference");
    return report(issues);
  }
  if (value.length > M12_LIMITS.MAX_EVIDENCE_PER_RECORD) {
    issue(issues, path, `exceeds ${M12_LIMITS.MAX_EVIDENCE_PER_RECORD} evidence references`);
    return report(issues);
  }

  const seen = new Set<string>();
  value.forEach((reference, index) => {
    const refPath = `${path}[${index}]`;
    const refIssues = validateEvidenceReference(reference, refPath);
    issues.push(...refIssues.issues);
    if (isPlainObject(reference) && typeof reference.refId === "string") {
      if (seen.has(reference.refId)) {
        issue(issues, `${refPath}.refId`, "duplicate evidence reference id");
      } else {
        seen.add(reference.refId);
      }
    }
  });

  return report(issues);
}

export function validateEvidenceReference(
  value: unknown,
  path = "evidence"
): M12ValidationReport {
  const issues: M12ValidationIssue[] = [];
  if (!checkObject(issues, path, value)) return report(issues);
  checkKnownKeys(issues, path, value, [
    "refId",
    "type",
    "location",
    "timestamp",
    "integrityHash",
    "sizeBytes",
    "contentType",
    "provenance",
    "trusted",
  ]);

  checkId(issues, `${path}.refId`, value.refId);
  if (typeof value.type !== "string" || !EVIDENCE_TYPES.includes(value.type as EvidenceType)) {
    issue(issues, `${path}.type`, "unknown evidence type");
  }
  if (!isBoundedString(value.location, M12_LIMITS.MAX_LOCATION_CHARS)) {
    issue(
      issues,
      `${path}.location`,
      `must be a non-empty string of at most ${M12_LIMITS.MAX_LOCATION_CHARS} characters`
    );
  }
  checkTimestamp(issues, `${path}.timestamp`, value.timestamp);
  checkHash(issues, `${path}.integrityHash`, value.integrityHash);
  if (
    !isNonNegativeInteger(value.sizeBytes) ||
    value.sizeBytes > M12_LIMITS.MAX_EVIDENCE_BYTES
  ) {
    issue(
      issues,
      `${path}.sizeBytes`,
      `must be a non-negative integer no larger than ${M12_LIMITS.MAX_EVIDENCE_BYTES}`
    );
  }
  if (value.contentType !== undefined) {
    if (!isBoundedString(value.contentType, M12_LIMITS.MAX_CONTENT_TYPE_CHARS)) {
      issue(
        issues,
        `${path}.contentType`,
        `must be at most ${M12_LIMITS.MAX_CONTENT_TYPE_CHARS} characters`
      );
    }
  }
  if (value.provenance !== "production" && value.provenance !== "simulated") {
    issue(issues, `${path}.provenance`, "must be production or simulated");
  }
  if (typeof value.trusted !== "boolean") {
    issue(issues, `${path}.trusted`, "must be a boolean");
  }
  if (value.provenance === "simulated" && value.trusted === true) {
    issue(issues, `${path}.trusted`, "simulated evidence can never be trusted");
  }

  return report(issues);
}

/** Binds an evidence reference to the exact content it claims to describe. */
export function verifyEvidenceReferenceContent(
  reference: EvidenceReference,
  content: string
): boolean {
  if (typeof content !== "string") return false;
  return hashEquals(reference.integrityHash, m12Hash(content));
}

export function validateBaselineReference(
  value: unknown,
  path = "baseline"
): M12ValidationReport {
  const issues: M12ValidationIssue[] = [];
  if (!checkObject(issues, path, value)) return report(issues);
  checkKnownKeys(issues, path, value, [
    "baselineId",
    "projectId",
    "componentId",
    "metric",
    "definitionHash",
    "value",
    "sampleCount",
    "frozenAt",
    "approvedBy",
    "contentHash",
  ]);

  checkId(issues, `${path}.baselineId`, value.baselineId);
  checkId(issues, `${path}.projectId`, value.projectId);
  checkId(issues, `${path}.componentId`, value.componentId);
  if (!isBoundedString(value.metric, M12_LIMITS.MAX_ID_CHARS)) {
    issue(issues, `${path}.metric`, "must be a bounded non-empty metric name");
  }
  checkHash(issues, `${path}.definitionHash`, value.definitionHash);
  if (typeof value.value !== "number" || !Number.isFinite(value.value)) {
    issue(issues, `${path}.value`, "must be a finite number");
  }
  if (
    !isNonNegativeInteger(value.sampleCount) ||
    value.sampleCount > M12_LIMITS.MAX_SAMPLE_COUNT
  ) {
    issue(
      issues,
      `${path}.sampleCount`,
      `must be an integer between 0 and ${M12_LIMITS.MAX_SAMPLE_COUNT}`
    );
  }
  checkTimestamp(issues, `${path}.frozenAt`, value.frozenAt);
  if (value.approvedBy !== undefined) {
    checkId(issues, `${path}.approvedBy`, value.approvedBy);
  }
  checkContentHash(issues, path, value, "contentHash");

  return report(issues);
}

export function validateExperimentReference(
  value: unknown,
  path = "experiment"
): M12ValidationReport {
  const issues: M12ValidationIssue[] = [];
  if (!checkObject(issues, path, value)) return report(issues);
  checkKnownKeys(issues, path, value, [
    "experimentId",
    "proposalId",
    "proposalHash",
    "baselineHash",
    "workspaceHash",
    "appliedChangesHash",
    "criteriaHash",
    "testReportHash",
    "securityReportHash",
    "metricsHash",
    "executionMode",
    "trusted",
    "status",
    "startedAt",
    "completedAt",
    "contentHash",
  ]);

  checkId(issues, `${path}.experimentId`, value.experimentId);
  checkId(issues, `${path}.proposalId`, value.proposalId);
  checkHash(issues, `${path}.proposalHash`, value.proposalHash);
  checkHash(issues, `${path}.baselineHash`, value.baselineHash);
  checkHash(issues, `${path}.workspaceHash`, value.workspaceHash);
  checkHash(issues, `${path}.appliedChangesHash`, value.appliedChangesHash);
  checkHash(issues, `${path}.criteriaHash`, value.criteriaHash);
  checkHash(issues, `${path}.testReportHash`, value.testReportHash);
  checkHash(issues, `${path}.securityReportHash`, value.securityReportHash);
  checkHash(issues, `${path}.metricsHash`, value.metricsHash);
  if (!isBoundedString(value.executionMode, M12_LIMITS.MAX_ID_CHARS)) {
    issue(issues, `${path}.executionMode`, "must be a bounded non-empty execution mode");
  }
  if (typeof value.trusted !== "boolean") {
    issue(issues, `${path}.trusted`, "must be a boolean");
  }
  if (
    typeof value.status !== "string" ||
    !(EXPERIMENT_STATES as readonly string[]).includes(value.status)
  ) {
    issue(issues, `${path}.status`, "unknown experiment state");
  }
  checkTimestamp(issues, `${path}.startedAt`, value.startedAt);

  const terminal = value.status === "COMPLETED" || value.status === "FAILED" || value.status === "ABORTED" || value.status === "EVALUATED";
  if (terminal) {
    if (!checkTimestamp(issues, `${path}.completedAt`, value.completedAt)) {
      // issue already recorded
    } else if (isIsoTimestamp(value.startedAt)) {
      if (Date.parse(value.completedAt as string) < Date.parse(value.startedAt)) {
        issue(issues, `${path}.completedAt`, "must not precede startedAt");
      }
    }
  } else if (value.completedAt !== undefined) {
    issue(issues, `${path}.completedAt`, "must be omitted before the experiment finishes");
  }

  checkContentHash(issues, path, value, "contentHash");

  return report(issues);
}

/**
 * Canonical hash of a proposal's identity-bearing fields. Lifecycle status is
 * deliberately excluded: advancing a proposal's state must not change its
 * identity or invalidate approvals already bound to the proposal hash.
 */
export function computeProposalIdentityHash(
  value: Omit<ProposalIdentity, "proposalHash"> | ProposalIdentity
): string {
  return m12ContentHash({
    proposalId: value.proposalId,
    correlationId: value.correlationId,
    createdBy: value.createdBy,
    createdAt: value.createdAt,
    targetScope: value.targetScope,
    changes: value.changes,
    evidenceRefs: value.evidenceRefs,
  });
}

/** Re-derives the proposal hash and compares it in constant time. */
export function verifyProposalIdentityHash(identity: ProposalIdentity): boolean {
  return hashEquals(identity.proposalHash, computeProposalIdentityHash(identity));
}

export function validateProposalIdentity(
  value: unknown,
  path = "proposalIdentity"
): M12ValidationReport {
  const issues: M12ValidationIssue[] = [];
  if (!checkObject(issues, path, value)) return report(issues);
  checkKnownKeys(issues, path, value, [
    "proposalId",
    "proposalHash",
    "correlationId",
    "createdBy",
    "createdAt",
    "targetScope",
    "changes",
    "evidenceRefs",
    "status",
  ]);

  checkId(issues, `${path}.proposalId`, value.proposalId);
  checkHash(issues, `${path}.proposalHash`, value.proposalHash);
  checkId(issues, `${path}.correlationId`, value.correlationId, M12_LIMITS.MAX_CORRELATION_ID_CHARS);
  if (!checkObject(issues, `${path}.createdBy`, value.createdBy)) {
    // issue recorded
  } else {
    const actorIssues = validateM12Actor(value.createdBy, `${path}.createdBy`);
    issues.push(...actorIssues.issues);
  }
  checkTimestamp(issues, `${path}.createdAt`, value.createdAt);
  const scopeIssues = validateProposalTargetScope(value.targetScope, `${path}.targetScope`);
  issues.push(...scopeIssues.issues);
  const changeIssues = validateProposalChanges(value.changes, `${path}.changes`);
  issues.push(...changeIssues.issues);
  const evidenceIssues = validateEvidenceReferences(value.evidenceRefs, `${path}.evidenceRefs`);
  issues.push(...evidenceIssues.issues);

  if (
    scopeIssues.ok &&
    changeIssues.ok &&
    isPlainObject(value.targetScope) &&
    Array.isArray(value.targetScope.files) &&
    Array.isArray(value.changes)
  ) {
    const allowedFiles = new Set<string>();
    for (const file of value.targetScope.files) {
      const decision = classifyTargetPath(file);
      if (decision.allowed) allowedFiles.add(decision.path);
    }
    value.changes.forEach((change, index) => {
      if (!isPlainObject(change)) return;
      const decision = classifyTargetPath(change.path);
      if (decision.allowed && !allowedFiles.has(decision.path)) {
        issue(
          issues,
          `${path}.changes[${index}].path`,
          "change path is outside the declared target scope"
        );
      }
    });
  }

  if (
    typeof value.status !== "string" ||
    !(EVOLUTION_PROPOSAL_STATES as readonly string[]).includes(value.status)
  ) {
    issue(issues, `${path}.status`, "unknown proposal state");
  }

  if (isSha256Hex(value.proposalHash)) {
    try {
      if (!verifyProposalIdentityHash(value as unknown as ProposalIdentity)) {
        issue(issues, `${path}.proposalHash`, "proposal hash does not match the identity fields");
      }
    } catch {
      issue(issues, `${path}.proposalHash`, "proposal identity could not be re-derived safely");
    }
  }

  return report(issues);
}

export interface AuthorizationValidationOptions {
  readonly now?: string;
  readonly expectedProposalHash?: string;
  readonly expectedExperimentHash?: string;
  readonly expectedCriteriaHash?: string;
  readonly consumedRequestIds?: readonly string[];
  readonly allowNonPending?: boolean;
}

function isAuthorizationRole(value: unknown): value is AuthorizationRole {
  return (
    typeof value === "string" &&
    (AUTHORIZATION_ROLES as readonly string[]).includes(value)
  );
}

export function validateAuthorizationRequest(
  value: unknown,
  options: AuthorizationValidationOptions = {},
  path = "authorizationRequest"
): M12ValidationReport {
  const issues: M12ValidationIssue[] = [];
  if (!checkObject(issues, path, value)) return report(issues);
  checkKnownKeys(issues, path, value, [
    "requestId",
    "proposalId",
    "proposalHash",
    "experimentId",
    "experimentHash",
    "criteriaHash",
    "requiredRoles",
    "requestedBy",
    "ticketId",
    "status",
    "createdAt",
    "expiresAt",
    "contentHash",
  ]);

  checkId(issues, `${path}.requestId`, value.requestId);
  checkId(issues, `${path}.proposalId`, value.proposalId);
  checkHash(issues, `${path}.proposalHash`, value.proposalHash);
  checkId(issues, `${path}.experimentId`, value.experimentId);
  checkHash(issues, `${path}.experimentHash`, value.experimentHash);
  checkHash(issues, `${path}.criteriaHash`, value.criteriaHash);
  checkId(issues, `${path}.ticketId`, value.ticketId);

  if (!checkObject(issues, `${path}.requestedBy`, value.requestedBy)) {
    // issue recorded
  } else {
    const actorIssues = validateM12Actor(value.requestedBy, `${path}.requestedBy`);
    issues.push(...actorIssues.issues);
  }

  if (!Array.isArray(value.requiredRoles)) {
    issue(issues, `${path}.requiredRoles`, "must be an array of authorization roles");
  } else if (value.requiredRoles.length === 0) {
    issue(issues, `${path}.requiredRoles`, "must contain at least one role");
  } else if (value.requiredRoles.length > M12_LIMITS.MAX_REQUIRED_ROLES) {
    issue(
      issues,
      `${path}.requiredRoles`,
      `exceeds ${M12_LIMITS.MAX_REQUIRED_ROLES} roles`
    );
  } else {
    const seen = new Set<string>();
    value.requiredRoles.forEach((role, index) => {
      if (!isAuthorizationRole(role)) {
        issue(issues, `${path}.requiredRoles[${index}]`, "unknown authorization role");
        return;
      }
      if (seen.has(role)) {
        issue(issues, `${path}.requiredRoles[${index}]`, "duplicate authorization role");
        return;
      }
      seen.add(role);
    });
  }

  if (
    typeof value.status !== "string" ||
    !(AUTHORIZATION_REQUEST_STATUSES as readonly string[]).includes(value.status)
  ) {
    issue(issues, `${path}.status`, "unknown authorization request status");
  }

  const createdValid = checkTimestamp(issues, `${path}.createdAt`, value.createdAt);
  const expiresValid = checkTimestamp(issues, `${path}.expiresAt`, value.expiresAt);
  if (createdValid && expiresValid) {
    const created = Date.parse(value.createdAt as string);
    const expires = Date.parse(value.expiresAt as string);
    const ttl = expires - created;
    if (ttl <= 0) {
      issue(issues, `${path}.expiresAt`, "must be after createdAt");
    } else if (ttl > M12_LIMITS.MAX_AUTHORIZATION_TTL_MS) {
      issue(
        issues,
        `${path}.expiresAt`,
        `authorization TTL exceeds ${M12_LIMITS.MAX_AUTHORIZATION_TTL_MS} ms`
      );
    }

    const now = options.now ?? new Date().toISOString();
    if (isIsoTimestamp(now)) {
      const nowMs = Date.parse(now);
      if (created > nowMs) {
        issue(issues, `${path}.createdAt`, "authorization request is from the future");
      }
      if (nowMs >= expires) {
        issue(issues, `${path}.expiresAt`, "authorization request has expired");
      }
    }
  }

  // `status` is lifecycle; binding hashes are proposal/experiment/criteria.
  checkContentHash(issues, path, value, "contentHash", ["status"]);

  if (options.allowNonPending !== true && value.status !== "PENDING") {
    issue(
      issues,
      `${path}.status`,
      "authorization request is not pending; resolved requests cannot be replayed"
    );
  }

  if (
    options.consumedRequestIds !== undefined &&
    typeof value.requestId === "string" &&
    options.consumedRequestIds.includes(value.requestId)
  ) {
    issue(issues, `${path}.requestId`, "authorization request has already been consumed");
  }

  if (
    options.expectedProposalHash !== undefined &&
    value.proposalHash !== options.expectedProposalHash
  ) {
    issue(issues, `${path}.proposalHash`, "proposal hash does not match the expected proposal");
  }
  if (
    options.expectedExperimentHash !== undefined &&
    value.experimentHash !== options.expectedExperimentHash
  ) {
    issue(issues, `${path}.experimentHash`, "experiment hash does not match the expected experiment");
  }
  if (
    options.expectedCriteriaHash !== undefined &&
    value.criteriaHash !== options.expectedCriteriaHash
  ) {
    issue(issues, `${path}.criteriaHash`, "criteria hash does not match the frozen criteria");
  }

  return report(issues);
}

export function validateAuthorizationDecision(
  value: unknown,
  request?: AuthorizationRequest,
  path = "authorizationDecision"
): M12ValidationReport {
  const issues: M12ValidationIssue[] = [];
  if (!checkObject(issues, path, value)) return report(issues);
  checkKnownKeys(issues, path, value, [
    "decisionId",
    "requestId",
    "role",
    "approver",
    "decision",
    "decidedAt",
    "proposalHash",
    "contentHash",
  ]);

  checkId(issues, `${path}.decisionId`, value.decisionId);
  checkId(issues, `${path}.requestId`, value.requestId);
  if (!isAuthorizationRole(value.role)) {
    issue(issues, `${path}.role`, "unknown authorization role");
  }
  if (!checkObject(issues, `${path}.approver`, value.approver)) {
    // issue recorded
  } else {
    const actorIssues = validateM12Actor(value.approver, `${path}.approver`);
    issues.push(...actorIssues.issues);
    if (isPlainObject(value.approver) && value.approver.kind !== "human") {
      issue(issues, `${path}.approver.kind`, "only a human may authorize a proposal");
    }
  }
  if (value.decision !== "APPROVED" && value.decision !== "DENIED") {
    issue(issues, `${path}.decision`, "must be APPROVED or DENIED");
  }
  checkTimestamp(issues, `${path}.decidedAt`, value.decidedAt);
  checkHash(issues, `${path}.proposalHash`, value.proposalHash);
  checkContentHash(issues, path, value, "contentHash");

  if (request !== undefined) {
    if (request.status !== "PENDING" && request.status !== "APPROVED") {
      issue(
        issues,
        `${path}.requestId`,
        "authorization request is not open for a decision"
      );
    }
    if (value.requestId !== request.requestId) {
      issue(issues, `${path}.requestId`, "decision does not belong to this authorization request");
    }
    if (
      isAuthorizationRole(value.role) &&
      !request.requiredRoles.includes(value.role)
    ) {
      issue(issues, `${path}.role`, "role is not required by this authorization request");
    }
    if (value.proposalHash !== request.proposalHash) {
      issue(issues, `${path}.proposalHash`, "decision is bound to a different proposal");
    }
    if (
      isPlainObject(value.approver) &&
      value.approver.id === request.requestedBy.id
    ) {
      issue(issues, `${path}.approver.id`, "requester cannot approve their own request");
    }

    if (
      isIsoTimestamp(value.decidedAt) &&
      isIsoTimestamp(request.createdAt) &&
      isIsoTimestamp(request.expiresAt)
    ) {
      const decidedAt = Date.parse(value.decidedAt);
      if (decidedAt < Date.parse(request.createdAt)) {
        issue(issues, `${path}.decidedAt`, "decision precedes the authorization request");
      }
      if (decidedAt > Date.parse(request.expiresAt)) {
        issue(issues, `${path}.decidedAt`, "decision arrives after the authorization request expired");
      }
    }
  }

  return report(issues);
}

/**
 * Verifies a complete decision set: human-only, one human per role, every
 * required role covered, and no decision bound to a different proposal.
 */
export function validateAuthorizationDecisions(
  value: unknown,
  request: AuthorizationRequest,
  path = "authorizationDecisions"
): M12ValidationReport {
  const issues: M12ValidationIssue[] = [];
  const requestIssues = validateAuthorizationRequest(
    request,
    { allowNonPending: true, now: request.createdAt },
    "authorizationRequest"
  );
  issues.push(...requestIssues.issues);
  if (request.status !== "PENDING" && request.status !== "APPROVED") {
    issue(issues, "authorizationRequest.status", "authorization request is not open");
  }
  if (!Array.isArray(value)) {
    issue(issues, path, "must be an array of authorization decisions");
    return report(issues);
  }
  if (value.length === 0) {
    issue(issues, path, "at least one authorization decision is required");
    return report(issues);
  }
  if (value.length > M12_LIMITS.MAX_AUTHORIZATION_DECISIONS) {
    issue(
      issues,
      path,
      `exceeds ${M12_LIMITS.MAX_AUTHORIZATION_DECISIONS} authorization decisions`
    );
    return report(issues);
  }

  const approvedRoles = new Set<AuthorizationRole>();
  const humanRoles = new Map<string, AuthorizationRole>();
  let denied = false;

  value.forEach((decision, index) => {
    const decisionPath = `${path}[${index}]`;
    const decisionIssues = validateAuthorizationDecision(decision, request, decisionPath);
    issues.push(...decisionIssues.issues);
    if (!isPlainObject(decision)) return;

    const approver = decision.approver;
    if (isPlainObject(approver) && typeof approver.id === "string" && isAuthorizationRole(decision.role)) {
      const previousRole = humanRoles.get(approver.id);
      if (previousRole !== undefined) {
        issue(
          issues,
          `${decisionPath}.approver.id`,
          "one human cannot satisfy multiple authorization roles"
        );
      } else {
        humanRoles.set(approver.id, decision.role);
      }
    }

    if (decision.decision === "DENIED") {
      denied = true;
    } else if (decision.decision === "APPROVED" && isAuthorizationRole(decision.role)) {
      approvedRoles.add(decision.role);
    }
  });

  if (denied) {
    issue(issues, path, "authorization was denied");
  }

  for (const role of request.requiredRoles) {
    if (!approvedRoles.has(role)) {
      issue(issues, path, `required role "${role}" has not approved`);
    }
  }

  return report(issues);
}

export function validateEvolutionLedgerEntry(
  value: unknown,
  path = "ledgerEntry"
): M12ValidationReport {
  const issues: M12ValidationIssue[] = [];
  if (!checkObject(issues, path, value)) return report(issues);
  checkKnownKeys(issues, path, value, [
    "sequence",
    "kind",
    "subjectId",
    "subjectHash",
    "previousHash",
    "integrityHash",
    "recordedAt",
    "payloadHash",
  ]);

  if (!isNonNegativeInteger(value.sequence)) {
    issue(issues, `${path}.sequence`, "must be a non-negative integer");
  }
  if (
    typeof value.kind !== "string" ||
    !(EVOLUTION_LEDGER_KINDS as readonly string[]).includes(value.kind)
  ) {
    issue(issues, `${path}.kind`, "unknown ledger entry kind");
  }
  checkId(issues, `${path}.subjectId`, value.subjectId);
  checkHash(issues, `${path}.subjectHash`, value.subjectHash);
  checkHash(issues, `${path}.previousHash`, value.previousHash);
  checkTimestamp(issues, `${path}.recordedAt`, value.recordedAt);
  checkHash(issues, `${path}.payloadHash`, value.payloadHash);
  checkHash(issues, `${path}.integrityHash`, value.integrityHash);

  if (value.sequence === 0 && value.previousHash !== M12_LEDGER_GENESIS_HASH) {
    issue(issues, `${path}.previousHash`, "genesis entry must use the genesis hash");
  }

  if (isSha256Hex(value.integrityHash)) {
    if (!verifyHashExcluding(value, value.integrityHash, ["integrityHash"])) {
      issue(issues, `${path}.integrityHash`, "ledger entry hash does not match its content");
    }
  }

  return report(issues);
}

/** Recomputes a ledger entry integrity hash over everything but the hash. */
export function computeEvolutionLedgerEntryHash(entry: EvolutionLedgerEntry): string {
  return hashExcluding(entry as unknown as Record<string, unknown>, ["integrityHash"]);
}

/** Recomputes a contract content hash over everything but the hash field. */
export function computeContractContentHash(
  value: Record<string, unknown>,
  field = "contentHash"
): string {
  return hashExcluding(value, [field]);
}

export { report as toM12ValidationReport };

/**
 * Convenience projection used by callers that want a fail-closed result.
 */
export function validationToResult<T>(
  value: T,
  validation: M12ValidationReport
): { readonly ok: true; readonly data: T } | { readonly ok: false; readonly error: { readonly code: "VALIDATION_FAILED"; readonly message: string } } {
  if (validation.ok) return { ok: true, data: value };
  const message = validation.issues
    .map((entry) => `${entry.path}: ${entry.message}`)
    .join("; ");
  return { ok: false, error: { code: "VALIDATION_FAILED", message } };
}
