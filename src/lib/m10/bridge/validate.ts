/**
 * M10 bridge — pure, deterministic recovery-plan validation (dry-run only).
 *
 * `validateRecoveryPlan` checks a plan against the static allowlist, the
 * supplied M6 registry snapshot, the resolved bridge identity, and the M10
 * hard limits. It is a total function over its inputs:
 *
 * - It never calls tool execution, registration, checkpoint restore, M10
 *   adapters, the runtime observer, or any executor.
 * - A `DRY_RUN_VALID` verdict explicitly carries `authorizedForExecution:
 *   false` — validation is a precondition check, never an authorization.
 * - Human escalation (`ESCALATE_TO_HUMAN`, or an irreversible posture the
 *   bridge refuses to automate) is a distinct success-shaped outcome, never
 *   an error and never a tool call.
 */

import type { CapabilityRegistry } from "../../capabilities/registry";
import type {
  RecoveryPlan,
  RecoveryStrategy,
  ResourceLimits,
} from "../types";
import { M10_LIMITS } from "../types";
import {
  findBinding,
  resolveBindingTarget,
} from "./allowlist";
import type { BridgeIdentity } from "./identity";
import { hasAllowGrant } from "./identity";

export type BridgeValidationError =
  | "INVALID_PLAN"
  | "UNKNOWN_TOOL"
  | "TOOL_DISABLED"
  | "VERSION_MISMATCH"
  | "MISSING_PERMISSION"
  | "UNSUPPORTED_RESTORE";

export type BridgeValidation =
  | {
      readonly ok: true;
      readonly kind: "DRY_RUN_VALID";
      /** Always false: validation never authorizes execution. */
      readonly authorizedForExecution: false;
      readonly toolId: string;
      readonly toolVersion: number;
    }
  | {
      readonly ok: true;
      readonly kind: "ESCALATION";
      readonly strategy: RecoveryStrategy;
      readonly reason: string;
    }
  | {
      readonly ok: false;
      readonly error: BridgeValidationError;
      readonly detail: string;
    };

export interface PlanValidationDeps {
  readonly registry: CapabilityRegistry;
  readonly identity: BridgeIdentity;
}

const KNOWN_STRATEGIES: readonly RecoveryStrategy[] = [
  "RETRY_WITH_BACKOFF",
  "ROLLBACK_TO_CHECKPOINT",
  "RECONFIGURE_PARAMETER",
  "ALTERNATE_TOOL_PATH",
  "ESCALATE_TO_HUMAN",
];

function isKnownStrategy(strategy: unknown): strategy is RecoveryStrategy {
  return (
    typeof strategy === "string" &&
    (KNOWN_STRATEGIES as readonly string[]).includes(strategy)
  );
}

function checkLimits(plan: RecoveryPlan): string | undefined {
  if (
    !Number.isInteger(plan.maxAttempts) ||
    plan.maxAttempts < 1 ||
    plan.maxAttempts > M10_LIMITS.MAX_RECOVERY_ATTEMPTS
  ) {
    return `maxAttempts must be an integer within 1..${M10_LIMITS.MAX_RECOVERY_ATTEMPTS}`;
  }

  const limits: ResourceLimits = plan.resourceLimits;
  if (!limits || typeof limits !== "object") {
    return "resourceLimits must be present";
  }
  if (limits.maxDurationMs > M10_LIMITS.MAX_AUTONOMOUS_DURATION_MS) {
    return "resourceLimits.maxDurationMs exceeds the autonomous duration bound";
  }
  if (limits.maxCpuMs > M10_LIMITS.MAX_CPU_MS_PER_RECOVERY) {
    return "resourceLimits.maxCpuMs exceeds the per-recovery CPU bound";
  }
  if (limits.maxMemoryBytes > M10_LIMITS.MAX_MEMORY_BYTES) {
    return "resourceLimits.maxMemoryBytes exceeds the per-recovery memory bound";
  }
  if (limits.maxNetworkCalls > M10_LIMITS.MAX_NETWORK_CALLS) {
    return "resourceLimits.maxNetworkCalls exceeds the per-recovery network bound";
  }

  for (const step of plan.steps) {
    if (!Number.isInteger(step.maxRetries) || step.maxRetries < 0) {
      return `Step ${step.stepId} maxRetries must be a non-negative integer`;
    }
    if (step.maxRetries > M10_LIMITS.MAX_RETRY_COUNT) {
      return `Step ${step.stepId} maxRetries exceeds the retry bound`;
    }
  }

  return undefined;
}

