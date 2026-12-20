/**
 * M10.1 — Self-healing integration tests (Phase 5: integration hardening).
 *
 * End-to-end failure → diagnosis → recovery → verification cycles through the
 * orchestrator with stubbed M6/M7/evaluation hooks, plus adversarial cases:
 * missing/invalid checkpoints, failed recovery, unverified recovery,
 * missing permissions, exhausted limits, and invalid inputs. Failed or
 * unverified recovery must never be reported as successful.
 */

import {
  createSelfHealingOrchestrator,
  SelfHealingCycleInput,
} from "@/lib/m10/integration";
import {
  FailureSignal,
  FailureType,
  CheckpointReference,
  DiagnosisResult,
  RecoveryPlan,
  RiskLevel,
} from "@/lib/m10/types";
import { EvidenceBundle } from "@/lib/m10/diagnosis";
import { RecoveryContext, RecoveryPlanner, createRecoveryPlanner } from "@/lib/m10/recovery-planner";
import { ExecutionContext } from "@/lib/m10/controller";
import { EvidenceRef, EvidenceId } from "@/lib/m10/evidence";

describe("M10.1 — Self-Healing Integration", () => {
  const TEST_CHECKPOINT: CheckpointReference = {
    checkpointId: "ckpt-1",
    projectId: "proj-1",
    integrityHash: "hash-1",
    timestamp: new Date().toISOString(),
  };

  const makeEvidence = (location: string): EvidenceRef => ({
    refId: "ev-1" as EvidenceId,
    type: "LOG",
    location,
    timestamp: new Date().toISOString(),
    integrityHash: "abc123",
    sizeBytes: 10,
  });

  const makeFailure = (overrides: Partial<FailureSignal> = {}): FailureSignal => ({
    failureId: "fail-1",
    type: "RUNTIME_FAILURE",
    severity: "HIGH",
    evidence: [makeEvidence("timeout: connection timeout after 3000ms")],
    context: { taskId: "task-1", objectiveId: "obj-1", correlationId: "corr-1" },
    timestamp: new Date().toISOString(),
    repeatCount: 0,
    similarFailures: 0,
    escalationLevel: 0,
    ...overrides,
  });

  const makeBundle = (logLocations: string[] = ["timeout: connection timeout after 3000ms"]): EvidenceBundle => ({
    logs: logLocations.map(makeEvidence),
    metrics: [],
    snapshots: [],
    checkpoints: [],
    auditRecords: [],
    memoryRecords: [],
    codeDiffs: [],
  });

  const makeRecoveryContext = (overrides: Partial<RecoveryContext> = {}): RecoveryContext => ({
    failureType: "RUNTIME_FAILURE",
    taskId: "task-1",
    projectId: "proj-1",
    objectiveId: "obj-1",
    availableCheckpoints: [TEST_CHECKPOINT],
    currentPermissions: ["m10:recovery:execute", "m7:checkpoint:restore", "m7:checkpoint:verify"],
    correlationId: "corr-1",
    actor: "agent-1",
    ...overrides,
  });

  interface ExecutionStubs {
    execution: ExecutionContext;
    executeTool: jest.Mock;
    createCheckpoint: jest.Mock;
    verifyCheckpoint: jest.Mock;
    restoreCheckpoint: jest.Mock;
    evaluate: jest.Mock;
  }

  const makeExecution = (overrides: {
    executeToolImpl?: () => Promise<unknown>;
    evaluateStatus?: string;
    verifyCheckpoint?: boolean;
    createCheckpointImpl?: () => Promise<CheckpointReference>;
  } = {}): ExecutionStubs => {
    const executeTool = jest.fn(overrides.executeToolImpl ?? (async () => ({ ok: true })));
    const evaluate = jest.fn(async () => ({ status: overrides.evaluateStatus ?? "SUCCESS" }));
    const verifyCheckpoint = jest.fn(async () => overrides.verifyCheckpoint ?? true);
    const createCheckpoint = jest.fn(
      overrides.createCheckpointImpl ?? (async () => TEST_CHECKPOINT)
    );
    const restoreCheckpoint = jest.fn(async () => true);
    const getEvidenceBundle = jest.fn(async () => makeBundle([]));

    const execution: ExecutionContext = {
      plan: {
        planId: "ctx-plan",
        strategy: "RETRY_WITH_BACKOFF",
        steps: [],
        requiredPermissions: [],
        risk: "LOW",
        reversibility: "PARTIAL",
        checkpointRef: TEST_CHECKPOINT,
        expectedResult: { successCriteria: [], minimumConfidence: 0.7 },
        maxAttempts: 3,
        resourceLimits: {
          maxDurationMs: 300_000,
          maxCpuMs: 60_000,
          maxMemoryBytes: 500_000_000,
          maxNetworkCalls: 50,
        },
        escalationConditions: [],
        createdAt: new Date().toISOString(),
        createdBy: "test",
      },
      permissions: ["m10:recovery:execute", "m7:checkpoint:restore", "m7:checkpoint:verify"],
      actor: "agent-1",
      correlationId: "corr-1",
      executeTool,
      createCheckpoint,
      verifyCheckpoint,
      restoreCheckpoint,
      evaluate,
      getEvidenceBundle,
    };
    return { execution, executeTool, createCheckpoint, verifyCheckpoint, restoreCheckpoint, evaluate };
  };

  const makeInput = (
    stubs: ExecutionStubs,
    overrides: {
      failure?: FailureSignal;
      evidence?: EvidenceBundle;
      context?: RecoveryContext;
    } = {}
  ): SelfHealingCycleInput => ({
    failure: overrides.failure ?? makeFailure(),
    evidence: overrides.evidence ?? makeBundle(),
    context: overrides.context ?? makeRecoveryContext(),
    execution: stubs.execution,
  });

  describe("successful cycle", () => {
    it("recovers end-to-end: failure → diagnosis → plan → execute → verify", async () => {
      const stubs = makeExecution();
      const orchestrator = createSelfHealingOrchestrator();
      const result = await orchestrator.runCycle(makeInput(stubs));

      expect(result.outcome).toBe("RECOVERED");
      expect(result.issues).toEqual([]);
      expect(result.plan).not.toBeNull();
      expect(result.plan?.strategy).toBe("RETRY_WITH_BACKOFF");
      expect(result.execution).not.toBeNull();
      expect(result.execution?.success).toBe(true);
      expect(result.execution?.finalState).toBe("RECOVERED");
      expect(result.execution?.rollbackPerformed).toBe(false);
      expect(result.execution?.escalated).toBe(false);
      expect(result.execution?.verificationResults.length).toBeGreaterThan(0);
      expect(result.execution?.verificationResults.every(v => v.passed)).toBe(true);
      expect(stubs.executeTool).toHaveBeenCalled();
    });

    it("records a complete audit trail for the cycle", async () => {
      const stubs = makeExecution();
      const orchestrator = createSelfHealingOrchestrator();
      const result = await orchestrator.runCycle(makeInput(stubs));

      expect(result.auditEventIds.length).toBeGreaterThanOrEqual(5);
      const entries = orchestrator.getAuditLog().getEntriesByCorrelationId("corr-1");
      expect(entries).toHaveLength(result.auditEventIds.length);
      const types = entries.map(e => e.eventType);
      expect(types).toContain("FAILURE_DETECTED");
      expect(types).toContain("DIAGNOSIS_GENERATED");
      expect(types).toContain("RECOVERY_PLANNED");
      expect(types).toContain("RECOVERY_EXECUTED");
      expect(types).toContain("VERIFICATION_COMPLETED");
    });
  });

  describe("failed and unverified recovery", () => {
    it("rolls back and escalates when a recovery step fails", async () => {
      const stubs = makeExecution({
        executeToolImpl: (() => {
          let calls = 0;
          return async () => {
            calls += 1;
            if (calls >= 2) throw new Error("restore boom");
            return { ok: true };
          };
        })(),
      });
      const orchestrator = createSelfHealingOrchestrator();
      const input = makeInput(stubs, {
        failure: makeFailure({
          type: "REGRESSION",
          evidence: [makeEvidence("previously passed, worked before")],
        }),
        evidence: makeBundle(["previously passed, worked before"]),
        context: makeRecoveryContext({ failureType: "REGRESSION" }),
      });
      const result = await orchestrator.runCycle(input);

      expect(result.plan?.strategy).toBe("ROLLBACK_TO_CHECKPOINT");
      expect(result.outcome).toBe("ESCALATED");
      expect(result.execution?.success).toBe(false);
      expect(result.execution?.rollbackPerformed).toBe(true);
      expect(result.execution?.escalated).toBe(true);
      expect(stubs.restoreCheckpoint).toHaveBeenCalledWith(TEST_CHECKPOINT);
    });

    it("never reports success when verification fails", async () => {
      const stubs = makeExecution({ evaluateStatus: "FAILURE" });
      const orchestrator = createSelfHealingOrchestrator();
      const result = await orchestrator.runCycle(makeInput(stubs));

      expect(result.outcome).toBe("ESCALATED");
      expect(result.execution?.success).toBe(false);
      expect(result.execution?.finalState).not.toBe("RECOVERED");
      // Failed final verification triggers rollback against the checkpoint.
      expect(result.execution?.rollbackPerformed).toBe(true);
      expect(result.issues.length).toBeGreaterThan(0);
    });
  });

  describe("escalation without execution", () => {
    it("escalates ESCALATE_TO_HUMAN strategies without executing", async () => {
      const stubs = makeExecution();
      const orchestrator = createSelfHealingOrchestrator();
      const input = makeInput(stubs, {
        failure: makeFailure({ type: "TEST_FAILURE", evidence: [makeEvidence("test output")] }),
        evidence: makeBundle([]),
        context: makeRecoveryContext({ failureType: "TEST_FAILURE", availableCheckpoints: [] }),
      });
      const result = await orchestrator.runCycle(input);

      expect(result.plan?.strategy).toBe("ESCALATE_TO_HUMAN");
      expect(result.outcome).toBe("ESCALATED");
      expect(result.execution).toBeNull();
      expect(stubs.executeTool).not.toHaveBeenCalled();
    });

    it("escalates on missing permissions without executing", async () => {
      const stubs = makeExecution();
      const orchestrator = createSelfHealingOrchestrator();
      const input = makeInput(stubs, {
        context: makeRecoveryContext({ currentPermissions: [] }),
      });
      const result = await orchestrator.runCycle(input);

      expect(result.outcome).toBe("ESCALATED");
      expect(result.execution).toBeNull();
      expect(stubs.executeTool).not.toHaveBeenCalled();
      expect(result.issues.some(i => i.message.includes("m10:recovery:execute"))).toBe(true);
    });

    it("escalates when checkpoint verification fails without executing", async () => {
      const stubs = makeExecution({ verifyCheckpoint: false });
      const orchestrator = createSelfHealingOrchestrator();
      const result = await orchestrator.runCycle(makeInput(stubs));

      expect(result.outcome).toBe("ESCALATED");
      expect(result.execution).toBeNull();
      expect(stubs.executeTool).not.toHaveBeenCalled();
      expect(stubs.verifyCheckpoint).toHaveBeenCalled();
      expect(result.issues.some(i => i.path === "plan.checkpointRef")).toBe(true);
    });

    it("escalates when no checkpoint exists and creation fails", async () => {
      const stubs = makeExecution({
        createCheckpointImpl: async () => {
          throw new Error("m7 down");
        },
      });
      const orchestrator = createSelfHealingOrchestrator();
      const input = makeInput(stubs, {
        context: makeRecoveryContext({ availableCheckpoints: [] }),
      });
      const result = await orchestrator.runCycle(input);

      expect(result.outcome).toBe("ESCALATED");
      expect(result.execution).toBeNull();
      expect(stubs.executeTool).not.toHaveBeenCalled();
    });

    it("escalates IRREVERSIBLE plans without autonomous execution", async () => {
      const stubs = makeExecution();
      const realPlanner = createRecoveryPlanner();
      const irreversiblePlanner: RecoveryPlanner = {
        plan: (diagnosis: DiagnosisResult, context: RecoveryContext): RecoveryPlan => ({
          ...realPlanner.plan(diagnosis, context),
          reversibility: "IRREVERSIBLE",
          risk: "CRITICAL" as RiskLevel,
        }),
        validatePlan: (plan: RecoveryPlan, permissions: string[]) =>
          realPlanner.validatePlan(plan, permissions),
      };
      const orchestrator = createSelfHealingOrchestrator({ planner: irreversiblePlanner });
      const result = await orchestrator.runCycle(makeInput(stubs));

      expect(result.outcome).toBe("ESCALATED");
      expect(result.execution).toBeNull();
      expect(stubs.executeTool).not.toHaveBeenCalled();
      expect(result.issues.some(i => i.message.includes("human approval"))).toBe(true);
    });
  });

  describe("invalid inputs and plans", () => {
    it("rejects invalid failure signals without executing", async () => {
      const stubs = makeExecution();
      const orchestrator = createSelfHealingOrchestrator();
      const input = makeInput(stubs, {
        failure: makeFailure({
          failureId: "",
          type: "BOGUS_TYPE" as unknown as FailureType,
          evidence: [],
        }),
      });
      const result = await orchestrator.runCycle(input);

      expect(result.outcome).toBe("REJECTED");
      expect(result.plan).toBeNull();
      expect(result.execution).toBeNull();
      expect(stubs.executeTool).not.toHaveBeenCalled();
      expect(result.issues.length).toBeGreaterThanOrEqual(3);
      // Detection itself is still audited.
      expect(result.auditEventIds).toHaveLength(1);
    });

    it("rejects plans with no steps without executing", async () => {
      const stubs = makeExecution();
      const realPlanner = createRecoveryPlanner();
      const emptyPlanner: RecoveryPlanner = {
        plan: (diagnosis: DiagnosisResult, context: RecoveryContext): RecoveryPlan => ({
          ...realPlanner.plan(diagnosis, context),
          steps: [],
        }),
        validatePlan: (plan: RecoveryPlan, permissions: string[]) =>
          realPlanner.validatePlan(plan, permissions),
      };
      const orchestrator = createSelfHealingOrchestrator({ planner: emptyPlanner });
      const result = await orchestrator.runCycle(makeInput(stubs));

      expect(result.outcome).toBe("REJECTED");
      expect(result.execution).toBeNull();
      expect(stubs.executeTool).not.toHaveBeenCalled();
      expect(result.issues.some(i => i.path === "plan.steps")).toBe(true);
    });
  });

  describe("limits validation", () => {
    it("enforces max recovery attempts end-to-end", async () => {
      const stubs = makeExecution({
        executeToolImpl: async () => {
          throw new Error("persistent tool failure");
        },
      });
      const realPlanner = createRecoveryPlanner();
      const step = (id: string) => ({
        stepId: id,
        action: {
          toolId: "m10.recovery.execute",
          input: { action: "retry" },
          context: { operationId: `op-${id}`, caller: "agent-1", correlationId: "corr-1" },
        },
        verification: {
          criterionId: `${id}-ok`,
          type: "EVALUATION" as const,
          expected: { status: "SUCCESS" },
        },
        onFailure: "CONTINUE" as const,
        maxRetries: 5,
      });
      const manyStepPlanner: RecoveryPlanner = {
        plan: (diagnosis: DiagnosisResult, context: RecoveryContext): RecoveryPlan => ({
          ...realPlanner.plan(diagnosis, context),
          steps: [step("s1"), step("s2"), step("s3"), step("s4")],
          maxAttempts: 3,
        }),
        validatePlan: () => ({
          valid: true,
          errors: [],
          missingPermissions: [],
          riskAssessment: "LOW" as RiskLevel,
        }),
      };
      const orchestrator = createSelfHealingOrchestrator({ planner: manyStepPlanner });
      const result = await orchestrator.runCycle(makeInput(stubs));

      expect(result.outcome).toBe("ESCALATED");
      expect(result.execution?.success).toBe(false);
      expect(result.execution?.attemptsUsed).toBe(3);
      expect(result.execution?.error).toContain("Max recovery attempts exceeded");
    });
  });
});
