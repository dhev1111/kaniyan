/**
 * M10.1 — Improvement proposal types and state machine.
 * Deterministic improvement lifecycle with validation.
 * NO autonomous source modification - only contracts and validation.
 */

import {
  ProposalId,
  TaskId,
  ObjectiveId,
  ActorId,
  CorrelationId,
  IsoTimestamp,
  EvidenceRef,
  Provenance,
  ValidationResult,
  ValidationIssue,
  RiskLevel,
  M10ErrorCode,
  createValidationIssue,
} from "../types";
import { EvidenceRef as EvidenceRefType } from "../evidence";

/**
 * Improvement proposal states.
 */
export type ImprovementStatus =
  | "EVALUATING"
  | "IMPROVEMENT_DETECTED"
  | "PROPOSAL_CREATED"
  | "HUMAN_APPROVAL"
  | "APPROVED"
  | "REJECTED";

/**
 * Terminal improvement states.
 */
export type TerminalImprovementStatus = "APPROVED" | "REJECTED";

/**
 * Impact assessment for improvement proposals.
 */
export interface ImpactAssessment {
  readonly affectedComponents: readonly string[];
  readonly expectedImprovement: string;
  readonly riskLevel: RiskLevel;
  readonly estimatedEffort: "LOW" | "MEDIUM" | "HIGH";
  readonly breakingChanges: boolean;
}

/**
 * Risk assessment for improvement proposals.
 */
export interface RiskAssessment {
  readonly securityImpact: "NONE" | "LOW" | "MEDIUM" | "HIGH" | "CRITICAL";
  readonly policyImpact: "NONE" | "LOW" | "MEDIUM" | "HIGH" | "CRITICAL";
  readonly rollbackComplexity: "SIMPLE" | "MODERATE" | "COMPLEX" | "IMPOSSIBLE";
  readonly regressionRisk: number; // 0..1
}

/**
 * Implementation step for improvement proposal.
 */
export interface ImplementationStep {
  readonly stepId: string;
  readonly description: string;
  readonly type: "CODE_CHANGE" | "CONFIG_CHANGE" | "POLICY_CHANGE" | "TEST_ADDITION" | "DOCUMENTATION";
  readonly target: string;
  readonly validation: string;
}

/**
 * Approval requirement for improvement proposal.
 */
export interface ApprovalRequirement {
  readonly role: "USER" | "SECURITY_ENGINEER" | "ARCHITECT" | "MAINTAINER";
  readonly required: boolean;
  readonly reason: string;
}

/**
 * Approver role (single source: ApprovalRequirement["role"]).
 * Design §14.3 requires distinct roles (e.g. security engineer + user);
 * one approver must never satisfy multiple required roles.
 */
export type ApprovalRole = ApprovalRequirement["role"];

/**
 * One recorded role approval. The proposal model previously recorded only a
 * single `approvedBy`, which could not represent approvals from multiple
 * distinct required roles. `approvals` records each role explicitly;
 * `approvedBy`/`approvedAt` are retained for backward compatibility.
 */
export interface ApprovalRecord {
  readonly role: ApprovalRole;
  readonly approvedBy: ActorId;
  readonly approvedAt: IsoTimestamp;
}

/**
 * Rollback plan for improvement proposal.
 */
export interface RollbackPlan {
  readonly steps: readonly ImplementationStep[];
  readonly checkpointRef?: string;
  readonly estimatedDurationMs: number;
  readonly verification: string;
}

/**
 * Improvement proposal definition.
 */
