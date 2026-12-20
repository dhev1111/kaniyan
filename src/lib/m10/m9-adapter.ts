/**
 * M10.1 — M9 Interaction Integration Adapter
 * Integrates M10 failure detection with M9 interaction signals.
 */

import {
  InteractionResult,
  InteractionEventType,
  InteractionErrorCode,
} from "../interaction/types";
import type { InteractionObservability } from "../interaction/observability";
import type { InteractionAudit } from "../interaction/audit";
import {
  FailureSignal,
  FailureType,
  FailureContext,
  EvidenceRef,
  M9_TO_M10_FAILURE_MAPPING,
} from "./types";
import { createEvidenceRef } from "./evaluation";

export interface M10InteractionAdapter {
  subscribeToFailures(handler: (signal: FailureSignal) => void): () => void;
  mapInteractionFailure(result: InteractionResult, context: FailureContext): FailureSignal | null;
  getObservabilityMetrics(): ReturnType<InteractionObservability["getMetrics"]>;
  getInteractionAuditRecords(): ReturnType<InteractionAudit["getRecords"]>;
}

export function createM10InteractionAdapter(
  observability: InteractionObservability,
  audit: InteractionAudit
): M10InteractionAdapter {
  const handlers = new Set<(signal: FailureSignal) => void>();

  function subscribeToFailures(handler: (signal: FailureSignal) => void): () => void {
    handlers.add(handler);
    return () => handlers.delete(handler);
  }

  function mapInteractionFailure(result: InteractionResult, context: FailureContext): FailureSignal | null {
    if (result.status !== "failed") return null;

    // Map M9 error codes to M10 failure types
    const errorCode = result.error?.code;
    let failureType: FailureType = "RUNTIME_FAILURE";

    switch (errorCode) {
      case "AUTHORIZATION_DENIED":
        failureType = "POLICY_VIOLATION";
        break;
      case "PROMPT_INJECTION_DETECTED":
        failureType = "POLICY_VIOLATION";
        break;
      case "STALE_STATE":
        failureType = "REGRESSION";
        break;
      case "TIMEOUT":
        failureType = "TIMEOUT";
        break;
      case "RESOURCE_LIMIT_EXCEEDED":
        failureType = "DEGRADED_PERFORMANCE";
        break;
      case "SECRET_EXPOSURE_BLOCKED":
        failureType = "POLICY_VIOLATION";
        break;
      default:
        failureType = "RUNTIME_FAILURE";
    }

    const evidence = createEvidenceRef(
      "LOG",
      `m9:${result.requestId}`,
      JSON.stringify({ error: result.error, status: result.status })
    );

    return {
      type: failureType,
      severity: errorCode === "AUTHORIZATION_DENIED" || errorCode === "PROMPT_INJECTION_DETECTED" ? "CRITICAL" : "HIGH",
      evidence: [evidence],
      context,
      timestamp: new Date().toISOString(),
      failureId: `fail-m9-${result.requestId}`,
      repeatCount: 0,
      similarFailures: 0,
      escalationLevel: 0,
    };
  }

  function notifyHandlers(signal: FailureSignal): void {
    for (const handler of handlers) {
      try {
        handler(signal);
      } catch {
        // Ignore handler errors
      }
    }
  }

  // Hook into M9 observability events
  const originalRecord = observability.record.bind(observability);
  type RecordOpts = NonNullable<Parameters<InteractionObservability["record"]>[3]>;
  observability.record = function (action: InteractionEventType, actor: string, detail: string, opts: RecordOpts = {}) {
    const record = originalRecord(action, actor, detail, opts);

    // Check if this is a failure event
    const failureMapping = M9_TO_M10_FAILURE_MAPPING.find((m) => m.m9Event === action);
    if (failureMapping && opts.decision !== "success") {
      const context: FailureContext = {
        taskId: opts.correlationId ?? "unknown",
        objectiveId: opts.correlationId ?? "unknown",
        correlationId: opts.correlationId ?? "unknown",
      };

      const signal: FailureSignal = {
        type: failureMapping.m10FailureType,
        severity: "MEDIUM" as const,
        evidence: [createEvidenceRef("LOG", `m9:${action}`, detail)],
        context,
        timestamp: new Date().toISOString(),
        failureId: `fail-m9-${record.seq}`,
        repeatCount: 0,
        similarFailures: 0,
        escalationLevel: 0,
      };

      notifyHandlers(signal);
    }

    return record;
  };

  return {
    subscribeToFailures,
    mapInteractionFailure,
    getObservabilityMetrics: () => observability.getMetrics(),
    getInteractionAuditRecords: () => audit.getRecords(),
  };
}