/**
 * M10.1 — Canonical audit contract, validation, and legacy compatibility.
 */

import {
  M10_CANONICAL_EVENT_TYPES,
  M10AuditValidationError,
  createM10AuditLayer,
  validateCanonicalM10AuditEntry,
} from "@/lib/m10/audit";
import {
  LEGACY_DECISION_ACTIONS,
  LegacyAuditConversionError,
  toCanonicalAuditDraft,
} from "@/lib/m10/audit/compat";
import {
  M10AuditBuilders,
  createM10AuditLog,
} from "@/lib/m10/audit/index";
import type {
  M10AuditEntry as LegacyM10AuditEntry,
  Decision as LegacyDecision,
} from "@/lib/m10/audit/index";
import type {
  EvidenceRef,
  M10AuditEntry,
  M10EventType,
} from "@/lib/m10/types";
import { createEvidenceRefSimple } from "@/lib/m10/types";

type Content = Omit<M10AuditEntry, "eventId" | "timestamp" | "integrityHash">;

function evidence(location = "evidence:1"): EvidenceRef {
  return createEvidenceRefSimple("LOG", location, `content:${location}`);
}

const checkpoint = {
  checkpointId: "cp-1",
  projectId: "proj-1",
  integrityHash: "a".repeat(64),
  timestamp: "2026-01-01T00:00:00.000Z",
};

function content(eventType: M10EventType, overrides: Partial<Content> = {}): Content {
  return {
    eventType,
    actor: "actor-1",
    objectiveId: "obj-1",
    taskId: "task-1",
    evidenceRefs: [evidence()],
    decision: { action: "act", rationale: "because", confidence: 0.9 },
    authorization: { type: "NONE" },
    result: { outcome: "SUCCESS", details: "ok" },
    correlationId: "corr-1",
    ...overrides,
  };
}

interface LegacyFixture {
  readonly name: string;
  readonly entry: LegacyM10AuditEntry;
  readonly decision: LegacyDecision;
}

