import { createRuntimeMonitor } from "@/lib/m11";

describe("M11 runtime monitoring", () => {
  it("counts consecutive failures and trips the threshold", () => {
    const monitor = createRuntimeMonitor({ threshold: 3 });
    expect(monitor.getThreshold()).toBe(3);

    const first = monitor.recordFailure("cand-1", "boom 1");
    expect(first.consecutiveFailures).toBe(1);
    expect(first.thresholdReached).toBe(false);
    expect(first.failureSignal.type).toBe("TEST_FAILURE");

    const second = monitor.recordFailure("cand-1", "boom 2");
    expect(second.consecutiveFailures).toBe(2);
    expect(second.thresholdReached).toBe(false);

    const third = monitor.recordFailure("cand-1", "boom 3");
    expect(third.consecutiveFailures).toBe(3);
    expect(third.thresholdReached).toBe(true);
  });

  it("resets the counter on success", () => {
    const monitor = createRuntimeMonitor({ threshold: 3 });
    monitor.recordFailure("cand-1", "a");
    monitor.recordFailure("cand-1", "b");
    expect(monitor.getConsecutiveFailures("cand-1")).toBe(2);
    monitor.recordSuccess("cand-1");
    expect(monitor.getConsecutiveFailures("cand-1")).toBe(0);
    const next = monitor.recordFailure("cand-1", "c");
    expect(next.consecutiveFailures).toBe(1);
    expect(next.thresholdReached).toBe(false);
  });

  it("tracks candidates independently", () => {
    const monitor = createRuntimeMonitor({ threshold: 3 });
    monitor.recordFailure("cand-1", "x");
    monitor.recordFailure("cand-1", "x");
    expect(monitor.getConsecutiveFailures("cand-1")).toBe(2);
    expect(monitor.getConsecutiveFailures("cand-2")).toBe(0);
    monitor.reset("cand-1");
    expect(monitor.getConsecutiveFailures("cand-1")).toBe(0);
  });
});
