import {
  getAllowedProposalTransitions,
  getAllowedVerdictTransitions,
  isTerminalAuthorizationState,
  isTerminalExperimentState,
  isTerminalExperienceState,
  isTerminalKnowledgeState,
  isTerminalProposalState,
  isTerminalVerdictState,
  isTerminalWeaknessState,
  isValidAuthorizationTransition,
  isValidExperienceTransition,
  isValidExperimentTransition,
  isValidKnowledgeTransition,
  isValidProposalTransition,
  isValidVerdictTransition,
  isValidWeaknessTransition,
} from "@/lib/m12";

describe("M12.1 experience state machine", () => {
  it("allows only the documented edges", () => {
    expect(isValidExperienceTransition("RECEIVED", "NORMALIZED")).toBe(true);
    expect(isValidExperienceTransition("NORMALIZED", "PERSISTED")).toBe(true);
    expect(isValidExperienceTransition("PERSISTED", "EXPIRED")).toBe(true);
    expect(isValidExperienceTransition("RECEIVED", "PERSISTED")).toBe(false);
    expect(isValidExperienceTransition("NORMALIZED", "RECEIVED")).toBe(false);
  });

  it("treats rejected, deduped and expired as terminal", () => {
    for (const state of ["REJECTED", "DEDUPED", "EXPIRED"] as const) {
      expect(isTerminalExperienceState(state)).toBe(true);
    }
    expect(isTerminalExperienceState("RECEIVED")).toBe(false);
  });
});

describe("M12.1 knowledge state machine", () => {
  it("requires the hierarchy and never skips a level", () => {
    expect(isValidKnowledgeTransition("OBSERVATION", "LESSON")).toBe(true);
    expect(isValidKnowledgeTransition("LESSON", "HYPOTHESIS")).toBe(true);
    expect(isValidKnowledgeTransition("HYPOTHESIS", "VALIDATED_KNOWLEDGE")).toBe(true);
    expect(isValidKnowledgeTransition("OBSERVATION", "VALIDATED_KNOWLEDGE")).toBe(false);
    expect(isValidKnowledgeTransition("LESSON", "VALIDATED_KNOWLEDGE")).toBe(false);
  });

  it("allows stale/superseded marking after validation only", () => {
    expect(isValidKnowledgeTransition("VALIDATED_KNOWLEDGE", "STALE")).toBe(true);
    expect(isValidKnowledgeTransition("VALIDATED_KNOWLEDGE", "SUPERSEDED")).toBe(true);
    expect(isValidKnowledgeTransition("LESSON", "STALE")).toBe(false);
    expect(isTerminalKnowledgeState("STALE")).toBe(true);
    expect(isTerminalKnowledgeState("SUPERSEDED")).toBe(true);
  });
});

describe("M12.1 weakness state machine", () => {
  it("requires detection, ranking and proposal readiness before addressing", () => {
    expect(isValidWeaknessTransition("DETECTED", "RANKED")).toBe(true);
    expect(isValidWeaknessTransition("RANKED", "PROPOSAL_READY")).toBe(true);
    expect(isValidWeaknessTransition("PROPOSAL_READY", "ADDRESSED")).toBe(true);
    expect(isValidWeaknessTransition("DETECTED", "ADDRESSED")).toBe(false);
    expect(isValidWeaknessTransition("RANKED", "DISMISSED")).toBe(true);
    expect(isTerminalWeaknessState("ADDRESSED")).toBe(true);
    expect(isTerminalWeaknessState("DISMISSED")).toBe(true);
  });
});

