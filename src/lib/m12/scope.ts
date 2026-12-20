/**
 * M12.1 — Target scope validation.
 *
 * M12 may only propose changes to ordinary product code. It may never target
 * the M11 security root, any M6/M7/M10/M11/M12 enforcement module, build
 * configuration, permission atoms, or security tooling. A proposal that fails
 * this check is rejected before experimentation or handoff.
 */

import { normalizeRelativePath } from "../m11/paths";
import {
  isForbiddenToolId,
  isSecurityRootPath,
  isUngrantablePermissionAtom,
} from "../m11/security-root";

export type M12ScopeViolationCode =
  | "INVALID_PATH"
  | "SECURITY_ROOT"
  | "DENIED_PREFIX"
  | "DENIED_FILE";

export type TargetPathDecision =
  | { readonly allowed: true; readonly path: string }
  | {
      readonly allowed: false;
      readonly code: M12ScopeViolationCode;
      readonly reason: string;
    };

/**
 * Entire microsystems that form the security/referee or control substrate.
 * The M11 security root (which includes `src/lib/m12/`) is checked first, but
 * these explicit prefixes keep the deny list complete for M12 itself.
 */
export const M12_DENIED_PATH_PREFIXES: readonly string[] = [
  "security/",
  ".kaniyan/security/",
  "src/lib/m11/",
  "src/lib/m12/",
  "src/lib/m10/",
  "src/lib/capabilities/",
  "src/lib/projects/",
  ".github/",
  ".git/",
  "node_modules/",
];

/** Exact build/security/referee files that must never be targeted. */
export const M12_DENIED_PATH_FILES: readonly string[] = [
  "package.json",
  "package-lock.json",
  "tsconfig.json",
  "tsconfig.tsbuildinfo",
  "jest.config.js",
  "next.config.ts",
  "next-env.d.ts",
  "eslint.config.mjs",
  "tailwind.config.ts",
  "postcss.config.mjs",
  ".gitignore",
];

/** Permission atoms M12 may never request or grant. */
export const M12_DENIED_PERMISSION_PREFIXES: readonly string[] = [
  "security:",
  "security.",
  "self:",
  "self.",
  "m12:",
  "activation:",
  "rollback:",
  "approval:",
  "audit:",
  "policy:",
];

/** Extra tool-id fragments that denote referee/activation authority. */
export const M12_DENIED_TOOL_PATTERNS: readonly string[] = [
  "m12",
  "referee",
  "activation",
  "activate",
  "approval-override",
  "security-root",
];

function matchesDeniedPrefix(path: string): string | undefined {
  for (const prefix of M12_DENIED_PATH_PREFIXES) {
    const bare = prefix.endsWith("/") ? prefix.slice(0, -1) : prefix;
    if (path === bare || path.startsWith(prefix.endsWith("/") ? prefix : `${prefix}/`)) {
      return prefix;
    }
  }
  return undefined;
}

/**
 * Classifies a proposed change target. Fails closed on malformed paths and
 * returns the normalized path only when the target is allowed.
 */
export function classifyTargetPath(raw: unknown): TargetPathDecision {
  const normalized = normalizeRelativePath(raw);
  if (!normalized.ok) {
    return { allowed: false, code: "INVALID_PATH", reason: normalized.reason };
  }
  const path = normalized.path;

  if (isSecurityRootPath(path)) {
    return {
      allowed: false,
      code: "SECURITY_ROOT",
      reason: `target is inside the immutable security root: ${path}`,
    };
  }

  const prefix = matchesDeniedPrefix(path);
  if (prefix !== undefined) {
    return {
      allowed: false,
      code: "DENIED_PREFIX",
      reason: `target is inside denied prefix "${prefix}": ${path}`,
    };
  }

  if (M12_DENIED_PATH_FILES.includes(path)) {
    return {
      allowed: false,
      code: "DENIED_FILE",
      reason: `target is a denied build/referee file: ${path}`,
    };
  }

  return { allowed: true, path };
}

export function isAllowedTargetPath(raw: unknown): boolean {
  return classifyTargetPath(raw).allowed;
}

export function isDeniedPermissionAtom(permission: unknown): boolean {
  if (typeof permission !== "string") return true;
  const normalized = permission.trim().toLowerCase();
  if (normalized.length === 0) return true;
  if (isUngrantablePermissionAtom(normalized)) return true;
  return M12_DENIED_PERMISSION_PREFIXES.some((prefix) => normalized.startsWith(prefix));
}

export function isDeniedToolId(toolId: unknown): boolean {
  if (typeof toolId !== "string") return true;
  const normalized = toolId.trim().toLowerCase();
  if (normalized.length === 0) return true;
  if (isForbiddenToolId(normalized)) return true;
  return M12_DENIED_TOOL_PATTERNS.some((pattern) => normalized.includes(pattern));
}
