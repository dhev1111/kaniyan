import { validateTask } from "@/lib/projects/validation";
import { baseTask } from "./fixtures";
import { evaluateTaskReadiness } from "@/lib/projects/scheduler";

describe("M7 – task validation", () => {
  it("accepts a valid task", () => {
    const result = validateTask(baseTask());
    expect(result.length).toBe(0);
  });

  it("rejects empty taskId", () => {
    const result = validateTask({ ...baseTask(), taskId: "" });
    expect(result.some((i) => i.path === "taskId")).toBe(true);
  });

  it("rejects task exceeding timeout limit", () => {
    const result = validateTask({ ...baseTask(), timeout: 400000 });
    expect(result.some((i) => i.path === "timeout")).toBe(true);
  });
});

describe("M7 – task readiness", () => {
  it("returns ready when all conditions met", () => {
    const depMap = new Map([["dep-1", "completed"]]);
    const result = evaluateTaskReadiness("pending", depMap, true, true, true, true, "running");
    expect(result.ready).toBe(true);
  });

  it("returns not ready when dependency incomplete", () => {
    const depMap = new Map([["dep-1", "pending"]]);
    const result = evaluateTaskReadiness("pending", depMap, true, true, true, true, "running");
    expect(result.ready).toBe(false);
  });

  it("returns not ready when project not running", () => {
    const depMap = new Map();
    const result = evaluateTaskReadiness("pending", depMap, true, true, true, true, "draft");
    expect(result.ready).toBe(false);
  });
});
