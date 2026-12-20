/**
 * M12.3 — Metric definitions, bounded series and deterministic aggregation.
 *
 * Aggregations are computed from declared points only. Production aggregation
 * excludes simulated/untrusted points by default; the exclusion count is
 * reported so callers cannot mistake partial data for a full sample.
 */

import { M12_LIMITS } from "../limits";
import { hashExcluding } from "../serialization";
import { m12Fail, m12Ok } from "../types";
import type { M12Result, Provenance } from "../types";
import {
  isIsoTimestamp,
  isPlainObject,
  isSha256Hex,
  toM12ValidationReport,
} from "../validation";
import type { M12ValidationIssue, M12ValidationReport } from "../validation";
import {
  METRIC_AGGREGATIONS,
  METRIC_DIRECTIONS,
} from "./types";
import type {
  MetricAggregate,
  MetricAggregation,
  MetricDefinition,
  MetricDirection,
  MetricPoint,
  MetricSeries,
} from "./types";

export interface MetricDefinitionInput {
  readonly metricId: string;
  readonly name: string;
  readonly unit: string;
  readonly aggregation: MetricAggregation;
  readonly direction: MetricDirection;
  readonly environment: string;
}

export interface MetricSeriesInput {
  readonly seriesId: string;
  readonly projectId: string;
  readonly componentId: string;
  readonly definitionHash: string;
  readonly environment: string;
  readonly points: readonly MetricPoint[];
}

export interface MetricAggregateOptions {
  readonly trustedProductionOnly?: boolean;
}

function issue(
  issues: M12ValidationIssue[],
  path: string,
  message: string
): void {
  issues.push({ path, message });
}

function checkObject(
  issues: M12ValidationIssue[],
  path: string,
  value: unknown
): value is Record<string, unknown> {
  if (!isPlainObject(value)) {
    issue(issues, path, "must be a plain object");
    return false;
  }
  return true;
}

function checkKnownKeys(
  issues: M12ValidationIssue[],
  path: string,
  value: Record<string, unknown>,
  allowed: readonly string[]
): void {
  const allowedSet = new Set(allowed);
  for (const key of Object.keys(value)) {
    if (!allowedSet.has(key)) {
      issue(issues, `${path}.${key}`, "unknown field is not permitted");
    }
  }
}

function checkBoundedString(
  issues: M12ValidationIssue[],
  path: string,
  value: unknown,
  maxChars: number
): boolean {
  if (typeof value !== "string" || value.trim().length === 0 || value.length > maxChars) {
    issue(issues, path, `must be a non-empty string of at most ${maxChars} characters`);
    return false;
  }
  return true;
}

function checkId(
  issues: M12ValidationIssue[],
  path: string,
  value: unknown
): boolean {
  return checkBoundedString(issues, path, value, M12_LIMITS.MAX_ID_CHARS);
}

function isAggregation(value: unknown): value is MetricAggregation {
  return typeof value === "string" && (METRIC_AGGREGATIONS as readonly string[]).includes(value);
}

function isDirection(value: unknown): value is MetricDirection {
  return typeof value === "string" && (METRIC_DIRECTIONS as readonly string[]).includes(value);
}

function isProvenance(value: unknown): value is Provenance {
  return value === "production" || value === "simulated";
}

