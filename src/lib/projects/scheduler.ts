export interface TaskReadinessResult {
  readonly ready: boolean;
  readonly reasons: string[];
}

export function evaluateTaskReadiness(
  taskStatus: string,
  dependencyStatuses: Map<string, string>,
  capabilityAvailable: boolean,
  permissionPermitted: boolean,
  approvalValid: boolean,
  resourceAvailable: boolean,
  projectStatus: string
): TaskReadinessResult {
  const reasons: string[] = [];

  if (projectStatus !== "running") {
    reasons.push("project is not running");
  }

  if (!["pending", "queued", "retrying"].includes(taskStatus)) {
    reasons.push(`task status ${taskStatus} is not schedulable`);
  }

  for (const [depId, depStatus] of dependencyStatuses) {
    if (depStatus !== "completed") {
      reasons.push(`dependency ${depId} is ${depStatus}, not completed`);
    }
  }

  if (!capabilityAvailable) {
    reasons.push("required capability is not available");
  }

  if (!permissionPermitted) {
    reasons.push("permission does not permit execution");
  }

  if (!approvalValid) {
    reasons.push("required approval is not valid");
  }

  if (!resourceAvailable) {
    reasons.push("resource budget is not available");
  }

  return {
    ready: reasons.length === 0,
    reasons,
  };
}
