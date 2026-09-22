import { validateTaskId, validateProjectId, computeDependencyDepth } from "@/lib/projects/validation";
import type { Task } from "@/lib/projects/types";

describe("M7 – additional validation", () => {
  it("validates taskId format", () => {
    expect(validateTaskId("valid-task-1")).toHaveLength(0);
  });

  it("rejects invalid taskId", () => {
    const issues = validateTaskId("Invalid!");
    expect(issues.length).toBeGreaterThan(0);
  });

  it("validates projectId", () => {
    expect(validateProjectId("my-project")).toHaveLength(0);
  });

  it("rejects invalid projectId", () => {
    expect(validateProjectId("").length).toBeGreaterThan(0);
  });

  it("computes dependency depth", () => {
    const tasks: Task[] = [
      { taskId: "a", dependencies: [] },
      { taskId: "b", dependencies: ["a"] },
      { taskId: "c", dependencies: ["b"] },
    ] as Task[];
    const depth = computeDependencyDepth(tasks);
    expect(depth).toBe(2);
  });
});
