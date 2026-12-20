/**
 * M10.1 — Self-Healing Controller
 * Executes recovery plans within hard bounds.
 */

import {
  RecoveryPlan,
  RecoveryState,
  RecoveryStep,
  EvaluationInput,
  isValidRecoveryTransition,
} from "./types";
import type {
  AuthorizationRef,
  CheckpointReference,
  EvidenceRef,
  ExecutionRequest,
} from "./types";
import type { EvidenceBundle } from "./diagnosis";
import { createM10AuditLayer } from "./audit";
import type { M10AuditEntryContent } from "./audit";
import { createM10CycleAuditCoordinator } from "./audit/coordinator";
import type {
  M10CycleAuditCoordinator,
  M10CycleAuditStatus,
} from "./audit/coordinator";

export type M10ExecutionStatus =
  | "NOT_STARTED"
  | "EXECUTION_STARTED"
  | "EXECUTION_SUCCEEDED"
  | "EXECUTION_FAILED";

export type M10RollbackStatus =
  | "NOT_REQUIRED"
  | "SUCCEEDED"
  | "FAILED"
  | "UNKNOWN";

export interface SelfHealingController {
  executeRecovery(plan: RecoveryPlan, context: ExecutionContext): Promise<RecoveryExecutionResult>;
  getState(): RecoveryState;
  getAttemptCount(): number;
  getAuditCoordinator(): M10CycleAuditCoordinator | undefined;
  bindAuditCoordinator?(coordinator: M10CycleAuditCoordinator): void;
}

export interface SelfHealingControllerDeps {
  audit?: M10CycleAuditCoordinator;
}

export interface ExecutionContext {
  plan: RecoveryPlan;
  permissions: string[];
  actor: string;
  correlationId: string;
  objectiveId?: string;
  taskId?: string;
  evidenceRefs?: EvidenceRef[];
  executeTool: (request: ExecutionRequest) => Promise<unknown>; // M6 executeTool
  createCheckpoint: (opts: Record<string, unknown>) => Promise<CheckpointReference>; // M7 createCheckpoint
  verifyCheckpoint: (ref: CheckpointReference) => Promise<boolean>; // M7 verifyCheckpointIntegrity
  restoreCheckpoint: (ref: CheckpointReference) => Promise<boolean>; // M7 restoreCheckpoint
  evaluate: (input: EvaluationInput) => Promise<{ status: string }>; // M10 evaluation
  getEvidenceBundle: () => Promise<EvidenceBundle>;
}

export interface RecoveryExecutionResult {
  success: boolean;
  finalState: RecoveryState;
  attemptsUsed: number;
  stepsExecuted: number;
  verificationResults: VerificationResult[];
  rollbackPerformed: boolean;
  rollbackStatus?: M10RollbackStatus;
  rollbackError?: string;
  escalated: boolean;
  error?: string;
  executionStatus?: M10ExecutionStatus;
  auditStatus?: M10CycleAuditStatus;
  auditError?: string;
}

export interface VerificationResult {
  stepId: string;
  passed: boolean;
  details: string;
  timestamp: string;
}

const PRE_EXECUTION_STATES: readonly RecoveryState[] = [
  "DIAGNOSING",
  "DIAGNOSIS_COMPLETE",
  "RECOVERY_PLANNED",
  "AUTHORIZATION_CHECK",
];

function serialize(value: unknown): string | null {
  try {
    const serialized = JSON.stringify(value);
    return serialized === undefined ? null : serialized;
  } catch {
    return null;
  }
}

function observedAuthorization(context: ExecutionContext): AuthorizationRef {
  return {
    type: "NONE",
    policyDecision: "OBSERVED_PERMISSIONS_ONLY",
    permissions: [...context.permissions],
    correlationId: context.correlationId,
  };
}

