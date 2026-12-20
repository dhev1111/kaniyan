/**
 * M10 bridge — fixed service identity and trusted grant configuration.
 *
 * The bridge always acts as the single service principal `m10-bridge`.
 * Permission grants arrive exclusively through a trusted configuration
 * object supplied by the caller of the bridge — never from planner output,
 * model output, or recovery-plan contents. Planner-controlled data must
 * have no path to `callerPermissions`.
 *
 * This module invents no permissions and no secrets. When the trusted
 * configuration is absent or malformed it returns a typed denial so the
 * caller fails closed. It registers nothing and executes nothing.
 */

import type { ToolPermission } from "../../control-plane/types";

export const BRIDGE_CALLER = "m10-bridge" as const;

export interface BridgeGrantConfig {
  /** Explicit M6 tool grants from trusted static configuration. */
  readonly callerPermissions: readonly ToolPermission[];
  /** Provenance label for the grant set, e.g. "static-config-v1". */
  readonly grantSource: string;
}

export interface BridgeIdentity {
  readonly caller: typeof BRIDGE_CALLER;
  readonly callerPermissions: readonly ToolPermission[];
  readonly grantSource: string;
}

export type BridgeIdentityError = "MISSING_GRANT_CONFIG" | "INVALID_GRANT_CONFIG";

export type IdentityResolution =
  | { readonly ok: true; readonly identity: BridgeIdentity }
  | { readonly ok: false; readonly error: BridgeIdentityError; readonly detail: string };

const GRANT_EFFECTS: readonly ToolPermission["effect"][] = ["allow", "deny", "ask"];

function isValidGrant(grant: unknown): grant is ToolPermission {
  if (!grant || typeof grant !== "object") return false;
  const candidate = grant as Partial<ToolPermission>;
  if (typeof candidate.toolId !== "string" || candidate.toolId.trim() === "") {
    return false;
  }
  if (candidate.toolId.length > 128) return false;
  return GRANT_EFFECTS.includes(candidate.effect as ToolPermission["effect"]);
}

/**
 * Resolve the fixed bridge identity from a trusted grant configuration.
 * Returns a typed denial when the configuration is absent or malformed.
 */
export function resolveBridgeIdentity(
  config: BridgeGrantConfig | undefined | null
): IdentityResolution {
  if (!config || typeof config !== "object") {
    return {
      ok: false,
      error: "MISSING_GRANT_CONFIG",
      detail: "No trusted grant configuration supplied; refusing to proceed",
    };
  }

  if (
    typeof config.grantSource !== "string" ||
    config.grantSource.trim() === "" ||
    config.grantSource.length > 256
  ) {
    return {
      ok: false,
      error: "INVALID_GRANT_CONFIG",
      detail: "Grant configuration must carry a non-empty grantSource provenance label",
    };
  }

  if (!Array.isArray(config.callerPermissions)) {
    return {
      ok: false,
      error: "INVALID_GRANT_CONFIG",
      detail: "Grant configuration callerPermissions must be an array",
    };
  }

  for (const grant of config.callerPermissions) {
    if (!isValidGrant(grant)) {
      return {
        ok: false,
        error: "INVALID_GRANT_CONFIG",
        detail: "Every grant must be { toolId: non-empty string, effect: allow|deny|ask }",
      };
    }
  }

  return {
    ok: true,
    identity: {
      caller: BRIDGE_CALLER,
      callerPermissions: config.callerPermissions.slice(),
      grantSource: config.grantSource,
    },
  };
}

/**
 * Check for an explicit allow grant naming exactly this tool ID. Version
 * pinning is enforced separately at allowlist resolution time; M6 tool
 * grants name tool IDs only.
 */
export function hasAllowGrant(identity: BridgeIdentity, toolId: string): boolean {
  return identity.callerPermissions.some(
    (grant) => grant.toolId === toolId && grant.effect === "allow"
  );
}
