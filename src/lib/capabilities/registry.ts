/**
 * M6 – Capability registry.
 * Deterministic storage for skills, tools, tool implementations and MCP
 * servers. The registry validates on write and never executes anything.
 * Follows the ModelRegistry class pattern; tests use fresh instances.
 */

import { validateSkillDefinition } from "./skills";
import { validateToolDefinition } from "./tools";
import { validateMcpServerDefinition } from "./mcp/adapter";
import type {
  SkillDefinition,
  ToolDefinition,
  ToolImplementation,
  ValidationIssue,
} from "./types";
import type { McpServerDefinition } from "./mcp/types";

function key(id: string, version: number): string {
  return `${id}@${version}`;
}

export type RegistrationResult =
  | { ok: true }
  | { ok: false; issues: ValidationIssue[] };

function duplicate(path: string, id: string, version: number): RegistrationResult {
  return {
    ok: false,
    issues: [{ path, message: `duplicate registration: ${id}@${version}` }],
  };
}

function fail(issues: ValidationIssue[]): RegistrationResult {
  return { ok: false, issues: issues.slice() };
}

export class CapabilityRegistry {
  private readonly skills = new Map<string, SkillDefinition>();
  private readonly tools = new Map<string, ToolDefinition>();
  private readonly implementations = new Map<string, ToolImplementation>();
  private readonly mcpServers = new Map<string, McpServerDefinition>();

  registerSkill(def: SkillDefinition): RegistrationResult {
    const issues = validateSkillDefinition(def);
    if (issues.length > 0) return fail(issues);
    const id = key(def.id, def.version);
    if (this.skills.has(id)) return duplicate("skill", def.id, def.version);
    this.skills.set(id, { ...def });
    return { ok: true };
  }

  getSkill(id: string, version?: number): SkillDefinition | undefined {
    if (version !== undefined) {
      const found = this.skills.get(key(id, version));
      return found ? { ...found } : undefined;
    }
    let latest: SkillDefinition | undefined;
    for (const skill of this.skills.values()) {
      if (skill.id !== id) continue;
      if (!latest || skill.version > latest.version) latest = skill;
    }
    return latest ? { ...latest } : undefined;
  }

  listSkills(enabledOnly = false): SkillDefinition[] {
    const all = [...this.skills.values()]
      .filter((skill) => !enabledOnly || skill.enabled)
      .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : a.version - b.version));
    return all.map((skill) => ({ ...skill }));
  }

  setSkillEnabled(id: string, version: number, enabled: boolean): boolean {
    const found = this.skills.get(key(id, version));
    if (!found) return false;
    this.skills.set(key(id, version), { ...found, enabled });
    return true;
  }

  registerTool(def: ToolDefinition): RegistrationResult {
    const issues = validateToolDefinition(def);
    if (issues.length > 0) return fail(issues);
    const id = key(def.id, def.version);
    if (this.tools.has(id)) return duplicate("tool", def.id, def.version);
    this.tools.set(id, { ...def });
    return { ok: true };
  }

  getTool(id: string, version?: number): ToolDefinition | undefined {
    if (version !== undefined) {
      const found = this.tools.get(key(id, version));
      return found ? { ...found } : undefined;
    }
    let latest: ToolDefinition | undefined;
    for (const tool of this.tools.values()) {
      if (tool.id !== id) continue;
      if (!latest || tool.version > latest.version) latest = tool;
    }
    return latest ? { ...latest } : undefined;
  }

  listTools(enabledOnly = false): ToolDefinition[] {
    const all = [...this.tools.values()]
      .filter((tool) => !enabledOnly || tool.enabled)
      .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : a.version - b.version));
    return all.map((tool) => ({ ...tool }));
  }

  setToolEnabled(id: string, version: number, enabled: boolean): boolean {
    const found = this.tools.get(key(id, version));
    if (!found) return false;
    this.tools.set(key(id, version), { ...found, enabled });
    return true;
  }

  registerToolImplementation(impl: ToolImplementation): RegistrationResult {
    if (!impl || typeof impl !== "object") {
      return fail([{ path: "implementation", message: "implementation must be an object" }]);
    }
    if (typeof impl.toolId !== "string" || impl.toolId.trim() === "") {
      return fail([{ path: "implementation.toolId", message: "toolId must be a non-empty string" }]);
    }
    if (typeof impl.handler !== "function") {
      return fail([{ path: "implementation.handler", message: "handler must be a function" }]);
    }
    if (this.implementations.has(impl.toolId)) {
      return {
        ok: false,
        issues: [{ path: "implementation", message: `duplicate implementation: ${impl.toolId}` }],
      };
    }
    this.implementations.set(impl.toolId, impl);
    return { ok: true };
  }

  getToolImplementation(toolId: string): ToolImplementation | undefined {
    return this.implementations.get(toolId);
  }

  registerMcpServer(def: McpServerDefinition): RegistrationResult {
    const issues = validateMcpServerDefinition(def);
    if (issues.length > 0) return fail(issues);
    if (this.mcpServers.has(def.serverId)) {
      return {
        ok: false,
        issues: [{ path: "server", message: `duplicate server: ${def.serverId}` }],
      };
    }
    this.mcpServers.set(def.serverId, { ...def });
    return { ok: true };
  }

  getMcpServer(serverId: string): McpServerDefinition | undefined {
    const found = this.mcpServers.get(serverId);
    return found ? { ...found } : undefined;
  }

  listMcpServers(enabledOnly = false): McpServerDefinition[] {
    return [...this.mcpServers.values()]
      .filter((server) => !enabledOnly || server.enabled)
      .sort((a, b) => (a.serverId < b.serverId ? -1 : 1))
      .map((server) => ({ ...server }));
  }

  setMcpServerEnabled(serverId: string, enabled: boolean): boolean {
    const found = this.mcpServers.get(serverId);
    if (!found) return false;
    this.mcpServers.set(serverId, { ...found, enabled });
    return true;
  }

  unregisterMcpServer(serverId: string): boolean {
    return this.mcpServers.delete(serverId);
  }
}

export function createCapabilityRegistry(): CapabilityRegistry {
  return new CapabilityRegistry();
}

/** Convenience singleton mirroring modelRegistry/agentRegistry convention. */
export const capabilityRegistry = new CapabilityRegistry();