export interface ImprovementProposal {
  readonly proposalId: ProposalId;
  readonly title: string;
  readonly description: string;
  readonly evidence: readonly EvidenceRef[];
  readonly affectedComponents: readonly string[];
  readonly estimatedImpact: ImpactAssessment;
  readonly riskAssessment: RiskAssessment;
  readonly implementationPlan: readonly ImplementationStep[];
  readonly requiredApprovals: readonly ApprovalRequirement[];
  readonly rollbackPlan: RollbackPlan;
  readonly status: ImprovementStatus;
  readonly createdAt: IsoTimestamp;
  readonly updatedAt: IsoTimestamp;
  readonly createdBy: ActorId;
  readonly correlationId: CorrelationId;
  readonly provenance: Provenance;
  readonly approvedAt?: IsoTimestamp;
  readonly approvedBy?: ActorId;
  readonly rejectedAt?: IsoTimestamp;
  readonly rejectedBy?: ActorId;
  readonly rejectionReason?: string;
  /**
   * Explicit per-role approvals. Optional for backward compatibility:
   * proposals approved before role tracking carry only `approvedBy`.
   */
  readonly approvals?: readonly ApprovalRecord[];
}

/**
 * Valid improvement state transitions.
 * EVALUATING → IMPROVEMENT_DETECTED → PROPOSAL_CREATED → HUMAN_APPROVAL → APPROVED | REJECTED
 */
const IMPROVEMENT_TRANSITIONS: ReadonlyMap<ImprovementStatus, readonly ImprovementStatus[]> = new Map([
  ["EVALUATING", ["IMPROVEMENT_DETECTED"]],
  ["IMPROVEMENT_DETECTED", ["PROPOSAL_CREATED"]],
  ["PROPOSAL_CREATED", ["HUMAN_APPROVAL"]],
  ["HUMAN_APPROVAL", ["APPROVED", "REJECTED"]],
  ["APPROVED", []],
  ["REJECTED", []],
]);

/**
 * Check if an improvement state transition is valid.
 */
export function isValidImprovementTransition(
  from: ImprovementStatus,
  to: ImprovementStatus
): boolean {
  const allowed = IMPROVEMENT_TRANSITIONS.get(from);
  return allowed ? allowed.includes(to) : false;
}

/**
 * Get allowed next states from a given improvement state.
 */
export function getAllowedImprovementTransitions(from: ImprovementStatus): readonly ImprovementStatus[] {
  return IMPROVEMENT_TRANSITIONS.get(from) ?? [];
}

/**
 * Check if an improvement status is terminal.
 */
export function isTerminalImprovementStatus(status: ImprovementStatus): status is TerminalImprovementStatus {
  return ["APPROVED", "REJECTED"].includes(status);
}

/**
 * Validate an improvement state transition.
 */
export function validateImprovementTransition(
  from: ImprovementStatus,
  to: ImprovementStatus
): ValidationResult {
  if (isValidImprovementTransition(from, to)) {
    return { valid: true, issues: [] };
  }
  return {
    valid: false,
    issues: [createValidationIssue("status", `Invalid improvement transition from ${from} to ${to}`)],
  };
}

/**
 * Create an improvement proposal in PROPOSAL_CREATED state.
 */
export function createImprovementProposal(
  proposalId: ProposalId,
  title: string,
  description: string,
  evidence: readonly EvidenceRef[],
  affectedComponents: readonly string[],
  estimatedImpact: ImpactAssessment,
  riskAssessment: RiskAssessment,
  implementationPlan: readonly ImplementationStep[],
  requiredApprovals: readonly ApprovalRequirement[],
  rollbackPlan: RollbackPlan,
  createdBy: ActorId,
  correlationId: CorrelationId
): ImprovementProposal {
  const now = new Date().toISOString();
  return {
    proposalId,
    title,
    description,
    evidence,
    affectedComponents,
    estimatedImpact,
    riskAssessment,
    implementationPlan,
    requiredApprovals,
    rollbackPlan,
    status: "PROPOSAL_CREATED",
    createdAt: now,
    updatedAt: now,
    createdBy,
    correlationId,
    provenance: {
      source: "improvement",
      actor: createdBy,
      timestamp: now,
      correlationId,
      version: "1.0",
    },
  };
}

/**
 * Transition improvement proposal to HUMAN_APPROVAL state.
 */
