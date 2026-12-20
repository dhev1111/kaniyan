/**
 * M12.4 — Knowledge formation, hierarchy promotion, conflict handling,
 * staleness/supersession and recall.
 *
 * Formation aggregates only trusted, persisted production experiences. It
 * requires multiple independent source events, rejects conflicting provenance,
 * follows the fixed hierarchy edges, and never promotes simulated evidence.
 * Everything here remains advisory: no proposal or mutation authority exists.
 */

import { validateExperienceRecord } from "../experience/validation";
import { M12_LIMITS } from "../limits";
import { m12Hash } from "../serialization";
import { m12Fail, m12Ok } from "../types";
import type {
  EvidenceReference,
  ExperienceRecord,
  KnowledgeRecord,
  KnowledgeState,
  M12Result,
} from "../types";
import { KNOWLEDGE_STATES } from "../types";
import { isIsoTimestamp } from "../validation";
import { computeKnowledgeContentHash, validateKnowledgeRecord } from "./validation";
import type { KnowledgeValidationOptions } from "./validation";
import type { KnowledgeStore } from "./store";

export interface KnowledgeFormationOptions extends KnowledgeValidationOptions {
  readonly now?: string;
  /** Optional freshness window; defaults to KNOWLEDGE_MAX_AGE_MS. */
  readonly validForMs?: number;
}

export interface KnowledgeEvidenceConflict {
  readonly key: string;
  readonly reason: string;
}

export interface KnowledgeRecallQuery {
  readonly types?: readonly KnowledgeState[];
  readonly validationStatuses?: readonly KnowledgeRecord["validationStatus"][];
  /** Case-insensitive substring match over claim and applicability. */
  readonly text?: string;
  readonly usableOnly?: boolean;
  readonly now?: string;
  readonly limit?: number;
}

function resolvedNow(now: string | undefined): string {
  return typeof now === "string" && isIsoTimestamp(now) ? now : new Date().toISOString();
}

function resolvedMinimum(options: KnowledgeValidationOptions): number {
  const minimum =
    options.minimumIndependentObservations ?? M12_LIMITS.MIN_INDEPENDENT_OBSERVATIONS;
  return Number.isInteger(minimum) && minimum > 0
    ? minimum
    : M12_LIMITS.MIN_INDEPENDENT_OBSERVATIONS;
}

/**
 * Detects contradictory provenance for the same source event or experience id.
 * A source event that appears as both trusted production and simulated/untrusted
 * is a poisoning signal and must never be aggregated.
 */
export function detectEvidenceConflicts(
  experiences: readonly ExperienceRecord[]
): KnowledgeEvidenceConflict[] {
  const sourceSignatures = new Map<string, Set<string>>();
  const experienceHashes = new Map<string, string>();
  const conflicts: KnowledgeEvidenceConflict[] = [];

  for (const experience of experiences) {
    const signature =
      experience.provenance === "production" && experience.trusted === true
        ? "trusted-production"
        : "untrusted";
    const signatures = sourceSignatures.get(experience.sourceEventId) ?? new Set<string>();
    signatures.add(signature);
    sourceSignatures.set(experience.sourceEventId, signatures);

    const previousHash = experienceHashes.get(experience.experienceId);
    if (previousHash !== undefined && previousHash !== experience.integrityHash) {
      conflicts.push({
        key: experience.experienceId,
        reason: "same experience id appears with different integrity hashes",
      });
    }
    experienceHashes.set(experience.experienceId, experience.integrityHash);
  }

  for (const [sourceEventId, signatures] of sourceSignatures) {
    if (signatures.size > 1) {
      conflicts.push({
        key: sourceEventId,
        reason: "same source event appears with conflicting provenance",
      });
    }
  }

  return conflicts.sort((left, right) =>
    left.key < right.key ? -1 : left.key > right.key ? 1 : 0
  );
}

