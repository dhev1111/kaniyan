import crypto from "crypto";
import {
  EvaluationInput,
  EvaluationResult,
  EvaluationState,
  EvaluationStatus,
  EvidenceRef,
  SuccessCriterion,
  CriterionResult,
  EvaluationMetrics,
  M10_LIMITS,
  isValidEvaluationTransition,
  EvaluationContext,
  ExpectedOutcome,
} from "./types";

export interface EvaluationEngine {
  evaluate(input: EvaluationInput): EvaluationResult;
  getState(): EvaluationState;
  transition(to: EvaluationState, condition: string): boolean;
}

function computeIntegrityHash(data: string): string {
  return crypto.createHash("sha256").update(data).digest("hex");
}

function generateId(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}

function createEvidenceRef(
  type: EvidenceRef["type"],
  location: string,
  content: string
): EvidenceRef {
  return {
    refId: generateId("evidence"),
    type,
    location,
    timestamp: new Date().toISOString(),
    integrityHash: computeIntegrityHash(content),
  };
}

function evaluateCriterion(criterion: SuccessCriterion, observed: unknown): { met: boolean; score: number; evidence: EvidenceRef } {
  const evidenceContent = JSON.stringify({ criterion: criterion.id, observed });
  const evidence = createEvidenceRef("LOG", `criterion:${criterion.id}`, evidenceContent);

  switch (criterion.type) {
    case "EXACT_MATCH": {
      const met = JSON.stringify(criterion.expected) === JSON.stringify(observed);
      return { met, score: met ? 1 : 0, evidence };
    }
    case "CONTAINS": {
      const expectedStr = String(criterion.expected);
      const observedStr = String(observed);
      const met = observedStr.includes(expectedStr);
      return { met, score: met ? 1 : 0, evidence };
    }
    case "THRESHOLD": {
      const threshold = criterion.threshold ?? 0;
      const observedNum = typeof observed === "number" ? observed : Number(observed);
      const met = !isNaN(observedNum) && observedNum >= threshold;
      const score = !isNaN(observedNum) ? Math.min(1, observedNum / Math.max(1, threshold)) : 0;
      return { met, score, evidence };
    }
    case "CONFORMS_TO_SCHEMA": {
      // Simplified schema validation - in practice would use a proper validator
      const met = observed !== null && observed !== undefined;
      return { met, score: met ? 1 : 0, evidence };
    }
    case "SEMANTIC_EQUIVALENCE": {
      // Simplified - would use embedding-based comparison in practice
      const expectedStr = String(criterion.expected).toLowerCase().trim();
      const observedStr = String(observed).toLowerCase().trim();
      const similarity = jaccardSimilarity(expectedStr, observedStr);
      const met = similarity >= 0.7;
      return { met, score: similarity, evidence };
    }
    default:
      return { met: false, score: 0, evidence };
  }
}

function jaccardSimilarity(a: string, b: string): number {
  const tokensA = new Set(a.split(/\s+/).filter((t) => t.length > 2));
  const tokensB = new Set(b.split(/\s+/).filter((t) => t.length > 2));
  const union = new Set([...tokensA, ...tokensB]);
  if (union.size === 0) return 1;
  let intersection = 0;
  for (const token of tokensA) {
    if (tokensB.has(token)) intersection++;
  }
  return intersection / union.size;
}

function calculateConfidence(
  criteriaResults: CriterionResult[],
  evidenceRefs: EvidenceRef[],
  requiredEvidenceCount: number
): number {
  const criteriaCoverage = criteriaResults.filter((r) => r.met).length / Math.max(1, criteriaResults.length);
  const evidenceCompleteness = Math.min(1, evidenceRefs.length / Math.max(1, requiredEvidenceCount));
  const historicalReliability = 0.8; // Would be loaded from M5 in practice
  return evidenceCompleteness * criteriaCoverage * historicalReliability;
}