function validatePoint(
  value: unknown,
  path = "point"
): M12ValidationReport {
  const issues: M12ValidationIssue[] = [];
  if (!checkObject(issues, path, value)) return toM12ValidationReport(issues);
  checkKnownKeys(
    issues,
    path,
    value,
    ["pointId", "value", "observedAt", "sampleCount", "provenance", "trusted", "sourceExperienceId"]
  );

  checkId(issues, `${path}.pointId`, value.pointId);
  if (typeof value.value !== "number" || !Number.isFinite(value.value)) {
    issue(issues, `${path}.value`, "must be a finite number");
  }
  if (!isIsoTimestamp(value.observedAt)) {
    issue(issues, `${path}.observedAt`, "must be an ISO-8601 UTC timestamp");
  }
  if (
    typeof value.sampleCount !== "number" ||
    !Number.isInteger(value.sampleCount) ||
    value.sampleCount <= 0 ||
    value.sampleCount > M12_LIMITS.MAX_SAMPLE_COUNT
  ) {
    issue(
      issues,
      `${path}.sampleCount`,
      `must be an integer between 1 and ${M12_LIMITS.MAX_SAMPLE_COUNT}`
    );
  }
  if (!isProvenance(value.provenance)) {
    issue(issues, `${path}.provenance`, "must be production or simulated");
  }
  if (typeof value.trusted !== "boolean") {
    issue(issues, `${path}.trusted`, "must be a boolean");
  }
  if (value.provenance === "simulated" && value.trusted === true) {
    issue(issues, `${path}.trusted`, "simulated metric points can never be trusted");
  }
  if (value.sourceExperienceId !== undefined) {
    checkId(issues, `${path}.sourceExperienceId`, value.sourceExperienceId);
  }
  return toM12ValidationReport(issues);
}

function validatePoints(
  value: unknown,
  path = "points"
): { report: M12ValidationReport; points: MetricPoint[]; sampleCount: number } {
  const issues: M12ValidationIssue[] = [];
  const points: MetricPoint[] = [];
  if (!Array.isArray(value)) {
    issue(issues, path, "must be an array of metric points");
    return { report: toM12ValidationReport(issues), points, sampleCount: 0 };
  }
  if (value.length > M12_LIMITS.MAX_METRIC_POINTS) {
    issue(issues, path, `exceeds ${M12_LIMITS.MAX_METRIC_POINTS} metric points`);
    return { report: toM12ValidationReport(issues), points, sampleCount: 0 };
  }

  const seen = new Set<string>();
  let sampleCount = 0;
  value.forEach((entry, index) => {
    const pointPath = `${path}[${index}]`;
    const pointIssues = validatePoint(entry, pointPath);
    issues.push(...pointIssues.issues);
    if (!isPlainObject(entry) || typeof entry.pointId !== "string") return;
    if (seen.has(entry.pointId)) {
      issue(issues, `${pointPath}.pointId`, "duplicate metric point id");
      return;
    }
    seen.add(entry.pointId);
    points.push(entry as unknown as MetricPoint);
    sampleCount += typeof entry.sampleCount === "number" ? entry.sampleCount : 0;
  });
  if (sampleCount > M12_LIMITS.MAX_SAMPLE_COUNT) {
    issue(issues, path, `exceeds ${M12_LIMITS.MAX_SAMPLE_COUNT} samples`);
  }
  return { report: toM12ValidationReport(issues), points, sampleCount };
}

export function computeMetricDefinitionHash(
  definition: Omit<MetricDefinition, "definitionHash"> | MetricDefinition
): string {
  return hashExcluding(definition as unknown as Record<string, unknown>, ["definitionHash"]);
}

export function computeMetricSeriesContentHash(
  series: Omit<MetricSeries, "contentHash"> | MetricSeries
): string {
  return hashExcluding(series as unknown as Record<string, unknown>, ["contentHash"]);
}

export function validateMetricDefinition(
  value: unknown,
  path = "metricDefinition"
): M12ValidationReport {
  const issues: M12ValidationIssue[] = [];
  if (!checkObject(issues, path, value)) return toM12ValidationReport(issues);
  checkKnownKeys(
    issues,
    path,
    value,
    ["metricId", "name", "unit", "aggregation", "direction", "environment", "definitionHash"]
  );

  checkId(issues, `${path}.metricId`, value.metricId);
  checkBoundedString(issues, `${path}.name`, value.name, M12_LIMITS.MAX_METRIC_NAME_CHARS);
  checkBoundedString(issues, `${path}.unit`, value.unit, M12_LIMITS.MAX_METRIC_UNIT_CHARS);
  if (!isAggregation(value.aggregation)) {
    issue(issues, `${path}.aggregation`, "unknown metric aggregation");
  }
  if (!isDirection(value.direction)) {
    issue(issues, `${path}.direction`, "unknown metric direction");
  }
  checkBoundedString(
    issues,
    `${path}.environment`,
    value.environment,
    M12_LIMITS.MAX_ID_CHARS
  );
  if (!isSha256Hex(value.definitionHash)) {
    issue(
      issues,
      `${path}.definitionHash`,
      "must be a lowercase 64-character SHA-256 hex digest"
    );
  } else {
    try {
      const expected = computeMetricDefinitionHash(value as unknown as MetricDefinition);
      if (expected !== value.definitionHash) {
        issue(issues, `${path}.definitionHash`, "definition hash does not match the definition");
      }
    } catch {
      issue(issues, `${path}.definitionHash`, "definition could not be re-derived safely");
    }
  }
  return toM12ValidationReport(issues);
}

