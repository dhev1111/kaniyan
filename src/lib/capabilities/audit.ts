/**
 * M6 – Append-only bounded audit log for capability operations.
 * AuditEvent-compatible records; secrets are redacted before storage;
 * only sizes/fingerprints of payloads are kept, never raw credentials.
 */

import { fnv1a36 } from "../memory/util";
import { M6_LIMITS } from "./limits";
import type { AuditAction, AuditEvent } from "../types";
import type { CapabilityErrorCode, CapabilityPermission } from "./types";

const REDACTED = "[redacted]";

const SENSITIVE_KEY_PARTS = [
  "key",
  "token",
  "secret",
  "password",
  "passwd",
  "credential",
  "apikey",
  "api_key",
  "accesstoken",
  "access_token",
  "privatekey",
  "private_key",
  "authorization",
  "auth",
  "bearer",
];

function isSensitiveKey(key: string): boolean {
  const lower = key.toLowerCase().replace(/[^a-z]/g, "");
  return SENSITIVE_KEY_PARTS.some((part) => lower.includes(part.replace(/[^a-z]/g, "")));
}

function truncateLong(value: string): string {
  if (value.length > M6_LIMITS.MAX_PROMPT_CHARS) {
    return `${value.slice(0, M6_LIMITS.MAX_PROMPT_CHARS)}...[truncated]`;
  }
  return value;
}

const SECRET_VALUE_PATTERNS: readonly RegExp[] = [
  /\bsk-(live|test)-[A-Za-z0-9-_]{4,}/g,
  /\bgh[pousr]_[A-Za-z0-9]{4,}/g,
  /\bxox[a-z]-[A-Za-z0-9-]{4,}/g,
  /\bAKIA[0-9A-Z]{16}/g,
  /\bbearer\s+[A-Za-z0-9\-._~+/=]{8,}/gi,
];

function scrubSecretValues(value: string): string {
  let cleaned = value;
  for (const pattern of SECRET_VALUE_PATTERNS) {
    pattern.lastIndex = 0;
    cleaned = cleaned.replace(pattern, "[redacted]");
  }
  return cleaned;
}

export function redactSecrets(value: unknown, depth = 0): unknown {
  if (depth > M6_LIMITS.MAX_INPUT_DEPTH) return "[truncated: depth]";
  if (typeof value === "string") return truncateLong(scrubSecretValues(value));
  if (Array.isArray(value)) {
    return value.map((entry) => redactSecrets(entry, depth + 1));
  }
  if (value !== null && typeof value === "object") {
    const cleaned: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      cleaned[key] = isSensitiveKey(key) ? REDACTED : redactSecrets(entry, depth + 1);
    }
    return cleaned;
  }
  return value;
}

export function fingerprintValue(value: unknown): string {
  let text = "";
  try {
    text = JSON.stringify(value) ?? "";
  } catch {
    text = String(value);
  }
  return fnv1a36(text);
}

export interface AuditEntryInput {
  operationId: string;
  actor: string;
  capabilityType: "skill" | "tool" | "mcp";
  capabilityId: string;
  capabilityVersion: number;
  action: AuditAction;
  decision?: string;
  approvalId?: string;
  status: "success" | "failure" | "suspended";
  durationMs?: number;
  errorCode?: CapabilityErrorCode;
  permissions?: CapabilityPermission[];
  inputChars?: number;
  outputChars?: number;
  provenance?: string;
  detail?: string;
  now?: string;
}

export interface AuditEntry extends Omit<AuditEntryInput, "now" | "detail"> {
  seq: number;
  timestamp: string;
  detail: string;
}

export class AuditLog {
  private readonly entries: AuditEntry[] = [];
  private seq = 0;

  append(input: AuditEntryInput): AuditEntry {
    this.seq += 1;
    const entry: AuditEntry = {
      seq: this.seq,
      timestamp: input.now ?? new Date().toISOString(),
      operationId: input.operationId,
      actor: input.actor,
      capabilityType: input.capabilityType,
      capabilityId: input.capabilityId,
      capabilityVersion: input.capabilityVersion,
      action: input.action,
      decision: input.decision,
      approvalId: input.approvalId,
      status: input.status,
      durationMs: input.durationMs,
      errorCode: input.errorCode,
      permissions: input.permissions ? input.permissions.slice() : undefined,
      inputChars: input.inputChars,
      outputChars: input.outputChars,
      provenance: input.provenance,
      detail: typeof input.detail === "string" ? String(redactSecrets(input.detail)) : "",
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
      id: `audit-${entry.seq}`,
      action: entry.action,
      entityType: entry.capabilityType,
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

export function createAuditLog(): AuditLog {
  return new AuditLog();
}