/**
 * Validate a recovery plan without side effects. Read-only: inspects the
 * plan, the static allowlist, the supplied registry, and the resolved
 * identity. Performs no I/O beyond registry reads.
 */
export function validateRecoveryPlan(
  plan: RecoveryPlan,
  deps: PlanValidationDeps
): BridgeValidation {
  if (!plan || typeof plan !== "object") {
    return { ok: false, error: "INVALID_PLAN", detail: "Plan must be an object" };
  }
  if (typeof plan.planId !== "string" || plan.planId.trim() === "") {
    return { ok: false, error: "INVALID_PLAN", detail: "Plan must carry a non-empty planId" };
  }
  if (!isKnownStrategy(plan.strategy)) {
    return { ok: false, error: "INVALID_PLAN", detail: "Plan strategy is unknown" };
  }
  if (!Array.isArray(plan.steps) || plan.steps.length === 0) {
    return { ok: false, error: "INVALID_PLAN", detail: "Plan must contain at least one step" };
  }
  if (!Array.isArray(plan.requiredPermissions) || plan.requiredPermissions.length === 0) {
    return {
      ok: false,
      error: "INVALID_PLAN",
      detail: "Plan must declare required permissions; permission-less recovery is not accepted",
    };
  }

  if (plan.strategy === "ESCALATE_TO_HUMAN") {
    return {
      ok: true,
      kind: "ESCALATION",
      strategy: plan.strategy,
      reason: "Strategy requires human intervention; no tool call is produced",
    };
  }

  if (plan.reversibility === "IRREVERSIBLE") {
    return {
      ok: true,
      kind: "ESCALATION",
      strategy: plan.strategy,
      reason: "Irreversible posture requires explicit human approval; autonomous validation refuses it",
    };
  }

  if (plan.strategy === "ROLLBACK_TO_CHECKPOINT") {
    return {
      ok: false,
      error: "UNSUPPORTED_RESTORE",
      detail:
        "No real M7 checkpoint store or restore implementation exists; rollback-based recovery is rejected",
    };
  }

  const limitViolation = checkLimits(plan);
  if (limitViolation) {
    return { ok: false, error: "INVALID_PLAN", detail: limitViolation };
  }

  const binding = findBinding(plan.strategy);
  if (!binding) {
    return {
      ok: false,
      error: "UNKNOWN_TOOL",
      detail: `No allowlisted binding for strategy ${plan.strategy}; planner-supplied tool IDs are never trusted`,
    };
  }

  // Every step must name exactly the allowlisted tool at the allowlisted
  // version. A planner-injected foreign tool ID fails closed here, before
  // any registry or permission check.
  for (const step of plan.steps) {
    const actionToolId = step.action?.toolId;
    if (actionToolId !== binding.toolId) {
      return {
        ok: false,
        error: "UNKNOWN_TOOL",
        detail: `Step ${step.stepId} names unallowlisted tool ${String(actionToolId)}`,
      };
    }
    const actionVersion = step.action?.toolVersion;
    if (actionVersion !== undefined && actionVersion !== binding.toolVersion) {
      return {
        ok: false,
        error: "VERSION_MISMATCH",
        detail: `Step ${step.stepId} pins version ${String(actionVersion)} but the binding requires ${binding.toolVersion}`,
      };
    }
  }

  const resolution = resolveBindingTarget(plan.strategy, deps.registry);
  if (!resolution.ok) {
    if (resolution.error === "NON_EXECUTABLE_STRATEGY") {
      // Unreachable given the guards above; kept for exhaustiveness.
      return {
        ok: true,
        kind: "ESCALATION",
        strategy: plan.strategy,
        reason: resolution.detail,
      };
    }
    if (resolution.error === "NO_BINDING" || resolution.error === "UNKNOWN_TOOL") {
      return { ok: false, error: "UNKNOWN_TOOL", detail: resolution.detail };
    }
    if (resolution.error === "TOOL_DISABLED") {
      return { ok: false, error: "TOOL_DISABLED", detail: resolution.detail };
    }
    return { ok: false, error: "VERSION_MISMATCH", detail: resolution.detail };
  }

  if (!hasAllowGrant(deps.identity, binding.toolId)) {
    return {
      ok: false,
      error: "MISSING_PERMISSION",
      detail: `Bridge identity holds no explicit allow grant for ${binding.toolId}`,
    };
  }

  return {
    ok: true,
    kind: "DRY_RUN_VALID",
    authorizedForExecution: false,
    toolId: binding.toolId,
    toolVersion: binding.toolVersion,
  };
}
