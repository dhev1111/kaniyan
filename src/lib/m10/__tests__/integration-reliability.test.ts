import {
  createM10AuditLayer,
  validateCanonicalM10AuditEntry,
} from "@/lib/m10/audit";
import type { M10AuditLayer } from "@/lib/m10/audit";
import {
  createSelfHealingOrchestrator,
  SelfHealingCycleInput,
} from "@/lib/m10/integration";
import {
  CheckpointReference,
  FailureSignal,
  RecoveryPlan,
} from "@/lib/m10/types";
import { EvidenceBundle } from "@/lib/m10/diagnosis";
import {
  RecoveryContext,
  RecoveryPlanner,
  createRecoveryPlanner,
} from "@/lib/m10/recovery-planner";
import { ExecutionContext } from "@/lib/m10/controller";
import { EvidenceRef, EvidenceId } from "@/lib/m10/evidence";

const TEST_CHECKPOINT: CheckpointReference = {
  checkpointId: "ckpt-1",
  projectId: "proj-1",
  integrityHash: "hash-1",
  timestamp: "2026-01-01T00:00:00.000Z",
};

function makeEvidence(location = "timeout: connection timeout after 3000ms"): EvidenceRef {
  return {
    refId: "ev-1" as EvidenceId,
    type: "LOG",
    location,
    timestamp: "2026-01-01T00:00:00.000Z",
    integrityHash: "abc123",
    sizeBytes: 10,
  };
}

function makeFailure(overrides: Partial<FailureSignal> = {}): FailureSignal {
  return {
    failureId: "fail-1",
    type: "RUNTIME_FAILURE",
    severity: "HIGH",
    evidence: [makeEvidence()],
    context: { taskId: "task-1", objectiveId: "obj-1", correlationId: "corr-1" },
    timestamp: "2026-01-01T00:00:00.000Z",
    repeatCount: 0,
    similarFailures: 0,
    escalationLevel: 0,
    ...overrides,
  };
}

function makeBundle(): EvidenceBundle {
  return {
    logs: [makeEvidence()],
    metrics: [],
    snapshots: [],
    checkpoints: [],
    auditRecords: [],
    memoryRecords: [],
    codeDiffs: [],
  };
}

function makeContext(overrides: Partial<RecoveryContext> = {}): RecoveryContext {
  return {
    failureType: "RUNTIME_FAILURE",
    taskId: "task-1",
    projectId: "proj-1",
    objectiveId: "obj-1",
    availableCheckpoints: [TEST_CHECKPOINT],
    currentPermissions: ["m10:recovery:execute", "m7:checkpoint:restore", "m7:checkpoint:verify"],
    correlationId: "corr-1",
    actor: "agent-1",
    ...overrides,
  };
}

interface Stubs {
  execution: ExecutionContext;
  executeTool: jest.Mock;
  evaluate: jest.Mock;
  restoreCheckpoint: jest.Mock;
}

function makeExecution(overrides: {
  executeToolImpl?: () => Promise<unknown>;
  evaluateImpl?: (input: { expectedOutcome: string; observedOutcome: string }) => Promise<{ status: string }>;
  restoreCheckpointImpl?: () => Promise<boolean>;
} = {}): Stubs {
  const executeTool = jest.fn(overrides.executeToolImpl ?? (async () => ({ status: "SUCCESS" })));
  const evaluate = jest.fn(
    overrides.evaluateImpl ?? (async () => ({ status: "SUCCESS" }))
  );
  const restoreCheckpoint = jest.fn(overrides.restoreCheckpointImpl ?? (async () => true));

  return {
    executeTool,
    evaluate,
    restoreCheckpoint,
    execution: {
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
        createdAt: "2026-01-01T00:00:00.000Z",
        createdBy: "test",
      },
      permissions: ["m10:recovery:execute", "m7:checkpoint:restore", "m7:checkpoint:verify"],
      actor: "agent-1",
      correlationId: "corr-1",
      executeTool,
      createCheckpoint: async () => TEST_CHECKPOINT,
      verifyCheckpoint: async () => true,
      restoreCheckpoint,
      evaluate,
      getEvidenceBundle: async () => makeBundle(),
    },
  };
}

