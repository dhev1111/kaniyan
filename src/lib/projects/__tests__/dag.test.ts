import { validateDAG } from "@/lib/projects/validation";
import { baseTask } from "./fixtures";
import type { Task, TaskStatus } from "@/lib/projects/types";

function makeTask(taskId: string, dependencies: string[] = [], overrides: Record<string, unknown> = {}): Task {
  return {
    ...baseTask(),
    taskId,
    dependencies,
    status: "pending" as TaskStatus,
    provenance: { operationId: "op", source: "project-factory" as const, actor: "test", timestamp: "2026-09-15T00:00:00.000Z", descriptorHash: "abc" },
    ...overrides,
  };
}

describe("M7 – DAG validation", () => {
  it("accepts a valid empty DAG", () => {
    const result = validateDAG([]);
    expect(result.valid).toBe(true);
  });

  it("accepts a valid single task", () => {
    const result = validateDAG([makeTask("task-1")]);
    expect(result.valid).toBe(true);
    expect(result.topologicalOrder).toEqual(["task-1"]);
  });

  it("accepts a valid linear DAG", () => {
    const tasks = [makeTask("task-1"), makeTask("task-2", ["task-1"])];
    const result = validateDAG(tasks);
    expect(result.valid).toBe(true);
    expect(result.topologicalOrder).toEqual(["task-1", "task-2"]);
  });

  it("rejects self-dependency", () => {
    const tasks = [makeTask("task-1", ["task-1"])];
    const result = validateDAG(tasks);
    expect(result.valid).toBe(false);
    expect(result.errors.some((e) => e.includes("self-dependency"))).toBe(true);
  });

  it("rejects missing dependency", () => {
    const tasks = [makeTask("task-2", ["nonexistent"])];
    const result = validateDAG(tasks);
    expect(result.valid).toBe(false);
    expect(result.errors.some((e) => e.includes("missing dependency"))).toBe(true);
  });

  it("rejects duplicate dependency", () => {
    const tasks = [makeTask("task-2", ["task-1", "task-1"])];
    const result = validateDAG(tasks);
    expect(result.valid).toBe(false);
    expect(result.errors.some((e) => e.includes("duplicate dependency"))).toBe(true);
  });

  it("detects cycles", () => {
    const tasks = [makeTask("task-1", ["task-2"]), makeTask("task-2", ["task-1"])];
    const result = validateDAG(tasks);
    expect(result.valid).toBe(false);
    expect(result.errors.some((e) => e.includes("Cycle detected"))).toBe(true);
  });

  it("produces deterministic topological ordering", () => {
    const tasks = [
      makeTask("task-c", ["task-a"]),
      makeTask("task-a"),
      makeTask("task-b", ["task-a"]),
    ];
    const result1 = validateDAG(tasks);
    const result2 = validateDAG(tasks);
    expect(result1.topologicalOrder).toEqual(result2.topologicalOrder);
    expect(result1.topologicalOrder[0]).toBe("task-a");
  });

  it("rejects exceeding max tasks", () => {
    const tasks = Array.from({ length: 501 }, (_, i) => makeTask(`task-${i}`));
    const result = validateDAG(tasks);
    expect(result.valid).toBe(false);
  });

  it("rejects exceeding max dependency depth", () => {
    const tasks = Array.from({ length: 25 }, (_, i) => makeTask(`task-${i}`, i > 0 ? [`task-${i - 1}`] : []));
    const result = validateDAG(tasks);
    expect(result.valid).toBe(false);
  });
});
