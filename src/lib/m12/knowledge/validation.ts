/**
 * M12.2 — Knowledge record validation and provenance-gated promotion checks.
 *
 * Formation and hierarchy transitions remain a later milestone. This module
 * only ensures that a persisted knowledge claim is bounded, integrity-bound,
 * and that a VALIDATED claim is backed by resolver-verified trusted production
 * experiences. Simulated or missing evidence can never satisfy the gate.
 */

import { validateExperienceRecord } from "../experience/validation";
import { M12_LIMITS } from "../limits";
import { hashEquals, hashExcluding } from "../serialization";
import {
  KNOWLEDGE_STATES,
  KNOWLEDGE_VALIDATION_STATUSES,
} from "../types";
import type {
  ExperienceRecord,
  KnowledgeRecord,
  KnowledgeState,
  KnowledgeValidationStatus,
} from "../types";
import {
  isIsoTimestamp,
  isPlainObject,
  isSha256Hex,
  toM12ValidationReport,
  validateEvidenceReferences,
} from "../validation";
import type { M12ValidationIssue, M12ValidationReport } from "../validation";

export interface KnowledgeValidationOptions {
  /**
   * Resolver for supporting experiences. Required before a claim may be
   * marked VALIDATED; absence fails closed.
   */
  readonly resolveExperience?: (experienceId: string) => ExperienceRecord | undefined;
  readonly minimumIndependentObservations?: number;
  /**
   * Writer-side validation requires a resolver. Trusted persisted data can be
   * re-read structurally without re-resolving every historical experience.
   */
  readonly requireResolverForValidated?: boolean;
}

const ALLOWED_KEYS = [
  "knowledgeId",
  "type",
  "validationStatus",
  "supportingExperienceIds",
  "claim",
  "confidence",
  "applicability",
  "evidenceRefs",
  "validUntil",
  "provenanceChain",
  "contentHash",
  "createdAt",
] as const;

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
  value: Record<string, unknown>
): void {
  const allowed = new Set<string>(ALLOWED_KEYS);
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) issue(issues, `${path}.${key}`, "unknown field is not permitted");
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

function isKnowledgeState(value: unknown): value is KnowledgeState {
  return typeof value === "string" && (KNOWLEDGE_STATES as readonly string[]).includes(value);
}

function isValidationStatus(value: unknown): value is KnowledgeValidationStatus {
  return (
    typeof value === "string" &&
    (KNOWLEDGE_VALIDATION_STATUSES as readonly string[]).includes(value)
  );
}

function validateIdList(
  issues: M12ValidationIssue[],
  path: string,
  value: unknown,
  maxItems: number
): string[] {
  if (!Array.isArray(value)) {
    issue(issues, path, "must be an array of ids");
    return [];
  }
  if (value.length === 0) {
    issue(issues, path, "must contain at least one id");
    return [];
  }
  if (value.length > maxItems) {
    issue(issues, path, `exceeds ${maxItems} ids`);
    return [];
  }
  const seen = new Set<string>();
  const ids: string[] = [];
  value.forEach((entry, index) => {
    if (
      typeof entry !== "string" ||
      entry.trim().length === 0 ||
      entry.length > M12_LIMITS.MAX_ID_CHARS
    ) {
      issue(
        issues,
        `${path}[${index}]`,
        `must be a non-empty id of at most ${M12_LIMITS.MAX_ID_CHARS} characters`
      );
      return;
    }
    if (seen.has(entry)) {
      issue(issues, `${path}[${index}]`, "duplicate id");
      return;
    }
    seen.add(entry);
    ids.push(entry);
  });
  return ids;
}

function validatePromotionEvidence(
  issues: M12ValidationIssue[],
  path: string,
  supportingIds: readonly string[],
  provenanceChain: readonly string[],
  options: KnowledgeValidationOptions
): void {
  const minimum =
    options.minimumIndependentObservations ?? M12_LIMITS.MIN_INDEPENDENT_OBSERVATIONS;
  if (supportingIds.length < minimum) {
    issue(
      issues,
      `${path}.supportingExperienceIds`,
      `validated knowledge requires at least ${minimum} independent experiences`
    );
  }
  for (const experienceId of supportingIds) {
    if (!provenanceChain.includes(experienceId)) {
      issue(
        issues,
        `${path}.provenanceChain`,
        `provenance chain does not include supporting experience "${experienceId}"`
      );
    }
  }

  const resolver = options.resolveExperience;
  if (resolver === undefined) {
    if (options.requireResolverForValidated !== false) {
      issue(
        issues,
        `${path}.validationStatus`,
        "validated knowledge requires a trusted experience resolver"
      );
    }
    return;
  }

  const sourceEvents = new Set<string>();
  for (const experienceId of supportingIds) {
    let experience: ExperienceRecord | undefined;
    try {
      experience = resolver(experienceId);
    } catch {
      issue(
        issues,
        `${path}.supportingExperienceIds`,
        `experience "${experienceId}" could not be resolved`
      );
      continue;
    }
    if (experience === undefined) {
      issue(
        issues,
        `${path}.supportingExperienceIds`,
        `experience "${experienceId}" was not found`
      );
      continue;
    }
    if (!validateExperienceRecord(experience).ok) {
      issue(
        issues,
        `${path}.supportingExperienceIds`,
        `experience "${experienceId}" is not a valid experience record`
      );
    }
    if (experience.provenance !== "production" || experience.trusted !== true) {
      issue(
        issues,
        `${path}.supportingExperienceIds`,
        `experience "${experienceId}" is not trusted production evidence`
      );
    }
    if (experience.state !== "PERSISTED") {
      issue(
        issues,
        `${path}.supportingExperienceIds`,
        `experience "${experienceId}" is not persisted`
      );
    }
    if (experience.evidenceRefs.length === 0) {
      issue(
        issues,
        `${path}.supportingExperienceIds`,
        `experience "${experienceId}" has no evidence`
      );
    }
    if (sourceEvents.has(experience.sourceEventId)) {
      issue(
        issues,
        `${path}.supportingExperienceIds`,
        "supporting experiences must come from independent source events"
      );
    }
    sourceEvents.add(experience.sourceEventId);
  }
}

