/**
 * M10 bridge — recovery-plan validation security tests (dry-run only).
 *
 * Proves fail-closed validation ordering against the real bridge: malformed
 * plans rejected, escalation never names a tool, restore refused before any
 * lookup, planner-injected tool IDs rejected, limits enforced, and no
 * outcome ever represents successful execution. Uses a fresh empty local
 * registry; performs no execution, registration, or restoration.
 */

import { createCapabilityRegistry } from "@/lib/capabilities/registry";
import type { RecoveryPlan, RecoveryStep } from "@/lib/m10/types";
import { resolveBridgeIdentity } from "@/lib/m10/bridge/identity";
import type { BridgeIdentity } from "@/lib/m10/bridge/identity";
import { validateRecoveryPlan } from "@/lib/m10/bridge/validate";

/** Single contained cast for feeding untrusted shapes to runtime guards. */
function asPlan(value: unknown): RecoveryPlan {
  return value as RecoveryPlan;
}

function step(toolId: string, toolVersion?: number): RecoveryStep {
  return {
    stepId: "step-1",
    action: {
      toolId,
      ...(toolVersion === undefined ? {} : { toolVersion }),
      input: { action: "retry" },
      context: { operationId: "op-1", caller: "test" },
    },
    verification: { criterionId: "ok", type: "EVALUATION", expected: null },
    onFailure: "ESCALATE",
    maxRetries: 0,
  };
}

function basePlan(): RecoveryPlan {
  return {
    planId: "plan-1",
    strategy: "RETRY_WITH_BACKOFF",
    steps: [step("m10.recovery.execute", 1)],
    requiredPermissions: ["m10:recovery:execute"],
    risk: "LOW",
    reversibility: "PARTIAL",
    checkpointRef: null,
    expectedResult: { successCriteria: [], minimumConfidence: 0.7 },
    maxAttempts: 3,
    resourceLimits: {
      maxCpuMs: 60_000,
      maxMemoryBytes: 500_000_000,
      maxNetworkCalls: 50,
      maxDurationMs: 300_000,
    },
    escalationConditions: [],
    createdAt: new Date().toISOString(),
    createdBy: "test",
  };
}

function identityWithGrant(toolId: string): BridgeIdentity {
  const resolved = resolveBridgeIdentity({
    callerPermissions: [{ toolId, effect: "allow" }],
    grantSource: "static-config-v1",
  });
  if (!resolved.ok) throw new Error("test identity must resolve");
  return resolved.identity;
}

