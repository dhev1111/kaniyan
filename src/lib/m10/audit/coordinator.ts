/**
 * M10.3 — Per-cycle canonical audit coordinator.
 *
 * One coordinator represents one recovery cycle attempt. Every write goes
 * through the canonical audit layer, receives the cycle identity and a
 * monotonic per-cycle sequence, and can be observed by both the orchestrator
 * and the controller. A failed write is latched: later lifecycle events are
 * not pretended to have been recorded and callers must fail closed.
 */

import type { M10AuditEntryContent, M10AuditLayer } from "../audit";
import type {
  ActorId,
  CorrelationId,
  M10AuditEntry,
  ObjectiveId,
  TaskId,
} from "../types";

export type M10CycleAuditStatus = "NOT_ATTEMPTED" | "RECORDED" | "FAILED";

export interface M10CycleAuditIdentity {
  readonly cycleId: string;
  readonly attemptId: string;
  readonly idempotencyKey: string;
  readonly actor: ActorId;
  readonly objectiveId: ObjectiveId;
  readonly taskId?: TaskId;
  readonly correlationId: CorrelationId;
}

export interface M10CycleAuditWriteResult {
  readonly ok: boolean;
  readonly entry?: M10AuditEntry;
  readonly error?: Error;
}

export interface M10CycleAuditCoordinator {
  readonly identity: M10CycleAuditIdentity;
  readonly status: M10CycleAuditStatus;
  readonly error?: Error;
  readonly sequence: number;
  readonly eventIds: readonly string[];
  record(entry: M10AuditEntryContent): M10CycleAuditWriteResult;
}

function toError(value: unknown): Error {
  return value instanceof Error ? value : new Error(String(value));
}

export function createM10CycleAuditCoordinator(
  audit: M10AuditLayer,
  identity: M10CycleAuditIdentity
): M10CycleAuditCoordinator {
  let status: M10CycleAuditStatus = "NOT_ATTEMPTED";
  let failure: Error | undefined;
  let sequence = 0;
  const eventIds: string[] = [];

  return {
    identity,
    get status(): M10CycleAuditStatus {
      return status;
    },
    get error(): Error | undefined {
      return failure;
    },
    get sequence(): number {
      return sequence;
    },
    get eventIds(): readonly string[] {
      return [...eventIds];
    },
    record(entry: M10AuditEntryContent): M10CycleAuditWriteResult {
      if (failure !== undefined) {
        return { ok: false, error: failure };
      }

      const { taskId: _ignoredTaskId, ...rest } = entry;
      void _ignoredTaskId;
      const nextSequence = sequence + 1;
      const content: M10AuditEntryContent = {
        ...rest,
        actor: identity.actor,
        objectiveId: identity.objectiveId,
        ...(identity.taskId !== undefined ? { taskId: identity.taskId } : {}),
        correlationId: identity.correlationId,
        cycleId: identity.cycleId,
        attemptId: identity.attemptId,
        idempotencyKey: identity.idempotencyKey,
        sequence: nextSequence,
      };

      try {
        const recorded = audit.record(content);
        sequence = nextSequence;
        eventIds.push(recorded.eventId);
        status = "RECORDED";
        return { ok: true, entry: recorded };
      } catch (error) {
        failure = toError(error);
        status = "FAILED";
        return { ok: false, error: failure };
      }
    },
  };
}
