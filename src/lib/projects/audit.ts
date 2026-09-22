import { M6_LIMITS } from "@/lib/capabilities/limits";
import { AuditLog, redactSecrets } from "@/lib/capabilities/audit";
import type { AuditAction, AuditEvent } from "@/lib/types";
import type { AuditEntry, AuditEntryInput } from "@/lib/capabilities/audit";
import type { CapabilityErrorCode } from "@/lib/capabilities/types";

export class ProjectAuditLog {
  private readonly entries: AuditEntry[] = [];
  private seq = 0;
  private readonly auditLog: AuditLog;

  constructor(auditLog?: AuditLog) {
    this.auditLog = auditLog ?? new AuditLog();
  }

  append(input: Omit<AuditEntryInput, "now">): AuditEntry {
    this.seq += 1;
    const entry: AuditEntry = {
      seq: this.seq,
      timestamp: new Date().toISOString(),
      ...input,
      detail: typeof input.detail === "string" ? (redactSecrets(input.detail) as string) : "",
    };
    this.entries.push(entry);
    if (this.entries.length > M6_LIMITS.MAX_AUDIT_RECORDS) {
      this.entries.splice(0, this.entries.length - M6_LIMITS.MAX_AUDIT_RECORDS);
    }
    return { ...entry };
  }

  list(): AuditEntry[] {
    return this.entries.map((entry) => ({ ...entry }));
  }

  count(): number {
    return this.entries.length;
  }

  toAuditEvent(entry: AuditEntry): AuditEvent {
    return {
      id: `project-audit-${entry.seq}`,
      action: entry.action as AuditAction,
      entityType: entry.capabilityType ?? "project",
      entityId: entry.capabilityId,
      actor: entry.actor,
      details: entry.detail,
      metadata: {
        operationId: entry.operationId,
        status: entry.status,
        decision: entry.decision ?? "",
        approvalId: entry.approvalId ?? "",
        errorCode: entry.errorCode ?? "",
      },
      riskLevel: entry.status === "failure" ? "medium" : "low",
      timestamp: entry.timestamp,
    };
  }
}

export function createProjectAuditEntry(
  action: AuditAction,
  projectId: string,
  actor: string,
  details: string,
  options?: {
    status?: "success" | "failure" | "suspended";
    decision?: string;
    approvalId?: string;
    errorCode?: string;
  }
): Omit<AuditEntryInput, "now"> {
  return {
    operationId: `project-${projectId}-${action}`,
    actor,
    capabilityType: "tool",
    capabilityId: projectId,
    capabilityVersion: 1,
    action,
    status: options?.status ?? "success",
    decision: options?.decision,
    approvalId: options?.approvalId,
    errorCode: options?.errorCode as CapabilityErrorCode | undefined,
    detail: details,
  };
}
