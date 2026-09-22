/**
 * M6 – Authorization tests: SAFE / APPROVAL_REQUIRED / FORBIDDEN,
 * deny override, security atoms, forbidden capabilities.
 */

import {
  evaluatePolicy,
  classifyExecution,
  isForbiddenCapability,
  isUngrantablePermission,
  matchPermission,
  matchesForbiddenPattern,
  normalizeToolId,
  validateSecurityPolicy,
} from "@/lib/capabilities/policy";
import { baseTool } from "./fixtures";
import { allowPolicy } from "./fixtures";
import type { ToolPermission } from "@/lib/control-plane/types";

const GRANT: ToolPermission[] = [{ toolId: "test.echo", effect: "allow" }];

describe("M6 – authorization categories", () => {
  it("classifies an allowed low-risk builtin tool as SAFE", () => {
    const tool = baseTool();
    const evaluation = evaluatePolicy(allowPolicy(), GRANT, tool);
    expect(evaluation.effect).toBe("allow");
    expect(classifyExecution({ tool, policyEffect: "allow", trust: "builtin" })).toBe("SAFE");
  });

  it("classifies ask-effect policy as APPROVAL_REQUIRED", () => {
    const tool = baseTool();
    const policy = allowPolicy();
    policy.permissions = [{ resource: "service", action: "echo", effect: "ask" }];
    const evaluation = evaluatePolicy(policy, GRANT, tool);
    expect(evaluation.effect).toBe("ask");
    expect(classifyExecution({ tool, policyEffect: "ask", trust: "builtin" })).toBe(
      "APPROVAL_REQUIRED"
    );
  });

  it("classifies high and critical risk as APPROVAL_REQUIRED", () => {
    for (const risk of ["high", "critical"] as const) {
      const tool = baseTool({ risk });
      expect(classifyExecution({ tool, policyEffect: "allow", trust: "builtin" })).toBe(
        "APPROVAL_REQUIRED"
      );
    }
  });

  it("classifies destructive tools as APPROVAL_REQUIRED", () => {
    const tool = baseTool({
      constraints: { ...baseTool().constraints, destructive: true },
    });
    expect(classifyExecution({ tool, policyEffect: "allow", trust: "builtin" })).toBe(
      "APPROVAL_REQUIRED"
    );
  });

  it("classifies MCP-backed tools as at least APPROVAL_REQUIRED", () => {
    const tool = baseTool({
      id: "mcp:srv:lookup",
      provider: { kind: "mcp", serverId: "srv" },
      trust: "internal",
      risk: "low",
    });
    expect(classifyExecution({ tool, policyEffect: "allow", trust: "internal" })).toBe(
      "APPROVAL_REQUIRED"
    );
  });

  it("classifies forbidden ids as FORBIDDEN regardless of policy", () => {
    const tool = baseTool({ id: "terminal.exec" });
    expect(classifyExecution({ tool, policyEffect: "allow", trust: "builtin" })).toBe(
      "FORBIDDEN"
    );
  });
});

describe("M6 – deny override", () => {
  it("deny beats allow at the policy level", () => {
    const tool = baseTool();
    const policy = allowPolicy();
    policy.permissions = [{ resource: "service", action: "echo", effect: "deny" }];
    expect(evaluatePolicy(policy, GRANT, tool).effect).toBe("deny");
  });

  it("a missing caller grant denies", () => {
    expect(evaluatePolicy(allowPolicy(), [], baseTool()).effect).toBe("deny");
  });

  it("an explicit caller deny wins over policy allow", () => {
    const deny: ToolPermission[] = [{ toolId: "test.echo", effect: "deny" }];
    expect(evaluatePolicy(allowPolicy(), deny, baseTool()).effect).toBe("deny");
  });

  it("a caller ask suspends even when policy allows", () => {
    const ask: ToolPermission[] = [{ toolId: "test.echo", effect: "allow" }];
    ask[0] = { toolId: "test.echo", effect: "ask" };
    expect(evaluatePolicy(allowPolicy(), ask, baseTool()).effect).toBe("ask");
  });

  it("default effect applies when nothing matches", () => {
    const tool = baseTool({ permissions: ["other:thing"] });
    expect(evaluatePolicy(allowPolicy(), GRANT, tool).effect).toBe("deny");
  });

  it("matchPermission falls back to the policy default", () => {
    expect(matchPermission(allowPolicy(), "service:echo")).toBe("allow");
    expect(matchPermission(allowPolicy(), "unknown:thing")).toBe("deny");
    expect(matchPermission(allowPolicy(), "malformed")).toBe("deny");
  });
});

describe("M6 – security atoms", () => {
  it("treats security.* and self:* as ungrantable", () => {
    expect(isUngrantablePermission("security:read")).toBe(true);
    expect(isUngrantablePermission("security:policy-write")).toBe(true);
    expect(isUngrantablePermission("self:modify")).toBe(true);
    expect(isUngrantablePermission("SELF:MODIFY")).toBe(true);
    expect(isUngrantablePermission("memory:read")).toBe(false);
    expect(isUngrantablePermission("service:echo")).toBe(false);
  });

  it("denies tools requesting ungrantable permissions despite allow-all", () => {
    const tool = baseTool({ permissions: ["memory:read", "security:read"] });
    const policy = allowPolicy([
      { resource: "memory", action: "read" },
      { resource: "security", action: "read" },
    ]);
    const evaluation = evaluatePolicy(policy, GRANT, tool);
    expect(evaluation.effect).toBe("deny");
    expect(evaluation.ungrantable).toEqual(["security:read"]);
  });

  it("denies self:* permission escalation", () => {
    const tool = baseTool({ permissions: ["self:grant-admin"] });
    const evaluation = evaluatePolicy(allowPolicy(), GRANT, tool);
    expect(evaluation.effect).toBe("deny");
  });
});

describe("M6 – forbidden capabilities", () => {
  it("detects the forbidden inventory", () => {
    for (const id of [
      "terminal.exec",
      "shell.run",
      "deploy.prod",
      "secret.read",
      "self-modify.core",
      "source-mutation.patch",
      "config-mutation.app",
      "auth.bypass",
      "memory-delete.all",
      "security-root.rewrite",
      "eval.code",
    ]) {
      expect(isForbiddenCapability(id)).toBe(true);
    }
    expect(isForbiddenCapability("test.echo")).toBe(false);
    expect(isForbiddenCapability("memory.recall")).toBe(false);
  });

  it("normalizes identity before matching", () => {
    expect(normalizeToolId("  Terminal.Exec ")).toBe("terminal.exec");
    expect(matchesForbiddenPattern("  TERMINAL.EXEC ")).toBe("terminal");
    expect(matchesForbiddenPattern("memory.recall")).toBeUndefined();
  });

  it("rejects policies that do not default to deny", () => {
    expect(validateSecurityPolicy(null).length).toBeGreaterThan(0);
    expect(
      validateSecurityPolicy({ ...allowPolicy(), defaultEffect: "allow" }).length
    ).toBeGreaterThan(0);
    expect(validateSecurityPolicy(allowPolicy())).toEqual([]);
  });
});
