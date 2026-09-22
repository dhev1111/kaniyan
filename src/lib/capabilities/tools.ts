/**
 * M6 – Tool definition validation and schema validation.
 * Total functions returning ValidationIssue[]; never throws for domain input.
 * Reuses the M5 ValidationIssue shape ({path, message}).
 */

import { M6_LIMITS } from "./limits";
import type {
  FieldSchema,
  StructSchema,
  ToolDefinition,
  ValidationIssue,
} from "./types";

const TOOL_ID_PATTERN = /^[a-z0-9][a-z0-9._:-]*$/;

const RISKS = ["low", "medium", "high", "critical"] as const;

const TRUSTS = ["builtin", "internal", "configured", "community"] as const;

function issue(path: string, message: string): ValidationIssue {
  return { path, message };
}

function checkId(issues: ValidationIssue[], id: unknown, path: string): void {
  if (typeof id !== "string" || id.trim() === "") {
    issues.push(issue(path, `${path} must be a non-empty string`));
    return;
  }
  if (id.length > M6_LIMITS.MAX_ID_CHARS) {
    issues.push(issue(path, `${path} exceeds the length bound`));
  }
  if (id.includes("*")) {
    issues.push(issue(path, `${path} must not contain wildcards`));
  }
  if (!TOOL_ID_PATTERN.test(id)) {
    issues.push(issue(path, `${path} contains invalid characters`));
  }
}

function checkVersion(issues: ValidationIssue[], version: unknown, path: string): void {
  if (!Number.isInteger(version) || (version as number) < 1) {
    issues.push(issue(path, `${path} must be an integer >= 1`));
  }
}

function checkMetadata(
  issues: ValidationIssue[],
  metadata: unknown,
  path: string
): void {
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) {
    issues.push(issue(path, `${path} must be an object of string values`));
    return;
  }
  const entries = Object.entries(metadata as Record<string, unknown>);
  if (entries.length > M6_LIMITS.MAX_METADATA_KEYS) {
    issues.push(issue(path, `${path} exceeds the key count bound`));
  }
  for (const [key, value] of entries) {
    if (key.length > M6_LIMITS.MAX_METADATA_KEY_CHARS) {
      issues.push(issue(`${path}.${key}`, "metadata key exceeds the length bound"));
    }
    if (typeof value !== "string" || value.length > M6_LIMITS.MAX_METADATA_VALUE_CHARS) {
      issues.push(
        issue(`${path}.${key}`, "metadata value must be a string within the length bound")
      );
    }
  }
}

function checkPermissions(
  issues: ValidationIssue[],
  permissions: unknown,
  path: string
): void {
  if (!Array.isArray(permissions)) {
    issues.push(issue(path, `${path} must be an array`));
    return;
  }
  if (permissions.length > M6_LIMITS.MAX_PERMISSIONS_PER_TOOL) {
    issues.push(issue(path, `${path} exceeds the permission count bound`));
  }
  for (let index = 0; index < permissions.length; index++) {
    const permission = permissions[index];
    if (typeof permission !== "string" || permission.indexOf(":") <= 0) {
      issues.push(
        issue(`${path}[${index}]`, "permission must be a <domain>:<verb> atom")
      );
    }
  }
}

