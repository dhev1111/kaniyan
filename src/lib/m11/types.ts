/**
 * M11 — Controlled Self-Improvement: Foundation & Contracts
 *
 * M11 consumes APPROVED improvement proposals produced by M10 and implements
 * them under strict, independently-enforced controls: isolated workspaces,
 * evaluation, tests, security validation, independent review, human approval,
 * version management, controlled activation, runtime monitoring, automatic
 * rollback and a dedicated hash-chained audit log.
 *
 * M11 never modifies the security root and never authorizes itself.
 */

import crypto from "crypto";
import type {
  M11HandoffArtifact,
  ImprovementProposal as M10ImprovementProposal,
  EvidenceRef,
  EvaluationStatus,
  FailureContext,
  FailureSignal,
} from "../m10/types";

export type {
  M11HandoffArtifact,
  M10ImprovementProposal,
  EvidenceRef,
  EvaluationStatus,
  FailureContext,
  FailureSignal,
};

// ============================================================================
// Result & Error Model
// ============================================================================

export type M11ErrorCode =
  | "VALIDATION_FAILED"
  | "NOT_FOUND"
  | "INVALID_STATE"
  | "FORBIDDEN"
  | "UNAUTHORIZED"
  | "LIMIT_EXCEEDED"
  | "CONFLICT"
  | "OPERATION_FAILED";

export interface M11Error {
  code: M11ErrorCode;
  message: string;
}

export type M11Result<T> =
  | { ok: true; data: T }
  | { ok: false; error: M11Error };

export function m11Ok<T>(data: T): M11Result<T> {
  return { ok: true, data };
}

export function m11Fail<T = never>(code: M11ErrorCode, message: string): M11Result<T> {
  return { ok: false, error: { code, message } };
}

// ============================================================================
// Hashing / Deterministic Canonicalization
// ============================================================================

export function m11Hash(data: string): string {
  return crypto.createHash("sha256").update(data).digest("hex");
}

function sortValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortValue);
  if (value !== null && typeof value === "object") {
    const source = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(source).sort()) {
      const nested = source[key];
      if (nested !== undefined) out[key] = sortValue(nested);
    }
    return out;
  }
  return value;
}

/** Deterministic, key-sorted JSON used for all M11 hashes. */
export function canonicalStringify(value: unknown): string {
  return JSON.stringify(sortValue(value));
}

// ============================================================================
// Actors
// ============================================================================

export type M11ActorKind = "ai" | "human" | "system";

export interface M11Actor {
  readonly id: string;
  readonly kind: M11ActorKind;
  readonly role?: string;
}

export function createActor(id: string, kind: M11ActorKind, role?: string): M11Actor {
  return { id, kind, role };
}

// ============================================================================
// Hard Limits
// ============================================================================

export const M11_LIMITS = {
  MAX_CANDIDATES_PER_SESSION: 10,
  MAX_CHANGES_PER_CANDIDATE: 50,
  MAX_CHANGE_BYTES: 200_000,
  MAX_TESTS_PER_CANDIDATE: 100,
  MAX_FAILURES_BEFORE_ROLLBACK: 3,
  MAX_AUDIT_RECORDS: 10_000,
  MAX_APPROVAL_TTL_MS: 3_600_000,
  MAX_REVIEW_FINDINGS: 100,
} as const;

export type M11LimitKey = keyof typeof M11_LIMITS;

// ============================================================================
// Candidate State Machine
// ============================================================================

export type CandidateState =
  | "DRAFT"
  | "EVALUATED"
  | "EVALUATION_FAILED"
  | "STAGED"
  | "REJECTED"
  | "TESTED"
  | "TEST_FAILED"
  | "SECURITY_APPROVED"
  | "SECURITY_REJECTED"
  | "REVIEW_APPROVED"
  | "REVIEW_REJECTED"
  | "AWAITING_APPROVAL"
  | "APPROVED"
  | "APPROVAL_DENIED"
  | "ACTIVATING"
  | "ACTIVE"
  | "ACTIVATION_FAILED"
  | "ROLLED_BACK"
  | "SUPERSEDED";

export const CANDIDATE_TERMINAL_STATES: readonly CandidateState[] = [
  "EVALUATION_FAILED",
  "TEST_FAILED",
  "SECURITY_REJECTED",
  "REVIEW_REJECTED",
  "APPROVAL_DENIED",
  "ACTIVATION_FAILED",
  "ROLLED_BACK",
  "SUPERSEDED",
];

