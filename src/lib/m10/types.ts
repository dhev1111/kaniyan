/**
 * M10.1 — Learning, Evaluation, Self-Healing & Controlled Improvement: Foundation & Contracts
 * Domain types, schemas, state machines, failure taxonomy, recovery/improvement contracts,
 * evidence/audit foundation, SHA-256 integrity, hard limits, and M5/M6/M7/M9 integration.
 */

import crypto from "crypto";
import type { CapabilityPermission, ExecutionRequest, CapabilityResult, ToolPermission } from "../capabilities/types";
import type { Checkpoint, TaskStatus } from "../projects/types";
import type { InteractionResult, InteractionEventType } from "../interaction/types";
import type { MemoryFacade, MemoryOperationContext, FacadeIngestResult, FacadeRecallRequest, FacadeRecallResult } from "../memory/api/types";
// Re-export cross-milestone types consumed via the M10 facade so M10 modules
// import them from their canonical source ("./types") without duplication.
export type { CapabilityPermission, ExecutionRequest } from "../capabilities/types";
export type { InteractionEventType } from "../interaction/types";

// ============================================================================
// Validation Types
// ============================================================================

export interface ValidationIssue {
  path: string;
  message: string;
}

export interface ValidationResult {
  valid: boolean;
  issues: ValidationIssue[];
}

export function createValidationIssue(path: string, message: string): ValidationIssue {
  return { path, message };
}

export function createConfidence(value: number): Confidence {
  return Math.max(0, Math.min(1, value)) as Confidence;
}

export type M10ErrorCode =
  | "INVALID_INPUT"
  | "LIMIT_EXCEEDED"
  | "NOT_FOUND"
  | "CONFLICT"
  | "VALIDATION_FAILED"
  | "OPERATION_FAILED"
  | "UNAUTHORIZED"
  | "FORBIDDEN";

export type M10Result<T> =
  | { ok: true; data: T }
  | { ok: false; error: { code: M10ErrorCode; message: string } };

// ============================================================================
// Branded ID Types (use type aliases for compatibility with string literals)
// ============================================================================

export type EvaluationId = string;
export type FailureId = string;
export type TaskId = string;
export type ObjectiveId = string;
export type ActorId = string;
export type CorrelationId = string;
export type ProposalId = string;
export type RecoveryId = string;
export type DiagnosisId = string;
export type CheckpointRef = string;
export type AuditEventId = string;
export type EvidenceId = string;
export type Confidence = number;
export type IsoTimestamp = string;

export interface Provenance {
  source: string;
  actor: ActorId;
  timestamp: IsoTimestamp;
  correlationId: CorrelationId;
  version: string;
}

// Helper to create branded IDs from strings
export function asEvaluationId(id: string): EvaluationId { return id; }
export function asFailureId(id: string): FailureId { return id; }
export function asTaskId(id: string): TaskId { return id; }
export function asObjectiveId(id: string): ObjectiveId { return id; }
export function asActorId(id: string): ActorId { return id; }
export function asCorrelationId(id: string): CorrelationId { return id; }
export function asProposalId(id: string): ProposalId { return id; }
export function asRecoveryId(id: string): RecoveryId { return id; }
export function asDiagnosisId(id: string): DiagnosisId { return id; }
export function asCheckpointRef(id: string): CheckpointRef { return id; }
export function asAuditEventId(id: string): AuditEventId { return id; }
export function asEvidenceId(id: string): EvidenceId { return id; }
export function asConfidence(n: number): Confidence { return n; }
export function asIsoTimestamp(ts: string): IsoTimestamp { return ts; }

// ============================================================================
// 7.1 Core Types — Evaluation
// ============================================================================

export type EvaluationStatus = "SUCCESS" | "FAILURE" | "DEGRADED" | "INCONCLUSIVE";

export type EvidenceType =
  | "LOG"
  | "METRIC"
  | "SNAPSHOT"
  | "CHECKPOINT"
  | "AUDIT"
  | "MEMORY"
  | "CODE_DIFF"
  | "EXECUTION_TRACE"
  | "TEST_RESULT"
  | "BUILD_OUTPUT";

