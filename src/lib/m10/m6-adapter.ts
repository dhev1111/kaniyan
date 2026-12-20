/**
 * M10.1 — M6 Capabilities Integration Adapter
 * Integrates M10 with M6 capability execution and authorization.
 */

import type {
  SecurityPolicy,
  ExecutionRequest,
  CapabilityResult,
  CapabilityPermission,
  ToolPermission,
} from "../capabilities/types";
import type { CapabilityRegistry } from "../capabilities/registry";
import type { AuditLog } from "../capabilities/audit";
import type { ApprovalStore } from "../capabilities/approvals";
import {
  RecoveryPlan,
  RecoveryStep,
  M10CapabilityTool,
  M10_CAPABILITY_TOOLS,
  RiskLevel,
} from "./types";

export interface M10CapabilityAdapter {
  registerM10Tools(registry: CapabilityRegistry): void;
  executeRecoveryStep(step: RecoveryStep, context: ExecutionContext): Promise<CapabilityResult<{ stepId: string; executed: boolean }>>;
  checkPermissions(plan: RecoveryPlan, permissions: CapabilityPermission[]): PermissionCheckResult;
  requestRecoveryApproval(plan: RecoveryPlan, requester: string): Promise<ApprovalResult>;
}

export interface ExecutionContext {
  operationId: string;
  caller: string;
  correlationId: string;
  approvalId?: string;
  permissions: CapabilityPermission[];
}

export interface PermissionCheckResult {
  authorized: boolean;
  missingPermissions: CapabilityPermission[];
  riskLevel: RiskLevel;
  requiresApproval: boolean;
}

export interface ApprovalResult {
  approved: boolean;
  approvalId?: string;
  reason?: string;
}

export function createM10CapabilityAdapter(deps: {
  registry: CapabilityRegistry;
  approvals: ApprovalStore;
  audit: AuditLog;
  policy: SecurityPolicy;
  online: boolean;
}): M10CapabilityAdapter {
  const { registry, approvals, audit, policy, online } = deps;

  function registerM10Tools(registry: CapabilityRegistry): void {
    for (const tool of M10_CAPABILITY_TOOLS) {
      // Register M10-specific tools in M6 registry
      // In practice, these would be registered with proper schemas
      // This is a placeholder for the registration logic
    }
  }

  async function executeRecoveryStep(step: RecoveryStep, context: ExecutionContext): Promise<CapabilityResult<{ stepId: string; executed: boolean }>> {
    // Execute via M6 executeTool (would be imported from capabilities/execution)
    // This is the integration point - M10 never executes directly, always through M6
    // M10 permission strings name tool IDs; translate to M6 allow-grants at the
    // boundary. M6 policy still evaluates them downstream — no privilege invented.
    const callerPermissions: ToolPermission[] = context.permissions.map((toolId) => ({ toolId, effect: "allow" as const }));
    const request: ExecutionRequest = {
      toolId: step.action.toolId,
      toolVersion: step.action.toolVersion,
      input: step.action.input,
      context: {
        operationId: context.operationId,
        caller: context.caller,
        callerPermissions,
        approvalId: context.approvalId,
        correlationId: context.correlationId,
      },
    };

    // Would call executeTool(request, { registry, approvals, audit, policy, online })
    // For now, return a mock result
    return {
      ok: true,
      data: { stepId: step.stepId, executed: true },
      audit: { seq: 0, action: "capability.execute" },
    };
  }

  function checkPermissions(plan: RecoveryPlan, permissions: CapabilityPermission[]): PermissionCheckResult {
    const missingPermissions = plan.requiredPermissions.filter((p) => !permissions.includes(p));
    const authorized = missingPermissions.length === 0;

    // Determine if approval required based on risk
    const requiresApproval = plan.risk === "HIGH" || plan.risk === "CRITICAL" || plan.reversibility === "IRREVERSIBLE";

    return {
      authorized,
      missingPermissions,
      riskLevel: plan.risk,
      requiresApproval,
    };
  }

  async function requestRecoveryApproval(plan: RecoveryPlan, requester: string): Promise<ApprovalResult> {
    // Check if any step requires approval
    // M6 tool risk is lowercase ("high"/"critical" trigger approval per M6 policy).
    const requiresApproval = plan.steps.some((step) => {
      const tool = registry.getTool(step.action.toolId);
      return tool?.risk === "high" || tool?.risk === "critical";
    });

    if (!requiresApproval) {
      return { approved: true };
    }

    // Issue approval ticket via M6
    const inputFingerprint = JSON.stringify(plan.planId);
    const result = approvals.issue({
      operationId: `m10-recovery-${plan.planId}`,
      toolId: "m10.recovery.execute",
      toolVersion: 1,
      action: "recovery.execute",
      inputFingerprint,
      requester,
      scope: `recovery:${plan.planId}`,
    });

    if (!result.ok) {
      return { approved: false, reason: "Failed to issue approval ticket" };
    }

    return {
      approved: false,
      approvalId: result.ticket.ticketId,
      reason: "Approval required for recovery execution",
    };
  }

  return {
    registerM10Tools,
    executeRecoveryStep,
    checkPermissions,
    requestRecoveryApproval,
  };
}