export function createMetricDefinition(
  input: MetricDefinitionInput
): M12Result<MetricDefinition> {
  if (!isPlainObject(input)) {
    return m12Fail("VALIDATION_FAILED", "metric definition input must be an object");
  }
  const base = {
    metricId: input.metricId,
    name: input.name,
    unit: input.unit,
    aggregation: input.aggregation,
    direction: input.direction,
    environment: input.environment,
  };
  const definition: MetricDefinition = {
    ...base,
    definitionHash: computeMetricDefinitionHash(base),
  };
  const report = validateMetricDefinition(definition);
  if (!report.ok) {
    return m12Fail(
      "VALIDATION_FAILED",
      report.issues.map((entry) => `${entry.path}: ${entry.message}`).join("; ")
    );
  }
  return m12Ok(definition);
}

export function validateMetricSeries(
  value: unknown,
  path = "metricSeries"
): M12ValidationReport {
  const issues: M12ValidationIssue[] = [];
  if (!checkObject(issues, path, value)) return toM12ValidationReport(issues);
  checkKnownKeys(
    issues,
    path,
    value,
    [
      "seriesId",
      "projectId",
      "componentId",
      "definitionHash",
      "environment",
      "points",
      "sampleCount",
      "contentHash",
    ]
  );

  checkId(issues, `${path}.seriesId`, value.seriesId);
  checkId(issues, `${path}.projectId`, value.projectId);
  checkId(issues, `${path}.componentId`, value.componentId);
  checkBoundedString(
    issues,
    `${path}.environment`,
    value.environment,
    M12_LIMITS.MAX_ID_CHARS
  );
  if (!isSha256Hex(value.definitionHash)) {
    issue(
      issues,
      `${path}.definitionHash`,
      "must be a lowercase 64-character SHA-256 hex digest"
    );
  }

  const pointResult = validatePoints(value.points, `${path}.points`);
  issues.push(...pointResult.report.issues);
  if (
    typeof value.sampleCount !== "number" ||
    !Number.isInteger(value.sampleCount) ||
    value.sampleCount < 0 ||
    value.sampleCount > M12_LIMITS.MAX_SAMPLE_COUNT
  ) {
    issue(issues, `${path}.sampleCount`, "must be a bounded non-negative integer");
  } else if (value.sampleCount !== pointResult.sampleCount) {
    issue(issues, `${path}.sampleCount`, "sample count does not match its points");
  }

  if (!isSha256Hex(value.contentHash)) {
    issue(
      issues,
      `${path}.contentHash`,
      "must be a lowercase 64-character SHA-256 hex digest"
    );
  } else {
    try {
      const expected = computeMetricSeriesContentHash(value as unknown as MetricSeries);
      if (expected !== value.contentHash) {
        issue(issues, `${path}.contentHash`, "content hash does not match the series");
      }
    } catch {
      issue(issues, `${path}.contentHash`, "series could not be re-derived safely");
    }
  }

  return toM12ValidationReport(issues);
}