function makeInput(
  stubs: Stubs,
  overrides: Partial<SelfHealingCycleInput> = {}
): SelfHealingCycleInput {
  return {
    failure: makeFailure(),
    evidence: makeBundle(),
    context: makeContext(),
    execution: stubs.execution,
    ...overrides,
  };
}

function failingLayer(failAt: number): { layer: M10AuditLayer; attempts: () => number } {
  const base = createM10AuditLayer();
  let attempts = 0;
  const layer: M10AuditLayer = {
    ...base,
    record(entry) {
      attempts += 1;
      if (attempts >= failAt) {
        throw new Error(`audit unavailable at write ${attempts}`);
      }
      return base.record(entry);
    },
  };
  return { layer, attempts: () => attempts };
}

describe("M10.3 — Audit reliability and execution outcome safety", () => {
  it("fails closed before tools when the first audit write fails", async () => {
    const stubs = makeExecution();
    const { layer } = failingLayer(1);
    const orchestrator = createSelfHealingOrchestrator({ audit: layer });

    const result = await orchestrator.runCycle(makeInput(stubs));

    expect(result.outcome).toBe("AUDIT_FAILED");
    expect(result.lifecycle).toBe("AUDIT_FAILED");
    expect(result.executionStatus).toBe("NOT_STARTED");
    expect(result.execution).toBeNull();
    expect(result.auditStatus).toBe("FAILED");
    expect(result.auditEventIds).toEqual([]);
    expect(stubs.executeTool).not.toHaveBeenCalled();
  });

  it("fails closed before tools when the pre-execution state audit fails", async () => {
    const stubs = makeExecution();
    const { layer } = failingLayer(9);
    const orchestrator = createSelfHealingOrchestrator({ audit: layer });

    const result = await orchestrator.runCycle(makeInput(stubs));

    expect(result.outcome).toBe("AUDIT_FAILED");
    expect(result.executionStatus).toBe("NOT_STARTED");
    expect(result.execution).not.toBeNull();
    expect(result.execution?.executionStatus).toBe("NOT_STARTED");
    expect(stubs.executeTool).not.toHaveBeenCalled();
  });

  it("preserves execution state and refuses RECOVERED when a post-execution audit write fails", async () => {
    const stubs = makeExecution();
    const { layer } = failingLayer(11);
    const orchestrator = createSelfHealingOrchestrator({ audit: layer });

    const result = await orchestrator.runCycle(makeInput(stubs));

    expect(result.outcome).toBe("AUDIT_FAILED");
    expect(result.outcome).not.toBe("RECOVERED");
    expect(result.executionStatus).toBe("EXECUTION_SUCCEEDED");
    expect(result.execution?.success).toBe(true);
    expect(result.execution?.finalState).toBe("RECOVERED");
    expect(result.auditStatus).toBe("FAILED");
    expect(result.auditError).toContain("audit unavailable");
    expect(stubs.executeTool).toHaveBeenCalledTimes(1);
  });

  it("preserves execution evidence when the orchestrator post-execution audit fails", async () => {
    const stubs = makeExecution();
    const { layer } = failingLayer(12);
    const orchestrator = createSelfHealingOrchestrator({ audit: layer });

    const result = await orchestrator.runCycle(makeInput(stubs));

    expect(result.outcome).toBe("AUDIT_FAILED");
    expect(result.executionStatus).toBe("EXECUTION_SUCCEEDED");
    expect(result.execution?.verificationResults.length).toBeGreaterThan(0);
    expect(result.auditStatus).toBe("FAILED");
    expect(stubs.executeTool).toHaveBeenCalledTimes(1);
  });

  it("does not execute the same idempotency key twice, including concurrent calls", async () => {
    const stubs = makeExecution();
    const orchestrator = createSelfHealingOrchestrator();
    const input = makeInput(stubs);

    const [first, second] = await Promise.all([
      orchestrator.runCycle(input),
      orchestrator.runCycle(input),
    ]);
    const third = await orchestrator.runCycle(input);

    expect([first.replayed, second.replayed, third.replayed].sort()).toEqual([
      false,
      true,
      true,
    ]);
    expect(stubs.executeTool).toHaveBeenCalledTimes(1);
    expect(second.outcome).toBe(first.outcome);
    expect(second.auditEventIds).toEqual(first.auditEventIds);
    expect(third.auditEventIds).toEqual(first.auditEventIds);
    expect(orchestrator.getAuditLayer().getEvents()).toHaveLength(
      first.auditEventIds.length
    );
  });

  it("treats a different attempt ID as a new explicit attempt", async () => {
    const stubs = makeExecution();
    const orchestrator = createSelfHealingOrchestrator();

    const first = await orchestrator.runCycle(makeInput(stubs, { attemptId: "1" }));
    const second = await orchestrator.runCycle(makeInput(stubs, { attemptId: "2" }));

    expect(first.replayed).toBe(false);
    expect(second.replayed).toBe(false);
    expect(first.attemptId).toBe("1");
    expect(second.attemptId).toBe("2");
    expect(second.idempotencyKey).not.toBe(first.idempotencyKey);
    expect(stubs.executeTool).toHaveBeenCalledTimes(2);
  });

  it("serializes concurrent distinct cycles and keeps per-cycle audit sequence intact", async () => {
    const stubs = makeExecution();
    const orchestrator = createSelfHealingOrchestrator();

    const [first, second] = await Promise.all([
      orchestrator.runCycle(
        makeInput(stubs, { failure: makeFailure({ failureId: "fail-a" }) })
      ),
      orchestrator.runCycle(
        makeInput(stubs, { failure: makeFailure({ failureId: "fail-b" }) })
      ),
    ]);

    expect(first.auditEventIds.length).toBeGreaterThan(0);
    expect(second.auditEventIds.length).toBeGreaterThan(0);
    expect(new Set([...first.auditEventIds, ...second.auditEventIds]).size).toBe(
      first.auditEventIds.length + second.auditEventIds.length
    );
    for (const cycle of [first, second]) {
      const entries = orchestrator.getAuditLayer().getEvents({ cycleId: cycle.cycleId });
      expect(entries.map((entry) => entry.sequence)).toEqual(
        entries.map((_, index) => index + 1)
      );
      expect(entries.map((entry) => entry.eventId)).toEqual([...cycle.auditEventIds]);
    }
  });

  it("returns a classified pre-execution result when planning throws", async () => {
    const stubs = makeExecution();
    const planner: RecoveryPlanner = {
      plan: () => {
        throw new Error("planner unavailable");
      },
      validatePlan: () => ({
        valid: true,
        errors: [],
        missingPermissions: [],
        riskAssessment: "LOW",
      }),
    };
    const orchestrator = createSelfHealingOrchestrator({ planner });

    const result = await orchestrator.runCycle(makeInput(stubs));

    expect(result.outcome).toBe("REJECTED");
    expect(result.lifecycle).toBe("NOT_STARTED");
    expect(result.executionStatus).toBe("NOT_STARTED");
    expect(result.execution).toBeNull();
    expect(result.auditStatus).toBe("RECORDED");
    expect(result.issues.some((issue) => issue.message.includes("before execution"))).toBe(true);
    expect(stubs.executeTool).not.toHaveBeenCalled();
  });

  it("does not report rollback success when restoreCheckpoint returns false", async () => {
    const stubs = makeExecution({
      executeToolImpl: (() => {
        let calls = 0;
        return async () => {
          calls += 1;
          if (calls >= 2) throw new Error("restore step failed");
          return { ok: true };
        };
      })(),
      restoreCheckpointImpl: async () => false,
    });
    const orchestrator = createSelfHealingOrchestrator();
    const result = await orchestrator.runCycle(
      makeInput(stubs, {
        failure: makeFailure({
          type: "REGRESSION",
          evidence: [makeEvidence("previously passed, worked before")],
        }),
        context: makeContext({ failureType: "REGRESSION" }),
      })
    );

    expect(result.outcome).toBe("ESCALATED");
    expect(result.execution?.rollbackPerformed).toBe(false);
    expect(result.execution?.rollbackStatus).toBe("FAILED");
    expect(result.execution?.rollbackError).toContain("returned false");
    expect(result.execution?.escalated).toBe(true);
    expect(result.execution?.finalState).toBe("ESCALATED");
  });

  it("escalates when rollback throws and never claims it was performed", async () => {
    const stubs = makeExecution({
      executeToolImpl: (() => {
        let calls = 0;
        return async () => {
          calls += 1;
          if (calls >= 2) throw new Error("restore step failed");
          return { ok: true };
        };
      })(),
      restoreCheckpointImpl: async () => {
        throw new Error("m7 restore unavailable");
      },
    });
    const orchestrator = createSelfHealingOrchestrator();
    const result = await orchestrator.runCycle(
      makeInput(stubs, {
        failure: makeFailure({
          type: "REGRESSION",
          evidence: [makeEvidence("previously passed, worked before")],
        }),
        context: makeContext({ failureType: "REGRESSION" }),
      })
    );

    expect(result.outcome).toBe("ESCALATED");
    expect(result.execution?.rollbackPerformed).toBe(false);
    expect(result.execution?.rollbackStatus).toBe("FAILED");
    expect(result.execution?.rollbackError).toContain("restore unavailable");
    expect(result.execution?.escalated).toBe(true);
  });

  it("rejects mismatched correlation identity before any audit or execution", async () => {
    const stubs = makeExecution();
    const orchestrator = createSelfHealingOrchestrator();
    const result = await orchestrator.runCycle(
      makeInput(stubs, {
        failure: makeFailure({
          context: { taskId: "task-1", objectiveId: "obj-1", correlationId: "corr-other" },
        }),
      })
    );

    expect(result.outcome).toBe("REJECTED");
    expect(result.lifecycle).toBe("NOT_STARTED");
    expect(result.auditStatus).toBe("NOT_ATTEMPTED");
    expect(result.auditEventIds).toEqual([]);
    expect(result.issues.some((issue) => issue.path.includes("correlationId"))).toBe(true);
    expect(stubs.executeTool).not.toHaveBeenCalled();
  });

  it("passes actual observed execution evidence to evaluation", async () => {
    const stubs = makeExecution({
      executeToolImpl: async () => ({ status: "FAILURE" }),
      evaluateImpl: async (input) => ({
        status: input.observedOutcome.includes("FAILURE") ? "FAILURE" : "SUCCESS",
      }),
    });
    const orchestrator = createSelfHealingOrchestrator();
    await orchestrator.runCycle(makeInput(stubs));

    expect(stubs.evaluate).toHaveBeenCalled();
    const firstCall = stubs.evaluate.mock.calls[0][0] as {
      expectedOutcome: string;
      observedOutcome: string;
    };
    expect(firstCall.expectedOutcome).toBe('{"status":"SUCCESS"}');
    expect(firstCall.observedOutcome).toBe('{"status":"FAILURE"}');
    expect(firstCall.observedOutcome).not.toBe(firstCall.expectedOutcome);
  });

  it("records actual authorization context without inventing a policy grant", async () => {
    const stubs = makeExecution();
    const orchestrator = createSelfHealingOrchestrator();
    const result = await orchestrator.runCycle(makeInput(stubs));

    const entries = orchestrator.getAuditLayer().getEvents({ cycleId: result.cycleId });
    expect(entries.length).toBeGreaterThan(0);
    for (const entry of entries) {
      expect(validateCanonicalM10AuditEntry(entry).valid).toBe(true);
      expect(entry.cycleId).toBe(result.cycleId);
      expect(entry.attemptId).toBe("1");
      expect(entry.idempotencyKey).toBe(result.idempotencyKey);
      expect(entry.objectiveId).toBe("obj-1");
      expect(entry.taskId).toBe("task-1");
      expect(entry.authorization.type).toBe("NONE");
      expect(entry.authorization.policyDecision).toBe("OBSERVED_PERMISSIONS_ONLY");
      expect(entry.authorization.permissions).toEqual([
        "m10:recovery:execute",
        "m7:checkpoint:restore",
        "m7:checkpoint:verify",
      ]);
    }
  });

  it("records only actual controller lifecycle transitions through the shared audit authority", async () => {
    const stubs = makeExecution();
    const orchestrator = createSelfHealingOrchestrator();
    const result = await orchestrator.runCycle(makeInput(stubs));

    const entries = orchestrator.getAuditLayer().getEvents({ cycleId: result.cycleId });
    const states = entries
      .filter((entry) => entry.eventType === "STATE_TRANSITION")
      .map((entry) => entry.decision.action);
    const verificationIndex = states.indexOf("m10.state.VERIFYING");
    const recoveredIndex = states.indexOf("m10.state.RECOVERED");

    expect(states).toContain("m10.state.RECOVERY_EXECUTING");
    expect(verificationIndex).toBeGreaterThan(-1);
    expect(recoveredIndex).toBeGreaterThan(verificationIndex);
    expect(entries.some((entry) => entry.decision.action === "m10.recovery.verified")).toBe(true);
  });

  it("does not expose the expected outcome as the observed outcome on final verification", async () => {
    const stubs = makeExecution({
      executeToolImpl: async () => ({ ok: true, value: 7 }),
    });
    const orchestrator = createSelfHealingOrchestrator();
    await orchestrator.runCycle(makeInput(stubs));

    const calls = stubs.evaluate.mock.calls as Array<
      [{ expectedOutcome: string; observedOutcome: string }]
    >;
    expect(calls.length).toBeGreaterThanOrEqual(2);
    for (const [input] of calls) {
      expect(input.observedOutcome).toBe('{"ok":true,"value":7}');
      expect(input.observedOutcome).not.toBe(input.expectedOutcome);
    }
  });

  it("does not use a custom plan to bypass rollback failure escalation", async () => {
    const stubs = makeExecution({
      executeToolImpl: async () => {
        throw new Error("recovery failed");
      },
      restoreCheckpointImpl: async () => false,
    });
    const realPlanner = createRecoveryPlanner();
    const planner: RecoveryPlanner = {
      plan: (diagnosis, context): RecoveryPlan => ({
        ...realPlanner.plan(diagnosis, context),
        steps: [
          {
            stepId: "forced-rollback",
            action: {
              toolId: "m10.recovery.execute",
              input: { action: "forced" },
              context: { operationId: "forced-op", caller: "agent-1", correlationId: "corr-1" },
            },
            verification: {
              criterionId: "forced",
              type: "EVALUATION",
              expected: { status: "SUCCESS" },
            },
            onFailure: "ROLLBACK",
            maxRetries: 0,
          },
        ],
      }),
      validatePlan: (plan, permissions) => realPlanner.validatePlan(plan, permissions),
    };
    const orchestrator = createSelfHealingOrchestrator({ planner });
    const result = await orchestrator.runCycle(makeInput(stubs));

    expect(result.outcome).toBe("ESCALATED");
    expect(result.execution?.rollbackPerformed).toBe(false);
    expect(result.execution?.rollbackStatus).toBe("FAILED");
    expect(result.execution?.escalated).toBe(true);
  });
});
