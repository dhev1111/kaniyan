/**
 * M12.3 — Human-approved baseline registry.
 *
 * Baselines are immutable records. Freezing or updating one requires a human
 * approver; AI actors are rejected. Updates create a new immutable baseline
 * bound to the previous content hash, never in-place mutation.
 */

import { M12_LIMITS } from "../limits";
import { hashEquals, m12ContentHash } from "../serialization";
import { m12Fail, m12Ok } from "../types";
import type {
  BaselineReference,
  M11Actor,
  M12Result,
} from "../types";
import {
  isIsoTimestamp,
  validateBaselineReference,
  validateM12Actor,
} from "../validation";

export interface BaselineUpdateInput {
  readonly baselineId: string;
  readonly projectId: string;
  readonly componentId: string;
  readonly metric: string;
  readonly definitionHash: string;
  readonly value: number;
  readonly sampleCount: number;
  readonly frozenAt: string;
}

export interface BaselineRegistry {
  freeze(
    input: BaselineUpdateInput,
    approver: M11Actor,
    now?: string
  ): M12Result<BaselineReference>;
  update(
    input: BaselineUpdateInput,
    approver: M11Actor,
    expectedContentHash: string,
    now?: string
  ): M12Result<BaselineReference>;
  getLatest(projectId: string, componentId: string, metric: string): BaselineReference | undefined;
  getByContentHash(contentHash: string): BaselineReference | undefined;
  list(): readonly BaselineReference[];
  verify(baseline: unknown): boolean;
  isStale(baseline: BaselineReference, now?: string): boolean;
}

function metricKey(input: {
  projectId: string;
  componentId: string;
  metric: string;
}): string {
  return `${input.projectId}:${input.componentId}:${input.metric}`;
}

function cloneBaseline(baseline: BaselineReference): BaselineReference {
  return JSON.parse(JSON.stringify(baseline)) as BaselineReference;
}

function isHumanApprover(approver: unknown): approver is M11Actor {
  if (approver === null || typeof approver !== "object" || Array.isArray(approver)) {
    return false;
  }
  const report = validateM12Actor(approver, "approver");
  return report.ok && (approver as M11Actor).kind === "human";
}

function buildBaseline(
  input: BaselineUpdateInput,
  approver: M11Actor,
  now?: string
): M12Result<BaselineReference> {
  if (!isHumanApprover(approver)) {
    return m12Fail("UNAUTHORIZED", "baseline approval requires a human actor");
  }
  if (!isIsoTimestamp(input.frozenAt)) {
    return m12Fail("VALIDATION_FAILED", "baseline frozenAt must be an ISO-8601 UTC timestamp");
  }
  const nowValue = now ?? new Date().toISOString();
  if (!isIsoTimestamp(nowValue)) {
    return m12Fail("VALIDATION_FAILED", "now must be an ISO-8601 UTC timestamp");
  }
  if (Date.parse(input.frozenAt) > Date.parse(nowValue)) {
    return m12Fail("VALIDATION_FAILED", "baseline cannot be frozen in the future");
  }
  if (
    typeof input.sampleCount !== "number" ||
    !Number.isInteger(input.sampleCount) ||
    input.sampleCount <= 0 ||
    input.sampleCount > M12_LIMITS.MAX_SAMPLE_COUNT
  ) {
    return m12Fail(
      "VALIDATION_FAILED",
      `baseline sampleCount must be an integer between 1 and ${M12_LIMITS.MAX_SAMPLE_COUNT}`
    );
  }
  if (typeof input.value !== "number" || !Number.isFinite(input.value)) {
    return m12Fail("VALIDATION_FAILED", "baseline value must be a finite number");
  }

  const base = {
    baselineId: input.baselineId,
    projectId: input.projectId,
    componentId: input.componentId,
    metric: input.metric,
    definitionHash: input.definitionHash,
    value: input.value,
    sampleCount: input.sampleCount,
    frozenAt: input.frozenAt,
    approvedBy: approver.id,
  };
  const baseline: BaselineReference = {
    ...base,
    contentHash: m12ContentHash(base),
  };
  const report = validateBaselineReference(baseline);
  if (!report.ok) {
    return m12Fail(
      "VALIDATION_FAILED",
      report.issues.map((entry) => `${entry.path}: ${entry.message}`).join("; ")
    );
  }
  return m12Ok(baseline);
}

