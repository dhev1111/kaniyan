/**
 * M10.1 — Failure classification and detection types.
 * Nine failure categories with evidence-based detection.
 */

import {
  FailureId,
  TaskId,
  ObjectiveId,
  ActorId,
  CorrelationId,
  IsoTimestamp,
  EvidenceRef,
  Provenance,
  ValidationResult,
  ValidationIssue,
  createValidationIssue,
} from "../types";
import { EvidenceRef as EvidenceRefType } from "../evidence";

/**
 * The nine M10 failure categories.
 */
export type FailureType =
  | "RUNTIME_FAILURE"
  | "TEST_FAILURE"
  | "BUILD_FAILURE"
  | "REGRESSION"
  | "TIMEOUT"
  | "UNEXPECTED_OUTPUT"
  | "POLICY_VIOLATION"
  | "DEGRADED_PERFORMANCE"
  | "REPEATED_FAILURE";

/**
 * Failure severity levels.
 */
export type FailureSeverity = "LOW" | "MEDIUM" | "HIGH" | "CRITICAL";

/**
 * Failure taxonomy categories for grouping.
 */
export type FailureCategory = "TRANSIENT" | "SYSTEMATIC" | "FUNDAMENTAL";

/**
 * Mapping of failure types to categories.
 */
export const FAILURE_CATEGORIES: ReadonlyMap<FailureType, FailureCategory> = new Map([
  ["RUNTIME_FAILURE", "SYSTEMATIC"],
  ["TEST_FAILURE", "SYSTEMATIC"],
  ["BUILD_FAILURE", "SYSTEMATIC"],
  ["REGRESSION", "FUNDAMENTAL"],
  ["TIMEOUT", "TRANSIENT"],
  ["UNEXPECTED_OUTPUT", "SYSTEMATIC"],
  ["POLICY_VIOLATION", "FUNDAMENTAL"],
  ["DEGRADED_PERFORMANCE", "SYSTEMATIC"],
  ["REPEATED_FAILURE", "SYSTEMATIC"],
]);

/**
 * Get the category for a failure type.
 */
export function getFailureCategory(type: FailureType): FailureCategory {
  return FAILURE_CATEGORIES.get(type) ?? "SYSTEMATIC";
}

/**
 * Failure signal with evidence.
 */
export interface FailureSignal {
  readonly failureId: FailureId;
  readonly type: FailureType;
  readonly severity: FailureSeverity;
  readonly category: FailureCategory;
  readonly evidenceRefs: readonly EvidenceRef[];
  readonly context: FailureContext;
  readonly timestamp: IsoTimestamp;
  readonly repeatCount: number;
  readonly lastOccurrence: IsoTimestamp;
  readonly similarFailures: number;
  readonly escalationLevel: 0 | 1 | 2;
}

/**
 * Context information for failure detection.
 */
export interface FailureContext {
  readonly taskId?: TaskId;
  readonly objectiveId?: ObjectiveId;
  readonly component: string;
  readonly operation: string;
  readonly input?: unknown;
  readonly output?: unknown;
  readonly error?: string;
  readonly metrics?: Record<string, number>;
  readonly codeLocation?: string;
}

/**
 * Failure record for history and learning.
 */
export interface FailureRecord {
  readonly failureId: FailureId;
  readonly type: FailureType;
  readonly severity: FailureSeverity;
  readonly category: FailureCategory;
  readonly evidenceRefs: readonly EvidenceRef[];
  readonly context: FailureContext;
  readonly detectedAt: IsoTimestamp;
  readonly repeatCount: number;
  readonly lastOccurrence: IsoTimestamp;
  readonly similarFailures: number;
  readonly escalationLevel: 0 | 1 | 2;
  readonly resolved: boolean;
  readonly resolvedAt?: IsoTimestamp;
  readonly resolution?: string;
  readonly provenance: Provenance;
}

/**
 * Create a failure signal from detection.
 */
export function createFailureSignal(
  failureId: string,
  type: FailureType,
  severity: FailureSeverity,
  evidenceRefs: readonly EvidenceRef[],
  context: FailureContext,
  repeatCount: number = 0,
  similarFailures: number = 0
): FailureSignal {
  const now = new Date().toISOString();
  return {
    failureId,
    type,
    severity,
    category: getFailureCategory(type),
    evidenceRefs,
    context,
    timestamp: now,
    repeatCount,
    lastOccurrence: now,
    similarFailures,
    escalationLevel: repeatCount >= 3 ? 2 : repeatCount >= 1 ? 1 : 0,
  };
}