export function createEvaluationEngine(): EvaluationEngine {
  let currentState: EvaluationState = "PENDING";
  const evaluationHistory: EvaluationResult[] = [];

  return {
    evaluate(input: EvaluationInput): EvaluationResult {
      // State machine: PENDING -> OBSERVING -> EVALUATING -> terminal
      if (!isValidEvaluationTransition(currentState, "OBSERVING")) {
        throw new Error(`Invalid transition from ${currentState} to OBSERVING`);
      }
      currentState = "OBSERVING";

      if (!isValidEvaluationTransition(currentState, "EVALUATING")) {
        throw new Error(`Invalid transition from ${currentState} to EVALUATING`);
      }
      currentState = "EVALUATING";

      // Evaluate each criterion
      const criteriaResults: CriterionResult[] = [];
      const allEvidence: EvidenceRef[] = [...(input.evidenceRefs ?? [])];

      for (const criterion of input.successCriteria) {
        const result = evaluateCriterion(criterion, input.observedOutcome);
        criteriaResults.push({
          criterionId: criterion.id,
          met: result.met,
          score: result.score,
          evidence: [result.evidence],
        });
        allEvidence.push(result.evidence);
      }

      // Calculate metrics
      const metCriteria = criteriaResults.filter((r) => r.met).length;
      const totalCriteria = criteriaResults.length;
      const requiredCriteria = input.successCriteria.filter((c) => c.required).length;
      const requiredMet = criteriaResults
        .filter((r) => input.successCriteria.find((c) => c.id === r.criterionId)?.required)
        .filter((r) => r.met).length;

      const correctness = criteriaResults.reduce((sum, r) => sum + r.score, 0) / Math.max(1, totalCriteria);
      const completeness = totalCriteria > 0 ? metCriteria / totalCriteria : 0;
      const evidenceQuality = Math.min(1, allEvidence.length / Math.max(1, totalCriteria * 2));
      const sourceReliability = 0.8; // Would be computed from evidence provenance
      const confidenceCalibration = 0.8; // Would be computed from expected vs actual confidence

      const overallScore =
        correctness * 0.35 +
        completeness * 0.15 +
        evidenceQuality * 0.15 +
        sourceReliability * 0.15 +
        confidenceCalibration * 0.2;

      const confidence = calculateConfidence(criteriaResults, allEvidence, totalCriteria * 2);

      // Determine status
      let status: EvaluationStatus;
      let nextState: EvaluationState;

      const allRequiredMet = requiredCriteria === 0 || requiredMet === requiredCriteria;
      const criteriaCoverage = metCriteria / Math.max(1, totalCriteria);

      if (allRequiredMet && confidence >= M10_LIMITS.MIN_CONFIDENCE_SUCCESS && criteriaCoverage >= 0.8) {
        status = "SUCCESS";
        nextState = "SUCCESS";
      } else if (!allRequiredMet || criteriaCoverage === 0) {
        status = "FAILURE";
        nextState = "FAILURE_DETECTED";
      } else if (confidence >= M10_LIMITS.MIN_CONFIDENCE_DEGRADED) {
        status = "DEGRADED";
        nextState = "DEGRADED";
      } else {
        status = "INCONCLUSIVE";
        nextState = "INCONCLUSIVE";
      }

      if (!isValidEvaluationTransition(currentState, nextState)) {
        throw new Error(`Invalid transition from ${currentState} to ${nextState}`);
      }
      currentState = nextState;

      const metrics: EvaluationMetrics = {
        correctness,
        completeness,
        evidenceQuality,
        sourceReliability,
        confidenceCalibration,
        overallScore,
        criteriaCoverage,
      };

      const result: EvaluationResult = {
        status,
        confidence,
        evidence: allEvidence,
        metrics,
        evaluationId: generateId("eval"),
        timestamp: new Date().toISOString(),
        criteriaResults,
      };

      evaluationHistory.push(result);
      return result;
    },

    getState(): EvaluationState {
      return currentState;
    },

    transition(to: EvaluationState, _condition: string): boolean {
      if (isValidEvaluationTransition(currentState, to)) {
        currentState = to;
        return true;
      }
      return false;
    },
  };
}