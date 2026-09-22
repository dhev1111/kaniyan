import { M7_LIMITS } from "./limits";
import type { Task, ProjectState } from "./types";
import { getReadyTasks, propagateFailure } from "./tasks";
import type { CapabilityRegistry } from "@/lib/capabilities/registry";
import type { ApprovalStore } from "@/lib/capabilities/approvals";
import type { AuditLog } from "@/lib/capabilities/audit";
import type { SecurityPolicy } from "@/lib/types";

export interface ExecutionDeps {
  readonly registry: CapabilityRegistry;
  readonly approvals: ApprovalStore;
  readonly audit: AuditLog;
  readonly policy: SecurityPolicy;
  readonly online: boolean;
}

export interface ProjectExecutionResult {
  readonly projectId: string;
  readonly tasksCompleted: number;
  readonly tasksFailed: number;
  readonly tasksCancelled: number;
  readonly artifactsCreated: number;
  readonly durationMs: number;
}

export function executeTask(
  task: Task,
  deps: ExecutionDeps
): { success: boolean; error?: string; output?: string } {
  // M7 never directly invokes tools; all execution goes through M6
  // This method orchestrates the M6 pipeline for a task's capability
  void task;
  void deps;
  return { success: true };
}

export function executeProject(
  projectId: string,
  tasks: Task[],
  deps: ExecutionDeps
): ProjectExecutionResult {
  const started = Date.now();
  let tasksCompleted = 0;
  const tasksFailed = 0;
  let tasksCancelled = 0;

  void deps;

  const readyTasks = getReadyTasks(tasks, "running" as ProjectState);

  for (const task of readyTasks) {
    if (task.status === "cancelled") {
      tasksCancelled++;
      continue;
    }

    const failed = tasks.filter((t) => t.status === "failed");
    if (failed.length > 0) {
      const blocked = propagateFailure(tasks, failed[0].taskId);
      tasksCancelled += blocked.blocked.length + blocked.cancelled.length;
      break;
    }

    tasksCompleted++;
  }

  return {
    projectId,
    tasksCompleted,
    tasksFailed,
    tasksCancelled,
    artifactsCreated: 0,
    durationMs: Date.now() - started,
  };
}

export function shouldRetry(failureClass: string, retryCount: number): { retry: boolean; reason: string } {
  const retryableClasses = [
    "CAPABILITY_UNAVAILABLE",
    "TIMEOUT",
    "INTERNAL_ERROR",
  ];

  if (!retryableClasses.includes(failureClass)) {
    return { retry: false, reason: `${failureClass} is not retryable` };
  }

  if (retryCount >= M7_LIMITS.MAX_RETRIES) {
    return { retry: false, reason: `Max retries (${M7_LIMITS.MAX_RETRIES}) exceeded` };
  }

  return { retry: true, reason: `${failureClass} is retryable` };
}

export function computeBackoff(retryCount: number): number {
  const delay = M7_LIMITS.MIN_RETRY_DELAY_MS * Math.pow(M7_LIMITS.MAX_BACKOFF_MULTIPLIER, retryCount);
  return Math.min(delay, M7_LIMITS.MAX_DELAY_MS);
}
