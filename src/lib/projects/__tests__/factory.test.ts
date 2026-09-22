import { resolvePlan, validateProjectCreation, cancelProject } from "@/lib/projects/factory";
import { baseProject, baseTask } from "./fixtures";
import { createCheckpoint } from "@/lib/projects/checkpoints";

describe("M7 – factory", () => {
  it("resolves a valid plan", () => {
    const result = resolvePlan("project-1", [baseTask()]);
    expect(result.errors).toHaveLength(0);
    expect(result.plan.projectId).toBe("project-1");
    expect(result.plan.topologicalOrder).toEqual(["test-task-001"]);
  });

  it("returns errors for invalid plan", () => {
    const result = resolvePlan("project-1", [
      { ...baseTask(), taskId: "task-1", dependencies: ["nonexistent"] },
    ]);
    expect(result.errors.length).toBeGreaterThan(0);
  });

  it("validates project creation", () => {
    const result = validateProjectCreation(baseProject(), [baseTask()]);
    expect(result.valid).toBe(true);
  });

  it("validates project creation with invalid descriptor", () => {
    const result = validateProjectCreation({}, [baseTask()]);
    expect(result.valid).toBe(false);
  });

  it("cancels a project", () => {
    const tasks = [
      { ...baseTask(), taskId: "task-1", status: "running" as const },
      { ...baseTask(), taskId: "task-2", status: "pending" as const },
    ];
    const result = cancelProject("project-1", tasks, (projectId, projectVersion, taskStates, completedTasks, pendingTasks, options) =>
      createCheckpoint(projectId, projectVersion, taskStates, completedTasks, pendingTasks, options)
    );
    expect(result.cancelledTasks).toBeGreaterThanOrEqual(1);
    expect(result.checkpointCreated).toBe(true);
  });
});
