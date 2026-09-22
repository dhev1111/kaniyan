/**
 * Shared M6 test fixtures.
 * Placed beside the suites that use it; production code never imports it.
 */

import type { SecurityPolicy } from "@/lib/types";
import type {
  SkillDefinition,
  ToolDefinition,
} from "@/lib/capabilities/types";
import type { McpServerDefinition, McpToolDescription } from "@/lib/capabilities/mcp/types";

export const STAMP = "2026-09-15T00:00:00.000Z";

export function baseTool(overrides: Partial<ToolDefinition> = {}): ToolDefinition {
  return {
    id: "test.echo",
    version: 1,
    name: "Echo",
    description: "Returns the input text unchanged.",
    inputSchema: {
      fields: [{ name: "text", type: "string", required: true, maxChars: 100 }],
    },
    outputSchema: {
      fields: [{ name: "text", type: "string", required: true, maxChars: 100 }],
    },
    permissions: ["service:echo"],
    risk: "low",
    constraints: {
      timeoutMs: 5000,
      maxResultChars: 10000,
      allowNetwork: false,
      allowFilesystem: false,
      destructive: false,
    },
    enabled: true,
    provider: { kind: "builtin" },
    trust: "builtin",
    onlineRequired: false,
    metadata: {},
    createdAt: STAMP,
    updatedAt: STAMP,
    ...overrides,
  };
}

export function baseSkill(overrides: Partial<SkillDefinition> = {}): SkillDefinition {
  return {
    id: "test.skill",
    version: 1,
    name: "Test Skill",
    description: "A minimal valid skill.",
    capabilities: ["echoing"],
    requiredTools: ["test.echo"],
    requiredPermissions: ["service:echo"],
    inputSchema: {
      fields: [{ name: "text", type: "string", required: true, maxChars: 100 }],
    },
    outputSchema: {
      fields: [{ name: "text", type: "string", required: true, maxChars: 100 }],
    },
    executionPolicy: { timeoutMs: 4000, maxResultChars: 5000, retries: 0 },
    risk: "low",
    enabled: true,
    metadata: {},
    createdAt: STAMP,
    updatedAt: STAMP,
    ...overrides,
  };
}

export function allowPolicy(
  permissions: { resource: string; action: string }[] = [{ resource: "service", action: "echo" }]
): SecurityPolicy {
  return {
    id: "test-policy",
    name: "Test Policy",
    description: "Deny-by-default test policy.",
    permissions: permissions.map((entry) => ({ ...entry, effect: "allow" as const })),
    defaultEffect: "deny",
    selfModification: "deny",
    enabled: true,
    createdAt: STAMP,
    updatedAt: STAMP,
  };
}

export function baseMcpServer(
  overrides: Partial<McpServerDefinition> = {}
): McpServerDefinition {
  return {
    serverId: "test-server",
    displayName: "Test Server",
    transport: "mock",
    trust: "configured",
    enabled: true,
    maxTimeoutMs: 5000,
    maxResultChars: 10000,
    metadata: {},
    createdAt: STAMP,
    updatedAt: STAMP,
    ...overrides,
  };
}

export function baseMcpTool(
  overrides: Partial<McpToolDescription> = {}
): McpToolDescription {
  return {
    name: "lookup",
    description: "Looks up a record.",
    inputSchema: {
      fields: [{ name: "key", type: "string", required: true, maxChars: 64 }],
    },
    outputSchema: {
      fields: [{ name: "value", type: "string", required: true, maxChars: 256 }],
    },
    permissions: ["service:lookup"],
    risk: "medium",
    onlineRequired: false,
    ...overrides,
  };
}