export function requestHumanApproval(proposal: ImprovementProposal): ImprovementProposal {
  const validation = validateImprovementTransition(proposal.status, "HUMAN_APPROVAL");
  if (!validation.valid) {
    throw new Error(`Invalid transition: ${validation.issues.map(i => i.message).join("; ")}`);
  }
  return {
    ...proposal,
    status: "HUMAN_APPROVAL",
    updatedAt: new Date().toISOString(),
  };
}

/**
 * Approve an improvement proposal.
 * Returns a new proposal with APPROVED status - THIS IS AN ARTIFACT ONLY.
 * M10.1 does NOT execute or apply the proposal.
 */
export function approveImprovementProposal(
  proposal: ImprovementProposal,
  approvedBy: ActorId
): ImprovementProposal {
  const validation = validateImprovementTransition(proposal.status, "APPROVED");
  if (!validation.valid) {
    throw new Error(`Invalid transition: ${validation.issues.map(i => i.message).join("; ")}`);
  }
  const now = new Date().toISOString();
  return {
    ...proposal,
    status: "APPROVED",
    updatedAt: now,
    approvedAt: now,
    approvedBy,
  };
}

/**
 * Reject an improvement proposal.
 */
export function rejectImprovementProposal(
  proposal: ImprovementProposal,
  rejectedBy: ActorId,
  rejectionReason: string
): ImprovementProposal {
  const validation = validateImprovementTransition(proposal.status, "REJECTED");
  if (!validation.valid) {
    throw new Error(`Invalid transition: ${validation.issues.map(i => i.message).join("; ")}`);
  }
  const now = new Date().toISOString();
  return {
    ...proposal,
    status: "REJECTED",
    updatedAt: now,
    rejectedAt: now,
    rejectedBy,
    rejectionReason,
  };
}

/**
 * Coverage of required role approvals for a proposal.
 */
export interface ProposalApprovalStatus {
  readonly satisfied: boolean;
  readonly missingRoles: readonly ApprovalRole[];
  readonly approvals: readonly ApprovalRecord[];
}

/**
 * Required roles (required === true) for a proposal.
 */
function getRequiredRoles(proposal: ImprovementProposal): ApprovalRole[] {
  return (proposal.requiredApprovals ?? []).filter(a => a.required).map(a => a.role);
}

/**
 * Compute per-role approval coverage. Explicit `approvals` records are
 * authoritative. For backward compatibility, a proposal with no records, a
 * single required role, and a distinct (non-creator) `approvedBy` counts as
 * satisfied — the legacy single-approval path.
 */
export function getApprovalStatus(proposal: ImprovementProposal): ProposalApprovalStatus {
  const requiredRoles = getRequiredRoles(proposal);
  const records = proposal.approvals ?? [];
  const covered = new Set<ApprovalRole>(records.map(r => r.role));
  const missingRoles = requiredRoles.filter(r => !covered.has(r));

  if (records.length === 0 && requiredRoles.length === 1 && missingRoles.length === 1) {
    if (proposal.approvedBy && proposal.approvedBy !== proposal.createdBy) {
      return { satisfied: true, missingRoles: [], approvals: [] };
    }
  }

  return { satisfied: missingRoles.length === 0, missingRoles, approvals: records };
}

/**
 * Record one role approval on a proposal in HUMAN_APPROVAL (or an APPROVED
 * proposal completing a legacy single approval with per-role records).
 * Fail-closed: throws on wrong state, unrequired role, duplicate role,
 * self-approval (approval self-denial rule, design §15.3), or an approver
 * already covering another role. When every required role is satisfied the
 * proposal auto-finalizes to APPROVED. Returns a new proposal object.
 */
