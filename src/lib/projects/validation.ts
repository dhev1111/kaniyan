import type { ValidationIssue, ValidationResult, DAGValidationResult } from "./types";
import { M7_LIMITS } from "./limits";

const PROJECT_ID_PATTERN = /^[a-z0-9][a-z0-9-]{2,126}[a-z0-9]$/;
const TASK_ID_PATTERN = /^[a-z0-9][a-z0-9-]{2,62}[a-z0-9]$/;
const SEMVER_PATTERN = /^\d+\.\d+\.\d+$/;

function issue(path: string, message: string): ValidationIssue {
  return { path, message };
}

export function validateProjectId(projectId: string): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  if (typeof projectId !== "string" || projectId.trim() === "") {
    issues.push(issue("projectId", "projectId must be a non-empty string"));
  } else if (projectId.length > M7_LIMITS.MAX_PROJECT_ID_LENGTH) {
    issues.push(issue("projectId", `projectId exceeds ${M7_LIMITS.MAX_PROJECT_ID_LENGTH} characters`));
  } else if (!PROJECT_ID_PATTERN.test(projectId)) {
    issues.push(issue("projectId", "projectId must match [a-z0-9][a-z0-9-]{2,126}[a-z0-9]"));
  }
  return issues;
}

export function validateProjectVersion(version: string): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  if (typeof version !== "string" || version.trim() === "") {
    issues.push(issue("projectVersion", "projectVersion must be a non-empty string"));
  } else if (version.length > M7_LIMITS.MAX_PROJECT_VERSION_LENGTH) {
    issues.push(issue("projectVersion", `projectVersion exceeds ${M7_LIMITS.MAX_PROJECT_VERSION_LENGTH} characters`));
  } else if (!SEMVER_PATTERN.test(version)) {
    issues.push(issue("projectVersion", "projectVersion must be semver: major.minor.patch"));
  }
  return issues;
}

export function validateName(name: string, maxLength: number, path: string): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  if (typeof name !== "string" || name.trim() === "") {
    issues.push(issue(path, `${path} must be a non-empty string`));
  } else if (name.length > maxLength) {
    issues.push(issue(path, `${path} exceeds ${maxLength} characters`));
  }
  return issues;
}

export function validateGoal(goal: string): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  if (typeof goal !== "string" || goal.trim() === "") {
    issues.push(issue("goal", "goal must be a non-empty string"));
  } else if (goal.length > M7_LIMITS.MAX_GOAL_LENGTH) {
    issues.push(issue("goal", `goal exceeds ${M7_LIMITS.MAX_GOAL_LENGTH} characters`));
  }
  return issues;
}

export function validateDescriptor(descriptor: unknown): ValidationResult {
  const issues: ValidationIssue[] = [];

  if (!descriptor || typeof descriptor !== "object" || Array.isArray(descriptor)) {
    return { valid: false, errors: ["descriptor must be an object"] };
  }

  const desc = descriptor as Record<string, unknown>;

  const idIssues = validateProjectId(desc.projectId as string);
  issues.push(...idIssues);

  const verIssues = validateProjectVersion(desc.projectVersion as string);
  issues.push(...verIssues);

  const nameIssues = validateName(desc.name as string, M7_LIMITS.MAX_PROJECT_NAME_LENGTH, "name");
  issues.push(...nameIssues);

  const goalIssues = validateGoal(desc.goal as string);
  issues.push(...goalIssues);

  const descIssues = validateName(desc.description as string, M7_LIMITS.MAX_DESCRIPTION_LENGTH, "description");
  issues.push(...descIssues);

  if (desc.fragments !== undefined) {
    if (!Array.isArray(desc.fragments)) {
      issues.push(issue("fragments", "fragments must be an array"));
    } else if (desc.fragments.length > M7_LIMITS.MAX_FRAGMENT_NAMES) {
      issues.push(issue("fragments", `fragments exceed ${M7_LIMITS.MAX_FRAGMENT_NAMES}`));
    }
  }

  if (desc.constraints !== undefined) {
    const constraints = desc.constraints as Record<string, unknown>;
    if (constraints.requiredCapabilities !== undefined && Array.isArray(constraints.requiredCapabilities)) {
      if (constraints.forbiddenCapabilities !== undefined && Array.isArray(constraints.forbiddenCapabilities)) {
        const overlap = (constraints.requiredCapabilities as string[]).filter(
          (c: string) => (constraints.forbiddenCapabilities as string[]).includes(c)
        );
        if (overlap.length > 0) {
          issues.push(issue("constraints", `capability overlap between required and forbidden: ${overlap.join(", ")}`));
        }
      }
    }
  }

  return { valid: issues.length === 0, errors: issues.map((i) => `${i.path}: ${i.message}`) };
}

