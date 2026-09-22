import { resumeProject, identifyIncompleteTasks } from "@/lib/projects/recovery";
import { createCheckpoint } from "@/lib/projects/checkpoints";
import { baseTask } from "./fixtures";
import type { TaskStatus, Task } from "@/lib/projects/types";

describe("M7 – recovery", () => {
  it("resumes from valid checkpoint", () => {
    const taskStates = new Map<string, TaskStatus>([["task-1", "completed"], ["task-2", "pending"]]);
    const checkpoint = createCheckpoint(
      "project-1",
      "1.0.0",
      taskStates,
      ["task-1"],
      ["task-2"],
      { actor: "test", operationId: "op-1", version: "1.0.0" }
    );

    const taskMap = new Map<string, Task>([
      ["task-1", { ...baseTask(), taskId: "task-1", status: "completed" as TaskStatus }],
      ["task-2", { ...baseTask(), taskId: "task-2", status: "pending" as TaskStatus }],
    ]);

    const result = resumeProject(checkpoint, "1.0.0", new Map(), taskMap);
    expect(result.resumed).toBe(true);
    expect(result.incompleteTasks).toContain("task-2");
  });

  it("fails to resume with version mismatch", () => {
    const taskStates = new Map<string, TaskStatus>([["task-1", "completed"]]);
    const checkpoint = createCheckpoint(
      "project-1",
      "1.0.0",
      taskStates,
      ["task-1"],
      [],
      { actor: "test", operationId: "op-1", version: "1.0.0" }
    );

    const taskMap = new Map<string, Task>();
    const result = resumeProject(checkpoint, "2.0.0", new Map(), taskMap);
    expect(result.resumed).toBe(false);
    expect(result.errors.some((e) => e.includes("version"))).toBe(true);
  });

  it("identifies incomplete tasks correctly", () => {
    const taskStates = new Map<string, TaskStatus>([["task-1", "completed"], ["task-2", "pending"]]);
    const incomplete = identifyIncompleteTasks({
      checkpointId: "cp-1",
      projectId: "project-1",
      projectVersion: "1.0.0",
      taskStates,
      completedTasks: ["task-1"],
      pendingTasks: ["task-2"],
      recoverableExecutionState: null,
      artifactReferences: [],
      approvalReferences: [],
      capabilityVersions: new Map(),
      memoryReferences: [],
      timestamp: new Date().toISOString(),
      provenance: {
        operationId: "op-1",
        source: "project-factory",
        actor: "test",
        timestamp: new Date().toISOString(),
        projectId: "project-1",
        projectVersion: "1.0.0",
      },
      integrityHash: "abc",
      previousCheckpointId: null,
      version: "1.0.0",
    });
    expect(incomplete).toContain("task-2");
  });
});
