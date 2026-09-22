import { evaluatePolicy, isUngrantablePermission, classifyExecution } from "@/lib/capabilities/policy";
import type { SecurityPolicy } from "@/lib/types";
import type { CapabilityPermission, ToolDefinition, ToolPermission } from "@/lib/capabilities/types";
import type { CapabilityRegistry } from "@/lib/capabilities/registry";

export interface ProjectPermissionValidation {
  valid: boolean;
  errors: string[];
  effect: string;
  category: string;
}

export function validateProjectPermissions(
  projectPermissions: CapabilityPermission[],
  _policy: SecurityPolicy,
  _registry: CapabilityRegistry
): ProjectPermissionValidation {
  void _policy;
  void _registry;
  const errors: string[] = [];

  for (const permission of projectPermissions) {
    if (isUngrantablePermission(permission)) {
      errors.push(`Ungrantable permission: ${permission}`);
    }
  }

  return {
    valid: errors.length === 0,
    errors,
    effect: "deny",
    category: "SAFE",
  };
}

export function evaluateToolPermission(
  _policy: SecurityPolicy,
  callerPermissions: ToolPermission[],
  tool: ToolDefinition
) {
  const evaluation = evaluatePolicy(_policy, callerPermissions, tool);
  void _policy;
  const category = classifyExecution({
    tool,
    policyEffect: evaluation.effect,
    trust: tool.trust,
  });

  return {
    effect: evaluation.effect,
    category,
    denied: evaluation.denied,
    asked: evaluation.asked,
    ungrantable: evaluation.ungrantable,
  };
}

export function isProjectSelfAuthorization(capabilities: string[]): { valid: boolean; errors: string[] } {
  const forbidden = ["SECURITY-SENSITIVE", "DEPLOYMENT", "SELF-MODIFICATION"];
  const errors: string[] = [];

  for (const cap of capabilities) {
    if (forbidden.includes(cap)) {
      errors.push(`Forbidden self-authorization capability: ${cap}`);
    }
  }

  return { valid: errors.length === 0, errors };
}

export function checkCapabilityAvailable(
  capabilityId: string,
  registry: CapabilityRegistry
): boolean {
  const skill = registry.getSkill(capabilityId);
  if (skill) return skill.enabled;
  const tool = registry.getTool(capabilityId);
  if (tool) return tool.enabled;
  return false;
}
