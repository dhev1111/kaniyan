/**
 * M10 — Server-side read-only runtime observer (read-only phase).
 *
 * Purpose: observe already-completed or already-failed control-plane runs and
 * produce a structured evaluation / classification note. This module is
 * deliberately narrow:
 *
 * - It only READS run data supplied by the caller or an injected resolver.
 * - It invokes the existing evaluation engine and failure detector (pure,
 *   synchronous, single-use instances created fresh per observation).
 * - It appends at most one bounded in-memory M10 audit note per observation.
 * - It never changes task, agent, or run state.
 * - It never sends new work anywhere: no tool calls, no re-queueing, no
 *   state reverts, no memory writes, no proposal writes.
 * - It never treats mock/simulated execution as trusted production evidence:
 *   observations are tagged with the execution mode and marked simulated
 *   unless the mode is explicitly "real".
 * - It never stores raw run content: evidence references carry metadata
 *   locations and integrity hashes only; all run-derived text is passed
 *   through the existing M6 secret redaction before use.
 * - It never throws into the event emitter: `observeEvent` catches all
 *   internal failures and reports them in the returned outcome, and the
 *   subscribed handler is additionally guarded, because `EventBus.emit`
 *   invokes handlers synchronously inline.
 *
 * This module does NOT wire itself into the runtime. Wiring is done by an
 * explicit `attachM10RuntimeObserver()` call from a server-side entry point,
 * guarded so duplicate subscriptions cannot occur.
 */

import { eventBus, EventBus } from "../control-plane/events";
import type { ControlPlaneEvent, Run } from "../control-plane/types";
import { redactSecrets } from "../capabilities/audit";
import { createEvaluationEngine } from "./engine";
import { createFailureDetector } from "./failure-detector";
import type { FailureSource } from "./failure-detector";
import { createM10AuditLayer, M10AuditLayer } from "./audit";
import {
  createEvidenceRefSimple,
  EvidenceRef,
  FailureContext,
  FailureType,
} from "./types";

export type M10ObservationProvenance = "production" | "simulated";

export interface M10RunObservation {
  readonly observationId: string;
  readonly runId: string;
  readonly taskId: string;
  readonly kind: "completed" | "failed";
  readonly executionMode: string;
  readonly trusted: boolean;
  readonly provenance: M10ObservationProvenance;
  readonly evaluationStatus?: string;
  readonly evaluationConfidence?: number;
  readonly failureTypes?: FailureType[];
  readonly auditEventId?: string;
  readonly observedAt: string;
}

export interface M10ObserveOutcome {
  readonly ok: boolean;
  readonly observation: M10RunObservation | null;
  readonly deduplicated: boolean;
  readonly ignored: boolean;
  readonly error?: string;
}

export interface M10RuntimeObserverDeps {
  /** Resolve a run snapshot by id. Absent = event-metadata-only mode. */
  getRun?: (runId: string) => Run | undefined;
  /** Resolve the execution mode. Default reads KANIYAN_EXECUTION_MODE. */
  getExecutionMode?: () => string;
  /** Injected audit layer. Default is a private bounded in-memory layer. */
  audit?: M10AuditLayer;
  /** Bound for retained observations. Default 500. */
  maxObservations?: number;
  /** Bound for remembered event ids (duplicate suppression). Default 2000. */
  maxSeenEvents?: number;
}

export interface M10RuntimeObserver {
  observeEvent(event: ControlPlaneEvent): M10ObserveOutcome;
  subscribe(bus?: EventBus): () => void;
  getObservations(): M10RunObservation[];
  getAuditEvents(): ReturnType<M10AuditLayer["getEvents"]>;
}

const DEFAULT_MAX_OBSERVATIONS = 500;
const DEFAULT_MAX_SEEN_EVENTS = 2000;

function generateId(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}

function toText(value: unknown): string {
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value) ?? "";
  } catch {
    return "";
  }
}

/** Redact run-derived text before it is used anywhere in an observation. */
function cleanText(value: unknown, maxChars = 2000): string {
  const redacted = redactSecrets(value);
  return toText(redacted).slice(0, maxChars);
}

function resolveExecutionMode(
  getExecutionMode?: () => string
): { mode: string; trusted: boolean } {
  try {
    const mode = (getExecutionMode?.() ??
      process.env.KANIYAN_EXECUTION_MODE ??
      "mock").trim() || "unknown";
    return { mode, trusted: mode === "real" };
  } catch {
    return { mode: "unknown", trusted: false };
  }
}

