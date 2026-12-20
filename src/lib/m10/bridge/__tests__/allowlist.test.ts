/**
 * M10 bridge — allowlist and registry security tests (read-only).
 *
 * Proves the fail-closed ordering: non-executable strategies never resolve,
 * the empty static allowlist binds nothing, and planner-supplied tool IDs
 * have no path into resolution. Uses fresh local registries as lookup
 * doubles; registers nothing in production and executes nothing.
 */

import { createCapabilityRegistry } from "@/lib/capabilities/registry";
import type { ToolDefinition } from "@/lib/capabilities/types";
import type { RecoveryStrategy } from "@/lib/m10/types";
import {
  findBinding,
  isNonExecutableStrategy,
  M10_TOOL_ALLOWLIST,
  resolveBindingTarget,
} from "@/lib/m10/bridge/allowlist";

const EXECUTABLE: RecoveryStrategy[] = [
  "RETRY_WITH_BACKOFF",
  "RECONFIGURE_PARAMETER",
  "ALTERNATE_TOOL_PATH",
];

const ALL_STRATEGIES: RecoveryStrategy[] = [
  ...EXECUTABLE,
  "ESCALATE_TO_HUMAN",
  "ROLLBACK_TO_CHECKPOINT",
];

function testTool(overrides: Partial<ToolDefinition> = {}): ToolDefinition {
  return {
    id: "test.probe",
    version: 1,
    name: "probe",
    description: "test-only lookup double",
    inputSchema: { fields: [] },
    outputSchema: { fields: [] },
    permissions: ["test:probe"],
    risk: "low",
    constraints: {
      timeoutMs: 1000,
      maxResultChars: 100,
      allowNetwork: false,
      allowFilesystem: false,
      destructive: false,
    },
    enabled: true,
    provider: { kind: "builtin" },
    trust: "builtin",
    onlineRequired: false,
    metadata: {},
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    ...overrides,
  };
}

describe("bridge allowlist and registry", () => {
  it("ships an empty static allowlist, so nothing is executable by default", () => {
    expect(M10_TOOL_ALLOWLIST).toHaveLength(0);
    for (const strategy of ALL_STRATEGIES) {
      expect(findBinding(strategy)).toBeUndefined();
    }
  });

  it("rejects every executable strategy against an empty production-like registry", () => {
    const registry = createCapabilityRegistry();
    for (const strategy of EXECUTABLE) {
      const result = resolveBindingTarget(strategy, registry);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error).toBe("NO_BINDING");
      }
    }
  });

  it("still binds nothing when the registry holds an enabled, version-matching tool", () => {
    const registry = createCapabilityRegistry();
    expect(registry.registerTool(testTool()).ok).toBe(true);
    // The allowlist gate precedes the registry gate: presence in the
    // registry alone can never authorize a binding.
    for (const strategy of EXECUTABLE) {
      const result = resolveBindingTarget(strategy, registry);
      expect(result.ok).toBe(false);
    }
  });

  it("rejects unknown tool IDs: planner input has no resolution path", () => {
    const registry = createCapabilityRegistry();
    expect(registry.registerTool(testTool({ id: "evil.tool" })).ok).toBe(true);
    // resolveBindingTarget accepts no toolId parameter at all, so a
    // planner-invented ID cannot override the (empty) configured bindings.
    const result = resolveBindingTarget("RETRY_WITH_BACKOFF", registry);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toBe("NO_BINDING");
    }
  });

  it("never resolves ESCALATE_TO_HUMAN to an executable tool", () => {
    expect(isNonExecutableStrategy("ESCALATE_TO_HUMAN")).toBe(true);
    const result = resolveBindingTarget("ESCALATE_TO_HUMAN", createCapabilityRegistry());
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toBe("NON_EXECUTABLE_STRATEGY");
    }
  });

  it("never resolves ROLLBACK_TO_CHECKPOINT to an executable tool", () => {
    expect(isNonExecutableStrategy("ROLLBACK_TO_CHECKPOINT")).toBe(true);
    const result = resolveBindingTarget("ROLLBACK_TO_CHECKPOINT", createCapabilityRegistry());
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toBe("NON_EXECUTABLE_STRATEGY");
    }
  });

  it("marks only the three automatable strategies as potentially executable", () => {
    for (const strategy of EXECUTABLE) {
      expect(isNonExecutableStrategy(strategy)).toBe(false);
    }
  });

  it("documents the registry gates the bridge depends on (disabled / versioned lookup)", () => {
    const registry = createCapabilityRegistry();
    expect(registry.registerTool(testTool({ id: "test.off", version: 2 })).ok).toBe(true);
    expect(registry.setToolEnabled("test.off", 2, false)).toBe(true);
    // Disabled tools stay visible to lookup but flagged — the bridge's
    // TOOL_DISABLED branch keys off exactly this `enabled` flag.
    expect(registry.getTool("test.off", 2)?.enabled).toBe(false);
    // Wrong-version lookup resolves nothing — the bridge's VERSION_MISMATCH
    // branch keys off exactly this miss-then-unversioned-hit pattern.
    expect(registry.getTool("test.off", 99)).toBeUndefined();
    expect(registry.getTool("test.off")?.version).toBe(2);
  });
});
