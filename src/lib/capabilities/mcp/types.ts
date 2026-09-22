/**
 * M6 – MCP contracts.
 * Servers are registered identities; tools are namespaced bindings.
 * Trust is assigned at registration and can only be narrowed, never
 * widened, by later updates.
 */

import type { CapabilityPermission, StructSchema, TrustClass } from "../types";

export type McpTransport = "stdio" | "http" | "mock";

export interface McpServerDefinition {
  serverId: string;
  displayName: string;
  transport: McpTransport;
  trust: TrustClass;
  enabled: boolean;
  /** Optional allowlist of remote tool names; undefined allows declared tools. */
  allowedTools?: string[];
  maxTimeoutMs: number;
  maxResultChars: number;
  metadata: Record<string, string>;
  createdAt: string;
  updatedAt: string;
}

export interface McpToolDescription {
  name: string;
  title?: string;
  description: string;
  inputSchema: StructSchema;
  outputSchema: StructSchema;
  permissions: CapabilityPermission[];
  risk: "low" | "medium" | "high" | "critical";
  onlineRequired: boolean;
}

export interface McpProvenance {
  serverId: string;
  toolName: string;
  trust: TrustClass;
  receivedAt: string;
}

export function mcpToolId(serverId: string, toolName: string): string {
  return `mcp:${serverId}:${toolName}`;
}

export function parseMcpToolId(
  id: string
): { serverId: string; toolName: string } | undefined {
  if (!id.startsWith("mcp:")) return undefined;
  const rest = id.slice(4);
  const separator = rest.indexOf(":");
  if (separator <= 0 || separator === rest.length - 1) return undefined;
  return {
    serverId: rest.slice(0, separator),
    toolName: rest.slice(separator + 1),
  };
}

export function isMcpToolId(id: string): boolean {
  return parseMcpToolId(id) !== undefined;
}
