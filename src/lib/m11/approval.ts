/**
 * M11 — Human approval gateway (M6 ApprovalStore).
 *
 * Rules enforced here:
 * - The requester is the AI that created the candidate.
 * - Approvers must be human; an AI cannot impersonate a human.
 * - An approver cannot approve their own request or the candidate they created.
 * - Every required role (including "user") must be covered.
 * - One human cannot cover multiple required roles.
 * - Denial prevents activation; M6 TTL bounds are respected.
 */

import type { ApprovalStore } from "../capabilities/approvals";
import { verifyCandidateIntegrity } from "./candidate";
import {
  ApprovalSession,
  ImprovementCandidate,
  M11Actor,
  M11_LIMITS,
  M11Result,
  RoleApproval,
  m11Fail,
  m11Ok,
} from "./types";

export interface ApprovalRequestInput {
  readonly candidate: ImprovementCandidate;
  readonly requester: M11Actor;
  readonly requiredRoles?: readonly string[];
  readonly ttlMs?: number;
  readonly now?: string;
}

export interface ApproveRoleOptions {
  readonly reason?: string;
  readonly now?: string;
}

export interface ApprovalGateway {
  request(input: ApprovalRequestInput): M11Result<ApprovalSession>;
  approve(
    candidateId: string,
    role: string,
    approver: M11Actor,
    options?: ApproveRoleOptions
  ): M11Result<ApprovalSession>;
  deny(
    candidateId: string,
    approver: M11Actor,
    reason?: string,
    now?: string
  ): M11Result<ApprovalSession>;
  getSession(candidateId: string): ApprovalSession | undefined;
  isApproved(candidateId: string): boolean;
}

function dedupeRoles(roles: readonly string[]): string[] {
  const set = new Set<string>();
  for (const role of roles) {
    if (typeof role === "string" && role.trim() !== "") set.add(role);
  }
  set.add("user");
  return [...set];
}