describe("M12.1 proposal lifecycle", () => {
  it("walks the documented happy path without skipping", () => {
    const chain = [
      ["DRAFT", "VALIDATED"],
      ["VALIDATED", "EXPERIMENT_READY"],
      ["EXPERIMENT_READY", "EXPERIMENTING"],
      ["EXPERIMENTING", "EVALUATED"],
      ["EVALUATED", "AWAITING_HUMAN"],
      ["AWAITING_HUMAN", "APPROVED"],
      ["APPROVED", "HANDED_OFF"],
      ["HANDED_OFF", "CANDIDATE_PENDING"],
      ["CANDIDATE_PENDING", "CANDIDATE_ACTIVE"],
      ["CANDIDATE_ACTIVE", "VERIFIED"],
    ] as const;
    for (const [from, to] of chain) {
      expect(isValidProposalTransition(from, to)).toBe(true);
    }
  });

  it("blocks jumps to activation or candidate states", () => {
    expect(isValidProposalTransition("DRAFT", "CANDIDATE_ACTIVE")).toBe(false);
    expect(isValidProposalTransition("DRAFT", "EXPERIMENT_READY")).toBe(false);
    expect(isValidProposalTransition("EVALUATED", "APPROVED")).toBe(false);
    expect(isValidProposalTransition("AWAITING_HUMAN", "CANDIDATE_ACTIVE")).toBe(false);
  });

  it("allows negative/inconclusive outcomes from active states only", () => {
    expect(isValidProposalTransition("DRAFT", "REJECTED")).toBe(true);
    expect(isValidProposalTransition("EXPERIMENTING", "INCONCLUSIVE")).toBe(true);
    expect(isValidProposalTransition("APPROVED", "INCONCLUSIVE")).toBe(true);
    expect(isValidProposalTransition("REJECTED", "APPROVED")).toBe(false);
    expect(isValidProposalTransition("INCONCLUSIVE", "DRAFT")).toBe(false);
  });

  it("treats rolled back, rejected and inconclusive as terminal", () => {
    for (const state of ["ROLLED_BACK", "REJECTED", "INCONCLUSIVE"] as const) {
      expect(isTerminalProposalState(state)).toBe(true);
      expect(getAllowedProposalTransitions(state)).toEqual([]);
    }
    // VERIFIED can still be rolled back, so it is not terminal.
    expect(isTerminalProposalState("VERIFIED")).toBe(false);
    expect(isValidProposalTransition("VERIFIED", "ROLLED_BACK")).toBe(true);
    expect(isTerminalProposalState("CANDIDATE_ACTIVE")).toBe(false);
  });
});

describe("M12.1 experiment, verdict and authorization states", () => {
  it("keeps experiment transitions fail-closed", () => {
    expect(isValidExperimentTransition("CREATED", "RUNNING")).toBe(true);
    expect(isValidExperimentTransition("RUNNING", "COMPLETED")).toBe(true);
    expect(isValidExperimentTransition("COMPLETED", "EVALUATED")).toBe(true);
    expect(isValidExperimentTransition("CREATED", "COMPLETED")).toBe(false);
    expect(isValidExperimentTransition("COMPLETED", "RUNNING")).toBe(false);
    expect(isTerminalExperimentState("FAILED")).toBe(true);
    expect(isTerminalExperimentState("ABORTED")).toBe(true);
  });

  it("makes verdicts immutable once decided", () => {
    expect(isValidVerdictTransition("PENDING", "PASS")).toBe(true);
    expect(isValidVerdictTransition("PENDING", "FAIL")).toBe(true);
    expect(isValidVerdictTransition("PENDING", "INCONCLUSIVE")).toBe(true);
    expect(isValidVerdictTransition("PASS", "FAIL")).toBe(false);
    expect(getAllowedVerdictTransitions("PASS")).toEqual([]);
    expect(isTerminalVerdictState("INCONCLUSIVE")).toBe(true);
  });

  it("prevents replay of consumed authorization requests", () => {
    expect(isValidAuthorizationTransition("PENDING", "APPROVED")).toBe(true);
    expect(isValidAuthorizationTransition("APPROVED", "CONSUMED")).toBe(true);
    expect(isValidAuthorizationTransition("CONSUMED", "APPROVED")).toBe(false);
    expect(isValidAuthorizationTransition("EXPIRED", "PENDING")).toBe(false);
    expect(isTerminalAuthorizationState("CONSUMED")).toBe(true);
    expect(isTerminalAuthorizationState("EXPIRED")).toBe(true);
  });
});
