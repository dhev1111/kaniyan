/**
 * M12.3 — Deterministic benefit/regression comparison.
 *
 * The comparison is fail-closed: definition/environment mismatches are
 * errors, stale baselines and low sample counts produce INCONCLUSIVE, and no
 * statistical significance is claimed beyond directional material change.
 */

import { M12_LIMITS } from "../limits";
import { hashExcluding, m12ContentHash } from "../serialization";
import { m12Fail, m12Ok } from "../types";
import type {
  BaselineReference,
  M12Result,
} from "../types";
import {
  isIsoTimestamp,
  toM12ValidationReport,
  validateBaselineReference,
} from "../validation";
import {
  aggregateMetricSeries,
  validateMetricDefinition,
  validateMetricSeries,
} from "./metrics";
import type {
  MetricAggregate,
  MetricComparison,
  MetricComparisonVerdict,
  MetricDefinition,
  MetricDirection,
  MetricInconclusiveReason,
  MetricSeries,
} from "./types";

export interface MetricComparisonOptions {
  readonly now?: string;
  readonly minimumSamples?: number;
  readonly relativeChangeThreshold?: number;
  readonly staleAfterMs?: number;
}

function validateNow(now: unknown): string {
  return typeof now === "string" && isIsoTimestamp(now)
    ? now
    : new Date().toISOString();
}

function materialThreshold(options: MetricComparisonOptions): number {
  const threshold = options.relativeChangeThreshold ?? M12_LIMITS.METRIC_MIN_RELATIVE_CHANGE;
  return Number.isFinite(threshold) && threshold >= 0
    ? threshold
    : M12_LIMITS.METRIC_MIN_RELATIVE_CHANGE;
}

function minimumSamples(options: MetricComparisonOptions): number {
  const minimum = options.minimumSamples ?? M12_LIMITS.MIN_SAMPLES_FOR_COMPARISON;
  return Number.isInteger(minimum) && minimum > 0
    ? minimum
    : M12_LIMITS.MIN_SAMPLES_FOR_COMPARISON;
}

function staleAfter(options: MetricComparisonOptions): number {
  const staleAfterMs = options.staleAfterMs ?? M12_LIMITS.BASELINE_MAX_AGE_MS;
  return Number.isFinite(staleAfterMs) && staleAfterMs > 0
    ? staleAfterMs
    : M12_LIMITS.BASELINE_MAX_AGE_MS;
}

function inconclusive(
  baseline: BaselineReference,
  definition: MetricDefinition,
  candidate: MetricAggregate,
  reason: MetricInconclusiveReason,
  message: string,
  comparedAt: string
): M12Result<MetricComparison> {
  return m12Ok(buildComparison({
    baseline,
    definition,
    candidateValue: candidate.value,
    candidateSampleCount: candidate.sampleCount,
    verdict: "INCONCLUSIVE",
    inconclusiveReason: reason,
    reason: message,
    comparedAt,
  }));
}

function buildComparison(input: {
  baseline: BaselineReference;
  definition: MetricDefinition;
  candidateValue: number;
  candidateSampleCount: number;
  verdict: MetricComparisonVerdict;
  inconclusiveReason?: MetricInconclusiveReason;
  reason: string;
  comparedAt: string;
}): MetricComparison {
  const absoluteDelta = input.candidateValue - input.baseline.value;
  const denominator = Math.abs(input.baseline.value) || 1;
  const relativeDelta = absoluteDelta / denominator;
  const base = {
    baselineId: input.baseline.baselineId,
    definitionHash: input.definition.definitionHash,
    baselineValue: input.baseline.value,
    candidateValue: input.candidateValue,
    baselineSampleCount: input.baseline.sampleCount,
    candidateSampleCount: input.candidateSampleCount,
    absoluteDelta,
    relativeDelta,
    direction: input.definition.direction,
    verdict: input.verdict,
    inconclusiveReason: input.inconclusiveReason,
    reason: input.reason,
    comparedAt: input.comparedAt,
  };
  return {
    ...base,
    contentHash: hashExcluding(base as unknown as Record<string, unknown>, ["contentHash"]),
  };
}

function directionalVerdict(
  baselineValue: number,
  candidateValue: number,
  direction: MetricDirection,
  threshold: number
): MetricComparisonVerdict {
  const delta = candidateValue - baselineValue;
  if (Math.abs(delta) <= Math.max(Math.abs(baselineValue) * threshold, 0)) {
    return "NO_MATERIAL_CHANGE";
  }
  const beneficial = direction === "HIGHER_IS_BETTER" ? delta > 0 : delta < 0;
  return beneficial ? "BENEFIT" : "REGRESSION";
}

