import {
  deriveRequiredRoles,
  generateCandidate,
  isValidCandidateTransition,
  normalizeHandoff,
  transitionCandidate,
} from "@/lib/m11";
import {
  AI_ACTOR,
  DEFAULT_CHANGES,
  HUMAN_USER,
  makeCandidate,
  makeHandoff,
  makeM10Proposal,
} from "./fixtures";

describe("M11 candidate — generation", () => {
  it("generates a DRAFT candidate from an M11 handoff artifact", () => {
    const candidate = makeCandidate();
    expect(candidate.state).toBe("DRAFT");
    expect(candidate.proposalId).toBe("prop-1");
    expect(candidate.history).toEqual([]);
    expect(candidate.contentHash).toHaveLength(64);
    expect(candidate.requiredApprovals).toContain("user");
  });

  it("accepts the field-compatible M10 ImprovementProposal", () => {
    const result = generateCandidate({
      handoff: makeM10Proposal(),
      changes: DEFAULT_CHANGES,
      createdBy: AI_ACTOR,
      correlationId: "corr-m10",
    });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.data.proposalId).toBe("prop-m10");
  });

  it("produces a deterministic content hash", () => {
    const a = makeCandidate();
    const b = makeCandidate();
    expect(a.contentHash).toBe(b.contentHash);
  });

  it("rejects a non-AI creator", () => {
    const result = generateCandidate({
      handoff: makeHandoff(),
      changes: DEFAULT_CHANGES,
      createdBy: HUMAN_USER,
      correlationId: "corr-1",
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("FORBIDDEN");
  });

  it("rejects a non-approved handoff artifact", () => {
    const result = generateCandidate({
      handoff: makeHandoff({ status: "DRAFT" as never }),
      changes: DEFAULT_CHANGES,
      createdBy: AI_ACTOR,
      correlationId: "corr-1",
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("FORBIDDEN");
  });

  it("rejects a proposal that still requires auto approval", () => {
    const result = normalizeHandoff(
      makeHandoff({ requiredApprovals: [{ role: "auto", required: true, reason: "auto" }] })
    );
    expect(result.ok).toBe(false);
  });

  it("rejects an empty change set", () => {
    const result = generateCandidate({
      handoff: makeHandoff(),
      changes: [],
      createdBy: AI_ACTOR,
      correlationId: "corr-1",
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("VALIDATION_FAILED");
  });

  it("rejects duplicate change paths", () => {
    const result = generateCandidate({
      handoff: makeHandoff(),
      changes: [
        { path: "a.ts", operation: "CREATE", content: "1" },
        { path: "a.ts", operation: "UPDATE", content: "2" },
      ],
      createdBy: AI_ACTOR,
      correlationId: "corr-1",
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("CONFLICT");
  });
});

describe("M11 candidate — required roles", () => {
  it("always includes user and preserves non-auto roles", () => {
    const roles = deriveRequiredRoles(
      makeHandoff({
        requiredApprovals: [
          { role: "security_engineer", required: true, reason: "security" },
          { role: "user", required: true, reason: "user" },
          { role: "architect", required: false, reason: "optional" },
          { role: "auto", required: true, reason: "auto" },
        ],
      })
    );
    expect(roles).toContain("security_engineer");
    expect(roles).toContain("user");
    expect(roles).not.toContain("architect");
    expect(roles).not.toContain("auto");
  });
});

describe("M11 candidate — state transitions", () => {
  it("applies a valid transition and records history", () => {
    const candidate = makeCandidate();
    const result = transitionCandidate(candidate, "EVALUATED", { reason: "ok" });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.data.state).toBe("EVALUATED");
      expect(result.data.history).toHaveLength(1);
      expect(result.data.history[0].from).toBe("DRAFT");
    }
  });

  it("rejects an invalid transition", () => {
    const candidate = makeCandidate();
    const result = transitionCandidate(candidate, "ACTIVE");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("INVALID_STATE");
    expect(isValidCandidateTransition("DRAFT", "ACTIVE")).toBe(false);
  });
});
