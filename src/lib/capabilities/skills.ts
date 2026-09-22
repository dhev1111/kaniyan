/**
 * M6 – Skill definition validation and closed-world composition.
 * Total functions; composition resolves against a caller-supplied lookup
 * so this module never touches registry state directly.
 */

import { M6_LIMITS } from "./limits";
import { validateStructSchema } from "./tools";
import type {
  SkillClosure,
  SkillDefinition,
  ToolDefinition,
  ValidationIssue,
} from "./types";

const RISKS = ["low", "medium", "high", "critical"] as const;

function issue(path: string, message: string): ValidationIssue {
  return { path, message };
}

export function validateSkillDefinition(def: unknown): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  if (!def || typeof def !== "object" || Array.isArray(def)) {
    return [issue("skill", "skill definition must be an object")];
  }
  const candidate = def as Partial<SkillDefinition>;
  if (typeof candidate.id !== "string" || candidate.id.trim() === "") {
    issues.push(issue("id", "id must be a non-empty string"));
  } else {
    if (candidate.id.length > M6_LIMITS.MAX_ID_CHARS) {
      issues.push(issue("id", "id exceeds the length bound"));
    }
    if (candidate.id.includes("*")) {
      issues.push(issue("id", "id must not contain wildcards"));
    }
  }
  if (!Number.isInteger(candidate.version) || (candidate.version as number) < 1) {
    issues.push(issue("version", "version must be an integer >= 1"));
  }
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
  if (!Array.isArray(candidate.capabilities)) {
    issues.push(issue("capabilities", "capabilities must be an array"));
  }
  if (!Array.isArray(candidate.requiredTools)) {
    issues.push(issue("requiredTools", "requiredTools must be an array"));
  } else {
    if (candidate.requiredTools.length > M6_LIMITS.MAX_TOOLS_PER_SKILL) {
      issues.push(issue("requiredTools", "requiredTools exceeds the tool count bound"));
    }
    candidate.requiredTools.forEach((toolId, index) => {
      if (typeof toolId !== "string" || toolId.trim() === "" || toolId.includes("*")) {
        issues.push(issue(`requiredTools[${index}]`, "tool reference must be an explicit id"));
      }
    });
  }
  if (!Array.isArray(candidate.requiredPermissions)) {
    issues.push(issue("requiredPermissions", "requiredPermissions must be an array"));
  } else {
    candidate.requiredPermissions.forEach((permission, index) => {
      if (typeof permission !== "string" || permission.indexOf(":") <= 0) {
        issues.push(
          issue(`requiredPermissions[${index}]`, "permission must be a <domain>:<verb> atom")
        );
      }
    });
  }
  if (candidate.includes !== undefined) {
    if (!Array.isArray(candidate.includes)) {
      issues.push(issue("includes", "includes must be an array"));
    } else {
      if (candidate.includes.length > M6_LIMITS.MAX_INCLUDES_PER_SKILL) {
        issues.push(issue("includes", "includes exceeds the sub-skill count bound"));
      }
      candidate.includes.forEach((subId, index) => {
        if (typeof subId !== "string" || subId.trim() === "" || subId.includes("*")) {
          issues.push(issue(`includes[${index}]`, "sub-skill reference must be an explicit id"));
        }
      });
    }
  }
  issues.push(...validateStructSchema(candidate.inputSchema, "inputSchema"));
  issues.push(...validateStructSchema(candidate.outputSchema, "outputSchema"));
  const policy = candidate.executionPolicy;
  if (!policy || typeof policy !== "object") {
    issues.push(issue("executionPolicy", "executionPolicy must be an object"));
  } else {
    if (
      !Number.isInteger(policy.timeoutMs) ||
      policy.timeoutMs < M6_LIMITS.MIN_TOOL_TIMEOUT_MS ||
      policy.timeoutMs > M6_LIMITS.MAX_TOOL_TIMEOUT_MS
    ) {
      issues.push(issue("executionPolicy.timeoutMs", "timeoutMs is outside the allowed range"));
    }
    if (
      !Number.isInteger(policy.maxResultChars) ||
      policy.maxResultChars < 1 ||
      policy.maxResultChars > M6_LIMITS.MAX_TOOL_RESULT_CHARS
    ) {
      issues.push(issue("executionPolicy.maxResultChars", "maxResultChars is outside the allowed range"));
    }
    if (policy.retries !== 0) {
      issues.push(issue("executionPolicy.retries", "M6 skills must declare retries: 0"));
    }
    if (
      policy.approvalOverride !== undefined &&
      policy.approvalOverride !== "always-ask"
    ) {
      issues.push(issue("executionPolicy.approvalOverride", 'approvalOverride may only be "always-ask"'));
    }
  }
  if (!(RISKS as readonly string[]).includes(candidate.risk ?? "")) {
    issues.push(issue("risk", `unknown risk level: ${String(candidate.risk)}`));
  }
  if (typeof candidate.enabled !== "boolean") {
    issues.push(issue("enabled", "enabled must be a boolean"));
  }
  if (!candidate.metadata || typeof candidate.metadata !== "object" || Array.isArray(candidate.metadata)) {
    issues.push(issue("metadata", "metadata must be an object of string values"));
  }
  return issues;
}

