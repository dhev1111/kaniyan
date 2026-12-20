/**
 * M10.1 — Recovery types and state machine.
 * Deterministic recovery lifecycle with validation.
 * NO autonomous execution - only contracts and validation.
 */

import {
  RecoveryId,
  FailureId,
  TaskId,
  ObjectiveId,
  ActorId,
  CorrelationId,
  IsoTimestamp,
  EvidenceRef,
  Provenance,
  CheckpointRef,
  CapabilityPermission,
  ValidationResult,
  ValidationIssue,
  RiskLevel,
  Reversibility,
  M10_LIMITS,
  createValidationIssue,
} from "../types";
import { EvidenceRef as EvidenceRefType } from "../evidence";

/**
 * Recovery strategy types.
 */
export type RecoveryStrategy =
  | "RETRY_WITH_BACKOFF"
  | "ROLLBACK_TO_CHECKPOINT"
  | "RECONFIGURE_PARAMETER"
  | "ALTERNATE_TOOL_PATH"
  | "ESCALATE_TO_HUMAN";

/**
 * Recovery states.
 */
export type RecoveryStatus =
  | "FAILURE_DETECTED"
  | "DIAGNOSING"
  | "RECOVERY_PLANNED"
  | "AUTHORIZATION"
  | "EXECUTING"
  | "VERIFYING"
  | "RECOVERED"
  | "FAILED"
  | "ESCALATED";

/**
 * Terminal recovery states.
 */
export type TerminalRecoveryStatus = "RECOVERED" | "FAILED" | "ESCALATED";

/**
 * Recovery step definition.
 */
export interface RecoveryStep {
  readonly stepId: string;
  readonly strategy: RecoveryStrategy;
  readonly description: string;
  readonly requiredPermissions: readonly CapabilityPermission[];
  readonly risk: RiskLevel;
  readonly verification: VerificationCriteria;
  readonly onFailure: "CONTINUE" | "ROLLBACK" | "ESCALATE";
  readonly maxAttempts: number;
  readonly timeoutMs: number;
}

/**
 * Verification criteria for recovery step.
 */
export interface VerificationCriteria {
  readonly type: "EVALUATION" | "METRIC_THRESHOLD" | "STATE_MATCH" | "HEALTH_CHECK";
  readonly expectedResult: unknown;
  readonly tolerance?: number;
  readonly timeoutMs: number;
}

/**
 * Recovery plan definition.
 */
export interface RecoveryPlan {
  readonly planId: string;
  readonly failureId: FailureId;
  readonly objectiveId: string;
  readonly strategy: RecoveryStrategy;
  readonly steps: readonly RecoveryStep[];
  readonly requiredPermissions: readonly CapabilityPermission[];
  readonly risk: RiskLevel;
  readonly reversibility: Reversibility;
  readonly checkpointRef: CheckpointRef | null;
  readonly expectedResult: unknown;
  readonly maxAttempts: number;
  readonly resourceLimits: ResourceLimits;
  readonly escalationConditions: readonly EscalationCondition[];
  readonly createdAt: string;
  readonly createdBy: string;
}

/**
 * Resource limits for recovery execution.
 */
export interface ResourceLimits {
  readonly maxDurationMs: number;
  readonly maxCpuMs: number;
  readonly maxMemoryBytes: number;
  readonly maxNetworkCalls: number;
}

/**
 * Escalation conditions.
 */
export interface EscalationCondition {
  readonly type: "MAX_ATTEMPTS" | "RECOVERY_WORSE" | "PERMISSION_DENIED" | "RESOURCE_LIMIT" | "REGRESSION_INTRODUCED";
  readonly threshold?: number;
}

/**
 * Recovery execution record (audit trail).
 */
export interface RecoveryExecutionRecord {
  readonly planId: string;
  readonly stepId: string;
  readonly attempt: number;
  readonly startedAt: string;
  readonly completedAt?: string;
  readonly status: "RUNNING" | "COMPLETED" | "FAILED" | "ROLLED_BACK";
  readonly result?: unknown;
  readonly error?: string;
  readonly verificationResult?: VerificationResult;
}

/**
 * Verification result for a recovery step.
 */
export interface VerificationResult {
  readonly passed: boolean;
  readonly actualResult: unknown;
  readonly expectedResult: unknown;
  readonly details?: string;
}

/**
 * Recovery state record for tracking lifecycle.
 */
export interface RecoveryRecord {
  readonly planId: string;
  readonly failureId: FailureId;
  readonly objectiveId: string;
  readonly status: RecoveryStatus;
  readonly currentAttempt: number;
  readonly maxAttempts: number;
  readonly currentStepIndex: number;
  readonly plan: RecoveryPlan;
  readonly executionHistory: readonly RecoveryExecutionRecord[];
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly resolvedAt?: string;
  readonly escalationReason?: string;
}

/**
 * Valid recovery state transitions.
 */
const RECOVERY_TRANSITIONS: ReadonlyMap<RecoveryStatus, readonly RecoveryStatus[]> = new Map([
  ["FAILURE_DETECTED", ["DIAGNOSING"]],
  ["DIAGNOSING", ["RECOVERY_PLANNED"]],
  ["RECOVERY_PLANNED", ["AUTHORIZATION"]],
  ["AUTHORIZATION", ["EXECUTING", "ESCALATED"]],
  ["EXECUTING", ["VERIFYING", "FAILED", "ESCALATED"]],
  ["VERIFYING", ["RECOVERED", "EXECUTING", "FAILED", "ESCALATED"]],
  ["RECOVERED", []],
  ["FAILED", ["ESCALATED"]],
  ["ESCALATED", []],
]);