function buildLegacyEntries(): LegacyFixture[] {
  const log = createM10AuditLog();
  const refs = [evidence("legacy")];
  const drafts: Array<{
    name: string;
    decision: LegacyDecision;
    draft: Omit<LegacyM10AuditEntry, "eventId" | "schemaVersion">;
  }> = [
    {
      name: "evaluationCompleted",
      decision: "EVALUATION_COMPLETED",
      draft: M10AuditBuilders.evaluationCompleted(
        "actor-1",
        "obj-1",
        "eval-1",
        "SUCCESS",
        0.75,
        refs,
        "corr-1",
        "task-1"
      ),
    },
    {
      name: "failureDetected",
      decision: "FAILURE_CLASSIFIED",
      draft: M10AuditBuilders.failureDetected(
        "actor-1",
        "obj-1",
        "failure-1",
        "RUNTIME_FAILURE",
        "HIGH",
        refs,
        "corr-1",
        "task-1"
      ),
    },
    {
      name: "diagnosisGenerated",
      decision: "DIAGNOSIS_GENERATED",
      draft: M10AuditBuilders.diagnosisGenerated(
        "actor-1",
        "obj-1",
        "diagnosis-1",
        "hypothesis",
        0.8,
        refs,
        "corr-1",
        "task-1"
      ),
    },
    {
      name: "recoveryPlanned",
      decision: "RECOVERY_PLAN_CREATED",
      draft: M10AuditBuilders.recoveryPlanned(
        "actor-1",
        "obj-1",
        "plan-1",
        "RETRY_WITH_BACKOFF",
        refs,
        "corr-1",
        "task-1",
        checkpoint,
        { type: "NONE" }
      ),
    },
    {
      name: "recoveryExecuted",
      decision: "RECOVERY_EXECUTED",
      draft: M10AuditBuilders.recoveryExecuted(
        "actor-1",
        "obj-1",
        "plan-1",
        "step-1",
        true,
        refs,
        "corr-1",
        "task-1"
      ),
    },
    {
      name: "verificationCompleted",
      decision: "RECOVERY_VERIFIED",
      draft: M10AuditBuilders.verificationCompleted(
        "actor-1",
        "obj-1",
        "plan-1",
        true,
        refs,
        "corr-1",
        "task-1",
        checkpoint
      ),
    },
    {
      name: "lessonRecorded",
      decision: "LESSON_RECORDED",
      draft: M10AuditBuilders.lessonRecorded(
        "actor-1",
        "obj-1",
        "lesson-1",
        "OBSERVATION",
        refs,
        "corr-1",
        "task-1"
      ),
    },
    {
      name: "proposalCreated",
      decision: "PROPOSAL_CREATED",
      draft: M10AuditBuilders.proposalCreated(
        "actor-1",
        "obj-1",
        "proposal-1",
        refs,
        "corr-1",
        "task-1"
      ),
    },
    {
      name: "proposalApproved",
      decision: "PROPOSAL_APPROVED",
      draft: M10AuditBuilders.proposalApproved(
        "actor-1",
        "obj-1",
        "proposal-1",
        "reviewer-1",
        refs,
        "corr-1",
        "task-1"
      ),
    },
    {
      name: "proposalRejected",
      decision: "PROPOSAL_REJECTED",
      draft: M10AuditBuilders.proposalRejected(
        "actor-1",
        "obj-1",
        "proposal-1",
        "reviewer-1",
        "not safe",
        refs,
        "corr-1",
        "task-1"
      ),
    },
    {
      name: "escalationTriggered",
      decision: "ESCALATION_TRIGGERED",
      draft: M10AuditBuilders.escalationTriggered(
        "actor-1",
        "obj-1",
        "needs human review",
        refs,
        "corr-1",
        "task-1"
      ),
    },
    {
      name: "limitExceeded",
      decision: "LIMIT_EXCEEDED",
      draft: M10AuditBuilders.limitExceeded(
        "actor-1",
        "obj-1",
        "CPU",
        10,
        5,
        refs,
        "corr-1",
        "task-1"
      ),
    },
  ];

  return drafts.map(({ name, decision, draft }) => ({
    name,
    decision,
    entry: log.append(draft),
  }));
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const nested of Object.values(value as Record<string, unknown>)) {
      deepFreeze(nested);
    }
  }
  return value;
}