export function recordApproval(
  proposal: ImprovementProposal,
  role: ApprovalRole,
  approvedBy: ActorId
): ImprovementProposal {
  if (proposal.status !== "HUMAN_APPROVAL" && proposal.status !== "APPROVED") {
    throw new Error(
      `Approvals can only be recorded in HUMAN_APPROVAL state (proposal ${proposal.proposalId} is ${proposal.status})`
    );
  }
  const requiredRoles = getRequiredRoles(proposal);
  if (!requiredRoles.includes(role)) {
    throw new Error(`Role ${role} is not a required approver for proposal ${proposal.proposalId}`);
  }
  const records = proposal.approvals ?? [];
  if (records.some(r => r.role === role)) {
    throw new Error(`Duplicate approval for role ${role} on proposal ${proposal.proposalId}`);
  }
  if (approvedBy === proposal.createdBy) {
    throw new Error(
      `Self-approval denied: ${approvedBy} created proposal ${proposal.proposalId} (approval self-denial rule)`
    );
  }
  if (records.some(r => r.approvedBy === approvedBy)) {
    throw new Error(
      `Approver ${approvedBy} already approved another role on proposal ${proposal.proposalId}; one approver must not satisfy multiple required roles`
    );
  }

  const now = new Date().toISOString();
  const updated: ImprovementProposal = {
    ...proposal,
    approvals: [...records, { role, approvedBy, approvedAt: now }],
    updatedAt: now,
  };

  const covered = new Set<ApprovalRole>((updated.approvals ?? []).map(r => r.role));
  const complete = requiredRoles.every(r => covered.has(r));
  if (complete && updated.status === "HUMAN_APPROVAL") {
    return { ...updated, status: "APPROVED", updatedAt: now, approvedAt: now, approvedBy };
  }
  return updated;
}

/**
 * Validate an improvement proposal.
 */
export function validateImprovementProposal(proposal: ImprovementProposal): ValidationResult {
  const issues: ValidationIssue[] = [];

  if (!proposal.proposalId) issues.push(createValidationIssue("proposalId", "Proposal ID is required"));
  if (!proposal.title || proposal.title.trim() === "") issues.push(createValidationIssue("title", "Title is required"));
  if (!proposal.description || proposal.description.trim() === "") issues.push(createValidationIssue("description", "Description is required"));
  if (!proposal.evidence || proposal.evidence.length === 0) issues.push(createValidationIssue("evidence", "At least one evidence reference is required"));
  if (!proposal.affectedComponents || proposal.affectedComponents.length === 0) issues.push(createValidationIssue("affectedComponents", "At least one affected component is required"));
  if (!proposal.implementationPlan || proposal.implementationPlan.length === 0) issues.push(createValidationIssue("implementationPlan", "At least one implementation step is required"));
  if (!proposal.requiredApprovals || proposal.requiredApprovals.length === 0) issues.push(createValidationIssue("requiredApprovals", "At least one approval requirement is required"));
  if (!proposal.rollbackPlan) issues.push(createValidationIssue("rollbackPlan", "Rollback plan is required"));
  if (!proposal.createdBy) issues.push(createValidationIssue("createdBy", "Creator is required"));
  if (!proposal.correlationId) issues.push(createValidationIssue("correlationId", "Correlation ID is required"));

  // Validate approval requirements include USER for security-affecting changes
  const hasSecurityImpact = proposal.riskAssessment?.securityImpact !== undefined && proposal.riskAssessment.securityImpact !== "NONE";
  const hasUserApproval = (proposal.requiredApprovals ?? []).some(a => a.role === "USER" && a.required);
  if (hasSecurityImpact && !hasUserApproval) {
    issues.push(createValidationIssue("requiredApprovals", "Security-impacting proposals require USER approval"));
  }

  // Validate rollback plan has steps (guard against null rollbackPlan)
  if (!proposal.rollbackPlan) {
    // Issue already recorded above; skip steps check to avoid TypeError
  } else if (!proposal.rollbackPlan.steps || proposal.rollbackPlan.steps.length === 0) {
    issues.push(createValidationIssue("rollbackPlan.steps", "Rollback plan must have at least one step"));
  }

  return { valid: issues.length === 0, issues };
}

/**
 * Check if an approved proposal can be handed off to M11.
 * This is a structural check - M10.1 does not execute the handoff.
 */
