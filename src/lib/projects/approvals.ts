import { ApprovalStore } from "@/lib/capabilities/approvals";
import type { ApprovalTicket } from "@/lib/capabilities/approvals";

export function createProjectApproval(
  approvalStore: ApprovalStore,
  projectId: string,
  taskId: string,
  capabilityId: string,
  toolId: string,
  inputFingerprint: string,
  requester: string,
  ttlMs?: number
): { ok: true; ticket: ApprovalTicket } | { ok: false; issues: string[] } {
  const result = approvalStore.issue({
    operationId: `project-${projectId}-task-${taskId}`,
    toolId,
    toolVersion: 1,
    action: "project.task.execute",
    inputFingerprint,
    requester,
    ttlMs,
  });

  if (!result.ok) {
    return { ok: false, issues: result.issues.map((i) => i.message) };
  }

  return { ok: true, ticket: result.ticket };
}

export function validateProjectApproval(
  ticket: ApprovalTicket | undefined,
  now?: string
): { valid: boolean; error?: string } {
  void now;
  if (!ticket) {
    return { valid: false, error: "No approval ticket" };
  }

  if (ticket.status === "expired") {
    return { valid: false, error: "Approval ticket has expired" };
  }

  if (ticket.status !== "approved") {
    return { valid: false, error: `Approval ticket status: ${ticket.status}` };
  }

  return { valid: true };
}

export function isApprovalExpired(ticket: ApprovalTicket, now: string): boolean {
  void now;
  const expiresAt = new Date(ticket.expiresAt).getTime();
  const nowTime = new Date(now).getTime();
  return nowTime >= expiresAt;
}

export function consumeApproval(approvalStore: ApprovalStore, ticketId: string): boolean {
  const ticket = approvalStore.consume(ticketId);
  return ticket !== undefined;
}