export function createMetricSeries(
  input: MetricSeriesInput
): M12Result<MetricSeries> {
  if (!isPlainObject(input)) {
    return m12Fail("VALIDATION_FAILED", "metric series input must be an object");
  }
  const pointValidation = validatePoints(input.points, "points");
  if (!pointValidation.report.ok) {
    return m12Fail(
      "VALIDATION_FAILED",
      pointValidation.report.issues
        .map((entry) => `${entry.path}: ${entry.message}`)
        .join("; ")
    );
  }
  const base = {
    seriesId: input.seriesId,
    projectId: input.projectId,
    componentId: input.componentId,
    definitionHash: input.definitionHash,
    environment: input.environment,
    points: pointValidation.points,
    sampleCount: pointValidation.sampleCount,
  };
  const series: MetricSeries = {
    ...base,
    contentHash: computeMetricSeriesContentHash(base),
  };
  const report = validateMetricSeries(series);
  if (!report.ok) {
    return m12Fail(
      "VALIDATION_FAILED",
      report.issues.map((entry) => `${entry.path}: ${entry.message}`).join("; ")
    );
  }
  return m12Ok(series);
}

function weightedQuantile(
  points: readonly MetricPoint[],
  quantile: number
): number {
  const sorted = [...points].sort((left, right) => {
    if (left.value !== right.value) return left.value - right.value;
    if (left.observedAt !== right.observedAt) {
      return left.observedAt < right.observedAt ? -1 : 1;
    }
    return left.pointId < right.pointId ? -1 : left.pointId > right.pointId ? 1 : 0;
  });
  const total = sorted.reduce((sum, point) => sum + point.sampleCount, 0);
  if (total <= 0) return 0;
  const target = quantile * total;
  let cumulative = 0;
  for (const point of sorted) {
    cumulative += point.sampleCount;
    if (cumulative >= target) return point.value;
  }
  return sorted[sorted.length - 1].value;
}

export function aggregateMetricSeries(
  series: unknown,
  definition: unknown,
  options: MetricAggregateOptions = {}
): M12Result<MetricAggregate> {
  const seriesReport = validateMetricSeries(series);
  if (!seriesReport.ok) {
    return m12Fail(
      "VALIDATION_FAILED",
      seriesReport.issues.map((entry) => `${entry.path}: ${entry.message}`).join("; ")
    );
  }
  const definitionReport = validateMetricDefinition(definition);
  if (!definitionReport.ok) {
    return m12Fail(
      "VALIDATION_FAILED",
      definitionReport.issues.map((entry) => `${entry.path}: ${entry.message}`).join("; ")
    );
  }
  const metricSeries = series as MetricSeries;
  const metricDefinition = definition as MetricDefinition;
  if (metricSeries.definitionHash !== metricDefinition.definitionHash) {
    return m12Fail("VALIDATION_FAILED", "series and metric definition hashes do not match");
  }

  const productionOnly = options.trustedProductionOnly !== false;
  const included: MetricPoint[] = [];
  let excluded = 0;
  for (const point of metricSeries.points) {
    const production = point.provenance === "production" && point.trusted;
    if (productionOnly && !production) {
      excluded += 1;
      continue;
    }
    included.push(point);
  }

  if (included.length === 0) {
    return m12Ok({
      value: 0,
      sampleCount: 0,
      includedPointCount: 0,
      excludedPointCount: excluded,
    });
  }

  const sampleCount = included.reduce((sum, point) => sum + point.sampleCount, 0);
  let value: number;
  switch (metricDefinition.aggregation) {
    case "MEAN":
      value =
        sampleCount === 0
          ? 0
          : included.reduce((sum, point) => sum + point.value * point.sampleCount, 0) /
            sampleCount;
      break;
    case "P95":
      value = weightedQuantile(included, 0.95);
      break;
    case "SUM":
      value = included.reduce((sum, point) => sum + point.value, 0);
      break;
    case "COUNT":
      value = included.length;
      break;
    default:
      return m12Fail("VALIDATION_FAILED", "unknown metric aggregation");
  }

  if (!Number.isFinite(value)) {
    return m12Fail("OPERATION_FAILED", "metric aggregation produced a non-finite value");
  }
  return m12Ok({
    value,
    sampleCount,
    includedPointCount: included.length,
    excludedPointCount: excluded,
  });
}
