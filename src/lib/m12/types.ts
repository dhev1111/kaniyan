/**
 * M12.1 — Foundation contracts and shared type definitions.
 *
 * M12 is an evidence, planning and orchestration layer. These contracts carry
 * *data*, never authority: nothing here can activate a candidate, grant a
 * permission, consume an M11 permit, or bypass M11's approval/audit gates.
 * M11 remains the sole activation authority.
 */

import type { EvidenceRef, EvidenceType, RollbackPlan } from "../m10/types";
import type { FileChange, M11Actor, TestSpec } from "../m11/types";

export type { EvidenceRef, EvidenceType, RollbackPlan, FileChange, M11Actor, TestSpec };

// ============================================================================
// Result & Error Model — fail closed by default
// ============================================================================

export type M12ErrorCode =
  | "VALIDATION_FAILED"
  | "FORBIDDEN"
  | "UNAUTHORIZED"
  | "INVALID_STATE"
  | "LIMIT_EXCEEDED"
  | "CONFLICT"
  | "NOT_FOUND"
  | "SECURITY_VIOLATION"
  | "OPERATION_FAILED"
  | "CORRUPTION"
  | "UNSUPPORTED_VERSION"
  | "LOCK_TIMEOUT"
  | "DUPLICATE";

export interface M12Error {
  readonly code: M12ErrorCode;
  readonly message: string;
}

export type M12Result<T> =
  | { readonly ok: true; readonly data: T }
  | { readonly ok: false; readonly error: M12Error };

export function m12Ok<T>(data: T): M12Result<T> {
  return { ok: true, data };
}

export function m12Fail<T = never>(code: M12ErrorCode, message: string): M12Result<T> {
  return { ok: false, error: { code, message } };
}

// ============================================================================
// Identifier contracts
// ============================================================================

export type ProposalId = string;
export type ExperienceId = string;
export type KnowledgeId = string;
export type BaselineId = string;
export type ExperimentId = string;
export type AuthorizationRequestId = string;
export type CorrelationId = string;

export type Provenance = "production" | "simulated";
export type TrustLevel = "trusted" | "untrusted" | "simulated";

// ============================================================================
// Evidence reference contract
// ============================================================================

export interface EvidenceReference {
  readonly refId: string;
  readonly type: EvidenceType;
  readonly location: string;
  readonly timestamp: string;
  readonly integrityHash: string;
  readonly sizeBytes: number;
  readonly contentType?: string;
  readonly provenance: Provenance;
  readonly trusted: boolean;
}

// ============================================================================
// Experience contracts (M12.2)
// ============================================================================

export const EXPERIENCE_KINDS = [
  "run",
  "evaluation",
  "failure",
  "recovery",
  "activation",
  "rollback",
] as const;

export type ExperienceKind = (typeof EXPERIENCE_KINDS)[number];

export const EXPERIENCE_OUTCOMES = ["success", "failure", "partial", "unknown"] as const;

export type ExperienceOutcome = (typeof EXPERIENCE_OUTCOMES)[number];

/**
 * A normalized, redacted, integrity-bound observation. Experience is evidence
 * about what happened; it is never permission to do anything.
 */
export interface ExperienceRecord {
  readonly experienceId: ExperienceId;
  readonly sourceEventId: string;
  readonly runId?: string;
  readonly taskId?: string;
  readonly projectId?: string;
  readonly kind: ExperienceKind;
  readonly outcome: ExperienceOutcome;
  readonly executionMode: string;
  readonly trusted: boolean;
  readonly provenance: Provenance;
  readonly summary: string;
  readonly evidenceRefs: readonly EvidenceReference[];
  readonly metrics?: Readonly<Record<string, number>>;
  readonly recordedAt: string;
  readonly correlationId: CorrelationId;
  readonly state: ExperienceState;
  readonly integrityHash: string;
}

/**
 * Raw collector input. Only `summary` may contain run-derived text; the
 * collector redacts and bounds it before a record is formed.
 */
export interface ExperienceCollectionInput {
  readonly sourceEventId: string;
  readonly experienceId?: ExperienceId;
  readonly runId?: string;
  readonly taskId?: string;
  readonly projectId?: string;
  readonly kind: ExperienceKind;
  readonly outcome: ExperienceOutcome;
  readonly executionMode: string;
  readonly trusted?: boolean;
  readonly provenance?: Provenance;
  readonly summary: string;
  readonly evidenceRefs: readonly EvidenceReference[];
  readonly metrics?: Readonly<Record<string, number>>;
  readonly recordedAt?: string;
  readonly correlationId: string;
}

