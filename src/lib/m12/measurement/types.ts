/**
 * M12.3 — Measurement contracts.
 *
 * Measurement is evidence and advisory ranking only. Nothing in this module
 * can authorize a change, mutate a baseline without a human approval, or
 * promote simulated data into production ranking.
 */

import type { Provenance } from "../types";

export const METRIC_AGGREGATIONS = ["MEAN", "P95", "SUM", "COUNT"] as const;

export type MetricAggregation = (typeof METRIC_AGGREGATIONS)[number];

export const METRIC_DIRECTIONS = ["HIGHER_IS_BETTER", "LOWER_IS_BETTER"] as const;

export type MetricDirection = (typeof METRIC_DIRECTIONS)[number];

export interface MetricDefinition {
  readonly metricId: string;
  readonly name: string;
  readonly unit: string;
  readonly aggregation: MetricAggregation;
  readonly direction: MetricDirection;
  readonly environment: string;
  readonly definitionHash: string;
}

export interface MetricPoint {
  readonly pointId: string;
  readonly value: number;
  readonly observedAt: string;
  readonly sampleCount: number;
  readonly provenance: Provenance;
  readonly trusted: boolean;
  readonly sourceExperienceId?: string;
}

export interface MetricSeries {
  readonly seriesId: string;
  readonly projectId: string;
  readonly componentId: string;
  readonly definitionHash: string;
  readonly environment: string;
  readonly points: readonly MetricPoint[];
  readonly sampleCount: number;
  readonly contentHash: string;
}

export interface MetricAggregate {
  readonly value: number;
  readonly sampleCount: number;
  readonly includedPointCount: number;
  readonly excludedPointCount: number;
}

export const METRIC_COMPARISON_VERDICTS = [
  "BENEFIT",
  "REGRESSION",
  "NO_MATERIAL_CHANGE",
  "INCONCLUSIVE",
] as const;

export type MetricComparisonVerdict = (typeof METRIC_COMPARISON_VERDICTS)[number];

export type MetricInconclusiveReason =
  | "VALIDATION_FAILED"
  | "DEFINITION_MISMATCH"
  | "ENVIRONMENT_MISMATCH"
  | "STALE_BASELINE"
  | "INSUFFICIENT_BASELINE_SAMPLES"
  | "INSUFFICIENT_CANDIDATE_SAMPLES";

export interface MetricComparison {
  readonly baselineId: string;
  readonly definitionHash: string;
  readonly baselineValue: number;
  readonly candidateValue: number;
  readonly baselineSampleCount: number;
  readonly candidateSampleCount: number;
  readonly absoluteDelta: number;
  readonly relativeDelta: number;
  readonly direction: MetricDirection;
  readonly verdict: MetricComparisonVerdict;
  readonly inconclusiveReason?: MetricInconclusiveReason;
  readonly reason: string;
  readonly comparedAt: string;
  readonly contentHash: string;
}

export const WEAKNESS_SEVERITIES = ["LOW", "MEDIUM", "HIGH", "CRITICAL"] as const;

export type WeaknessSeverity = (typeof WEAKNESS_SEVERITIES)[number];

export interface WeaknessObservation {
  readonly failureType: string;
  readonly componentId?: string;
  readonly severity: WeaknessSeverity;
  readonly observedAt: string;
  readonly experienceId: string;
  readonly provenance: Provenance;
  readonly trusted: boolean;
  readonly recommendedAction: string;
  readonly tags?: readonly string[];
}

export interface WeaknessRecord {
  readonly weaknessId: string;
  readonly category: string;
  readonly componentId?: string;
  readonly frequency: number;
  readonly severity: WeaknessSeverity;
  readonly recency: number;
  readonly score: number;
  readonly evidenceIds: readonly string[];
  readonly recommendedAction: string;
  readonly provenance: Provenance;
  readonly trusted: boolean;
  readonly createdAt: string;
  readonly contentHash: string;
}

/**
 * Deterministic weakness score formula, exported so reviewers can reproduce
 * ranking without interpreting hidden constants.
 *
 * score = 0.50 * frequency + 0.30 * severity + 0.20 * recency
 *
 * frequency is capped at the configured observation bound, severity is mapped
 * to 0.25/0.50/0.75/1.00, and recency decays linearly over the configured
 * window. Inputs are clamped before scoring.
 */
export const M12_WEAKNESS_FORMULA =
  "score = 0.50*frequency_norm + 0.30*severity_norm + 0.20*recency" as const;
