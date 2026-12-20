/**
 * M10 bridge — explicit strategy-to-capability allowlist (dry-run only).
 *
 * This module answers one question: "is this recovery strategy bound to an
 * explicitly configured capability, and does that capability resolve in the
 * supplied M6 registry?" It performs read-only lookups only:
 *
 * - It never registers tools or implementations.
 * - It never executes anything.
 * - It never trusts tool IDs from planner or model output; only bindings
 *   present in the static table below are considered.
 *
 * The table is intentionally EMPTY: the production capability registry
 * starts empty, so no executable recovery binding may be enabled. A binding
 * may be added here only together with proof of M6 registration, a reviewed
 * risk classification, and explicit approval — never speculatively.
 *
 * Two strategies can never appear in the table (enforced by the
 * `BridgeToolBinding` type via `Exclude`):
 * - `ESCALATE_TO_HUMAN` performs no tool call by definition.
 * - `ROLLBACK_TO_CHECKPOINT` stays non-executable because no real M7
 *   checkpoint store or restore implementation exists.
 */

import type { RecoveryStrategy } from "../types";
import type { CapabilityRegistry } from "../../capabilities/registry";
import type { ToolDefinition } from "../../capabilities/types";

export interface BridgeToolBinding {
  readonly strategy: Exclude<
    RecoveryStrategy,
    "ESCALATE_TO_HUMAN" | "ROLLBACK_TO_CHECKPOINT"
  >;
  readonly toolId: string;
  readonly toolVersion: number;
}

/**
 * Static allowlist. Empty until a capability is genuinely registered in M6
 * with a reviewed risk classification and explicit human approval.
 */
export const M10_TOOL_ALLOWLIST: readonly BridgeToolBinding[] = [];

export type BridgeResolutionError =
  | "NON_EXECUTABLE_STRATEGY"
  | "NO_BINDING"
  | "UNKNOWN_TOOL"
  | "TOOL_DISABLED"
  | "VERSION_MISMATCH";

export type BindingResolution =
  | { readonly ok: true; readonly binding: BridgeToolBinding; readonly tool: ToolDefinition }
  | { readonly ok: false; readonly error: BridgeResolutionError; readonly detail: string };

export function isNonExecutableStrategy(strategy: RecoveryStrategy): boolean {
  return strategy === "ESCALATE_TO_HUMAN" || strategy === "ROLLBACK_TO_CHECKPOINT";
}

export function findBinding(
  strategy: RecoveryStrategy
): BridgeToolBinding | undefined {
  for (const binding of M10_TOOL_ALLOWLIST) {
    if (binding.strategy === strategy) return binding;
  }
  return undefined;
}

/**
 * Read-only resolution of a strategy against the static allowlist and a
 * caller-supplied M6 registry. Fails closed whenever the strategy is
 * non-executable, unbound, unregistered, disabled, or version-mismatched.
 */
export function resolveBindingTarget(
  strategy: RecoveryStrategy,
  registry: CapabilityRegistry
): BindingResolution {
  if (isNonExecutableStrategy(strategy)) {
    return {
      ok: false,
      error: "NON_EXECUTABLE_STRATEGY",
      detail: `Strategy ${strategy} must never resolve to a tool call`,
    };
  }

  const binding = findBinding(strategy);
  if (!binding) {
    return {
      ok: false,
      error: "NO_BINDING",
      detail: `No allowlisted binding for strategy ${strategy}; planner-supplied tool IDs are never trusted`,
    };
  }

  const tool = registry.getTool(binding.toolId, binding.toolVersion);
  if (!tool) {
    const unversioned = registry.getTool(binding.toolId);
    if (unversioned) {
      return {
        ok: false,
        error: "VERSION_MISMATCH",
        detail: `Allowlisted ${binding.toolId}@${binding.toolVersion} is not registered; registry holds a different version`,
      };
    }
    return {
      ok: false,
      error: "UNKNOWN_TOOL",
      detail: `Allowlisted tool ${binding.toolId} is not registered`,
    };
  }

  if (!tool.enabled) {
    return {
      ok: false,
      error: "TOOL_DISABLED",
      detail: `Allowlisted tool ${binding.toolId}@${binding.toolVersion} is registered but disabled`,
    };
  }

  return { ok: true, binding, tool };
}