// ============================================================================
// Knowledge contracts (M12.2 storage foundation; formation remains M12.4)
// ============================================================================

export const KNOWLEDGE_VALIDATION_STATUSES = [
  "UNVALIDATED",
  "PENDING",
  "VALIDATED",
  "REJECTED",
] as const;

export type KnowledgeValidationStatus =
  (typeof KNOWLEDGE_VALIDATION_STATUSES)[number];

/**
 * A bounded, evidence-bound knowledge claim. A record marked VALIDATED is
 * accepted only when a resolver proves that its supporting experiences are
 * trusted production observations; simulated or missing evidence fails closed.
 */
export interface KnowledgeRecord {
  readonly knowledgeId: KnowledgeId;
  readonly type: KnowledgeState;
  readonly validationStatus: KnowledgeValidationStatus;
  readonly supportingExperienceIds: readonly ExperienceId[];
  readonly claim: string;
  readonly confidence: number;
  readonly applicability: string;
  readonly evidenceRefs: readonly EvidenceReference[];
  readonly validUntil?: string;
  readonly provenanceChain: readonly string[];
  readonly contentHash: string;
  readonly createdAt: string;
}

// ============================================================================
// Baseline reference contract
// ============================================================================

export interface BaselineReference {
  readonly baselineId: BaselineId;
  readonly projectId: string;
  readonly componentId: string;
  readonly metric: string;
  readonly definitionHash: string;
  readonly value: number;
  readonly sampleCount: number;
  readonly frozenAt: string;
  readonly approvedBy?: string;
  readonly contentHash: string;
}

// ============================================================================
// Experiment reference contract
// ============================================================================

export const EXPERIMENT_STATES = [
  "CREATED",
  "RUNNING",
  "COMPLETED",
  "FAILED",
  "ABORTED",
  "EVALUATED",
] as const;

export type ExperimentState = (typeof EXPERIMENT_STATES)[number];

export interface ExperimentReference {
  readonly experimentId: ExperimentId;
  readonly proposalId: ProposalId;
  readonly proposalHash: string;
  readonly baselineHash: string;
  readonly workspaceHash: string;
  readonly appliedChangesHash: string;
  readonly criteriaHash: string;
  readonly testReportHash: string;
  readonly securityReportHash: string;
  readonly metricsHash: string;
  readonly executionMode: string;
  readonly trusted: boolean;
  readonly status: ExperimentState;
  readonly startedAt: string;
  readonly completedAt?: string;
  readonly contentHash: string;
}

// ============================================================================
// Proposal identity & lifecycle contracts
// ============================================================================

export interface ProposalTargetScope {
  readonly files: readonly string[];
  readonly componentIds: readonly string[];
}

export const EVOLUTION_PROPOSAL_STATES = [
  "DRAFT",
  "VALIDATED",
  "EXPERIMENT_READY",
  "EXPERIMENTING",
  "EVALUATED",
  "AWAITING_HUMAN",
  "APPROVED",
  "HANDED_OFF",
  "CANDIDATE_PENDING",
  "CANDIDATE_ACTIVE",
  "VERIFIED",
  "ROLLED_BACK",
  "REJECTED",
  "INCONCLUSIVE",
] as const;

export type EvolutionProposalState = (typeof EVOLUTION_PROPOSAL_STATES)[number];

export interface ProposalIdentity {
  readonly proposalId: ProposalId;
  readonly proposalHash: string;
  readonly correlationId: CorrelationId;
  readonly createdBy: M11Actor;
  readonly createdAt: string;
  readonly targetScope: ProposalTargetScope;
  /** The exact M11-compatible change set bound by the proposal hash. */
  readonly changes: readonly FileChange[];
  /** The evidence bound by the proposal hash (substitution invalidates it). */
  readonly evidenceRefs: readonly EvidenceReference[];
  readonly status: EvolutionProposalState;
}

// ============================================================================
// Authorization request contract
// ============================================================================

