/**
 * M12.4 — Evidence-bound evolution proposal generation.
 *
 * A proposal is generated only from usable validated knowledge, at least one
 * trusted production weakness and a material measured benefit. It carries exact
 * changes, evidence, deterministic required roles and a rollback plan. It never
 * activates anything.
 */

import { isKnowledgeUsable } from "../knowledge/formation";
import { M12_LIMITS } from "../limits";
import { classifyTargetPath } from "../scope";
import { hashExcluding } from "../serialization";
import { isValidProposalTransition, m12Fail, m12Ok } from "../types";
import type {
  EvolutionProposalState,
  FileChange,
  M12Result,
} from "../types";
import { EVOLUTION_PROPOSAL_STATES } from "../types";
import {
  computeProposalIdentityHash,
  isIsoTimestamp,
  validateEvidenceReferences,
  validateM12Actor,
  validateProposalChanges,
  validateProposalTargetScope,
} from "../validation";
import { validateWeaknessRecord } from "../measurement/weakness";
import { PROPOSAL_RISK_LEVELS } from "./types";
import type {
  EvolutionProposal,
  EvolutionProposalInput,
  EvolutionRollbackPlan,
  ProposalRiskLevel,
} from "./types";

export interface EvolutionHandoffArtifact {
  readonly proposalId: string;
  readonly proposalHash: string;
  readonly status: "APPROVED";
  readonly changes: readonly FileChange[];
  readonly requiredApprovals: readonly {
    readonly role: string;
    readonly required: boolean;
    readonly reason: string;
  }[];
  readonly evidence: readonly {
    readonly refId: string;
    readonly type: string;
    readonly location: string;
    readonly timestamp: string;
    readonly integrityHash: string;
    readonly sizeBytes?: number;
    readonly contentType?: string;
  }[];
  readonly rollbackPlan: EvolutionRollbackPlan;
  readonly handedOffAt: string;
  readonly handedOffBy: string;
  readonly contentHash: string;
}

function boundedId(value: unknown, max = M12_LIMITS.MAX_ID_CHARS): value is string {
  return typeof value === "string" && value.trim().length > 0 && value.length <= max;
}

function boundedText(value: unknown, max: number): value is string {
  return typeof value === "string" && value.trim().length > 0 && value.length <= max;
}

function isRiskLevel(value: unknown): value is ProposalRiskLevel {
  return typeof value === "string" && (PROPOSAL_RISK_LEVELS as readonly string[]).includes(value);
}

/** Deterministic risk-to-role policy. `auto` is never a role here. */
export function requiredRolesForRisk(risk: ProposalRiskLevel): readonly string[] {
  switch (risk) {
    case "LOW":
      return ["user"];
    case "MEDIUM":
      return ["architect", "user"];
    case "HIGH":
    case "CRITICAL":
      return ["security_engineer", "architect", "user"];
    default:
      return ["user"];
  }
}

function validateRollbackPlan(value: unknown): value is EvolutionRollbackPlan {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const plan = value as Partial<EvolutionRollbackPlan>;
  if (plan.strategy !== "RESTORE_CHECKPOINT" && plan.strategy !== "REVERT_CHANGES") {
    return false;
  }
  if (plan.targetVersionId !== undefined && !boundedId(plan.targetVersionId)) return false;
  if (!Array.isArray(plan.steps) || plan.steps.length === 0 || plan.steps.length > 20) {
    return false;
  }
  return plan.steps.every((step) => boundedText(step, M12_LIMITS.MAX_SUMMARY_CHARS));
}

function computeIdentityHash(
  input: Pick<
    EvolutionProposal,
    | "proposalId"
    | "correlationId"
    | "createdBy"
    | "createdAt"
    | "targetScope"
    | "changes"
    | "evidenceRefs"
  >
): string {
  return computeProposalIdentityHash({
    proposalId: input.proposalId,
    correlationId: input.correlationId,
    createdBy: input.createdBy,
    createdAt: input.createdAt,
    targetScope: input.targetScope,
    changes: input.changes,
    evidenceRefs: input.evidenceRefs,
    status: "DRAFT",
  });
}

function computeContentHash(proposal: Omit<EvolutionProposal, "contentHash">): string {
  return hashExcluding(proposal as unknown as Record<string, unknown>, ["contentHash"]);
}

