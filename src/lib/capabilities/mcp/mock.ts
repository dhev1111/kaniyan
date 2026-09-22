/**
 * M6 – Mock MCP adapter for tests and offline development.
 * Mirrors the MockSourceAdapter precedent: scripted tools, deterministic
 * behavior, no networking. Never used in production paths.
 */

import type {
  McpAdapter,
  McpCallOptions,
} from "./adapter";
import type { McpToolDescription } from "./types";

export interface MockMcpToolScript {
  description: McpToolDescription;
  handler: (input: unknown) => unknown;
}

export class MockMcpAdapter implements McpAdapter {
  readonly serverId: string;
  private readonly scripts = new Map<string, MockMcpToolScript>();

  constructor(serverId: string, scripts: MockMcpToolScript[] = []) {
    this.serverId = serverId;
    for (const script of scripts) {
      this.scripts.set(script.description.name, script);
    }
  }

  addScript(script: MockMcpToolScript): void {
    this.scripts.set(script.description.name, script);
  }

  async listTools(): Promise<McpToolDescription[]> {
    return [...this.scripts.values()].map((script) => ({
      ...script.description,
    }));
  }

  async callTool(
    name: string,
    input: unknown,
    options: McpCallOptions
  ): Promise<unknown> {
    const script = this.scripts.get(name);
    if (!script) {
      throw new Error(`unknown mock tool: ${name}`);
    }
    if (options.timeoutMs < 1) {
      throw new Error("timeout must be >= 1ms");
    }
    return script.handler(input);
  }
}

export function mockEchoDescription(): McpToolDescription {
  return {
    name: "echo",
    description: "Returns the input text unchanged.",
    inputSchema: {
      fields: [{ name: "text", type: "string", required: true, maxChars: 1000 }],
    },
    outputSchema: {
      fields: [{ name: "text", type: "string", required: true, maxChars: 1000 }],
    },
    permissions: ["service:echo"],
    risk: "low",
    onlineRequired: false,
  };
}