/** Roles a human may hold. `auto` is intentionally excluded. */
export const AUTHORIZATION_ROLES = ["user", "architect", "security_engineer"] as const;

export type AuthorizationRole = (typeof AUTHORIZATION_ROLES)[number];

export const AUTHORIZATION_REQUEST_STATUSES = [
  "PENDING",
  "APPROVED",
  "DENIED",
  "EXPIRED",
  "CONSUMED",
  "INVALIDATED",
] as const;

export type AuthorizationRequestStatus =
  (typeof AUTHORIZATION_REQUEST_STATUSES)[number];

export interface AuthorizationRequest {
  readonly requestId: AuthorizationRequestId;
  readonly proposalId: ProposalId;
  readonly proposalHash: string;
  readonly experimentId: ExperimentId;
  readonly experimentHash: string;
  readonly criteriaHash: string;
  readonly requiredRoles: readonly AuthorizationRole[];
  readonly requestedBy: M11Actor;
  readonly ticketId: string;
  readonly status: AuthorizationRequestStatus;
  readonly createdAt: string;
  readonly expiresAt: string;
  readonly contentHash: string;
}

export type AuthorizationDecisionKind = "APPROVED" | "DENIED";

export interface AuthorizationDecision {
  readonly decisionId: string;
  readonly requestId: AuthorizationRequestId;
  readonly role: AuthorizationRole;
  readonly approver: M11Actor;
  readonly decision: AuthorizationDecisionKind;
  readonly decidedAt: string;
  readonly proposalHash: string;
  readonly contentHash: string;
}

// ============================================================================
// Evolution ledger entry contract (append-only; no mutation API here)
// ============================================================================

export const EVOLUTION_LEDGER_KINDS = [
  "EXPERIENCE",
  "KNOWLEDGE",
  "WEAKNESS",
  "PROPOSAL",
  "EXPERIMENT",
  "VERDICT",
  "AUTHORIZATION",
  "CANDIDATE",
  "ACTIVATION",
  "OUTCOME",
  "ROLLBACK",
] as const;

export type EvolutionLedgerKind = (typeof EVOLUTION_LEDGER_KINDS)[number];

export const M12_LEDGER_GENESIS_HASH = "0".repeat(64);

export interface EvolutionLedgerEntry {
  readonly sequence: number;
  readonly kind: EvolutionLedgerKind;
  readonly subjectId: string;
  readonly subjectHash: string;
  readonly previousHash: string;
  readonly integrityHash: string;
  readonly recordedAt: string;
  readonly payloadHash: string;
}

export interface EvolutionLedgerAnchor {
  readonly anchored: boolean;
  readonly anchorHash: string;
  readonly evictedCount: number;
  readonly headHash: string;
  readonly totalRecords: number;
}

// ============================================================================
// Explicit state machines
// ============================================================================

export const EXPERIENCE_STATES = [
  "RECEIVED",
  "NORMALIZED",
  "PERSISTED",
  "REJECTED",
  "DEDUPED",
  "EXPIRED",
] as const;

export type ExperienceState = (typeof EXPERIENCE_STATES)[number];

export const EXPERIENCE_TERMINAL_STATES: readonly ExperienceState[] = [
  "REJECTED",
  "DEDUPED",
  "EXPIRED",
];

const EXPERIENCE_TRANSITIONS: ReadonlyMap<ExperienceState, readonly ExperienceState[]> = new Map([
  ["RECEIVED", ["NORMALIZED", "REJECTED", "DEDUPED"]],
  ["NORMALIZED", ["PERSISTED", "REJECTED"]],
  ["PERSISTED", ["EXPIRED"]],
  ["REJECTED", []],
  ["DEDUPED", []],
  ["EXPIRED", []],
]);

export function getAllowedExperienceTransitions(
  from: ExperienceState
): readonly ExperienceState[] {
  return EXPERIENCE_TRANSITIONS.get(from) ?? [];
}

export function isValidExperienceTransition(from: ExperienceState, to: ExperienceState): boolean {
  return getAllowedExperienceTransitions(from).includes(to);
}

export function isTerminalExperienceState(state: ExperienceState): boolean {
  return EXPERIENCE_TERMINAL_STATES.includes(state);
}

export const KNOWLEDGE_STATES = [
  "OBSERVATION",
  "LESSON",
  "HYPOTHESIS",
  "VALIDATED_KNOWLEDGE",
  "STALE",
  "SUPERSEDED",
  "REJECTED",
] as const;