export function validateStructSchema(
  schema: unknown,
  path: string
): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  if (!schema || typeof schema !== "object" || Array.isArray(schema)) {
    return [issue(path, `${path} must be a schema object`)];
  }
  const candidate = schema as Partial<StructSchema>;
  if (!Array.isArray(candidate.fields)) {
    return [issue(`${path}.fields`, `${path}.fields must be an array`)];
  }
  if (candidate.fields.length > M6_LIMITS.MAX_SCHEMA_FIELDS) {
    issues.push(issue(`${path}.fields`, `${path}.fields exceeds the field count bound`));
  }
  const seen = new Set<string>();
  candidate.fields.forEach((field, index) => {
    const fieldPath = `${path}.fields[${index}]`;
    if (!field || typeof field !== "object") {
      issues.push(issue(fieldPath, "field must be an object"));
      return;
    }
    if (typeof field.name !== "string" || field.name.trim() === "") {
      issues.push(issue(`${fieldPath}.name`, "field name must be a non-empty string"));
    } else if (seen.has(field.name)) {
      issues.push(issue(`${fieldPath}.name`, `duplicate field name: ${field.name}`));
    } else {
      seen.add(field.name);
    }
    if (!["string", "number", "boolean", "object", "array"].includes(field.type)) {
      issues.push(issue(`${fieldPath}.type`, `unknown field type: ${String(field.type)}`));
    }
    if (typeof field.required !== "boolean") {
      issues.push(issue(`${fieldPath}.required`, "field required must be a boolean"));
    }
    if (field.maxChars !== undefined && (!Number.isInteger(field.maxChars) || field.maxChars < 1)) {
      issues.push(issue(`${fieldPath}.maxChars`, "maxChars must be an integer >= 1"));
    }
    if (field.min !== undefined && typeof field.min !== "number") {
      issues.push(issue(`${fieldPath}.min`, "min must be a number"));
    }
    if (field.max !== undefined && typeof field.max !== "number") {
      issues.push(issue(`${fieldPath}.max`, "max must be a number"));
    }
  });
  if (candidate.allowUnknown !== undefined && typeof candidate.allowUnknown !== "boolean") {
    issues.push(issue(`${path}.allowUnknown`, "allowUnknown must be a boolean"));
  }
  return issues;
}

export function validateToolDefinition(def: unknown): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  if (!def || typeof def !== "object" || Array.isArray(def)) {
    return [issue("tool", "tool definition must be an object")];
  }
  const candidate = def as Partial<ToolDefinition>;
  checkId(issues, candidate.id, "id");
  checkVersion(issues, candidate.version, "version");
  if (typeof candidate.name !== "string" || candidate.name.trim() === "") {
    issues.push(issue("name", "name must be a non-empty string"));
  } else if (candidate.name.length > M6_LIMITS.MAX_NAME_CHARS) {
    issues.push(issue("name", "name exceeds the length bound"));
  }
  if (typeof candidate.description !== "string" || candidate.description.trim() === "") {
    issues.push(issue("description", "description must be a non-empty string"));
  } else if (candidate.description.length > M6_LIMITS.MAX_DESCRIPTION_CHARS) {
    issues.push(issue("description", "description exceeds the length bound"));
  }
  issues.push(...validateStructSchema(candidate.inputSchema, "inputSchema"));
  issues.push(...validateStructSchema(candidate.outputSchema, "outputSchema"));
  checkPermissions(issues, candidate.permissions, "permissions");
  if (!(RISKS as readonly string[]).includes(candidate.risk ?? "")) {
    issues.push(issue("risk", `unknown risk level: ${String(candidate.risk)}`));
  }
  const constraints = candidate.constraints;
  if (!constraints || typeof constraints !== "object") {
    issues.push(issue("constraints", "constraints must be an object"));
  } else {
    if (
      !Number.isInteger(constraints.timeoutMs) ||
      constraints.timeoutMs < M6_LIMITS.MIN_TOOL_TIMEOUT_MS ||
      constraints.timeoutMs > M6_LIMITS.MAX_TOOL_TIMEOUT_MS
    ) {
      issues.push(
        issue(
          "constraints.timeoutMs",
          `timeoutMs must be within ${M6_LIMITS.MIN_TOOL_TIMEOUT_MS}..${M6_LIMITS.MAX_TOOL_TIMEOUT_MS}`
        )
      );
    }
    if (
      !Number.isInteger(constraints.maxResultChars) ||
      constraints.maxResultChars < 1 ||
      constraints.maxResultChars > M6_LIMITS.MAX_TOOL_RESULT_CHARS
    ) {
      issues.push(
        issue("constraints.maxResultChars", "maxResultChars must be within 1..MAX_TOOL_RESULT_CHARS")
      );
    }
    for (const flag of ["allowNetwork", "allowFilesystem", "destructive"] as const) {
      if (typeof constraints[flag] !== "boolean") {
        issues.push(issue(`constraints.${flag}`, `${flag} must be a boolean`));
      }
    }
  }
  if (typeof candidate.enabled !== "boolean") {
    issues.push(issue("enabled", "enabled must be a boolean"));
  }
  const provider = candidate.provider;
  if (!provider || typeof provider !== "object") {
    issues.push(issue("provider", "provider must be an object"));
  } else if (provider.kind === "builtin") {
    if ((provider as { serverId?: unknown }).serverId !== undefined) {
      issues.push(issue("provider.serverId", "builtin provider must not carry a serverId"));
    }
  } else if (provider.kind === "mcp") {
    const serverId = (provider as { serverId?: unknown }).serverId;
    if (typeof serverId !== "string" || serverId.trim() === "") {
      issues.push(issue("provider.serverId", "mcp provider requires a serverId"));
    }
  } else {
    issues.push(issue("provider.kind", `unknown provider kind: ${String((provider as { kind?: unknown }).kind)}`));
  }
  if (!(TRUSTS as readonly string[]).includes(candidate.trust ?? "")) {
    issues.push(issue("trust", `unknown trust class: ${String(candidate.trust)}`));
  }
  if (provider && (provider as { kind?: string }).kind === "builtin" && candidate.trust !== "builtin") {
    issues.push(issue("trust", "builtin tools must carry builtin trust"));
  }
  if (typeof candidate.onlineRequired !== "boolean") {
    issues.push(issue("onlineRequired", "onlineRequired must be a boolean"));
  }
  checkMetadata(issues, candidate.metadata, "metadata");
  for (const stamp of ["createdAt", "updatedAt"] as const) {
    if (typeof candidate[stamp] !== "string" || candidate[stamp].trim() === "") {
      issues.push(issue(stamp, `${stamp} must be a non-empty ISO timestamp string`));
    }
  }
  return issues;
}

