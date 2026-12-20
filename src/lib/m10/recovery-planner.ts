/**
 * M10.1 — Recovery Planner
 * Produces bounded, reversible, permission-checked recovery plans.
 */

import {
  DiagnosisResult,
  RecoveryPlan,
  RecoveryStrategy,
  RecoveryStep,
  RecoveryState,
  VerificationCriteria,
  CheckpointReference,
  ExpectedOutcome,
  ResourceLimits,
  EscalationCondition,
  CapabilityPermission,
  ExecutionRequest,
  RiskLevel,
  Reversibility,
  M10_LIMITS,
  isValidRecoveryTransition,
} from "./types";
import { createEvidenceRef } from "./evaluation";

export interface RecoveryPlanner {
  plan(diagnosis: DiagnosisResult, currentState: RecoveryContext): RecoveryPlan;
  validatePlan(plan: RecoveryPlan, permissions: CapabilityPermission[]): PlanValidationResult;
}

export interface RecoveryContext {
  failureType: string;
  taskId: string;
  projectId: string;
  objectiveId: string;
  availableCheckpoints: CheckpointReference[];
  currentPermissions: CapabilityPermission[];
  correlationId: string;
  actor: string;
}

export interface PlanValidationResult {
  valid: boolean;
  errors: string[];
  missingPermissions: CapabilityPermission[];
  riskAssessment: RiskLevel;
}

function selectStrategy(diagnosis: DiagnosisResult, context: RecoveryContext): RecoveryStrategy {
  const primary = diagnosis.primaryHypothesis;

  if (!primary) return "ESCALATE_TO_HUMAN";

  // Transient failures -> retry
  if (
    context.failureType === "RUNTIME_FAILURE" &&
    (primary.description.includes("timeout") || primary.description.includes("transient"))
  ) {
    return "RETRY_WITH_BACKOFF";
  }

  // State corruption -> rollback
  if (context.failureType === "REGRESSION" || context.availableCheckpoints.length > 0) {
    return "ROLLBACK_TO_CHECKPOINT";
  }

  // Misconfiguration -> reconfigure
  if (
    primary.description.includes("configuration") ||
    primary.description.includes("parameter") ||
    context.failureType === "UNEXPECTED_OUTPUT"
  ) {
    return "RECONFIGURE_PARAMETER";
  }

  // Capability unavailable -> alternate path
  if (
    context.failureType === "RUNTIME_FAILURE" &&
    primary.description.includes("capability")
  ) {
    return "ALTERNATE_TOOL_PATH";
  }

  // Low confidence or competing hypotheses -> escalate
  if (diagnosis.uncertainty > 0.4 || (primary.competingHypotheses?.length ?? 0) > 0) {
    return "ESCALATE_TO_HUMAN";
  }

  return "RETRY_WITH_BACKOFF";
}

