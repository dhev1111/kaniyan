/**
 * M10.3 — Self-Healing Integration Orchestrator
 *
 * One in-memory cycle authority coordinates failure detection, diagnosis,
 * planning, checkpoint preparation, execution, verification, and audit. A
 * cycle whose audit trail cannot be written fails closed before execution and
 * reports audit failure without pretending the recovery succeeded.
 */

import {
  FailureSignal,
  FailureType,
  FailureSeverity,
  RecoveryPlan,
  CheckpointReference,
  ValidationIssue,
  createValidationIssue,
} from "../types";
import type { AuthorizationRef } from "../types";
import { DiagnosisEngine, EvidenceBundle } from "../diagnosis";
import { createDiagnosisEngine } from "../diagnosis";
import { RecoveryPlanner, RecoveryContext } from "../recovery-planner";
import { createRecoveryPlanner } from "../recovery-planner";
import {
  SelfHealingController,
  ExecutionContext,
  RecoveryExecutionResult,
  M10ExecutionStatus,
} from "../controller";
import { createSelfHealingController } from "../controller";
import { createM10AuditLayer } from "../audit";
import type { M10AuditEntryContent, M10AuditLayer } from "../audit";
import { createM10CycleAuditCoordinator } from "../audit/coordinator";
import type {
  M10CycleAuditCoordinator,
  M10CycleAuditStatus,
} from "../audit/coordinator";
import {
  escalationTriggeredAudit,
  failureDetectedAudit,
  recoveryExecutedAudit,
  recoveryPlannedAudit,
  verificationCompletedAudit,
  diagnosisGeneratedAudit,
} from "./audit-mapping";
import type { IntegrationAuditSubject } from "./audit-mapping";
import { createM10AuditCompatibilityView } from "./audit-view";
import type { M10AuditCompatibilityView } from "./audit-view";

export type SelfHealingOutcome =
  | "RECOVERED"
  | "ESCALATED"
  | "REJECTED"
  | "AUDIT_FAILED"
  | "OUTCOME_UNKNOWN";

export type SelfHealingLifecycle =
  | "NOT_STARTED"
  | "EXECUTION_STARTED"
  | "EXECUTION_SUCCEEDED"
  | "EXECUTION_FAILED"
  | "AUDIT_FAILED"
  | "OUTCOME_UNKNOWN";

export type SelfHealingExecutionStatus = M10ExecutionStatus | "OUTCOME_UNKNOWN";

export interface SelfHealingCycleInput {
  failure: FailureSignal;
  evidence: EvidenceBundle;
  context: RecoveryContext;
  execution: ExecutionContext;
  cycleId?: string;
  attemptId?: string;
  idempotencyKey?: string;
}

export interface SelfHealingOrchestratorDeps {
  diagnosis?: DiagnosisEngine;
  planner?: RecoveryPlanner;
  controller?: SelfHealingController;
  audit?: M10AuditLayer;
}

export interface SelfHealingCycleResult {
  readonly outcome: SelfHealingOutcome;
  readonly lifecycle: SelfHealingLifecycle;
  readonly executionStatus: SelfHealingExecutionStatus;
  readonly auditStatus: M10CycleAuditStatus;
  readonly auditError?: string;
  readonly plan: RecoveryPlan | null;
  readonly execution: RecoveryExecutionResult | null;
  readonly auditEventIds: readonly string[];
  readonly issues: readonly ValidationIssue[];
  readonly cycleId: string;
  readonly attemptId: string;
  readonly idempotencyKey: string;
  readonly replayed: boolean;
}

export interface SelfHealingOrchestrator {
  runCycle(input: SelfHealingCycleInput): Promise<SelfHealingCycleResult>;
  getAuditLayer(): M10AuditLayer;
  getAuditLog(): M10AuditCompatibilityView;
}

interface CycleIdentity {
  cycleId: string;
  attemptId: string;
  idempotencyKey: string;
}

interface CycleRecord {
  promise: Promise<SelfHealingCycleResult>;
}

