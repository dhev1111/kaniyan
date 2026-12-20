/**
 * M10.1 — Approval integrity tests (Phase 5: security boundary verification).
 *
 * Covers design §14.3 (approval matrix), §17 (no approval bypass) and §15.3
 * (approval self-denial rule): missing, duplicate, invalid, and fully
 * satisfied multi-role approvals.
 */

import {
  createImprovementProposal,
  requestHumanApproval,
  approveImprovementProposal,
  recordApproval,
  getApprovalStatus,
  canHandoffToM11,
  ImprovementProposal,
  ApprovalRequirement,
  ApprovalRole,
  RiskLevel,
  RiskAssessment,
  ImplementationStep,
  RollbackPlan,
} from "@/lib/m10/improvement";
import { EvidenceRef, EvidenceId } from "@/lib/m10/evidence";

describe("M10.1 — Approval Integrity", () => {
  const mockEvidenceRefs: readonly EvidenceRef[] = [{
    refId: "ev-1" as EvidenceId,
    type: "LOG",
    location: "test.log",
    timestamp: new Date().toISOString(),
    integrityHash: "abc123",
    sizeBytes: 100,
  }];

  const defaultRisk: RiskAssessment = {
    securityImpact: "NONE",
    policyImpact: "NONE",
    rollbackComplexity: "SIMPLE",
    regressionRisk: 0.1,
  };

  const defaultSteps: readonly ImplementationStep[] = [{
    stepId: "step-1",
    description: "Add retry logic",
    type: "CODE_CHANGE",
    target: "recovery.ts",
    validation: "Evaluation passes",
  }];

  const defaultRollback: RollbackPlan = {
    steps: [{
      stepId: "rollback-1",
      description: "Revert changes",
      type: "CODE_CHANGE",
      target: "recovery.ts",
      validation: "Evaluation passes",
    }],
    checkpointRef: "checkpoint-1",
    estimatedDurationMs: 10000,
    verification: "Checkpoint restored",
  };

  const createApprovableProposal = (
    requiredApprovals: readonly ApprovalRequirement[],
    createdBy = "agent-1"
  ): ImprovementProposal => {
    const draft = createImprovementProposal(
      "prop-1",
      "Test Proposal",
      "Test description",
      mockEvidenceRefs,
      ["component-1"],
      {
        affectedComponents: ["component-1"],
        expectedImprovement: "Improve reliability",
        riskLevel: "LOW" as RiskLevel,
        estimatedEffort: "LOW",
        breakingChanges: false,
      },
      defaultRisk,
      defaultSteps,
      requiredApprovals,
      defaultRollback,
      createdBy,
      "corr-1"
    );
    return requestHumanApproval(draft);
  };

  const singleRole: readonly ApprovalRequirement[] = [
    { role: "USER", required: true, reason: "User approval required" },
  ];

  const multiRole: readonly ApprovalRequirement[] = [
    { role: "USER", required: true, reason: "User approval required" },
    { role: "SECURITY_ENGINEER", required: true, reason: "Security review required" },
  ];

  describe("recordApproval", () => {
    it("records a single-role approval and auto-finalizes to APPROVED", () => {
      const proposal = createApprovableProposal(singleRole);
      const updated = recordApproval(proposal, "USER", "user-1");
      expect(updated.status).toBe("APPROVED");
      expect(updated.approvals).toHaveLength(1);
      expect(updated.approvals?.[0]).toMatchObject({ role: "USER", approvedBy: "user-1" });
      expect(updated.approvals?.[0]?.approvedAt).toBeDefined();
      expect(updated.approvedBy).toBe("user-1");
      expect(updated.approvedAt).toBeDefined();
    });

    it("stays in HUMAN_APPROVAL until every required role is satisfied", () => {
      const proposal = createApprovableProposal(multiRole);
      const partial = recordApproval(proposal, "USER", "user-1");
      expect(partial.status).toBe("HUMAN_APPROVAL");
      expect(partial.approvals).toHaveLength(1);

      const complete = recordApproval(partial, "SECURITY_ENGINEER", "sec-1");
      expect(complete.status).toBe("APPROVED");
      expect(complete.approvals).toHaveLength(2);
    });

    it("rejects a duplicate approval for the same role", () => {
      const proposal = createApprovableProposal(singleRole);
      const once = recordApproval(proposal, "USER", "user-1");
      expect(() => recordApproval(once, "USER", "user-2")).toThrow(/Duplicate approval for role USER/);
    });

    it("rejects an approval for a role that is not required", () => {
      const proposal = createApprovableProposal(singleRole);
      expect(() => recordApproval(proposal, "ARCHITECT" as ApprovalRole, "arch-1")).toThrow(/not a required approver/);
    });

    it("rejects self-approval by the proposal creator", () => {
      const proposal = createApprovableProposal(singleRole, "agent-1");
      expect(() => recordApproval(proposal, "USER", "agent-1")).toThrow(/Self-approval denied/);
    });

    it("rejects one approver covering two distinct roles", () => {
      const proposal = createApprovableProposal(multiRole);
      const partial = recordApproval(proposal, "USER", "user-1");
      expect(() => recordApproval(partial, "SECURITY_ENGINEER", "user-1")).toThrow(/must not satisfy multiple required roles/);
    });

    it("rejects approvals outside HUMAN_APPROVAL state", () => {
      const draft = createImprovementProposal(
        "prop-1",
        "Test Proposal",
        "Test description",
        mockEvidenceRefs,
        ["component-1"],
        {
          affectedComponents: ["component-1"],
          expectedImprovement: "Improve reliability",
          riskLevel: "LOW" as RiskLevel,
          estimatedEffort: "LOW",
          breakingChanges: false,
        },
        defaultRisk,
        defaultSteps,
        singleRole,
        defaultRollback,
        "agent-1",
        "corr-1"
      );
      expect(draft.status).toBe("PROPOSAL_CREATED");
      expect(() => recordApproval(draft, "USER", "user-1")).toThrow(/only be recorded in HUMAN_APPROVAL/);
    });

    it("allows completing per-role records on a legacy-APPROVED proposal", () => {
      const proposal = createApprovableProposal(multiRole);
      const legacy = approveImprovementProposal(proposal, "user-1");
      expect(legacy.status).toBe("APPROVED");

      const withUser = recordApproval(legacy, "USER", "user-2");
      const complete = recordApproval(withUser, "SECURITY_ENGINEER", "sec-1");
      expect(complete.approvals).toHaveLength(2);
      expect(getApprovalStatus(complete).satisfied).toBe(true);
    });
  });

  describe("getApprovalStatus", () => {
    it("reports missing roles", () => {
      const proposal = createApprovableProposal(multiRole);
      const partial = recordApproval(proposal, "USER", "user-1");
      const status = getApprovalStatus(partial);
      expect(status.satisfied).toBe(false);
      expect(status.missingRoles).toEqual(["SECURITY_ENGINEER"]);
    });

    it("reports satisfied when every required role approved", () => {
      const proposal = createApprovableProposal(multiRole);
      const complete = recordApproval(recordApproval(proposal, "USER", "user-1"), "SECURITY_ENGINEER", "sec-1");
      const status = getApprovalStatus(complete);
      expect(status.satisfied).toBe(true);
      expect(status.missingRoles).toEqual([]);
    });

    it("treats a legacy single distinct approval as satisfied (backward compatible)", () => {
      const proposal = createApprovableProposal(singleRole);
      const legacy = approveImprovementProposal(proposal, "user-1");
      const status = getApprovalStatus(legacy);
      expect(status.satisfied).toBe(true);
    });
  });

  describe("canHandoffToM11 with role approvals", () => {
    it("allows handoff when all required roles approved by distinct approvers", () => {
      const proposal = createApprovableProposal(multiRole);
      const complete = recordApproval(recordApproval(proposal, "USER", "user-1"), "SECURITY_ENGINEER", "sec-1");
      const result = canHandoffToM11(complete);
      expect(result.valid).toBe(true);
    });

    it("rejects handoff when a required role is missing", () => {
      const proposal = createApprovableProposal(multiRole);
      const partial = recordApproval(proposal, "USER", "user-1");
      const finalized = approveImprovementProposal(partial, "user-1");
      const result = canHandoffToM11(finalized);
      expect(result.valid).toBe(false);
      expect(result.issues.some(i => i.path === "approvals" && i.message.includes("SECURITY_ENGINEER"))).toBe(true);
    });

    it("rejects handoff when one approver covers two roles (hand-crafted)", () => {
      const proposal = createApprovableProposal(multiRole);
      const tampered: ImprovementProposal = {
        ...approveImprovementProposal(proposal, "user-1"),
        approvals: [
          { role: "USER", approvedBy: "user-1", approvedAt: new Date().toISOString() },
          { role: "SECURITY_ENGINEER", approvedBy: "user-1", approvedAt: new Date().toISOString() },
        ],
      };
      const result = canHandoffToM11(tampered);
      expect(result.valid).toBe(false);
      expect(result.issues.some(i => i.path === "approvals" && i.message.includes("must not satisfy multiple"))).toBe(true);
    });

    it("rejects handoff on self-approval records (hand-crafted)", () => {
      const proposal = createApprovableProposal(singleRole, "agent-1");
      const tampered: ImprovementProposal = {
        ...approveImprovementProposal(proposal, "agent-1"),
        approvals: [
          { role: "USER", approvedBy: "agent-1", approvedAt: new Date().toISOString() },
        ],
      };
      const result = canHandoffToM11(tampered);
      expect(result.valid).toBe(false);
      expect(result.issues.some(i => i.path === "approvals" && i.message.includes("Self-approval"))).toBe(true);
    });

    it("rejects handoff on legacy self-approval without records", () => {
      const proposal = createApprovableProposal(singleRole, "agent-1");
      const legacy = approveImprovementProposal(proposal, "agent-1");
      const result = canHandoffToM11(legacy);
      expect(result.valid).toBe(false);
      expect(result.issues.some(i => i.path === "approvals" && i.message.includes("Self-approval"))).toBe(true);
    });

    it("rejects handoff when a record names an unrequired role (hand-crafted)", () => {
      const proposal = createApprovableProposal(singleRole);
      const tampered: ImprovementProposal = {
        ...approveImprovementProposal(proposal, "user-1"),
        approvals: [
          { role: "ARCHITECT", approvedBy: "arch-1", approvedAt: new Date().toISOString() },
        ],
      };
      const result = canHandoffToM11(tampered);
      expect(result.valid).toBe(false);
      expect(result.issues.some(i => i.path === "approvals" && i.message.includes("not required"))).toBe(true);
    });

    it("keeps the legacy single-approval handoff valid (backward compatible)", () => {
      const proposal = createApprovableProposal(singleRole);
      const legacy = approveImprovementProposal(proposal, "user-1");
      const result = canHandoffToM11(legacy);
      expect(result.valid).toBe(true);
    });
  });
});
