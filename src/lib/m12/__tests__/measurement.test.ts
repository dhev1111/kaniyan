/**
 * M12.3 — Measurement tests: human-approved baselines, metric series,
 * sample-honest regression/benefit comparison, and deterministic weakness
 * ranking that never promotes simulated evidence into production ranking.
 */

import {
  M12_LIMITS,
  M12_WEAKNESS_FORMULA,
  aggregateMetricSeries,
  clusterWeaknesses,
  compareMetricToBaseline,
  createBaselineRegistry,
  createMetricDefinition,
  createMetricSeries,
  hashExcluding,
  rankWeaknesses,
  validateWeaknessRecord,
  verifyBaselineRecord,
  verifyMetricComparison,
} from "@/lib/m12";
import type {
  BaselineUpdateInput,
  MetricDefinitionInput,
  MetricPoint,
  MetricSeriesInput,
  WeaknessObservation,
} from "@/lib/m12";
import { AI_ACTOR, HUMAN_USER, NOW } from "./fixtures";

const FRESH_FROZEN_AT = "2026-11-25T00:00:00.000Z";
const STALE_FROZEN_AT = "2026-10-01T00:00:00.000Z";

function definitionInput(overrides: Partial<MetricDefinitionInput> = {}): MetricDefinitionInput {
  return {
    metricId: "metric-success-rate",
    name: "success_rate",
    unit: "ratio",
    aggregation: "MEAN",
    direction: "HIGHER_IS_BETTER",
    environment: "production",
    ...overrides,
  };
}

function baselineInput(overrides: Partial<BaselineUpdateInput> = {}): BaselineUpdateInput {
  return {
    baselineId: "baseline-1",
    projectId: "project-1",
    componentId: "feature-a",
    metric: "success_rate",
    definitionHash: "0".repeat(64),
    value: 100,
    sampleCount: 60,
    frozenAt: FRESH_FROZEN_AT,
    ...overrides,
  };
}

let pointSequence = 0;

function makePoints(
  count: number,
  value: number,
  overrides: Partial<MetricPoint> = {}
): MetricPoint[] {
  return Array.from({ length: count }, () => {
    pointSequence += 1;
    return {
      pointId: `point-${String(pointSequence).padStart(4, "0")}`,
      value,
      observedAt: NOW,
      sampleCount: 1,
      provenance: "production" as const,
      trusted: true,
      ...overrides,
    };
  });
}

function buildDefinition(overrides: Partial<MetricDefinitionInput> = {}) {
  const result = createMetricDefinition(definitionInput(overrides));
  if (!result.ok) throw new Error(result.error.message);
  return result.data;
}

function buildSeries(
  definitionHash: string,
  points: MetricPoint[],
  overrides: Partial<Omit<MetricSeriesInput, "points">> = {}
) {
  const result = createMetricSeries({
    seriesId: "series-1",
    projectId: "project-1",
    componentId: "feature-a",
    definitionHash,
    environment: "production",
    points,
    ...overrides,
  });
  if (!result.ok) throw new Error(result.error.message);
  return result.data;
}

function buildFrozenBaseline(
  definitionHash: string,
  overrides: Partial<BaselineUpdateInput> = {}
) {
  const registry = createBaselineRegistry();
  const result = registry.freeze(
    baselineInput({ definitionHash, ...overrides }),
    HUMAN_USER,
    NOW
  );
  if (!result.ok) throw new Error(result.error.message);
  return { registry, baseline: result.data };
}

