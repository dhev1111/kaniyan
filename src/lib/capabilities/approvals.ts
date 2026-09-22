/**
 * M6 – Bounded approval tickets.
 * Approval-required actions suspend with a ticket; an external approver
 * resolves it. Self-approval (approver === requester) is always rejected.
 * Tickets expire; resolution is a recorded act, execution stays separate.
 */

import { M6_LIMITS } from "./limits";
import type { ValidationIssue } from "./types";

export type ApprovalStatus =
  | "pending"
  | "approved"
  | "denied"
  | "expired"
  | "consumed";

export interface ApprovalTicket {
  ticketId: string;
  operationId: string;
  toolId: string;
  toolVersion: number;
  action: string;
  inputFingerprint: string;
  scope?: string;
  requester: string;
  status: ApprovalStatus;
  createdAt: string;
  expiresAt: string;
  approvalRecord?: ApprovalRecord;
}

export interface ApprovalRecord {
  ticketId: string;
  decision: "approved" | "denied";
  approver: string;
  reason: string;
  decidedAt: string;
}

export interface ApprovalResolution {
  decision: "approved" | "denied";
  approver: string;
  reason?: string;
  now?: string;
}

export type TicketResult =
  | { ok: true; ticket: ApprovalTicket }
  | { ok: false; issues: ValidationIssue[] };

function issue(path: string, message: string): ValidationIssue {
  return { path, message };
}

export interface IssueTicketInput {
  operationId: string;
  toolId: string;
  toolVersion: number;
  action: string;
  inputFingerprint: string;
  scope?: string;
  requester: string;
  ttlMs?: number;
  now?: string;
}

function toTime(value: string): number {
  return new Date(value).getTime();
}

export class ApprovalStore {
  private readonly tickets = new Map<string, ApprovalTicket>();
  private counter = 0;

  issue(input: IssueTicketInput): TicketResult {
    const issues: ValidationIssue[] = [];
    if (typeof input.operationId !== "string" || input.operationId.trim() === "") {
      issues.push(issue("operationId", "operationId must be a non-empty string"));
    }
    if (typeof input.toolId !== "string" || input.toolId.trim() === "") {
      issues.push(issue("toolId", "toolId must be a non-empty string"));
    }
    if (!Number.isInteger(input.toolVersion) || input.toolVersion < 1) {
      issues.push(issue("toolVersion", "toolVersion must be an integer >= 1"));
    }
    if (typeof input.action !== "string" || input.action.trim() === "") {
      issues.push(issue("action", "action must be a non-empty string"));
    }
    if (typeof input.requester !== "string" || input.requester.trim() === "") {
      issues.push(issue("requester", "requester must be a non-empty string"));
    }
    const ttl = input.ttlMs ?? M6_LIMITS.MAX_APPROVAL_TTL_MS;
    if (!Number.isInteger(ttl) || ttl < M6_LIMITS.MIN_APPROVAL_TTL_MS || ttl > M6_LIMITS.MAX_APPROVAL_TTL_MS) {
      issues.push(
        issue("ttlMs", `ttlMs must be within ${M6_LIMITS.MIN_APPROVAL_TTL_MS}..${M6_LIMITS.MAX_APPROVAL_TTL_MS}`)
      );
    }
    if (issues.length > 0) return { ok: false, issues };
    const pending = this.listPending().length;
    if (pending >= M6_LIMITS.MAX_PENDING_APPROVALS) {
      return {
        ok: false,
        issues: [issue("store", `pending approval bound reached (${M6_LIMITS.MAX_PENDING_APPROVALS})`)],
      };
    }
    const now = input.now ?? new Date().toISOString();
    this.counter += 1;
    const ticket: ApprovalTicket = {
      ticketId: `appr-${this.counter}`,
      operationId: input.operationId,
      toolId: input.toolId,
      toolVersion: input.toolVersion,
      action: input.action,
      inputFingerprint: input.inputFingerprint,
      scope: input.scope,
      requester: input.requester,
      status: "pending",
      createdAt: now,
      expiresAt: new Date(toTime(now) + ttl).toISOString(),
    };
    this.tickets.set(ticket.ticketId, ticket);
    return { ok: true, ticket: { ...ticket } };
  }

  get(ticketId: string, now?: string): ApprovalTicket | undefined {
    const found = this.tickets.get(ticketId);
    if (!found) return undefined;
    if (found.status === "pending" && now !== undefined && toTime(now) >= toTime(found.expiresAt)) {
      const expired = { ...found, status: "expired" as ApprovalStatus };
      this.tickets.set(ticketId, expired);
      return { ...expired };
    }
    return { ...found };
  }

  resolve(ticketId: string, resolution: ApprovalResolution): TicketResult {
    const now = resolution.now ?? new Date().toISOString();
    const found = this.tickets.get(ticketId);
    if (!found) {
      return { ok: false, issues: [issue("ticketId", `unknown ticket: ${ticketId}`)] };
    }
    if (found.status !== "pending") {
      return {
        ok: false,
        issues: [issue("ticketId", `ticket is not pending (status: ${found.status})`)],
      };
    }
    if (toTime(now) >= toTime(found.expiresAt)) {
      this.tickets.set(ticketId, { ...found, status: "expired" });
      return { ok: false, issues: [issue("ticketId", "ticket has expired")] };
    }
    if (typeof resolution.approver !== "string" || resolution.approver.trim() === "") {
      return { ok: false, issues: [issue("approver", "approver must be a non-empty string")] };
    }
    if (resolution.approver === found.requester) {
      return { ok: false, issues: [issue("approver", "requester cannot approve its own action")] };
    }
    if (resolution.decision !== "approved" && resolution.decision !== "denied") {
      return { ok: false, issues: [issue("decision", 'decision must be "approved" or "denied"')] };
    }
    const updated: ApprovalTicket = {
      ...found,
      status: resolution.decision,
      approvalRecord: {
        ticketId,
        decision: resolution.decision,
        approver: resolution.approver,
        reason: resolution.reason ?? "",
        decidedAt: now,
      },
    };
    this.tickets.set(ticketId, updated);
    return { ok: true, ticket: { ...updated } };
  }

  consume(ticketId: string): ApprovalTicket | undefined {
    const found = this.tickets.get(ticketId);
    if (!found || found.status !== "approved") return undefined;
    const consumed = { ...found, status: "consumed" as ApprovalStatus };
    this.tickets.set(ticketId, consumed);
    return { ...consumed };
  }

  expireOverdue(now: string): number {
    let expired = 0;
    for (const [id, ticket] of this.tickets) {
      if (ticket.status === "pending" && toTime(now) >= toTime(ticket.expiresAt)) {
        this.tickets.set(id, { ...ticket, status: "expired" });
        expired += 1;
      }
    }
    return expired;
  }

  listPending(): ApprovalTicket[] {
    return [...this.tickets.values()]
      .filter((ticket) => ticket.status === "pending")
      .map((ticket) => ({ ...ticket }));
  }

  count(): number {
    return this.tickets.size;
  }
}

export function createApprovalStore(): ApprovalStore {
  return new ApprovalStore();
}
