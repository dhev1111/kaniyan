/**
 * M6 – Skill composition tests: closure, depth cap, cycle rejection,
 * permission narrowing, disabled handling, approval hints.
 */

import { resolveSkillClosure, requiresApprovalForSkill } from "@/lib/capabilities/skills";
import type { SkillDefinition, ToolDefinition } from "@/lib/capabilities/types";
import { baseSkill, baseTool } from "./fixtures";

function lookup(skills: SkillDefinition[], tools: ToolDefinition[]) {
  return {
    getSkill: (id: string) => skills.filter((s) => s.id === id).sort((a, b) => b.version - a.version)[0],
    getTool: (id: string) => tools.filter((t) => t.id === id).sort((a, b) => b.version - a.version)[0],
  };
}

describe("M6 – skill closure", () => {
  it("resolves direct tool requirements", () => {
    const result = resolveSkillClosure(baseSkill(), lookup([], [baseTool()]));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.closure.tools).toEqual(["test.echo"]);
    expect(result.closure.permissions).toEqual(["service:echo"]);
    expect(result.closure.depth).toBe(1);
  });

  it("rejects unknown tools", () => {
    const result = resolveSkillClosure(baseSkill(), lookup([], []));
    expect(result.ok).toBe(false);
  });

  it("rejects disabled tools", () => {
    const result = resolveSkillClosure(
      baseSkill(),
      lookup([], [baseTool({ enabled: false })])
    );
    expect(result.ok).toBe(false);
  });

  it("composes registered sub-skills", () => {
    const sub = baseSkill({ id: "sub", requiredTools: [], requiredPermissions: [] });
    const root = baseSkill({ requiredTools: [], includes: ["sub"] });
    const result = resolveSkillClosure(root, lookup([sub, root], [baseTool()]));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.closure.depth).toBe(2);
  });

  it("rejects cycles", () => {
    const a = baseSkill({ id: "a", requiredTools: [], includes: ["b"] });
    const b = baseSkill({ id: "b", requiredTools: [], includes: ["a"] });
    expect(resolveSkillClosure(a, lookup([a, b], [])).ok).toBe(false);
    const self = baseSkill({ id: "s", requiredTools: [], includes: ["s"] });
    expect(resolveSkillClosure(self, lookup([self], [])).ok).toBe(false);
  });

  it("rejects depth overflow", () => {
    const chain: SkillDefinition[] = [];
    for (let i = 0; i < 5; i++) {
      chain.push(
        baseSkill({
          id: `s${i}`,
          requiredTools: [],
          requiredPermissions: [],
          includes: i < 4 ? [`s${i + 1}`] : [],
        })
      );
    }
    expect(resolveSkillClosure(chain[0], lookup(chain, [])).ok).toBe(false);
  });

  it("rejects undeclared composed permissions (no expansion)", () => {
    const sub = baseSkill({
      id: "sub",
      requiredTools: [],
      requiredPermissions: ["service:hidden"],
    });
    const root = baseSkill({ requiredTools: [], includes: ["sub"] });
    const result = resolveSkillClosure(root, lookup([sub, root], []));
    expect(result.ok).toBe(false);
  });

  it("accepts declared unions and tightened limits", () => {
    const sub = baseSkill({
      id: "sub",
      requiredTools: [],
      requiredPermissions: ["service:hidden"],
      executionPolicy: { timeoutMs: 2000, maxResultChars: 1000, retries: 0 },
    });
    const root = baseSkill({
      requiredTools: [],
      requiredPermissions: ["service:echo", "service:hidden"],
      executionPolicy: { timeoutMs: 2000, maxResultChars: 1000, retries: 0 },
      includes: ["sub"],
    });
    const result = resolveSkillClosure(root, lookup([sub, root], []));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.closure.permissions).toEqual(["service:echo", "service:hidden"]);
  });

  it("rejects loosened limits", () => {
    const sub = baseSkill({
      id: "sub",
      requiredTools: [],
      requiredPermissions: [],
      executionPolicy: { timeoutMs: 1000, maxResultChars: 1000, retries: 0 },
    });
    const root = baseSkill({
      requiredTools: [],
      includes: ["sub"],
      executionPolicy: { timeoutMs: 4000, maxResultChars: 5000, retries: 0 },
    });
    expect(resolveSkillClosure(root, lookup([sub, root], [])).ok).toBe(false);
  });

  it("rejects disabled sub-skills", () => {
    const sub = baseSkill({ id: "sub", requiredTools: [], enabled: false });
    const root = baseSkill({ requiredTools: [], includes: ["sub"] });
    expect(resolveSkillClosure(root, lookup([sub, root], [])).ok).toBe(false);
  });

  it("flags approval hints for risky or always-ask skills", () => {
    expect(requiresApprovalForSkill(baseSkill())).toBe(false);
    expect(requiresApprovalForSkill(baseSkill({ risk: "high" }))).toBe(true);
    expect(requiresApprovalForSkill(baseSkill({ risk: "critical" }))).toBe(true);
    expect(
      requiresApprovalForSkill(
        baseSkill({ executionPolicy: { timeoutMs: 1000, maxResultChars: 100, retries: 0, approvalOverride: "always-ask" } })
      )
    ).toBe(true);
  });
});
