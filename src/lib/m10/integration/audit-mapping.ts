/**
 * M10.2 — Explicit migration mapping from integration audit events to the
 * canonical audit contract.
 *
 * The integration orchestrator previously appended entries built by
 * `M10AuditBuilders` to the legacy `M10AuditLog`. These helpers reproduce the
 * legacy event content as canonical `M10AuditEntryContent`; the canonical
 * writer owns event IDs, timestamps, validation, and integrity hashing.
 */

import type { M10AuditEntryContent } from "../audit";
import type {
  ActorId,
  AuthorizationRef,
  CheckpointReference,
  CorrelationId,
  EvidenceRef,
  ObjectiveId,
  Result,
  TaskId,
} from "../types";

export const INTEGRATION_AUDIT_MAPPING = {
  failureDetected: {
    legacyBuilder: "failureDetected",
    eventType: "FAILURE_DETECTED",
    action: "m10.failure.classified",
    resultOutcome: "FAILURE",
  },
  diagnosisGenerated: {
    legacyBuilder: "diagnosisGenerated",
    eventType: "DIAGNOSIS_GENERATED",
    action: "m10.diagnosis.generated",
  },
  recoveryPlanned: {
    legacyBuilder: "recoveryPlanned",
    eventType: "RECOVERY_PLANNED",
    action: "m10.recovery.planCreated",
    resultOutcome: "PENDING",
  },
  recoveryExecuted: {
    legacyBuilder: "recoveryExecuted",
    eventType: "RECOVERY_EXECUTED",
    action: "m10.recovery.executed",
  },
  verificationCompleted: {
    legacyBuilder: "verificationCompleted",
    eventType: "VERIFICATION_COMPLETED",
    action: "m10.recovery.verified",
  },
  escalationTriggered: {
    legacyBuilder: "escalationTriggered",
    eventType: "ESCALATION_TRIGGERED",
    action: "m10.escalation.triggered",
    resultOutcome: "ESCALATED",
  },
} as const;

export interface IntegrationAuditSubject {
  readonly actor: ActorId;
  readonly objectiveId: ObjectiveId;
  readonly taskId?: TaskId;
  readonly evidenceRefs: readonly EvidenceRef[];
  readonly correlationId: CorrelationId;
  /**
   * Actual authorization context observed by the caller. Omitted means no
   * authorization context is available; it never implies a policy grant.
   */
  readonly authorization?: AuthorizationRef;
}

type AuditMapping = (typeof INTEGRATION_AUDIT_MAPPING)[keyof typeof INTEGRATION_AUDIT_MAPPING];

function content(
  subject: IntegrationAuditSubject,
  mapping: AuditMapping,
  details: string,
  outcome: Result["outcome"],
  checkpoint?: CheckpointReference
): M10AuditEntryContent {
  return {
    eventType: mapping.eventType,
    actor: subject.actor,
    objectiveId: subject.objectiveId,
    ...(subject.taskId !== undefined ? { taskId: subject.taskId } : {}),
    evidenceRefs: [...subject.evidenceRefs],
    decision: {
      action: mapping.action,
      rationale: details,
      confidence: 0,
    },
    authorization: subject.authorization ?? { type: "NONE" },
    result: { outcome, details },
    ...(checkpoint !== undefined ? { rollbackCheckpoint: checkpoint } : {}),
    correlationId: subject.correlationId,
  };
}

export function failureDetectedAudit(
  subject: IntegrationAuditSubject,
  failureType: string,
  severity: string
): M10AuditEntryContent {
  const details = `Failure detected: ${failureType} (${severity})`;
  return content(
    subject,
    INTEGRATION_AUDIT_MAPPING.failureDetected,
    details,
    INTEGRATION_AUDIT_MAPPING.failureDetected.resultOutcome
  );
}

export function diagnosisGeneratedAudit(
  subject: IntegrationAuditSubject,
  confidence: number
): M10AuditEntryContent {
  const details = `Diagnosis generated with confidence ${confidence}`;
  return content(
    subject,
    INTEGRATION_AUDIT_MAPPING.diagnosisGenerated,
    details,
    confidence >= 0.6 ? "SUCCESS" : "FAILURE"
  );
}

export function recoveryPlannedAudit(
  subject: IntegrationAuditSubject,
  planId: string,
  strategy: string,
  checkpoint?: CheckpointReference
): M10AuditEntryContent {
  const details = `Recovery plan ${planId} created with strategy ${strategy}`;
  return content(
    subject,
    INTEGRATION_AUDIT_MAPPING.recoveryPlanned,
    details,
    INTEGRATION_AUDIT_MAPPING.recoveryPlanned.resultOutcome,
    checkpoint
  );
}

export function recoveryExecutedAudit(
  subject: IntegrationAuditSubject,
  stepId: string,
  success: boolean
): M10AuditEntryContent {
  const details = `Recovery step ${stepId} ${success ? "succeeded" : "failed"}`;
  return content(
    subject,
    INTEGRATION_AUDIT_MAPPING.recoveryExecuted,
    details,
    success ? "SUCCESS" : "FAILURE"
  );
}

export function verificationCompletedAudit(
  subject: IntegrationAuditSubject,
  success: boolean,
  checkpoint?: CheckpointReference
): M10AuditEntryContent {
  const details = `Verification ${success ? "passed" : "failed"}`;
  return content(
    subject,
    INTEGRATION_AUDIT_MAPPING.verificationCompleted,
    details,
    success ? "SUCCESS" : "FAILURE",
    checkpoint
  );
}

export function escalationTriggeredAudit(
  subject: IntegrationAuditSubject,
  reason: string
): M10AuditEntryContent {
  const details = `Escalation triggered: ${reason}`;
  return content(
    subject,
    INTEGRATION_AUDIT_MAPPING.escalationTriggered,
    details,
    INTEGRATION_AUDIT_MAPPING.escalationTriggered.resultOutcome
  );
}