export type EvaluationState =
  | "PENDING"
  | "OBSERVING"
  | "EVALUATING"
  | "SUCCESS"
  | "FAILURE_DETECTED"
  | "DEGRADED"
  | "INCONCLUSIVE";

export interface EvaluationMetrics {
  correctness: number;
  completeness: number;
  evidenceQuality: number;
  sourceReliability: number;
  confidenceCalibration: number;
  overallScore: number;
  criteriaCoverage: number;
}

export interface EvidenceRef {
  refId: EvidenceId;
  type: EvidenceType;
  location: string;
  timestamp: IsoTimestamp;
  integrityHash: string;
  sizeBytes?: number;
  contentType?: string;
}

export interface EvidenceRecord {
  evidenceId: EvidenceId;
  type: EvidenceType;
  payload: unknown;
  metadata: EvidenceMetadata;
  integrityHash: string;
  previousHash?: string;
}

export interface EvidenceMetadata {
  sourceComponent: string;
  subjectTaskId?: string;
  correlationId: CorrelationId;
  actor: ActorId;
  schemaVersion: string;
  tags: readonly string[];
  timestamp?: IsoTimestamp;
}

export function computeIntegrityHash(data: string): string {
  return crypto.createHash("sha256").update(data).digest("hex");
}

export function verifyEvidenceIntegrity(record: EvidenceRecord): boolean {
  const content = JSON.stringify({
    evidenceId: record.evidenceId,
    type: record.type,
    payload: record.payload,
    metadata: record.metadata,
    previousHash: record.previousHash,
  });
  return computeIntegrityHash(content) === record.integrityHash;
}

export function createEvidenceRef(record: EvidenceRecord, location: string, sizeBytes: number, contentType?: string): EvidenceRef {
  return {
    refId: record.evidenceId,
    type: record.type,
    location,
    timestamp: record.metadata.timestamp ?? new Date().toISOString(),
    integrityHash: record.integrityHash,
    sizeBytes,
    contentType,
  };
}

export function createEvidenceRefSimple(type: EvidenceType, location: string, content: string): EvidenceRef {
  return {
    refId: `ev-${Date.now()}-${Math.random().toString(36).slice(2, 9)}` as EvidenceId,
    type,
    location,
    timestamp: new Date().toISOString(),
    integrityHash: computeIntegrityHash(content),
    sizeBytes: content.length,
    contentType: "text/plain",
  };
}

export interface EvidenceBundle {
  bundleId: string;
  correlationId: CorrelationId;
  evidenceRefs: readonly EvidenceRef[];
  createdAt: IsoTimestamp;
  source: "evaluation" | "diagnosis" | "recovery" | "learning";
}

export function createEvidenceBundle(
  correlationId: CorrelationId,
  evidenceRefs: readonly EvidenceRef[],
  source: EvidenceBundle["source"]
): EvidenceBundle {
  return {
    bundleId: `${correlationId}-bundle-${Date.now()}`,
    correlationId,
    evidenceRefs,
    createdAt: new Date().toISOString(),
    source,
  };
}

export interface EvaluationInput {
  expectedOutcome: string;
  observedOutcome: string;
  successCriteria: SuccessCriterion[];
  context: EvaluationContext;
  evidenceRefs?: EvidenceRef[];
}

export interface SuccessCriterion {
  id: string;
  type: "EXACT_MATCH" | "SEMANTIC_EQUIVALENCE" | "THRESHOLD" | "CONTAINS" | "CONFORMS_TO_SCHEMA";
  expected: unknown;
  threshold?: number;
  comparator?: string;
  weight: number;
  required: boolean;
}

export interface EvaluationContext {
  taskId: string;
  objectiveId: string;
  agentId?: string;
  correlationId: string;
  timestamp: string;
}

export interface EvaluationResult {
  status: EvaluationStatus;
  confidence: number;
  evidence: EvidenceRef[];
  metrics: EvaluationMetrics;
  evaluationId: string;
  timestamp: string;
  criteriaResults: CriterionResult[];
}

export interface CriterionResult {
  criterionId: string;
  met: boolean;
  score: number;
  evidence: EvidenceRef[];
}

// ============================================================================
// 7.1 Core Types — Failure (9 Failure Types)
// ============================================================================

