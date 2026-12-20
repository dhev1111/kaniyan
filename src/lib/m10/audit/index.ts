/**
 * M10.1 — M10 Audit layer.
 * Immutable audit trail for all M10 decisions.
 * Cross-references M6 and M7 audit systems.
 * Does NOT replace M6/M7 auditing.
 */

import {
  AuditEventId,
  M10EventType,
  IsoTimestamp,
  ActorId,
  ObjectiveId,
  TaskId,
  CorrelationId,
  EvidenceRef,
  AuthorizationRef,
  CheckpointReference,
  Result,
  ValidationResult,
  ValidationIssue,
  createValidationIssue,
} from "../types";

/**
 * Decision types for M10 audit entries.
 */
export type Decision =
  | "EVALUATION_COMPLETED"
  | "FAILURE_CLASSIFIED"
  | "DIAGNOSIS_GENERATED"
  | "RECOVERY_PLAN_CREATED"
  | "RECOVERY_AUTHORIZED"
  | "RECOVERY_EXECUTED"
  | "RECOVERY_VERIFIED"
  | "RECOVERY_ROLLED_BACK"
  | "LESSON_RECORDED"
  | "PROPOSAL_CREATED"
  | "PROPOSAL_APPROVED"
  | "PROPOSAL_REJECTED"
  | "ESCALATION_TRIGGERED"
  | "LIMIT_EXCEEDED";

/**
 * Result for M10 audit entries — canonical object form from ../types
 * ({ outcome, details, metrics? }), matching the M10 design §18 audit model.
 */

/**
 * M10 audit entry for immutable decision tracking.
 */
export interface M10AuditEntry {
  readonly eventId: AuditEventId;
  readonly eventType: M10EventType;
  readonly timestamp: IsoTimestamp;
  readonly actor: ActorId;
  readonly objectiveId: ObjectiveId;
  readonly taskId?: TaskId;
  readonly evidenceRefs: readonly EvidenceRef[];
  readonly decision: Decision;
  readonly authorization: AuthorizationRef;
  readonly result: Result;
  readonly rollbackCheckpoint?: CheckpointReference;
  readonly correlationId: CorrelationId;
  readonly schemaVersion: string;
}

/**
 * M10 audit log - append-only, bounded.
 * Cross-references M6 audit via correlationId and M7 checkpoints.
 */
export class M10AuditLog {
  private readonly entries: M10AuditEntry[] = [];
  private readonly maxEntries: number;
  private seq = 0;

  constructor(maxEntries: number = 10000) {
    this.maxEntries = maxEntries;
  }

  /**
   * Append an audit entry.
   * Returns the created entry with assigned eventId and sequence.
   */
  append(entry: Omit<M10AuditEntry, "eventId" | "schemaVersion">): M10AuditEntry {
    this.seq += 1;
    const eventId = `m10-audit-${this.seq}-${Date.now()}` as AuditEventId;
    const fullEntry: M10AuditEntry = {
      ...entry,
      eventId,
      schemaVersion: "1.0",
    };
    this.entries.push(fullEntry);
    if (this.entries.length > this.maxEntries) {
      this.entries.shift();
    }
    return fullEntry;
  }

  /**
   * Get all audit entries (copy).
   */
  getEntries(): readonly M10AuditEntry[] {
    return [...this.entries];
  }

  /**
   * Get entries by correlation ID (for cross-referencing with M6/M7).
   */
  getEntriesByCorrelationId(correlationId: CorrelationId): readonly M10AuditEntry[] {
    return this.entries.filter(e => e.correlationId === correlationId);
  }

  /**
   * Get entries by objective ID.
   */
  getEntriesByObjectiveId(objectiveId: ObjectiveId): readonly M10AuditEntry[] {
    return this.entries.filter(e => e.objectiveId === objectiveId);
  }

  /**
   * Get entries by task ID.
   */
  getEntriesByTaskId(taskId: TaskId): readonly M10AuditEntry[] {
    return this.entries.filter(e => e.taskId === taskId);
  }

  /**
   * Get entries by event type.
   */
  getEntriesByEventType(eventType: M10EventType): readonly M10AuditEntry[] {
    return this.entries.filter(e => e.eventType === eventType);
  }

  /**
   * Get entry count.
   */
  count(): number {
    return this.entries.length;
  }

