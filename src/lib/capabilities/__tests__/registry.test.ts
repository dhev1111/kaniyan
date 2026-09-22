/**
 * M6 – Registry tests: registration, duplicates, versions, lookup,
 * enable/disable, MCP server lifecycle.
 */

import { CapabilityRegistry, createCapabilityRegistry } from "@/lib/capabilities/registry";
import { baseTool, baseSkill, baseMcpServer } from "./fixtures";

function registry(): CapabilityRegistry {
  return createCapabilityRegistry();
}

describe("M6 – tool registry", () => {
  it("registers and retrieves tools", () => {
    const reg = registry();
    expect(reg.registerTool(baseTool()).ok).toBe(true);
    expect(reg.getTool("test.echo")?.version).toBe(1);
    expect(reg.getTool("test.echo", 1)?.id).toBe("test.echo");
    expect(reg.getTool("missing")).toBeUndefined();
  });

  it("rejects duplicate identity/version pairs", () => {
    const reg = registry();
    expect(reg.registerTool(baseTool()).ok).toBe(true);
    const second = reg.registerTool(baseTool());
    expect(second.ok).toBe(false);
  });

  it("accepts new versions and resolves latest", () => {
    const reg = registry();
    reg.registerTool(baseTool());
    reg.registerTool(baseTool({ version: 2, description: "v2" }));
    expect(reg.getTool("test.echo")?.version).toBe(2);
    expect(reg.getTool("test.echo", 1)?.description).toContain("unchanged");
  });

  it("rejects invalid registrations", () => {
    const reg = registry();
    const bad = reg.registerTool(baseTool({ id: "*" }));
    expect(bad.ok).toBe(false);
    expect(reg.getTool("*")).toBeUndefined();
  });

  it("enables and disables tools", () => {
    const reg = registry();
    reg.registerTool(baseTool());
    expect(reg.setToolEnabled("test.echo", 1, false)).toBe(true);
    expect(reg.getTool("test.echo")?.enabled).toBe(false);
    expect(reg.listTools(true).length).toBe(0);
    expect(reg.setToolEnabled("test.echo", 9, false)).toBe(false);
  });

  it("registers implementations separately from definitions", () => {
    const reg = registry();
    reg.registerTool(baseTool());
    expect(reg.getToolImplementation("test.echo")).toBeUndefined();
    const handler = async () => ({ text: "hi" });
    expect(reg.registerToolImplementation({ toolId: "test.echo", handler }).ok).toBe(true);
    expect(reg.getToolImplementation("test.echo")?.handler).toBe(handler);
    expect(
      reg.registerToolImplementation({ toolId: "test.echo", handler }).ok
    ).toBe(false);
    expect(
      reg.registerToolImplementation({ toolId: "", handler } as never).ok
    ).toBe(false);
  });
});

describe("M6 – skill registry", () => {
  it("registers, versions, and lists skills", () => {
    const reg = registry();
    expect(reg.registerSkill(baseSkill()).ok).toBe(true);
    expect(reg.registerSkill(baseSkill()).ok).toBe(false);
    reg.registerSkill(baseSkill({ version: 2 }));
    expect(reg.getSkill("test.skill")?.version).toBe(2);
    expect(reg.listSkills().length).toBe(2);
    expect(reg.setSkillEnabled("test.skill", 2, false)).toBe(true);
    expect(reg.listSkills(true).length).toBe(1);
  });
});

describe("M6 – MCP server registry", () => {
  it("registers servers and supports revocation", () => {
    const reg = registry();
    expect(reg.registerMcpServer(baseMcpServer()).ok).toBe(true);
    expect(reg.registerMcpServer(baseMcpServer()).ok).toBe(false);
    expect(reg.getMcpServer("test-server")?.trust).toBe("configured");
    expect(reg.setMcpServerEnabled("test-server", false)).toBe(true);
    expect(reg.listMcpServers(true).length).toBe(0);
    expect(reg.unregisterMcpServer("test-server")).toBe(true);
    expect(reg.getMcpServer("test-server")).toBeUndefined();
  });

  it("rejects builtin-trust servers", () => {
    const reg = registry();
    expect(
      reg.registerMcpServer(baseMcpServer({ serverId: "evil", trust: "builtin" as never })).ok
    ).toBe(false);
  });
});