export type FailureType =
  | "RUNTIME_FAILURE"
  | "TEST_FAILURE"
  | "BUILD_FAILURE"
  | "REGRESSION"
  | "TIMEOUT"
  | "UNEXPECTED_OUTPUT"
  | "POLICY_VIOLATION"
  | "DEGRADED_PERFORMANCE"
  | "REPEATED_FAILURE";

export type FailureSeverity = "LOW" | "MEDIUM" | "HIGH" | "CRITICAL";

export interface FailureContext {
  taskId: string;
  objectiveId: string;
  agentId?: string;
  toolId?: string;
  capabilityId?: string;
  correlationId: string;
  executionContext?: Record<string, unknown>;
  similarFailures?: number;
}

export interface FailureSignal {
  type: FailureType;
  severity: FailureSeverity;
  evidence: EvidenceRef[];
  context: FailureContext;
  timestamp: string;
  failureId: string;
  repeatCount: number;
  similarFailures: number;
  escalationLevel: 0 | 1 | 2;
}

// ============================================================================
// 7.1 Core Types — Diagnosis
// ============================================================================

export interface RootCauseHypothesis {
  id: string;
  description: string;
  evidenceSupport: EvidenceRef[];
  confidence: number;
  competingHypotheses: string[];
  causalMechanism?: string;
  testablePrediction?: string;
}

export interface DiagnosisResult {
  hypotheses: RootCauseHypothesis[];
  primaryHypothesis?: RootCauseHypothesis;
  uncertainty: number;
  evidenceGaps: string[];
  diagnosisId: string;
  timestamp: string;
}

// ============================================================================
// 7.1 Core Types — Recovery
// ============================================================================

export type RecoveryStrategy =
  | "RETRY_WITH_BACKOFF"
  | "ROLLBACK_TO_CHECKPOINT"
  | "RECONFIGURE_PARAMETER"
  | "ALTERNATE_TOOL_PATH"
  | "ESCALATE_TO_HUMAN";

export type Reversibility = "FULL" | "PARTIAL" | "IRREVERSIBLE";

export type RiskLevel = "LOW" | "MEDIUM" | "HIGH" | "CRITICAL";

export type RecoveryState =
  | "FAILURE_DETECTED"
  | "DIAGNOSING"
  | "DIAGNOSIS_COMPLETE"
  | "RECOVERY_PLANNED"
  | "AUTHORIZATION_CHECK"
  | "RECOVERY_EXECUTING"
  | "VERIFYING"
  | "RECOVERED"
  | "RECOVERY_FAILED"
  | "ESCALATED";

export interface VerificationCriteria {
  criterionId: string;
  type: "EVALUATION" | "CHECKPOINT_INTEGRITY" | "METRIC_THRESHOLD" | "POLICY_CHECK";
  expected: unknown;
  threshold?: number;
}

export interface RecoveryStep {
  stepId: string;
  action: ExecutionRequest;
  verification: VerificationCriteria;
  onFailure: "CONTINUE" | "ROLLBACK" | "ESCALATE";
  maxRetries: number;
}

export interface ResourceLimits {
  maxCpuMs: number;
  maxMemoryBytes: number;
  maxNetworkCalls: number;
  maxDurationMs: number;
}

export interface EscalationCondition {
  condition: "MAX_ATTEMPTS" | "RECOVERY_WORSE" | "PERMISSION_DENIED" | "RESOURCE_LIMIT" | "REGRESSION_INTRODUCED";
  threshold?: number;
}

export interface CheckpointReference {
  checkpointId: string;
  projectId: string;
  integrityHash: string;
  timestamp: string;
}

export interface ExpectedOutcome {
  successCriteria: SuccessCriterion[];
  minimumConfidence: number;
}

export interface RecoveryPlan {
  planId: string;
  strategy: RecoveryStrategy;
  steps: RecoveryStep[];
  requiredPermissions: CapabilityPermission[];
  risk: RiskLevel;
  reversibility: Reversibility;
  checkpointRef: CheckpointReference | null;
  expectedResult: ExpectedOutcome;
  maxAttempts: number;
  resourceLimits: ResourceLimits;
  escalationConditions: EscalationCondition[];
  createdAt: string;
  createdBy: string;
}

