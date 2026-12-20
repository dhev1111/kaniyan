/**
 * M12.3 — Weakness clustering and deterministic advisory ranking.
 *
 * Rankings are advisory only. Simulated/untrusted observations are excluded
 * from production ranking by default, and the exported formula makes every
 * score reproducible from bounded inputs.
 */

import { M12_LIMITS } from "../limits";
import { hashExcluding, m12Hash } from "../serialization";
import { m12Fail, m12Ok } from "../types";
import type { M12Result, Provenance } from "../types";
import { isIsoTimestamp } from "../validation";
import { WEAKNESS_SEVERITIES } from "./types";
import type {
  WeaknessObservation,
  WeaknessRecord,
  WeaknessSeverity,
} from "./types";

export interface WeaknessClusterOptions {
  readonly now?: string;
  readonly productionOnly?: boolean;
  readonly maxRanked?: number;
}

interface ClusterAccumulator {
  readonly category: string;
  readonly componentId?: string;
  readonly observations: WeaknessObservation[];
}

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.min(maximum, Math.max(minimum, value));
}

function isSeverity(value: unknown): value is WeaknessSeverity {
  return typeof value === "string" && (WEAKNESS_SEVERITIES as readonly string[]).includes(value);
}

function severityWeight(severity: WeaknessSeverity): number {
  switch (severity) {
    case "LOW":
      return 0.25;
    case "MEDIUM":
      return 0.5;
    case "HIGH":
      return 0.75;
    case "CRITICAL":
      return 1;
    default:
      return 0;
  }
}

function maxSeverity(
  left: WeaknessSeverity,
  right: WeaknessSeverity
): WeaknessSeverity {
  return severityWeight(right) > severityWeight(left) ? right : left;
}

function validateObservation(
  value: unknown
): value is WeaknessObservation {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const record = value as Partial<WeaknessObservation>;
  if (
    typeof record.failureType !== "string" ||
    record.failureType.trim().length === 0 ||
    record.failureType.length > M12_LIMITS.MAX_WEAKNESS_CATEGORY_CHARS
  ) {
    return false;
  }
  if (record.componentId !== undefined) {
    if (
      typeof record.componentId !== "string" ||
      record.componentId.trim().length === 0 ||
      record.componentId.length > M12_LIMITS.MAX_ID_CHARS
    ) {
      return false;
    }
  }
  if (!isSeverity(record.severity)) return false;
  if (!isIsoTimestamp(record.observedAt)) return false;
  if (
    typeof record.experienceId !== "string" ||
    record.experienceId.trim().length === 0 ||
    record.experienceId.length > M12_LIMITS.MAX_ID_CHARS
  ) {
    return false;
  }
  if (record.provenance !== "production" && record.provenance !== "simulated") return false;
  if (typeof record.trusted !== "boolean") return false;
  if (record.provenance === "simulated" && record.trusted === true) return false;
  if (
    typeof record.recommendedAction !== "string" ||
    record.recommendedAction.trim().length === 0 ||
    record.recommendedAction.length > M12_LIMITS.MAX_WEAKNESS_ACTION_CHARS
  ) {
    return false;
  }
  if (record.tags !== undefined) {
    if (!Array.isArray(record.tags) || record.tags.length > M12_LIMITS.MAX_WEAKNESS_TAGS) {
      return false;
    }
    for (const tag of record.tags) {
      if (
        typeof tag !== "string" ||
        tag.trim().length === 0 ||
        tag.length > M12_LIMITS.MAX_ID_CHARS
      ) {
        return false;
      }
    }
  }
  return true;
}

function recencyFor(observedAt: string, now: string): number {
  const age = Date.parse(now) - Date.parse(observedAt);
  if (!Number.isFinite(age) || age < 0) return 0;
  return clamp(1 - age / M12_LIMITS.WEAKNESS_RECENCY_WINDOW_MS, 0, 1);
}

function chooseRecommendedAction(observations: readonly WeaknessObservation[]): string {
  const counts = new Map<string, number>();
  for (const observation of observations) {
    counts.set(
      observation.recommendedAction,
      (counts.get(observation.recommendedAction) ?? 0) + 1
    );
  }
  let best = observations[0].recommendedAction;
  let bestCount = counts.get(best) ?? 0;
  for (const [action, count] of counts) {
    if (count > bestCount || (count === bestCount && action < best)) {
      best = action;
      bestCount = count;
    }
  }
  return best;
}

function buildWeakness(
  cluster: ClusterAccumulator,
  now: string
): WeaknessRecord {
  const uniqueEvidence = [...new Set(cluster.observations.map((entry) => entry.experienceId))].sort();
  const frequency = cluster.observations.length;
  const severity = cluster.observations.reduce(
    (current, observation) => maxSeverity(current, observation.severity),
    "LOW" as WeaknessSeverity
  );
  const recency = cluster.observations.reduce(
    (current, observation) => Math.max(current, recencyFor(observation.observedAt, now)),
    0
  );
  const frequencyNorm = clamp(frequency / M12_LIMITS.MAX_WEAKNESS_OBSERVATIONS, 0, 1);
  const severityNorm = severityWeight(severity);
  const score =
    Math.round((0.5 * frequencyNorm + 0.3 * severityNorm + 0.2 * recency) * 1_000_000) /
    1_000_000;
  const allProduction = cluster.observations.every(
    (observation) => observation.provenance === "production"
  );
  const allTrusted = cluster.observations.every(
    (observation) => observation.provenance === "production" && observation.trusted
  );
  const category = cluster.category;
  const componentId = cluster.componentId;
  const weaknessId = `weak-${m12Hash(`${category}|${componentId ?? ""}`).slice(0, 24)}`;

  const base = {
    weaknessId,
    category,
    componentId,
    frequency,
    severity,
    recency,
    score,
    evidenceIds: uniqueEvidence.slice(0, M12_LIMITS.MAX_WEAKNESS_EVIDENCE_IDS),
    recommendedAction: chooseRecommendedAction(cluster.observations),
    provenance: (allProduction ? "production" : "simulated") as Provenance,
    trusted: allTrusted,
    createdAt: now,
  };
  return {
    ...base,
    contentHash: hashExcluding(base as unknown as Record<string, unknown>, ["contentHash"]),
  };
}

