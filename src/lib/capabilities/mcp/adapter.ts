/**
 * M6 – MCP adapter interface, server/tool validation, and output sanitizer.
 * The adapter is a boundary contract only; no MCP SDK, no networking here.
 * All MCP output is untrusted data, before and after sanitization.
 */

import { M6_LIMITS } from "../limits";
import { validateStructSchema, validateToolDefinition, validateValueAgainstSchema } from "../tools";
import { isForbiddenCapability } from "../policy";
import type {
  ToolDefinition,
  ToolHandler,
  ValidationIssue,
} from "../types";
import type {
  McpProvenance,
  McpServerDefinition,
  McpToolDescription,
} from "./types";
import { mcpToolId } from "./types";

const TRANSPORTS = ["stdio", "http", "mock"] as const;

const TRUSTS = ["builtin", "internal", "configured", "community"] as const;

const RISKS = ["low", "medium", "high", "critical"] as const;

function issue(path: string, message: string): ValidationIssue {
  return { path, message };
}

export interface McpCallOptions {
  timeoutMs: number;
}

export interface McpAdapter {
  readonly serverId: string;
  listTools(): Promise<McpToolDescription[]>;
  callTool(name: string, input: unknown, options: McpCallOptions): Promise<unknown>;
}

export function validateMcpServerDefinition(def: unknown): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  if (!def || typeof def !== "object" || Array.isArray(def)) {
    return [issue("server", "MCP server definition must be an object")];
  }
  const candidate = def as Partial<McpServerDefinition>;
  if (typeof candidate.serverId !== "string" || candidate.serverId.trim() === "") {
    issues.push(issue("serverId", "serverId must be a non-empty string"));
  } else {
    if (candidate.serverId.length > M6_LIMITS.MAX_ID_CHARS) {
      issues.push(issue("serverId", "serverId exceeds the length bound"));
    }
    if (!/^[a-z0-9][a-z0-9._-]*$/i.test(candidate.serverId)) {
      issues.push(issue("serverId", "serverId contains invalid characters"));
    }
    if (candidate.serverId.includes("*")) {
      issues.push(issue("serverId", "serverId must not contain wildcards"));
    }
  }
  if (typeof candidate.displayName !== "string" || candidate.displayName.trim() === "") {
    issues.push(issue("displayName", "displayName must be a non-empty string"));
  }
  if (!(TRANSPORTS as readonly string[]).includes(candidate.transport ?? "")) {
    issues.push(issue("transport", `unknown transport: ${String(candidate.transport)}`));
  }
  if (!(TRUSTS as readonly string[]).includes(candidate.trust ?? "")) {
    issues.push(issue("trust", `unknown trust class: ${String(candidate.trust)}`));
  }
  if (candidate.trust === "builtin") {
    issues.push(issue("trust", "MCP servers must never claim builtin trust"));
  }
  if (typeof candidate.enabled !== "boolean") {
    issues.push(issue("enabled", "enabled must be a boolean"));
  }
  if (candidate.allowedTools !== undefined) {
    if (!Array.isArray(candidate.allowedTools)) {
      issues.push(issue("allowedTools", "allowedTools must be an array"));
    } else {
      candidate.allowedTools.forEach((name, index) => {
        if (typeof name !== "string" || name.trim() === "" || name.includes("*")) {
          issues.push(issue(`allowedTools[${index}]`, "allowed tool must be an explicit name"));
        }
      });
    }
  }
  if (
    !Number.isInteger(candidate.maxTimeoutMs) ||
    (candidate.maxTimeoutMs as number) < M6_LIMITS.MIN_TOOL_TIMEOUT_MS ||
    (candidate.maxTimeoutMs as number) > M6_LIMITS.MAX_TOOL_TIMEOUT_MS
  ) {
    issues.push(issue("maxTimeoutMs", "maxTimeoutMs is outside the allowed range"));
  }
  if (
    !Number.isInteger(candidate.maxResultChars) ||
    (candidate.maxResultChars as number) < 1 ||
    (candidate.maxResultChars as number) > M6_LIMITS.MAX_TOOL_RESULT_CHARS
  ) {
    issues.push(issue("maxResultChars", "maxResultChars is outside the allowed range"));
  }
  if (!candidate.metadata || typeof candidate.metadata !== "object" || Array.isArray(candidate.metadata)) {
    issues.push(issue("metadata", "metadata must be an object of string values"));
  }
  return issues;
}