// ============================================================================
// 7.1 Core Types — Learning
// ============================================================================

export type KnowledgeType =
  | "OBSERVATION"
  | "LESSON"
  | "HYPOTHESIS"
  | "VALIDATED_KNOWLEDGE"
  | "PROPOSAL";

export type ValidationStatus = "UNVALIDATED" | "PENDING" | "VALIDATED" | "REJECTED";

export interface ProvenanceChain {
  originatingTask: string;
  evaluationId: string;
  diagnosisId?: string;
  recoveryPlanId?: string;
  parentKnowledgeIds: string[];
  actor: string;
  correlationId: string;
}

export interface TaskReference {
  taskId: string;
  projectId: string;
  objectiveId: string;
}

export interface EvaluationReference {
  evaluationId: string;
  status: EvaluationStatus;
  confidence: number;
}

export interface LearningRecord {
  id: string;
  type: KnowledgeType;
  sourceEvidence: EvidenceRef[];
  originatingTask: TaskReference;
  evaluationResult: EvaluationReference;
  confidence: number;
  provenance: ProvenanceChain;
  timestamp: string;
  version: string;
  validationStatus: ValidationStatus;
  tags: string[];
  validUntil?: string;
}

// ============================================================================
// 7.1 Core Types — Improvement Proposal
// ============================================================================

export type ProposalStatus = "DRAFT" | "PENDING_APPROVAL" | "APPROVED" | "REJECTED" | "IMPLEMENTED";

export type ImprovementState =
  | "EVALUATING"
  | "IMPROVEMENT_DETECTED"
  | "PROPOSAL_CREATED"
  | "HUMAN_APPROVAL_REQUIRED"
  | "APPROVED"
  | "REJECTED";

export interface ComponentReference {
  componentId: string;
  componentType: "code" | "config" | "policy" | "capability" | "test" | "documentation";
  version: string;
}

export interface ImpactAssessment {
  expectedImprovement: string;
  affectedComponents: ComponentReference[];
  riskLevel: RiskLevel;
  estimatedEffort: "LOW" | "MEDIUM" | "HIGH";
  breakingChanges: boolean;
}

export interface RiskAssessment {
  securityImpact: "NONE" | "LOW" | "MEDIUM" | "HIGH" | "CRITICAL";
  permissionChanges: boolean;
  policyChanges: boolean;
  rollbackComplexity: "SIMPLE" | "MODERATE" | "COMPLEX";
  regressionRisk: number;
}

export interface ImplementationStep {
  stepId: string;
  description: string;
  actionType: "CODE_CHANGE" | "CONFIG_CHANGE" | "POLICY_CHANGE" | "CAPABILITY_CHANGE" | "TEST_ADDITION";
  targetComponent: ComponentReference;
  verification: VerificationCriteria;
  rollbackStep?: string;
}

export interface ApprovalRequirement {
  role: "security_engineer" | "architect" | "user" | "auto";
  required: boolean;
  reason: string;
}

export interface RollbackPlan {
  steps: ImplementationStep[];
  checkpointRef: CheckpointReference | null;
  maxRollbackDurationMs: number;
}

export interface ImprovementProposal {
  proposalId: string;
  title: string;
  description: string;
  evidence: EvidenceRef[];
  affectedComponents: ComponentReference[];
  estimatedImpact: ImpactAssessment;
  riskAssessment: RiskAssessment;
  implementationPlan: ImplementationStep[];
  requiredApprovals: ApprovalRequirement[];
  rollbackPlan: RollbackPlan;
  status: ProposalStatus;
  createdAt: string;
  createdBy: string;
  approvedAt?: string;
  approvedBy?: string;
  rejectedAt?: string;
  rejectedBy?: string;
  rejectionReason?: string;
}

// ============================================================================
// 7.2 Evidence Reference — already defined above as EvidenceRef
// ============================================================================

// ============================================================================
// 8. State Machines — Deterministic Transition Validation
// ============================================================================

