/**
 * M10.1 — Improvement Proposal Engine
 * Generates evidence-based improvement proposals requiring human approval.
 */

import {
  ImprovementProposal,
  ProposalStatus,
  ImprovementState,
  ComponentReference,
  ImpactAssessment,
  RiskAssessment,
  ImplementationStep,
  ApprovalRequirement,
  RollbackPlan,
  EvidenceRef,
  LearningRecord,
  KnowledgeType,
  ValidationStatus,
  M10_LIMITS,
  isValidImprovementTransition,
  M11HandoffArtifact,
  isM11HandoffReady,
} from "./types";
import { createEvidenceRef } from "./evaluation";

export interface ProposalEngine {
  createProposal(validatedKnowledge: LearningRecord, context: ProposalContext): ImprovementProposal;
  requestApproval(proposalId: string, approver: string, decision: "approved" | "denied", reason?: string): ImprovementProposal | null;
  getProposal(proposalId: string): ImprovementProposal | undefined;
  getProposalsByStatus(status: ProposalStatus): ImprovementProposal[];
  getM11Handoff(proposalId: string): M11HandoffArtifact | null;
}

export interface ProposalContext {
  actor: string;
  correlationId: string;
  objectiveId: string;
  taskId?: string;
}

const APPROVAL_MATRIX: Record<string, ApprovalRequirement[]> = {
  security_policy: [
    { role: "security_engineer", required: true, reason: "Security policy changes require security engineer review" },
    { role: "user", required: true, reason: "User must approve security policy changes" },
  ],
  permission_change: [
    { role: "security_engineer", required: true, reason: "Permission changes require security engineer review" },
    { role: "user", required: true, reason: "User must approve permission changes" },
  ],
  core_architecture: [
    { role: "architect", required: true, reason: "Core architecture changes require architect review" },
    { role: "user", required: true, reason: "User must approve architecture changes" },
  ],
  capability_addition: [
    { role: "user", required: true, reason: "New capabilities require user approval" },
  ],
  configuration_tuning: [
    { role: "user", required: false, reason: "Low-risk config changes can be auto-approved" },
  ],
  test_improvement: [
    { role: "auto", required: true, reason: "Test improvements auto-apply after verification" },
  ],
};

function generateId(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}

function determineImpactLevel(proposal: Partial<ImprovementProposal>): keyof typeof APPROVAL_MATRIX {
  if (proposal.riskAssessment?.securityImpact === "CRITICAL" || proposal.riskAssessment?.securityImpact === "HIGH") {
    return "security_policy";
  }
  if (proposal.riskAssessment?.permissionChanges) {
    return "permission_change";
  }
  if ((proposal.affectedComponents ?? []).some((c) => c.componentType === "code" && c.componentId.includes("core"))) {
    return "core_architecture";
  }
  if ((proposal.affectedComponents ?? []).some((c) => c.componentType === "capability")) {
    return "capability_addition";
  }
  if ((proposal.affectedComponents ?? []).some((c) => c.componentType === "config")) {
    return "configuration_tuning";
  }
  if ((proposal.affectedComponents ?? []).some((c) => c.componentType === "test")) {
    return "test_improvement";
  }
  return "configuration_tuning";
}

function createRollbackPlan(proposal: ImprovementProposal): RollbackPlan {
  const rollbackSteps: ImplementationStep[] = proposal.implementationPlan
    .filter((s) => s.rollbackStep)
    .map((s) => ({
      stepId: `rollback-${s.stepId}`,
      description: `Rollback: ${s.rollbackStep}`,
      actionType: s.actionType,
      targetComponent: s.targetComponent,
      verification: {
        criterionId: `rollback-${s.stepId}`,
        type: "EVALUATION",
        expected: { status: "SUCCESS" },
      },
    }));

  return {
    steps: rollbackSteps,
    checkpointRef: null, // Would be set from M7 checkpoint
    maxRollbackDurationMs: 60_000,
  };
}