export function canHandoffToM11(proposal: ImprovementProposal): { valid: boolean; issues: ValidationIssue[] } {
  const issues: ValidationIssue[] = [];

  if (proposal.status !== "APPROVED") {
    issues.push(createValidationIssue("status", "Only APPROVED proposals can be handed off to M11"));
  }

  const validation = validateImprovementProposal(proposal);
  issues.push(...validation.issues);

  // Role-based approval integrity (design §14.3 approval matrix, §17
  // no-approval-bypass invariant, §15.3 approval self-denial rule).
  // Explicit `approvals` records are authoritative: every record must name a
  // required role, roles must not repeat, approvers must differ from the
  // creator, and one approver must never cover two distinct roles.
  const requiredRoles = getRequiredRoles(proposal);
  const records = proposal.approvals ?? [];
  const seenRoles = new Set<ApprovalRole>();
  const seenApprovers = new Set<string>();
  for (const record of records) {
    if (!requiredRoles.includes(record.role)) {
      issues.push(createValidationIssue("approvals", `Approval by ${record.approvedBy} names role ${record.role} which is not required`));
    }
    if (seenRoles.has(record.role)) {
      issues.push(createValidationIssue("approvals", `Duplicate approval for role ${record.role}`));
    }
    seenRoles.add(record.role);
    if (record.approvedBy === proposal.createdBy) {
      issues.push(createValidationIssue("approvals", `Self-approval by ${record.approvedBy} denied (approval self-denial rule)`));
    }
    if (seenApprovers.has(record.approvedBy)) {
      issues.push(createValidationIssue("approvals", `Approver ${record.approvedBy} must not satisfy multiple required roles`));
    }
    seenApprovers.add(record.approvedBy);
  }

  // Coverage: every required role must be satisfied. The legacy path (no
  // records, single required role, single distinct approver) still counts;
  // multiple required roles can never be satisfied by one approval — fail
  // closed exactly as before when only `approvedBy` is present.
  const status = getApprovalStatus(proposal);
  if (records.length === 0 && requiredRoles.length > 1 && proposal.approvedBy) {
    issues.push(createValidationIssue("approvals", `Multiple required approvals (${requiredRoles.join(", ")}) cannot be satisfied by a single approval from ${proposal.approvedBy}`));
  } else if (
    records.length === 0 &&
    proposal.approvedBy !== undefined &&
    proposal.approvedBy === proposal.createdBy &&
    requiredRoles.length > 0
  ) {
    issues.push(createValidationIssue("approvals", `Self-approval by ${proposal.approvedBy} denied (approval self-denial rule)`));
  } else {
    for (const role of status.missingRoles) {
      issues.push(createValidationIssue("approvals", `Required approval from ${role} not satisfied`));
    }
  }

  return { valid: issues.length === 0, issues };
}

/**
 * M11 BOUNDARY: This function documents that approved proposals are artifacts only.
 * M10.1 contains ZERO source modification capability.
 * M11 will consume approved proposals and implement controlled modifications.
 */
/**
 * NOTE: `as const` already provides deep-readonly literal types;
 * `readonly` modifiers are invalid in object literals, so plain properties
 * are used here.
 */
export const M11_BOUNDARY = {
  /**
   * An approved ImprovementProposal is an immutable artifact.
   * It contains all information needed for M11 to implement the change.
   * M10.1 does not and cannot modify source code.
   */
  PROPOSAL_IS_ARTIFACT_ONLY: true,

  /**
   * M10 authority: detect → diagnose → plan → propose
   * Human authority: approve/reject
   * M11 authority: approved proposal → controlled implementation
   */
  AUTHORITY_BOUNDARY: "M10_PROPOSES_HUMAN_APPROVES_M11_IMPLEMENTS" as const,

  /**
   * No source code modification functions exist in M10.1.
   * This is enforced by the absence of any filesystem write, git, or patch APIs.
   */
  NO_SOURCE_MODIFICATION: true,
} as const;

// Re-export types from types.ts for consumers
export type { RiskLevel } from "../types";