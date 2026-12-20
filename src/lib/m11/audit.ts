/**
 * M11 — Dedicated hash-chained audit log.
 *
 * Every M11 decision is recorded in a SHA-256 chain. Compatible events are
 * best-effort mirrored into M10's canonical audit vocabulary. A mirror failure
 * is never silently swallowed: it is recorded locally as AUDIT_MIRROR_FAILED.
 */

import type { M10AuditEntryContent, M10AuditLayer } from "../m10/audit";
import type { M10EventType } from "../m10/types";
import {
  M11AuditAnchor,
  M11AuditEntry,
  M11AuditFilter,
  M11EventType,
  M11_LIMITS,
  canonicalStringify,
  m11Hash,
} from "./types";

const GENESIS_HASH = "0".repeat(64);

/** Test-only mutation seam. Defined on layers only when NODE_ENV === "test". */
export const M11_AUDIT_TEST_SEAM = Symbol.for("kaniyan.m11.audit.testMutationSeam");

export interface M11AuditRecordInput {
  readonly eventType: M11EventType;
  readonly actor: string;
  readonly candidateId?: string;
  readonly correlationId: string;
  readonly details?: Record<string, unknown>;
}

export interface M11AuditLayer {
  record(input: M11AuditRecordInput): M11AuditEntry;
  getEvents(filter?: M11AuditFilter): M11AuditEntry[];
  verifyChain(): boolean;
  verifyAgainstAnchor(anchor: M11AuditAnchor): boolean;
  getChainAnchor(): M11AuditAnchor;
  exportAudit(): string;
}

export interface M11AuditOptions {
  readonly mirror?: M10AuditLayer;
  readonly maxRecords?: number;
}

const MIRROR_MAP: Readonly<Partial<Record<M11EventType, M10EventType>>> = {
  CANDIDATE_CREATED: "PROPOSAL_CREATED",
  CANDIDATE_EVALUATED: "EVALUATION_COMPLETED",
  WORKSPACE_STAGED: "STATE_TRANSITION",
  TEST_COMPLETED: "VERIFICATION_COMPLETED",
  SECURITY_VALIDATED: "STATE_TRANSITION",
  REVIEW_COMPLETED: "STATE_TRANSITION",
  APPROVAL_REQUESTED: "STATE_TRANSITION",
  APPROVAL_GRANTED: "PROPOSAL_APPROVED",
  APPROVAL_DENIED: "PROPOSAL_REJECTED",
  ACTIVATION_COMPLETED: "STATE_TRANSITION",
  CHECKPOINT_CREATED: "CHECKPOINT_CREATED",
  FAILURE_DETECTED: "FAILURE_DETECTED",
  ROLLBACK_EXECUTED: "ROLLBACK_EXECUTED",
  SECURITY_VIOLATION: "ESCALATION_TRIGGERED",
  STATE_TRANSITION: "STATE_TRANSITION",
};

function sanitizeDetails(details: Record<string, unknown> | undefined): Record<string, unknown> {
  if (details === undefined) return {};
  try {
    return JSON.parse(JSON.stringify(details)) as Record<string, unknown>;
  } catch {
    return { note: "unserializable details were dropped" };
  }
}

function computeEntryHash(content: Omit<M11AuditEntry, "integrityHash">): string {
  return m11Hash(canonicalStringify(content));
}

function cloneEntry(entry: M11AuditEntry): M11AuditEntry {
  return {
    ...entry,
    details: JSON.parse(JSON.stringify(entry.details)) as Record<string, unknown>,
  };
}

function buildMirrorContent(entry: M11AuditEntry): M10AuditEntryContent {
  const eventType: M10EventType = MIRROR_MAP[entry.eventType] ?? "EVIDENCE_RECORDED";
  const outcome: "SUCCESS" | "FAILURE" | "PARTIAL" =
    entry.eventType === "SECURITY_VIOLATION" ||
    entry.eventType === "APPROVAL_DENIED" ||
    entry.eventType === "FAILURE_DETECTED"
      ? "FAILURE"
      : entry.eventType === "ROLLBACK_EXECUTED"
        ? "PARTIAL"
        : "SUCCESS";

  const ticketId = entry.details["ticketId"];
  const approvalId = typeof ticketId === "string" && ticketId.length > 0 ? ticketId : undefined;

  const content: M10AuditEntryContent = {
    eventType,
    actor: entry.actor,
    objectiveId: "m11-controlled-self-improvement",
    evidenceRefs: [],
    decision: {
      action: entry.eventType,
      rationale: `M11 ${entry.eventType}`,
      confidence: 1,
    },
    authorization:
      eventType === "PROPOSAL_APPROVED" && approvalId !== undefined
        ? { type: "M6_APPROVAL", approvalId }
        : { type: "NONE" },
    result: {
      outcome,
      details: canonicalStringify(entry.details).slice(0, 2000),
    },
    correlationId: entry.correlationId,
    schemaVersion: "m11/1.0",
  };

  if (entry.candidateId !== undefined) {
    content.taskId = entry.candidateId;
  }

  return content;
}

