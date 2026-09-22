import type { McpAdapter } from "@/lib/capabilities/mcp/adapter";
import type { McpToolDescription } from "@/lib/capabilities/mcp/types";

export interface ProjectFactoryMcpAdapter extends McpAdapter {
  createProject(params: { descriptor: unknown }): Promise<{ projectId: string }>;
  teardownProject(params: { projectId: string }): Promise<{ success: boolean }>;
  getProject(params: { projectId: string }): Promise<unknown | null>;
  listProjects(): Promise<unknown[]>;
  registerFragment(params: { fragment: unknown }): Promise<{ success: boolean }>;
  unregisterFragment(params: { fragmentName: string }): Promise<{ success: boolean }>;
  listFragments(): Promise<unknown[]>;
}

export class MockProjectFactoryMcpAdapter implements ProjectFactoryMcpAdapter {
  readonly serverId: string;
  private calls: Map<string, unknown[]> = new Map();

  constructor(serverId: string) {
    this.serverId = serverId;
  }

  private recordCall(name: string, args: unknown[]): void {
    if (!this.calls.has(name)) this.calls.set(name, []);
    this.calls.get(name)!.push(args);
  }

  async createProject(params: { descriptor: unknown }): Promise<{ projectId: string }> {
    this.recordCall("createProject", [params]);
    return { projectId: "mock-project" };
  }

  async teardownProject(params: { projectId: string }): Promise<{ success: boolean }> {
    this.recordCall("teardownProject", [params]);
    return { success: true };
  }

  async getProject(params: { projectId: string }): Promise<unknown | null> {
    this.recordCall("getProject", [params]);
    return null;
  }

  async listProjects(): Promise<unknown[]> {
    this.recordCall("listProjects", []);
    return [];
  }

  async registerFragment(params: { fragment: unknown }): Promise<{ success: boolean }> {
    this.recordCall("registerFragment", [params]);
    return { success: true };
  }

  async unregisterFragment(params: { fragmentName: string }): Promise<{ success: boolean }> {
    this.recordCall("unregisterFragment", [params]);
    return { success: true };
  }

  async listFragments(): Promise<unknown[]> {
    this.recordCall("listFragments", []);
    return [];
  }

  async listTools(): Promise<McpToolDescription[]> {
    return [];
  }

  async callTool(name: string, input: unknown, options: { timeoutMs: number }): Promise<unknown> {
    throw new Error(`Mock tool not found: ${name}`);
  }
}
