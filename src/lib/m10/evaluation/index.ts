/**
 * M10.1 — Evaluation types and state machine.
 * Deterministic evaluation lifecycle with validation.
 */

import {
  EvaluationId,
  TaskId,
  ObjectiveId,
  ActorId,
  CorrelationId,
  Confidence,
  IsoTimestamp,
  EvidenceRef,
  Provenance,
  ValidationResult,
  ValidationIssue,
  createValidationIssue,
} from "../types";

// Re-export the canonical (type, location, content) evidence helper under the
// name M10 evaluation consumers use. createEvidenceRefSimple is the canonical
// implementation (SHA-256 integrity); this alias adds no new behavior.
export { createEvidenceRefSimple as createEvidenceRef } from "../types";

/**
 * Evaluation status states.
 */
export type EvaluationStatus =
  | "PENDING"
  | "OBSERVING"
  | "EVALUATING"
  | "SUCCESS"
  | "FAILURE"
  | "DEGRADED"
  | "INCONCLUSIVE";

/**
 * Terminal evaluation states.
 */
export type TerminalEvaluationStatus = "SUCCESS" | "FAILURE" | "DEGRADED" | "INCONCLUSIVE";

/**
 * Success criteria types for evaluation.
 */
export type SuccessCriteriaType =
  | "EXACT_MATCH"
  | "SEMANTIC_EQUIVALENCE"
  | "THRESHOLD"
  | "CONTAINS"
  | "CONFORMS_TO_SCHEMA";

export interface SuccessCriteria {
  readonly type: SuccessCriteriaType;
  readonly description: string;
  readonly threshold?: number;
  readonly comparator?: string; // for semantic equivalence
  readonly schemaId?: string; // for schema conformance
}

/**
 * Expected outcome for evaluation.
 */
export interface ExpectedOutcome {
  readonly criteria: readonly SuccessCriteria[];
  readonly expectedOutput?: unknown;
  readonly acceptableVariance?: number;
}

/**
 * Observed outcome from execution.
 */
export interface ObservedOutcome {
  readonly actualOutput: unknown;
  readonly metrics?: Record<string, number>;
  readonly metadata?: Record<string, unknown>;
}

/**
 * Evaluation input containing all necessary context.
 */
export interface EvaluationInput {
  readonly evaluationId: EvaluationId;
  readonly objectiveId: ObjectiveId;
  readonly taskId?: TaskId;
  readonly expectedOutcome: ExpectedOutcome;
  readonly observedOutcome: ObservedOutcome;
  readonly evidenceRefs: readonly EvidenceRef[];
  readonly actor: ActorId;
  readonly correlationId: CorrelationId;
  readonly timestamp: IsoTimestamp;
}

/**
 * Evaluation metrics for confidence calculation.
 */
export interface EvaluationMetrics {
  readonly evidenceCompleteness: number; // 0..1
  readonly criteriaCoverage: number; // 0..1
  readonly historicalReliability: number; // 0..1
  readonly metCriteria: number;
  readonly totalCriteria: number;
  readonly availableEvidence: number;
  readonly requiredEvidence: number;
}

/**
 * Evaluation result with status and confidence.
 */
export interface EvaluationResult {
  readonly evaluationId: EvaluationId;
  readonly objectiveId: ObjectiveId;
  readonly taskId?: TaskId;
  readonly status: EvaluationStatus;
  readonly confidence: Confidence;
  readonly evidenceRefs: readonly EvidenceRef[];
  readonly metrics: EvaluationMetrics;
  readonly metCriteria: readonly string[];
  readonly failedCriteria: readonly string[];
  readonly timestamp: IsoTimestamp;
  readonly provenance: Provenance;
}

/**
 * Evaluation state record for tracking lifecycle.
 */
export interface EvaluationRecord {
  readonly evaluationId: EvaluationId;
  readonly objectiveId: ObjectiveId;
  readonly taskId?: TaskId;
  readonly status: EvaluationStatus;
  readonly confidence?: Confidence;
  readonly evidenceRefs: readonly EvidenceRef[];
  readonly expectedOutcome: ExpectedOutcome;
  readonly observedOutcome?: ObservedOutcome;
  readonly metrics?: EvaluationMetrics;
  readonly createdAt: IsoTimestamp;
  readonly updatedAt: IsoTimestamp;
  readonly provenance: Provenance;
}

/**
 * Valid evaluation state transitions.
 * PENDING → OBSERVING → EVALUATING → SUCCESS | FAILURE | DEGRADED | INCONCLUSIVE
 */
