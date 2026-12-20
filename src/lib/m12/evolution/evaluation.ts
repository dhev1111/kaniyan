/**
 * M12.4 — Frozen criteria and independent evaluation.
 *
 * Criteria are frozen before an experiment starts. The evaluator must be a
 * different actor than the proposal author, the experiment must be trusted and
 * bound to the exact proposal/criteria hashes, and verdicts never activate.
 */

import { M12_LIMITS } from "../limits";
import { hashExcluding, m12Hash } from "../serialization";
import { m12Fail, m12Ok } from "../types";
import type {
  ExperimentReference,
  M11Actor,
  M12Result,
} from "../types";
import {
  isIsoTimestamp,
  validateExperimentReference,
  validateM12Actor,
} from "../validation";
import type { MetricComparison } from "../measurement/types";
import { verifyEvolutionProposal } from "./proposal";
import type {
  EvaluationVerdict,
  EvaluationVerdictKind,
  EvolutionProposal,
  FrozenEvaluationCriteria,
} from "./types";

export interface FrozenCriteriaOptions {
  readonly criteriaId?: string;
  readonly createdAt?: string;
}

export interface EvaluateProposalInput {
  readonly proposal: EvolutionProposal;
  readonly criteria: FrozenEvaluationCriteria;
  readonly experiment: ExperimentReference;
  readonly evaluator: M11Actor;
  readonly comparison: MetricComparison;
  readonly testReport: {
    readonly passed: number;
    readonly failed: number;
  };
  readonly securityReport: {
    readonly blockingFindings: number;
  };
  readonly now?: string;
}

const REQUIRED_CRITERIA = [
  "tests_pass",
  "no_blocking_security_findings",
  "material_benefit",
  "no_regression",
] as const;

function computeCriteriaHash(
  criteria: Omit<FrozenEvaluationCriteria, "contentHash">
): string {
  return hashExcluding(criteria as unknown as Record<string, unknown>, ["contentHash"]);
}

export function createFrozenCriteria(
  proposal: EvolutionProposal,
  options: FrozenCriteriaOptions = {}
): M12Result<FrozenEvaluationCriteria> {
  if (!verifyEvolutionProposal(proposal)) {
    return m12Fail("VALIDATION_FAILED", "proposal integrity verification failed");
  }
  if (proposal.state !== "VALIDATED" && proposal.state !== "EXPERIMENT_READY") {
    return m12Fail("CONFLICT", "criteria can only be frozen for a validated proposal");
  }
  const createdAt = options.createdAt ?? new Date().toISOString();
  if (!isIsoTimestamp(createdAt)) {
    return m12Fail("VALIDATION_FAILED", "criteria createdAt must be an ISO timestamp");
  }
  const criteriaId =
    options.criteriaId ??
    `crit-${m12Hash(`${proposal.proposalId}|${proposal.proposalHash}|${createdAt}`).slice(0, 24)}`;
  if (typeof criteriaId !== "string" || criteriaId.trim().length === 0) {
    return m12Fail("VALIDATION_FAILED", "criteriaId is required");
  }
  const base = {
    criteriaId,
    proposalId: proposal.proposalId,
    proposalHash: proposal.proposalHash,
    baselineId: proposal.baselineId,
    definitionHash: proposal.definitionHash,
    required: REQUIRED_CRITERIA,
    createdAt,
  };
  return m12Ok({
    ...base,
    contentHash: computeCriteriaHash(base),
  });
}

export function verifyFrozenCriteria(value: unknown): boolean {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const criteria = value as FrozenEvaluationCriteria;
  try {
    return (
      criteria.contentHash === computeCriteriaHash(
        criteria as unknown as Omit<FrozenEvaluationCriteria, "contentHash">
      ) &&
      Array.isArray(criteria.required) &&
      criteria.required.length > 0
    );
  } catch {
    return false;
  }
}

function computeVerdictHash(
  verdict: Omit<EvaluationVerdict, "contentHash">
): string {
  return hashExcluding(verdict as unknown as Record<string, unknown>, ["contentHash"]);
}

