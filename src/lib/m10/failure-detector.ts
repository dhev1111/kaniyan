/**
 * M10.1 — Failure Detector
 * Classifies and categorizes failures from multiple signal sources (9 failure types).
 */

import {
  FailureType,
  FailureSeverity,
  FailureSignal,
  FailureContext,
  EvidenceRef,
  M9_TO_M10_FAILURE_MAPPING,
  InteractionEventType,
  M10_LIMITS,
} from "./types";
import { createEvidenceRef } from "./evaluation";

export interface FailureDetector {
  detect(source: FailureSource): FailureSignal[];
  classifyM9Event(event: InteractionEventType, context: FailureContext, detail: string): FailureSignal | null;
  getFailureHistory(): FailureSignal[];
}

export type FailureSource =
  | { kind: "M6_EXECUTION"; error: Error; context: FailureContext; toolId?: string }
  | { kind: "TEST_RUNNER"; exitCode: number; output: string; context: FailureContext }
  | { kind: "BUILD_SYSTEM"; errors: string[]; context: FailureContext }
  | { kind: "EVALUATION_REGRESSION"; previousResult: { status: string; confidence: number }; currentResult: { status: string; confidence: number }; context: FailureContext }
  | { kind: "TIMEOUT"; operation: string; durationMs: number; limitMs: number; context: FailureContext }
  | { kind: "OUTPUT_VALIDATION"; expected: unknown; actual: unknown; schemaErrors: string[]; context: FailureContext }
  | { kind: "POLICY_AUDIT"; deniedAction: string; reason: string; context: FailureContext }
  | { kind: "METRICS"; metricName: string; value: number; threshold: number; context: FailureContext }
  | { kind: "M9_EVENT"; event: InteractionEventType; detail: string; context: FailureContext }
  | { kind: "HISTORY"; failureType: FailureType; count: number; context: FailureContext };

function determineSeverity(type: FailureType, context: FailureContext): FailureSeverity {
  switch (type) {
    case "POLICY_VIOLATION":
      return "CRITICAL";
    case "RUNTIME_FAILURE":
    case "BUILD_FAILURE":
      return "HIGH";
    case "TEST_FAILURE":
    case "TIMEOUT":
    case "UNEXPECTED_OUTPUT":
      return "MEDIUM";
    case "REGRESSION":
    case "DEGRADED_PERFORMANCE":
    case "REPEATED_FAILURE":
      return (context.similarFailures ?? 0) >= 3 ? "HIGH" : "MEDIUM";
    default:
      return "MEDIUM";
  }
}