export function validateMcpToolDescription(
  tool: unknown,
  path: string
): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  if (!tool || typeof tool !== "object" || Array.isArray(tool)) {
    return [issue(path, `${path} must be an object`)];
  }
  const candidate = tool as Partial<McpToolDescription>;
  if (typeof candidate.name !== "string" || candidate.name.trim() === "") {
    issues.push(issue(`${path}.name`, "name must be a non-empty string"));
  } else {
    if (candidate.name.includes("*")) {
      issues.push(issue(`${path}.name`, "name must not contain wildcards"));
    }
    if (isForbiddenCapability(`mcp:x:${candidate.name}`) || isForbiddenCapability(candidate.name)) {
      issues.push(issue(`${path}.name`, `forbidden tool name: ${candidate.name}`));
    }
  }
  if (typeof candidate.description !== "string" || candidate.description.trim() === "") {
    issues.push(issue(`${path}.description`, "description must be a non-empty string"));
  }
  issues.push(...validateStructSchema(candidate.inputSchema, `${path}.inputSchema`));
  issues.push(...validateStructSchema(candidate.outputSchema, `${path}.outputSchema`));
  if (!Array.isArray(candidate.permissions)) {
    issues.push(issue(`${path}.permissions`, "permissions must be an array"));
  } else {
    candidate.permissions.forEach((permission, index) => {
      if (typeof permission !== "string" || permission.indexOf(":") <= 0) {
        issues.push(
          issue(`${path}.permissions[${index}]`, "permission must be a <domain>:<verb> atom")
        );
      }
    });
  }
  if (!(RISKS as readonly string[]).includes(candidate.risk ?? "")) {
    issues.push(issue(`${path}.risk`, `unknown risk level: ${String(candidate.risk)}`));
  }
  if (typeof candidate.onlineRequired !== "boolean") {
    issues.push(issue(`${path}.onlineRequired`, "onlineRequired must be a boolean"));
  }
  return issues;
}

const CONTROL_CHARS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;

function stripControlChars(value: string): string {
  return value.replace(CONTROL_CHARS, " ");
}

function sanitizeValue(value: unknown, depth: number): unknown {
  if (depth > M6_LIMITS.MAX_INPUT_DEPTH) return "[truncated: depth]";
  if (typeof value === "string") return stripControlChars(value);
  if (Array.isArray(value)) return value.map((entry) => sanitizeValue(entry, depth + 1));
  if (value !== null && typeof value === "object") {
    const cleaned: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      cleaned[stripControlChars(key)] = sanitizeValue(entry, depth + 1);
    }
    return cleaned;
  }
  return value;
}

export type SanitizeResult =
  | { ok: true; data: unknown; provenance: McpProvenance }
  | { ok: false; issues: ValidationIssue[] };
/**
 * Validates MCP output: schema conformance, size bound, control-character
 * stripping, provenance envelope. Sanitized output stays untrusted data.
 */
export function sanitizeMcpOutput(
  output: unknown,
  description: McpToolDescription,
  provenance: McpProvenance,
  maxChars: number
): SanitizeResult {
  const issues = validateValueAgainstSchema(description.outputSchema, output, "output");
  if (issues.length > 0) return { ok: false, issues };
  const cleaned = sanitizeValue(output, 0);
  const text = JSON.stringify(cleaned) ?? "";
  if (text.length > maxChars) {
    return {
      ok: false,
      issues: [issue("output", `output exceeds ${maxChars} characters`)],
    };
  }
  return { ok: true, data: cleaned, provenance };
}

/** Light control-character stripping for local (non-MCP) tool outputs. */
export function sanitizePlainValue(value: unknown): unknown {
  return sanitizeValue(value, 0);
}

export type McpCallErrorCode =
  | "EXTERNAL_CAPABILITY_FAILED"
  | "RESULT_VALIDATION_FAILED"
  | "OUTPUT_TOO_LARGE";

export class McpCallError extends Error {
  readonly code: McpCallErrorCode;
  constructor(code: McpCallErrorCode, message: string) {
    super(message);
    this.name = "McpCallError";
    this.code = code;
  }
}

export interface McpHandlerOptions {
  timeoutMs: number;
  maxResultChars: number;
  now?: string;
}