export type EvaluationTransition =
  | { from: "PENDING"; to: "OBSERVING"; condition: "TASK_COMPLETED" }
  | { from: "OBSERVING"; to: "EVALUATING"; condition: "EVIDENCE_COLLECTED" }
  | { from: "EVALUATING"; to: "SUCCESS"; condition: "ALL_CRITERIA_MET_CONFIDENCE_0_8" }
  | { from: "EVALUATING"; to: "FAILURE_DETECTED"; condition: "ANY_CRITERION_FAILED" }
  | { from: "EVALUATING"; to: "DEGRADED"; condition: "PARTIAL_SUCCESS_CONFIDENCE_0_5_0_8" }
  | { from: "EVALUATING"; to: "INCONCLUSIVE"; condition: "CONFIDENCE_BELOW_0_5" };

export type RecoveryTransition =
  | { from: "FAILURE_DETECTED"; to: "DIAGNOSING"; condition: "ALWAYS" }
  | { from: "DIAGNOSING"; to: "DIAGNOSIS_COMPLETE"; condition: "PRIMARY_HYPOTHESIS_CONFIDENCE_0_6" }
  | { from: "DIAGNOSIS_COMPLETE"; to: "RECOVERY_PLANNED"; condition: "PLAN_PASSES_PERMISSION_CHECK" }
  | { from: "RECOVERY_PLANNED"; to: "AUTHORIZATION_CHECK"; condition: "ALWAYS" }
  | { from: "AUTHORIZATION_CHECK"; to: "RECOVERY_EXECUTING"; condition: "AUTHORIZED" }
  | { from: "RECOVERY_EXECUTING"; to: "VERIFYING"; condition: "STEP_COMPLETED" }
  | { from: "VERIFYING"; to: "RECOVERED"; condition: "SUCCESS_CRITERIA_MET" }
  | { from: "VERIFYING"; to: "RECOVERY_FAILED"; condition: "MAX_ATTEMPTS_OR_ESCALATION" }
  | { from: "RECOVERY_FAILED"; to: "ESCALATED"; condition: "ALWAYS" };

export type ImprovementTransition =
  | { from: "EVALUATING"; to: "IMPROVEMENT_DETECTED"; condition: "VALIDATED_KNOWLEDGE_EXISTS" }
  | { from: "IMPROVEMENT_DETECTED"; to: "PROPOSAL_CREATED"; condition: "ALWAYS" }
  | { from: "PROPOSAL_CREATED"; to: "HUMAN_APPROVAL_REQUIRED"; condition: "ALWAYS" }
  | { from: "HUMAN_APPROVAL_REQUIRED"; to: "APPROVED"; condition: "EXPLICIT_HUMAN_APPROVE" }
  | { from: "HUMAN_APPROVAL_REQUIRED"; to: "REJECTED"; condition: "EXPLICIT_HUMAN_REJECT" };

export function isValidEvaluationTransition(from: EvaluationState, to: EvaluationState): boolean {
  const validTransitions: Record<EvaluationState, EvaluationState[]> = {
    PENDING: ["OBSERVING"],
    OBSERVING: ["EVALUATING"],
    EVALUATING: ["SUCCESS", "FAILURE_DETECTED", "DEGRADED", "INCONCLUSIVE"],
    SUCCESS: [],
    FAILURE_DETECTED: [],
    DEGRADED: [],
    INCONCLUSIVE: [],
  };
  return validTransitions[from]?.includes(to) ?? false;
}

export function isValidRecoveryTransition(from: RecoveryState, to: RecoveryState): boolean {
  const validTransitions: Record<RecoveryState, RecoveryState[]> = {
    FAILURE_DETECTED: ["DIAGNOSING"],
    DIAGNOSING: ["DIAGNOSIS_COMPLETE"],
    DIAGNOSIS_COMPLETE: ["RECOVERY_PLANNED"],
    RECOVERY_PLANNED: ["AUTHORIZATION_CHECK"],
    AUTHORIZATION_CHECK: ["RECOVERY_EXECUTING"],
    RECOVERY_EXECUTING: ["VERIFYING"],
    VERIFYING: ["RECOVERED", "RECOVERY_FAILED"],
    RECOVERED: [],
    RECOVERY_FAILED: ["ESCALATED"],
    ESCALATED: [],
  };
  return validTransitions[from]?.includes(to) ?? false;
}

