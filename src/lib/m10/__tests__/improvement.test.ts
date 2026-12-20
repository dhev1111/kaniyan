/**
 * M10.1 — Improvement proposal state machine tests.
 */

import {
  ImprovementStatus,
  TerminalImprovementStatus,
  isValidImprovementTransition,
  getAllowedImprovementTransitions,
  isTerminalImprovementStatus,
  validateImprovementTransition,
  createImprovementProposal,
  requestHumanApproval,
  approveImprovementProposal,
  rejectImprovementProposal,
  validateImprovementProposal,
  canHandoffToM11,
  RiskLevel,
  M11_BOUNDARY,
  ImplementationStep,
  ApprovalRequirement,
  RollbackPlan,
  RiskAssessment,
} from "@/lib/m10/improvement";
import { EvidenceRef, EvidenceId } from "@/lib/m10/evidence";

describe("M10.1 — Improvement Proposal State Machine", () => {
  const mockEvidenceRefs: readonly EvidenceRef[] = [{
    refId: "ev-1" as EvidenceId,
    type: "LOG",
    location: "test.log",
    timestamp: new Date().toISOString(),
    integrityHash: "abc123",
    sizeBytes: 100,
  }];

  const createTestProposal = (overrides: Partial<{
    status: ImprovementStatus;
    evidence: readonly EvidenceRef[];
    affectedComponents: readonly string[];
    implementationPlan: readonly ImplementationStep[];
    requiredApprovals: readonly ApprovalRequirement[];
    rollbackPlan: RollbackPlan;
    riskAssessment: RiskAssessment;
    createdBy: string;
    correlationId: string;
  }> = {}) => {
    const baseProposal = createImprovementProposal(
      "prop-1",
      "Test Proposal",
      "Test description",
      overrides.evidence ?? mockEvidenceRefs,
      overrides.affectedComponents ?? ["component-1"],
      {
        affectedComponents: ["component-1"],
        expectedImprovement: "Improve reliability",
        riskLevel: "LOW" as RiskLevel,
        estimatedEffort: "LOW",
        breakingChanges: false,
      },
      overrides.riskAssessment ?? {
        securityImpact: "NONE",
        policyImpact: "NONE",
        rollbackComplexity: "SIMPLE",
        regressionRisk: 0.1,
      },
      overrides.implementationPlan ?? [{
        stepId: "step-1",
        description: "Add retry logic",
        type: "CODE_CHANGE",
        target: "recovery.ts",
        validation: "Evaluation passes",
      }],
      overrides.requiredApprovals ?? [{
        role: "USER",
        required: true,
        reason: "User approval required",
      }],
      overrides.rollbackPlan ?? {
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
      },
      overrides.createdBy ?? "agent-1",
      overrides.correlationId ?? "corr-1"
    );

    // Apply status override if provided (for testing transitions)
    if (overrides.status && overrides.status !== "PROPOSAL_CREATED") {
      return { ...baseProposal, status: overrides.status };
    }
    return baseProposal;
  };

  describe("valid transitions", () => {
    it("allows EVALUATING → IMPROVEMENT_DETECTED", () => {
      expect(isValidImprovementTransition("EVALUATING", "IMPROVEMENT_DETECTED")).toBe(true);
    });

    it("allows IMPROVEMENT_DETECTED → PROPOSAL_CREATED", () => {
      expect(isValidImprovementTransition("IMPROVEMENT_DETECTED", "PROPOSAL_CREATED")).toBe(true);
    });

    it("allows PROPOSAL_CREATED → HUMAN_APPROVAL", () => {
      expect(isValidImprovementTransition("PROPOSAL_CREATED", "HUMAN_APPROVAL")).toBe(true);
    });

    it("allows HUMAN_APPROVAL → APPROVED", () => {
      expect(isValidImprovementTransition("HUMAN_APPROVAL", "APPROVED")).toBe(true);
    });

    it("allows HUMAN_APPROVAL → REJECTED", () => {
      expect(isValidImprovementTransition("HUMAN_APPROVAL", "REJECTED")).toBe(true);
    });
  });

  describe("invalid transitions", () => {
    it("rejects EVALUATING → PROPOSAL_CREATED (skipping IMPROVEMENT_DETECTED)", () => {
      expect(isValidImprovementTransition("EVALUATING", "PROPOSAL_CREATED")).toBe(false);
    });

    it("rejects IMPROVEMENT_DETECTED → HUMAN_APPROVAL (skipping PROPOSAL_CREATED)", () => {
      expect(isValidImprovementTransition("IMPROVEMENT_DETECTED", "HUMAN_APPROVAL")).toBe(false);
    });

    it("rejects PROPOSAL_CREATED → APPROVED (skipping HUMAN_APPROVAL)", () => {
      expect(isValidImprovementTransition("PROPOSAL_CREATED", "APPROVED")).toBe(false);
    });

    it("rejects PROPOSAL_CREATED → REJECTED (skipping HUMAN_APPROVAL)", () => {
      expect(isValidImprovementTransition("PROPOSAL_CREATED", "REJECTED")).toBe(false);
    });

    it("rejects APPROVED → any state", () => {
      expect(isValidImprovementTransition("APPROVED", "EVALUATING")).toBe(false);
      expect(isValidImprovementTransition("APPROVED", "HUMAN_APPROVAL")).toBe(false);
    });

    it("rejects REJECTED → any state", () => {
      expect(isValidImprovementTransition("REJECTED", "EVALUATING")).toBe(false);
      expect(isValidImprovementTransition("REJECTED", "HUMAN_APPROVAL")).toBe(false);
    });
  });

  describe("terminal states", () => {
    it("identifies APPROVED as terminal", () => {
      expect(isTerminalImprovementStatus("APPROVED")).toBe(true);
    });

    it("identifies REJECTED as terminal", () => {
      expect(isTerminalImprovementStatus("REJECTED")).toBe(true);
    });

    it("identifies EVALUATING as non-terminal", () => {
      expect(isTerminalImprovementStatus("EVALUATING")).toBe(false);
    });

    it("identifies IMPROVEMENT_DETECTED as non-terminal", () => {
      expect(isTerminalImprovementStatus("IMPROVEMENT_DETECTED")).toBe(false);
    });

    it("identifies PROPOSAL_CREATED as non-terminal", () => {
      expect(isTerminalImprovementStatus("PROPOSAL_CREATED")).toBe(false);
    });

    it("identifies HUMAN_APPROVAL as non-terminal", () => {
      expect(isTerminalImprovementStatus("HUMAN_APPROVAL")).toBe(false);
    });
  });

  describe("transition validation", () => {
    it("returns valid for allowed transitions", () => {
      const result = validateImprovementTransition("EVALUATING", "IMPROVEMENT_DETECTED");
      expect(result.valid).toBe(true);
      expect(result.issues).toHaveLength(0);
    });

    it("returns invalid with issue for disallowed transitions", () => {
      const result = validateImprovementTransition("EVALUATING", "APPROVED");
      expect(result.valid).toBe(false);
      expect(result.issues).toHaveLength(1);
      expect(result.issues[0].path).toBe("status");
      expect(result.issues[0].message).toContain("Invalid improvement transition");
    });
  });

  describe("allowed transitions query", () => {
    it("returns correct allowed transitions from EVALUATING", () => {
      const allowed = getAllowedImprovementTransitions("EVALUATING");
      expect(allowed).toEqual(["IMPROVEMENT_DETECTED"]);
    });

    it("returns correct allowed transitions from HUMAN_APPROVAL", () => {
      const allowed = getAllowedImprovementTransitions("HUMAN_APPROVAL");
      expect(allowed).toEqual(["APPROVED", "REJECTED"]);
    });

    it("returns empty array for terminal states", () => {
      expect(getAllowedImprovementTransitions("APPROVED")).toEqual([]);
      expect(getAllowedImprovementTransitions("REJECTED")).toEqual([]);
    });
  });

  describe("proposal creation and transitions", () => {
    it("creates proposal in PROPOSAL_CREATED state", () => {
      const proposal = createTestProposal();
      expect(proposal.proposalId).toBe("prop-1");
      expect(proposal.status).toBe("PROPOSAL_CREATED");
      expect(proposal.provenance.source).toBe("improvement");
      expect(proposal.provenance.version).toBe("1.0");
    });

    it("transitions to HUMAN_APPROVAL", () => {
      // Pin updatedAt to a fixed past instant: asserting a refresh against two
      // adjacent wall-clock reads is nondeterministic (same-millisecond
      // collisions), so the refresh is verified against a known value instead.
      const proposal = { ...createTestProposal(), updatedAt: "2020-01-01T00:00:00.000Z" };
      const updated = requestHumanApproval(proposal);
      expect(updated.status).toBe("HUMAN_APPROVAL");
      expect(updated.updatedAt).not.toBe(proposal.updatedAt);
    });

    it("approves proposal", () => {
      const proposal = createTestProposal({ status: "HUMAN_APPROVAL" });
      const approved = approveImprovementProposal(proposal, "user-1");
      expect(approved.status).toBe("APPROVED");
      expect(approved.approvedAt).toBeDefined();
      expect(approved.approvedBy).toBe("user-1");
    });

    it("rejects proposal", () => {
      const proposal = createTestProposal({ status: "HUMAN_APPROVAL" });
      const rejected = rejectImprovementProposal(proposal, "user-1", "Not needed");
      expect(rejected.status).toBe("REJECTED");
      expect(rejected.rejectedAt).toBeDefined();
      expect(rejected.rejectedBy).toBe("user-1");
      expect(rejected.rejectionReason).toBe("Not needed");
    });

    it("throws on invalid transition to HUMAN_APPROVAL", () => {
      const proposal = createTestProposal(); // status is PROPOSAL_CREATED
      expect(() => requestHumanApproval(proposal)).not.toThrow();

      // Try to request again from PROPOSAL_CREATED - should throw
      const alreadyRequested = requestHumanApproval(proposal);
      expect(() => requestHumanApproval(alreadyRequested)).toThrow();
    });

    it("throws on approve from invalid state", () => {
      const proposal = createTestProposal(); // PROPOSAL_CREATED
      expect(() => approveImprovementProposal(proposal, "user-1")).toThrow();
    });

    it("throws on reject from invalid state", () => {
      const proposal = createTestProposal(); // PROPOSAL_CREATED
      expect(() => rejectImprovementProposal(proposal, "user-1", "reason")).toThrow();
    });
  });

  describe("proposal validation", () => {
    it("validates valid proposal", () => {
      const proposal = createTestProposal();
      const result = validateImprovementProposal(proposal);
      expect(result.valid).toBe(true);
      expect(result.issues).toHaveLength(0);
    });

    it("rejects missing proposalId", () => {
      const proposal = createTestProposal();
      const invalid = { ...proposal, proposalId: "" };
      const result = validateImprovementProposal(invalid);
      expect(result.valid).toBe(false);
      expect(result.issues.some(i => i.path === "proposalId")).toBe(true);
    });

    it("rejects empty title", () => {
      const proposal = createTestProposal();
      const invalid = { ...proposal, title: "" };
      const result = validateImprovementProposal(invalid);
      expect(result.valid).toBe(false);
      expect(result.issues.some(i => i.path === "title")).toBe(true);
    });

    it("rejects empty description", () => {
      const proposal = createTestProposal();
      const invalid = { ...proposal, description: "" };
      const result = validateImprovementProposal(invalid);
      expect(result.valid).toBe(false);
      expect(result.issues.some(i => i.path === "description")).toBe(true);
    });

    it("rejects empty evidence", () => {
      const proposal = createTestProposal({ evidence: [] });
      const result = validateImprovementProposal(proposal);
      expect(result.valid).toBe(false);
      expect(result.issues.some(i => i.path === "evidence")).toBe(true);
    });

    it("rejects empty affectedComponents", () => {
      const proposal = createTestProposal({ affectedComponents: [] });
      const result = validateImprovementProposal(proposal);
      expect(result.valid).toBe(false);
      expect(result.issues.some(i => i.path === "affectedComponents")).toBe(true);
    });

    it("rejects empty implementationPlan", () => {
      const proposal = createTestProposal({ implementationPlan: [] });
      const result = validateImprovementProposal(proposal);
      expect(result.valid).toBe(false);
      expect(result.issues.some(i => i.path === "implementationPlan")).toBe(true);
    });

    it("rejects empty requiredApprovals", () => {
      const proposal = createTestProposal({ requiredApprovals: [] });
      const result = validateImprovementProposal(proposal);
      expect(result.valid).toBe(false);
      expect(result.issues.some(i => i.path === "requiredApprovals")).toBe(true);
    });

    it("rejects missing rollbackPlan", () => {
      const proposal = createTestProposal();
      // Intentionally-invalid fixture: null rollbackPlan exercises the
      // validator's missing-plan path (unknown-cast documents intent).
      const invalid = { ...proposal, rollbackPlan: null as unknown as RollbackPlan };
      const result = validateImprovementProposal(invalid);
      expect(result.valid).toBe(false);
      expect(result.issues.some(i => i.path === "rollbackPlan")).toBe(true);
    });

    it("rejects missing createdBy", () => {
      const proposal = createTestProposal({ createdBy: "" });
      const result = validateImprovementProposal(proposal);
      expect(result.valid).toBe(false);
      expect(result.issues.some(i => i.path === "createdBy")).toBe(true);
    });

    it("rejects missing correlationId", () => {
      const proposal = createTestProposal({ correlationId: "" });
      const result = validateImprovementProposal(proposal);
      expect(result.valid).toBe(false);
      expect(result.issues.some(i => i.path === "correlationId")).toBe(true);
    });

    it("requires USER approval for security-impacting proposals", () => {
      const proposal = createTestProposal({
        riskAssessment: {
          securityImpact: "HIGH",
          policyImpact: "NONE",
          rollbackComplexity: "SIMPLE",
          regressionRisk: 0.1,
        },
        requiredApprovals: [{
          role: "SECURITY_ENGINEER",
          required: true,
          reason: "Security review",
        }],
      });
      const result = validateImprovementProposal(proposal);
      expect(result.valid).toBe(false);
      expect(result.issues.some(i => i.message.includes("USER approval"))).toBe(true);
    });

    it("allows USER approval for security-impacting proposals", () => {
      const proposal = createTestProposal({
        riskAssessment: {
          securityImpact: "HIGH",
          policyImpact: "NONE",
          rollbackComplexity: "SIMPLE",
          regressionRisk: 0.1,
        },
        requiredApprovals: [{
          role: "USER",
          required: true,
          reason: "User approval required",
        }],
      });
      const result = validateImprovementProposal(proposal);
      expect(result.valid).toBe(true);
    });

    it("rejects empty rollback plan steps", () => {
      const proposal = createTestProposal({
        rollbackPlan: {
          steps: [],
          checkpointRef: "checkpoint-1",
          estimatedDurationMs: 10000,
          verification: "Check",
        },
      });
      const result = validateImprovementProposal(proposal);
      expect(result.valid).toBe(false);
      expect(result.issues.some(i => i.path === "rollbackPlan.steps")).toBe(true);
    });
  });

  describe("M11 handoff validation", () => {
    it("allows handoff for APPROVED proposal", () => {
      const proposal = createTestProposal({ status: "HUMAN_APPROVAL" });
      const approved = approveImprovementProposal(proposal, "user-1");
      const result = canHandoffToM11(approved);
      expect(result.valid).toBe(true);
    });

    it("rejects handoff for non-APPROVED proposal", () => {
      const proposal = createTestProposal(); // PROPOSAL_CREATED
      const result = canHandoffToM11(proposal);
      expect(result.valid).toBe(false);
      expect(result.issues.some(i => i.path === "status")).toBe(true);
    });

    it("rejects handoff for proposal with validation issues", () => {
      const proposal = createTestProposal({ status: "HUMAN_APPROVAL", evidence: [] });
      const approved = approveImprovementProposal(proposal, "user-1");
      const result = canHandoffToM11(approved);
      expect(result.valid).toBe(false);
      expect(result.issues.some(i => i.path === "evidence")).toBe(true);
    });

    it("rejects handoff when required approvals not satisfied", () => {
      const proposal = createTestProposal({
        status: "HUMAN_APPROVAL",
        requiredApprovals: [
          { role: "USER", required: true, reason: "Required" },
          { role: "SECURITY_ENGINEER", required: true, reason: "Required" },
        ],
      });
      // Only one approval recorded
      const approved = approveImprovementProposal(proposal, "user-1");
      const result = canHandoffToM11(approved);
      expect(result.valid).toBe(false);
      expect(result.issues.some(i => i.path === "approvals")).toBe(true);
    });
  });

  describe("M11 boundary constants", () => {
    it("defines PROPOSAL_IS_ARTIFACT_ONLY", () => {
      expect(M11_BOUNDARY.PROPOSAL_IS_ARTIFACT_ONLY).toBe(true);
    });

    it("defines AUTHORITY_BOUNDARY", () => {
      expect(M11_BOUNDARY.AUTHORITY_BOUNDARY).toBe("M10_PROPOSES_HUMAN_APPROVES_M11_IMPLEMENTS");
    });

    it("defines NO_SOURCE_MODIFICATION", () => {
      expect(M11_BOUNDARY.NO_SOURCE_MODIFICATION).toBe(true);
    });
  });
});