export function createBaselineRegistry(): BaselineRegistry {
  const baselines = new Map<string, BaselineReference>();
  const latestByMetric = new Map<string, BaselineReference>();

  function findLatestByContentHash(contentHash: string): BaselineReference | undefined {
    for (const baseline of baselines.values()) {
      if (hashEquals(baseline.contentHash, contentHash)) return baseline;
    }
    return undefined;
  }

  return {
    freeze(input, approver, now) {
      const built = buildBaseline(input, approver, now);
      if (!built.ok) return built;
      const key = metricKey(built.data);
      if (latestByMetric.has(key)) {
        return m12Fail("CONFLICT", "a baseline already exists for this metric");
      }
      if (baselines.has(built.data.baselineId)) {
        return m12Fail("DUPLICATE", `baseline "${built.data.baselineId}" already exists`);
      }
      baselines.set(built.data.baselineId, cloneBaseline(built.data));
      latestByMetric.set(key, cloneBaseline(built.data));
      return m12Ok(cloneBaseline(built.data));
    },

    update(input, approver, expectedContentHash, now) {
      const current = findLatestByContentHash(expectedContentHash);
      if (current === undefined) {
        return m12Fail("NOT_FOUND", "expected baseline content hash was not found");
      }
      const currentKey = metricKey(current);
      const nextKey = metricKey(input);
      if (currentKey !== nextKey) {
        return m12Fail("CONFLICT", "baseline update cannot change project, component or metric");
      }
      if (input.baselineId === current.baselineId) {
        return m12Fail("CONFLICT", "baseline update must create a new immutable baseline id");
      }
      const built = buildBaseline(input, approver, now);
      if (!built.ok) return built;
      if (baselines.has(built.data.baselineId)) {
        return m12Fail("DUPLICATE", `baseline "${built.data.baselineId}" already exists`);
      }
      baselines.set(built.data.baselineId, cloneBaseline(built.data));
      latestByMetric.set(nextKey, cloneBaseline(built.data));
      return m12Ok(cloneBaseline(built.data));
    },

    getLatest(projectId, componentId, metric) {
      const found = latestByMetric.get(metricKey({ projectId, componentId, metric }));
      return found === undefined ? undefined : cloneBaseline(found);
    },

    getByContentHash(contentHash) {
      const found = findLatestByContentHash(contentHash);
      return found === undefined ? undefined : cloneBaseline(found);
    },

    list() {
      return [...baselines.values()]
        .sort((left, right) => {
          if (left.frozenAt !== right.frozenAt) {
            return right.frozenAt > left.frozenAt ? 1 : -1;
          }
          return left.baselineId < right.baselineId ? -1 : left.baselineId > right.baselineId ? 1 : 0;
        })
        .map((baseline) => cloneBaseline(baseline));
    },

    verify(baseline) {
      if (!isPlainObject(baseline)) return false;
      const report = validateBaselineReference(baseline);
      return report.ok && typeof baseline.approvedBy === "string" && baseline.approvedBy.length > 0;
    },

    isStale(baseline, now) {
      const nowValue = now ?? new Date().toISOString();
      if (!isIsoTimestamp(nowValue) || !isIsoTimestamp(baseline.frozenAt)) return true;
      return Date.parse(nowValue) - Date.parse(baseline.frozenAt) > M12_LIMITS.BASELINE_MAX_AGE_MS;
    },
  };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

/** Convenience verifier for a standalone baseline record. */
export function verifyBaselineRecord(value: unknown): boolean {
  if (!isPlainObject(value)) return false;
  const report = validateBaselineReference(value);
  return (
    report.ok &&
    typeof value.approvedBy === "string" &&
    value.approvedBy.length > 0
  );
}