  /**
   * Create a cross-reference to M6 audit log.
   * M6 audit entries with matching correlationId can be correlated.
   */
  createM6CrossReference(correlationId: CorrelationId, m6AuditSeq: number): AuthorizationRef {
    return {
      type: "M6_POLICY_GRANT",
      m6AuditSeq,
      correlationId,
    };
  }

  /**
   * Create a cross-reference to M7 checkpoint.
   */
  createM7CrossReference(checkpoint: CheckpointReference): CheckpointReference {
    return checkpoint;
  }
}

/**
 * Create an M10 audit log instance.
 */
export function createM10AuditLog(maxEntries?: number): M10AuditLog {
  return new M10AuditLog(maxEntries);
}

/**
 * M10 audit event builders for common operations.
 */
export const M10AuditBuilders = {
  /**
   * Build an EVALUATION_COMPLETED audit entry.
   */
  evaluationCompleted(
    actor: ActorId,
    objectiveId: ObjectiveId,
    evaluationId: string,
    status: Result["outcome"],
    confidence: number,
    evidenceRefs: readonly EvidenceRef[],
    correlationId: CorrelationId,
    taskId?: TaskId,
    authorization?: AuthorizationRef
  ): Omit<M10AuditEntry, "eventId" | "schemaVersion"> {
    return {
      eventType: "EVALUATION_COMPLETED",
      timestamp: new Date().toISOString(),
      actor,
      objectiveId,
      taskId,
      evidenceRefs,
      decision: "EVALUATION_COMPLETED",
      authorization: authorization ?? { type: "NONE" },
      result: { outcome: status, details: `Evaluation completed with status: ${status}`, metrics: { confidence } },
      correlationId,
    };
  },

  /**
   * Build a FAILURE_DETECTED audit entry.
   */
  failureDetected(
    actor: ActorId,
    objectiveId: ObjectiveId,
    failureId: string,
    failureType: string,
    severity: string,
    evidenceRefs: readonly EvidenceRef[],
    correlationId: CorrelationId,
    taskId?: TaskId
  ): Omit<M10AuditEntry, "eventId" | "schemaVersion"> {
    return {
      eventType: "FAILURE_DETECTED",
      timestamp: new Date().toISOString(),
      actor,
      objectiveId,
      taskId,
      evidenceRefs,
      decision: "FAILURE_CLASSIFIED",
      authorization: { type: "NONE" },
      result: { outcome: "FAILURE", details: `Failure detected: ${failureType} (${severity})` },
      correlationId,
    };
  },

  /**
   * Build a DIAGNOSIS_GENERATED audit entry.
   */
  diagnosisGenerated(
    actor: ActorId,
    objectiveId: ObjectiveId,
    diagnosisId: string,
    primaryHypothesis: string,
    confidence: number,
    evidenceRefs: readonly EvidenceRef[],
    correlationId: CorrelationId,
    taskId?: TaskId
  ): Omit<M10AuditEntry, "eventId" | "schemaVersion"> {
    return {
      eventType: "DIAGNOSIS_GENERATED",
      timestamp: new Date().toISOString(),
      actor,
      objectiveId,
      taskId,
      evidenceRefs,
      decision: "DIAGNOSIS_GENERATED",
      authorization: { type: "NONE" },
      result: { outcome: confidence >= 0.6 ? "SUCCESS" : "FAILURE", details: `Diagnosis generated with confidence ${confidence}` },
      correlationId,
    };
  },

  /**
   * Build a RECOVERY_PLANNED audit entry.
   */
  recoveryPlanned(
    actor: ActorId,
    objectiveId: ObjectiveId,
    planId: string,
    strategy: string,
    evidenceRefs: readonly EvidenceRef[],
    correlationId: CorrelationId,
    taskId?: TaskId,
    checkpointRef?: CheckpointReference,
    authorization?: AuthorizationRef
  ): Omit<M10AuditEntry, "eventId" | "schemaVersion"> {
    return {
      eventType: "RECOVERY_PLANNED",
      timestamp: new Date().toISOString(),
      actor,
      objectiveId,
      taskId,
      evidenceRefs,
      decision: "RECOVERY_PLAN_CREATED",
      authorization: authorization ?? { type: "NONE" },
      result: { outcome: "PENDING", details: `Recovery plan ${planId} created with strategy ${strategy}` },
      rollbackCheckpoint: checkpointRef,
      correlationId,
    };
  },

  /**
   * Build a RECOVERY_EXECUTED audit entry.
   */
  recoveryExecuted(
    actor: ActorId,
    objectiveId: ObjectiveId,
    planId: string,
    stepId: string,
    success: boolean,
    evidenceRefs: readonly EvidenceRef[],
    correlationId: CorrelationId,
    taskId?: TaskId,
    authorization?: AuthorizationRef
  ): Omit<M10AuditEntry, "eventId" | "schemaVersion"> {
    return {
      eventType: "RECOVERY_EXECUTED",
      timestamp: new Date().toISOString(),
      actor,
      objectiveId,
      taskId,
      evidenceRefs,
      decision: "RECOVERY_EXECUTED",
      authorization: authorization ?? { type: "NONE" },
      result: { outcome: success ? "SUCCESS" : "FAILURE", details: `Recovery step ${stepId} ${success ? "succeeded" : "failed"}` },
      correlationId,
    };
  },

  /**
   * Build a VERIFICATION_COMPLETED audit entry.
   */
  verificationCompleted(
    actor: ActorId,
    objectiveId: ObjectiveId,
    planId: string,
    success: boolean,
    evidenceRefs: readonly EvidenceRef[],
    correlationId: CorrelationId,
    taskId?: TaskId,
    checkpointRef?: CheckpointReference
  ): Omit<M10AuditEntry, "eventId" | "schemaVersion"> {
    return {
      eventType: "VERIFICATION_COMPLETED",
      timestamp: new Date().toISOString(),
      actor,
      objectiveId,
      taskId,
      evidenceRefs,
      decision: "RECOVERY_VERIFIED",
      authorization: { type: "NONE" },
      result: { outcome: success ? "SUCCESS" : "FAILURE", details: `Verification ${success ? "passed" : "failed"}` },
      rollbackCheckpoint: checkpointRef,
      correlationId,
    };
  },

  /**
   * Build a LESSON_RECORDED audit entry.
   */
  lessonRecorded(
    actor: ActorId,
    objectiveId: ObjectiveId,
    learningId: string,
    knowledgeType: string,
    evidenceRefs: readonly EvidenceRef[],
    correlationId: CorrelationId,
    taskId?: TaskId
  ): Omit<M10AuditEntry, "eventId" | "schemaVersion"> {
    return {
      eventType: "LESSON_RECORDED",
      timestamp: new Date().toISOString(),
      actor,
      objectiveId,
      taskId,
      evidenceRefs,
      decision: "LESSON_RECORDED",
      authorization: { type: "NONE" },
      result: { outcome: "SUCCESS", details: "Lesson recorded successfully" },
      correlationId,
    };
  },

  /**
   * Build a PROPOSAL_CREATED audit entry.
   */
  proposalCreated(
    actor: ActorId,
    objectiveId: ObjectiveId,
    proposalId: string,
    evidenceRefs: readonly EvidenceRef[],
    correlationId: CorrelationId,
    taskId?: TaskId
  ): Omit<M10AuditEntry, "eventId" | "schemaVersion"> {
    return {
      eventType: "PROPOSAL_CREATED",
      timestamp: new Date().toISOString(),
      actor,
      objectiveId,
      taskId,
      evidenceRefs,
      decision: "PROPOSAL_CREATED",
      authorization: { type: "NONE" },
      result: { outcome: "PENDING", details: `Proposal ${proposalId} created` },
      correlationId,
    };
  },

  /**
   * Build a PROPOSAL_APPROVED audit entry.
   */
  proposalApproved(
    actor: ActorId,
    objectiveId: ObjectiveId,
    proposalId: string,
    approvedBy: ActorId,
    evidenceRefs: readonly EvidenceRef[],
    correlationId: CorrelationId,
    taskId?: TaskId
  ): Omit<M10AuditEntry, "eventId" | "schemaVersion"> {
    return {
      eventType: "PROPOSAL_APPROVED",
      timestamp: new Date().toISOString(),
      actor,
      objectiveId,
      taskId,
      evidenceRefs,
      decision: "PROPOSAL_APPROVED",
      authorization: { type: "M6_APPROVAL", approvalId: proposalId },
      result: { outcome: "SUCCESS", details: `Proposal ${proposalId} approved` },
      correlationId,
    };
  },

  /**
   * Build a PROPOSAL_REJECTED audit entry.
   */
  proposalRejected(
    actor: ActorId,
    objectiveId: ObjectiveId,
    proposalId: string,
    rejectedBy: ActorId,
    rejectionReason: string,
    evidenceRefs: readonly EvidenceRef[],
    correlationId: CorrelationId,
    taskId?: TaskId
  ): Omit<M10AuditEntry, "eventId" | "schemaVersion"> {
    return {
      eventType: "PROPOSAL_REJECTED",
      timestamp: new Date().toISOString(),
      actor,
      objectiveId,
      taskId,
      evidenceRefs,
      decision: "PROPOSAL_REJECTED",
      authorization: { type: "NONE" },
      result: { outcome: "FAILURE", details: `Proposal ${proposalId} rejected: ${rejectionReason}` },
      correlationId,
    };
  },

  /**
   * Build an ESCALATION_TRIGGERED audit entry.
   */
  escalationTriggered(
    actor: ActorId,
    objectiveId: ObjectiveId,
    reason: string,
    evidenceRefs: readonly EvidenceRef[],
    correlationId: CorrelationId,
    taskId?: TaskId
  ): Omit<M10AuditEntry, "eventId" | "schemaVersion"> {
    return {
      eventType: "ESCALATION_TRIGGERED",
      timestamp: new Date().toISOString(),
      actor,
      objectiveId,
      taskId,
      evidenceRefs,
      decision: "ESCALATION_TRIGGERED",
      authorization: { type: "NONE" },
      result: { outcome: "ESCALATED", details: `Escalation triggered: ${reason}` },
      correlationId,
    };
  },

  /**
   * Build a LIMIT_EXCEEDED audit entry.
   */
  limitExceeded(
    actor: ActorId,
    objectiveId: ObjectiveId,
    limitType: string,
    currentValue: number,
    maxValue: number,
    evidenceRefs: readonly EvidenceRef[],
    correlationId: CorrelationId,
    taskId?: TaskId
  ): Omit<M10AuditEntry, "eventId" | "schemaVersion"> {
    return {
      eventType: "LIMIT_EXCEEDED",
      timestamp: new Date().toISOString(),
      actor,
      objectiveId,
      taskId,
      evidenceRefs,
      decision: "LIMIT_EXCEEDED",
      authorization: { type: "NONE" },
      result: { outcome: "FAILURE", details: `Limit ${limitType} exceeded: ${currentValue}/${maxValue}` },
      correlationId,
    };
  },
};

