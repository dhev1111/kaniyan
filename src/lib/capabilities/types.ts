/**
 * M6 – Capability plane contracts.
 * Skill, tool, permission, risk, execution-context and result types.
 * Reuses PermissionAction/SecurityPolicy/AuditEvent from src/lib/types.ts,
 * ToolPermission from control-plane, RiskLevel from learning/evolution,
 * and ValidationIssue from M5 validation. No duplicates.
 */

import type {
  PermissionAction,
  SecurityPolicy,
  AuditAction,
  AuditEvent,
} from "../types";
import type { ToolPermission } from "../control-plane/types";
import type { RiskLevel } from "../learning/evolution";
import type { ValidationIssue } from "../memory/validation";

export type { PermissionAction, SecurityPolicy, AuditAction, AuditEvent };
export type { ToolPermission, RiskLevel, ValidationIssue };

/**
 * Permission atom: "<domain>:<verb>", e.g. "memory:read".
 * Kept as a string alias (validators enforce the atom shape) so permission
 * sets compose freely across skills, tools, and policy evaluation.
 */
export type CapabilityPermission = string;

export type PermissionDomain =
  | "memory"
  | "research"
  | "network"
  | "fs"
  | "process"
  | "service"
  | "data"
  | "skill"
  | "tool"
  | "security"
  | "self";

export type ExecutionCategory = "SAFE" | "APPROVAL_REQUIRED" | "FORBIDDEN";

export type TrustClass = "builtin" | "internal" | "configured" | "community";

export type CapabilityKind = "skill" | "tool" | "mcp";

export type FieldType = "string" | "number" | "boolean" | "object" | "array";

export interface FieldSchema {
  name: string;
  type: FieldType;
  required: boolean;
  maxChars?: number;
  min?: number;
  max?: number;
}

export interface StructSchema {
  fields: FieldSchema[];
  allowUnknown?: boolean;
}

export interface ExecutionPolicy {
  timeoutMs: number;
  maxResultChars: number;
  retries: 0;
  approvalOverride?: "always-ask";
}

export interface SkillDefinition {
  id: string;
  version: number;
  name: string;
  description: string;
  capabilities: string[];
  requiredTools: string[];
  requiredPermissions: CapabilityPermission[];
  /** Sub-skill ids for closed-world composition. */
  includes?: string[];
  inputSchema: StructSchema;
  outputSchema: StructSchema;
  executionPolicy: ExecutionPolicy;
  risk: RiskLevel | "critical";
  enabled: boolean;
  metadata: Record<string, string>;
  createdAt: string;
  updatedAt: string;
}

export interface ToolConstraints {
  timeoutMs: number;
  maxResultChars: number;
  allowNetwork: boolean;
  allowFilesystem: boolean;
  destructive: boolean;
}

export type ToolProvider =
  | { kind: "builtin" }
  | { kind: "mcp"; serverId: string };

export interface ToolDefinition {
  id: string;
  version: number;
  name: string;
  description: string;
  inputSchema: StructSchema;
  outputSchema: StructSchema;
  permissions: CapabilityPermission[];
  risk: RiskLevel | "critical";
  constraints: ToolConstraints;
  enabled: boolean;
  provider: ToolProvider;
  trust: TrustClass;
  onlineRequired: boolean;
  metadata: Record<string, string>;
  createdAt: string;
  updatedAt: string;
}

export interface ToolHandlerContext {
  toolId: string;
  toolVersion: number;
  operationId: string;
  caller: string;
  approvalId?: string;
}

export type ToolHandler = (
  input: unknown,
  ctx: ToolHandlerContext
) => Promise<unknown>;

export interface ToolImplementation {
  toolId: string;
  handler: ToolHandler;
}

export interface ExecutionContext {
  operationId: string;
  caller: string;
  capabilityId: string;
  capabilityVersion: number;
  permissions: CapabilityPermission[];
  approvalId?: string;
  correlationId?: string;
  deadlineMs: number;
  online: boolean;
  requestedAt: string;
}

export type CapabilityErrorCode =
  | "INVALID_REQUEST"
  | "UNKNOWN_CAPABILITY"
  | "DISABLED_CAPABILITY"
  | "PERMISSION_DENIED"
  | "APPROVAL_REQUIRED"
  | "APPROVAL_DENIED"
  | "FORBIDDEN_CAPABILITY"
  | "SCHEMA_VALIDATION_FAILED"
  | "EXECUTION_FAILED"
  | "TIMEOUT"
  | "OFFLINE_REQUIRED"
  | "EXTERNAL_CAPABILITY_FAILED"
  | "MCP_TRUST_FAILURE"
  | "RESULT_VALIDATION_FAILED"
  | "OUTPUT_TOO_LARGE"
  | "POLICY_VIOLATION"
  | "LIMIT_EXCEEDED";

export interface CapabilityError {
  code: CapabilityErrorCode;
  message: string;
  ticketId?: string;
  issues?: ValidationIssue[];
}

export interface CapabilityAuditRef {
  seq: number;
  action: AuditAction;
}

export type CapabilityResult<T> =
  | { ok: true; data: T; audit: CapabilityAuditRef }
  | { ok: false; error: CapabilityError; audit: CapabilityAuditRef };

export interface ExecutionRequest {
  toolId: string;
  toolVersion?: number;
  input: unknown;
  context: {
    operationId: string;
    caller: string;
    callerPermissions?: ToolPermission[];
    approvalId?: string;
    correlationId?: string;
    requestedAt?: string;
  };
}

export interface SkillClosure {
  skillId: string;
  skillVersion: number;
  tools: string[];
  permissions: CapabilityPermission[];
  timeoutMs: number;
  maxResultChars: number;
  depth: number;
}