const KNOWN_FAILURE_TYPES: readonly FailureType[] = [
  "RUNTIME_FAILURE",
  "TEST_FAILURE",
  "BUILD_FAILURE",
  "REGRESSION",
  "TIMEOUT",
  "UNEXPECTED_OUTPUT",
  "POLICY_VIOLATION",
  "DEGRADED_PERFORMANCE",
  "REPEATED_FAILURE",
];

const KNOWN_SEVERITIES: readonly FailureSeverity[] = [
  "LOW",
  "MEDIUM",
  "HIGH",
  "CRITICAL",
];

function validateCycleFailure(failure: FailureSignal): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  if (!failure.failureId) {
    issues.push(createValidationIssue("failure.failureId", "Failure ID is required"));
  }
  if (!KNOWN_FAILURE_TYPES.includes(failure.type)) {
    issues.push(createValidationIssue("failure.type", `Unknown failure type: ${failure.type}`));
  }
  if (!KNOWN_SEVERITIES.includes(failure.severity)) {
    issues.push(createValidationIssue("failure.severity", `Invalid severity: ${failure.severity}`));
  }
  if (!failure.evidence || failure.evidence.length === 0) {
    issues.push(createValidationIssue("failure.evidence", "At least one evidence reference is required"));
  }
  if (!failure.context || !failure.context.taskId) {
    issues.push(createValidationIssue("failure.context.taskId", "Task ID is required in failure context"));
  }
  return issues;
}

function validateCycleIdentity(
  input: SelfHealingCycleInput,
  identity: CycleIdentity
): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const { failure, context } = input;

  if (input.cycleId !== undefined && input.cycleId.trim().length === 0) {
    issues.push(createValidationIssue("cycleId", "Cycle ID must be a non-empty string"));
  }
  if (input.attemptId !== undefined && input.attemptId.trim().length === 0) {
    issues.push(createValidationIssue("attemptId", "Attempt ID must be a non-empty string"));
  }
  if (input.idempotencyKey !== undefined && input.idempotencyKey.trim().length === 0) {
    issues.push(createValidationIssue("idempotencyKey", "Idempotency key must be a non-empty string"));
  }
  if (failure.context.correlationId !== context.correlationId) {
    issues.push(
      createValidationIssue(
        "failure.context.correlationId",
        `Failure correlation ID ${failure.context.correlationId} does not match recovery context ${context.correlationId}`
      )
    );
  }
  if (failure.context.objectiveId !== context.objectiveId) {
    issues.push(
      createValidationIssue(
        "failure.context.objectiveId",
        `Failure objective ID ${failure.context.objectiveId} does not match recovery context ${context.objectiveId}`
      )
    );
  }
  if (failure.context.taskId !== context.taskId) {
    issues.push(
      createValidationIssue(
        "failure.context.taskId",
        `Failure task ID ${failure.context.taskId} does not match recovery context ${context.taskId}`
      )
    );
  }

  void identity;
  return issues;
}

function observedAuthorization(context: RecoveryContext): AuthorizationRef {
  return {
    type: "NONE",
    policyDecision: "OBSERVED_PERMISSIONS_ONLY",
    permissions: [...context.currentPermissions],
    correlationId: context.correlationId,
  };
}

function inferredExecutionStatus(
  execution: RecoveryExecutionResult
): M10ExecutionStatus {
  if (execution.executionStatus !== undefined) return execution.executionStatus;
  if (execution.success) return "EXECUTION_SUCCEEDED";
  if (execution.stepsExecuted > 0 || execution.attemptsUsed > 0) {
    return "EXECUTION_FAILED";
  }
  return "NOT_STARTED";
}

function lifecycleForExecution(
  status: SelfHealingExecutionStatus
): SelfHealingLifecycle {
  return status;
}