function checkValueType(value: unknown, type: FieldSchema["type"]): boolean {
  if (type === "string") return typeof value === "string";
  if (type === "number") return typeof value === "number" && Number.isFinite(value);
  if (type === "boolean") return typeof value === "boolean";
  if (type === "array") return Array.isArray(value);
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/**
 * Validates a value against a StructSchema. Used for tool inputs (before
 * execution) and tool outputs (after execution, before sanitization).
 */
export function validateValueAgainstSchema(
  schema: StructSchema,
  value: unknown,
  path: string
): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return [issue(path, `${path} must be an object`)];
  }
  const record = value as Record<string, unknown>;
  for (const field of schema.fields) {
    const fieldValue = record[field.name];
    const fieldPath = `${path}.${field.name}`;
    if (fieldValue === undefined) {
      if (field.required) {
        issues.push(issue(fieldPath, `${field.name} is required`));
      }
      continue;
    }
    if (!checkValueType(fieldValue, field.type)) {
      issues.push(issue(fieldPath, `${field.name} must be of type ${field.type}`));
      continue;
    }
    if (field.type === "string" && typeof fieldValue === "string") {
      if (field.required && fieldValue.trim() === "") {
        issues.push(issue(fieldPath, `${field.name} must be a non-empty string`));
      }
      const cap = field.maxChars ?? M6_LIMITS.MAX_SCHEMA_STRING_CHARS;
      if (fieldValue.length > cap) {
        issues.push(issue(fieldPath, `${field.name} exceeds ${cap} characters`));
      }
    }
    if (field.type === "number" && typeof fieldValue === "number") {
      if (field.min !== undefined && fieldValue < field.min) {
        issues.push(issue(fieldPath, `${field.name} is below minimum ${field.min}`));
      }
      if (field.max !== undefined && fieldValue > field.max) {
        issues.push(issue(fieldPath, `${field.name} is above maximum ${field.max}`));
      }
    }
  }
  if (!schema.allowUnknown) {
    const known = new Set(schema.fields.map((field) => field.name));
    for (const key of Object.keys(record)) {
      if (!known.has(key)) {
        issues.push(issue(`${path}.${key}`, `unknown field: ${key}`));
      }
    }
  }
  return issues;
}
