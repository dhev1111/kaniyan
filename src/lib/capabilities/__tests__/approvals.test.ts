/**
 * M6 – Approval ticket tests: issue, approve, deny, expiry,
 * scope rules, and self-approval rejection.
 */

import { ApprovalStore, createApprovalStore } from "@/lib/capabilities/approvals";
import { M6_LIMITS } from "@/lib/capabilities/limits";

const NOW = "2026-09-15T12:00:00.000Z";

function store(): ApprovalStore {
  return createApprovalStore();
}

function issueInput(overrides = {}) {
  return {
    operationId: "op-1",
    toolId: "test.echo",
    toolVersion: 1,
    action: "tool.execute",
    inputFingerprint: "fp-1",
    requester: "agent-a",
    now: NOW,
    ...overrides,
  };
}

describe("M6 – approval tickets", () => {
  it("issues tickets with bounded expiry", () => {
    const approvals = store();
    const result = approvals.issue(issueInput());
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.ticket.ticketId).toBe("appr-1");
    expect(result.ticket.status).toBe("pending");
    expect(result.ticket.expiresAt > NOW).toBe(true);
  });

  it("rejects malformed ticket requests", () => {
    const approvals = store();
    expect(approvals.issue(issueInput({ operationId: "" })).ok).toBe(false);
    expect(approvals.issue(issueInput({ requester: "" })).ok).toBe(false);
    expect(approvals.issue(issueInput({ ttlMs: 0 })).ok).toBe(false);
    expect(
      approvals.issue(issueInput({ ttlMs: M6_LIMITS.MAX_APPROVAL_TTL_MS + 1 })).ok
    ).toBe(false);
    expect(approvals.count()).toBe(0);
  });

  it("bounds the pending queue", () => {
    const approvals = store();
    for (let i = 0; i < M6_LIMITS.MAX_PENDING_APPROVALS; i++) {
      const result = approvals.issue(issueInput({ operationId: `op-${i}` }));
      expect(result.ok).toBe(true);
    }
    expect(approvals.issue(issueInput({ operationId: "overflow" })).ok).toBe(false);
  });

  it("approves with an external approver and records it", () => {
    const approvals = store();
    const issued = approvals.issue(issueInput());
    if (!issued.ok) return;
    const resolved = approvals.resolve(issued.ticket.ticketId, {
      decision: "approved",
      approver: "human-operator",
      now: NOW,
    });
    expect(resolved.ok).toBe(true);
    if (!resolved.ok) return;
    expect(resolved.ticket.status).toBe("approved");
    expect(resolved.ticket.approvalRecord?.approver).toBe("human-operator");
  });

  it("records denials", () => {
    const approvals = store();
    const issued = approvals.issue(issueInput());
    if (!issued.ok) return;
    const resolved = approvals.resolve(issued.ticket.ticketId, {
      decision: "denied",
      approver: "human-operator",
      reason: "too risky",
      now: NOW,
    });
    expect(resolved.ok).toBe(true);
    if (!resolved.ok) return;
    expect(resolved.ticket.status).toBe("denied");
  });

  it("rejects self-approval deterministically", () => {
    const approvals = store();
    const issued = approvals.issue(issueInput({ requester: "agent-a" }));
    if (!issued.ok) return;
    const resolved = approvals.resolve(issued.ticket.ticketId, {
      decision: "approved",
      approver: "agent-a",
      now: NOW,
    });
    expect(resolved.ok).toBe(false);
    expect(approvals.get(issued.ticket.ticketId, NOW)?.status).toBe("pending");
  });

  it("rejects resolution of unknown or settled tickets", () => {
    const approvals = store();
    expect(
      approvals.resolve("appr-999", { decision: "approved", approver: "human", now: NOW }).ok
    ).toBe(false);
    const issued = approvals.issue(issueInput());
    if (!issued.ok) return;
    approvals.resolve(issued.ticket.ticketId, { decision: "approved", approver: "human", now: NOW });
    expect(
      approvals.resolve(issued.ticket.ticketId, { decision: "approved", approver: "human", now: NOW }).ok
    ).toBe(false);
  });

  it("expires tickets and sweeps overdue ones", () => {
    const approvals = store();
    const issued = approvals.issue(issueInput({ ttlMs: M6_LIMITS.MIN_APPROVAL_TTL_MS }));
    if (!issued.ok) return;
    const after = new Date(new Date(NOW).getTime() + M6_LIMITS.MAX_APPROVAL_TTL_MS).toISOString();
    expect(approvals.get(issued.ticket.ticketId, after)?.status).toBe("expired");
    const second = approvals.issue(issueInput({ operationId: "op-2" }));
    if (!second.ok) return;
    expect(approvals.expireOverdue(after)).toBe(1);
    expect(
      approvals.resolve(second.ticket.ticketId, { decision: "approved", approver: "human", now: after }).ok
    ).toBe(false);
  });

  it("consumes approved tickets exactly once", () => {
    const approvals = store();
    const issued = approvals.issue(issueInput());
    if (!issued.ok) return;
    expect(approvals.consume(issued.ticket.ticketId)).toBeUndefined();
    approvals.resolve(issued.ticket.ticketId, { decision: "approved", approver: "human", now: NOW });
    expect(approvals.consume(issued.ticket.ticketId)?.status).toBe("consumed");
    expect(approvals.consume(issued.ticket.ticketId)).toBeUndefined();
  });

  it("tracks the pending set", () => {
    const approvals = store();
    approvals.issue(issueInput({ operationId: "op-1" }));
    approvals.issue(issueInput({ operationId: "op-2" }));
    expect(approvals.listPending().length).toBe(2);
  });
});