export function evaluateProposal(
  input: EvaluateProposalInput
): M12Result<EvaluationVerdict> {
  const { proposal, criteria, experiment, evaluator } = input;
  if (!verifyEvolutionProposal(proposal)) {
    return m12Fail("VALIDATION_FAILED", "proposal integrity verification failed");
  }
  if (!verifyFrozenCriteria(criteria)) {
    return m12Fail("VALIDATION_FAILED", "frozen criteria integrity verification failed");
  }
  if (criteria.proposalId !== proposal.proposalId || criteria.proposalHash !== proposal.proposalHash) {
    return m12Fail("VALIDATION_FAILED", "criteria are bound to a different proposal");
  }
  if (criteria.baselineId !== proposal.baselineId) {
    return m12Fail("VALIDATION_FAILED", "criteria baseline differs from the proposal baseline");
  }
  if (criteria.definitionHash !== proposal.definitionHash) {
    return m12Fail("VALIDATION_FAILED", "criteria definition differs from the proposal definition");
  }

  const experimentReport = validateExperimentReference(experiment);
  if (!experimentReport.ok) {
    return m12Fail(
      "VALIDATION_FAILED",
      experimentReport.issues.map((entry) => `${entry.path}: ${entry.message}`).join("; ")
    );
  }
  if (experiment.proposalHash !== proposal.proposalHash) {
    return m12Fail("VALIDATION_FAILED", "experiment is bound to a different proposal");
  }
  if (experiment.criteriaHash !== criteria.contentHash) {
    return m12Fail("VALIDATION_FAILED", "experiment criteria hash does not match frozen criteria");
  }
  if (Date.parse(criteria.createdAt) > Date.parse(experiment.startedAt)) {
    return m12Fail("CONFLICT", "criteria were frozen after the experiment started");
  }
  if (Date.parse(proposal.createdAt) > Date.parse(criteria.createdAt)) {
    return m12Fail("CONFLICT", "criteria predate the proposal");
  }
  if (experiment.completedAt !== undefined && Date.parse(criteria.createdAt) > Date.parse(experiment.completedAt)) {
    return m12Fail("CONFLICT", "criteria were frozen after the experiment completed");
  }
  if (experiment.trusted !== true || experiment.executionMode !== "real") {
    return m12Fail("UNAUTHORIZED", "only trusted real experiments may be evaluated");
  }
  if (
    experiment.status !== "COMPLETED" &&
    experiment.status !== "FAILED" &&
    experiment.status !== "ABORTED" &&
    experiment.status !== "EVALUATED"
  ) {
    return m12Fail("CONFLICT", "experiment must be finished before evaluation");
  }

  const evaluatorReport = validateM12Actor(evaluator, "evaluator");
  if (!evaluatorReport.ok) {
    return m12Fail(
      "VALIDATION_FAILED",
      evaluatorReport.issues.map((entry) => `${entry.path}: ${entry.message}`).join("; ")
    );
  }
  if (evaluator.id === proposal.createdBy.id) {
    return m12Fail("UNAUTHORIZED", "the proposal author cannot evaluate their own proposal");
  }
  if (
    input.comparison.definitionHash !== proposal.definitionHash ||
    input.comparison.baselineId !== proposal.baselineId ||
    input.comparison.contentHash !== proposal.comparisonHash
  ) {
    return m12Fail("VALIDATION_FAILED", "comparison does not match the proposal evidence");
  }
  if (
    typeof input.testReport.passed !== "number" ||
    typeof input.testReport.failed !== "number" ||
    !Number.isInteger(input.testReport.passed) ||
    !Number.isInteger(input.testReport.failed) ||
    input.testReport.passed < 0 ||
    input.testReport.failed < 0
  ) {
    return m12Fail("VALIDATION_FAILED", "test report counts must be non-negative integers");
  }
  if (
    typeof input.securityReport.blockingFindings !== "number" ||
    !Number.isInteger(input.securityReport.blockingFindings) ||
    input.securityReport.blockingFindings < 0
  ) {
    return m12Fail("VALIDATION_FAILED", "security findings must be a non-negative integer");
  }

  const evaluatedAt = input.now ?? new Date().toISOString();
  if (!isIsoTimestamp(evaluatedAt)) {
    return m12Fail("VALIDATION_FAILED", "evaluation time must be an ISO timestamp");
  }
  if (
    Date.parse(evaluatedAt) < Date.parse(experiment.startedAt) ||
    Date.parse(evaluatedAt) - Date.parse(experiment.startedAt) >
      M12_LIMITS.EVALUATION_MAX_AGE_MS
  ) {
    return m12Fail("VALIDATION_FAILED", "evaluation time is outside the experiment window");
  }

  const reasons: string[] = [];
  let verdict: EvaluationVerdictKind;

  if (input.securityReport.blockingFindings > 0) {
    verdict = "FAIL";
    reasons.push("blocking security findings are present");
  } else if (input.testReport.failed > 0) {
    verdict = "FAIL";
    reasons.push("tests failed");
  } else if (input.comparison.verdict === "REGRESSION") {
    verdict = "FAIL";
    reasons.push("measured regression against the frozen baseline");
  } else if (
    input.comparison.verdict === "INCONCLUSIVE" ||
    input.testReport.passed === 0
  ) {
    verdict = "INCONCLUSIVE";
    reasons.push("insufficient evidence for a verdict");
  } else if (input.comparison.verdict === "BENEFIT") {
    verdict = "PASS";
    reasons.push("tests, security and measured benefit criteria passed");
  } else {
    verdict = "INCONCLUSIVE";
    reasons.push("no material measured benefit");
  }

  const base = {
    verdict,
    proposalId: proposal.proposalId,
    proposalHash: proposal.proposalHash,
    experimentId: experiment.experimentId,
    experimentHash: experiment.contentHash,
    criteriaHash: criteria.contentHash,
    evaluatorId: evaluator.id,
    authorId: proposal.createdBy.id,
    reasons,
    evaluatedAt,
  };
  return m12Ok({
    ...base,
    contentHash: computeVerdictHash(base),
  });
}

export function verifyEvaluationVerdict(value: unknown): boolean {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const verdict = value as EvaluationVerdict;
  try {
    return (
      verdict.evaluatorId !== verdict.authorId &&
      verdict.contentHash ===
        computeVerdictHash(verdict as unknown as Omit<EvaluationVerdict, "contentHash">)
    );
  } catch {
    return false;
  }
}
