import {
  createM10AuditLayer,
  validateCanonicalM10AuditEntry,
} from "@/lib/m10/audit";
import {
  INTEGRATION_AUDIT_MAPPING,
} from "@/lib/m10/integration/audit-mapping";
import {
  createSelfHealingOrchestrator,
  SelfHealingCycleInput,
} from "@/lib/m10/integration";
import {
  CheckpointReference,
  DiagnosisResult,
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

function makeBundle(logLocations: string[] = ["timeout: connection timeout after 3000ms"]): EvidenceBundle {
  return {
    logs: logLocations.map((location) => makeEvidence(location)),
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

function makeExecution(): { execution: ExecutionContext; executeTool: jest.Mock } {
  const executeTool = jest.fn(async () => ({ ok: true }));

  return {
    executeTool,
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
      restoreCheckpoint: async () => true,
      evaluate: async () => ({ status: "SUCCESS" }),
      getEvidenceBundle: async () => makeBundle([]),
    },
  };
}

function makeInput(
  execution: ExecutionContext,
  overrides: Partial<SelfHealingCycleInput> = {}
): SelfHealingCycleInput {
  return {
    failure: makeFailure(),
    evidence: makeBundle(),
    context: makeContext(),
    execution,
    ...overrides,
  };
}

describe("M10.2 — Canonical integration audit", () => {
  it("records cycle events through the canonical writer in order", async () => {
    const { execution } = makeExecution();
    const orchestrator = createSelfHealingOrchestrator();
    const result = await orchestrator.runCycle(makeInput(execution));

    const layer = orchestrator.getAuditLayer();
    const entries = layer.getEvents({ correlationId: "corr-1" });

    expect(entries.map((entry) => entry.eventId)).toEqual([...result.auditEventIds]);
    expect(new Set(entries.map((entry) => entry.eventId)).size).toBe(entries.length);
    expect(entries[0].eventType).toBe("FAILURE_DETECTED");
    expect(entries[1].eventType).toBe("DIAGNOSIS_GENERATED");
    expect(entries[2].eventType).toBe("RECOVERY_PLANNED");
    expect(entries[entries.length - 1].eventType).toBe("VERIFICATION_COMPLETED");

    for (const entry of entries) {
      expect(validateCanonicalM10AuditEntry(entry)).toEqual({ valid: true, issues: [] });
      expect(layer.verifyIntegrity(entry.eventId)).toBe(true);
      expect(entry.correlationId).toBe("corr-1");
      expect(entry.timestamp).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    }
    expect(layer.verifyChain()).toBe(true);
  });

  it("maps legacy builder semantics to explicit canonical decisions", async () => {
    const { execution } = makeExecution();
    const orchestrator = createSelfHealingOrchestrator();
    await orchestrator.runCycle(makeInput(execution));

    const entries = orchestrator.getAuditLayer().getEvents({ correlationId: "corr-1" });
    const failure = entries.find((entry) => entry.eventType === "FAILURE_DETECTED");
    const diagnosis = entries.find((entry) => entry.eventType === "DIAGNOSIS_GENERATED");
    const planned = entries.find((entry) => entry.eventType === "RECOVERY_PLANNED");
    const verification = entries.find((entry) => entry.eventType === "VERIFICATION_COMPLETED");

    expect(failure?.decision.action).toBe(INTEGRATION_AUDIT_MAPPING.failureDetected.action);
    expect(failure?.result).toEqual({
      outcome: "FAILURE",
      details: "Failure detected: RUNTIME_FAILURE (HIGH)",
    });
    expect(diagnosis?.decision.action).toBe(INTEGRATION_AUDIT_MAPPING.diagnosisGenerated.action);
    expect(planned?.decision.action).toBe(INTEGRATION_AUDIT_MAPPING.recoveryPlanned.action);
    expect(planned?.rollbackCheckpoint).toEqual(TEST_CHECKPOINT);
    expect(verification?.decision.action).toBe(
      INTEGRATION_AUDIT_MAPPING.verificationCompleted.action
    );
    expect(verification?.rollbackCheckpoint).toEqual(TEST_CHECKPOINT);

    for (const entry of entries) {
      expect(entry.authorization).toEqual({
        type: "NONE",
        policyDecision: "OBSERVED_PERMISSIONS_ONLY",
        permissions: [
          "m10:recovery:execute",
          "m7:checkpoint:restore",
          "m7:checkpoint:verify",
        ],
        correlationId: "corr-1",
      });
      expect(entry.evidenceRefs).toEqual([makeEvidence()]);
    }
  });

  it("uses the injected canonical layer and retains read method compatibility", async () => {
    const { execution } = makeExecution();
    const layer = createM10AuditLayer();
    const orchestrator = createSelfHealingOrchestrator({ audit: layer });
    const result = await orchestrator.runCycle(makeInput(execution));

    expect(orchestrator.getAuditLayer()).toBe(layer);
    const compatibility = orchestrator.getAuditLog();
    const byCorrelation = compatibility.getEntriesByCorrelationId("corr-1");
    const failureEvents = compatibility.getEntriesByEventType("FAILURE_DETECTED");

    expect(byCorrelation.map((entry) => entry.eventId)).toEqual([...result.auditEventIds]);
    expect(compatibility.getEvents({ correlationId: "corr-1" })).toEqual(byCorrelation);
    expect(compatibility.getEntries()).toHaveLength(result.auditEventIds.length);
    expect(compatibility.getEntriesByObjectiveId("obj-1")).toHaveLength(
      result.auditEventIds.length
    );
    expect(compatibility.getEntriesByTaskId("task-1")).toHaveLength(
      result.auditEventIds.length
    );
    expect(failureEvents).toHaveLength(1);
    expect(compatibility.count()).toBe(result.auditEventIds.length);
    expect(compatibility.verifyChain()).toBe(true);
  });

  it("fails closed without appending when canonical validation rejects an entry", async () => {
    const { execution, executeTool } = makeExecution();
    const layer = createM10AuditLayer();
    const orchestrator = createSelfHealingOrchestrator({ audit: layer });
    const invalidEvidence = { ...makeEvidence(), integrityHash: "" };

    const result = await orchestrator.runCycle(
      makeInput(execution, {
        failure: makeFailure({ evidence: [invalidEvidence] }),
      })
    );

    expect(result.outcome).toBe("AUDIT_FAILED");
    expect(result.lifecycle).toBe("AUDIT_FAILED");
    expect(result.executionStatus).toBe("NOT_STARTED");
    expect(result.auditStatus).toBe("FAILED");
    expect(result.auditError).toContain("integrity hash");
    expect(layer.getEvents()).toHaveLength(0);
    expect(layer.verifyChain()).toBe(true);
    expect(executeTool).not.toHaveBeenCalled();
  });

  it("does not append an invalid entry after earlier valid cycle events", async () => {
    const { execution, executeTool } = makeExecution();
    const layer = createM10AuditLayer();
    const realPlanner = createRecoveryPlanner();
    const invalidCheckpointPlanner: RecoveryPlanner = {
      plan: (diagnosis: DiagnosisResult, context: RecoveryContext): RecoveryPlan => ({
        ...realPlanner.plan(diagnosis, context),
        checkpointRef: { ...TEST_CHECKPOINT, integrityHash: "" },
      }),
      validatePlan: (plan, permissions) => realPlanner.validatePlan(plan, permissions),
    };
    const orchestrator = createSelfHealingOrchestrator({
      audit: layer,
      planner: invalidCheckpointPlanner,
    });

    const result = await orchestrator.runCycle(makeInput(execution));

    expect(result.outcome).toBe("AUDIT_FAILED");
    expect(result.execution).toBeNull();
    expect(result.auditStatus).toBe("FAILED");
    const entries = layer.getEvents();
    expect(entries.map((entry) => entry.eventType)).toEqual([
      "FAILURE_DETECTED",
      "DIAGNOSIS_GENERATED",
    ]);
    expect(entries.every((entry) => validateCanonicalM10AuditEntry(entry).valid)).toBe(true);
    expect(layer.verifyChain()).toBe(true);
    expect(executeTool).not.toHaveBeenCalled();
  });
});