const EVALUATION_TRANSITIONS: ReadonlyMap<EvaluationStatus, readonly EvaluationStatus[]> = new Map([
  ["PENDING", ["OBSERVING"]],
  ["OBSERVING", ["EVALUATING"]],
  ["EVALUATING", ["SUCCESS", "FAILURE", "DEGRADED", "INCONCLUSIVE"]],
  ["SUCCESS", []],
  ["FAILURE", []],
  ["DEGRADED", []],
  ["INCONCLUSIVE", []],
]);

/**
 * Check if a state transition is valid.
 */
export function isValidEvaluationTransition(
  from: EvaluationStatus,
  to: EvaluationStatus
): boolean {
  const allowed = EVALUATION_TRANSITIONS.get(from);
  return allowed ? allowed.includes(to) : false;
}

/**
 * Get allowed next states from a given state.
 */
export function getAllowedEvaluationTransitions(from: EvaluationStatus): readonly EvaluationStatus[] {
  return EVALUATION_TRANSITIONS.get(from) ?? [];
}

/**
 * Check if a status is terminal.
 */
export function isTerminalEvaluationStatus(status: EvaluationStatus): status is TerminalEvaluationStatus {
  return ["SUCCESS", "FAILURE", "DEGRADED", "INCONCLUSIVE"].includes(status);
}

/**
 * Validate an evaluation state transition.
 */
export function validateEvaluationTransition(
  from: EvaluationStatus,
  to: EvaluationStatus
): ValidationResult {
  if (isValidEvaluationTransition(from, to)) {
    return { valid: true, issues: [] };
  }
  return {
    valid: false,
    issues: [createValidationIssue("status", `Invalid transition from ${from} to ${to}`)],
  };
}

/**
 * Create an evaluation record in PENDING state.
 */
export function createEvaluationRecord(
  evaluationId: EvaluationId,
  objectiveId: string,
  taskId: string | undefined,
  expectedOutcome: ExpectedOutcome,
  actor: string,
  correlationId: string
): EvaluationRecord {
  const now = new Date().toISOString();
  return {
    evaluationId,
    objectiveId,
    taskId,
    status: "PENDING",
    evidenceRefs: [],
    expectedOutcome,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    provenance: {
      source: "evaluation",
      actor,
      timestamp: now,
      correlationId,
      version: "1.0",
    },
  };
}

/**
 * Validate evaluation input.
 */
export function validateEvaluationInput(input: EvaluationInput): ValidationResult {
  const issues: ValidationIssue[] = [];

  if (!input.evaluationId) {
    issues.push(createValidationIssue("evaluationId", "Evaluation ID is required"));
  }
  if (!input.objectiveId) {
    issues.push(createValidationIssue("objectiveId", "Objective ID is required"));
  }
  if (!input.expectedOutcome || input.expectedOutcome.criteria.length === 0) {
    issues.push(createValidationIssue("expectedOutcome", "At least one success criterion is required"));
  }
  if (!input.observedOutcome) {
    issues.push(createValidationIssue("observedOutcome", "Observed outcome is required"));
  }
  if (!input.actor) {
    issues.push(createValidationIssue("actor", "Actor is required"));
  }
  if (!input.correlationId) {
    issues.push(createValidationIssue("correlationId", "Correlation ID is required"));
  }

  return { valid: issues.length === 0, issues };
}

/**
 * Compute evaluation confidence from metrics.
 */
export function computeConfidence(metrics: EvaluationMetrics): number {
  const confidence = metrics.evidenceCompleteness * metrics.criteriaCoverage * metrics.historicalReliability;
  return Math.max(0, Math.min(1, confidence));
}

/**
 * Determine evaluation status from confidence and criteria.
 * SUCCESS: all criteria met, confidence >= 0.8
 * FAILURE: not all criteria met, confidence >= 0.8
 * DEGRADED: not all criteria met, confidence 0.5-0.8 (partial success)
 * INCONCLUSIVE: confidence < 0.5
 */
export function determineEvaluationStatus(
  confidence: number,
  metCriteria: number,
  totalCriteria: number
): EvaluationStatus {
  if (confidence >= 0.8 && metCriteria === totalCriteria) {
    return "SUCCESS";
  }
  if (confidence < 0.5) {
    return "INCONCLUSIVE";
  }
  // confidence >= 0.5
  if (confidence >= 0.8) {
    // High confidence but criteria not fully met
    return "FAILURE";
  }
  // confidence 0.5-0.8
  if (metCriteria === 0) {
    return "FAILURE";
  }
  if (metCriteria < totalCriteria) {
    return "DEGRADED";
  }
  // all criteria met but confidence < 0.8
  return "DEGRADED";
}