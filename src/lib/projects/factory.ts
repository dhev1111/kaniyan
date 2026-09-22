import { validateDAG } from "./validation";
import type { Task, ProjectState, TaskStatus, CancelResult } from "./types";
import type { Checkpoint } from "./types";

export interface FactoryPlan {
  readonly projectId: string;
  readonly taskDefinitions: Task[];
  readonly topologicalOrder: string[];
  readonly wiringMap: Map<string, string[]>;
  readonly createdAt: string;
}

export interface ProjectFactory {
  readonly projectId: string;
  readonly name: string;
  readonly status: ProjectState;
  readonly plan?: FactoryPlan;
}

export function resolvePlan(
  projectId: string,
  taskDefinitions: Task[]
): { plan: FactoryPlan; errors: string[] } {
  const dagResult = validateDAG(taskDefinitions);

  if (!dagResult.valid) {
    return { plan: { projectId, taskDefinitions: [], topologicalOrder: [], wiringMap: new Map(), createdAt: new Date().toISOString() }, errors: dagResult.errors };
  }

  const wiringMap = new Map<string, string[]>();
  for (const task of taskDefinitions) {
    if (task.dependencies.length > 0) {
      wiringMap.set(task.taskId, task.dependencies);
    }
  }

  const plan: FactoryPlan = {
    projectId,
    taskDefinitions,
    topologicalOrder: dagResult.topologicalOrder,
    wiringMap,
    createdAt: new Date().toISOString(),
  };

  return { plan, errors: [] };
}

export function validateProjectCreation(
  descriptor: unknown,
  taskDefinitions: Task[]
): { valid: boolean; errors: string[] } {
  const descriptorErrors = validateDescriptor(descriptor);
  const dagResult = validateDAG(taskDefinitions);
  const errors = [...descriptorErrors.errors, ...dagResult.errors];
  return { valid: errors.length === 0, errors };
}

function validateDescriptor(descriptor: unknown): { valid: boolean; errors: string[] } {
  const issues: string[] = [];
  if (!descriptor || typeof descriptor !== "object" || Array.isArray(descriptor)) {
    return { valid: false, errors: ["descriptor must be an object"] };
  }
  const desc = descriptor as Record<string, unknown>;
  if (!desc.projectId || typeof desc.projectId !== "string") {
    issues.push("projectId is required");
  }
  if (!desc.name || typeof desc.name !== "string") {
    issues.push("name is required");
  }
  return { valid: issues.length === 0, errors: issues };
}

export function cancelProject(
  projectId: string,
  tasks: Task[],
  createCheckpointFn: (projectId: string, projectVersion: string, taskStates: Map<string, TaskStatus>, completedTasks: string[], pendingTasks: string[], options: { actor: string; operationId: string; version: string }) => Checkpoint
): CancelResult {
  const cancelledTasks = tasks.filter((t) =>
    ["running", "queued", "pending"].includes(t.status)
  ).length;
  const blockedTasks = tasks.filter((t) =>
    t.status === "blocked"
  ).length;

  const taskStates = new Map<string, TaskStatus>();
  const completedTasks: string[] = [];
  const pendingTasks: string[] = [];

  for (const task of tasks) {
    taskStates.set(task.taskId, task.status);
    if (task.status === "completed") completedTasks.push(task.taskId);
    if (["pending", "queued"].includes(task.status)) pendingTasks.push(task.taskId);
  }

  const checkpoint = createCheckpointFn(
    projectId,
    "1.0.0",
    taskStates,
    completedTasks,
    pendingTasks,
    { actor: "system", operationId: `cancel-${projectId}`, version: "1.0.0" }
  );

  return {
    projectId,
    cancelledTasks,
    blockedTasks,
    checkpointCreated: checkpoint !== null,
  };
}
