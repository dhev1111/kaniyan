/**
 * M6 – Deterministic authorization policy.
 * Pure functions only: no I/O, no clock, no randomness.
 * Precedence: DENY > APPROVAL_REQUIRED(ask) > ALLOW, default deny.
 */

import { M6_LIMITS } from "./limits";
import type {
  CapabilityPermission,
  ExecutionCategory,
  ToolDefinition,
  TrustClass,
  ValidationIssue,
} from "./types";
import type { PermissionAction, SecurityPolicy } from "../types";
import type { ToolPermission } from "../control-plane/types";

export const UNGRANTABLE_PERMISSION_PREFIXES: readonly string[] = [
  "security:",
  "security.",
  "self:",
  "self.",
];

/** Closed forbidden tool-id patterns (normalized lowercase matching). */
export const FORBIDDEN_TOOL_PATTERNS: readonly string[] = [
  "terminal",
  "shell",
  "exec",
  "deploy",
  "secret",
  "self-modify",
  "selfmodify",
  "source-mutation",
  "config-mutation",
  "auth",
  "memory-delete",
  "security-root",
  "eval",
  "function-constructor",
];

function issue(path: string, message: string): ValidationIssue {
  return { path, message };
}

export function normalizeToolId(raw: unknown): string {
  if (typeof raw !== "string") return "";
  return raw.trim().toLowerCase();
}

export function isValidToolIdFormat(id: string): boolean {
  if (id.length === 0 || id.length > M6_LIMITS.MAX_ID_CHARS) return false;
  if (id === "*") return false;
  if (id.includes("*")) return false;
  if (/[\s{}()$;|&`'"\\]/.test(id)) return false;
  return true;
}

export function matchesForbiddenPattern(toolId: string): string | undefined {
  const needle = normalizeToolId(toolId);
  for (const pattern of FORBIDDEN_TOOL_PATTERNS) {
    if (needle.includes(pattern)) return pattern;
  }
  return undefined;
}

export function isForbiddenCapability(toolId: string): boolean {
  return matchesForbiddenPattern(toolId) !== undefined;
}

export function isUngrantablePermission(permission: string): boolean {
  const normalized = permission.trim().toLowerCase();
  return UNGRANTABLE_PERMISSION_PREFIXES.some((prefix) =>
    normalized.startsWith(prefix)
  );
}

function splitPermission(
  permission: CapabilityPermission
): { resource: string; action: string } | undefined {
  const index = permission.indexOf(":");
  if (index <= 0 || index === permission.length - 1) return undefined;
  return {
    resource: permission.slice(0, index),
    action: permission.slice(index + 1),
  };
}

/**
 * Matches one permission atom against the policy's SecurityPermissions.
 * Exact resource:action match wins; otherwise the policy default applies.
 */
export function matchPermission(
  policy: SecurityPolicy,
  permission: CapabilityPermission
): PermissionAction {
  const parts = splitPermission(permission);
  if (!parts) return "deny";
  for (const grant of policy.permissions) {
    if (grant.resource === parts.resource && grant.action === parts.action) {
      return grant.effect;
    }
  }
  return policy.defaultEffect;
}

export interface PolicyEvaluation {
  effect: PermissionAction;
  reasons: string[];
  ungrantable: CapabilityPermission[];
  denied: CapabilityPermission[];
  asked: CapabilityPermission[];
}

/**
 * Evaluates a tool request against the security policy and the caller's
 * per-tool grants. Deny-override: any deny wins; ask wins over allow;
 * ungrantable atoms (security.*, self:*) always deny.
 */
export function evaluatePolicy(
  policy: SecurityPolicy,
  callerPermissions: ToolPermission[],
  tool: ToolDefinition
): PolicyEvaluation {
  const reasons: string[] = [];
  const ungrantable: CapabilityPermission[] = [];
  const denied: CapabilityPermission[] = [];
  const asked: CapabilityPermission[] = [];

  const grant = callerPermissions.find((entry) => entry.toolId === tool.id);
  if (!grant) {
    reasons.push(`no caller grant for tool "${tool.id}"`);
    return { effect: "deny", reasons, ungrantable, denied, asked };
  }
  if (grant.effect === "deny") {
    reasons.push(`caller grant explicitly denies tool "${tool.id}"`);
    return { effect: "deny", reasons, ungrantable, denied, asked };
  }

  let sawAsk = grant.effect === "ask";
  if (sawAsk) reasons.push(`caller grant requires approval for tool "${tool.id}"`);

  for (const permission of tool.permissions) {
    if (isUngrantablePermission(permission)) {
      ungrantable.push(permission);
      reasons.push(`permission "${permission}" is ungrantable`);
      continue;
    }
    const effect = matchPermission(policy, permission);
    if (effect === "deny") {
      denied.push(permission);
      reasons.push(`policy denies permission "${permission}"`);
    } else if (effect === "ask") {
      sawAsk = true;
      asked.push(permission);
      reasons.push(`policy requires approval for permission "${permission}"`);
    }
  }

  if (ungrantable.length > 0 || denied.length > 0) {
    return { effect: "deny", reasons, ungrantable, denied, asked };
  }
  if (sawAsk) {
    return { effect: "ask", reasons, ungrantable, denied, asked };
  }
  return { effect: "allow", reasons, ungrantable, denied, asked };
}

export interface ClassificationInput {
  tool: ToolDefinition;
  policyEffect: PermissionAction;
  trust: TrustClass;
}

/**
 * Maps (tool, policy effect, trust) to SAFE / APPROVAL_REQUIRED / FORBIDDEN.
 * MCP-backed tools are always at least APPROVAL_REQUIRED.
 */
export function classifyExecution(input: ClassificationInput): ExecutionCategory {
  const { tool, policyEffect, trust } = input;
  if (isForbiddenCapability(tool.id)) return "FORBIDDEN";
  if (tool.provider.kind === "mcp") return "APPROVAL_REQUIRED";
  if (policyEffect === "deny") return "FORBIDDEN";
  if (tool.risk === "critical") return "APPROVAL_REQUIRED";
  if (tool.risk === "high") return "APPROVAL_REQUIRED";
  if (tool.constraints.destructive) return "APPROVAL_REQUIRED";
  if (trust !== "builtin" && trust !== "internal") return "APPROVAL_REQUIRED";
  if (policyEffect === "ask") return "APPROVAL_REQUIRED";
  return "SAFE";
}

export function validateSecurityPolicy(policy: unknown): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  if (!policy || typeof policy !== "object" || Array.isArray(policy)) {
    return [issue("policy", "security policy must be an object")];
  }
  const candidate = policy as Partial<SecurityPolicy>;
  if (candidate.defaultEffect !== "deny") {
    issues.push(
      issue("policy.defaultEffect", "security policy must default to deny")
    );
  }
  if (!Array.isArray(candidate.permissions)) {
    issues.push(issue("policy.permissions", "policy permissions must be an array"));
  }
  return issues;
}
