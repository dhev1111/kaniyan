/**
 * M10.1 — Recovery state machine tests.
 */

import {
  RecoveryStatus,
  TerminalRecoveryStatus,
  isValidRecoveryTransition,
  getAllowedRecoveryTransitions,
  isTerminalRecoveryStatus,
  validateRecoveryTransition,
  createRecoveryPlan,
  validateRecoveryPlan,
  RecoveryStrategy,
  RiskLevel,
  Reversibility,
  RecoveryStep,
  VerificationCriteria,
} from "@/lib/m10/recovery";

describe("M10.1 — Recovery State Machine", () => {
  describe("valid transitions", () => {
    it("allows FAILURE_DETECTED → DIAGNOSING", () => {
      expect(isValidRecoveryTransition("FAILURE_DETECTED", "DIAGNOSING")).toBe(true);
    });

    it("allows DIAGNOSING → RECOVERY_PLANNED", () => {
      expect(isValidRecoveryTransition("DIAGNOSING", "RECOVERY_PLANNED")).toBe(true);
    });

    it("allows RECOVERY_PLANNED → AUTHORIZATION", () => {
      expect(isValidRecoveryTransition("RECOVERY_PLANNED", "AUTHORIZATION")).toBe(true);
    });

    it("allows AUTHORIZATION → EXECUTING", () => {
      expect(isValidRecoveryTransition("AUTHORIZATION", "EXECUTING")).toBe(true);
    });

    it("allows AUTHORIZATION → ESCALATED", () => {
      expect(isValidRecoveryTransition("AUTHORIZATION", "ESCALATED")).toBe(true);
    });

    it("allows EXECUTING → VERIFYING", () => {
      expect(isValidRecoveryTransition("EXECUTING", "VERIFYING")).toBe(true);
    });

    it("allows EXECUTING → FAILED", () => {
      expect(isValidRecoveryTransition("EXECUTING", "FAILED")).toBe(true);
    });

    it("allows EXECUTING → ESCALATED", () => {
      expect(isValidRecoveryTransition("EXECUTING", "ESCALATED")).toBe(true);
    });

    it("allows VERIFYING → RECOVERED", () => {
      expect(isValidRecoveryTransition("VERIFYING", "RECOVERED")).toBe(true);
    });

    it("allows VERIFYING → EXECUTING (retry)", () => {
      expect(isValidRecoveryTransition("VERIFYING", "EXECUTING")).toBe(true);
    });

    it("allows VERIFYING → FAILED", () => {
      expect(isValidRecoveryTransition("VERIFYING", "FAILED")).toBe(true);
    });

    it("allows VERIFYING → ESCALATED", () => {
      expect(isValidRecoveryTransition("VERIFYING", "ESCALATED")).toBe(true);
    });

    it("allows FAILED → ESCALATED", () => {
      expect(isValidRecoveryTransition("FAILED", "ESCALATED")).toBe(true);
    });
  });

  describe("invalid transitions", () => {
    it("rejects FAILURE_DETECTED → RECOVERY_PLANNED (skipping DIAGNOSING)", () => {
      expect(isValidRecoveryTransition("FAILURE_DETECTED", "RECOVERY_PLANNED")).toBe(false);
    });

    it("rejects DIAGNOSING → AUTHORIZATION (skipping RECOVERY_PLANNED)", () => {
      expect(isValidRecoveryTransition("DIAGNOSING", "AUTHORIZATION")).toBe(false);
    });

    it("rejects RECOVERY_PLANNED → EXECUTING (skipping AUTHORIZATION)", () => {
      expect(isValidRecoveryTransition("RECOVERY_PLANNED", "EXECUTING")).toBe(false);
    });

    it("rejects skipping VERIFYING", () => {
      expect(isValidRecoveryTransition("EXECUTING", "RECOVERED")).toBe(false);
    });

    it("rejects RECOVERED → any state", () => {
      expect(isValidRecoveryTransition("RECOVERED", "EXECUTING")).toBe(false);
      expect(isValidRecoveryTransition("RECOVERED", "FAILURE_DETECTED")).toBe(false);
    });

    it("rejects ESCALATED → any state", () => {
      expect(isValidRecoveryTransition("ESCALATED", "RECOVERED")).toBe(false);
      expect(isValidRecoveryTransition("ESCALATED", "FAILURE_DETECTED")).toBe(false);
    });
  });

  describe("terminal states", () => {
    it("identifies RECOVERED as terminal", () => {
      expect(isTerminalRecoveryStatus("RECOVERED")).toBe(true);
    });

    it("identifies FAILED as terminal", () => {
      expect(isTerminalRecoveryStatus("FAILED")).toBe(true);
    });

    it("identifies ESCALATED as terminal", () => {
      expect(isTerminalRecoveryStatus("ESCALATED")).toBe(true);
    });

    it("identifies FAILURE_DETECTED as non-terminal", () => {
      expect(isTerminalRecoveryStatus("FAILURE_DETECTED")).toBe(false);
    });

    it("identifies DIAGNOSING as non-terminal", () => {
      expect(isTerminalRecoveryStatus("DIAGNOSING")).toBe(false);
    });

    it("identifies RECOVERY_PLANNED as non-terminal", () => {
      expect(isTerminalRecoveryStatus("RECOVERY_PLANNED")).toBe(false);
    });

    it("identifies AUTHORIZATION as non-terminal", () => {
      expect(isTerminalRecoveryStatus("AUTHORIZATION")).toBe(false);
    });

    it("identifies EXECUTING as non-terminal", () => {
      expect(isTerminalRecoveryStatus("EXECUTING")).toBe(false);
    });

    it("identifies VERIFYING as non-terminal", () => {
      expect(isTerminalRecoveryStatus("VERIFYING")).toBe(false);
    });
  });

  describe("transition validation", () => {
    it("returns valid for allowed transitions", () => {
      const result = validateRecoveryTransition("FAILURE_DETECTED", "DIAGNOSING");
      expect(result.valid).toBe(true);
      expect(result.issues).toHaveLength(0);
    });

    it("returns invalid with issue for disallowed transitions", () => {
      const result = validateRecoveryTransition("FAILURE_DETECTED", "RECOVERED");
      expect(result.valid).toBe(false);
      expect(result.issues).toHaveLength(1);
      expect(result.issues[0].path).toBe("status");
      expect(result.issues[0].message).toContain("Invalid recovery transition");
    });
  });

  describe("allowed transitions query", () => {
    it("returns correct allowed transitions from FAILURE_DETECTED", () => {
      const allowed = getAllowedRecoveryTransitions("FAILURE_DETECTED");
      expect(allowed).toEqual(["DIAGNOSING"]);
    });

    it("returns correct allowed transitions from EXECUTING", () => {
      const allowed = getAllowedRecoveryTransitions("EXECUTING");
      expect(allowed).toEqual(["VERIFYING", "FAILED", "ESCALATED"]);
    });

    it("returns empty array for terminal states", () => {
      expect(getAllowedRecoveryTransitions("RECOVERED")).toEqual([]);
      expect(getAllowedRecoveryTransitions("ESCALATED")).toEqual([]);
    });

    it("returns ESCALATED for FAILED (non-terminal, can escalate)", () => {
      expect(getAllowedRecoveryTransitions("FAILED")).toEqual(["ESCALATED"]);
    });
  });

  describe("plan creation and validation", () => {
    const createTestPlan = (overrides: Partial<{
      strategy: RecoveryStrategy;
      steps: RecoveryStep[];
      requiredPermissions: string[];
      risk: RiskLevel;
      reversibility: Reversibility;
      checkpointRef: string | null;
    }> = {}) => {
      const defaultSteps: RecoveryStep[] = [{
        stepId: "step-1",
        strategy: "RETRY_WITH_BACKOFF",
        description: "Retry with backoff",
        requiredPermissions: ["m10:recovery:execute"],
        risk: "LOW",
        verification: {
          type: "EVALUATION",
          expectedResult: { status: "SUCCESS" },
          timeoutMs: 5000,
        },
        onFailure: "CONTINUE",
        maxAttempts: 2,
        timeoutMs: 30000,
      }];

      return createRecoveryPlan(
        "plan-1",
        "fail-1",
        "obj-1",
        overrides.strategy ?? "RETRY_WITH_BACKOFF",
        overrides.steps ?? defaultSteps,
        overrides.requiredPermissions ?? ["m10:recovery:execute"],
        overrides.risk ?? "LOW",
        overrides.reversibility ?? "FULL",
        // NB: explicit null must be preserved (?? would swallow it into the
        // default and the checkpoint-required test could never exercise null).
        overrides.checkpointRef !== undefined ? overrides.checkpointRef : "checkpoint-1",
        { expected: "recovery" }
      );
    };

    it("creates valid recovery plan with defaults", () => {
      const plan = createTestPlan();
      expect(plan.planId).toBe("plan-1");
      expect(plan.maxAttempts).toBe(3);
      expect(plan.resourceLimits.maxDurationMs).toBe(300_000);
      expect(plan.escalationConditions).toHaveLength(3);
    });

    it("validates valid plan", () => {
      const plan = createTestPlan();
      const result = validateRecoveryPlan(plan);
      expect(result.valid).toBe(true);
      expect(result.issues).toHaveLength(0);
    });

    it("rejects plan with missing planId", () => {
      const plan = createTestPlan();
      const invalidPlan = { ...plan, planId: "" };
      const result = validateRecoveryPlan(invalidPlan);
      expect(result.valid).toBe(false);
      expect(result.issues.some(i => i.path === "planId")).toBe(true);
    });

    it("rejects plan with missing failureId", () => {
      const plan = createTestPlan();
      const invalidPlan = { ...plan, failureId: "" };
      const result = validateRecoveryPlan(invalidPlan);
      expect(result.valid).toBe(false);
      expect(result.issues.some(i => i.path === "failureId")).toBe(true);
    });

    it("rejects plan with empty steps", () => {
      const plan = createTestPlan({ steps: [] });
      const result = validateRecoveryPlan(plan);
      expect(result.valid).toBe(false);
      expect(result.issues.some(i => i.path === "steps")).toBe(true);
    });

    it("rejects IRREVERSIBLE plan without explicit human approval", () => {
      const plan = createTestPlan({ reversibility: "IRREVERSIBLE" });
      const result = validateRecoveryPlan(plan);
      expect(result.valid).toBe(false);
      expect(result.issues.some(i => i.path === "reversibility")).toBe(true);
    });

    it("rejects plan without checkpoint for reversible strategy", () => {
      const plan = createTestPlan({ strategy: "ROLLBACK_TO_CHECKPOINT", checkpointRef: null });
      const result = validateRecoveryPlan(plan);
      expect(result.valid).toBe(false);
      expect(result.issues.some(i => i.path === "checkpointRef")).toBe(true);
    });

    it("allows plan without checkpoint for ESCALATE_TO_HUMAN", () => {
      const plan = createTestPlan({ strategy: "ESCALATE_TO_HUMAN", checkpointRef: null });
      const result = validateRecoveryPlan(plan);
      expect(result.valid).toBe(true);
    });

    it("validates step requirements", () => {
      const plan = createTestPlan({
        steps: [{
          stepId: "",
          strategy: "RETRY_WITH_BACKOFF",
          description: "Test",
          requiredPermissions: [],
          risk: "LOW",
          verification: { type: "EVALUATION", expectedResult: {}, timeoutMs: 5000 },
          onFailure: "CONTINUE",
          maxAttempts: 0,
          timeoutMs: 0,
        }]
      });
      const result = validateRecoveryPlan(plan);
      expect(result.valid).toBe(false);
      expect(result.issues.some(i => i.path === "steps[0].stepId")).toBe(true);
      expect(result.issues.some(i => i.path === "steps[0].requiredPermissions")).toBe(true);
      expect(result.issues.some(i => i.path === "steps[0].maxAttempts")).toBe(true);
      expect(result.issues.some(i => i.path === "steps[0].timeoutMs")).toBe(true);
    });
  });
});