export function compareMetricToBaseline(
  baseline: unknown,
  definition: unknown,
  series: unknown,
  options: MetricComparisonOptions = {}
): M12Result<MetricComparison> {
  const baselineReport = validateBaselineReference(baseline);
  if (!baselineReport.ok) {
    return m12Fail(
      "VALIDATION_FAILED",
      baselineReport.issues.map((entry) => `${entry.path}: ${entry.message}`).join("; ")
    );
  }
  const definitionReport = validateMetricDefinition(definition);
  if (!definitionReport.ok) {
    return m12Fail(
      "VALIDATION_FAILED",
      definitionReport.issues.map((entry) => `${entry.path}: ${entry.message}`).join("; ")
    );
  }
  const seriesReport = validateMetricSeries(series);
  if (!seriesReport.ok) {
    return m12Fail(
      "VALIDATION_FAILED",
      seriesReport.issues.map((entry) => `${entry.path}: ${entry.message}`).join("; ")
    );
  }

  const frozenBaseline = baseline as BaselineReference;
  const metricDefinition = definition as MetricDefinition;
  const metricSeries = series as MetricSeries;

  if (
    frozenBaseline.definitionHash !== metricDefinition.definitionHash ||
    metricSeries.definitionHash !== metricDefinition.definitionHash
  ) {
    return m12Fail("VALIDATION_FAILED", "baseline, definition and series hashes must match");
  }
  if (
    frozenBaseline.projectId !== metricSeries.projectId ||
    frozenBaseline.componentId !== metricSeries.componentId ||
    frozenBaseline.metric !== metricDefinition.name
  ) {
    return m12Fail(
      "VALIDATION_FAILED",
      "baseline, series and definition must describe the same project, component and metric"
    );
  }
  if (metricSeries.environment !== metricDefinition.environment) {
    return m12Fail(
      "VALIDATION_FAILED",
      "metric series environment does not match the frozen definition"
    );
  }

  const comparedAt = validateNow(options.now);
  const threshold = materialThreshold(options);
  const aggregate = aggregateMetricSeries(metricSeries, metricDefinition);
  if (!aggregate.ok) return aggregate;

  const staleAfterMs = staleAfter(options);
  if (!isIsoTimestamp(frozenBaseline.frozenAt)) {
    return m12Fail("VALIDATION_FAILED", "baseline frozenAt must be an ISO-8601 UTC timestamp");
  }
  if (
    Date.parse(comparedAt) - Date.parse(frozenBaseline.frozenAt) > staleAfterMs
  ) {
    return inconclusive(
      frozenBaseline,
      metricDefinition,
      aggregate.data,
      "STALE_BASELINE",
      "baseline is older than the configured freshness window",
      comparedAt
    );
  }

  const minimum = minimumSamples(options);
  if (frozenBaseline.sampleCount < minimum) {
    return inconclusive(
      frozenBaseline,
      metricDefinition,
      aggregate.data,
      "INSUFFICIENT_BASELINE_SAMPLES",
      `baseline has fewer than ${minimum} samples`,
      comparedAt
    );
  }
  if (aggregate.data.sampleCount < minimum) {
    return inconclusive(
      frozenBaseline,
      metricDefinition,
      aggregate.data,
      "INSUFFICIENT_CANDIDATE_SAMPLES",
      `candidate has fewer than ${minimum} samples`,
      comparedAt
    );
  }

  const verdict = directionalVerdict(
    frozenBaseline.value,
    aggregate.data.value,
    metricDefinition.direction,
    threshold
  );
  const reason =
    verdict === "BENEFIT"
      ? "candidate shows material benefit against the frozen baseline"
      : verdict === "REGRESSION"
        ? "candidate shows material regression against the frozen baseline"
        : "candidate is within the material-change threshold";

  return m12Ok(
    buildComparison({
      baseline: frozenBaseline,
      definition: metricDefinition,
      candidateValue: aggregate.data.value,
      candidateSampleCount: aggregate.data.sampleCount,
      verdict,
      reason,
      comparedAt,
    })
  );
}

/** Total verifier used by persisted ledgers/tests. */
export function verifyMetricComparison(value: unknown): boolean {
  const report = validateMetricComparison(value);
  return report.ok;
}

function validateMetricComparison(value: unknown): ReturnType<typeof toM12ValidationReport> {
  const issues: Parameters<typeof toM12ValidationReport>[0] = [];
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    issues.push({ path: "comparison", message: "must be an object" });
    return toM12ValidationReport(issues);
  }
  const record = value as Record<string, unknown>;
  const allowed = [
    "baselineId",
    "definitionHash",
    "baselineValue",
    "candidateValue",
    "baselineSampleCount",
    "candidateSampleCount",
    "absoluteDelta",
    "relativeDelta",
    "direction",
    "verdict",
    "inconclusiveReason",
    "reason",
    "comparedAt",
    "contentHash",
  ];
  for (const key of Object.keys(record)) {
    if (!allowed.includes(key)) {
      issues.push({ path: `comparison.${key}`, message: "unknown field is not permitted" });
    }
  }
  if (typeof record.contentHash !== "string" || !/^[a-f0-9]{64}$/.test(record.contentHash)) {
    issues.push({ path: "comparison.contentHash", message: "invalid SHA-256 digest" });
  } else {
    try {
      const expected = m12ContentHash({ ...record, contentHash: undefined });
      if (expected !== record.contentHash) {
        issues.push({ path: "comparison.contentHash", message: "content hash mismatch" });
      }
    } catch {
      issues.push({ path: "comparison.contentHash", message: "content hash could not be derived" });
    }
  }
  return toM12ValidationReport(issues);
}