export function validateWeaknessRecord(value: unknown): boolean {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const record = value as Partial<WeaknessRecord>;
  if (
    typeof record.weaknessId !== "string" ||
    record.weaknessId.trim().length === 0 ||
    record.weaknessId.length > M12_LIMITS.MAX_ID_CHARS
  ) {
    return false;
  }
  if (
    typeof record.category !== "string" ||
    record.category.trim().length === 0 ||
    record.category.length > M12_LIMITS.MAX_WEAKNESS_CATEGORY_CHARS
  ) {
    return false;
  }
  if (!isSeverity(record.severity)) return false;
  if (
    typeof record.frequency !== "number" ||
    !Number.isInteger(record.frequency) ||
    record.frequency <= 0 ||
    record.frequency > M12_LIMITS.MAX_WEAKNESS_OBSERVATIONS
  ) {
    return false;
  }
  if (
    typeof record.recency !== "number" ||
    !Number.isFinite(record.recency) ||
    record.recency < 0 ||
    record.recency > 1
  ) {
    return false;
  }
  if (
    typeof record.score !== "number" ||
    !Number.isFinite(record.score) ||
    record.score < 0 ||
    record.score > 1
  ) {
    return false;
  }
  if (!Array.isArray(record.evidenceIds) || record.evidenceIds.length === 0) {
    return false;
  }
  if (
    typeof record.recommendedAction !== "string" ||
    record.recommendedAction.trim().length === 0 ||
    record.recommendedAction.length > M12_LIMITS.MAX_WEAKNESS_ACTION_CHARS
  ) {
    return false;
  }
  if (record.provenance !== "production" && record.provenance !== "simulated") return false;
  if (typeof record.trusted !== "boolean") return false;
  if (!isIsoTimestamp(record.createdAt)) return false;
  if (
    typeof record.contentHash !== "string" ||
    !/^[a-f0-9]{64}$/.test(record.contentHash)
  ) {
    return false;
  }
  try {
    const expected = hashExcluding(record as unknown as Record<string, unknown>, ["contentHash"]);
    return expected === record.contentHash;
  } catch {
    return false;
  }
}

export function clusterWeaknesses(
  observations: readonly WeaknessObservation[],
  options: WeaknessClusterOptions = {}
): M12Result<WeaknessRecord[]> {
  if (!Array.isArray(observations)) {
    return m12Fail("VALIDATION_FAILED", "weakness observations must be an array");
  }
  if (observations.length > M12_LIMITS.MAX_WEAKNESS_OBSERVATIONS) {
    return m12Fail(
      "LIMIT_EXCEEDED",
      `exceeds ${M12_LIMITS.MAX_WEAKNESS_OBSERVATIONS} weakness observations`
    );
  }
  const now =
    typeof options.now === "string" && isIsoTimestamp(options.now)
      ? options.now
      : new Date().toISOString();
  const productionOnly = options.productionOnly !== false;

  const seenExperienceIds = new Set<string>();
  const clusters = new Map<string, ClusterAccumulator>();
  for (const observation of observations) {
    if (!validateObservation(observation)) {
      return m12Fail("VALIDATION_FAILED", "malformed weakness observation");
    }
    if (seenExperienceIds.has(observation.experienceId)) {
      return m12Fail("DUPLICATE", `duplicate weakness observation "${observation.experienceId}"`);
    }
    seenExperienceIds.add(observation.experienceId);
    if (
      productionOnly &&
      (observation.provenance !== "production" || observation.trusted !== true)
    ) {
      continue;
    }
    const componentId = observation.componentId;
    const key = `${observation.failureType}|${componentId ?? ""}`;
    const existing = clusters.get(key);
    if (existing === undefined) {
      clusters.set(key, {
        category: observation.failureType,
        componentId,
        observations: [observation],
      });
    } else {
      existing.observations.push(observation);
    }
  }

  const weaknesses = [...clusters.values()]
    .map((cluster) => buildWeakness(cluster, now))
    .filter((record) => validateWeaknessRecord(record));

  const maxRanked = Math.max(
    1,
    Math.min(
      options.maxRanked ?? M12_LIMITS.MAX_RANKED_WEAKNESSES,
      M12_LIMITS.MAX_RANKED_WEAKNESSES
    )
  );
  const ranked = weaknesses.sort((left, right) => {
    if (left.score !== right.score) return right.score - left.score;
    if (left.frequency !== right.frequency) return right.frequency - left.frequency;
    if (left.recency !== right.recency) return right.recency - left.recency;
    return left.weaknessId < right.weaknessId ? -1 : left.weaknessId > right.weaknessId ? 1 : 0;
  });

  return m12Ok(ranked.slice(0, maxRanked));
}

/** Alias that makes the advisory-only nature explicit at call sites. */
export const rankWeaknesses = clusterWeaknesses;
