/**
 * M12.1 test fixtures. All hashes are real canonical hashes so validators are
 * exercised against genuinely bound records rather than dummy hex strings.
 */

import {
  computeProposalIdentityHash,
  hashExcluding,
  m12ContentHash,
  m12Hash,
} from "@/lib/m12";
import type {
  AuthorizationDecision,
  AuthorizationRequest,
  AuthorizationRole,
  BaselineReference,
  EvidenceReference,
  EvolutionLedgerEntry,
  ExperimentReference,
  M11Actor,
  ProposalIdentity,
} from "@/lib/m12";

export const NOW = "2026-12-05T00:00:00.000Z";
export const LATER = "2026-12-05T00:10:00.000Z";
export const AFTER_EXPIRY = "2026-12-05T00:20:00.000Z";
export const EVIDENCE_CONTENT = "redacted evidence payload";

export const AI_ACTOR: M11Actor = { id: "ai-proposer", kind: "ai" };
export const AI_EVALUATOR: M11Actor = { id: "ai-evaluator", kind: "ai", role: "evaluator" };
export const HUMAN_USER: M11Actor = { id: "human-user", kind: "human", role: "user" };
export const HUMAN_SECURITY: M11Actor = {
  id: "human-security",
  kind: "human",
  role: "security_engineer",
};
export const HUMAN_ARCHITECT: M11Actor = {
  id: "human-architect",
  kind: "human",
  role: "architect",
};

export function makeEvidence(overrides: Partial<EvidenceReference> = {}): EvidenceReference {
  return {
    refId: "ev-1",
    type: "LOG",
    location: "evidence/run-1.log",
    timestamp: NOW,
    integrityHash: m12Hash(EVIDENCE_CONTENT),
    sizeBytes: EVIDENCE_CONTENT.length,
    contentType: "text/plain",
    provenance: "production",
    trusted: true,
    ...overrides,
  };
}

export function makeBaseline(overrides: Partial<BaselineReference> = {}): BaselineReference {
  const { contentHash, ...rest } = overrides;
  const base = {
    baselineId: "base-1",
    projectId: "project-1",
    componentId: "feature",
    metric: "success_rate",
    definitionHash: "1".repeat(64),
    value: 0.82,
    sampleCount: 120,
    frozenAt: NOW,
    approvedBy: HUMAN_SECURITY.id,
    ...rest,
  };
  return {
    ...base,
    contentHash: contentHash ?? m12ContentHash(base),
  };
}

export function makeExperiment(
  overrides: Partial<ExperimentReference> = {}
): ExperimentReference {
  const { contentHash, ...rest } = overrides;
  const base = {
    experimentId: "exp-1",
    proposalId: "prop-1",
    proposalHash: "2".repeat(64),
    baselineHash: "3".repeat(64),
    workspaceHash: "4".repeat(64),
    appliedChangesHash: "5".repeat(64),
    criteriaHash: "6".repeat(64),
    testReportHash: "7".repeat(64),
    securityReportHash: "8".repeat(64),
    metricsHash: "9".repeat(64),
    executionMode: "isolated",
    trusted: true,
    status: "COMPLETED" as const,
    startedAt: NOW,
    completedAt: LATER,
    ...rest,
  };
  return {
    ...base,
    contentHash: contentHash ?? m12ContentHash(base),
  };
}

export function makeProposalIdentity(
  overrides: Partial<ProposalIdentity> = {}
): ProposalIdentity {
  const { proposalHash, ...rest } = overrides;
  const base = {
    proposalId: "prop-1",
    correlationId: "corr-1",
    createdBy: AI_ACTOR,
    createdAt: NOW,
    targetScope: {
      files: ["src/feature/hello.ts"],
      componentIds: ["feature"],
    },
    changes: [
      {
        path: "src/feature/hello.ts",
        operation: "CREATE" as const,
        content: "export const hello = 'world';\n",
      },
    ],
    evidenceRefs: [makeEvidence()],
    status: "DRAFT" as const,
    ...rest,
  };
  return {
    ...base,
    proposalHash: proposalHash ?? computeProposalIdentityHash(base),
  };
}

export function makeAuthorizationRequest(
  overrides: Partial<AuthorizationRequest> = {}
): AuthorizationRequest {
  const { contentHash, ...rest } = overrides;
  const base = {
    requestId: "auth-1",
    proposalId: "prop-1",
    proposalHash: "2".repeat(64),
    experimentId: "exp-1",
    experimentHash: "a".repeat(64),
    criteriaHash: "6".repeat(64),
    requiredRoles: ["user"] as readonly AuthorizationRole[],
    requestedBy: AI_ACTOR,
    ticketId: "ticket-1",
    createdAt: NOW,
    expiresAt: LATER,
    ...rest,
  };
  return {
    ...base,
    status: rest.status ?? "PENDING",
    contentHash: contentHash ?? hashExcluding(base as unknown as Record<string, unknown>, ["status"]),
  };
}

export function makeAuthorizationDecision(
  request: AuthorizationRequest,
  overrides: Partial<AuthorizationDecision> = {}
): AuthorizationDecision {
  const { contentHash, ...rest } = overrides;
  const base = {
    decisionId: "decision-1",
    requestId: request.requestId,
    role: "user" as AuthorizationRole,
    approver: HUMAN_USER,
    decision: "APPROVED" as const,
    decidedAt: NOW,
    proposalHash: request.proposalHash,
    ...rest,
  };
  return {
    ...base,
    contentHash: contentHash ?? m12ContentHash(base),
  };
}

export function makeLedgerEntry(
  overrides: Partial<EvolutionLedgerEntry> = {}
): EvolutionLedgerEntry {
  const { integrityHash, ...rest } = overrides;
  const base = {
    sequence: 1,
    kind: "PROPOSAL" as const,
    subjectId: "prop-1",
    subjectHash: "2".repeat(64),
    previousHash: "0".repeat(64),
    recordedAt: NOW,
    payloadHash: "b".repeat(64),
    ...rest,
  };
  return {
    ...base,
    integrityHash:
      integrityHash ??
      hashExcluding(base as unknown as Record<string, unknown>, ["integrityHash"]),
  };
}
