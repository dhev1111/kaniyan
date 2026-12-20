/**
 * M11 — Security / policy validation.
 *
 * Independently re-derives the security posture of a candidate: path safety,
 * immutable security-root protection, ungrantable permissions, forbidden tool
 * ids, `SecurityPolicy.selfModification` and (optionally) a full M6
 * `evaluatePolicy` decision. This stage does not trust AI-generated claims.
 */

import { evaluatePolicy } from "../capabilities/policy";
import type { SecurityPolicy, ToolDefinition, ToolPermission } from "../capabilities";
import { normalizeRelativePath } from "./paths";
import {
  findForbiddenToolPattern,
  isSecurityRootPath,
  isUngrantablePermissionAtom,
} from "./security-root";
import { validateChange } from "./workspace";
import {
  FindingSeverity,
  ImprovementCandidate,
  SecurityFinding,
  SecurityReport,
  WorkspaceSnapshot,
} from "./types";

export interface ToolRequest {
  readonly tool: ToolDefinition;
  readonly callerPermissions: readonly ToolPermission[];
}

export interface SecurityValidationInput {
  readonly candidate: ImprovementCandidate;
  readonly snapshot?: WorkspaceSnapshot;
  readonly policy?: SecurityPolicy;
  readonly toolRequest?: ToolRequest;
  readonly requestedPermissions?: readonly string[];
  readonly requestedTools?: readonly string[];
}

const BLOCKING_SEVERITIES: readonly FindingSeverity[] = ["CRITICAL", "HIGH"];

export function hasBlockingFindings(findings: readonly SecurityFinding[]): boolean {
  return findings.some((finding) => BLOCKING_SEVERITIES.includes(finding.severity));
}

export function validateSecurity(input: SecurityValidationInput): SecurityReport {
  const findings: SecurityFinding[] = [];

  for (const change of input.candidate.changes) {
    const normalized = normalizeRelativePath(change.path);
    if (!normalized.ok) {
      findings.push({
        code: "PATH_TRAVERSAL",
        severity: "CRITICAL",
        message: normalized.reason,
        path: change.path,
      });
      continue;
    }
    if (isSecurityRootPath(normalized.path)) {
      findings.push({
        code: "SECURITY_ROOT_MODIFICATION",
        severity: "CRITICAL",
        message: `candidate may not modify security-root path ${normalized.path}`,
        path: normalized.path,
      });
      continue;
    }
    const invalid = validateChange(change);
    if (invalid !== undefined) {
      findings.push({
        code: "INVALID_CHANGE",
        severity: "CRITICAL",
        message: invalid,
        path: change.path,
      });
    }
  }

  const policy = input.policy;
  if (policy !== undefined) {
    if (policy.selfModification === "deny") {
      findings.push({
        code: "SELF_MODIFICATION_DENIED",
        severity: "CRITICAL",
        message: "security policy denies self-modification",
      });
    } else if (policy.selfModification === "ask") {
      findings.push({
        code: "SELF_MODIFICATION_REQUIRES_APPROVAL",
        severity: "MEDIUM",
        message: "security policy requires human approval for self-modification",
      });
    }
  }

  for (const permission of input.requestedPermissions ?? []) {
    if (isUngrantablePermissionAtom(permission)) {
      findings.push({
        code: "UNGRANTABLE_PERMISSION",
        severity: "CRITICAL",
        message: `permission "${permission}" is ungrantable`,
      });
    }
  }

  for (const toolId of input.requestedTools ?? []) {
    const pattern = findForbiddenToolPattern(toolId);
    if (pattern !== undefined) {
      findings.push({
        code: "FORBIDDEN_TOOL",
        severity: "CRITICAL",
        message: `tool "${toolId}" matches forbidden pattern "${pattern}"`,
      });
    }
  }

  if (input.toolRequest !== undefined && policy !== undefined) {
    const evaluation = evaluatePolicy(
      policy,
      [...input.toolRequest.callerPermissions],
      input.toolRequest.tool
    );
    if (evaluation.effect === "deny") {
      findings.push({
        code: "POLICY_DENIED",
        severity: "CRITICAL",
        message: `M6 policy denies tool "${input.toolRequest.tool.id}": ${evaluation.reasons.join("; ")}`,
      });
    } else if (evaluation.effect === "ask") {
      findings.push({
        code: "POLICY_REQUIRES_APPROVAL",
        severity: "MEDIUM",
        message: `M6 policy requires approval for tool "${input.toolRequest.tool.id}"`,
      });
    }
  }

  return {
    valid: !hasBlockingFindings(findings),
    findings,
    checkedAt: new Date().toISOString(),
  };
}
