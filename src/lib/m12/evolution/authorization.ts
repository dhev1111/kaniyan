/**
 * M12.4 — Deterministic, human-only authorization assessment.
 *
 * M12 can build a request and assess a complete decision set, but it cannot
 * grant permission or drive activation. The result is an assessment that M11
 * or a caller may use; M11 remains the authority that actually gates mutation.
 */

import { M12_LIMITS } from "../limits";
import { hashExcluding, m12Hash } from "../serialization";
import { m12Fail, m12Ok } from "../types";
import type {
  AuthorizationDecision,
  AuthorizationRequest,
  AuthorizationRole,
  ExperimentReference,
  M11Actor,
  M12Result,
} from "../types";
import { AUTHORIZATION_ROLES } from "../types";
import {
  isIsoTimestamp,
  validateAuthorizationDecisions,
  validateAuthorizationRequest,
  validateM12Actor,
} from "../validation";
import { verifyEvolutionProposal } from "./proposal";
import { verifyEvaluationVerdict, verifyFrozenCriteria } from "./evaluation";
import type {
  AuthorizationAssessment,
  EvaluationVerdict,
  EvolutionProposal,
  FrozenEvaluationCriteria,
} from "./types";

export interface AuthorizationRequestInput {
  readonly proposal: EvolutionProposal;
  readonly criteria: FrozenEvaluationCriteria;
  readonly experiment: ExperimentReference;
  readonly verdict: EvaluationVerdict;
  readonly requestedBy: M11Actor;
  readonly ticketId: string;
  readonly ttlMs?: number;
  readonly requestId?: string;
  readonly now?: string;
}

function boundedId(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0 && value.length <= M12_LIMITS.MAX_ID_CHARS;
}

function isAuthorizationRole(value: unknown): value is AuthorizationRole {
  return typeof value === "string" && (AUTHORIZATION_ROLES as readonly string[]).includes(value);
}