export function createProposalEngine(): ProposalEngine {
  const proposals = new Map<string, ImprovementProposal>();
  const proposalStates = new Map<string, ImprovementState>();

  return {
    createProposal(validatedKnowledge: LearningRecord, context: ProposalContext): ImprovementProposal {
      if (validatedKnowledge.type !== "VALIDATED_KNOWLEDGE") {
        throw new Error("Only VALIDATED_KNOWLEDGE can generate proposals");
      }
      if (validatedKnowledge.validationStatus !== "VALIDATED") {
        throw new Error("Knowledge must be validated");
      }

      const impactLevel = determineImpactLevel({});
      const requiredApprovals = APPROVAL_MATRIX[impactLevel] ?? APPROVAL_MATRIX.configuration_tuning;

      const proposal: ImprovementProposal = {
        proposalId: generateId("prop"),
        title: `Improvement: ${validatedKnowledge.tags.join(", ")}`,
        description: `Based on validated knowledge: ${validatedKnowledge.provenance.originatingTask}`,
        evidence: validatedKnowledge.sourceEvidence,
        affectedComponents: [], // Would be populated from knowledge
        estimatedImpact: {
          expectedImprovement: "Automated recovery for recurring failure pattern",
          affectedComponents: [],
          riskLevel: "LOW",
          estimatedEffort: "LOW",
          breakingChanges: false,
        },
        riskAssessment: {
          securityImpact: "NONE",
          permissionChanges: false,
          policyChanges: false,
          rollbackComplexity: "SIMPLE",
          regressionRisk: 0.1,
        },
        implementationPlan: [],
        requiredApprovals,
        rollbackPlan: { steps: [], checkpointRef: null, maxRollbackDurationMs: 60_000 },
        status: "DRAFT",
        createdAt: new Date().toISOString(),
        createdBy: context.actor,
      };

      // Transition: DRAFT -> PENDING_APPROVAL
      proposalStates.set(proposal.proposalId, "PROPOSAL_CREATED");
      if (isValidImprovementTransition("PROPOSAL_CREATED", "HUMAN_APPROVAL_REQUIRED")) {
        proposalStates.set(proposal.proposalId, "HUMAN_APPROVAL_REQUIRED");
        proposal.status = "PENDING_APPROVAL";
      }

      proposals.set(proposal.proposalId, proposal);
      return proposal;
    },

    requestApproval(proposalId: string, approver: string, decision: "approved" | "denied", reason?: string): ImprovementProposal | null {
      const proposal = proposals.get(proposalId);
      if (!proposal) return null;

      const currentState = proposalStates.get(proposalId);
      if (currentState !== "HUMAN_APPROVAL_REQUIRED") {
        throw new Error(`Proposal not in approval state: ${currentState}`);
      }

      if (decision === "approved") {
        if (!isValidImprovementTransition("HUMAN_APPROVAL_REQUIRED", "APPROVED")) {
          throw new Error("Invalid transition to APPROVED");
        }
        proposalStates.set(proposalId, "APPROVED");
        proposal.status = "APPROVED";
        proposal.approvedAt = new Date().toISOString();
        proposal.approvedBy = approver;
      } else {
        if (!isValidImprovementTransition("HUMAN_APPROVAL_REQUIRED", "REJECTED")) {
          throw new Error("Invalid transition to REJECTED");
        }
        proposalStates.set(proposalId, "REJECTED");
        proposal.status = "REJECTED";
        proposal.rejectedAt = new Date().toISOString();
        proposal.rejectedBy = approver;
        proposal.rejectionReason = reason;
      }

      return proposal;
    },

    getProposal(proposalId: string): ImprovementProposal | undefined {
      return proposals.get(proposalId);
    },

    getProposalsByStatus(status: ProposalStatus): ImprovementProposal[] {
      return [...proposals.values()].filter((p) => p.status === status);
    },

    getM11Handoff(proposalId: string): M11HandoffArtifact | null {
      const proposal = proposals.get(proposalId);
      if (!proposal || !isM11HandoffReady(proposal)) {
        return null;
      }

      return {
        proposalId: proposal.proposalId,
        status: "APPROVED",
        implementationPlan: proposal.implementationPlan,
        rollbackPlan: proposal.rollbackPlan,
        requiredApprovals: proposal.requiredApprovals,
        evidence: proposal.evidence,
        handedOffAt: new Date().toISOString(),
        handedOffBy: "M10",
      };
    },
  };
}