/**
 * Check if a recovery state transition is valid.
 */
export function isValidRecoveryTransition(
  from: RecoveryStatus,
  to: RecoveryStatus
): boolean {
  const allowed = RECOVERY_TRANSITIONS.get(from);
  return allowed ? allowed.includes(to) : false;
}

/**
 * Get allowed next states from a given recovery state.
 */
export function getAllowedRecoveryTransitions(from: RecoveryStatus): readonly RecoveryStatus[] {
  return RECOVERY_TRANSITIONS.get(from) ?? [];
}

/**
 * Check if a recovery status is terminal.
 */
export function isTerminalRecoveryStatus(status: RecoveryStatus): status is TerminalRecoveryStatus {
  return ["RECOVERED", "FAILED", "ESCALATED"].includes(status);
}

/**
 * Validate a recovery state transition.
 */
export function validateRecoveryTransition(
  from: RecoveryStatus,
  to: RecoveryStatus
): { valid: boolean; issues: Array<{ path: string; message: string }> } {
  if (isValidRecoveryTransition(from, to)) {
    return { valid: true, issues: [] };
  }
  return {
    valid: false,
    issues: [{ path: "status", message: `Invalid recovery transition from ${from} to ${to}` }],
  };
}

/**
 * Create a recovery plan with defaults.
 */
export function createRecoveryPlan(
  planId: string,
  failureId: string,
  objectiveId: string,
  strategy: RecoveryStrategy,
  steps: readonly RecoveryStep[],
  requiredPermissions: readonly string[],
  risk: RiskLevel,
  reversibility: Reversibility,
  checkpointRef: string | null,
  expectedResult: unknown
): RecoveryPlan {
  return {
    planId,
    failureId,
    objectiveId,
    strategy,
    steps,
    requiredPermissions,
    risk,
    reversibility,
    checkpointRef,
    expectedResult,
    maxAttempts: M10_LIMITS.MAX_RECOVERY_ATTEMPTS,
    resourceLimits: {
      maxDurationMs: M10_LIMITS.MAX_RECOVERY_DURATION_MS,
      maxCpuMs: M10_LIMITS.MAX_CPU_MS_PER_RECOVERY,
      maxMemoryBytes: M10_LIMITS.MAX_MEMORY_BYTES,
      maxNetworkCalls: M10_LIMITS.MAX_NETWORK_CALLS,
    },
    escalationConditions: [
      { type: "MAX_ATTEMPTS", threshold: M10_LIMITS.MAX_RECOVERY_ATTEMPTS },
      { type: "RESOURCE_LIMIT" },
      { type: "REGRESSION_INTRODUCED" },
    ],
    createdAt: new Date().toISOString(),
    createdBy: "m10-recovery-planner",
  };
}

/**
 * Validate a recovery plan.
 */
export function validateRecoveryPlan(plan: RecoveryPlan): { valid: boolean; issues: Array<{ path: string; message: string }> } {
  const issues: Array<{ path: string; message: string }> = [];

  if (!plan.planId) issues.push({ path: "planId", message: "Plan ID is required" });
  if (!plan.failureId) issues.push({ path: "failureId", message: "Failure ID is required" });
  if (!plan.objectiveId) issues.push({ path: "objectiveId", message: "Objective ID is required" });
  if (!plan.steps || plan.steps.length === 0) issues.push({ path: "steps", message: "At least one recovery step is required" });
  if (plan.maxAttempts <= 0 || plan.maxAttempts > M10_LIMITS.MAX_RECOVERY_ATTEMPTS) {
    issues.push({ path: "maxAttempts", message: `maxAttempts must be between 1 and ${M10_LIMITS.MAX_RECOVERY_ATTEMPTS}` });
  }
  if (plan.resourceLimits.maxDurationMs > M10_LIMITS.MAX_RECOVERY_DURATION_MS) {
    issues.push({ path: "resourceLimits.maxDurationMs", message: `Exceeds maximum allowed duration` });
  }
  if (plan.reversibility === "IRREVERSIBLE") {
    issues.push({ path: "reversibility", message: "IRREVERSIBLE plans require explicit human approval" });
  }
  if (!plan.checkpointRef && plan.strategy !== "ESCALATE_TO_HUMAN") {
    issues.push({ path: "checkpointRef", message: "Checkpoint reference is required for reversible strategies" });
  }

  // Validate each step
  plan.steps.forEach((step, index) => {
    if (!step.stepId) issues.push({ path: `steps[${index}].stepId`, message: "Step ID is required" });
    if (!step.requiredPermissions || step.requiredPermissions.length === 0) {
      issues.push({ path: `steps[${index}].requiredPermissions`, message: "Required permissions are required for each step" });
    }
    if (step.maxAttempts <= 0) issues.push({ path: `steps[${index}].maxAttempts`, message: "Step maxAttempts must be positive" });
    if (step.timeoutMs <= 0) issues.push({ path: `steps[${index}].timeoutMs`, message: "Step timeout must be positive" });
  });

  return { valid: issues.length === 0, issues };
}

// Re-export types from types.ts for consumers
export type { RiskLevel, Reversibility } from "../types";