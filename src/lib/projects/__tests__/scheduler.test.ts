import { getReadyTasks } from "@/lib/projects/tasks";
import { baseTask } from "./fixtures";
import type { TaskStatus } from "@/lib/projects/types";

function makeTask(taskId: string, status: TaskStatus, dependencies: string[] = [], overrides: Record<string, unknown> = {}) {
  return {
    ...baseTask(),
    taskId,
    status,
    dependencies,
    createdAt: `2026-09-15T00:00:00.000Z`,
    ...overrides,
  };
}

describe("M7 – scheduler", () => {
  it("returns empty when project is not running", () => {
    const tasks = [makeTask("task-1", "pending")];
    const result = getReadyTasks(tasks, "draft");
    expect(result).toHaveLength(0);
  });

  it("returns ready tasks when all dependencies are completed", () => {
    const tasks = [
      makeTask("task-1", "completed"),
      makeTask("task-2", "pending", ["task-1"]),
    ];
    const result = getReadyTasks(tasks, "running");
    expect(result).toHaveLength(1);
    expect(result[0].taskId).toBe("task-2");
  });

  it("returns tasks without dependencies even when other tasks have incomplete deps", () => {
    const tasks = [
      makeTask("task-1", "pending"),
      makeTask("task-2", "pending", ["task-1"]),
    ];
    const result = getReadyTasks(tasks, "running");
    expect(result).toHaveLength(1);
    expect(result[0].taskId).toBe("task-1");
  });

  it("produces deterministic ordering by createdAt", () => {
    const tasks = [
      makeTask("task-b", "pending", [], { createdAt: "2026-09-15T00:00:01.000Z" }),
      makeTask("task-a", "pending", [], { createdAt: "2026-09-15T00:00:00.000Z" }),
    ];
    const result = getReadyTasks(tasks, "running");
    expect(result.length).toBe(2);
    expect(result[0].taskId).toBe("task-a");
    expect(result[1].taskId).toBe("task-b");
  });
});
