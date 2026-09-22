/**
 * M6 – Contract validation tests: tools, skills, MCP definitions.
 */

import { validateToolDefinition, validateStructSchema } from "@/lib/capabilities/tools";
import { validateSkillDefinition } from "@/lib/capabilities/skills";
import {
  validateMcpServerDefinition,
  validateMcpToolDescription,
  mcpToolId,
  parseMcpToolId,
  isMcpToolId,
} from "@/lib/capabilities";
import { baseTool, baseSkill, baseMcpServer, baseMcpTool } from "./fixtures";

describe("M6 – tool contracts", () => {
  it("accepts a valid tool", () => {
    expect(validateToolDefinition(baseTool())).toEqual([]);
  });

  it("rejects non-object definitions", () => {
    for (const bad of [null, undefined, 42, "tool", []]) {
      expect(validateToolDefinition(bad).length).toBeGreaterThan(0);
    }
  });

  it("rejects wildcard tool ids", () => {
    expect(
      validateToolDefinition(baseTool({ id: "*" })).length
    ).toBeGreaterThan(0);
    expect(
      validateToolDefinition(baseTool({ id: "test.*" })).length
    ).toBeGreaterThan(0);
  });

  it("rejects malformed ids, versions, and enums", () => {
    expect(validateToolDefinition(baseTool({ id: "" })).length).toBeGreaterThan(0);
    expect(validateToolDefinition(baseTool({ id: "has space" })).length).toBeGreaterThan(0);
    expect(validateToolDefinition(baseTool({ version: 0 })).length).toBeGreaterThan(0);
    expect(
      validateToolDefinition(baseTool({ risk: "extreme" as never })).length
    ).toBeGreaterThan(0);
    expect(
      validateToolDefinition(baseTool({ trust: "godmode" as never })).length
    ).toBeGreaterThan(0);
  });

  it("rejects malformed permissions and constraints", () => {
    expect(
      validateToolDefinition(baseTool({ permissions: ["no-colon"] })).length
    ).toBeGreaterThan(0);
    expect(
      validateToolDefinition(baseTool({ permissions: "x" as never })).length
    ).toBeGreaterThan(0);
    expect(
      validateToolDefinition(
        baseTool({ constraints: { ...baseTool().constraints, timeoutMs: 0 } })
      ).length
    ).toBeGreaterThan(0);
    expect(
      validateToolDefinition(
        baseTool({ constraints: { ...baseTool().constraints, timeoutMs: 99999999 } })
      ).length
    ).toBeGreaterThan(0);
  });

  it("rejects builtin tools claiming non-builtin trust", () => {
    expect(
      validateToolDefinition(baseTool({ trust: "configured" })).length
    ).toBeGreaterThan(0);
  });

  it("rejects MCP tools without a serverId", () => {
    expect(
      validateToolDefinition(
        baseTool({ provider: { kind: "mcp", serverId: "" }, trust: "configured" })
      ).length
    ).toBeGreaterThan(0);
  });

  it("validates struct schemas strictly", () => {
    expect(validateStructSchema({ fields: [] }, "s")).toEqual([]);
    expect(validateStructSchema(null, "s").length).toBeGreaterThan(0);
    expect(
      validateStructSchema(
        { fields: [{ name: "a", type: "nope", required: true }] },
        "s"
      ).length
    ).toBeGreaterThan(0);
    expect(
      validateStructSchema(
        {
          fields: [
            { name: "a", type: "string", required: true },
            { name: "a", type: "string", required: false },
          ],
        },
        "s"
      ).length
    ).toBeGreaterThan(0);
  });
});

describe("M6 – skill contracts", () => {
  it("accepts a valid skill", () => {
    expect(validateSkillDefinition(baseSkill())).toEqual([]);
  });

  it("rejects non-object definitions", () => {
    for (const bad of [null, undefined, 7, "skill", []]) {
      expect(validateSkillDefinition(bad).length).toBeGreaterThan(0);
    }
  });

  it("rejects wildcard references and bad fields", () => {
    expect(
      validateSkillDefinition(baseSkill({ id: "skill.*" })).length
    ).toBeGreaterThan(0);
    expect(
      validateSkillDefinition(baseSkill({ requiredTools: ["*"] })).length
    ).toBeGreaterThan(0);
    expect(
      validateSkillDefinition(baseSkill({ includes: ["*"] })).length
    ).toBeGreaterThan(0);
    expect(
      validateSkillDefinition(baseSkill({ requiredPermissions: ["flat"] })).length
    ).toBeGreaterThan(0);
    expect(
      validateSkillDefinition(
        baseSkill({ executionPolicy: { timeoutMs: 1000, maxResultChars: 100, retries: 3 as never } })
      ).length
    ).toBeGreaterThan(0);
    expect(
      validateSkillDefinition(
        baseSkill({ executionPolicy: { timeoutMs: 1000, maxResultChars: 100, retries: 0, approvalOverride: "sometimes" as never } })
      ).length
    ).toBeGreaterThan(0);
  });
});

describe("M6 – MCP contracts", () => {
  it("accepts a valid server and tool description", () => {
    expect(validateMcpServerDefinition(baseMcpServer())).toEqual([]);
    expect(validateMcpToolDescription(baseMcpTool(), "tool")).toEqual([]);
  });

  it("rejects malformed servers", () => {
    expect(validateMcpServerDefinition(null).length).toBeGreaterThan(0);
    expect(
      validateMcpServerDefinition(baseMcpServer({ serverId: "" })).length
    ).toBeGreaterThan(0);
    expect(
      validateMcpServerDefinition(baseMcpServer({ transport: "pigeon" as never })).length
    ).toBeGreaterThan(0);
    expect(
      validateMcpServerDefinition(baseMcpServer({ trust: "builtin" as never })).length
    ).toBeGreaterThan(0);
    expect(
      validateMcpServerDefinition(baseMcpServer({ allowedTools: ["*"] })).length
    ).toBeGreaterThan(0);
  });

  it("rejects forbidden or wildcard MCP tool names", () => {
    expect(
      validateMcpToolDescription(baseMcpTool({ name: "terminal-exec" }), "tool").length
    ).toBeGreaterThan(0);
    expect(
      validateMcpToolDescription(baseMcpTool({ name: "*" }), "tool").length
    ).toBeGreaterThan(0);
    expect(
      validateMcpToolDescription(baseMcpTool({ permissions: ["flat"] }), "tool").length
    ).toBeGreaterThan(0);
  });

  it("validates MCP namespaces", () => {
    expect(mcpToolId("srv", "lookup")).toBe("mcp:srv:lookup");
    expect(parseMcpToolId("mcp:srv:lookup")).toEqual({ serverId: "srv", toolName: "lookup" });
    expect(parseMcpToolId("lookup")).toBeUndefined();
    expect(parseMcpToolId("mcp:only")).toBeUndefined();
    expect(isMcpToolId("mcp:srv:lookup")).toBe(true);
    expect(isMcpToolId("test.echo")).toBe(false);
  });
});