describe("M10.1 legacy compatibility adapter", () => {
  it("converts every legacy builder output without losing meaningful data", () => {
    const fixtures = buildLegacyEntries();
    expect(fixtures).toHaveLength(12);

    const canonical = createM10AuditLayer();
    for (const fixture of fixtures) {
      const before = JSON.stringify(fixture.entry);
      const draft = toCanonicalAuditDraft(fixture.entry);

      expect(JSON.stringify(fixture.entry)).toBe(before);
      expect(draft.eventId).toBe(fixture.entry.eventId);
      expect(draft.timestamp).toBe(fixture.entry.timestamp);
      expect(draft.eventType).toBe(fixture.entry.eventType);
      expect(draft.actor).toBe(fixture.entry.actor);
      expect(draft.objectiveId).toBe(fixture.entry.objectiveId);
      expect(draft.taskId).toBe(fixture.entry.taskId);
      expect(draft.correlationId).toBe(fixture.entry.correlationId);
      expect(draft.schemaVersion).toBe(fixture.entry.schemaVersion);
      expect(draft.decision.action).toBe(LEGACY_DECISION_ACTIONS[fixture.decision]);
      expect(draft.decision.rationale).toBe(fixture.entry.result.details);
      expect(draft.result).toEqual(fixture.entry.result);
      expect(draft.authorization).toEqual(fixture.entry.authorization);
      expect(draft.evidenceRefs).toEqual(fixture.entry.evidenceRefs);
      expect(draft.rollbackCheckpoint).toEqual(fixture.entry.rollbackCheckpoint);

      const recorded = canonical.recordConverted(draft);
      expect(recorded.eventId).toBe(fixture.entry.eventId);
      expect(recorded.timestamp).toBe(fixture.entry.timestamp);
      expect(recorded.schemaVersion).toBe(fixture.entry.schemaVersion);
      expect(validateCanonicalM10AuditEntry(recorded).valid).toBe(true);
    }

    expect(canonical.getEvents()).toHaveLength(fixtures.length);
    expect(canonical.verifyChain()).toBe(true);
  });

  it("never mutates or shares nested state with the legacy entry", () => {
    const fixture = buildLegacyEntries().find((item) => item.name === "recoveryPlanned");
    expect(fixture).toBeDefined();
    const original = JSON.stringify(fixture!.entry);
    const draft = toCanonicalAuditDraft(deepFreeze(fixture!.entry));

    draft.evidenceRefs[0].location = "mutated";
    draft.authorization.approvalId = "mutated";
    draft.result.details = "mutated";
    if (draft.rollbackCheckpoint !== undefined) {
      draft.rollbackCheckpoint.integrityHash = "mutated";
    }
    draft.decision.action = "mutated";

    expect(JSON.stringify(fixture!.entry)).toBe(original);
  });

  it("rejects unsupported or lossy conversions", () => {
    const entry = buildLegacyEntries()[0].entry;

    expect(() =>
      toCanonicalAuditDraft({ ...entry, extra: "not allowed" } as never)
    ).toThrow(LegacyAuditConversionError);
    expect(() =>
      toCanonicalAuditDraft({ ...entry, decision: "UNKNOWN" } as never)
    ).toThrow(LegacyAuditConversionError);
    expect(() =>
      toCanonicalAuditDraft({ ...entry, eventId: "" } as never)
    ).toThrow(LegacyAuditConversionError);
    expect(() =>
      toCanonicalAuditDraft({ ...entry, timestamp: "not-a-time" } as never)
    ).toThrow(LegacyAuditConversionError);
    expect(() =>
      toCanonicalAuditDraft({ ...entry, schemaVersion: "" } as never)
    ).toThrow(LegacyAuditConversionError);
  });
});