/** Recomputes the knowledge content hash over every field but the hash. */
export function computeKnowledgeContentHash(
  record: Omit<KnowledgeRecord, "contentHash"> | KnowledgeRecord
): string {
  return hashExcluding(record as unknown as Record<string, unknown>, ["contentHash"]);
}

export function verifyKnowledgeContentHash(record: KnowledgeRecord): boolean {
  if (!isSha256Hex(record.contentHash)) return false;
  try {
    return hashEquals(record.contentHash, computeKnowledgeContentHash(record));
  } catch {
    return false;
  }
}

export function validateKnowledgeRecord(
  value: unknown,
  options: KnowledgeValidationOptions = {},
  path = "knowledge"
): M12ValidationReport {
  const issues: M12ValidationIssue[] = [];
  if (!checkObject(issues, path, value)) return toM12ValidationReport(issues);
  checkKnownKeys(issues, path, value);

  checkBoundedString(issues, `${path}.knowledgeId`, value.knowledgeId, M12_LIMITS.MAX_ID_CHARS);

  const stateValid = isKnowledgeState(value.type);
  if (!stateValid) issue(issues, `${path}.type`, "unknown knowledge state");
  const statusValid = isValidationStatus(value.validationStatus);
  if (!statusValid) {
    issue(issues, `${path}.validationStatus`, "unknown knowledge validation status");
  }

  const supportingIds = validateIdList(
    issues,
    `${path}.supportingExperienceIds`,
    value.supportingExperienceIds,
    M12_LIMITS.MAX_KNOWLEDGE_EXPERIENCE_REFS
  );
  const provenanceChain = validateIdList(
    issues,
    `${path}.provenanceChain`,
    value.provenanceChain,
    M12_LIMITS.MAX_KNOWLEDGE_PROVENANCE_CHAIN
  );

  checkBoundedString(
    issues,
    `${path}.claim`,
    value.claim,
    M12_LIMITS.MAX_KNOWLEDGE_CLAIM_CHARS
  );
  if (
    typeof value.confidence !== "number" ||
    !Number.isFinite(value.confidence) ||
    value.confidence < 0 ||
    value.confidence > 1
  ) {
    issue(issues, `${path}.confidence`, "must be a finite number between 0 and 1");
  }
  checkBoundedString(
    issues,
    `${path}.applicability`,
    value.applicability,
    M12_LIMITS.MAX_KNOWLEDGE_APPLICABILITY_CHARS
  );
  issues.push(...validateEvidenceReferences(value.evidenceRefs, `${path}.evidenceRefs`).issues);

  const createdValid = isIsoTimestamp(value.createdAt);
  if (!createdValid) issue(issues, `${path}.createdAt`, "must be an ISO-8601 UTC timestamp");
  const validUntil = value.validUntil;
  if (validUntil !== undefined) {
    if (!isIsoTimestamp(validUntil)) {
      issue(issues, `${path}.validUntil`, "must be an ISO-8601 UTC timestamp");
    } else if (
      createdValid &&
      Date.parse(validUntil) <= Date.parse(value.createdAt as string)
    ) {
      issue(issues, `${path}.validUntil`, "must be after createdAt");
    }
  }

  if (stateValid && value.type === "VALIDATED_KNOWLEDGE" && value.validationStatus !== "VALIDATED") {
    issue(
      issues,
      `${path}.validationStatus`,
      "VALIDATED_KNOWLEDGE requires validationStatus VALIDATED"
    );
  }

  const promotionGate =
    value.type === "VALIDATED_KNOWLEDGE" || value.validationStatus === "VALIDATED";
  if (promotionGate && statusValid) {
    validatePromotionEvidence(
      issues,
      path,
      supportingIds,
      provenanceChain,
      options
    );
  }

  if (!isSha256Hex(value.contentHash)) {
    issue(
      issues,
      `${path}.contentHash`,
      "must be a lowercase 64-character SHA-256 hex digest"
    );
  } else if (!verifyKnowledgeContentHash(value as unknown as KnowledgeRecord)) {
    issue(issues, `${path}.contentHash`, "content hash does not match the record");
  }

  return toM12ValidationReport(issues);
}

/** Alias that makes the promotion gate explicit at call sites. */
export const validateKnowledgePromotion = validateKnowledgeRecord;
