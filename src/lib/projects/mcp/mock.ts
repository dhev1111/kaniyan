import { MockProjectFactoryMcpAdapter } from "./adapter";
import type { McpToolDescription } from "@/lib/capabilities/mcp/types";

export class MockProjectFactoryMcpAdapterV2 extends MockProjectFactoryMcpAdapter {
  constructor(serverId: string) {
    super(serverId);
  }

  async listTools(): Promise<McpToolDescription[]> {
    return [];
  }

  async callTool(name: string, input: unknown, options: { timeoutMs: number }): Promise<unknown> {
    throw new Error(`Mock tool not found: ${name}`);
  }
}
