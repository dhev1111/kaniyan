/**
 * M10 bridge — public surface (types and pure helpers only).
 *
 * Importing this module performs no registration, executes nothing, and
 * creates no subscriptions. Every export is either a type or a pure,
 * side-effect-free function.
 */

export type { BridgeToolBinding, BindingResolution, BridgeResolutionError } from "./allowlist";
export {
  M10_TOOL_ALLOWLIST,
  findBinding,
  isNonExecutableStrategy,
  resolveBindingTarget,
} from "./allowlist";

export type {
  BridgeGrantConfig,
  BridgeIdentity,
  BridgeIdentityError,
  IdentityResolution,
} from "./identity";
export { BRIDGE_CALLER, hasAllowGrant, resolveBridgeIdentity } from "./identity";

export type {
  BridgeValidation,
  BridgeValidationError,
  PlanValidationDeps,
} from "./validate";
export { validateRecoveryPlan } from "./validate";

export type {
  BridgeCorrelation,
  CorrelationBuild,
  CorrelationError,
} from "./correlation";
export {
  BRIDGE_CORRELATION_PREFIX,
  buildBridgeCorrelation,
  correlationsMatch,
  extractRunId,
  isBridgeCorrelation,
} from "./correlation";
