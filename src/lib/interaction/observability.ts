/**
 * M9 — Deterministic observability counters and events.
 * Observability only. No learning. Counters are bounded and
 * reset with the session.
 */

import { M9_LIMITS } from "./limits";
import { nowIso } from "../memory/util";
import type { InteractionEventType } from "./types";

export interface InteractionEventRecord {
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

export interface InteractionMetrics {
  readonly interactionLatencyMs: number;
  readonly actionSuccessRate: number;
  readonly staleStateRejections: number;
  readonly authorizationDenials: number;
  readonly promptInjectionDetections: number;
  readonly browserFailures: number;
  readonly computerFailures: number;
  readonly fileFailures: number;
  readonly resourceLimitRejections: number;
  readonly checkpointCreates: number;
  readonly checkpointResumes: number;
  readonly offlineQueueDepth: number;
}

export interface InteractionCounters {
  observationCount: number;
  visionCompletedCount: number;
  screenCaptureCount: number;
  screenRevalidatedCount: number;
  screenStaleCount: number;
  browserContentObservedCount: number;
  browserFailureCount: number;
  fileMetadataCount: number;
  mediaInspectedCount: number;
  injectionDetectedCount: number;
  secretBlockedCount: number;
  offlineQueuedCount: number;
  authorizationGrantedCount: number;
  authorizationDeniedCount: number;
  actionExecutedCount: number;
  actionFailedCount: number;
  actionCancelledCount: number;
  checkpointCreatedCount: number;
  checkpointResumedCount: number;
  totalEvents: number;
}

export class InteractionObservability {
  private seq: number = 0;
  private readonly maxRecords: number;
  private readonly records: InteractionEventRecord[] = [];
  private counters: InteractionCounters;
  private readonly now: string | undefined;

  constructor(opts: { maxRecords?: number; now?: string } = {}) {
    this.maxRecords = opts.maxRecords ?? M9_LIMITS.MAX_INTERACTION_AUDIT_RECORDS;
    this.now = opts.now;
    this.counters = this.zeroCounters();
  }

  private zeroCounters(): InteractionCounters {
    return {
      observationCount: 0,
      visionCompletedCount: 0,
      screenCaptureCount: 0,
      screenRevalidatedCount: 0,
      screenStaleCount: 0,
      browserContentObservedCount: 0,
      browserFailureCount: 0,
      fileMetadataCount: 0,
      mediaInspectedCount: 0,
      injectionDetectedCount: 0,
      secretBlockedCount: 0,
      offlineQueuedCount: 0,
      authorizationGrantedCount: 0,
      authorizationDeniedCount: 0,
      actionExecutedCount: 0,
      actionFailedCount: 0,
      actionCancelledCount: 0,
      checkpointCreatedCount: 0,
      checkpointResumedCount: 0,
      totalEvents: 0,
    };
  }

  record(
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
  ): InteractionEventRecord {
    this.seq += 1;
    const timestamp = nowIso(this.now);
    const record: InteractionEventRecord = {
      seq: this.seq,
      action,
      actor,
      agentId: opts.agentId,
      agentVersion: opts.agentVersion,
      timestamp,
      correlationId: opts.correlationId,
      decision: opts.decision,
      riskClass: opts.riskClass,
      detail: detail.length > M9_LIMITS.MAX_TEXT_TRUNCATION_CHARS
        ? detail.slice(0, M9_LIMITS.MAX_TEXT_TRUNCATION_CHARS) + "...[truncated]"
        : detail,
    };

    this.records.push(record);
    if (this.records.length > this.maxRecords) {
      this.records.shift();
    }

    this.incrementCounter(action);
    return record;
  }

  private incrementCounter(action: InteractionEventType): void {
    switch (action) {
      case "interaction.observation": this.counters.observationCount++; break;
      case "interaction.vision.completed": this.counters.visionCompletedCount++; break;
      case "interaction.screen.capture": this.counters.screenCaptureCount++; break;
      case "interaction.screen.revalidated": this.counters.screenRevalidatedCount++; break;
      case "interaction.screen.stale": this.counters.screenStaleCount++; break;
      case "interaction.browser.content.observed": this.counters.browserContentObservedCount++; break;
      case "interaction.file.metadata": this.counters.fileMetadataCount++; break;
      case "interaction.media.inspected": this.counters.mediaInspectedCount++; break;
      case "interaction.injection.detected": this.counters.injectionDetectedCount++; break;
      case "interaction.secret.blocked": this.counters.secretBlockedCount++; break;
      case "interaction.offline.queued": this.counters.offlineQueuedCount++; break;
      case "interaction.authorization.granted": this.counters.authorizationGrantedCount++; break;
      case "interaction.authorization.denied": this.counters.authorizationDeniedCount++; break;
      case "interaction.action.executed": this.counters.actionExecutedCount++; break;
      case "interaction.action.failed": this.counters.actionFailedCount++; break;
      case "interaction.action.cancelled": this.counters.actionCancelledCount++; break;
      case "interaction.checkpoint.created": this.counters.checkpointCreatedCount++; break;
      case "interaction.checkpoint.resumed": this.counters.checkpointResumedCount++; break;
    }
    this.counters.totalEvents++;
  }

  recordBrowserFailure(
    actor: string,
    detail: string,
    opts: {
      agentId?: string;
      agentVersion?: string;
      correlationId?: string;
    } = {},
  ): InteractionEventRecord {
    this.counters.browserFailureCount++;
    this.counters.totalEvents++;
    return this.record(
      "interaction.action.failed",
      actor,
      detail,
      { ...opts, decision: "browser_failure" },
    );
  }

  getCounters(): InteractionCounters {
    return { ...this.counters };
  }

  getMetrics(): InteractionMetrics {
    return {
      interactionLatencyMs: 0,
      actionSuccessRate: this.counters.actionExecutedCount > 0
        ? this.counters.actionExecutedCount / Math.max(1, this.counters.actionExecutedCount + this.counters.actionFailedCount)
        : 0,
      staleStateRejections: this.counters.screenStaleCount,
      authorizationDenials: this.counters.authorizationDeniedCount,
      promptInjectionDetections: this.counters.injectionDetectedCount,
      browserFailures: this.counters.browserFailureCount,
      computerFailures: this.counters.actionFailedCount,
      fileFailures: this.counters.fileMetadataCount,
      resourceLimitRejections: 0,
      checkpointCreates: this.counters.checkpointCreatedCount,
      checkpointResumes: this.counters.checkpointResumedCount,
      offlineQueueDepth: this.counters.offlineQueuedCount,
    };
  }

  getRecords(): readonly InteractionEventRecord[] {
    return this.records;
  }

  getRecordCount(): number {
    return this.records.length;
  }

  reset(): void {
    this.seq = 0;
    this.records.length = 0;
    this.counters = this.zeroCounters();
  }

  getSeq(): number {
    return this.seq;
  }
}