export type KnowledgeState = (typeof KNOWLEDGE_STATES)[number];

export const KNOWLEDGE_TERMINAL_STATES: readonly KnowledgeState[] = [
  "STALE",
  "SUPERSEDED",
  "REJECTED",
];

/** Only the existing hierarchy edges are allowed; no skipping. */
const KNOWLEDGE_TRANSITIONS: ReadonlyMap<KnowledgeState, readonly KnowledgeState[]> = new Map([
  ["OBSERVATION", ["LESSON", "REJECTED"]],
  ["LESSON", ["HYPOTHESIS", "REJECTED"]],
  ["HYPOTHESIS", ["VALIDATED_KNOWLEDGE", "REJECTED"]],
  ["VALIDATED_KNOWLEDGE", ["STALE", "SUPERSEDED", "REJECTED"]],
  ["STALE", []],
  ["SUPERSEDED", []],
  ["REJECTED", []],
]);

export function getAllowedKnowledgeTransitions(from: KnowledgeState): readonly KnowledgeState[] {
  return KNOWLEDGE_TRANSITIONS.get(from) ?? [];
}

export function isValidKnowledgeTransition(from: KnowledgeState, to: KnowledgeState): boolean {
  return getAllowedKnowledgeTransitions(from).includes(to);
}

export function isTerminalKnowledgeState(state: KnowledgeState): boolean {
  return KNOWLEDGE_TERMINAL_STATES.includes(state);
}

export const WEAKNESS_STATES = [
  "DETECTED",
  "RANKED",
  "PROPOSAL_READY",
  "ADDRESSED",
  "DISMISSED",
] as const;

export type WeaknessState = (typeof WEAKNESS_STATES)[number];

export const WEAKNESS_TERMINAL_STATES: readonly WeaknessState[] = ["ADDRESSED", "DISMISSED"];

const WEAKNESS_TRANSITIONS: ReadonlyMap<WeaknessState, readonly WeaknessState[]> = new Map([
  ["DETECTED", ["RANKED", "DISMISSED"]],
  ["RANKED", ["PROPOSAL_READY", "DISMISSED"]],
  ["PROPOSAL_READY", ["ADDRESSED", "DISMISSED"]],
  ["ADDRESSED", []],
  ["DISMISSED", []],
]);

export function getAllowedWeaknessTransitions(from: WeaknessState): readonly WeaknessState[] {
  return WEAKNESS_TRANSITIONS.get(from) ?? [];
}

export function isValidWeaknessTransition(from: WeaknessState, to: WeaknessState): boolean {
  return getAllowedWeaknessTransitions(from).includes(to);
}

export function isTerminalWeaknessState(state: WeaknessState): boolean {
  return WEAKNESS_TERMINAL_STATES.includes(state);
}

export const EVOLUTION_PROPOSAL_TERMINAL_STATES: readonly EvolutionProposalState[] = [
  "ROLLED_BACK",
  "REJECTED",
  "INCONCLUSIVE",
];

const PROPOSAL_TRANSITIONS: ReadonlyMap<
  EvolutionProposalState,
  readonly EvolutionProposalState[]
> = new Map([
  ["DRAFT", ["VALIDATED", "REJECTED", "INCONCLUSIVE"]],
  ["VALIDATED", ["EXPERIMENT_READY", "REJECTED", "INCONCLUSIVE"]],
  ["EXPERIMENT_READY", ["EXPERIMENTING", "REJECTED", "INCONCLUSIVE"]],
  ["EXPERIMENTING", ["EVALUATED", "REJECTED", "INCONCLUSIVE"]],
  ["EVALUATED", ["AWAITING_HUMAN", "REJECTED", "INCONCLUSIVE"]],
  ["AWAITING_HUMAN", ["APPROVED", "REJECTED", "INCONCLUSIVE"]],
  ["APPROVED", ["HANDED_OFF", "REJECTED", "INCONCLUSIVE"]],
  ["HANDED_OFF", ["CANDIDATE_PENDING", "REJECTED", "INCONCLUSIVE"]],
  ["CANDIDATE_PENDING", ["CANDIDATE_ACTIVE", "REJECTED", "INCONCLUSIVE"]],
  ["CANDIDATE_ACTIVE", ["VERIFIED", "ROLLED_BACK", "REJECTED", "INCONCLUSIVE"]],
  ["VERIFIED", ["ROLLED_BACK", "REJECTED", "INCONCLUSIVE"]],
  ["ROLLED_BACK", []],
  ["REJECTED", []],
  ["INCONCLUSIVE", []],
]);