export function createM11AuditLayer(options: M11AuditOptions = {}): M11AuditLayer {
  const events: M11AuditEntry[] = [];
  const maxRecords = options.maxRecords ?? M11_LIMITS.MAX_AUDIT_RECORDS;
  let previousHash = GENESIS_HASH;
  let anchorHash = GENESIS_HASH;
  let evictedCount = 0;
  let totalAppended = 0;

  function chainStart(): string {
    return evictedCount > 0 ? anchorHash : GENESIS_HASH;
  }

  function append(input: M11AuditRecordInput): M11AuditEntry {
    const timestamp = new Date().toISOString();
    const eventId = `m11-audit-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
    const content: Omit<M11AuditEntry, "integrityHash"> = {
      eventId,
      eventType: input.eventType,
      timestamp,
      actor: input.actor,
      candidateId: input.candidateId,
      correlationId: input.correlationId,
      details: sanitizeDetails(input.details),
      previousHash,
    };
    const integrityHash = computeEntryHash(content);
    const entry: M11AuditEntry = { ...content, integrityHash };
    events.push(entry);
    previousHash = integrityHash;
    totalAppended += 1;

    while (events.length > maxRecords) {
      const evicted = events.shift();
      if (evicted !== undefined) {
        anchorHash = evicted.integrityHash;
        evictedCount += 1;
      }
    }

    return cloneEntry(entry);
  }

  const layer: M11AuditLayer = {
    record(input: M11AuditRecordInput): M11AuditEntry {
      const entry = append(input);
      if (options.mirror !== undefined && input.eventType !== "AUDIT_MIRROR_FAILED") {
        try {
          options.mirror.record(buildMirrorContent(entry));
        } catch (error) {
          append({
            eventType: "AUDIT_MIRROR_FAILED",
            actor: "m11-audit",
            candidateId: input.candidateId,
            correlationId: input.correlationId,
            details: {
              originalEventType: input.eventType,
              error: error instanceof Error ? error.message : String(error),
            },
          });
        }
      }
      return entry;
    },

    getEvents(filter?: M11AuditFilter): M11AuditEntry[] {
      let filtered = [...events];
      if (filter !== undefined) {
        if (filter.eventType !== undefined) {
          filtered = filtered.filter((entry) => entry.eventType === filter.eventType);
        }
        if (filter.candidateId !== undefined) {
          filtered = filtered.filter((entry) => entry.candidateId === filter.candidateId);
        }
        if (filter.correlationId !== undefined) {
          filtered = filtered.filter((entry) => entry.correlationId === filter.correlationId);
        }
        if (filter.limit !== undefined && filter.limit > 0) {
          filtered = filtered.slice(-filter.limit);
        }
      }
      return filtered.map(cloneEntry);
    },

    verifyChain(): boolean {
      try {
        // The retained window must match everything appended minus everything
        // legitimately evicted; a shorter tail means records were truncated.
        if (events.length !== totalAppended - evictedCount) return false;

        let expectedPrevious = chainStart();
        for (const entry of events) {
          if (entry.previousHash !== expectedPrevious) return false;
          const { integrityHash, ...content } = entry;
          void integrityHash;
          if (computeEntryHash(content) !== entry.integrityHash) return false;
          expectedPrevious = entry.integrityHash;
        }

        // The head of the log must be the most recently appended entry. This
        // also catches truncation when the retained window is unchanged in
        // length but its tail was removed and re-linked.
        const expectedHead =
          events.length > 0 ? events[events.length - 1].integrityHash : chainStart();
        return previousHash === expectedHead;
      } catch {
        return false;
      }
    },

    verifyAgainstAnchor(anchor: M11AuditAnchor): boolean {
      return (
        anchor.anchored === (evictedCount > 0) &&
        anchor.anchorHash === anchorHash &&
        anchor.evictedCount === evictedCount &&
        anchor.headHash === previousHash &&
        anchor.totalRecords === totalAppended &&
        layer.verifyChain()
      );
    },

    getChainAnchor(): M11AuditAnchor {
      return {
        anchored: evictedCount > 0,
        anchorHash,
        evictedCount,
        headHash: previousHash,
        totalRecords: totalAppended,
      };
    },

    exportAudit(): string {
      const snapshot = events.map(cloneEntry);
      const verified = layer.verifyChain();
      const anchor = layer.getChainAnchor();
      return JSON.stringify(
        snapshot.map((entry) => ({
          ...entry,
          verified,
          chainAnchored: anchor.anchored,
          evictedCount: anchor.evictedCount,
        })),
        null,
        2
      );
    },
  };

  if (process.env.NODE_ENV === "test") {
    Object.defineProperty(layer, M11_AUDIT_TEST_SEAM, {
      value: (mutator: (stored: M11AuditEntry[]) => void) => {
        mutator(events);
      },
      enumerable: false,
      configurable: false,
      writable: false,
    });
  }

  return layer;
}
