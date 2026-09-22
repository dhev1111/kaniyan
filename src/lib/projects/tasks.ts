import type { Task, ProjectState } from "./types";

export function getReadyTasks(
  tasks: Task[],
  projectStatus: ProjectState,
  taskMap?: Map<string, Task>
): Task[] {
  if (projectStatus !== "running") return [];

  const map = taskMap ?? new Map(tasks.map((t) => [t.taskId, t]));

  return tasks
    .filter((t) => t.status === "pending" || t.status === "queued")
    .filter((t) =>
      t.dependencies.every((depId) => {
        const dep = map.get(depId);
        return dep && dep.status === "completed";
      })
    )
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

export function getBlockedTasks(
  tasks: Task[],
  failedTaskIds: Set<string>
): Task[] {
  const blocked: Task[] = [];
  for (const task of tasks) {
    if (task.status !== "pending" && task.status !== "queued") continue;
    if (task.dependencies.some((dep) => failedTaskIds.has(dep))) {
      blocked.push(task);
    }
  }
  return blocked.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

export function propagateFailure(
  tasks: Task[],
  failedTaskId: string
): { blocked: Task[]; cancelled: Task[] } {
  const failedSet = new Set<string>([failedTaskId]);
  void failedSet;
  const blocked: Task[] = [];
  const cancelled: Task[] = [];

  function findDependents(taskId: string): string[] {
    const deps: string[] = [];
    for (const task of tasks) {
      if (task.dependencies.includes(taskId)) {
        deps.push(task.taskId);
        deps.push(...findDependents(task.taskId));
      }
    }
    return deps;
  }

  const dependents = findDependents(failedTaskId);
  for (const depId of dependents) {
    const task = tasks.find((t) => t.taskId === depId);
    if (task && (task.status === "pending" || task.status === "queued")) {
      blocked.push(task);
    }
  }

  return { blocked, cancelled };
}