export function isValidImprovementTransition(from: ImprovementState, to: ImprovementState): boolean {
  const validTransitions: Record<ImprovementState, ImprovementState[]> = {
    EVALUATING: ["IMPROVEMENT_DETECTED"],
    IMPROVEMENT_DETECTED: ["PROPOSAL_CREATED"],
    PROPOSAL_CREATED: ["HUMAN_APPROVAL_REQUIRED"],
    HUMAN_APPROVAL_REQUIRED: ["APPROVED", "REJECTED"],
    APPROVED: [],
    REJECTED: [],
  };
  return validTransitions[from]?.includes(to) ?? false;
}

// ============================================================================
// 16. Hard Limits (Non-Configurable to Zero)
// ============================================================================

export const M10_LIMITS = {
  MAX_RECOVERY_ATTEMPTS: 3,
  MAX_EVALUATION_ITERATIONS: 5,
  MAX_DIAGNOSTIC_DEPTH: 10,
  MAX_AUTONOMOUS_DURATION_MS: 300_000,
  MAX_RECOVERY_DURATION_MS: 300_000,
  MAX_RETRY_COUNT: 3,
  MAX_CPU_MS_PER_RECOVERY: 60_000,
  MAX_MEMORY_BYTES: 500_000_000,
  MAX_NETWORK_CALLS: 50,
  MAX_LEARNING_DEPTH: 5,
  MAX_PROPOSALS_PER_SESSION: 10,
  MAX_AUDIT_RECORDS: 10_000,
  MAX_EVIDENCE_REFS_PER_EVENT: 100,
  MIN_CONFIDENCE_SUCCESS: 0.8,
  MIN_CONFIDENCE_DEGRADED: 0.5,
  MIN_CONFIDENCE_DIAGNOSIS: 0.6,
  MIN_OBSERVATIONS_FOR_LESSON: 3,
} as const;

export type M10LimitKey = keyof typeof M10_LIMITS;

// ============================================================================
// 18. M10 Audit / Evidence Layer
// ============================================================================

export type M10EventType =
  | "EVALUATION_COMPLETED"
  | "FAILURE_DETECTED"
  | "DIAGNOSIS_GENERATED"
  | "RECOVERY_PLANNED"
  | "RECOVERY_EXECUTED"
  | "VERIFICATION_COMPLETED"
  | "LESSON_RECORDED"
  | "PROPOSAL_CREATED"
  | "PROPOSAL_APPROVED"
  | "PROPOSAL_REJECTED"
  | "ESCALATION_TRIGGERED"
  | "STATE_TRANSITION"
  | "LIMIT_ENFORCED"
  | "LIMIT_EXCEEDED"
  | "ROLLBACK_EXECUTED"
  | "CHECKPOINT_CREATED"
  | "EVIDENCE_RECORDED";

export interface AuthorizationRef {
  type: "M6_POLICY_GRANT" | "M6_APPROVAL" | "NONE";
  approvalId?: string;
  policyDecision?: string;
  permissions?: CapabilityPermission[];
  m6AuditSeq?: number;
  correlationId?: CorrelationId;
}

export interface Decision {
  action: string;
  rationale: string;
  confidence: number;
  alternativesConsidered?: string[];
}

export interface Result {
  outcome: "SUCCESS" | "FAILURE" | "PARTIAL" | "ESCALATED" | "PENDING" | "INCONCLUSIVE";
  details: string;
  metrics?: Record<string, number>;
}

export interface M10AuditEntry {
  eventId: string;
  eventType: M10EventType;
  timestamp: string;
  actor: string;
  objectiveId: string;
  taskId?: string;
  evidenceRefs: EvidenceRef[];
  decision: Decision;
  authorization: AuthorizationRef;
  result: Result;
  rollbackCheckpoint?: CheckpointReference;
  correlationId: string;
  /** Additive compatibility metadata for entries converted from the legacy log. */
  schemaVersion?: string;
  /**
   * Additive per-cycle correlation metadata. It never replaces the canonical
   * correlation ID; it lets retries and concurrent cycles be distinguished
   * without mutating the audit contract.
   */
  cycleId?: string;
  attemptId?: string;
  idempotencyKey?: string;
  /** Monotonic, per-cycle sequence starting at 1. */
  sequence?: number;
  integrityHash: string;
}

// ============================================================================
// M5 Integration Types
// ============================================================================

