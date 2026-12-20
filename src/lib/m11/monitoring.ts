/**
 * M11 — Runtime monitoring.
 *
 * Counts consecutive runtime failures per active candidate using the M10
 * failure detector. Reaching the threshold triggers the pipeline's automatic
 * rollback. A successful execution resets the counter.
 */

import { createFailureDetector, FailureDetector } from "../m10/failure-detector";
import type { FailureContext } from "../m10/types";
import { M11_LIMITS, MonitorResult } from "./types";

export interface RuntimeMonitorOptions {
  readonly threshold?: number;
  readonly detector?: FailureDetector;
}

export interface RuntimeMonitor {
  recordSuccess(candidateId: string): void;
  recordFailure(candidateId: string, detail: string, context?: FailureContext): MonitorResult;
  getConsecutiveFailures(candidateId: string): number;
  reset(candidateId: string): void;
  getThreshold(): number;
}

export function createRuntimeMonitor(options: RuntimeMonitorOptions = {}): RuntimeMonitor {
  const threshold = options.threshold ?? M11_LIMITS.MAX_FAILURES_BEFORE_ROLLBACK;
  const detector = options.detector ?? createFailureDetector();
  const counts = new Map<string, number>();

  function contextFor(candidateId: string): FailureContext {
    return {
      taskId: candidateId,
      objectiveId: "m11-runtime-monitoring",
      correlationId: candidateId,
      executionContext: {},
    };
  }

  return {
    recordSuccess(candidateId: string): void {
      counts.set(candidateId, 0);
    },

    recordFailure(candidateId: string, detail: string, context?: FailureContext): MonitorResult {
      const consecutiveFailures = (counts.get(candidateId) ?? 0) + 1;
      counts.set(candidateId, consecutiveFailures);

      const signals = detector.detect({
        kind: "TEST_RUNNER",
        exitCode: 1,
        output: detail,
        context: context ?? contextFor(candidateId),
      });

      return {
        candidateId,
        consecutiveFailures,
        thresholdReached: consecutiveFailures >= threshold,
        failureSignal: signals[0],
      };
    },

    getConsecutiveFailures(candidateId: string): number {
      return counts.get(candidateId) ?? 0;
    },

    reset(candidateId: string): void {
      counts.set(candidateId, 0);
    },

    getThreshold(): number {
      return threshold;
    },
  };
}