describe("M10.1 canonical validation", () => {
  it("accepts all 17 canonical event types, including LIMIT_ENFORCED", () => {
    expect(M10_CANONICAL_EVENT_TYPES).toHaveLength(17);
    expect(M10_CANONICAL_EVENT_TYPES).toContain("LIMIT_ENFORCED");

    const audit = createM10AuditLayer();
    for (const eventType of M10_CANONICAL_EVENT_TYPES) {
      const recorded = audit.record(content(eventType));
      expect(recorded.eventType).toBe(eventType);
      expect(validateCanonicalM10AuditEntry(recorded)).toEqual({
        valid: true,
        issues: [],
      });
    }
    expect(audit.verifyChain()).toBe(true);
  });

  it("accepts additive schema metadata", () => {
    const audit = createM10AuditLayer();
    const recorded = audit.record({ ...content("EVIDENCE_RECORDED"), schemaVersion: "2.0" });
    expect(recorded.schemaVersion).toBe("2.0");
    expect(validateCanonicalM10AuditEntry(recorded).valid).toBe(true);
    expect(audit.verifyChain()).toBe(true);
  });

  it("reports every malformed field without throwing", () => {
    const audit = createM10AuditLayer();
    const valid = audit.record(content("EVALUATION_COMPLETED"));

    const cases: Array<[string, unknown, string]> = [
      ["event id", { ...valid, eventId: "" }, "eventId"],
      ["event type", { ...valid, eventType: "NOT_REAL" }, "eventType"],
      ["timestamp", { ...valid, timestamp: "yesterday" }, "timestamp"],
      ["actor", { ...valid, actor: "" }, "actor"],
      ["objective", { ...valid, objectiveId: "" }, "objectiveId"],
      ["correlation", { ...valid, correlationId: "" }, "correlationId"],
      ["task", { ...valid, taskId: "" }, "taskId"],
      ["schema version", { ...valid, schemaVersion: "" }, "schemaVersion"],
      ["integrity hash", { ...valid, integrityHash: "abc" }, "integrityHash"],
      ["decision", { ...valid, decision: {} }, "decision.action"],
      [
        "decision confidence",
        { ...valid, decision: { ...valid.decision, confidence: 2 } },
        "decision.confidence",
      ],
      [
        "decision alternatives",
        { ...valid, decision: { ...valid.decision, alternativesConsidered: [1] } },
        "decision.alternativesConsidered",
      ],
      ["authorization", { ...valid, authorization: { type: "BAD" } }, "authorization.type"],
      [
        "approval id",
        { ...valid, authorization: { type: "M6_APPROVAL" } },
        "authorization.approvalId",
      ],
      ["result", { ...valid, result: { outcome: "MAYBE", details: "" } }, "result.outcome"],
      [
        "result metrics",
        { ...valid, result: { ...valid.result, metrics: [] } },
        "result.metrics",
      ],
      [
        "evidence type",
        { ...valid, evidenceRefs: [{ ...valid.evidenceRefs[0], type: "BAD" }] },
        "evidenceRefs[0].type",
      ],
      [
        "evidence timestamp",
        { ...valid, evidenceRefs: [{ ...valid.evidenceRefs[0], timestamp: "bad" }] },
        "evidenceRefs[0].timestamp",
      ],
      [
        "evidence hash",
        { ...valid, evidenceRefs: [{ ...valid.evidenceRefs[0], integrityHash: "" }] },
        "evidenceRefs[0].integrityHash",
      ],
      [
        "checkpoint",
        { ...valid, rollbackCheckpoint: { checkpointId: "" } },
        "rollbackCheckpoint.checkpointId",
      ],
    ];

    for (const [name, bad, path] of cases) {
      const result = validateCanonicalM10AuditEntry(bad);
      expect({ name, valid: result.valid }).toEqual({ name, valid: false });
      expect({
        name,
        found: result.issues.some((issue) => issue.path === path),
      }).toEqual({ name, found: true });
    }

    expect(validateCanonicalM10AuditEntry(null).valid).toBe(false);
    expect(validateCanonicalM10AuditEntry([]).valid).toBe(false);
  });

  it("rejects invalid entries at the canonical writer without appending", () => {
    const audit = createM10AuditLayer();
    audit.record(content("EVALUATION_COMPLETED"));
    const before = audit.getEvents().length;

    expect(() =>
      audit.record({
        ...content("EVALUATION_COMPLETED"),
        decision: { action: "act", rationale: "bad", confidence: 1.5 },
      })
    ).toThrow(M10AuditValidationError);
    expect(() =>
      audit.record({
        ...content("EVALUATION_COMPLETED"),
        evidenceRefs: [{ ...evidence(), integrityHash: "" }],
      })
    ).toThrow(M10AuditValidationError);

    expect(audit.getEvents()).toHaveLength(before);
    expect(audit.verifyChain()).toBe(true);
  });
});

describe("M10.1 hash-chain integration", () => {
  it("keeps the chain valid when canonical and converted records are mixed", () => {
    const legacyEntry = buildLegacyEntries()[0].entry;
    const audit = createM10AuditLayer();

    const converted = audit.recordConverted(toCanonicalAuditDraft(legacyEntry));
    const native = audit.record(content("STATE_TRANSITION"));

    expect(audit.getEvents()).toHaveLength(2);
    expect(audit.verifyChain()).toBe(true);
    expect(audit.verifyIntegrity(converted.eventId)).toBe(true);
    expect(audit.verifyIntegrity(native.eventId)).toBe(true);
    expect(audit.getChainAnchor().anchored).toBe(false);
  });
});
