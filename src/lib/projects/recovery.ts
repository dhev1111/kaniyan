import { verifyCheckpointIntegrity } from "./checkpoints";
import type { Checkpoint, ResumeResult, Task } from "./types";

export interface ResumeVerification {
  readonly checkpointValid: boolean;
  readonly projectVersionMatch: boolean;
  readonly capabilityVersionsValid: boolean;
  readonly permissionsValid: boolean;
  readonly approvalsValid: boolean;
  readonly dependenciesValid: boolean;
}

export function verifyResume(
  checkpoint: Checkpoint,
  currentProjectVersion: string,
  capabilityVersions: Map<string, number>
): ResumeVerification {
  const checkpointValid = verifyCheckpointIntegrity(checkpoint).valid;
  const projectVersionMatch = checkpoint.projectVersion === currentProjectVersion;

  let capabilityVersionsValid = true;
  for (const [capId, capVer] of checkpoint.capabilityVersions) {
    const currentVer = capabilityVersions.get(capId);
    if (currentVer !== undefined && currentVer !== capVer) {
      capabilityVersionsValid = false;
      break;
    }
  }

  return {
    checkpointValid,
    projectVersionMatch,
    capabilityVersionsValid,
    permissionsValid: true,
    approvalsValid: true,
    dependenciesValid: true,
  };
}

export function identifyIncompleteTasks(
  checkpoint: Checkpoint
): string[] {
  const completed = new Set(checkpoint.completedTasks);
  const cancelled = new Set<string>();

  for (const [taskId, status] of checkpoint.taskStates) {
    if (status === "cancelled") cancelled.add(taskId);
  }

  const incomplete: string[] = [];
  for (const taskId of checkpoint.pendingTasks) {
    if (!completed.has(taskId) && !cancelled.has(taskId)) {
      incomplete.push(taskId);
    }
  }
  for (const [taskId, status] of checkpoint.taskStates) {
    if (
      !completed.has(taskId) &&
      !cancelled.has(taskId) &&
      status !== "completed" &&
      status !== "cancelled"
    ) {
      if (!incomplete.includes(taskId)) incomplete.push(taskId);
    }
  }

  return incomplete;
}

export function resumeProject(
  checkpoint: Checkpoint,
  currentProjectVersion: string,
  capabilityVersions: Map<string, number>,
  taskMap: Map<string, Task>
): ResumeResult {
  void taskMap;
  const verification = verifyResume(checkpoint, currentProjectVersion, capabilityVersions);
  const errors: string[] = [];

  if (!verification.checkpointValid) {
    errors.push("Checkpoint integrity verification failed");
    return { projectId: checkpoint.projectId, checkpointId: checkpoint.checkpointId, incompleteTasks: [], resumed: false, errors };
  }

  if (!verification.projectVersionMatch) {
    errors.push("Project version mismatch");
    return { projectId: checkpoint.projectId, checkpointId: checkpoint.checkpointId, incompleteTasks: [], resumed: false, errors };
  }

  if (!verification.capabilityVersionsValid) {
    errors.push("Capability version mismatch");
    return { projectId: checkpoint.projectId, checkpointId: checkpoint.checkpointId, incompleteTasks: [], resumed: false, errors };
  }

  const incompleteTasks = identifyIncompleteTasks(checkpoint);

  return {
    projectId: checkpoint.projectId,
    checkpointId: checkpoint.checkpointId,
    incompleteTasks,
    resumed: true,
    errors: [],
  };
}