const CANDIDATE_TRANSITIONS: ReadonlyMap<CandidateState, readonly CandidateState[]> = new Map([
  ["DRAFT", ["EVALUATED", "EVALUATION_FAILED"]],
  ["EVALUATED", ["STAGED", "REJECTED"]],
  ["STAGED", ["TESTED", "TEST_FAILED"]],
  ["TESTED", ["SECURITY_APPROVED", "SECURITY_REJECTED"]],
  ["SECURITY_APPROVED", ["REVIEW_APPROVED", "REVIEW_REJECTED"]],
  ["REVIEW_APPROVED", ["AWAITING_APPROVAL"]],
  ["AWAITING_APPROVAL", ["APPROVED", "APPROVAL_DENIED"]],
  ["APPROVED", ["ACTIVATING", "SUPERSEDED"]],
  ["ACTIVATING", ["ACTIVE", "ACTIVATION_FAILED"]],
  ["ACTIVE", ["ROLLED_BACK", "SUPERSEDED"]],
  ["EVALUATION_FAILED", []],
  ["REJECTED", []],
  ["TEST_FAILED", []],
  ["SECURITY_REJECTED", []],
  ["REVIEW_REJECTED", []],
  ["APPROVAL_DENIED", []],
  ["ACTIVATION_FAILED", []],
  ["ROLLED_BACK", []],
  ["SUPERSEDED", []],
]);

export function isValidCandidateTransition(from: CandidateState, to: CandidateState): boolean {
  return (CANDIDATE_TRANSITIONS.get(from) ?? []).includes(to);
}

export function getAllowedCandidateTransitions(from: CandidateState): readonly CandidateState[] {
  return CANDIDATE_TRANSITIONS.get(from) ?? [];
}

export function isTerminalCandidateState(state: CandidateState): boolean {
  return CANDIDATE_TERMINAL_STATES.includes(state);
}

// ============================================================================
// Changes & Candidate
// ============================================================================

export type ChangeOperation = "CREATE" | "UPDATE" | "DELETE";

export interface FileChange {
  readonly path: string;
  readonly operation: ChangeOperation;
  readonly content?: string;
}

export interface CandidateTransition {
  readonly from: CandidateState;
  readonly to: CandidateState;
  readonly at: string;
  readonly reason?: string;
}

export interface ImprovementCandidate {
  readonly candidateId: string;
  readonly proposalId: string;
  readonly title: string;
  readonly description: string;
  readonly createdBy: M11Actor;
  readonly correlationId: string;
  readonly changes: readonly FileChange[];
  readonly requiredApprovals: readonly string[];
  readonly evidence: readonly EvidenceRef[];
  readonly contentHash: string;
  readonly state: CandidateState;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly history: readonly CandidateTransition[];
}

// ============================================================================
// Workspace
// ============================================================================

export interface WorkspaceSnapshot {
  readonly files: Readonly<Record<string, string>>;
  readonly hash: string;
}

// ============================================================================
// Evaluation
// ============================================================================

export interface EvaluationReport {
  readonly status: EvaluationStatus;
  readonly confidence: number;
  readonly coverage: number;
  readonly evaluationId: string;
  readonly criteriaResults: ReadonlyArray<{ criterionId: string; met: boolean; score: number }>;
  readonly evidenceRefs: readonly EvidenceRef[];
  readonly evaluatedAt: string;
}

// ============================================================================
// Test Runner
// ============================================================================

export type TestType =
  | "FILE_EXISTS"
  | "FILE_NOT_EXISTS"
  | "FILE_CONTAINS"
  | "FILE_NOT_CONTAINS"
  | "CUSTOM";

export interface CustomTestOutcome {
  passed: boolean;
  message?: string;
}

export interface TestSpec {
  readonly testId: string;
  readonly type: TestType;
  readonly path?: string;
  readonly contains?: string;
  readonly description?: string;
  readonly custom?: (files: Readonly<Record<string, string>>) => boolean | CustomTestOutcome;
}

export interface TestResult {
  readonly testId: string;
  readonly type: TestType;
  readonly passed: boolean;
  readonly message: string;
}

export interface TestReport {
  readonly passed: boolean;
  readonly total: number;
  readonly failed: number;
  readonly results: readonly TestResult[];
  readonly ranAt: string;
}

// ============================================================================
// Security Validation
// ============================================================================

export type FindingSeverity = "CRITICAL" | "HIGH" | "MEDIUM" | "LOW";

export interface SecurityFinding {
  readonly code: string;
  readonly severity: FindingSeverity;
  readonly message: string;
  readonly path?: string;
}

export interface SecurityReport {
  readonly valid: boolean;
  readonly findings: readonly SecurityFinding[];
  readonly checkedAt: string;
}

