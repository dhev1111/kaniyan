/**
 * M10 bridge — identity and permission-grant security tests.
 *
 * Proves the bridge acts only as the fixed `m10-bridge` principal, grants
 * come solely from caller-supplied trusted configuration, and anything
 * absent or malformed fails closed with the documented typed denial.
 */

import type { ToolPermission } from "@/lib/control-plane/types";
import {
  BRIDGE_CALLER,
  hasAllowGrant,
  resolveBridgeIdentity,
} from "@/lib/m10/bridge/identity";
import type { BridgeGrantConfig } from "@/lib/m10/bridge/identity";

function grant(toolId: string, effect: ToolPermission["effect"] = "allow"): ToolPermission {
  return { toolId, effect };
}

describe("bridge identity and permissions", () => {
  it("uses a fixed service principal that planner data cannot change", () => {
    expect(BRIDGE_CALLER).toBe("m10-bridge");
    const resolved = resolveBridgeIdentity({
      callerPermissions: [grant("test.probe")],
      grantSource: "static-config-v1",
    });
    expect(resolved.ok).toBe(true);
    if (resolved.ok) {
      // The config type carries no caller field; identity is always fixed.
      expect(resolved.identity.caller).toBe("m10-bridge");
      expect(resolved.identity.grantSource).toBe("static-config-v1");
    }
  });

  it("returns MISSING_GRANT_CONFIG when the trusted configuration is absent", () => {
    for (const missing of [undefined, null]) {
      const result = resolveBridgeIdentity(missing);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error).toBe("MISSING_GRANT_CONFIG");
      }
    }
  });

  it("returns INVALID_GRANT_CONFIG for malformed configurations", () => {
    const bad: BridgeGrantConfig[] = [
      { callerPermissions: [], grantSource: "" },
      { callerPermissions: [], grantSource: "   " },
      { callerPermissions: "allow" as unknown as ToolPermission[], grantSource: "static-config-v1" },
      {
        callerPermissions: [{ toolId: "", effect: "allow" }],
        grantSource: "static-config-v1",
      },
      {
        callerPermissions: [{ toolId: "test.probe", effect: "sometimes" } as unknown as ToolPermission],
        grantSource: "static-config-v1",
      },
    ];
    for (const config of bad) {
      const result = resolveBridgeIdentity(config);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error).toBe("INVALID_GRANT_CONFIG");
      }
    }
  });

  it("does not let a grant for another tool authorize the requested tool", () => {
    const resolved = resolveBridgeIdentity({
      callerPermissions: [grant("other.tool")],
      grantSource: "static-config-v1",
    });
    expect(resolved.ok).toBe(true);
    if (resolved.ok) {
      expect(hasAllowGrant(resolved.identity, "test.probe")).toBe(false);
      expect(hasAllowGrant(resolved.identity, "other.tool")).toBe(true);
    }
  });

  it("never treats deny or ask effects as allow grants", () => {
    const resolved = resolveBridgeIdentity({
      callerPermissions: [grant("test.probe", "deny"), grant("test.other", "ask")],
      grantSource: "static-config-v1",
    });
    expect(resolved.ok).toBe(true);
    if (resolved.ok) {
      expect(hasAllowGrant(resolved.identity, "test.probe")).toBe(false);
      expect(hasAllowGrant(resolved.identity, "test.other")).toBe(false);
    }
  });

  it("copies grants so later caller-side mutation cannot widen identity", () => {
    const grants: ToolPermission[] = [grant("test.probe")];
    const resolved = resolveBridgeIdentity({
      callerPermissions: grants,
      grantSource: "static-config-v1",
    });
    expect(resolved.ok).toBe(true);
    grants.push(grant("evil.tool"));
    if (resolved.ok) {
      expect(hasAllowGrant(resolved.identity, "evil.tool")).toBe(false);
    }
  });
});