export function createSelfHealingOrchestrator(
  deps: SelfHealingOrchestratorDeps = {}
): SelfHealingOrchestrator {
  const diagnosis: DiagnosisEngine = deps.diagnosis ?? createDiagnosisEngine();
  const planner: RecoveryPlanner = deps.planner ?? createRecoveryPlanner();
  const audit: M10AuditLayer = deps.audit ?? createM10AuditLayer();
  const auditView = createM10AuditCompatibilityView(audit);
  const cycles = new Map<string, CycleRecord>();
  let cycleQueue: Promise<void> = Promise.resolve();

  function deriveIdentity(input: SelfHealingCycleInput): CycleIdentity {
    const attemptId = input.attemptId ?? "1";
    const idempotencyKey =
      input.idempotencyKey ??
      `${input.context.correlationId}:${input.failure.failureId}:${attemptId}`;
    const cycleId = input.cycleId ?? idempotencyKey;
    return { cycleId, attemptId, idempotencyKey };
  }

  function enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = cycleQueue.then(task, task);
    cycleQueue = run.then(
      () => undefined,
      () => undefined
    );
    return run;
  }

  async function executeCycle(
    input: SelfHealingCycleInput,
    identity: CycleIdentity,
    coordinator: M10CycleAuditCoordinator,
    progress: { executionStarted: boolean }
  ): Promise<SelfHealingCycleResult> {
    const { failure, evidence, context, execution } = input;
    const auditSubject: IntegrationAuditSubject = {
      actor: context.actor,
      objectiveId: context.objectiveId,
      ...(context.taskId !== undefined ? { taskId: context.taskId } : {}),
      evidenceRefs: failure.evidence,
      correlationId: context.correlationId,
      authorization: observedAuthorization(context),
    };

    function makeResult(
      outcome: SelfHealingOutcome,
      lifecycle: SelfHealingLifecycle,
      executionStatus: SelfHealingExecutionStatus,
      plan: RecoveryPlan | null,
      executionResult: RecoveryExecutionResult | null,
      issues: readonly ValidationIssue[],
      auditDetail?: string
    ): SelfHealingCycleResult {
      const failureDetail = auditDetail ?? coordinator.error?.message;
      return {
        outcome,
        lifecycle,
        executionStatus,
        auditStatus: coordinator.status,
        ...(failureDetail !== undefined ? { auditError: failureDetail } : {}),
        plan,
        execution: executionResult,
        auditEventIds: coordinator.eventIds,
        issues,
        cycleId: identity.cycleId,
        attemptId: identity.attemptId,
        idempotencyKey: identity.idempotencyKey,
        replayed: false,
      };
    }

    function record(entry: M10AuditEntryContent): boolean {
      return coordinator.record(entry).ok;
    }

    function auditFailed(
      phase: string,
      plan: RecoveryPlan | null,
      executionResult: RecoveryExecutionResult | null,
      issues: readonly ValidationIssue[] = [],
      detail?: string
    ): SelfHealingCycleResult {
      const reason =
        detail ?? coordinator.error?.message ?? "Audit write failed";
      const result = makeResult(
        "AUDIT_FAILED",
        "AUDIT_FAILED",
        executionResult !== null
          ? inferredExecutionStatus(executionResult)
          : "NOT_STARTED",
        plan,
        executionResult,
        [
          ...issues,
          createValidationIssue("audit", `Audit failure during ${phase}: ${reason}`),
        ],
        reason
      );
      return { ...result, auditStatus: "FAILED", auditError: reason };
    }

    function reject(
      plan: RecoveryPlan | null,
      issues: readonly ValidationIssue[]
    ): SelfHealingCycleResult {
      return makeResult("REJECTED", "NOT_STARTED", "NOT_STARTED", plan, null, issues);
    }

    function escalate(
      plan: RecoveryPlan | null,
      issues: readonly ValidationIssue[]
    ): SelfHealingCycleResult {
      return makeResult("ESCALATED", "NOT_STARTED", "NOT_STARTED", plan, null, issues);
    }

    const identityIssues = validateCycleIdentity(input, identity);
    if (identityIssues.length > 0) {
      return reject(null, identityIssues);
    }

    const signalIssues = validateCycleFailure(failure);
    if (!record(failureDetectedAudit(auditSubject, failure.type, failure.severity))) {
      return auditFailed("failure detection", null, null, signalIssues);
    }
    if (signalIssues.length > 0) {
      return reject(null, signalIssues);
    }

    const diagnosisResult = diagnosis.diagnose(failure, evidence);
    if (
      !record(
        diagnosisGeneratedAudit(
          auditSubject,
          diagnosisResult.primaryHypothesis?.confidence ?? 0
        )
      )
    ) {
      return auditFailed("diagnosis audit", null, null);
    }
    if (!diagnosisResult.primaryHypothesis) {
      return reject(null, [
        createValidationIssue("diagnosis", "No primary hypothesis; cannot plan recovery"),
      ]);
    }

    const plan = planner.plan(diagnosisResult, context);
    if (
      !record(
        recoveryPlannedAudit(
          auditSubject,
          plan.planId,
          plan.strategy,
          plan.checkpointRef ?? undefined
        )
      )
    ) {
      return auditFailed("recovery plan audit", plan, null);
    }

    if (plan.steps.length === 0) {
      return reject(plan, [
        createValidationIssue("plan.steps", "Recovery plan has no steps; nothing to execute"),
      ]);
    }

    if (plan.strategy === "ESCALATE_TO_HUMAN") {
      const reason = `Strategy ESCALATE_TO_HUMAN requires human intervention (${diagnosisResult.primaryHypothesis.description})`;
      if (!record(escalationTriggeredAudit(auditSubject, reason))) {
        return auditFailed("escalation audit", plan, null);
      }
      return escalate(plan, [createValidationIssue("plan.strategy", reason)]);
    }

    if (plan.reversibility === "IRREVERSIBLE") {
      const reason =
        "IRREVERSIBLE plan requires explicit human approval; autonomous execution denied";
      if (!record(escalationTriggeredAudit(auditSubject, reason))) {
        return auditFailed("escalation audit", plan, null);
      }
      return escalate(plan, [createValidationIssue("plan.reversibility", reason)]);
    }

    const planCheck = planner.validatePlan(plan, context.currentPermissions);
    if (!planCheck.valid) {
      const issues: ValidationIssue[] = [
        ...planCheck.missingPermissions.map((permission) =>
          createValidationIssue(
            "plan.requiredPermissions",
            `Missing required permission: ${permission}`
          )
        ),
        ...planCheck.errors.map((error) => createValidationIssue("plan", error)),
      ];
      if (planCheck.missingPermissions.length > 0) {
        const reason = `PERMISSION_DENIED: ${planCheck.missingPermissions.join(", ")}`;
        if (!record(escalationTriggeredAudit(auditSubject, reason))) {
          return auditFailed("escalation audit", plan, null, issues);
        }
        return escalate(plan, issues);
      }
      return reject(plan, issues);
    }

    let checkpointRef: CheckpointReference | null = plan.checkpointRef;
    let checkpointCreated = false;
    if (!checkpointRef) {
      try {
        checkpointRef = await execution.createCheckpoint({
          planId: plan.planId,
          strategy: plan.strategy,
          correlationId: context.correlationId,
        });
        checkpointCreated = true;
      } catch {
        checkpointRef = null;
      }
    }

    let checkpointVerified = false;
    if (checkpointRef) {
      try {
        checkpointVerified = await execution.verifyCheckpoint(checkpointRef);
      } catch {
        checkpointVerified = false;
      }
    }

    if (!checkpointRef) {
      const reason =
        "No checkpoint available for recovery; refusing to execute without rollback (threat-model #4)";
      if (
        !record({
          eventType: "CHECKPOINT_CREATED",
          actor: context.actor,
          objectiveId: context.objectiveId,
          ...(context.taskId !== undefined ? { taskId: context.taskId } : {}),
          evidenceRefs: failure.evidence,
          decision: {
            action: "m10.checkpoint.creationFailed",
            rationale: reason,
            confidence: 1,
          },
          authorization: observedAuthorization(context),
          result: { outcome: "FAILURE", details: reason },
          correlationId: context.correlationId,
        })
      ) {
        return auditFailed("checkpoint creation audit", plan, null);
      }
      if (!record(escalationTriggeredAudit(auditSubject, reason))) {
        return auditFailed("escalation audit", plan, null);
      }
      return escalate(plan, [createValidationIssue("plan.checkpointRef", reason)]);
    }

    if (!checkpointVerified) {
      const reason =
        "Checkpoint integrity verification failed; refusing to execute against an unverified checkpoint";
      if (
        !record({
          eventType: "STATE_TRANSITION",
          actor: context.actor,
          objectiveId: context.objectiveId,
          ...(context.taskId !== undefined ? { taskId: context.taskId } : {}),
          evidenceRefs: failure.evidence,
          decision: {
            action: "m10.checkpoint.verificationFailed",
            rationale: reason,
            confidence: 1,
          },
          authorization: observedAuthorization(context),
          result: { outcome: "FAILURE", details: reason },
          rollbackCheckpoint: checkpointRef,
          correlationId: context.correlationId,
        })
      ) {
        return auditFailed("checkpoint verification audit", plan, null);
      }
      if (!record(escalationTriggeredAudit(auditSubject, reason))) {
        return auditFailed("escalation audit", plan, null);
      }
      return escalate(plan, [createValidationIssue("plan.checkpointRef", reason)]);
    }

    if (checkpointCreated) {
      if (
        !record({
          eventType: "CHECKPOINT_CREATED",
          actor: context.actor,
          objectiveId: context.objectiveId,
          ...(context.taskId !== undefined ? { taskId: context.taskId } : {}),
          evidenceRefs: failure.evidence,
          decision: {
            action: "m10.checkpoint.created",
            rationale: "Recovery checkpoint created before execution",
            confidence: 1,
          },
          authorization: observedAuthorization(context),
          result: {
            outcome: "SUCCESS",
            details: `Checkpoint ${checkpointRef.checkpointId} created`,
          },
          rollbackCheckpoint: checkpointRef,
          correlationId: context.correlationId,
        })
      ) {
        return auditFailed("checkpoint creation audit", plan, null);
      }
    }

    if (
      !record({
        eventType: "STATE_TRANSITION",
        actor: context.actor,
        objectiveId: context.objectiveId,
        ...(context.taskId !== undefined ? { taskId: context.taskId } : {}),
        evidenceRefs: failure.evidence,
        decision: {
          action: "m10.checkpoint.verified",
          rationale: "Recovery checkpoint integrity verified before execution",
          confidence: 1,
        },
        authorization: observedAuthorization(context),
        result: {
          outcome: "SUCCESS",
          details: `Checkpoint ${checkpointRef.checkpointId} verified`,
        },
        rollbackCheckpoint: checkpointRef,
        correlationId: context.correlationId,
      })
    ) {
      return auditFailed("checkpoint verification audit", plan, null);
    }

    const executablePlan: RecoveryPlan = { ...plan, checkpointRef };
    const executionContext: ExecutionContext = {
      ...execution,
      objectiveId: context.objectiveId,
      taskId: context.taskId,
      evidenceRefs: failure.evidence,
    };
    const controller: SelfHealingController =
      deps.controller ?? createSelfHealingController({ audit: coordinator });
    if (deps.controller !== undefined) {
      deps.controller.bindAuditCoordinator?.(coordinator);
    }

    let executionResult: RecoveryExecutionResult;
    progress.executionStarted = true;
    try {
      executionResult = await controller.executeRecovery(executablePlan, executionContext);
    } catch (controllerError) {
      const message =
        controllerError instanceof Error
          ? controllerError.message
          : "Unknown controller failure";
      return makeResult(
        "OUTCOME_UNKNOWN",
        "OUTCOME_UNKNOWN",
        "OUTCOME_UNKNOWN",
        plan,
        null,
        [
          createValidationIssue(
            "execution",
            `Execution outcome unknown after controller failure: ${message}`
          ),
        ]
      );
    }

    const controllerExecutionStatus = inferredExecutionStatus(executionResult);
    if (executionResult.auditStatus === "FAILED" || coordinator.status === "FAILED") {
      return auditFailed(
        "controller execution audit",
        plan,
        executionResult,
        [],
        executionResult.auditError ?? coordinator.error?.message
      );
    }

    for (const verification of executionResult.verificationResults) {
      if (!record(recoveryExecutedAudit(auditSubject, verification.stepId, verification.passed))) {
        return auditFailed("recovery execution audit", plan, executionResult);
      }
    }

    const verifications = executionResult.verificationResults;
    const finalVerification = verifications[verifications.length - 1];
    const verified =
      executionResult.success &&
      executionResult.finalState === "RECOVERED" &&
      verifications.length > 0 &&
      finalVerification !== undefined &&
      finalVerification.passed;

    if (
      !record(verificationCompletedAudit(auditSubject, verified, checkpointRef))
    ) {
      return auditFailed("verification audit", plan, executionResult);
    }

    if (verified) {
      return makeResult(
        "RECOVERED",
        lifecycleForExecution(controllerExecutionStatus),
        controllerExecutionStatus,
        plan,
        executionResult,
        []
      );
    }

    const reason =
      executionResult.error ??
      "Recovery did not verify; escalating for human intervention";
    if (!record(escalationTriggeredAudit(auditSubject, reason))) {
      return auditFailed("escalation audit", plan, executionResult, [
        createValidationIssue("execution", reason),
      ]);
    }

    return makeResult(
      "ESCALATED",
      lifecycleForExecution(controllerExecutionStatus),
      controllerExecutionStatus,
      plan,
      executionResult,
      [createValidationIssue("execution", reason)]
    );
  }

  async function runCycle(
    input: SelfHealingCycleInput
  ): Promise<SelfHealingCycleResult> {
    const identity = deriveIdentity(input);
    const existing = cycles.get(identity.idempotencyKey);
    if (existing !== undefined) {
      const result = await existing.promise;
      return { ...result, replayed: true };
    }

    const coordinator = createM10CycleAuditCoordinator(audit, {
      cycleId: identity.cycleId,
      attemptId: identity.attemptId,
      idempotencyKey: identity.idempotencyKey,
      actor: input.context.actor,
      objectiveId: input.context.objectiveId,
      ...(input.context.taskId !== undefined ? { taskId: input.context.taskId } : {}),
      correlationId: input.context.correlationId,
    });
    const progress = { executionStarted: false };

    const promise = enqueue(async () => {
      try {
        return await executeCycle(input, identity, coordinator, progress);
      } catch (error) {
        const message = error instanceof Error ? error.message : "Unknown failure";
        const auditFailure = coordinator.error?.message;
        const common = {
          auditStatus: coordinator.status,
          ...(auditFailure !== undefined ? { auditError: auditFailure } : {}),
          plan: null,
          execution: null,
          auditEventIds: coordinator.eventIds,
          cycleId: identity.cycleId,
          attemptId: identity.attemptId,
          idempotencyKey: identity.idempotencyKey,
          replayed: false,
        };
        if (!progress.executionStarted) {
          return {
            ...common,
            outcome: "REJECTED" as const,
            lifecycle: "NOT_STARTED" as const,
            executionStatus: "NOT_STARTED" as const,
            issues: [
              createValidationIssue(
                "cycle",
                `Self-healing cycle failed before execution: ${message}`
              ),
            ],
          };
        }
        return {
          ...common,
          outcome: "OUTCOME_UNKNOWN" as const,
          lifecycle: "OUTCOME_UNKNOWN" as const,
          executionStatus: "OUTCOME_UNKNOWN" as const,
          issues: [
            createValidationIssue(
              "cycle",
              `Self-healing outcome unknown after unexpected failure: ${message}`
            ),
          ],
        };
      }
    });

    cycles.set(identity.idempotencyKey, { promise });
    return promise;
  }

  return {
    runCycle,
    getAuditLayer(): M10AuditLayer {
      return audit;
    },
    getAuditLog(): M10AuditCompatibilityView {
      return auditView;
    },
  };
}
