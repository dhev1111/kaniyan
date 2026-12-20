/**
 * M10.1 — Evaluation types and state machine tests.
 */

import {
  EvaluationStatus,
  TerminalEvaluationStatus,
  isValidEvaluationTransition,
  getAllowedEvaluationTransitions,
  isTerminalEvaluationStatus,
  validateEvaluationTransition,
  createEvaluationRecord,
  validateEvaluationInput,
  computeConfidence,
  determineEvaluationStatus,
  EvaluationInput,
  ExpectedOutcome,
  ObservedOutcome,
  EvaluationMetrics,
} from "@/lib/m10/evaluation";

describe("M10.1 — Evaluation State Machine", () => {
  describe("valid transitions", () => {
    it("allows PENDING → OBSERVING", () => {
      expect(isValidEvaluationTransition("PENDING", "OBSERVING")).toBe(true);
    });

    it("allows OBSERVING → EVALUATING", () => {
      expect(isValidEvaluationTransition("OBSERVING", "EVALUATING")).toBe(true);
    });

    it("allows EVALUATING → SUCCESS", () => {
      expect(isValidEvaluationTransition("EVALUATING", "SUCCESS")).toBe(true);
    });

    it("allows EVALUATING → FAILURE", () => {
      expect(isValidEvaluationTransition("EVALUATING", "FAILURE")).toBe(true);
    });

    it("allows EVALUATING → DEGRADED", () => {
      expect(isValidEvaluationTransition("EVALUATING", "DEGRADED")).toBe(true);
    });

    it("allows EVALUATING → INCONCLUSIVE", () => {
      expect(isValidEvaluationTransition("EVALUATING", "INCONCLUSIVE")).toBe(true);
    });
  });

  describe("invalid transitions", () => {
    it("rejects PENDING → EVALUATING (skipping OBSERVING)", () => {
      expect(isValidEvaluationTransition("PENDING", "EVALUATING")).toBe(false);
    });

    it("rejects PENDING → SUCCESS", () => {
      expect(isValidEvaluationTransition("PENDING", "SUCCESS")).toBe(false);
    });

    it("rejects OBSERVING → SUCCESS (skipping EVALUATING)", () => {
      expect(isValidEvaluationTransition("OBSERVING", "SUCCESS")).toBe(false);
    });

    it("rejects SUCCESS → any state", () => {
      expect(isValidEvaluationTransition("SUCCESS", "PENDING")).toBe(false);
      expect(isValidEvaluationTransition("SUCCESS", "OBSERVING")).toBe(false);
      expect(isValidEvaluationTransition("SUCCESS", "EVALUATING")).toBe(false);
    });

    it("rejects FAILURE → any state", () => {
      expect(isValidEvaluationTransition("FAILURE", "PENDING")).toBe(false);
      expect(isValidEvaluationTransition("FAILURE", "SUCCESS")).toBe(false);
    });

    it("rejects DEGRADED → any state", () => {
      expect(isValidEvaluationTransition("DEGRADED", "SUCCESS")).toBe(false);
    });

    it("rejects INCONCLUSIVE → any state", () => {
      expect(isValidEvaluationTransition("INCONCLUSIVE", "EVALUATING")).toBe(false);
    });
  });

  describe("terminal states", () => {
    it("identifies SUCCESS as terminal", () => {
      expect(isTerminalEvaluationStatus("SUCCESS")).toBe(true);
    });

    it("identifies FAILURE as terminal", () => {
      expect(isTerminalEvaluationStatus("FAILURE")).toBe(true);
    });

    it("identifies DEGRADED as terminal", () => {
      expect(isTerminalEvaluationStatus("DEGRADED")).toBe(true);
    });

    it("identifies INCONCLUSIVE as terminal", () => {
      expect(isTerminalEvaluationStatus("INCONCLUSIVE")).toBe(true);
    });

    it("identifies PENDING as non-terminal", () => {
      expect(isTerminalEvaluationStatus("PENDING")).toBe(false);
    });

    it("identifies OBSERVING as non-terminal", () => {
      expect(isTerminalEvaluationStatus("OBSERVING")).toBe(false);
    });

    it("identifies EVALUATING as non-terminal", () => {
      expect(isTerminalEvaluationStatus("EVALUATING")).toBe(false);
    });
  });

  describe("deterministic status behavior", () => {
    it("returns SUCCESS when confidence >= 0.8 and all criteria met", () => {
      expect(determineEvaluationStatus(0.9, 3, 3)).toBe("SUCCESS");
      expect(determineEvaluationStatus(0.8, 2, 2)).toBe("SUCCESS");
    });

    it("returns INCONCLUSIVE when confidence < 0.5", () => {
      expect(determineEvaluationStatus(0.4, 3, 3)).toBe("INCONCLUSIVE");
      expect(determineEvaluationStatus(0.3, 2, 2)).toBe("INCONCLUSIVE");
    });

    it("returns FAILURE when all criteria failed", () => {
      expect(determineEvaluationStatus(0.6, 0, 3)).toBe("FAILURE");
      expect(determineEvaluationStatus(0.7, 0, 2)).toBe("FAILURE");
    });

    it("returns FAILURE when confidence >= 0.8 but not all criteria met", () => {
      expect(determineEvaluationStatus(0.9, 2, 3)).toBe("FAILURE");
      expect(determineEvaluationStatus(0.8, 1, 2)).toBe("FAILURE");
    });

    it("returns DEGRADED for partial success with confidence 0.5-0.8", () => {
      expect(determineEvaluationStatus(0.7, 2, 3)).toBe("DEGRADED");
      expect(determineEvaluationStatus(0.6, 1, 2)).toBe("DEGRADED");
      expect(determineEvaluationStatus(0.7, 1, 3)).toBe("DEGRADED");
    });

    it("returns DEGRADED when all criteria met but confidence < 0.8", () => {
      expect(determineEvaluationStatus(0.7, 3, 3)).toBe("DEGRADED");
      expect(determineEvaluationStatus(0.6, 2, 2)).toBe("DEGRADED");
    });
  });

  describe("confidence computation", () => {
    it("computes confidence as product of three factors", () => {
      const metrics: EvaluationMetrics = {
        evidenceCompleteness: 0.8,
        criteriaCoverage: 0.9,
        historicalReliability: 0.7,
        metCriteria: 3,
        totalCriteria: 4,
        availableEvidence: 8,
        requiredEvidence: 10,
      };
      expect(computeConfidence(metrics)).toBeCloseTo(0.8 * 0.9 * 0.7);
    });

    it("clamps confidence to [0, 1]", () => {
      const metrics: EvaluationMetrics = {
        evidenceCompleteness: 1.5,
        criteriaCoverage: 1.5,
        historicalReliability: 1.5,
        metCriteria: 3,
        totalCriteria: 3,
        availableEvidence: 10,
        requiredEvidence: 10,
      };
      expect(computeConfidence(metrics)).toBe(1);
    });
  });

  describe("validation", () => {
    it("validates valid evaluation input", () => {
      const input: EvaluationInput = {
        evaluationId: "eval-1",
        objectiveId: "obj-1",
        expectedOutcome: { criteria: [{ type: "EXACT_MATCH", description: "test" }] },
        observedOutcome: { actualOutput: "test" },
        evidenceRefs: [],
        actor: "agent-1",
        correlationId: "corr-1",
        timestamp: new Date().toISOString(),
      };
      const result = validateEvaluationInput(input);
      expect(result.valid).toBe(true);
      expect(result.issues).toHaveLength(0);
    });

    it("rejects missing evaluationId", () => {
      const input = {
        evaluationId: undefined,
        objectiveId: "obj-1",
        expectedOutcome: { criteria: [{ type: "EXACT_MATCH", description: "test" }] },
        observedOutcome: { actualOutput: "test" },
        evidenceRefs: [],
        actor: "agent-1",
        correlationId: "corr-1",
        timestamp: new Date().toISOString(),
      };
      const result = validateEvaluationInput(input as unknown as EvaluationInput);
      expect(result.valid).toBe(false);
      expect(result.issues.some(i => i.path === "evaluationId")).toBe(true);
    });

    it("rejects empty criteria", () => {
      const input: EvaluationInput = {
        evaluationId: "eval-1",
        objectiveId: "obj-1",
        expectedOutcome: { criteria: [] },
        observedOutcome: { actualOutput: "test" },
        evidenceRefs: [],
        actor: "agent-1",
        correlationId: "corr-1",
        timestamp: new Date().toISOString(),
      };
      const result = validateEvaluationInput(input);
      expect(result.valid).toBe(false);
      expect(result.issues.some(i => i.path === "expectedOutcome")).toBe(true);
    });
  });

  describe("transition validation", () => {
    it("returns valid for allowed transitions", () => {
      const result = validateEvaluationTransition("PENDING", "OBSERVING");
      expect(result.valid).toBe(true);
      expect(result.issues).toHaveLength(0);
    });

    it("returns invalid with issue for disallowed transitions", () => {
      const result = validateEvaluationTransition("PENDING", "SUCCESS");
      expect(result.valid).toBe(false);
      expect(result.issues).toHaveLength(1);
      expect(result.issues[0].path).toBe("status");
      expect(result.issues[0].message).toContain("Invalid transition");
    });
  });

  describe("allowed transitions query", () => {
    it("returns correct allowed transitions from PENDING", () => {
      const allowed = getAllowedEvaluationTransitions("PENDING");
      expect(allowed).toEqual(["OBSERVING"]);
    });

    it("returns correct allowed transitions from EVALUATING", () => {
      const allowed = getAllowedEvaluationTransitions("EVALUATING");
      expect(allowed).toEqual(["SUCCESS", "FAILURE", "DEGRADED", "INCONCLUSIVE"]);
    });

    it("returns empty array for terminal states", () => {
      expect(getAllowedEvaluationTransitions("SUCCESS")).toEqual([]);
      expect(getAllowedEvaluationTransitions("FAILURE")).toEqual([]);
    });
  });

  describe("record creation", () => {
    it("creates evaluation record in PENDING state", () => {
      const record = createEvaluationRecord(
        "eval-1",
        "obj-1",
        "task-1",
        { criteria: [{ type: "EXACT_MATCH", description: "test" }] },
        "agent-1",
        "corr-1"
      );
      expect(record.evaluationId).toBe("eval-1");
      expect(record.status).toBe("PENDING");
      expect(record.evidenceRefs).toEqual([]);
      expect(record.provenance.source).toBe("evaluation");
      expect(record.provenance.version).toBe("1.0");
    });
  });
});