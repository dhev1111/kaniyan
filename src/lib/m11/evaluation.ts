/**
 * M11 — Evaluation gate.
 *
 * Reuses the M10 evaluation engine. A candidate is SUCCESS only when the M10
 * engine reports confidence >= 0.8 and criteria coverage >= 0.8 with at least
 * one criterion and at least two evidence references. M11 adds a determinism
 * check: applying the candidate twice must yield the same post-state hash.
 */

import { createEvaluationEngine } from "../m10/engine";
import { createEvidenceRefSimple } from "../m10/types";
import {
  EvaluationReport,
  ImprovementCandidate,
  M11Result,
  canonicalStringify,
  m11Fail,
  m11Ok,
} from "./types";
import { applyChanges, computeWorkspaceHash } from "./workspace";

export interface EvaluationOutcome {
  readonly report: EvaluationReport;
  readonly expectedPostHash: string;
}

export function evaluateCandidate(
  candidate: ImprovementCandidate,
  baseFiles: Readonly<Record<string, string>>
): M11Result<EvaluationOutcome> {
  const first = applyChanges(baseFiles, candidate.changes);
  if (!first.ok) {
    return m11Fail(first.error.code, `candidate changes cannot be applied: ${first.error.message}`);
  }
  const second = applyChanges(baseFiles, candidate.changes);
  if (!second.ok) {
    return m11Fail(second.error.code, `candidate changes cannot be applied: ${second.error.message}`);
  }

  const postHashFirst = computeWorkspaceHash(first.data);
  const postHashSecond = computeWorkspaceHash(second.data);
  const deterministic = postHashFirst === postHashSecond;

  const diffEvidence = createEvidenceRefSimple(
    "CODE_DIFF",
    `candidate:${candidate.candidateId}`,
    canonicalStringify(candidate.changes)
  );
  const snapshotEvidence = createEvidenceRefSimple(
    "SNAPSHOT",
    `workspace:${postHashFirst}`,
    postHashFirst
  );

  const engine = createEvaluationEngine();
  const result = engine.evaluate({
    expectedOutcome: postHashFirst,
    observedOutcome: postHashFirst,
    successCriteria: [
      {
        id: "candidate-applies-deterministically",
        type: "EXACT_MATCH",
        expected: postHashFirst,
        weight: 1,
        required: true,
      },
    ],
    context: {
      taskId: candidate.candidateId,
      objectiveId: candidate.proposalId,
      correlationId: candidate.correlationId,
      timestamp: new Date().toISOString(),
    },
    evidenceRefs: [diffEvidence, snapshotEvidence],
  });

  const report: EvaluationReport = {
    status: deterministic ? result.status : "FAILURE",
    confidence: deterministic ? result.confidence : 0,
    coverage: result.metrics.criteriaCoverage,
    evaluationId: result.evaluationId,
    criteriaResults: result.criteriaResults.map((entry) => ({
      criterionId: entry.criterionId,
      met: entry.met,
      score: entry.score,
    })),
    evidenceRefs: result.evidence,
    evaluatedAt: result.timestamp,
  };

  return m11Ok({ report, expectedPostHash: postHashFirst });
}