function createStepsForStrategy(
  strategy: RecoveryStrategy,
  context: RecoveryContext,
  diagnosis: DiagnosisResult
): RecoveryStep[] {
  const steps: RecoveryStep[] = [];

  switch (strategy) {
    case "RETRY_WITH_BACKOFF": {
      steps.push({
        stepId: "retry-1",
        action: {
          toolId: "m10.recovery.execute",
          input: { action: "retry", originalOperation: context.taskId },
          context: {
            operationId: `retry-${context.taskId}-1`,
            caller: context.actor,
            correlationId: context.correlationId,
          },
        },
        verification: {
          criterionId: "retry-success",
          type: "EVALUATION",
          expected: { status: "SUCCESS" },
        },
        onFailure: "CONTINUE",
        maxRetries: M10_LIMITS.MAX_RETRY_COUNT,
      });
      break;
    }

    case "ROLLBACK_TO_CHECKPOINT": {
      const checkpoint = context.availableCheckpoints[0];
      if (checkpoint) {
        steps.push({
          stepId: "verify-checkpoint",
          action: {
            toolId: "m10.recovery.execute",
            input: { action: "verify_checkpoint", checkpointId: checkpoint.checkpointId },
            context: {
              operationId: `verify-${checkpoint.checkpointId}`,
              caller: context.actor,
              correlationId: context.correlationId,
            },
          },
          verification: {
            criterionId: "checkpoint-valid",
            type: "CHECKPOINT_INTEGRITY",
            expected: { valid: true },
          },
          onFailure: "ESCALATE",
          maxRetries: 0,
        });

        steps.push({
          stepId: "restore-checkpoint",
          action: {
            toolId: "m10.recovery.execute",
            input: { action: "restore_checkpoint", checkpointId: checkpoint.checkpointId },
            context: {
              operationId: `restore-${checkpoint.checkpointId}`,
              caller: context.actor,
              correlationId: context.correlationId,
            },
          },
          verification: {
            criterionId: "restore-success",
            type: "EVALUATION",
            expected: { status: "SUCCESS" },
          },
          onFailure: "ROLLBACK",
          maxRetries: 0,
        });
      }
      break;
    }

    case "RECONFIGURE_PARAMETER": {
      steps.push({
        stepId: "reconfigure",
        action: {
          toolId: "m10.recovery.execute",
          input: { action: "reconfigure", taskId: context.taskId, hypothesis: diagnosis.primaryHypothesis?.description },
          context: {
            operationId: `reconfig-${context.taskId}`,
            caller: context.actor,
            correlationId: context.correlationId,
          },
        },
        verification: {
          criterionId: "reconfig-success",
          type: "EVALUATION",
          expected: { status: "SUCCESS" },
        },
        onFailure: "CONTINUE",
        maxRetries: 1,
      });
      break;
    }

    case "ALTERNATE_TOOL_PATH": {
      steps.push({
        stepId: "alternate-tool",
        action: {
          toolId: "m10.recovery.execute",
          input: { action: "alternate_tool", taskId: context.taskId },
          context: {
            operationId: `alternate-${context.taskId}`,
            caller: context.actor,
            correlationId: context.correlationId,
          },
        },
        verification: {
          criterionId: "alternate-success",
          type: "EVALUATION",
          expected: { status: "SUCCESS" },
        },
        onFailure: "ESCALATE",
        maxRetries: 0,
      });
      break;
    }

    case "ESCALATE_TO_HUMAN": {
      steps.push({
        stepId: "escalate",
        action: {
          toolId: "m10.recovery.execute",
          input: { action: "escalate", reason: diagnosis.primaryHypothesis?.description ?? "Unknown", diagnosisId: diagnosis.diagnosisId },
          context: {
            operationId: `escalate-${context.taskId}`,
            caller: context.actor,
            correlationId: context.correlationId,
          },
        },
        verification: {
          criterionId: "escalation-acknowledged",
          type: "METRIC_THRESHOLD",
          expected: { acknowledged: true },
        },
        onFailure: "ESCALATE",
        maxRetries: 0,
      });
      break;
    }
  }

  return steps;
}

function determineRisk(strategy: RecoveryStrategy, reversibility: Reversibility): RiskLevel {
  if (reversibility === "IRREVERSIBLE") return "CRITICAL";
  if (strategy === "ESCALATE_TO_HUMAN") return "HIGH";
  if (strategy === "ROLLBACK_TO_CHECKPOINT") return "MEDIUM";
  if (strategy === "ALTERNATE_TOOL_PATH") return "MEDIUM";
  return "LOW";
}

function determineReversibility(strategy: RecoveryStrategy): Reversibility {
  switch (strategy) {
    case "ROLLBACK_TO_CHECKPOINT":
      return "FULL";
    case "RETRY_WITH_BACKOFF":
    case "RECONFIGURE_PARAMETER":
    case "ALTERNATE_TOOL_PATH":
      return "PARTIAL";
    case "ESCALATE_TO_HUMAN":
      return "FULL";
    default:
      return "PARTIAL";
  }
}

function getRequiredPermissions(strategy: RecoveryStrategy): CapabilityPermission[] {
  const base: CapabilityPermission[] = ["m10:recovery:execute"];

  switch (strategy) {
    case "ROLLBACK_TO_CHECKPOINT":
      return [...base, "m7:checkpoint:restore", "m7:checkpoint:verify"];
    case "ALTERNATE_TOOL_PATH":
      return [...base, "m6:tool:execute"];
    case "RECONFIGURE_PARAMETER":
      return [...base, "m6:tool:execute", "m5:memory:write"];
    default:
      return base;
  }
}

