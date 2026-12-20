/**
 * M12.2 — Strict experience validation.
 *
 * A valid experience is provenance-tagged, bounded, evidence-bound and
 * integrity-bound. Validation never promotes experience into knowledge and
 * never grants any mutation authority.
 */

import { M12_LIMITS } from "../limits";
import { hashEquals, hashExcluding } from "../serialization";
import {
  EXPERIENCE_KINDS,
  EXPERIENCE_OUTCOMES,
  EXPERIENCE_STATES,
} from "../types";
import type {
  ExperienceKind,
  ExperienceOutcome,
  ExperienceRecord,
  ExperienceState,
} from "../types";
import {
  isIsoTimestamp,
  isPlainObject,
  isSha256Hex,
  toM12ValidationReport,
  validateEvidenceReferences,
} from "../validation";
import type { M12ValidationIssue, M12ValidationReport } from "../validation";

const ALLOWED_KEYS = [
  "experienceId",
  "sourceEventId",
  "runId",
  "taskId",
  "projectId",
  "kind",
  "outcome",
  "executionMode",
  "trusted",
  "provenance",
  "summary",
  "evidenceRefs",
  "metrics",
  "recordedAt",
  "correlationId",
  "state",
  "integrityHash",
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

function checkOptionalId(
  issues: M12ValidationIssue[],
  path: string,
  value: unknown
): void {
  if (value !== undefined) checkBoundedString(issues, path, value, M12_LIMITS.MAX_ID_CHARS);
}

function isExperienceKind(value: unknown): value is ExperienceKind {
  return typeof value === "string" && (EXPERIENCE_KINDS as readonly string[]).includes(value);
}

function isExperienceOutcome(value: unknown): value is ExperienceOutcome {
  return typeof value === "string" && (EXPERIENCE_OUTCOMES as readonly string[]).includes(value);
}

function isExperienceState(value: unknown): value is ExperienceState {
  return typeof value === "string" && (EXPERIENCE_STATES as readonly string[]).includes(value);
}

function validateMetrics(
  issues: M12ValidationIssue[],
  path: string,
  value: unknown
): void {
  if (value === undefined) return;
  if (!isPlainObject(value)) {
    issue(issues, path, "must be a plain object of finite numbers");
    return;
  }
  const entries = Object.entries(value);
  if (entries.length > M12_LIMITS.MAX_EXPERIENCE_METRICS) {
    issue(issues, path, `exceeds ${M12_LIMITS.MAX_EXPERIENCE_METRICS} metrics`);
    return;
  }
  for (const [key, metric] of entries) {
    if (key.trim().length === 0 || key.length > M12_LIMITS.MAX_METRIC_KEY_CHARS) {
      issue(
        issues,
        `${path}.${key}`,
        `metric key must be non-empty and at most ${M12_LIMITS.MAX_METRIC_KEY_CHARS} characters`
      );
    }
    if (typeof metric !== "number" || !Number.isFinite(metric)) {
      issue(issues, `${path}.${key}`, "metric value must be a finite number");
    }
  }
}

/** Recomputes the experience integrity hash over every field but the hash. */
export function computeExperienceIntegrityHash(
  record: Omit<ExperienceRecord, "integrityHash"> | ExperienceRecord
): string {
  return hashExcluding(record as unknown as Record<string, unknown>, ["integrityHash"]);
}

export function verifyExperienceIntegrityHash(record: ExperienceRecord): boolean {
  if (!isSha256Hex(record.integrityHash)) return false;
  try {
    return hashEquals(record.integrityHash, computeExperienceIntegrityHash(record));
  } catch {
    return false;
  }
}

export function validateExperienceRecord(
  value: unknown,
  path = "experience"
): M12ValidationReport {
  const issues: M12ValidationIssue[] = [];
  if (!checkObject(issues, path, value)) return toM12ValidationReport(issues);
  checkKnownKeys(issues, path, value);

  checkBoundedString(issues, `${path}.experienceId`, value.experienceId, M12_LIMITS.MAX_ID_CHARS);
  checkBoundedString(
    issues,
    `${path}.sourceEventId`,
    value.sourceEventId,
    M12_LIMITS.MAX_EXPERIENCE_SOURCE_EVENT_CHARS
  );
  checkOptionalId(issues, `${path}.runId`, value.runId);
  checkOptionalId(issues, `${path}.taskId`, value.taskId);
  checkOptionalId(issues, `${path}.projectId`, value.projectId);

  if (!isExperienceKind(value.kind)) {
    issue(issues, `${path}.kind`, "unknown experience kind");
  }
  if (!isExperienceOutcome(value.outcome)) {
    issue(issues, `${path}.outcome`, "unknown experience outcome");
  }
  checkBoundedString(
    issues,
    `${path}.executionMode`,
    value.executionMode,
    M12_LIMITS.MAX_ID_CHARS
  );

  if (typeof value.trusted !== "boolean") {
    issue(issues, `${path}.trusted`, "must be a boolean");
  }
  if (value.provenance !== "production" && value.provenance !== "simulated") {
    issue(issues, `${path}.provenance`, "must be production or simulated");
  }
  if (value.provenance === "simulated" && value.trusted === true) {
    issue(issues, `${path}.trusted`, "simulated experience can never be trusted");
  }
  if (value.provenance === "production" && value.trusted === false) {
    issue(issues, `${path}.trusted`, "production experience must be explicitly trusted");
  }

  checkBoundedString(
    issues,
    `${path}.summary`,
    value.summary,
    M12_LIMITS.MAX_EXPERIENCE_SUMMARY_CHARS
  );
  issues.push(...validateEvidenceReferences(value.evidenceRefs, `${path}.evidenceRefs`).issues);
  validateMetrics(issues, `${path}.metrics`, value.metrics);

  if (!isIsoTimestamp(value.recordedAt)) {
    issue(issues, `${path}.recordedAt`, "must be an ISO-8601 UTC timestamp");
  }
  checkBoundedString(
    issues,
    `${path}.correlationId`,
    value.correlationId,
    M12_LIMITS.MAX_CORRELATION_ID_CHARS
  );
  if (!isExperienceState(value.state)) {
    issue(issues, `${path}.state`, "unknown experience state");
  }

  if (!isSha256Hex(value.integrityHash)) {
    issue(
      issues,
      `${path}.integrityHash`,
      "must be a lowercase 64-character SHA-256 hex digest"
    );
  } else if (!verifyExperienceIntegrityHash(value as unknown as ExperienceRecord)) {
    issue(issues, `${path}.integrityHash`, "integrity hash does not match the record");
  }

  return toM12ValidationReport(issues);
}