/**
 * Builds a ToolHandler around an McpAdapter call. The handler validates,
 * sanitizes, and caps the remote result, then returns the sanitized data
 * wrapped with its provenance envelope. Thrown McpCallErrors preserve
 * their classification for the executor.
 */
export function createMcpToolHandler(
  adapter: McpAdapter,
  toolName: string,
  description: McpToolDescription,
  server: McpServerDefinition,
  options: McpHandlerOptions
): ToolHandler {
  return async (input: unknown) => {
    let raw: unknown;
    try {
      raw = await adapter.callTool(toolName, input, {
        timeoutMs: Math.min(options.timeoutMs, server.maxTimeoutMs),
      });
    } catch (error) {
      throw new McpCallError(
        "EXTERNAL_CAPABILITY_FAILED",
        error instanceof Error ? error.message : "MCP call failed"
      );
    }
    const provenance: McpProvenance = {
      serverId: server.serverId,
      toolName,
      trust: server.trust,
      receivedAt: options.now ?? new Date().toISOString(),
    };
    const sanitized = sanitizeMcpOutput(
      raw,
      description,
      provenance,
      Math.min(options.maxResultChars, server.maxResultChars)
    );
    if (!sanitized.ok) {
      const tooLarge = sanitized.issues.some((entry) =>
        entry.message.indexOf("exceeds") >= 0
      );
      throw new McpCallError(
        tooLarge ? "OUTPUT_TOO_LARGE" : "RESULT_VALIDATION_FAILED",
        sanitized.issues.map((entry) => entry.message).join("; ")
      );
    }
    return { data: sanitized.data, provenance: sanitized.provenance };
  };
}

export interface McpRegistration {
  definition: ToolDefinition;
  handler: ToolHandler;
}

/**
 * Builds the registry-ready definition + handler pair for a discovered
 * MCP tool. Trust and caps are taken from the server record — never from
 * the remote description — so a server cannot widen its own authority.
 */
export function registerMcpTool(
  server: McpServerDefinition,
  description: McpToolDescription,
  adapter: McpAdapter,
  now?: string
): { ok: true; registration: McpRegistration } | { ok: false; issues: ValidationIssue[] } {
  const issues = validateMcpToolDescription(description, "tool");
  if (issues.length > 0) return { ok: false, issues };
  if (
    server.allowedTools !== undefined &&
    !server.allowedTools.includes(description.name)
  ) {
    return {
      ok: false,
      issues: [issue("tool", `tool "${description.name}" is not in the server allowlist`)],
    };
  }
  const stamp = now ?? new Date().toISOString();
  // The handler returns a {data, provenance} envelope (sanitized inner
  // data plus its origin), so the registered output schema describes the
  // envelope. Inner-data conformance is enforced by sanitizeMcpOutput.
  const envelopeSchema = {
    fields: [
      { name: "data", type: "object" as const, required: true },
      { name: "provenance", type: "object" as const, required: true },
    ],
  };
  const definition: ToolDefinition = {
    id: mcpToolId(server.serverId, description.name),
    version: 1,
    name: description.title ?? description.name,
    description: description.description,
    inputSchema: description.inputSchema,
    outputSchema: envelopeSchema,
    permissions: description.permissions.slice(),
    risk: description.risk === "low" ? "medium" : description.risk,
    constraints: {
      timeoutMs: Math.min(M6_LIMITS.MAX_TOOL_TIMEOUT_MS, server.maxTimeoutMs),
      maxResultChars: Math.min(M6_LIMITS.MAX_TOOL_RESULT_CHARS, server.maxResultChars),
      allowNetwork: true,
      allowFilesystem: false,
      destructive: false,
    },
    enabled: server.enabled,
    provider: { kind: "mcp", serverId: server.serverId },
    trust: server.trust === "builtin" ? "community" : server.trust,
    onlineRequired: description.onlineRequired,
    metadata: { mcpServer: server.serverId, mcpTool: description.name },
    createdAt: stamp,
    updatedAt: stamp,
  };
  const definitionIssues = validateToolDefinition(definition);
  if (definitionIssues.length > 0) return { ok: false, issues: definitionIssues };
  const handler = createMcpToolHandler(adapter, description.name, description, server, {
    timeoutMs: definition.constraints.timeoutMs,
    maxResultChars: definition.constraints.maxResultChars,
    now: stamp,
  });
  return { ok: true, registration: { definition, handler } };
}