function createResourceLimits(): ResourceLimits {
  return {
    maxCpuMs: M10_LIMITS.MAX_CPU_MS_PER_RECOVERY,
    maxMemoryBytes: M10_LIMITS.MAX_MEMORY_BYTES,
    maxNetworkCalls: M10_LIMITS.MAX_NETWORK_CALLS,
    maxDurationMs: M10_LIMITS.MAX_AUTONOMOUS_DURATION_MS,
  };
}

function createEscalationConditions(): EscalationCondition[] {
  return [
    { condition: "MAX_ATTEMPTS", threshold: M10_LIMITS.MAX_RECOVERY_ATTEMPTS },
    { condition: "RECOVERY_WORSE" },
    { condition: "PERMISSION_DENIED" },
    { condition: "RESOURCE_LIMIT" },
    { condition: "REGRESSION_INTRODUCED" },
  ];
}

export function createRecoveryPlanner(): RecoveryPlanner {
  return {
    plan(diagnosis: DiagnosisResult, context: RecoveryContext): RecoveryPlan {
      const strategy = selectStrategy(diagnosis, context);
      const steps = createStepsForStrategy(strategy, context, diagnosis);
      const reversibility = determineReversibility(strategy);
      const risk = determineRisk(strategy, reversibility);
      const checkpointRef = context.availableCheckpoints[0] ?? null;
      const requiredPermissions = getRequiredPermissions(strategy);
      const resourceLimits = createResourceLimits();
      const escalationConditions = createEscalationConditions();

      const expectedResult: ExpectedOutcome = {
        successCriteria: [
          { id: "recovery-success", type: "EXACT_MATCH", expected: "RECOVERED", weight: 1, required: true },
        ],
        minimumConfidence: 0.7,
      };

      return {
        planId: `plan-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`,
        strategy,
        steps,
        requiredPermissions,
        risk,
        reversibility,
        checkpointRef,
        expectedResult,
        maxAttempts: M10_LIMITS.MAX_RECOVERY_ATTEMPTS,
        resourceLimits,
        escalationConditions,
        createdAt: new Date().toISOString(),
        createdBy: context.actor,
      };
    },

    validatePlan(plan: RecoveryPlan, permissions: CapabilityPermission[]): PlanValidationResult {
      const errors: string[] = [];
      const missingPermissions: CapabilityPermission[] = [];

      // Check all required permissions are granted
      for (const required of plan.requiredPermissions) {
        if (!permissions.includes(required)) {
          missingPermissions.push(required);
        }
      }

      if (missingPermissions.length > 0) {
        errors.push(`Missing required permissions: ${missingPermissions.join(", ")}`);
      }

      // Check steps have valid verification criteria
      for (const step of plan.steps) {
        if (!step.verification || !step.verification.criterionId) {
          errors.push(`Step ${step.stepId} missing verification criteria`);
        }
        if (step.maxRetries > M10_LIMITS.MAX_RETRY_COUNT) {
          errors.push(`Step ${step.stepId} exceeds max retry count`);
        }
      }

      // Check resource limits
      if (plan.resourceLimits.maxDurationMs > M10_LIMITS.MAX_AUTONOMOUS_DURATION_MS) {
        errors.push("Plan exceeds maximum autonomous duration");
      }

      // Check reversibility constraints
      if (plan.reversibility === "IRREVERSIBLE" && plan.risk !== "CRITICAL") {
        errors.push("IRREVERSIBLE plans must have CRITICAL risk level");
      }

      // Check max attempts
      if (plan.maxAttempts > M10_LIMITS.MAX_RECOVERY_ATTEMPTS) {
        errors.push(`Plan exceeds maximum recovery attempts (${M10_LIMITS.MAX_RECOVERY_ATTEMPTS})`);
      }

      return {
        valid: errors.length === 0 && missingPermissions.length === 0,
        errors,
        missingPermissions,
        riskAssessment: plan.risk,
      };
    },
  };
}