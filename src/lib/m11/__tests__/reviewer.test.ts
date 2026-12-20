import { reviewCandidate } from "@/lib/m11";
import type { EvaluationReport, ImprovementCandidate, SecurityReport, TestReport } from "@/lib/m11";
import { REVIEWER, makeCandidate } from "./fixtures";

const NOW = new Date().toISOString();

function evaluation(overrides: Partial<EvaluationReport> = {}): EvaluationReport {
  return {
    status: "SUCCESS",
    confidence: 0.8,
    coverage: 1,
    evaluationId: "eval-1",
    criteriaResults: [{ criterionId: "c1", met: true, score: 1 }],
    evidenceRefs: [],
    evaluatedAt: NOW,
    ...overrides,
  };
}

function tests(overrides: Partial<TestReport> = {}): TestReport {
  return { passed: true, total: 1, failed: 0, results: [], ranAt: NOW, ...overrides };
}

function security(overrides: Partial<SecurityReport> = {}): SecurityReport {
  return { valid: true, findings: [], checkedAt: NOW, ...overrides };
}

function review(
  candidate: ImprovementCandidate = makeCandidate(),
  overrides: Partial<Parameters<typeof reviewCandidate>[0]> = {}
) {
  return reviewCandidate({
    candidate,
    evaluation: evaluation(),
    testReport: tests(),
    securityReport: security(),
    reviewer: REVIEWER,
    ...overrides,
  });
}

describe("M11 reviewer — independence and gates", () => {
  it("approves when every gate is satisfied and the reviewer is independent", () => {
    const report = review();
    expect(report.decision).toBe("APPROVED");
    expect(report.findings).toHaveLength(0);
  });

  it("rejects a reviewer that is the candidate creator", () => {
    const candidate = makeCandidate();
    const report = review(candidate, { reviewer: candidate.createdBy });
    expect(report.decision).toBe("REJECTED");
    expect(report.findings.some((f) => f.code === "REVIEWER_NOT_INDEPENDENT")).toBe(true);
  });

  it("rejects when evaluation is not SUCCESS", () => {
    const report = review(makeCandidate(), { evaluation: evaluation({ status: "DEGRADED" }) });
    expect(report.decision).toBe("REJECTED");
    expect(report.findings.some((f) => f.code === "EVALUATION_NOT_SUCCESS")).toBe(true);
  });

  it("rejects when tests failed", () => {
    const report = review(makeCandidate(), { testReport: tests({ passed: false, failed: 1 }) });
    expect(report.decision).toBe("REJECTED");
    expect(report.findings.some((f) => f.code === "TESTS_FAILED")).toBe(true);
  });

  it("rejects when security validation failed", () => {
    const report = review(makeCandidate(), { securityReport: security({ valid: false }) });
    expect(report.decision).toBe("REJECTED");
    expect(report.findings.some((f) => f.code === "SECURITY_INVALID")).toBe(true);
  });

  it("rejects when the user role is missing", () => {
    const candidate: ImprovementCandidate = { ...makeCandidate(), requiredApprovals: ["security_engineer"] };
    const report = review(candidate);
    expect(report.decision).toBe("REJECTED");
    expect(report.findings.some((f) => f.code === "MISSING_USER_ROLE")).toBe(true);
  });
});