export function createEvolutionProposal(
  input: EvolutionProposalInput
): M12Result<EvolutionProposal> {
  if (input === null || typeof input !== "object") {
    return m12Fail("VALIDATION_FAILED", "proposal input must be an object");
  }
  if (!boundedId(input.proposalId) || !boundedId(input.correlationId)) {
    return m12Fail("VALIDATION_FAILED", "proposalId and correlationId are required");
  }
  if (!boundedText(input.title, M12_LIMITS.MAX_SUMMARY_CHARS)) {
    return m12Fail("VALIDATION_FAILED", "title is required and bounded");
  }
  if (!boundedText(input.rationale, M12_LIMITS.MAX_RATIONALE_CHARS)) {
    return m12Fail("VALIDATION_FAILED", "rationale is required and bounded");
  }
  const actorReport = validateM12Actor(input.createdBy, "createdBy");
  if (!actorReport.ok) {
    return m12Fail(
      "VALIDATION_FAILED",
      actorReport.issues.map((entry) => `${entry.path}: ${entry.message}`).join("; ")
    );
  }

  const createdAt = input.createdAt ?? new Date().toISOString();
  if (!isIsoTimestamp(createdAt)) {
    return m12Fail("VALIDATION_FAILED", "createdAt must be an ISO-8601 UTC timestamp");
  }
  if (!isKnowledgeUsable(input.knowledge, createdAt)) {
    return m12Fail(
      "VALIDATION_FAILED",
      "proposals require usable validated knowledge"
    );
  }
  if (!Array.isArray(input.weaknesses) || input.weaknesses.length === 0) {
    return m12Fail("VALIDATION_FAILED", "at least one weakness is required");
  }
  if (input.weaknesses.length > M12_LIMITS.MAX_RANKED_WEAKNESSES) {
    return m12Fail("LIMIT_EXCEEDED", "too many weaknesses");
  }
  for (const weakness of input.weaknesses) {
    if (!validateWeaknessRecord(weakness)) {
      return m12Fail("VALIDATION_FAILED", "malformed weakness record");
    }
    if (weakness.provenance !== "production" || weakness.trusted !== true) {
      return m12Fail("VALIDATION_FAILED", "weaknesses must be trusted production evidence");
    }
  }

  const comparison = input.comparison;
  if (
    comparison === null ||
    typeof comparison !== "object" ||
    comparison.verdict !== "BENEFIT" ||
    typeof comparison.contentHash !== "string" ||
    typeof comparison.definitionHash !== "string" ||
    typeof comparison.baselineId !== "string" ||
    !Number.isFinite(comparison.relativeDelta)
  ) {
    return m12Fail("VALIDATION_FAILED", "a material measured benefit is required");
  }

  const scopeReport = validateProposalTargetScope(input.targetScope);
  if (!scopeReport.ok) {
    return m12Fail(
      "VALIDATION_FAILED",
      scopeReport.issues.map((entry) => `${entry.path}: ${entry.message}`).join("; ")
    );
  }
  const changesReport = validateProposalChanges(input.changes);
  if (!changesReport.ok) {
    return m12Fail(
      "VALIDATION_FAILED",
      changesReport.issues.map((entry) => `${entry.path}: ${entry.message}`).join("; ")
    );
  }
  if (!Array.isArray(input.changes) || input.changes.length === 0) {
    return m12Fail("VALIDATION_FAILED", "proposal must contain exact changes");
  }
  const allowedFiles = new Set(
    input.targetScope.files
      .map((file) => classifyTargetPath(file))
      .filter((decision) => decision.allowed)
      .map((decision) => (decision.allowed ? decision.path : ""))
  );
  for (const change of input.changes) {
    const decision = classifyTargetPath(change.path);
    if (!decision.allowed) {
      return m12Fail("VALIDATION_FAILED", decision.reason);
    }
    if (!allowedFiles.has(decision.path)) {
      return m12Fail("VALIDATION_FAILED", "change is outside the declared target scope");
    }
  }

  const evidenceReport = validateEvidenceReferences(input.evidenceRefs);
  if (!evidenceReport.ok) {
    return m12Fail(
      "VALIDATION_FAILED",
      evidenceReport.issues.map((entry) => `${entry.path}: ${entry.message}`).join("; ")
    );
  }
  for (const reference of input.evidenceRefs) {
    if (reference.provenance !== "production" || reference.trusted !== true) {
      return m12Fail(
        "VALIDATION_FAILED",
        "proposal evidence must be trusted production evidence"
      );
    }
  }
  if (!isRiskLevel(input.risk)) {
    return m12Fail("VALIDATION_FAILED", "unknown proposal risk level");
  }
  if (!validateRollbackPlan(input.rollbackPlan)) {
    return m12Fail("VALIDATION_FAILED", "rollback plan is required and bounded");
  }

  const identity = {
    proposalId: input.proposalId,
    correlationId: input.correlationId,
    createdBy: input.createdBy,
    createdAt,
    targetScope: input.targetScope,
    changes: input.changes,
    evidenceRefs: input.evidenceRefs,
  };
  const base = {
    ...identity,
    proposalHash: computeIdentityHash(identity),
    title: input.title,
    rationale: input.rationale,
    knowledgeId: input.knowledge.knowledgeId,
    knowledgeHash: input.knowledge.contentHash,
    weaknessIds: input.weaknesses.map((weakness) => weakness.weaknessId).sort(),
    baselineId: comparison.baselineId,
    definitionHash: comparison.definitionHash,
    comparisonHash: comparison.contentHash,
    expectedBenefit: comparison.relativeDelta,
    risk: input.risk,
    requiredRoles: requiredRolesForRisk(input.risk),
    rollbackPlan: input.rollbackPlan,
    state: "DRAFT" as const,
  };
  const proposal: EvolutionProposal = {
    ...base,
    contentHash: computeContentHash(base),
  };
  return m12Ok(proposal);
}

