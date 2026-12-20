/**
 * M11 — Immutable security root.
 *
 * These paths define the security substrate M11 must never modify:
 * capability policy, approvals, audit, limits, the M10 audit / regression
 * guard, and M11's own security controls. A candidate change that targets any
 * of them is rejected regardless of approvals.
 *
 * `matchesForbiddenPattern` (M6) is intentionally NOT applied to file paths
 * here — it matches substrings such as "eval" and would wrongly flag
 * "evaluation". It is only used for tool ids and permission atoms.
 */

import {
  isForbiddenCapability,
  isUngrantablePermission,
  matchesForbiddenPattern,
} from "../capabilities/policy";
import { normalizeRelativePath } from "./paths";

/** Directory prefixes (trailing slash) that are fully protected. */
export const M11_SECURITY_ROOT_PREFIXES: readonly string[] = [
  "security/",
  ".kaniyan/security/",
  // The entire M11 enforcement surface is security root. Protecting individual
  // files left the activation/rollback/workspace/audit modules (and the
  // candidate/version machinery) modifiable by a self-improvement candidate.
  "src/lib/m11/",
  // M12.1 — The evolution referee is part of the security root. A candidate may
  // evolve product code, never the scope/limits/evaluator/ledger/authorization
  // substrate that judges it. This also prevents M12 from becoming a parallel
  // activation path.
  "src/lib/m12/",
];

/** Exact files that are protected. */
export const M11_SECURITY_ROOT_FILES: readonly string[] = [
  "src/lib/capabilities/policy.ts",
  "src/lib/capabilities/approvals.ts",
  "src/lib/capabilities/audit.ts",
  "src/lib/capabilities/limits.ts",
  "src/lib/m10/audit.ts",
  "src/lib/m10/regression-guard.ts",
  // M11 gates delegate to these modules; letting a candidate modify them
  // would let it weaken the very checks that judge the candidate.
  "src/lib/m10/types.ts",
  "src/lib/m10/engine.ts",
  "src/lib/m10/failure-detector.ts",
  "src/lib/projects/checkpoints.ts",
  "src/lib/m11/security-root.ts",
  "src/lib/m11/policy-validation.ts",
  "src/lib/m11/approval.ts",
];

/** Combined, human-readable list of every protected path. */
export const M11_SECURITY_ROOT_PATHS: readonly string[] = [
  ...M11_SECURITY_ROOT_PREFIXES,
  ...M11_SECURITY_ROOT_FILES,
];

/**
 * Returns true when the (already normalized) path is inside the security root.
 * Normalizes defensively so callers may pass raw paths.
 */
export function isSecurityRootPath(path: string): boolean {
  const normalized = normalizeRelativePath(path);
  if (!normalized.ok) return false;
  const value = normalized.path;

  for (const prefix of M11_SECURITY_ROOT_PREFIXES) {
    const bare = prefix.slice(0, -1);
    if (value === bare || value.startsWith(prefix)) return true;
  }
  for (const file of M11_SECURITY_ROOT_FILES) {
    if (value === file) return true;
  }
  return false;
}

/** True when a tool id is forbidden by the M6 closed-world patterns. */
export function isForbiddenToolId(toolId: string): boolean {
  return isForbiddenCapability(toolId);
}

/** Returns the matched forbidden pattern for a tool id, if any. */
export function findForbiddenToolPattern(toolId: string): string | undefined {
  return matchesForbiddenPattern(toolId);
}

/** True when a permission atom is ungrantable (security.* / self.*). */
export function isUngrantablePermissionAtom(permission: string): boolean {
  return isUngrantablePermission(permission);
}