export function getAllowedProposalTransitions(
  from: EvolutionProposalState
): readonly EvolutionProposalState[] {
  return PROPOSAL_TRANSITIONS.get(from) ?? [];
}

export function isValidProposalTransition(
  from: EvolutionProposalState,
  to: EvolutionProposalState
): boolean {
  return getAllowedProposalTransitions(from).includes(to);
}

export function isTerminalProposalState(state: EvolutionProposalState): boolean {
  return EVOLUTION_PROPOSAL_TERMINAL_STATES.includes(state);
}

export const EVALUATION_VERDICT_STATES = ["PENDING", "PASS", "FAIL", "INCONCLUSIVE"] as const;

export type EvaluationVerdictState = (typeof EVALUATION_VERDICT_STATES)[number];

export const EVALUATION_VERDICT_TERMINAL_STATES: readonly EvaluationVerdictState[] = [
  "PASS",
  "FAIL",
  "INCONCLUSIVE",
];

const VERDICT_TRANSITIONS: ReadonlyMap<
  EvaluationVerdictState,
  readonly EvaluationVerdictState[]
> = new Map([
  ["PENDING", ["PASS", "FAIL", "INCONCLUSIVE"]],
  ["PASS", []],
  ["FAIL", []],
  ["INCONCLUSIVE", []],
]);

export function getAllowedVerdictTransitions(
  from: EvaluationVerdictState
): readonly EvaluationVerdictState[] {
  return VERDICT_TRANSITIONS.get(from) ?? [];
}

export function isValidVerdictTransition(
  from: EvaluationVerdictState,
  to: EvaluationVerdictState
): boolean {
  return getAllowedVerdictTransitions(from).includes(to);
}

export function isTerminalVerdictState(state: EvaluationVerdictState): boolean {
  return EVALUATION_VERDICT_TERMINAL_STATES.includes(state);
}

const EXPERIMENT_TRANSITIONS: ReadonlyMap<ExperimentState, readonly ExperimentState[]> = new Map([
  ["CREATED", ["RUNNING", "ABORTED"]],
  ["RUNNING", ["COMPLETED", "FAILED", "ABORTED"]],
  ["COMPLETED", ["EVALUATED"]],
  ["FAILED", []],
  ["ABORTED", []],
  ["EVALUATED", []],
]);

export function getAllowedExperimentTransitions(
  from: ExperimentState
): readonly ExperimentState[] {
  return EXPERIMENT_TRANSITIONS.get(from) ?? [];
}

export function isValidExperimentTransition(from: ExperimentState, to: ExperimentState): boolean {
  return getAllowedExperimentTransitions(from).includes(to);
}

export function isTerminalExperimentState(state: ExperimentState): boolean {
  return getAllowedExperimentTransitions(state).length === 0;
}

const AUTHORIZATION_TRANSITIONS: ReadonlyMap<
  AuthorizationRequestStatus,
  readonly AuthorizationRequestStatus[]
> = new Map([
  ["PENDING", ["APPROVED", "DENIED", "EXPIRED", "INVALIDATED"]],
  ["APPROVED", ["CONSUMED", "EXPIRED", "INVALIDATED"]],
  ["DENIED", []],
  ["EXPIRED", []],
  ["CONSUMED", []],
  ["INVALIDATED", []],
]);

export function getAllowedAuthorizationTransitions(
  from: AuthorizationRequestStatus
): readonly AuthorizationRequestStatus[] {
  return AUTHORIZATION_TRANSITIONS.get(from) ?? [];
}

export function isValidAuthorizationTransition(
  from: AuthorizationRequestStatus,
  to: AuthorizationRequestStatus
): boolean {
  return getAllowedAuthorizationTransitions(from).includes(to);
}

export function isTerminalAuthorizationState(state: AuthorizationRequestStatus): boolean {
  return getAllowedAuthorizationTransitions(state).length === 0;
}
