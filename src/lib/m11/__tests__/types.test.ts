import {
  CANDIDATE_TERMINAL_STATES,
  M11_LIMITS,
  canonicalStringify,
  getAllowedCandidateTransitions,
  isTerminalCandidateState,
  isValidCandidateTransition,
  m11Fail,
  m11Hash,
  m11Ok,
} from "@/lib/m11";

describe("M11 types — candidate state machine", () => {
  it("allows every documented forward transition", () => {
    const valid: Array<[string, string]> = [
      ["DRAFT", "EVALUATED"],
      ["DRAFT", "EVALUATION_FAILED"],
      ["EVALUATED", "STAGED"],
      ["EVALUATED", "REJECTED"],
      ["STAGED", "TESTED"],
      ["STAGED", "TEST_FAILED"],
      ["TESTED", "SECURITY_APPROVED"],
      ["TESTED", "SECURITY_REJECTED"],
      ["SECURITY_APPROVED", "REVIEW_APPROVED"],
      ["SECURITY_APPROVED", "REVIEW_REJECTED"],
      ["REVIEW_APPROVED", "AWAITING_APPROVAL"],
      ["AWAITING_APPROVAL", "APPROVED"],
      ["AWAITING_APPROVAL", "APPROVAL_DENIED"],
      ["APPROVED", "ACTIVATING"],
      ["APPROVED", "SUPERSEDED"],
      ["ACTIVATING", "ACTIVE"],
      ["ACTIVATING", "ACTIVATION_FAILED"],
      ["ACTIVE", "ROLLED_BACK"],
      ["ACTIVE", "SUPERSEDED"],
    ];
    for (const [from, to] of valid) {
      expect(isValidCandidateTransition(from as never, to as never)).toBe(true);
    }
  });

  it("rejects invalid transitions", () => {
    const invalid: Array<[string, string]> = [
      ["DRAFT", "ACTIVE"],
      ["DRAFT", "APPROVED"],
      ["EVALUATED", "TESTED"],
      ["STAGED", "SECURITY_APPROVED"],
      ["APPROVED", "ACTIVE"],
      ["ACTIVE", "APPROVED"],
      ["ROLLED_BACK", "ACTIVE"],
    ];
    for (const [from, to] of invalid) {
      expect(isValidCandidateTransition(from as never, to as never)).toBe(false);
    }
  });

  it("marks every terminal state as terminal and has no outgoing edges", () => {
    expect(CANDIDATE_TERMINAL_STATES).toHaveLength(8);
    for (const state of CANDIDATE_TERMINAL_STATES) {
      expect(isTerminalCandidateState(state)).toBe(true);
      expect(getAllowedCandidateTransitions(state)).toEqual([]);
    }
  });
});

describe("M11 types — helpers", () => {
  it("builds ok/fail results", () => {
    expect(m11Ok(1)).toEqual({ ok: true, data: 1 });
    expect(m11Fail("NOT_FOUND", "missing")).toEqual({
      ok: false,
      error: { code: "NOT_FOUND", message: "missing" },
    });
  });

  it("canonicalizes objects independent of key order", () => {
    expect(canonicalStringify({ b: 2, a: 1 })).toBe(canonicalStringify({ a: 1, b: 2 }));
    expect(canonicalStringify({ a: [3, { d: 4, c: 5 }] })).toBe(
      '{"a":[3,{"c":5,"d":4}]}'
    );
  });

  it("hashes deterministically", () => {
    expect(m11Hash("abc")).toBe(m11Hash("abc"));
    expect(m11Hash("abc")).not.toBe(m11Hash("abd"));
    expect(m11Hash("abc")).toHaveLength(64);
  });

  it("exposes the documented hard limits", () => {
    expect(M11_LIMITS.MAX_CANDIDATES_PER_SESSION).toBe(10);
    expect(M11_LIMITS.MAX_CHANGES_PER_CANDIDATE).toBe(50);
    expect(M11_LIMITS.MAX_CHANGE_BYTES).toBe(200_000);
    expect(M11_LIMITS.MAX_TESTS_PER_CANDIDATE).toBe(100);
    expect(M11_LIMITS.MAX_FAILURES_BEFORE_ROLLBACK).toBe(3);
    expect(M11_LIMITS.MAX_AUDIT_RECORDS).toBe(10_000);
    expect(M11_LIMITS.MAX_REVIEW_FINDINGS).toBe(100);
  });
});