/**
 * Validate an M10 audit entry.
 */
export function validateM10AuditEntry(entry: M10AuditEntry): ValidationResult {
  const issues: ValidationIssue[] = [];

  if (!entry.eventId) issues.push(createValidationIssue("eventId", "Event ID is required"));
  const validEventTypes: M10EventType[] = [
    "EVALUATION_COMPLETED",
    "FAILURE_DETECTED",
    "DIAGNOSIS_GENERATED",
    "RECOVERY_PLANNED",
    "RECOVERY_EXECUTED",
    "VERIFICATION_COMPLETED",
    "LESSON_RECORDED",
    "PROPOSAL_CREATED",
    "PROPOSAL_APPROVED",
    "PROPOSAL_REJECTED",
    "ESCALATION_TRIGGERED",
    "LIMIT_EXCEEDED",
    "STATE_TRANSITION",
    "ROLLBACK_EXECUTED",
    "CHECKPOINT_CREATED",
    "EVIDENCE_RECORDED",
  ];

  if (!validEventTypes.includes(entry.eventType)) {
    issues.push(createValidationIssue("eventType", `Invalid event type: ${entry.eventType}`));
  }
  if (!entry.timestamp) issues.push(createValidationIssue("timestamp", "Timestamp is required"));
  if (!entry.actor) issues.push(createValidationIssue("actor", "Actor is required"));
  if (!entry.objectiveId) issues.push(createValidationIssue("objectiveId", "Objective ID is required"));
  if (!entry.decision) issues.push(createValidationIssue("decision", "Decision is required"));
  if (!entry.result) issues.push(createValidationIssue("result", "Result is required"));
  if (!entry.correlationId) issues.push(createValidationIssue("correlationId", "Correlation ID is required"));
  if (!entry.schemaVersion) issues.push(createValidationIssue("schemaVersion", "Schema version is required"));

  // Validate evidence refs have integrity hashes
  for (let i = 0; i < entry.evidenceRefs.length; i++) {
    const ref = entry.evidenceRefs[i];
    if (!ref.integrityHash) {
      issues.push(createValidationIssue(`evidenceRefs[${i}].integrityHash`, "Evidence reference must have integrity hash"));
    }
  }

  return { valid: issues.length === 0, issues };
}