/** Re-derives both identity and content hashes and checks the record shape. */
export function verifyEvolutionProposal(value: unknown): boolean {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const proposal = value as EvolutionProposal;
  try {
    if (proposal.proposalHash !== computeIdentityHash(proposal)) return false;
    const { contentHash: _ignored, ...rest } = proposal;
    if (_ignored !== computeContentHash(rest)) return false;
    return (
      Boolean(proposal.proposalId) &&
      Array.isArray(proposal.changes) &&
      proposal.changes.length > 0 &&
      Array.isArray(proposal.requiredRoles) &&
      proposal.requiredRoles.length > 0
    );
  } catch {
    return false;
  }
}

/** Advances the proposal state along the declared lifecycle only. */
export function transitionEvolutionProposal(
  proposal: EvolutionProposal,
  target: EvolutionProposalState
): M12Result<EvolutionProposal> {
  if (!(EVOLUTION_PROPOSAL_STATES as readonly string[]).includes(target)) {
    return m12Fail("VALIDATION_FAILED", "unknown proposal state");
  }
  if (!isValidProposalTransition(proposal.state, target)) {
    return m12Fail("CONFLICT", `proposal cannot transition from ${proposal.state} to ${target}`);
  }
  const base = { ...proposal, state: target };
  return m12Ok({
    ...base,
    contentHash: computeContentHash(base),
  });
}

/**
 * Builds an M11-shaped handoff artifact for an approved proposal. This only
 * packages data; M11 still performs candidate generation, review and activation.
 */
export function createEvolutionHandoff(
  proposal: EvolutionProposal,
  handedOffBy: { readonly id: string },
  now?: string
): M12Result<EvolutionHandoffArtifact> {
  if (proposal.state !== "APPROVED") {
    return m12Fail("CONFLICT", "only an approved proposal may be handed off");
  }
  if (!boundedId(handedOffBy?.id)) {
    return m12Fail("VALIDATION_FAILED", "handoff actor id is required");
  }
  const handedOffAt = now ?? new Date().toISOString();
  if (!isIsoTimestamp(handedOffAt)) {
    return m12Fail("VALIDATION_FAILED", "handoff time must be an ISO-8601 UTC timestamp");
  }
  const base = {
    proposalId: proposal.proposalId,
    proposalHash: proposal.proposalHash,
    status: "APPROVED" as const,
    changes: proposal.changes,
    requiredApprovals: proposal.requiredRoles.map((role) => ({
      role,
      required: true,
      reason: "deterministic risk policy",
    })),
    evidence: proposal.evidenceRefs.map((reference) => ({
      refId: reference.refId,
      type: reference.type,
      location: reference.location,
      timestamp: reference.timestamp,
      integrityHash: reference.integrityHash,
      sizeBytes: reference.sizeBytes,
      contentType: reference.contentType,
    })),
    rollbackPlan: proposal.rollbackPlan,
    handedOffAt,
    handedOffBy: handedOffBy.id,
  };
  return m12Ok({
    ...base,
    contentHash: hashExcluding(base as unknown as Record<string, unknown>, ["contentHash"]),
  });
}