function generateFailureId(): string {
  return `fail-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}

export function createFailureDetector(): FailureDetector {
  const failureHistory: FailureSignal[] = [];
  const failureCounts = new Map<string, number>();

  function recordFailure(signal: FailureSignal): void {
    failureHistory.push(signal);
    const key = `${signal.type}:${signal.context.taskId}`;
    failureCounts.set(key, (failureCounts.get(key) ?? 0) + 1);

    // Trim history
    if (failureHistory.length > M10_LIMITS.MAX_AUDIT_RECORDS) {
      failureHistory.shift();
    }
  }

  function getRepeatCount(type: FailureType, taskId: string): number {
    return failureCounts.get(`${type}:${taskId}`) ?? 0;
  }

  function getSimilarFailures(type: FailureType): number {
    return failureHistory.filter((f) => f.type === type).length;
  }

  function createSignal(
    type: FailureType,
    context: FailureContext,
    evidence: EvidenceRef[],
    extra: Partial<FailureSignal> = {}
  ): FailureSignal {
    const repeatCount = getRepeatCount(type, context.taskId);
    const similarFailures = getSimilarFailures(type);

    const signal: FailureSignal = {
      type,
      severity: determineSeverity(type, context),
      evidence,
      context,
      timestamp: new Date().toISOString(),
      failureId: generateFailureId(),
      repeatCount,
      similarFailures,
      escalationLevel: repeatCount >= 3 ? 2 : repeatCount >= 1 ? 1 : 0,
      ...extra,
    };

    recordFailure(signal);
    return signal;
  }

  return {
    detect(source: FailureSource): FailureSignal[] {
      const signals: FailureSignal[] = [];

      switch (source.kind) {
        case "M6_EXECUTION": {
          const evidence = createEvidenceRef("LOG", `m6:${source.toolId ?? "unknown"}`, source.error.message);
          signals.push(
            createSignal("RUNTIME_FAILURE", source.context, [evidence], {
              context: { ...source.context, toolId: source.toolId },
            })
          );
          break;
        }

        case "TEST_RUNNER": {
          const evidence = createEvidenceRef("LOG", "test_runner", source.output);
          signals.push(createSignal("TEST_FAILURE", source.context, [evidence]));
          break;
        }

        case "BUILD_SYSTEM": {
          const evidence = createEvidenceRef("LOG", "build_system", source.errors.join("\n"));
          signals.push(createSignal("BUILD_FAILURE", source.context, [evidence]));
          break;
        }

        case "EVALUATION_REGRESSION": {
          const evidence = createEvidenceRef(
            "LOG",
            "evaluation_regression",
            JSON.stringify({ previous: source.previousResult, current: source.currentResult })
          );
          signals.push(createSignal("REGRESSION", source.context, [evidence]));
          break;
        }

        case "TIMEOUT": {
          const evidence = createEvidenceRef(
            "METRIC",
            `timeout:${source.operation}`,
            JSON.stringify({ durationMs: source.durationMs, limitMs: source.limitMs })
          );
          signals.push(createSignal("TIMEOUT", source.context, [evidence]));
          break;
        }

        case "OUTPUT_VALIDATION": {
          const evidence = createEvidenceRef(
            "LOG",
            "output_validation",
            JSON.stringify({ expected: source.expected, actual: source.actual, errors: source.schemaErrors })
          );
          signals.push(createSignal("UNEXPECTED_OUTPUT", source.context, [evidence]));
          break;
        }

        case "POLICY_AUDIT": {
          const evidence = createEvidenceRef("AUDIT", "policy_denial", JSON.stringify({ action: source.deniedAction, reason: source.reason }));
          signals.push(createSignal("POLICY_VIOLATION", source.context, [evidence]));
          break;
        }

        case "METRICS": {
          const evidence = createEvidenceRef("METRIC", source.metricName, JSON.stringify({ value: source.value, threshold: source.threshold }));
          signals.push(createSignal("DEGRADED_PERFORMANCE", source.context, [evidence]));
          break;
        }

        case "M9_EVENT": {
          const mapping = M9_TO_M10_FAILURE_MAPPING.find((m) => m.m9Event === source.event);
          if (mapping) {
            const evidence = createEvidenceRef("LOG", `m9:${source.event}`, source.detail);
            signals.push(createSignal(mapping.m10FailureType, source.context, [evidence]));
          }
          break;
        }

        case "HISTORY": {
          if (source.count >= 3) {
            const evidence = createEvidenceRef("LOG", "failure_history", JSON.stringify({ type: source.failureType, count: source.count }));
            signals.push(createSignal("REPEATED_FAILURE", source.context, [evidence]));
          }
          break;
        }
      }

      return signals;
    },

    classifyM9Event(event: InteractionEventType, context: FailureContext, detail: string): FailureSignal | null {
      const mapping = M9_TO_M10_FAILURE_MAPPING.find((m) => m.m9Event === event);
      if (!mapping) return null;

      const evidence = createEvidenceRef("LOG", `m9:${event}`, detail);
      return createSignal(mapping.m10FailureType, context, [evidence]);
    },

    getFailureHistory(): FailureSignal[] {
      return [...failureHistory];
    },
  };
}