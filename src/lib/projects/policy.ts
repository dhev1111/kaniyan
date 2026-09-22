import { evaluatePolicy, isForbiddenCapability, isUngrantablePermission } from "@/lib/capabilities/policy";
import type { SecurityPolicy } from "@/lib/types";
import type { CapabilityPermission, ToolDefinition } from "@/lib/capabilities/types";
import type { CapabilityRegistry } from "@/lib/capabilities/registry";

export function validateProjectConstraints(
  requiredCapabilities: string[],
  forbiddenCapabilities: string[],
  registry: CapabilityRegistry
): { valid: boolean; errors: string[] } {
  const errors: string[] = [];

  for (const cap of requiredCapabilities) {
    if (!registry.getTool(cap) && !registry.getSkill(cap)) {
      errors.push(`Unknown required capability: ${cap}`);
    }
  }

  for (const cap of forbiddenCapabilities) {
    if (isUngrantablePermission(cap)) {
      errors.push(`Ungrantable capability in forbidden list: ${cap}`);
    }
  }

  const overlap = requiredCapabilities.filter((c) => forbiddenCapabilities.includes(c));
  if (overlap.length > 0) {
    errors.push(`Capability overlap between required and forbidden: ${overlap.join(", ")}`);
  }

  return { valid: errors.length === 0, errors };
}

export function evaluateProjectPolicy(
  policy: SecurityPolicy,
  projectPermissions: CapabilityPermission[],
  toolId: string
): { effect: string; category: string } {
  const tool: ToolDefinition = {
    id: toolId,
    version: 1,
    name: toolId,
    description: "Project tool",
    inputSchema: { fields: [], allowUnknown: false },
    outputSchema: { fields: [], allowUnknown: false },
    permissions: projectPermissions,
    risk: "low",
    constraints: { timeoutMs: 30000, maxResultChars: 200000, allowNetwork: false, allowFilesystem: false, destructive: false },
    enabled: true,
    provider: { kind: "builtin" },
    trust: "builtin",
    onlineRequired: false,
    metadata: {},
    createdAt: "",
    updatedAt: "",
  };

  const evaluation = evaluatePolicy(policy, [], tool);
  const category = evaluatePolicyCategory(tool, evaluation.effect);

  return { effect: evaluation.effect, category };
}

function evaluatePolicyCategory(tool: ToolDefinition, policyEffect: string): string {
  if (isForbiddenCapability(tool.id)) return "FORBIDDEN";
  if (policyEffect === "deny") return "FORBIDDEN";
  if (tool.risk === "high" || tool.risk === "critical") return "APPROVAL_REQUIRED";
  if (tool.constraints.destructive) return "APPROVAL_REQUIRED";
  if (policyEffect === "ask") return "APPROVAL_REQUIRED";
  return "SAFE";
}

export function isCapabilityForbidden(capabilityId: string): boolean {
  return isForbiddenCapability(capabilityId);
}