export interface M10MemoryOperationContext extends MemoryOperationContext {
  source: "M10";
  m10Operation: "evaluation" | "diagnosis" | "recovery" | "learning" | "proposal";
}

export type M10MemoryRecordType =
  | "M10_OBSERVATION"
  | "M10_LESSON"
  | "M10_HYPOTHESIS"
  | "M10_VALIDATED"
  | "M10_PROPOSAL";

export interface M10MemoryMetadata {
  type: M10MemoryRecordType;
  source: "evaluation" | "diagnosis" | "recovery" | "learning" | "proposal";
  confidence: number;
  validationStatus: ValidationStatus;
  proposalId?: string;
  pattern?: string;
  frequency?: number;
  causalModel?: string;
  independentVerification?: string;
  status?: ProposalStatus;
  approvals?: ApprovalRequirement[];
}

// ============================================================================
// M6 Integration Types
// ============================================================================

export interface M10CapabilityTool {
  toolId: string;
  purpose: string;
  risk: RiskLevel;
  approvalRequired: boolean;
}

export const M10_CAPABILITY_TOOLS: M10CapabilityTool[] = [
  { toolId: "m10.evaluation.run", purpose: "Run evaluation", risk: "LOW", approvalRequired: false },
  { toolId: "m10.diagnosis.generate", purpose: "Generate diagnosis", risk: "LOW", approvalRequired: false },
  { toolId: "m10.recovery.execute", purpose: "Execute recovery plan", risk: "MEDIUM", approvalRequired: true },
  { toolId: "m10.learning.record", purpose: "Record learning", risk: "LOW", approvalRequired: false },
  { toolId: "m10.proposal.create", purpose: "Create improvement proposal", risk: "LOW", approvalRequired: false },
];

// ============================================================================
// M7 Integration Types
// ============================================================================

export interface M10CheckpointOptions {
  recoverableExecutionState: "M10_RECOVERY";
  projectId: string;
  projectVersion: string;
  taskStates: Map<string, TaskStatus>;
  completedTasks: string[];
  pendingTasks: string[];
  actor: string;
  operationId: string;
  version: string;
}

// ============================================================================
// M9 Integration Types
// ============================================================================

export interface M9FailureSignalMapping {
  m9Event: InteractionEventType;
  m10FailureType: FailureType;
}

export const M9_TO_M10_FAILURE_MAPPING: M9FailureSignalMapping[] = [
  { m9Event: "interaction.action.failed", m10FailureType: "RUNTIME_FAILURE" },
  { m9Event: "interaction.screen.stale", m10FailureType: "REGRESSION" },
  { m9Event: "interaction.authorization.denied", m10FailureType: "POLICY_VIOLATION" },
  { m9Event: "interaction.injection.detected", m10FailureType: "POLICY_VIOLATION" },
];

// ============================================================================
// Security Invariants (Enforcement Points)
// ============================================================================

export const M10_SECURITY_INVARIANTS = [
  "IMMUTABLE_SECURITY_ROOT",
  "DETERMINISTIC_AUTHORIZATION",
  "MANDATORY_AUDIT",
  "ROLLBACK_AVAILABLE",
  "NO_SELF_GRANTED_PERMISSIONS",
  "NO_APPROVAL_BYPASS",
  "NO_AUTONOMOUS_SOURCE_MODIFICATION",
  "NO_UNCONTROLLED_LOOPS",
  "NO_HIDDEN_AGENTS",
  "NO_CREDENTIAL_ACCESS",
] as const;

export type M10SecurityInvariant = (typeof M10_SECURITY_INVARIANTS)[number];

// ============================================================================
// M11 Boundary — Explicit Contract
// ============================================================================

export interface M11HandoffArtifact {
  proposalId: string;
  status: "APPROVED";
  implementationPlan: ImplementationStep[];
  rollbackPlan: RollbackPlan;
  requiredApprovals: ApprovalRequirement[];
  evidence: EvidenceRef[];
  handedOffAt: string;
  handedOffBy: string;
}

export function isM11HandoffReady(proposal: ImprovementProposal): boolean {
  return proposal.status === "APPROVED" && proposal.requiredApprovals.every((a) => !a.required || a.role !== "auto");
}