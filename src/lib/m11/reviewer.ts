/**
 * M11 — Independent reviewer.
 *
 * The reviewer must be independent of the candidate creator and must reject
 * on any failed gate. CRITICAL or HIGH findings prevent approval; the reviewer
 * cannot approve a candidate whose evaluation, tests or security failed.
 */

import {
  EvaluationReport,
  ImprovementCandidate,
  M11Actor,
  M11_LIMITS,
  ReviewFinding,
  ReviewReport,
  SecurityReport,
  TestReport,
} from "./types";

export interface ReviewInput {
  readonly candidate: ImprovementCandidate;
  readonly evaluation: EvaluationReport;
  readonly testReport: TestReport;
  readonly securityReport: SecurityReport;
  readonly reviewer: M11Actor;
}

const BLOCKING_SEVERITIES: readonly ReviewFinding["severity"][] = ["CRITICAL", "HIGH"];

export function reviewCandidate(input: ReviewInput): ReviewReport {
  const findings: ReviewFinding[] = [];

  if (input.reviewer.id === input.candidate.createdBy.id) {
    findings.push({
      code: "REVIEWER_NOT_INDEPENDENT",
      severity: "CRITICAL",
      message: "reviewer must differ from the candidate creator",
    });
  }

  if (input.evaluation.status !== "SUCCESS") {
    findings.push({
      code: "EVALUATION_NOT_SUCCESS",
      severity: "CRITICAL",
      message: `evaluation status is ${input.evaluation.status}`,
    });
  }

  if (!input.testReport.passed) {
    findings.push({
      code: "TESTS_FAILED",
      severity: "CRITICAL",
      message: `${input.testReport.failed} test(s) failed`,
    });
  }

  if (!input.securityReport.valid) {
    findings.push({
      code: "SECURITY_INVALID",
      severity: "CRITICAL",
      message: "security validation reported blocking findings",
    });
  }

  if (!input.candidate.requiredApprovals.includes("user")) {
    findings.push({
      code: "MISSING_USER_ROLE",
      severity: "HIGH",
      message: "candidate must require explicit user approval",
    });
  }

  if (input.candidate.changes.length === 0) {
    findings.push({
      code: "EMPTY_CANDIDATE",
      severity: "HIGH",
      message: "candidate contains no changes",
    });
  }

  const capped = findings.slice(0, M11_LIMITS.MAX_REVIEW_FINDINGS);
  const rejected = capped.some((finding) => BLOCKING_SEVERITIES.includes(finding.severity));

  return {
    decision: rejected ? "REJECTED" : "APPROVED",
    reviewer: input.reviewer,
    findings: capped,
    reviewedAt: new Date().toISOString(),
  };
}
