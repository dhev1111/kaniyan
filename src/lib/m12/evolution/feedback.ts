/**
 * M12.4 — Outcome feedback into the next learning cycle.
 *
 * Feedback is a deterministic record of what happened after an evaluation or
 * candidate version. It proposes next actions; it never executes them.
 */

import { M12_LIMITS } from "../limits";
import { hashExcluding, m12Hash } from "../serialization";
import { m12Fail, m12Ok } from "../types";
import type { M12Result } from "../types";
import { isIsoTimestamp } from "../validation";
import { verifyEvolutionProposal } from "./proposal";
import { verifyEvaluationVerdict } from "./evaluation";
import { verifyCandidateVersion } from "./versions";
import type {
  CandidateVersion,
  EvaluationVerdict,
  EvolutionFeedback,
  EvolutionProposal,
  OutcomeKind,
} from "./types";
import { OUTCOME_KINDS } from "./types";

export interface RecordEvolutionFeedbackInput {
  readonly proposal: EvolutionProposal;
  readonly verdict: EvaluationVerdict;
  readonly version?: CandidateVersion;
  readonly outcome: OutcomeKind;
  readonly feedbackId?: string;
  readonly now?: string;
}

const NEXT_ACTIONS: Readonly<Record<OutcomeKind, readonly string[]>> = {
  SUCCESS: ["record_successful_pattern", "continue_monitoring"],
  FAILURE: ["analyze_failure", "revise_proposal"],
  INCONCLUSIVE: ["collect_more_evidence", "do_not_repeat_without_new_evidence"],
  REGRESSION: ["rollback_candidate", "update_weakness_priority"],
  ROLLBACK: ["capture_rollback_lesson", "form_new_knowledge"],
};

function computeFeedbackHash(feedback: Omit<EvolutionFeedback, "contentHash">): string {
  return hashExcluding(feedback as unknown as Record<string, unknown>, ["contentHash"]);
}

export function recordEvolutionFeedback(
  input: RecordEvolutionFeedbackInput
): M12Result<EvolutionFeedback> {
  if (!verifyEvolutionProposal(input.proposal)) {
    return m12Fail("VALIDATION_FAILED", "proposal integrity verification failed");
  }
  if (!verifyEvaluationVerdict(input.verdict)) {
    return m12Fail("VALIDATION_FAILED", "verdict integrity verification failed");
  }
  if (
    input.verdict.proposalId !== input.proposal.proposalId ||
    input.verdict.proposalHash !== input.proposal.proposalHash
  ) {
    return m12Fail("VALIDATION_FAILED", "verdict is not bound to this proposal");
  }
  if (!(OUTCOME_KINDS as readonly string[]).includes(input.outcome)) {
    return m12Fail("VALIDATION_FAILED", "unknown outcome kind");
  }

  if (input.version !== undefined) {
    if (!verifyCandidateVersion(input.version)) {
      return m12Fail("VALIDATION_FAILED", "candidate version integrity verification failed");
    }
    if (
      input.version.proposalId !== input.proposal.proposalId ||
      input.version.proposalHash !== input.proposal.proposalHash
    ) {
      return m12Fail("VALIDATION_FAILED", "candidate version is not bound to this proposal");
    }
  }

  switch (input.outcome) {
    case "SUCCESS":
      if (input.verdict.verdict !== "PASS") {
        return m12Fail("CONFLICT", "SUCCESS feedback requires a PASS verdict");
      }
      if (input.version === undefined || input.version.state !== "VALIDATED") {
        return m12Fail("CONFLICT", "SUCCESS feedback requires a validated candidate version");
      }
      break;
    case "FAILURE":
      if (input.verdict.verdict !== "FAIL") {
        return m12Fail("CONFLICT", "FAILURE feedback requires a FAIL verdict");
      }
      if (input.version !== undefined && input.version.state === "VALIDATED") {
        return m12Fail("CONFLICT", "FAILURE feedback cannot mark a version validated");
      }
      break;
    case "INCONCLUSIVE":
      if (input.verdict.verdict !== "INCONCLUSIVE") {
        return m12Fail("CONFLICT", "INCONCLUSIVE feedback requires an INCONCLUSIVE verdict");
      }
      if (input.version !== undefined && input.version.state !== "CANDIDATE") {
        return m12Fail("CONFLICT", "INCONCLUSIVE feedback only allows an unvalidated candidate");
      }
      break;
    case "REGRESSION":
      if (input.verdict.verdict !== "FAIL") {
        return m12Fail("CONFLICT", "REGRESSION feedback requires a FAIL verdict");
      }
      if (input.version === undefined || input.version.state !== "REGRESSED") {
        return m12Fail("CONFLICT", "REGRESSION feedback requires a regressed candidate version");
      }
      break;
    case "ROLLBACK":
      if (input.version === undefined || input.version.state !== "ROLLED_BACK") {
        return m12Fail("CONFLICT", "ROLLBACK feedback requires a rolled-back candidate version");
      }
      break;
    default:
      return m12Fail("VALIDATION_FAILED", "unknown outcome kind");
  }

  const recordedAt = input.now ?? new Date().toISOString();
  if (!isIsoTimestamp(recordedAt)) {
    return m12Fail("VALIDATION_FAILED", "feedback time must be an ISO timestamp");
  }
  const feedbackId =
    input.feedbackId ??
    `evofb-${m12Hash(`${input.proposal.proposalId}|${input.verdict.contentHash}|${input.outcome}|${recordedAt}`).slice(0, 24)}`;
  if (
    typeof feedbackId !== "string" ||
    feedbackId.trim().length === 0 ||
    feedbackId.length > M12_LIMITS.MAX_ID_CHARS
  ) {
    return m12Fail("VALIDATION_FAILED", "feedbackId is required and bounded");
  }

  const base = {
    feedbackId,
    proposalId: input.proposal.proposalId,
    proposalHash: input.proposal.proposalHash,
    knowledgeId: input.proposal.knowledgeId,
    weaknessIds: [...input.proposal.weaknessIds],
    evidenceRefIds: input.proposal.evidenceRefs.map((reference) => reference.refId).sort(),
    experimentId: input.verdict.experimentId,
    versionId: input.version?.versionId,
    verdict: input.verdict.verdict,
    outcome: input.outcome,
    nextActions: NEXT_ACTIONS[input.outcome],
    recordedAt,
  };
  return m12Ok({
    ...base,
    contentHash: computeFeedbackHash(base),
  });
}

export function verifyEvolutionFeedback(value: unknown): boolean {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const feedback = value as EvolutionFeedback;
  try {
    return (
      feedback.contentHash ===
        computeFeedbackHash(feedback as unknown as Omit<EvolutionFeedback, "contentHash">) &&
      (OUTCOME_KINDS as readonly string[]).includes(feedback.outcome) &&
      Array.isArray(feedback.nextActions) &&
      feedback.nextActions.length > 0
    );
  } catch {
    return false;
  }
}

export function nextActionsForOutcome(outcome: OutcomeKind): readonly string[] {
  return NEXT_ACTIONS[outcome];
}
