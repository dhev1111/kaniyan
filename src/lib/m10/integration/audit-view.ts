/**
 * M10.2 — Read-only compatibility view over the canonical audit layer.
 *
 * Existing integration callers read the cycle audit trail through
 * `getAuditLog()` using the legacy `M10AuditLog` read methods. Those method
 * names are retained here, but every entry comes from the canonical layer and
 * there is no append path that could bypass canonical validation or hashing.
 */

import type { M10AuditLayer } from "../audit";
import type {
  CorrelationId,
  M10AuditEntry,
  M10EventType,
  ObjectiveId,
  TaskId,
} from "../types";

export type M10AuditCompatibilityView = Pick<
  M10AuditLayer,
  "getEvents" | "getEvent" | "verifyIntegrity" | "verifyChain" | "exportAudit" | "getChainAnchor"
> & {
  getEntries(): readonly M10AuditEntry[];
  getEntriesByCorrelationId(correlationId: CorrelationId): readonly M10AuditEntry[];
  getEntriesByObjectiveId(objectiveId: ObjectiveId): readonly M10AuditEntry[];
  getEntriesByTaskId(taskId: TaskId): readonly M10AuditEntry[];
  getEntriesByEventType(eventType: M10EventType): readonly M10AuditEntry[];
  count(): number;
};

export function createM10AuditCompatibilityView(
  audit: M10AuditLayer
): M10AuditCompatibilityView {
  return {
    getEvents: (filter) => audit.getEvents(filter),
    getEvent: (eventId) => audit.getEvent(eventId),
    verifyIntegrity: (eventId) => audit.verifyIntegrity(eventId),
    verifyChain: () => audit.verifyChain(),
    exportAudit: () => audit.exportAudit(),
    getChainAnchor: () => audit.getChainAnchor(),
    getEntries: () => audit.getEvents(),
    getEntriesByCorrelationId: (correlationId) => audit.getEvents({ correlationId }),
    getEntriesByObjectiveId: (objectiveId) => audit.getEvents({ objectiveId }),
    getEntriesByTaskId: (taskId) => audit.getEvents({ taskId }),
    getEntriesByEventType: (eventType) => audit.getEvents({ eventType }),
    count: () => audit.getEvents().length,
  };
}