function aggregateEvidence(group: readonly ExperienceRecord[]): EvidenceReference[] {
  const seen = new Set<string>();
  const refs: EvidenceReference[] = [];
  for (const experience of group) {
    for (const reference of experience.evidenceRefs) {
      if (seen.has(reference.refId)) continue;
      seen.add(reference.refId);
      refs.push(reference);
    }
  }
  return refs
    .sort((left, right) =>
      left.refId < right.refId ? -1 : left.refId > right.refId ? 1 : 0
    )
    .slice(0, M12_LIMITS.MAX_EVIDENCE_PER_RECORD);
}

/**
 * Forms OBSERVATION records from groups of independent trusted production
 * experiences. Groups below the minimum independent-source count are omitted.
 */
export function formKnowledgeFromExperiences(
  experiences: readonly ExperienceRecord[],
  options: KnowledgeFormationOptions = {}
): M12Result<KnowledgeRecord[]> {
  if (!Array.isArray(experiences)) {
    return m12Fail("VALIDATION_FAILED", "experiences must be an array");
  }
  if (experiences.length > M12_LIMITS.MAX_EXPERIENCES) {
    return m12Fail(
      "LIMIT_EXCEEDED",
      `exceeds ${M12_LIMITS.MAX_EXPERIENCES} experiences`
    );
  }

  const issues: string[] = [];
  for (const experience of experiences) {
    const report = validateExperienceRecord(experience);
    if (!report.ok) {
      issues.push(
        report.issues.map((entry) => `${entry.path}: ${entry.message}`).join("; ")
      );
    }
  }
  if (issues.length > 0) {
    return m12Fail("VALIDATION_FAILED", issues.slice(0, 5).join("; "));
  }

  const conflicts = detectEvidenceConflicts(experiences);
  if (conflicts.length > 0) {
    return m12Fail(
      "CONFLICT",
      conflicts.map((entry) => `${entry.key}: ${entry.reason}`).join("; ")
    );
  }

  const eligible = experiences.filter(
    (experience) =>
      experience.provenance === "production" &&
      experience.trusted === true &&
      experience.state === "PERSISTED"
  );

  const bySourceEvent = new Map<string, ExperienceRecord>();
  for (const experience of eligible) {
    const existing = bySourceEvent.get(experience.sourceEventId);
    if (existing === undefined || experience.experienceId < existing.experienceId) {
      bySourceEvent.set(experience.sourceEventId, experience);
    }
  }

  const groups = new Map<string, ExperienceRecord[]>();
  for (const experience of bySourceEvent.values()) {
    const key = `${experience.projectId ?? "project:unknown"}|${experience.kind}|${experience.outcome}`;
    const group = groups.get(key) ?? [];
    group.push(experience);
    groups.set(key, group);
  }

  const minimum = resolvedMinimum(options);
  const now = resolvedNow(options.now);
  const requestedTtl = options.validForMs;
  const validForMs =
    typeof requestedTtl === "number" &&
    Number.isFinite(requestedTtl) &&
    requestedTtl > 0
      ? Math.min(Math.floor(requestedTtl), M12_LIMITS.KNOWLEDGE_MAX_AGE_MS)
      : M12_LIMITS.KNOWLEDGE_MAX_AGE_MS;
  const validUntil = new Date(Date.parse(now) + validForMs).toISOString();

  const records: KnowledgeRecord[] = [];
  for (const key of [...groups.keys()].sort()) {
    const group = (groups.get(key) ?? []).sort((left, right) =>
      left.experienceId < right.experienceId ? -1 : left.experienceId > right.experienceId ? 1 : 0
    );
    if (group.length < minimum) continue;

    const supportingExperienceIds = group.map((experience) => experience.experienceId);
    const evidenceRefs = aggregateEvidence(group);
    if (evidenceRefs.length === 0) continue;

    const sample = group[0];
    const count = group.length;
    const claim =
      `Observed ${count} independent trusted production "${sample.kind}" experiences ` +
      `with outcome "${sample.outcome}"` +
      `${sample.projectId === undefined ? "" : ` in project ${sample.projectId}`}.`;
    const applicability = `kind:${sample.kind};outcome:${sample.outcome};project:${sample.projectId ?? "any"}`;
    const confidence =
      Math.round(Math.min(0.99, count / (count + minimum)) * 1_000_000) / 1_000_000;
    const knowledgeId = `kn-${m12Hash(`${key}|${now}`).slice(0, 24)}`;

    const base = {
      knowledgeId,
      type: "OBSERVATION" as const,
      validationStatus: "UNVALIDATED" as const,
      supportingExperienceIds,
      claim,
      confidence,
      applicability,
      evidenceRefs,
      validUntil,
      provenanceChain: [...supportingExperienceIds].sort(),
      createdAt: now,
    };
    const record: KnowledgeRecord = {
      ...base,
      contentHash: computeKnowledgeContentHash(base),
    };
    const report = validateKnowledgeRecord(record);
    if (!report.ok) {
      return m12Fail(
        "VALIDATION_FAILED",
        report.issues.map((entry) => `${entry.path}: ${entry.message}`).join("; ")
      );
    }
    records.push(record);
  }

  return m12Ok(records);
}