describe("M12.3 baseline registry", () => {
  it("freezes baselines only for human approvers", () => {
    const registry = createBaselineRegistry();
    const rejected = registry.freeze(baselineInput({ definitionHash: "a".repeat(64) }), AI_ACTOR, NOW);
    expect(rejected.ok).toBe(false);
    if (!rejected.ok) expect(rejected.error.code).toBe("UNAUTHORIZED");

    const frozen = registry.freeze(baselineInput({ definitionHash: "a".repeat(64) }), HUMAN_USER, NOW);
    expect(frozen.ok).toBe(true);
    if (!frozen.ok) return;
    expect(frozen.data.approvedBy).toBe(HUMAN_USER.id);
    expect(verifyBaselineRecord(frozen.data)).toBe(true);
    expect(registry.getLatest("project-1", "feature-a", "success_rate")?.contentHash).toBe(
      frozen.data.contentHash
    );
  });

  it("keeps baselines immutable across updates and binds them by content hash", () => {
    const registry = createBaselineRegistry();
    const first = registry.freeze(baselineInput({ definitionHash: "b".repeat(64) }), HUMAN_USER, NOW);
    expect(first.ok).toBe(true);
    if (!first.ok) return;

    const missing = registry.update(
      baselineInput({ baselineId: "baseline-2", definitionHash: "b".repeat(64) }),
      HUMAN_USER,
      "f".repeat(64),
      NOW
    );
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.error.code).toBe("NOT_FOUND");

    const sameMetric = registry.update(
      baselineInput({
        baselineId: "baseline-2",
        metric: "other_metric",
        definitionHash: "b".repeat(64),
      }),
      HUMAN_USER,
      first.data.contentHash,
      NOW
    );
    expect(sameMetric.ok).toBe(false);
    if (!sameMetric.ok) expect(sameMetric.error.code).toBe("CONFLICT");

    const updated = registry.update(
      baselineInput({ baselineId: "baseline-2", value: 120, definitionHash: "b".repeat(64) }),
      HUMAN_USER,
      first.data.contentHash,
      NOW
    );
    expect(updated.ok).toBe(true);
    if (!updated.ok) return;
    expect(updated.data.contentHash).not.toBe(first.data.contentHash);
    expect(registry.getByContentHash(first.data.contentHash)?.baselineId).toBe("baseline-1");
    expect(registry.getLatest("project-1", "feature-a", "success_rate")?.baselineId).toBe(
      "baseline-2"
    );
    expect(registry.list().map((entry) => entry.baselineId)).toEqual(["baseline-1", "baseline-2"]);
  });

  it("rejects duplicate ids and duplicate metric baselines", () => {
    const registry = createBaselineRegistry();
    const first = registry.freeze(baselineInput({ definitionHash: "c".repeat(64) }), HUMAN_USER, NOW);
    expect(first.ok).toBe(true);

    const duplicateId = registry.freeze(
      baselineInput({ baselineId: "baseline-1", metric: "other_metric", definitionHash: "c".repeat(64) }),
      HUMAN_USER,
      NOW
    );
    expect(duplicateId.ok).toBe(false);
    if (!duplicateId.ok) expect(duplicateId.error.code).toBe("DUPLICATE");

    const duplicateMetric = registry.freeze(
      baselineInput({ baselineId: "baseline-9", definitionHash: "c".repeat(64) }),
      HUMAN_USER,
      NOW
    );
    expect(duplicateMetric.ok).toBe(false);
    if (!duplicateMetric.ok) expect(duplicateMetric.error.code).toBe("CONFLICT");
  });

  it("detects stale baselines against the frozen freshness window", () => {
    const registry = createBaselineRegistry();
    const fresh = registry.freeze(
      baselineInput({ definitionHash: "d".repeat(64) }),
      HUMAN_USER,
      NOW
    );
    expect(fresh.ok).toBe(true);
    if (!fresh.ok) return;
    expect(registry.isStale(fresh.data, NOW)).toBe(false);
    expect(registry.isStale(fresh.data, "2027-01-01T00:00:00.000Z")).toBe(true);

    const { registry: staleRegistry } = buildFrozenBaseline("d".repeat(64), {
      baselineId: "baseline-stale",
      frozenAt: STALE_FROZEN_AT,
    });
    const stale = staleRegistry.getLatest("project-1", "feature-a", "success_rate");
    expect(stale).toBeDefined();
    if (stale === undefined) return;
    expect(staleRegistry.isStale(stale, NOW)).toBe(true);
    expect(Date.parse(NOW) - Date.parse(STALE_FROZEN_AT)).toBeGreaterThan(
      M12_LIMITS.BASELINE_MAX_AGE_MS
    );
  });
});