export function createApprovalGateway(store: ApprovalStore): ApprovalGateway {
  const sessions = new Map<string, ApprovalSession>();

  function clone(session: ApprovalSession): ApprovalSession {
    return {
      ...session,
      requiredRoles: [...session.requiredRoles],
      roleApprovals: session.roleApprovals.map((approval) => ({
        ...approval,
        approver: { ...approval.approver },
      })),
    };
  }

  return {
    request(input: ApprovalRequestInput): M11Result<ApprovalSession> {
      const { candidate, requester } = input;
      if (requester.kind !== "ai") {
        return m11Fail("FORBIDDEN", "only an AI requester may open an approval request");
      }
      if (requester.id !== candidate.createdBy.id) {
        return m11Fail("FORBIDDEN", "requester must be the candidate creator");
      }
      const integrity = verifyCandidateIntegrity(candidate);
      if (!integrity.ok) return integrity;
      if (sessions.has(candidate.candidateId)) {
        return m11Fail("CONFLICT", `approval already requested for ${candidate.candidateId}`);
      }

      const requiredRoles = dedupeRoles(input.requiredRoles ?? candidate.requiredApprovals);
      const ttlMs = input.ttlMs ?? M11_LIMITS.MAX_APPROVAL_TTL_MS;
      if (!Number.isInteger(ttlMs) || ttlMs < 1_000 || ttlMs > M11_LIMITS.MAX_APPROVAL_TTL_MS) {
        return m11Fail(
          "VALIDATION_FAILED",
          `ttlMs must be within 1000..${M11_LIMITS.MAX_APPROVAL_TTL_MS}`
        );
      }

      const issued = store.issue({
        operationId: candidate.candidateId,
        toolId: "m11.candidate.activate",
        toolVersion: 1,
        action: "candidate.activate",
        inputFingerprint: candidate.contentHash,
        requester: requester.id,
        ttlMs,
        now: input.now,
      });
      if (!issued.ok) {
        return m11Fail(
          "VALIDATION_FAILED",
          issued.issues.map((entry) => `${entry.path}: ${entry.message}`).join("; ")
        );
      }

      const session: ApprovalSession = {
        candidateId: candidate.candidateId,
        ticketId: issued.ticket.ticketId,
        requester: { ...requester },
        requiredRoles,
        roleApprovals: [],
        status: "pending",
        createdAt: issued.ticket.createdAt,
      };
      sessions.set(candidate.candidateId, session);
      return m11Ok(clone(session));
    },

    approve(
      candidateId: string,
      role: string,
      approver: M11Actor,
      options: ApproveRoleOptions = {}
    ): M11Result<ApprovalSession> {
      const session = sessions.get(candidateId);
      if (session === undefined) {
        return m11Fail("NOT_FOUND", `no approval request for ${candidateId}`);
      }
      if (session.status !== "pending") {
        return m11Fail("INVALID_STATE", `approval is already ${session.status}`);
      }
      if (approver.kind !== "human") {
        return m11Fail("FORBIDDEN", "only a human may approve");
      }
      if (approver.id === session.requester.id) {
        return m11Fail("FORBIDDEN", "requester cannot approve their own request");
      }
      if (!session.requiredRoles.includes(role)) {
        return m11Fail("VALIDATION_FAILED", `role "${role}" is not required`);
      }
      if (session.roleApprovals.some((entry) => entry.role === role)) {
        return m11Fail("CONFLICT", `role "${role}" is already approved`);
      }
      if (session.roleApprovals.some((entry) => entry.approver.id === approver.id)) {
        return m11Fail("FORBIDDEN", "one approver cannot cover multiple required roles");
      }

      const approvedAt = options.now ?? new Date().toISOString();
      const roleApprovals: RoleApproval[] = [
        ...session.roleApprovals,
        { role, approver: { ...approver }, approvedAt },
      ];

      const covered = new Set(roleApprovals.map((entry) => entry.role));
      const complete = session.requiredRoles.every((required) => covered.has(required));

      if (complete) {
        const resolved = store.resolve(session.ticketId, {
          decision: "approved",
          approver: approver.id,
          reason: options.reason ?? "all required roles approved",
          now: approvedAt,
        });
        if (!resolved.ok) {
          return m11Fail(
            "OPERATION_FAILED",
            resolved.issues.map((entry) => `${entry.path}: ${entry.message}`).join("; ")
          );
        }
        const updated: ApprovalSession = {
          ...session,
          roleApprovals,
          status: "approved",
          resolvedAt: approvedAt,
        };
        sessions.set(candidateId, updated);
        return m11Ok(clone(updated));
      }

      const updated: ApprovalSession = { ...session, roleApprovals };
      sessions.set(candidateId, updated);
      return m11Ok(clone(updated));
    },

    deny(
      candidateId: string,
      approver: M11Actor,
      reason?: string,
      now?: string
    ): M11Result<ApprovalSession> {
      const session = sessions.get(candidateId);
      if (session === undefined) {
        return m11Fail("NOT_FOUND", `no approval request for ${candidateId}`);
      }
      if (session.status !== "pending") {
        return m11Fail("INVALID_STATE", `approval is already ${session.status}`);
      }
      if (approver.kind !== "human") {
        return m11Fail("FORBIDDEN", "only a human may deny");
      }
      if (approver.id === session.requester.id) {
        return m11Fail("FORBIDDEN", "requester cannot resolve their own request");
      }

      const resolvedAt = now ?? new Date().toISOString();
      const resolved = store.resolve(session.ticketId, {
        decision: "denied",
        approver: approver.id,
        reason: reason ?? "denied",
        now: resolvedAt,
      });
      if (!resolved.ok) {
        return m11Fail(
          "OPERATION_FAILED",
          resolved.issues.map((entry) => `${entry.path}: ${entry.message}`).join("; ")
        );
      }

      const updated: ApprovalSession = {
        ...session,
        status: "denied",
        deniedBy: { ...approver },
        denialReason: reason ?? "denied",
        resolvedAt,
      };
      sessions.set(candidateId, updated);
      return m11Ok(clone(updated));
    },

    getSession(candidateId: string): ApprovalSession | undefined {
      const session = sessions.get(candidateId);
      return session === undefined ? undefined : clone(session);
    },

    isApproved(candidateId: string): boolean {
      return sessions.get(candidateId)?.status === "approved";
    },
  };
}