export type SkillLookup = {
  getSkill: (id: string) => SkillDefinition | undefined;
  getTool: (id: string) => ToolDefinition | undefined;
};

export type ClosureResult =
  | { ok: true; closure: SkillClosure }
  | { ok: false; issues: ValidationIssue[] };

/**
 * Resolves the transitive tool/permission closure of a skill.
 * Closed-world: every referenced skill and tool must resolve to a
 * registered, enabled definition. Enforces depth cap and cycle rejection.
 * Declared limits may only tighten (<= min of components).
 */
export function resolveSkillClosure(
  skill: SkillDefinition,
  lookup: SkillLookup
): ClosureResult {
  const issues: ValidationIssue[] = [];
  const tools = new Set<string>();
  const permissions = new Set<string>();
  let timeoutMs = skill.executionPolicy.timeoutMs;
  let maxResultChars = skill.executionPolicy.maxResultChars;
  let maxDepth = 1;

  const visiting = new Set<string>();

  function visitSkill(current: SkillDefinition, depth: number): boolean {
    if (depth > M6_LIMITS.MAX_SKILL_COMPOSITION_DEPTH) {
      issues.push(
        issue("includes", `composition depth ${depth} exceeds ${M6_LIMITS.MAX_SKILL_COMPOSITION_DEPTH}`)
      );
      return false;
    }
    if (visiting.has(current.id)) {
      issues.push(issue("includes", `composition cycle detected at skill "${current.id}"`));
      return false;
    }
    if (!current.enabled) {
      issues.push(issue("includes", `sub-skill "${current.id}" is disabled`));
      return false;
    }
    visiting.add(current.id);
    maxDepth = Math.max(maxDepth, depth);
    timeoutMs = Math.min(timeoutMs, current.executionPolicy.timeoutMs);
    maxResultChars = Math.min(maxResultChars, current.executionPolicy.maxResultChars);
    for (const permission of current.requiredPermissions) {
      permissions.add(permission);
    }
    for (const toolId of current.requiredTools) {
      const tool = lookup.getTool(toolId);
      if (!tool) {
        issues.push(issue("requiredTools", `unknown tool: ${toolId}`));
        continue;
      }
      if (!tool.enabled) {
        issues.push(issue("requiredTools", `tool "${toolId}" is disabled`));
        continue;
      }
      tools.add(toolId);
      for (const permission of tool.permissions) {
        permissions.add(permission);
      }
      timeoutMs = Math.min(timeoutMs, tool.constraints.timeoutMs);
      maxResultChars = Math.min(maxResultChars, tool.constraints.maxResultChars);
    }
    for (const subId of current.includes ?? []) {
      const sub = lookup.getSkill(subId);
      if (!sub) {
        issues.push(issue("includes", `unknown sub-skill: ${subId}`));
        continue;
      }
      if (!visitSkill(sub, depth + 1)) return false;
    }
    visiting.delete(current.id);
    return true;
  }

  if (!visitSkill(skill, 1)) {
    return { ok: false, issues };
  }

  const declared = new Set(skill.requiredPermissions);
  for (const permission of permissions) {
    if (!declared.has(permission)) {
      issues.push(
        issue(
          "requiredPermissions",
          `composed permission "${permission}" is not declared by skill "${skill.id}"`
        )
      );
    }
  }
  if (skill.executionPolicy.timeoutMs > timeoutMs) {
    issues.push(
      issue("executionPolicy.timeoutMs", "skill timeout must not exceed its components' minimum")
    );
  }
  if (skill.executionPolicy.maxResultChars > maxResultChars) {
    issues.push(
      issue(
        "executionPolicy.maxResultChars",
        "skill result cap must not exceed its components' minimum"
      )
    );
  }
  if (issues.length > 0) return { ok: false, issues };
  return {
    ok: true,
    closure: {
      skillId: skill.id,
      skillVersion: skill.version,
      tools: [...tools].sort(),
      permissions: [...permissions].sort(),
      timeoutMs,
      maxResultChars,
      depth: maxDepth,
    },
  };
}

/**
 * Skill-level approval hint for future (M8) skill runners.
 * M6 executes tools, not skills; this keeps the always-ask override
 * meaningful and testable without an execution path.
 */
export function requiresApprovalForSkill(skill: SkillDefinition): boolean {
  return (
    skill.executionPolicy.approvalOverride === "always-ask" ||
    skill.risk === "high" ||
    skill.risk === "critical"
  );
}