describe("M12.3 metric definitions and series", () => {
  it("derives deterministic definition hashes and rejects tampering", () => {
    const first = buildDefinition();
    const second = buildDefinition();
    expect(first.definitionHash).toBe(second.definitionHash);
    expect(first.definitionHash).toMatch(/^[a-f0-9]{64}$/);

    const tampered = { ...first, name: "renamed" };
    const { definitionHash, ...rest } = tampered;
    expect(definitionHash).not.toBe(hashExcluding(rest, []));
  });

  it("rejects simulated points that claim to be trusted", () => {
    const definition = buildDefinition();
    const result = createMetricSeries({
      seriesId: "series-sim",
      projectId: "project-1",
      componentId: "feature-a",
      definitionHash: definition.definitionHash,
      environment: "production",
      points: makePoints(1, 5, { provenance: "simulated", trusted: true }),
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("VALIDATION_FAILED");
  });

  it("rejects duplicate point ids and oversized point sets", () => {
    const definition = buildDefinition();
    const [onlyPoint] = makePoints(1, 1);
    const duplicated = [onlyPoint, { ...onlyPoint }];
    const duplicateResult = createMetricSeries({
      seriesId: "series-dup",
      projectId: "project-1",
      componentId: "feature-a",
      definitionHash: definition.definitionHash,
      environment: "production",
      points: duplicated,
    });
    expect(duplicateResult.ok).toBe(false);

    const oversized = Array.from({ length: M12_LIMITS.MAX_METRIC_POINTS + 1 }, (_, index) => ({
      pointId: `p-${index}`,
      value: 1,
      observedAt: NOW,
      sampleCount: 1,
      provenance: "production" as const,
      trusted: true,
    }));
    const oversizedResult = createMetricSeries({
      seriesId: "series-big",
      projectId: "project-1",
      componentId: "feature-a",
      definitionHash: definition.definitionHash,
      environment: "production",
      points: oversized,
    });
    expect(oversizedResult.ok).toBe(false);
    if (!oversizedResult.ok) expect(oversizedResult.error.code).toBe("VALIDATION_FAILED");
  });

  it("aggregates deterministically and reports excluded simulated points", () => {
    const definition = buildDefinition();
    const points: MetricPoint[] = [
      ...makePoints(2, 10),
      ...makePoints(2, 20),
      ...makePoints(1, 999, { pointId: "sim-1", provenance: "simulated", trusted: false }),
    ];
    const series = buildSeries(definition.definitionHash, points);

    const mean = aggregateMetricSeries(series, definition);
    expect(mean.ok).toBe(true);
    if (!mean.ok) return;
    expect(mean.data.value).toBe(15);
    expect(mean.data.sampleCount).toBe(4);
    expect(mean.data.includedPointCount).toBe(4);
    expect(mean.data.excludedPointCount).toBe(1);

    const withSimulated = aggregateMetricSeries(series, definition, {
      trustedProductionOnly: false,
    });
    expect(withSimulated.ok).toBe(true);
    if (!withSimulated.ok) return;
    expect(withSimulated.data.includedPointCount).toBe(5);
    expect(withSimulated.data.excludedPointCount).toBe(0);

    const sumDefinition = buildDefinition({ aggregation: "SUM" });
    const sumSeries = buildSeries(sumDefinition.definitionHash, points);
    const sum = aggregateMetricSeries(sumSeries, sumDefinition);
    expect(sum.ok).toBe(true);
    if (sum.ok) expect(sum.data.value).toBe(60);

    const countDefinition = buildDefinition({ aggregation: "COUNT" });
    const countSeries = buildSeries(countDefinition.definitionHash, points);
    const count = aggregateMetricSeries(countSeries, countDefinition);
    expect(count.ok).toBe(true);
    if (count.ok) expect(count.data.value).toBe(4);
  });
});

describe("M12.3 regression/benefit comparison", () => {
  it("reports benefit for a material higher-is-better improvement", () => {
    const definition = buildDefinition();
    const { baseline } = buildFrozenBaseline(definition.definitionHash, { value: 100 });
    const series = buildSeries(definition.definitionHash, makePoints(60, 110));

    const comparison = compareMetricToBaseline(baseline, definition, series, { now: NOW });
    expect(comparison.ok).toBe(true);
    if (!comparison.ok) return;
    expect(comparison.data.verdict).toBe("BENEFIT");
    expect(comparison.data.absoluteDelta).toBe(10);
    expect(comparison.data.relativeDelta).toBeCloseTo(0.1, 10);
    expect(comparison.data.baselineSampleCount).toBe(60);
    expect(comparison.data.candidateSampleCount).toBe(60);
    expect(verifyMetricComparison(comparison.data)).toBe(true);
  });

  it("reports benefit/regression according to the declared direction", () => {
    const definition = buildDefinition({
      metricId: "metric-latency",
      name: "latency_ms",
      direction: "LOWER_IS_BETTER",
    });
    const { baseline } = buildFrozenBaseline(definition.definitionHash, {
      metric: "latency_ms",
      value: 100,
    });

    const improved = compareMetricToBaseline(
      baseline,
      definition,
      buildSeries(definition.definitionHash, makePoints(60, 85)),
      { now: NOW }
    );
    expect(improved.ok).toBe(true);
    if (improved.ok) expect(improved.data.verdict).toBe("BENEFIT");

    const degraded = compareMetricToBaseline(
      baseline,
      definition,
      buildSeries(definition.definitionHash, makePoints(60, 120)),
      { now: NOW }
    );
    expect(degraded.ok).toBe(true);
    if (degraded.ok) expect(degraded.data.verdict).toBe("REGRESSION");
  });

  it("reports no material change below the relative threshold", () => {
    const definition = buildDefinition();
    const { baseline } = buildFrozenBaseline(definition.definitionHash, { value: 100 });
    const series = buildSeries(definition.definitionHash, makePoints(60, 100.5));

    const comparison = compareMetricToBaseline(baseline, definition, series, { now: NOW });
    expect(comparison.ok).toBe(true);
    if (!comparison.ok) return;
    expect(comparison.data.verdict).toBe("NO_MATERIAL_CHANGE");
    expect(Math.abs(comparison.data.relativeDelta)).toBeLessThan(
      M12_LIMITS.METRIC_MIN_RELATIVE_CHANGE
    );
  });

  it("is inconclusive when either side has too few samples", () => {
    const definition = buildDefinition();
    const lowBaseline = buildFrozenBaseline(definition.definitionHash, { sampleCount: 10 });
    const enough = compareMetricToBaseline(
      lowBaseline.baseline,
      definition,
      buildSeries(definition.definitionHash, makePoints(60, 110)),
      { now: NOW }
    );
    expect(enough.ok).toBe(true);
    if (enough.ok) {
      expect(enough.data.verdict).toBe("INCONCLUSIVE");
      expect(enough.data.inconclusiveReason).toBe("INSUFFICIENT_BASELINE_SAMPLES");
    }

    const goodBaseline = buildFrozenBaseline(definition.definitionHash, {
      baselineId: "baseline-good",
      sampleCount: 60,
    });
    const lowCandidate = compareMetricToBaseline(
      goodBaseline.baseline,
      definition,
      buildSeries(definition.definitionHash, makePoints(10, 110)),
      { now: NOW }
    );
    expect(lowCandidate.ok).toBe(true);
    if (lowCandidate.ok) {
      expect(lowCandidate.data.verdict).toBe("INCONCLUSIVE");
      expect(lowCandidate.data.inconclusiveReason).toBe("INSUFFICIENT_CANDIDATE_SAMPLES");
      expect(lowCandidate.data.candidateSampleCount).toBeLessThan(
        M12_LIMITS.MIN_SAMPLES_FOR_COMPARISON
      );
    }
  });

  it("is inconclusive for a stale baseline", () => {
    const definition = buildDefinition();
    const { registry } = buildFrozenBaseline(definition.definitionHash, {
      frozenAt: STALE_FROZEN_AT,
    });
    const stale = registry.getLatest("project-1", "feature-a", "success_rate");
    expect(stale).toBeDefined();
    if (stale === undefined) return;

    const comparison = compareMetricToBaseline(
      stale,
      definition,
      buildSeries(definition.definitionHash, makePoints(60, 110)),
      { now: NOW }
    );
    expect(comparison.ok).toBe(true);
    if (!comparison.ok) return;
    expect(comparison.data.verdict).toBe("INCONCLUSIVE");
    expect(comparison.data.inconclusiveReason).toBe("STALE_BASELINE");
  });

  it("fails closed on definition and environment mismatches", () => {
    const definition = buildDefinition();
    const otherDefinition = buildDefinition({ metricId: "metric-other", name: "other_metric" });
    const { baseline } = buildFrozenBaseline(definition.definitionHash);

    const definitionMismatch = compareMetricToBaseline(
      baseline,
      otherDefinition,
      buildSeries(otherDefinition.definitionHash, makePoints(60, 110)),
      { now: NOW }
    );
    expect(definitionMismatch.ok).toBe(false);
    if (!definitionMismatch.ok) expect(definitionMismatch.error.code).toBe("VALIDATION_FAILED");

    const environmentMismatch = compareMetricToBaseline(
      baseline,
      definition,
      buildSeries(definition.definitionHash, makePoints(60, 110), {
        environment: "staging",
      }),
      { now: NOW }
    );
    expect(environmentMismatch.ok).toBe(false);
    if (!environmentMismatch.ok) {
      expect(environmentMismatch.error.code).toBe("VALIDATION_FAILED");
    }
  });
});

describe("M12.3 weakness clustering and ranking", () => {
  const FRESH_OBSERVED_AT = "2026-12-04T00:00:00.000Z";
  const OLD_OBSERVED_AT = "2026-10-01T00:00:00.000Z";

  function observation(overrides: Partial<WeaknessObservation>): WeaknessObservation {
    return {
      failureType: "flaky-test",
      componentId: "feature-a",
      severity: "MEDIUM",
      observedAt: FRESH_OBSERVED_AT,
      experienceId: "exp-1",
      provenance: "production",
      trusted: true,
      recommendedAction: "quarantine test",
      ...overrides,
    };
  }

  it("exports a reproducible score formula", () => {
    expect(M12_WEAKNESS_FORMULA).toContain("0.50*frequency_norm");
    expect(M12_WEAKNESS_FORMULA).toContain("0.30*severity_norm");
    expect(M12_WEAKNESS_FORMULA).toContain("0.20*recency");
  });

  it("ranks clusters deterministically by score, frequency and recency", () => {
    const observations = [
      observation({ experienceId: "exp-a1" }),
      observation({ experienceId: "exp-a2", severity: "HIGH" }),
      observation({
        experienceId: "exp-b1",
        failureType: "slow-query",
        componentId: "feature-b",
        severity: "LOW",
        observedAt: OLD_OBSERVED_AT,
        recommendedAction: "add index",
      }),
    ];

    const first = clusterWeaknesses(observations, { now: NOW });
    const second = rankWeaknesses(observations, { now: NOW });
    expect(first.ok).toBe(true);
    expect(second.ok).toBe(true);
    if (!first.ok || !second.ok) return;
    expect(second.data).toEqual(first.data);
    expect(first.data).toHaveLength(2);

    const [top, secondRanked] = first.data;
    expect(top.category).toBe("flaky-test");
    expect(top.frequency).toBe(2);
    expect(top.severity).toBe("HIGH");
    expect(top.score).toBeGreaterThan(secondRanked.score);
    expect(top.score).toBeGreaterThanOrEqual(0);
    expect(top.score).toBeLessThanOrEqual(1);
    expect(validateWeaknessRecord(top)).toBe(true);
    expect(top.provenance).toBe("production");
    expect(top.trusted).toBe(true);
    expect(top.recency).toBeCloseTo(
      1 - 86_400_000 / M12_LIMITS.WEAKNESS_RECENCY_WINDOW_MS,
      10
    );
    expect(secondRanked.recency).toBeLessThan(top.recency);
  });

  it("never ranks simulated or untrusted observations in production mode", () => {
    const observations = [
      observation({ experienceId: "exp-sim", provenance: "simulated", trusted: false }),
      observation({ experienceId: "exp-untrusted", trusted: false }),
      observation({ experienceId: "exp-prod" }),
    ];

    const production = clusterWeaknesses(observations, { now: NOW });
    expect(production.ok).toBe(true);
    if (production.ok) {
      expect(production.data).toHaveLength(1);
      expect(production.data[0].evidenceIds).toEqual(["exp-prod"]);
    }

    const simulatedOnly = clusterWeaknesses(
      [observation({ experienceId: "exp-sim", provenance: "simulated", trusted: false })],
      { now: NOW }
    );
    expect(simulatedOnly.ok).toBe(true);
    if (simulatedOnly.ok) expect(simulatedOnly.data).toEqual([]);

    const all = clusterWeaknesses(observations, { now: NOW, productionOnly: false });
    expect(all.ok).toBe(true);
    if (all.ok) {
      expect(all.data).toHaveLength(1);
      const mixed = all.data[0];
      expect(mixed.evidenceIds).toContain("exp-sim");
      expect(mixed.provenance).toBe("simulated");
      expect(mixed.trusted).toBe(false);
    }
  });

  it("bounds ranked output and rejects duplicates or malformed input", () => {
    const observations = [
      observation({ experienceId: "exp-a1" }),
      observation({ experienceId: "exp-a2" }),
      observation({ experienceId: "exp-b1", failureType: "slow-query" }),
      observation({ experienceId: "exp-c1", failureType: "null-ref" }),
    ];

    const limited = clusterWeaknesses(observations, { now: NOW, maxRanked: 2 });
    expect(limited.ok).toBe(true);
    if (limited.ok) expect(limited.data).toHaveLength(2);

    const duplicate = clusterWeaknesses(
      [observation({ experienceId: "exp-dup" }), observation({ experienceId: "exp-dup" })],
      { now: NOW }
    );
    expect(duplicate.ok).toBe(false);
    if (!duplicate.ok) expect(duplicate.error.code).toBe("DUPLICATE");

    const malformed = clusterWeaknesses(
      [observation({ experienceId: "exp-bad", severity: "SEVERE" as never })],
      { now: NOW }
    );
    expect(malformed.ok).toBe(false);
    if (!malformed.ok) expect(malformed.error.code).toBe("VALIDATION_FAILED");

    const oversized = Array.from({ length: M12_LIMITS.MAX_WEAKNESS_OBSERVATIONS + 1 }, (_, index) =>
      observation({ experienceId: `exp-${index}` })
    );
    const tooMany = clusterWeaknesses(oversized, { now: NOW });
    expect(tooMany.ok).toBe(false);
    if (!tooMany.ok) expect(tooMany.error.code).toBe("LIMIT_EXCEEDED");
  });

  it("rejects tampered weakness records", () => {
    const result = clusterWeaknesses([observation({ experienceId: "exp-tamper" })], { now: NOW });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const record = result.data[0];
    expect(validateWeaknessRecord(record)).toBe(true);
    expect(validateWeaknessRecord({ ...record, score: 0.99 })).toBe(false);
    expect(validateWeaknessRecord({ ...record, contentHash: "0".repeat(64) })).toBe(false);
  });
});