export function createSelfHealingController(
  deps: SelfHealingControllerDeps = {}
): SelfHealingController {
  let currentState: RecoveryState = "FAILURE_DETECTED";
  let attemptCount = 0;
  let coordinator: M10CycleAuditCoordinator | undefined = deps.audit;

  function ensureCoordinator(
    plan: RecoveryPlan,
    context: ExecutionContext
  ): M10CycleAuditCoordinator {
    if (coordinator !== undefined) return coordinator;

    const cycleId = `controller-${context.correlationId}-${Date.now()}-${Math.random()
      .toString(36)
      .slice(2, 8)}`;
    coordinator = createM10CycleAuditCoordinator(createM10AuditLayer(), {
      cycleId,
      attemptId: "1",
      idempotencyKey: `${context.correlationId}:${plan.planId}:1`,
      actor: context.actor,
      objectiveId: context.objectiveId ?? context.correlationId,
      ...(context.taskId !== undefined ? { taskId: context.taskId } : {}),
      correlationId: context.correlationId,
    });
    return coordinator;
  }

  async function executeStep(
    step: RecoveryStep,
    context: ExecutionContext
  ): Promise<{ success: boolean; result?: unknown; error?: string }> {
    try {
      const result = await context.executeTool(step.action);
      return { success: true, result };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : "Unknown error" };
    }
  }

  async function verifyStep(
    step: RecoveryStep,
    context: ExecutionContext,
    stepResult: { success: boolean; result?: unknown; error?: string }
  ): Promise<VerificationResult> {
    const verification = step.verification;
    let passed = false;
    let details = "";

    try {
      switch (verification.type) {
        case "EVALUATION": {
          const expectedOutcome = serialize(verification.expected) ?? "null";
          const observedSource = stepResult.success
            ? stepResult.result
            : { error: stepResult.error ?? "Unknown execution error" };
          const observedOutcome = serialize(observedSource);

          if (observedOutcome === null) {
            passed = false;
            details = "Evaluation unavailable: no reliable observed outcome";
            break;
          }

          const evalResult = await context.evaluate({
            expectedOutcome,
            observedOutcome,
            successCriteria: [
              {
                id: verification.criterionId,
                type: "EXACT_MATCH",
                expected: verification.expected,
                weight: 1,
                required: true,
              },
            ],
            context: {
              taskId: context.taskId ?? context.plan.planId,
              objectiveId: context.objectiveId ?? context.correlationId,
              correlationId: context.correlationId,
              timestamp: new Date().toISOString(),
            },
          });
          passed = evalResult.status === "SUCCESS";
          details = `Evaluation: ${evalResult.status}`;
          break;
        }
        case "CHECKPOINT_INTEGRITY": {
          const checkpointRef = context.plan.checkpointRef;
          if (checkpointRef) {
            passed = await context.verifyCheckpoint(checkpointRef);
            details = `Checkpoint integrity: ${passed ? "valid" : "invalid"}`;
          } else {
            details = "Checkpoint integrity unavailable: no checkpoint reference";
          }
          break;
        }
        case "METRIC_THRESHOLD": {
          passed = false;
          details = "Metric threshold unavailable: no observed metric value";
          break;
        }
        case "POLICY_CHECK": {
          passed = context.permissions.includes("m10:recovery:execute");
          details = `Policy check: ${passed ? "authorized" : "denied"}`;
          break;
        }
      }
    } catch (error) {
      passed = false;
      details = `Verification error: ${error instanceof Error ? error.message : "Unknown"}`;
    }

    return {
      stepId: step.stepId,
      passed,
      details,
      timestamp: new Date().toISOString(),
    };
  }

  return {
    async executeRecovery(
      plan: RecoveryPlan,
      context: ExecutionContext
    ): Promise<RecoveryExecutionResult> {
      const verificationResults: VerificationResult[] = [];
      const activeCoordinator = ensureCoordinator(plan, context);
      let rollbackPerformed = false;
      let rollbackStatus: M10RollbackStatus = "NOT_REQUIRED";
      let rollbackError: string | undefined;
      let escalated = false;
      let error: string | undefined;
      let executionStarted = false;

      function auditError(): string | undefined {
        return activeCoordinator.error?.message;
      }

      function recordTransition(
        state: RecoveryState,
        outcome: "SUCCESS" | "FAILURE" | "ESCALATED",
        details: string
      ): boolean {
        const entry: M10AuditEntryContent = {
          eventType: "STATE_TRANSITION",
          actor: context.actor,
          objectiveId: context.objectiveId ?? context.correlationId,
          taskId: context.taskId ?? plan.planId,
          evidenceRefs: context.evidenceRefs ? [...context.evidenceRefs] : [],
          decision: {
            action: `m10.state.${state}`,
            rationale: details,
            confidence: 1,
          },
          authorization: observedAuthorization(context),
          result: { outcome, details },
          correlationId: context.correlationId,
        };
        return activeCoordinator.record(entry).ok;
      }

      function executionStatus(): M10ExecutionStatus {
        if (currentState === "RECOVERED") return "EXECUTION_SUCCEEDED";
        if (currentState === "RECOVERY_FAILED" || currentState === "ESCALATED") {
          return executionStarted ? "EXECUTION_FAILED" : "NOT_STARTED";
        }
        return executionStarted ? "EXECUTION_STARTED" : "NOT_STARTED";
      }

      function finish(): RecoveryExecutionResult {
        const status = activeCoordinator.status;
        const auditFailure = auditError();
        if (status === "FAILED" && error === undefined) {
          error = `Audit failure: ${auditFailure ?? "unknown error"}`;
        }
        return {
          success: currentState === "RECOVERED",
          finalState: currentState,
          attemptsUsed: attemptCount,
          stepsExecuted: verificationResults.length,
          verificationResults,
          rollbackPerformed,
          rollbackStatus,
          ...(rollbackError !== undefined ? { rollbackError } : {}),
          escalated,
          ...(error !== undefined ? { error } : {}),
          executionStatus: executionStatus(),
          auditStatus: status,
          ...(auditFailure !== undefined ? { auditError: auditFailure } : {}),
        };
      }

      function failClosedForAudit(phase: string): RecoveryExecutionResult {
        if (error === undefined) {
          error = `Audit failure during ${phase}: ${auditError() ?? "unknown error"}`;
        }
        return finish();
      }

      async function performRollback(): Promise<void> {
        const checkpointRef = plan.checkpointRef;
        if (!checkpointRef) {
          rollbackStatus = "NOT_REQUIRED";
          return;
        }

        const attempt = activeCoordinator.record({
          eventType: "ROLLBACK_EXECUTED",
          actor: context.actor,
          objectiveId: context.objectiveId ?? context.correlationId,
          taskId: context.taskId ?? plan.planId,
          evidenceRefs: context.evidenceRefs ? [...context.evidenceRefs] : [],
          decision: {
            action: "m10.recovery.rollbackAttempted",
            rationale: "Rollback requested after failed recovery",
            confidence: 1,
          },
          authorization: observedAuthorization(context),
          result: { outcome: "PENDING", details: "Rollback requested" },
          rollbackCheckpoint: checkpointRef,
          correlationId: context.correlationId,
        });

        let restored = false;
        try {
          restored = await context.restoreCheckpoint(checkpointRef);
        } catch (rollbackFailure) {
          rollbackError =
            rollbackFailure instanceof Error
              ? rollbackFailure.message
              : "Rollback threw an unknown error";
        }

        rollbackPerformed = restored;
        rollbackStatus = restored ? "SUCCEEDED" : "FAILED";
        if (!restored) {
          escalated = true;
          rollbackError ??= "restoreCheckpoint returned false";
        }

        if (attempt.ok) {
          activeCoordinator.record({
            eventType: "ROLLBACK_EXECUTED",
            actor: context.actor,
            objectiveId: context.objectiveId ?? context.correlationId,
            taskId: context.taskId ?? plan.planId,
            evidenceRefs: context.evidenceRefs ? [...context.evidenceRefs] : [],
            decision: {
              action: "m10.recovery.rollbackCompleted",
              rationale: restored ? "Rollback completed" : "Rollback failed",
              confidence: 1,
            },
            authorization: observedAuthorization(context),
            result: {
              outcome: restored ? "SUCCESS" : "FAILURE",
              details: restored
                ? "Checkpoint restored"
                : `Rollback failed: ${rollbackError ?? "unknown error"}`,
            },
            rollbackCheckpoint: checkpointRef,
            correlationId: context.correlationId,
          });
        }
      }

      for (const state of PRE_EXECUTION_STATES) {
        if (!isValidRecoveryTransition(currentState, state)) {
          error = `Invalid state transition: ${currentState} -> ${state}`;
          return finish();
        }
        currentState = state;
        if (!recordTransition(state, "SUCCESS", `Transitioned to ${state}`)) {
          return failClosedForAudit(`state transition to ${state}`);
        }
      }

      const missingPermissions = plan.requiredPermissions.filter(
        (permission) => !context.permissions.includes(permission)
      );
      if (missingPermissions.length > 0) {
        error = `Missing permissions: ${missingPermissions.join(", ")}`;
        escalated = true;
        currentState = "RECOVERY_FAILED";
        if (!recordTransition("RECOVERY_FAILED", "FAILURE", error)) {
          return failClosedForAudit("permission denial");
        }
      } else {
        if (!isValidRecoveryTransition(currentState, "RECOVERY_EXECUTING")) {
          error = `Invalid state transition: ${currentState} -> RECOVERY_EXECUTING`;
          return finish();
        }
        currentState = "RECOVERY_EXECUTING";
        if (
          !recordTransition(
            "RECOVERY_EXECUTING",
            "SUCCESS",
            "Authorization passed; recovery execution started"
          )
        ) {
          return failClosedForAudit("execution start");
        }

        attemptCount = 0;
        let lastStep: RecoveryStep | undefined;
        let lastStepResult:
          | { success: boolean; result?: unknown; error?: string }
          | undefined;

        for (const step of plan.steps) {
          if (attemptCount >= plan.maxAttempts) {
            error = "Max recovery attempts exceeded";
            escalated = true;
            break;
          }

          const startTime = Date.now();
          executionStarted = true;
          const stepResult = await executeStep(step, context);
          lastStep = step;
          lastStepResult = stepResult;
          const verification = await verifyStep(step, context, stepResult);
          verificationResults.push(verification);

          if (!stepResult.success) {
            attemptCount++;

            switch (step.onFailure) {
              case "ROLLBACK": {
                error = `Step ${step.stepId} failed: ${stepResult.error}`;
                await performRollback();
                if (activeCoordinator.status === "FAILED") {
                  return failClosedForAudit("rollback");
                }
                break;
              }
              case "ESCALATE": {
                error = `Step ${step.stepId} failed, escalating: ${stepResult.error}`;
                escalated = true;
                break;
              }
              case "CONTINUE": {
                if (attemptCount >= step.maxRetries) {
                  error = `Step ${step.stepId} max retries exceeded`;
                  escalated = true;
                }
                break;
              }
            }
            if (error) break;
          }

          if (Date.now() - startTime > plan.resourceLimits.maxDurationMs) {
            error = "Step exceeded maximum duration";
            escalated = true;
            break;
          }
        }

        if (!error) {
          if (!isValidRecoveryTransition(currentState, "VERIFYING")) {
            error = `Invalid state transition: ${currentState} -> VERIFYING`;
          } else {
            currentState = "VERIFYING";
            if (
              !recordTransition(
                "VERIFYING",
                "SUCCESS",
                "Recovery steps completed; final verification started"
              )
            ) {
              return failClosedForAudit("final verification start");
            }

            if (lastStep === undefined) {
              error = "No recovery steps to verify";
            } else {
              const finalVerification = await verifyStep(
                lastStep,
                context,
                lastStepResult ?? { success: false, error: "No execution result available" }
              );
              verificationResults.push(finalVerification);

              if (finalVerification.passed) {
                currentState = "RECOVERED";
                if (
                  !recordTransition(
                    "RECOVERED",
                    "SUCCESS",
                    "Final verification passed; recovery completed"
                  )
                ) {
                  return failClosedForAudit("recovery completion");
                }
              } else {
                error = "Final verification failed";
                currentState = "RECOVERY_FAILED";
                const failureRecorded = recordTransition(
                  "RECOVERY_FAILED",
                  "FAILURE",
                  "Final verification failed; recovery not established"
                );
                if (plan.checkpointRef && plan.reversibility !== "IRREVERSIBLE") {
                  await performRollback();
                }
                if (!failureRecorded || activeCoordinator.status === "FAILED") {
                  return failClosedForAudit("recovery failure");
                }
              }
            }
          }
        }
      }

      if (error !== undefined && currentState !== "RECOVERY_FAILED" && currentState !== "RECOVERED") {
        currentState = "RECOVERY_FAILED";
        if (!recordTransition("RECOVERY_FAILED", "FAILURE", error)) {
          return failClosedForAudit("recovery failure");
        }
      }

      if (currentState === "RECOVERY_FAILED") {
        if (!isValidRecoveryTransition(currentState, "ESCALATED")) {
          error ??= "Invalid transition to ESCALATED";
        } else {
          currentState = "ESCALATED";
          escalated = true;
          if (!recordTransition("ESCALATED", "ESCALATED", "Recovery escalated for human intervention")) {
            return failClosedForAudit("escalation");
          }
        }
      }

      return finish();
    },

    getState(): RecoveryState {
      return currentState;
    },

    getAttemptCount(): number {
      return attemptCount;
    },

    getAuditCoordinator(): M10CycleAuditCoordinator | undefined {
      return coordinator;
    },

    bindAuditCoordinator(next: M10CycleAuditCoordinator): void {
      coordinator = next;
    },
  };
}