function classifyErrorText(errorText: string): "POLICY" | "TIMEOUT" | "RUNTIME" {
  if (/permission denied|not authorized|forbidden|approval/i.test(errorText)) {
    return "POLICY";
  }
  if (/timed?\s?out|deadline exceeded/i.test(errorText)) {
    return "TIMEOUT";
  }
  return "RUNTIME";
}

function failureSourceFor(
  kind: "POLICY" | "TIMEOUT" | "RUNTIME",
  runId: string,
  errorText: string,
  durationMs: number,
  context: FailureContext
): FailureSource {
  switch (kind) {
    case "POLICY":
      return {
        kind: "POLICY_AUDIT",
        deniedAction: `control-plane:run:${runId}`,
        reason: errorText,
        context,
      };
    case "TIMEOUT":
      return {
        kind: "TIMEOUT",
        operation: `control-plane:run:${runId}`,
        durationMs,
        limitMs: 0,
        context,
      };
    default:
      return {
        kind: "M6_EXECUTION",
        error: new Error(errorText.slice(0, 500) || "run failed"),
        context,
      };
  }
}

export function createM10RuntimeObserver(
  deps: M10RuntimeObserverDeps = {}
): M10RuntimeObserver {
  const audit: M10AuditLayer = deps.audit ?? createM10AuditLayer();
  const maxObservations = deps.maxObservations ?? DEFAULT_MAX_OBSERVATIONS;
  const maxSeenEvents = deps.maxSeenEvents ?? DEFAULT_MAX_SEEN_EVENTS;
  const observations: M10RunObservation[] = [];
  const seenEventIds = new Map<string, true>();

  function rememberEvent(eventId: string): boolean {
    if (seenEventIds.has(eventId)) return false;
    seenEventIds.set(eventId, true);
    while (seenEventIds.size > maxSeenEvents) {
      const oldest = seenEventIds.keys().next();
      if (oldest.done) break;
      seenEventIds.delete(oldest.value);
    }
    return true;
  }

  function storeObservation(observation: M10RunObservation): void {
    observations.push(observation);
    while (observations.length > maxObservations) {
      observations.shift();
    }
  }

  function observeEvent(event: ControlPlaneEvent): M10ObserveOutcome {
    try {
      if (event.type !== "run.completed" && event.type !== "run.failed") {
        return { ok: true, observation: null, deduplicated: false, ignored: true };
      }
      if (!rememberEvent(event.id)) {
        return { ok: true, observation: null, deduplicated: true, ignored: false };
      }

      const kind = event.type === "run.completed" ? "completed" : "failed";
      const runId = event.source;
      let run: Run | undefined;
      try {
        run = deps.getRun?.(runId);
      } catch {
        run = undefined;
      }
      const taskId = event.data.taskId ?? run?.taskDefinitionId ?? "unknown";
      const { mode, trusted } = resolveExecutionMode(deps.getExecutionMode);
      const provenance: M10ObservationProvenance = trusted
        ? "production"
        : "simulated";

      const evidence: EvidenceRef[] = [
        createEvidenceRefSimple(
          "LOG",
          `control-plane:run:${runId}:${kind}`,
          cleanText({ runId, taskId, kind, mode, trusted })
        ),
      ];

      let evaluationStatus: string | undefined;
      let evaluationConfidence: number | undefined;
      let failureTypes: FailureType[] | undefined;

      if (kind === "completed") {
        // Fresh engine per observation: the engine state machine is
        // single-use by design (PENDING -> ... -> terminal).
        const engine = createEvaluationEngine();
        const observed = cleanText(run?.output ?? "");
        const result = engine.evaluate({
          expectedOutcome: cleanText(run?.input ?? event.data.taskId ?? ""),
          observedOutcome: observed,
          successCriteria: [
            {
              id: "run-output-present",
              type: "CONFORMS_TO_SCHEMA",
              expected: null,
              weight: 1,
              required: true,
            },
          ],
          context: {
            taskId,
            objectiveId: taskId,
            correlationId: runId,
            timestamp: new Date().toISOString(),
          },
          evidenceRefs: evidence,
        });
        evaluationStatus = result.status;
        evaluationConfidence = result.confidence;
      } else {
        // Fresh detector per observation: no cross-observation hidden state.
        const detector = createFailureDetector();
        const errorText = cleanText(run?.error ?? event.data.error ?? "unknown");
        const context: FailureContext = {
          taskId,
          objectiveId: taskId,
          correlationId: runId,
        };
        const source = failureSourceFor(
          classifyErrorText(errorText),
          runId,
          errorText,
          run?.durationMs ?? 0,
          context
        );
        const signals = detector.detect(source);
        failureTypes = signals.map((s) => s.type);
      }

      const outcomeForAudit:
        | "SUCCESS"
        | "FAILURE"
        | "PARTIAL"
        | "ESCALATED"
        | "PENDING"
        | "INCONCLUSIVE" =
        kind === "completed"
          ? evaluationStatus === "SUCCESS"
            ? "SUCCESS"
            : evaluationStatus === "FAILURE"
              ? "FAILURE"
              : evaluationStatus === "DEGRADED"
                ? "PARTIAL"
                : "INCONCLUSIVE"
          : "FAILURE";

      const entry = audit.record({
        eventType: kind === "completed" ? "EVALUATION_COMPLETED" : "FAILURE_DETECTED",
        actor: "m10-observer",
        objectiveId: taskId,
        taskId,
        evidenceRefs: evidence,
        decision: {
          action: `m10.observe.${kind}`,
          rationale: `Read-only observation of ${kind} run in ${mode} mode (trusted=${trusted})`,
          confidence: evaluationConfidence ?? 0,
        },
        authorization: { type: "NONE" },
        result: {
          outcome: outcomeForAudit,
          details: cleanText(
            kind === "completed"
              ? `evaluation=${evaluationStatus} confidence=${evaluationConfidence}`
              : `failures=${(failureTypes ?? []).join(",")}`,
            500
          ),
        },
        correlationId: runId,
      });

      const observation: M10RunObservation = {
        observationId: generateId("m10-obs"),
        runId,
        taskId,
        kind,
        executionMode: mode,
        trusted,
        provenance,
        evaluationStatus,
        evaluationConfidence,
        failureTypes,
        auditEventId: entry.eventId,
        observedAt: new Date().toISOString(),
      };
      storeObservation(observation);
      return { ok: true, observation, deduplicated: false, ignored: false };
    } catch (error) {
      return {
        ok: false,
        observation: null,
        deduplicated: false,
        ignored: false,
        error: error instanceof Error ? error.message : "observer failed",
      };
    }
  }

  function subscribe(bus?: EventBus): () => void {
    const target = bus ?? eventBus;
    const handle = (event: ControlPlaneEvent): void => {
      try {
        observeEvent(event);
      } catch {
        // Contained: a failing observer must never disturb the emitter.
      }
    };
    const offCompleted = target.on("run.completed", handle);
    const offFailed = target.on("run.failed", handle);
    return () => {
      try {
        offCompleted();
      } catch {
        // Listener release is best-effort.
      }
      try {
        offFailed();
      } catch {
        // Listener release is best-effort.
      }
    };
  }

  return {
    observeEvent,
    subscribe,
    getObservations: () => [...observations],
    getAuditEvents: () => audit.getEvents(),
  };
}

const ATTACHED_KEY = "__kaniyan_m10_observer_buses__";

function attachedBuses(): WeakMap<object, boolean> {
  const g = globalThis as unknown as Record<string, unknown>;
  let m = g[ATTACHED_KEY] as WeakMap<object, boolean> | undefined;
  if (!m) {
    m = new WeakMap();
    g[ATTACHED_KEY] = m;
  }
  return m;
}

/**
 * Subscribe a read-only observer to a bus exactly once per bus instance.
 * Safe to call at server-module scope; repeat calls are no-ops returning a
 * no-op release function. Never throws.
 */
export function attachM10RuntimeObserver(options?: {
  bus?: EventBus;
  deps?: M10RuntimeObserverDeps;
}): () => void {
  try {
    const bus = options?.bus ?? eventBus;
    const attached = attachedBuses();
    if (attached.has(bus)) return () => {};
    const observer = createM10RuntimeObserver(options?.deps);
    const release = observer.subscribe(bus);
    attached.set(bus, true);
    return () => {
      try {
        release();
      } catch {
        // Listener release is best-effort.
      }
      try {
        attached.delete(bus);
      } catch {
        // Flag release is best-effort.
      }
    };
  } catch {
    return () => {};
  }
}