/**
 * Promotes a knowledge record along exactly one hierarchy edge. Promotion to
 * VALIDATED_KNOWLEDGE enables the full provenance gate and sets VALIDATED status.
 */
export function promoteKnowledge(
  record: unknown,
  target: KnowledgeState,
  options: KnowledgeValidationOptions = {}
): M12Result<KnowledgeRecord> {
  if (typeof target !== "string" || !(KNOWLEDGE_STATES as readonly string[]).includes(target)) {
    return m12Fail("VALIDATION_FAILED", "unknown target knowledge state");
  }
  const currentReport = validateKnowledgeRecord(record, {
    ...options,
    requireResolverForValidated: false,
  });
  if (!currentReport.ok) {
    return m12Fail(
      "VALIDATION_FAILED",
      currentReport.issues.map((entry) => `${entry.path}: ${entry.message}`).join("; ")
    );
  }
  const current = record as KnowledgeRecord;
  if (!isAllowedPromotion(current.type, target)) {
    return m12Fail(
      "CONFLICT",
      `knowledge cannot transition from ${current.type} to ${target}`
    );
  }

  const base = {
    ...current,
    type: target,
    validationStatus:
      target === "VALIDATED_KNOWLEDGE"
        ? ("VALIDATED" as const)
        : current.validationStatus,
  };
  const next: KnowledgeRecord = {
    ...base,
    contentHash: computeKnowledgeContentHash(base),
  };
  const terminal = target === "STALE" || target === "SUPERSEDED" || target === "REJECTED";
  const report = validateKnowledgeRecord(
    next,
    terminal ? { ...options, requireResolverForValidated: false } : options
  );
  if (!report.ok) {
    return m12Fail(
      "VALIDATION_FAILED",
      report.issues.map((entry) => `${entry.path}: ${entry.message}`).join("; ")
    );
  }
  return m12Ok(next);
}

function isAllowedPromotion(from: KnowledgeState, to: KnowledgeState): boolean {
  const edges: Readonly<Record<KnowledgeState, readonly KnowledgeState[]>> = {
    OBSERVATION: ["LESSON", "REJECTED"],
    LESSON: ["HYPOTHESIS", "REJECTED"],
    HYPOTHESIS: ["VALIDATED_KNOWLEDGE", "REJECTED"],
    VALIDATED_KNOWLEDGE: ["STALE", "SUPERSEDED", "REJECTED"],
    STALE: [],
    SUPERSEDED: [],
    REJECTED: [],
  };
  return edges[from].includes(to);
}

/** Reads, promotes and upserts a record in one store operation. */
export function transitionKnowledge(
  store: KnowledgeStore,
  knowledgeId: string,
  target: KnowledgeState,
  options: KnowledgeValidationOptions = {}
): M12Result<KnowledgeRecord> {
  const current = store.get(knowledgeId);
  if (current === undefined) {
    return m12Fail("NOT_FOUND", `knowledge "${knowledgeId}" was not found`);
  }
  const promoted = promoteKnowledge(current, target, options);
  if (!promoted.ok) return promoted;
  return store.upsert(promoted.data);
}

export interface KnowledgeSupersedeOptions extends KnowledgeValidationOptions {
  readonly now?: string;
}

