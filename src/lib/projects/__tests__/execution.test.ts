import { executeProject, shouldRetry, computeBackoff } from "@/lib/projects/execution";
import type { ExecutionDeps } from "@/lib/projects/execution";

describe("M7 – execution", () => {
  it("returns zero completed for empty project", () => {
    const deps: ExecutionDeps = {
      registry: {} as never,
      approvals: {} as never,
      audit: {} as never,
      policy: {} as never,
      online: true,
    };
    const result = executeProject("project-1", [], deps);
    expect(result.tasksCompleted).toBe(0);
    expect(result.tasksFailed).toBe(0);
  });

  it("retry is bounded", () => {
    const result = shouldRetry("CAPABILITY_UNAVAILABLE", 3);
    expect(result.retry).toBe(false);
  });

  it("permission denial is not retryable", () => {
    const result = shouldRetry("PERMISSION_DENIED", 0);
    expect(result.retry).toBe(false);
  });

  it("computes bounded backoff", () => {
    const delay = computeBackoff(0);
    expect(delay).toBeGreaterThanOrEqual(1000);
    expect(delay).toBeLessThanOrEqual(30000);
  });

  it("backoff increases with retry count", () => {
    const d0 = computeBackoff(0);
    const d1 = computeBackoff(1);
    expect(d1).toBeGreaterThanOrEqual(d0);
  });
});