/**
 * Validate a failure signal.
 */
export function validateFailureSignal(signal: FailureSignal): { valid: boolean; issues: ValidationIssue[] } {
  const issues: ValidationIssue[] = [];

  if (!signal.failureId) {
    issues.push({ path: "failureId", message: "Failure ID is required" });
  }
  if (!FAILURE_CATEGORIES.has(signal.type)) {
    issues.push({ path: "type", message: `Unknown failure type: ${signal.type}` });
  }
  if (!["LOW", "MEDIUM", "HIGH", "CRITICAL"].includes(signal.severity)) {
    issues.push({ path: "severity", message: `Invalid severity: ${signal.severity}` });
  }
  if (!signal.evidenceRefs || signal.evidenceRefs.length === 0) {
    issues.push({ path: "evidenceRefs", message: "At least one evidence reference is required" });
  }
  if (!signal.context || !signal.context.component) {
    issues.push({ path: "context.component", message: "Component is required in failure context" });
  }

  return { valid: issues.length === 0, issues };
}

/**
 * Failure detection thresholds.
 */
export interface FailureThresholds {
  readonly timeoutMs: number;
  readonly performanceDegradationPercent: number; // e.g., 50 for 50% degradation
  readonly repeatThreshold: number; // number of repeats before REPEATED_FAILURE
  readonly confidenceThreshold: number; // minimum confidence for detection
}

/**
 * Default failure detection thresholds.
 */
export const DEFAULT_FAILURE_THRESHOLDS: FailureThresholds = {
  timeoutMs: 300_000,
  performanceDegradationPercent: 50,
  repeatThreshold: 3,
  confidenceThreshold: 0.7,
};

/**
 * Detect failure type from context and evidence.
 * This is a pure function for classification - actual detection logic
 * would be implemented in later phases.
 */
export function classifyFailure(
  error: Error | string,
  context: FailureContext,
  evidenceRefs: readonly EvidenceRef[]
): { type: FailureType; severity: FailureSeverity; confidence: number } {
  const errorStr = error instanceof Error ? error.message : error;

  // Timeout detection
  if (errorStr.includes("timeout") || errorStr.includes("timed out") || errorStr.includes("ETIMEDOUT")) {
    return { type: "TIMEOUT", severity: "HIGH", confidence: 0.9 };
  }

  // Build failure detection
  if (context.operation.includes("build") || errorStr.includes("compilation") || errorStr.includes("typescript")) {
    return { type: "BUILD_FAILURE", severity: "HIGH", confidence: 0.85 };
  }

  // Policy violation detection (check before test to avoid "test-operation" false positive)
  if (errorStr.includes("permission") || errorStr.includes("unauthorized") || errorStr.includes("denied")) {
    return { type: "POLICY_VIOLATION", severity: "CRITICAL", confidence: 0.9 };
  }

  // Unexpected output
  if (errorStr.includes("schema") || errorStr.includes("validation") || errorStr.includes("malformed")) {
    return { type: "UNEXPECTED_OUTPUT", severity: "HIGH", confidence: 0.8 };
  }

  // Degraded performance
  if (context.metrics && context.metrics.latencyMs) {
    const expected = context.metrics.expectedLatencyMs ?? 1000;
    const actual = context.metrics.latencyMs;
    if (actual > expected * 2) {
      return { type: "DEGRADED_PERFORMANCE", severity: "MEDIUM", confidence: 0.75 };
    }
  }

  // Test failure detection (after policy/validation checks)
  if (context.operation.includes("test") || errorStr.includes("assert") || errorStr.includes("expect")) {
    return { type: "TEST_FAILURE", severity: "MEDIUM", confidence: 0.85 };
  }

  // Default to runtime failure
  return { type: "RUNTIME_FAILURE", severity: "MEDIUM", confidence: 0.6 };
}

/**
 * Failure detection result.
 */
export interface DetectionResult {
  readonly detected: boolean;
  readonly signals: readonly FailureSignal[];
  readonly primarySignal?: FailureSignal;
  readonly requiresEscalation: boolean;
}