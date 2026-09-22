/**
 * M9 — M9-local interaction audit abstraction.
 * Append-only, bounded, typed, provenance-aware.
 * Separate from M6 AuditLog (which handles execution events).
 */

import { M9_LIMITS } from "../limits";
import { nowIso } from "../../memory/util";
import type { InteractionEventType } from "../types";

export interface InteractionAuditEntry {
  readonly seq: number;
  readonly action: InteractionEventType;
  readonly actor: string;
  readonly agentId?: string;
  readonly agentVersion?: string;
  readonly timestamp: string;
  readonly correlationId?: string;
  readonly decision?: string;
  readonly riskClass?: string;
  readonly detail: string;
}

export class InteractionAudit {
  private seq: number = 0;
  private readonly maxRecords: number;
  private readonly records: InteractionAuditEntry[] = [];
  private readonly now?: string;

  constructor(opts: { maxRecords?: number; now?: string } = {}) {
    this.maxRecords = opts.maxRecords ?? M9_LIMITS.MAX_INTERACTION_AUDIT_RECORDS;
    this.now = opts.now;
  }

  append(
    action: InteractionEventType,
    actor: string,
    detail: string,
    opts: {
      agentId?: string;
      agentVersion?: string;
      correlationId?: string;
      decision?: string;
      riskClass?: string;
    } = {},
  ): InteractionAuditEntry {
    this.seq += 1;
    const entry: InteractionAuditEntry = {
      seq: this.seq,
      action,
      actor,
      agentId: opts.agentId,
      agentVersion: opts.agentVersion,
      timestamp: nowIso(this.now),
      correlationId: opts.correlationId,
      decision: opts.decision,
      riskClass: opts.riskClass,
      detail: detail.length > M9_LIMITS.MAX_TEXT_TRUNCATION_CHARS
        ? detail.slice(0, M9_LIMITS.MAX_TEXT_TRUNCATION_CHARS) + "...[truncated]"
        : detail,
    };

    this.records.push(entry);
    if (this.records.length > this.maxRecords) {
      this.records.shift();
    }

    return entry;
  }

  getRecords(): readonly InteractionAuditEntry[] {
    return this.records;
  }

  getRecordCount(): number {
    return this.records.length;
  }

  getSeq(): number {
    return this.seq;
  }

  reset(): void {
    this.seq = 0;
    this.records.length = 0;
  }
}