export function validateDAG(tasks: import("./types").Task[]): DAGValidationResult {
  const errors: string[] = [];
  const taskIds = new Set(tasks.map((t) => t.taskId));

  if (tasks.length > M7_LIMITS.MAX_TASKS_PER_PROJECT) {
    errors.push(`Task count exceeds ${M7_LIMITS.MAX_TASKS_PER_PROJECT}`);
    return { valid: false, errors, topologicalOrder: [] };
  }

  for (const task of tasks) {
    if (task.dependencies.includes(task.taskId)) {
      errors.push(`Task ${task.taskId}: self-dependency detected`);
    }
  }

  for (const task of tasks) {
    for (const dep of task.dependencies) {
      if (!taskIds.has(dep)) {
        errors.push(`Task ${task.taskId}: missing dependency ${dep}`);
      }
    }
  }

  for (const task of tasks) {
    const seen = new Set<string>();
    for (const dep of task.dependencies) {
      if (seen.has(dep)) {
        errors.push(`Task ${task.taskId}: duplicate dependency ${dep}`);
      }
      seen.add(dep);
    }
  }

  const inDegree = new Map<string, number>();
  const adjacency = new Map<string, string[]>();

  for (const task of tasks) {
    if (!inDegree.has(task.taskId)) inDegree.set(task.taskId, 0);
    for (const dep of task.dependencies) {
      if (!adjacency.has(dep)) adjacency.set(dep, []);
      adjacency.get(dep)!.push(task.taskId);
      inDegree.set(task.taskId, (inDegree.get(task.taskId) ?? 0) + 1);
    }
  }

  const queue: string[] = [];
  for (const [id, degree] of inDegree) {
    if (degree === 0) queue.push(id);
  }
  queue.sort();

  const order: string[] = [];
  while (queue.length > 0) {
    const current = queue.shift()!;
    order.push(current);
    const neighbors = adjacency.get(current) ?? [];
    neighbors.sort();
    for (const neighbor of neighbors) {
      const newDegree = (inDegree.get(neighbor) ?? 0) - 1;
      inDegree.set(neighbor, newDegree);
      if (newDegree === 0) queue.push(neighbor);
    }
    queue.sort();
  }

  if (order.length !== taskIds.size) {
    errors.push("Cycle detected in task DAG");
    return { valid: false, errors, topologicalOrder: [] };
  }

  const depth = computeDependencyDepth(tasks);
  if (depth > M7_LIMITS.MAX_DEPENDENCY_DEPTH) {
    errors.push(`Dependency depth ${depth} exceeds ${M7_LIMITS.MAX_DEPENDENCY_DEPTH}`);
    return { valid: false, errors, topologicalOrder: [] };
  }

  return { valid: errors.length === 0, errors, topologicalOrder: order };
}

export function computeDependencyDepth(tasks: import("./types").Task[]): number {
  const memo = new Map<string, number>();

  function depth(taskId: string): number {
    if (memo.has(taskId)) return memo.get(taskId)!;
    const task = tasks.find((t) => t.taskId === taskId);
    if (!task || task.dependencies.length === 0) {
      memo.set(taskId, 0);
      return 0;
    }
    const d = Math.max(...task.dependencies.map((dep) => depth(dep))) + 1;
    memo.set(taskId, d);
    return d;
  }

  let maxDepth = 0;
  for (const task of tasks) {
    maxDepth = Math.max(maxDepth, depth(task.taskId));
  }
  return maxDepth;
}

export function validateTask(task: import("./types").Task): ValidationIssue[] {
  const issues: ValidationIssue[] = [];

  const idIssues = validateTaskId(task.taskId);
  issues.push(...idIssues);

  const nameIssues = validateName(task.title, M7_LIMITS.MAX_TASK_TITLE_LENGTH, "title");
  issues.push(...nameIssues);

  const descIssues = validateName(task.description, M7_LIMITS.MAX_TASK_DESCRIPTION_LENGTH, "description");
  issues.push(...descIssues);

  if (task.timeout > M7_LIMITS.MAX_EXECUTION_TIME) {
    issues.push(issue("timeout", `timeout exceeds ${M7_LIMITS.MAX_EXECUTION_TIME}ms`));
  }

  if (task.resourceLimits.maxRetries > M7_LIMITS.MAX_RETRIES) {
    issues.push(issue("resourceLimits.maxRetries", `maxRetries exceeds ${M7_LIMITS.MAX_RETRIES}`));
  }

  if (task.dependencies.length > M7_LIMITS.MAX_TASKS_PER_PROJECT) {
    issues.push(issue("dependencies", `dependency count exceeds limit`));
  }

  return issues;
}

export function validateTaskId(taskId: string): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  if (typeof taskId !== "string" || taskId.trim() === "") {
    issues.push(issue("taskId", "taskId must be a non-empty string"));
  } else if (taskId.length > M7_LIMITS.MAX_PROJECT_ID_LENGTH) {
    issues.push(issue("taskId", `taskId exceeds ${M7_LIMITS.MAX_PROJECT_ID_LENGTH} characters`));
  } else if (!TASK_ID_PATTERN.test(taskId)) {
    issues.push(issue("taskId", "taskId must match [a-z0-9][a-z0-9-]{2,62}[a-z0-9]"));
  }
  return issues;
}

export interface ProjectCapabilityValidation {
  valid: boolean;
  errors: string[];
}