export function createProposalAuthorizationRequest(
  input: AuthorizationRequestInput
): M12Result<AuthorizationRequest> {
  const { proposal, criteria, experiment, verdict } = input;
  if (!verifyEvolutionProposal(proposal)) {
    return m12Fail("VALIDATION_FAILED", "proposal integrity verification failed");
  }
  if (!verifyFrozenCriteria(criteria) || !verifyEvaluationVerdict(verdict)) {
    return m12Fail("VALIDATION_FAILED", "criteria or verdict integrity verification failed");
  }
  if (proposal.state !== "EVALUATED" && proposal.state !== "AWAITING_HUMAN") {
    return m12Fail("CONFLICT", "authorization requires an evaluated proposal");
  }
  if (verdict.verdict !== "PASS") {
    return m12Fail("CONFLICT", "only a PASS verdict may request authorization");
  }
  if (
    verdict.proposalId !== proposal.proposalId ||
    verdict.proposalHash !== proposal.proposalHash ||
    verdict.criteriaHash !== criteria.contentHash ||
    verdict.experimentId !== experiment.experimentId ||
    verdict.experimentHash !== experiment.contentHash
  ) {
    return m12Fail("VALIDATION_FAILED", "verdict is not bound to these inputs");
  }
  if (
    criteria.proposalHash !== proposal.proposalHash ||
    experiment.proposalHash !== proposal.proposalHash ||
    experiment.criteriaHash !== criteria.contentHash
  ) {
    return m12Fail("VALIDATION_FAILED", "request inputs are not mutually bound");
  }

  const actorReport = validateM12Actor(input.requestedBy, "requestedBy");
  if (!actorReport.ok) {
    return m12Fail(
      "VALIDATION_FAILED",
      actorReport.issues.map((entry) => `${entry.path}: ${entry.message}`).join("; ")
    );
  }
  if (!boundedId(input.ticketId)) {
    return m12Fail("VALIDATION_FAILED", "ticketId is required");
  }

  const requiredRoles: AuthorizationRole[] = [];
  for (const role of proposal.requiredRoles) {
    if (!isAuthorizationRole(role)) {
      return m12Fail("VALIDATION_FAILED", `unknown required role "${role}"`);
    }
    if (!requiredRoles.includes(role)) requiredRoles.push(role);
  }
  if (requiredRoles.length === 0 || requiredRoles.length > M12_LIMITS.MAX_REQUIRED_ROLES) {
    return m12Fail("VALIDATION_FAILED", "required roles are missing or unbounded");
  }
  if (!requiredRoles.includes("user")) {
    return m12Fail("VALIDATION_FAILED", "human user approval is always required");
  }

  const now = input.now ?? new Date().toISOString();
  if (!isIsoTimestamp(now)) {
    return m12Fail("VALIDATION_FAILED", "request time must be an ISO timestamp");
  }
  const requestedTtl = input.ttlMs ?? M12_LIMITS.MAX_AUTHORIZATION_TTL_MS;
  const ttlMs = Number.isFinite(requestedTtl) && requestedTtl > 0
    ? Math.min(Math.floor(requestedTtl), M12_LIMITS.MAX_AUTHORIZATION_TTL_MS)
    : M12_LIMITS.MAX_AUTHORIZATION_TTL_MS;
  const expiresAt = new Date(Date.parse(now) + ttlMs).toISOString();
  const requestId =
    input.requestId ??
    `auth-${m12Hash(`${proposal.proposalId}|${verdict.contentHash}|${now}`).slice(0, 24)}`;

  const base = {
    requestId,
    proposalId: proposal.proposalId,
    proposalHash: proposal.proposalHash,
    experimentId: experiment.experimentId,
    experimentHash: experiment.contentHash,
    criteriaHash: criteria.contentHash,
    requiredRoles,
    requestedBy: input.requestedBy,
    ticketId: input.ticketId,
    status: "PENDING" as const,
    createdAt: now,
    expiresAt,
  };
  const request: AuthorizationRequest = {
    ...base,
    contentHash: hashExcluding(base as unknown as Record<string, unknown>, ["contentHash", "status"]),
  };
  const report = validateAuthorizationRequest(request, { now });
  if (!report.ok) {
    return m12Fail(
      "VALIDATION_FAILED",
      report.issues.map((entry) => `${entry.path}: ${entry.message}`).join("; ")
    );
  }
  return m12Ok(request);
}

/**
 * Assesses a complete human decision set. Returns an advisory assessment only;
 * it never consumes the request or activates anything.
 */
export function assessAuthorization(
  request: AuthorizationRequest,
  decisions: readonly AuthorizationDecision[],
  now?: string
): M12Result<AuthorizationAssessment> {
  const nowValue = now ?? new Date().toISOString();
  if (!isIsoTimestamp(nowValue)) {
    return m12Fail("VALIDATION_FAILED", "assessment time must be an ISO timestamp");
  }
  const nowMs = Date.parse(nowValue);
  const createdMs = Date.parse(request.createdAt);
  const expiresMs = Date.parse(request.expiresAt);
  if (
    Number.isFinite(createdMs) &&
    Number.isFinite(expiresMs) &&
    (nowMs < createdMs || nowMs >= expiresMs)
  ) {
    return m12Ok({
      authorized: false,
      request,
      reason: "authorization request is not currently valid",
      assessedAt: nowValue,
    });
  }
  const report = validateAuthorizationDecisions(decisions, request);
  if (!report.ok) {
    return m12Ok({
      authorized: false,
      request,
      reason: report.issues.map((entry) => `${entry.path}: ${entry.message}`).join("; "),
      assessedAt: nowValue,
    });
  }
  const approvedRoles = [
    ...new Set(
      decisions
        .filter((decision) => decision.decision === "APPROVED")
        .map((decision) => decision.role)
    ),
  ];
  return m12Ok({
    authorized: true,
    request,
    approvedRoles,
    assessedAt: nowValue,
  });
}