// ============================================================================
// Independent Review
// ============================================================================

export interface ReviewFinding {
  readonly code: string;
  readonly severity: FindingSeverity;
  readonly message: string;
}

export type ReviewDecision = "APPROVED" | "REJECTED";

export interface ReviewReport {
  readonly decision: ReviewDecision;
  readonly reviewer: M11Actor;
  readonly findings: readonly ReviewFinding[];
  readonly reviewedAt: string;
}

// ============================================================================
// Human Approval
// ============================================================================

export type ApprovalDecision = "approved" | "denied";

export interface RoleApproval {
  readonly role: string;
  readonly approver: M11Actor;
  readonly approvedAt: string;
}

export type ApprovalSessionStatus = "pending" | "approved" | "denied";

export interface ApprovalSession {
  readonly candidateId: string;
  readonly ticketId: string;
  readonly requester: M11Actor;
  readonly requiredRoles: readonly string[];
  readonly roleApprovals: readonly RoleApproval[];
  readonly status: ApprovalSessionStatus;
  readonly deniedBy?: M11Actor;
  readonly denialReason?: string;
  readonly createdAt: string;
  readonly resolvedAt?: string;
}

// ============================================================================
// Version Management
// ============================================================================

export type VersionState = "ACTIVE" | "SUPERSEDED" | "ROLLED_BACK";

export interface VersionRecord {
  readonly versionId: string;
  readonly candidateId: string;
  readonly contentHash: string;
  readonly state: VersionState;
  readonly activatedAt: string;
  readonly supersededAt?: string;
  readonly rolledBackAt?: string;
  readonly parentVersionId?: string;
}

// ============================================================================
// Activation / Rollback
// ============================================================================

export type DeploymentEnvironment = "production" | "staging" | "development";

export interface ActivationRecord {
  readonly activationId: string;
  readonly candidateId: string;
  readonly checkpointId: string;
  readonly preStateHash: string;
  readonly postStateHash: string;
  readonly environment: DeploymentEnvironment;
  readonly productionAuthorized: boolean;
  readonly versionId: string;
  readonly parentVersionId?: string;
  readonly activatedAt: string;
}

export interface RollbackResult {
  readonly candidateId: string;
  readonly checkpointId: string;
  readonly restoredHash: string;
  readonly rolledBackAt: string;
  readonly reason: string;
}

// ============================================================================
// Runtime Monitoring
// ============================================================================

export interface RuntimeFailureInput {
  readonly candidateId: string;
  readonly detail: string;
  readonly context?: FailureContext;
}

export interface MonitorResult {
  readonly candidateId: string;
  readonly consecutiveFailures: number;
  readonly thresholdReached: boolean;
  readonly failureSignal: FailureSignal;
}

// ============================================================================
// M11 Audit
// ============================================================================

export type M11EventType =
  | "CANDIDATE_CREATED"
  | "CANDIDATE_EVALUATED"
  | "WORKSPACE_STAGED"
  | "TEST_COMPLETED"
  | "SECURITY_VALIDATED"
  | "REVIEW_COMPLETED"
  | "APPROVAL_REQUESTED"
  | "APPROVAL_GRANTED"
  | "APPROVAL_DENIED"
  | "ACTIVATION_COMPLETED"
  | "CHECKPOINT_CREATED"
  | "FAILURE_DETECTED"
  | "ROLLBACK_EXECUTED"
  | "SECURITY_VIOLATION"
  | "STATE_TRANSITION"
  | "AUDIT_MIRROR_FAILED";

export interface M11AuditEntry {
  readonly eventId: string;
  readonly eventType: M11EventType;
  readonly timestamp: string;
  readonly actor: string;
  readonly candidateId?: string;
  readonly correlationId: string;
  readonly details: Record<string, unknown>;
  readonly previousHash: string;
  readonly integrityHash: string;
}

export interface M11AuditFilter {
  readonly eventType?: M11EventType;
  readonly candidateId?: string;
  readonly correlationId?: string;
  readonly limit?: number;
}

export interface M11AuditAnchor {
  readonly anchored: boolean;
  readonly anchorHash: string;
  readonly evictedCount: number;
  readonly headHash: string;
  readonly totalRecords: number;
}

// ============================================================================
// Handoff Input
// ============================================================================

export type HandoffInput = M11HandoffArtifact | M10ImprovementProposal;

export interface NormalizedHandoff {
  readonly proposalId: string;
  readonly requiredRoles: readonly string[];
  readonly evidence: readonly EvidenceRef[];
}