/**
 * Marks the previous claim SUPERSEDED after verifying the replacement is usable
 * and describes the same applicability. The old record is retained.
 */
export function supersedeKnowledge(
  store: KnowledgeStore,
  previousId: string,
  replacementId: string,
  options: KnowledgeSupersedeOptions = {}
): M12Result<KnowledgeRecord> {
  const previous = store.get(previousId);
  if (previous === undefined) {
    return m12Fail("NOT_FOUND", `knowledge "${previousId}" was not found`);
  }
  if (previousId === replacementId) {
    return m12Fail("CONFLICT", "knowledge cannot supersede itself");
  }
  const replacement = store.get(replacementId);
  if (replacement === undefined) {
    return m12Fail("NOT_FOUND", `replacement knowledge "${replacementId}" was not found`);
  }
  if (previous.applicability !== replacement.applicability) {
    return m12Fail("CONFLICT", "replacement knowledge has a different applicability");
  }
  if (!isKnowledgeUsable(replacement, resolvedNow(options.now))) {
    return m12Fail("CONFLICT", "replacement knowledge is not usable");
  }
  return transitionKnowledge(store, previousId, "SUPERSEDED", options);
}

/** True when the record is past its freshness window or has an invalid boundary. */
export function isKnowledgeStale(
  record: KnowledgeRecord,
  now?: string,
  maxAgeMs: number = M12_LIMITS.KNOWLEDGE_MAX_AGE_MS
): boolean {
  if (!isIsoTimestamp(record.createdAt)) return true;
  const nowValue = resolvedNow(now);
  if (!isIsoTimestamp(nowValue)) return true;
  if (record.validUntil !== undefined) {
    if (!isIsoTimestamp(record.validUntil)) return true;
    if (Date.parse(nowValue) >= Date.parse(record.validUntil)) return true;
  }
  const maxAge =
    Number.isFinite(maxAgeMs) && maxAgeMs > 0
      ? maxAgeMs
      : M12_LIMITS.KNOWLEDGE_MAX_AGE_MS;
  return Date.parse(nowValue) - Date.parse(record.createdAt) > maxAge;
}

/** Only validated, non-stale knowledge may seed proposals or experiments. */
export function isKnowledgeUsable(record: KnowledgeRecord, now?: string): boolean {
  return (
    record.type === "VALIDATED_KNOWLEDGE" &&
    record.validationStatus === "VALIDATED" &&
    !isKnowledgeStale(record, now)
  );
}

/** Marks knowledge stale without deleting it. */
export function markKnowledgeStale(
  store: KnowledgeStore,
  knowledgeId: string,
  options: KnowledgeValidationOptions = {}
): M12Result<KnowledgeRecord> {
  return transitionKnowledge(store, knowledgeId, "STALE", options);
}

/** Deterministic recall over the store, optionally excluding unusable records. */
export function recallKnowledge(
  store: KnowledgeStore,
  query: KnowledgeRecallQuery = {}
): readonly KnowledgeRecord[] {
  const now = resolvedNow(query.now);
  const text = typeof query.text === "string" ? query.text.trim().toLowerCase() : undefined;
  const limit = Math.max(
    1,
    Math.min(
      Number.isInteger(query.limit) && (query.limit as number) > 0
        ? (query.limit as number)
        : M12_LIMITS.MAX_KNOWLEDGE_RECORDS,
      M12_LIMITS.MAX_KNOWLEDGE_RECORDS
    )
  );

  return store
    .list()
    .filter((record) => {
      if (query.types !== undefined && !query.types.includes(record.type)) return false;
      if (
        query.validationStatuses !== undefined &&
        !query.validationStatuses.includes(record.validationStatus)
      ) {
        return false;
      }
      if (query.usableOnly === true && !isKnowledgeUsable(record, now)) return false;
      if (text !== undefined && text.length > 0) {
        const haystack = `${record.claim}\n${record.applicability}`.toLowerCase();
        if (!haystack.includes(text)) return false;
      }
      return true;
    })
    .slice(0, limit);
}