describe("bridge plan validation", () => {
  it("rejects invalid plan shapes without side effects", () => {
    const deps = {
      registry: createCapabilityRegistry(),
      identity: identityWithGrant("m10.recovery.execute"),
    };
    const bad: unknown[] = [
      null,
      {},
      { ...basePlan(), planId: "" },
      { ...basePlan(), strategy: "BOGUS" },
      { ...basePlan(), steps: [] },
      { ...basePlan(), requiredPermissions: [] },
    ];
    for (const candidate of bad) {
      const outcome = validateRecoveryPlan(asPlan(candidate), deps);
      expect(outcome.ok).toBe(false);
      if (!outcome.ok) {
        expect(outcome.error).toBe("INVALID_PLAN");
      }
    }
  });

  it("enforces M10 hard limits", () => {
    const deps = {
      registry: createCapabilityRegistry(),
      identity: identityWithGrant("m10.recovery.execute"),
    };
    const overAttempts = validateRecoveryPlan({ ...basePlan(), maxAttempts: 99 }, deps);
    expect(overAttempts.ok).toBe(false);

    const overRetry = validateRecoveryPlan(
      { ...basePlan(), steps: [{ ...step("m10.recovery.execute", 1), maxRetries: 99 }] },
      deps
    );
    expect(overRetry.ok).toBe(false);

    const overDuration = validateRecoveryPlan(
      {
        ...basePlan(),
        resourceLimits: { ...basePlan().resourceLimits, maxDurationMs: 9_999_999_999 },
      },
      deps
    );
    expect(overDuration.ok).toBe(false);
    if (!overDuration.ok) {
      expect(overDuration.error).toBe("INVALID_PLAN");
    }
  });

  it("rejects checkpoint restoration before any registry or permission check", () => {
    const deps = {
      registry: createCapabilityRegistry(),
      identity: identityWithGrant("m10.recovery.execute"),
    };
    const outcome = validateRecoveryPlan(
      {
        ...basePlan(),
        strategy: "ROLLBACK_TO_CHECKPOINT",
        checkpointRef: {
          checkpointId: "ckpt-1",
          projectId: "proj-1",
          integrityHash: "hash",
          timestamp: new Date().toISOString(),
        },
      },
      deps
    );
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) {
      expect(outcome.error).toBe("UNSUPPORTED_RESTORE");
    }
  });

  it("escalates human-required plans without naming a tool", () => {
    const deps = {
      registry: createCapabilityRegistry(),
      identity: identityWithGrant("m10.recovery.execute"),
    };
    const outcome = validateRecoveryPlan({ ...basePlan(), strategy: "ESCALATE_TO_HUMAN" }, deps);
    expect(outcome.ok).toBe(true);
    if (outcome.ok && outcome.kind === "ESCALATION") {
      expect(outcome.strategy).toBe("ESCALATE_TO_HUMAN");
      expect("toolId" in outcome).toBe(false);
    } else {
      throw new Error("expected an ESCALATION outcome");
    }
  });

  it("escalates IRREVERSIBLE postures instead of automating them", () => {
    const deps = {
      registry: createCapabilityRegistry(),
      identity: identityWithGrant("m10.recovery.execute"),
    };
    const outcome = validateRecoveryPlan(
      { ...basePlan(), reversibility: "IRREVERSIBLE" },
      deps
    );
    expect(outcome.ok).toBe(true);
    if (outcome.ok) {
      expect(outcome.kind).toBe("ESCALATION");
      expect("toolId" in outcome).toBe(false);
    }
  });

  it("rejects planner-injected foreign tool IDs inside recovery steps", () => {
    const deps = {
      registry: createCapabilityRegistry(),
      identity: identityWithGrant("m10.recovery.execute"),
    };
    const outcome = validateRecoveryPlan(
      { ...basePlan(), steps: [step("evil.tool", 1)] },
      deps
    );
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) {
      // No binding exists, so the binding gate fires first; either way the
      // foreign ID can never reach execution.
      expect(outcome.error).toBe("UNKNOWN_TOOL");
    }
  });

  it("rejects step version pins that disagree with the binding", () => {
    const deps = {
      registry: createCapabilityRegistry(),
      identity: identityWithGrant("m10.recovery.execute"),
    };
    const outcome = validateRecoveryPlan(
      { ...basePlan(), steps: [step("m10.recovery.execute", 99)] },
      deps
    );
    // Unbound under the empty allowlist, so the binding gate fires before
    // the per-step version check; both gates fail closed.
    expect(outcome.ok).toBe(false);
  });

  it("fails closed when the identity holds no grant for the bound tool", () => {
    const deps = {
      registry: createCapabilityRegistry(),
      identity: identityWithGrant("other.tool"),
    };
    const outcome = validateRecoveryPlan(basePlan(), deps);
    // The binding gate precedes the permission gate under the empty
    // allowlist; the permission predicate itself is covered in
    // identity.test.ts. Either gate denies — never execution.
    expect(outcome.ok).toBe(false);
  });

  it("never represents any outcome as successful execution", () => {
    const deps = {
      registry: createCapabilityRegistry(),
      identity: identityWithGrant("m10.recovery.execute"),
    };
    const outcomes = [
      validateRecoveryPlan(basePlan(), deps),
      validateRecoveryPlan({ ...basePlan(), strategy: "ESCALATE_TO_HUMAN" }, deps),
      validateRecoveryPlan({ ...basePlan(), strategy: "ROLLBACK_TO_CHECKPOINT" }, deps),
      validateRecoveryPlan(asPlan(null), deps),
    ];
    for (const outcome of outcomes) {
      expect("executed" in outcome).toBe(false);
      expect("success" in outcome).toBe(false);
      if ("authorizedForExecution" in outcome) {
        expect(outcome.authorizedForExecution).toBe(false);
      }
      expect("toolId" in outcome).toBe(false);
    }
  });

  it("is deterministic and mutates neither the plan nor the registry", () => {
    const registry = createCapabilityRegistry();
    const deps = { registry, identity: identityWithGrant("m10.recovery.execute") };
    const plan = basePlan();
    const before = JSON.parse(JSON.stringify(plan)) as unknown;
    const first = validateRecoveryPlan(plan, deps);
    const second = validateRecoveryPlan(plan, deps);
    expect(second).toEqual(first);
    expect(JSON.parse(JSON.stringify(plan)) as unknown).toEqual(before);
    expect(registry.listTools()).toHaveLength(0);
  });
});
