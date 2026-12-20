/**
 * M12.2 — Experience collector: normalize, redact, tag and deduplicate.
 *
 * Only bounded redacted summaries are retained. Simulated execution is always
 * tagged as untrusted and can never be represented as production evidence.
 */

import crypto from "crypto";
import { redactSecrets } from "../../capabilities/audit";
import type { M10RunObservation } from "../../m10/runtime-observer";
import { M12_LIMITS } from "../limits";
import { canonicalStringify, m12Hash } from "../serialization";
import { m12Fail, m12Ok } from "../types";
import type {
  EvidenceReference,
  ExperienceCollectionInput,
  ExperienceRecord,
  M12Result,
} from "../types";
import { isPlainObject } from "../validation";
import type { ExperienceStore } from "./store";
import {
  computeExperienceIntegrityHash,
  validateExperienceRecord,
} from "./validation";

export interface ExperienceCollectorOptions {
  readonly store: ExperienceStore;
  readonly now?: () => string;
  readonly idFactory?: () => string;
}

export interface ExperienceCollector {
  collect(input: ExperienceCollectionInput): M12Result<ExperienceRecord>;
  collectM10Observation(
    observation: M10RunObservation,
    overrides?: M10ExperienceOverrides
  ): M12Result<ExperienceRecord>;
}

export interface M10ExperienceOverrides {
  readonly projectId?: string;
  readonly summary?: string;
  readonly experienceId?: string;
}

function defaultExperienceId(): string {
  return `exp-${crypto.randomUUID()}`;
}

function redactSummary(summary: unknown): M12Result<string> {
  if (typeof summary !== "string") {
    return m12Fail("VALIDATION_FAILED", "experience summary must be a string");
  }
  const redacted = redactSecrets(summary);
  if (typeof redacted !== "string") {
    return m12Fail("VALIDATION_FAILED", "experience summary could not be redacted");
  }
  const bounded = redacted.trim().slice(0, M12_LIMITS.MAX_EXPERIENCE_SUMMARY_CHARS);
  if (bounded.length === 0) {
    return m12Fail("VALIDATION_FAILED", "experience summary is empty after redaction");
  }
  return m12Ok(bounded);
}

function normalizeMetrics(value: unknown): M12Result<Readonly<Record<string, number>> | undefined> {
  if (value === undefined) return m12Ok(undefined);
  if (!isPlainObject(value)) {
    return m12Fail("VALIDATION_FAILED", "experience metrics must be a plain object");
  }
  const entries = Object.entries(value);
  if (entries.length > M12_LIMITS.MAX_EXPERIENCE_METRICS) {
    return m12Fail(
      "LIMIT_EXCEEDED",
      `experience exceeds ${M12_LIMITS.MAX_EXPERIENCE_METRICS} metrics`
    );
  }
  const metrics: Record<string, number> = {};
  for (const [key, metric] of entries) {
    if (typeof metric !== "number" || !Number.isFinite(metric)) {
      return m12Fail("VALIDATION_FAILED", `metric "${key}" must be a finite number`);
    }
    metrics[key] = metric;
  }
  return m12Ok(metrics);
}

function redactBoundedText(value: unknown, maxChars: number): unknown {
  if (typeof value !== "string") return value;
  const redacted = redactSecrets(value);
  return typeof redacted === "string" ? redacted.slice(0, maxChars) : value;
}

function normalizeEvidenceRefs(value: unknown): M12Result<readonly EvidenceReference[]> {
  if (!Array.isArray(value)) {
    return m12Fail("VALIDATION_FAILED", "experience evidenceRefs must be an array");
  }
  const refs = value.map((entry) => {
    if (!isPlainObject(entry)) return entry;
    return {
      ...entry,
      location: redactBoundedText(entry.location, M12_LIMITS.MAX_LOCATION_CHARS),
      contentType: redactBoundedText(entry.contentType, M12_LIMITS.MAX_CONTENT_TYPE_CHARS),
    };
  });
  return m12Ok(refs as readonly EvidenceReference[]);
}

export function createExperienceCollector(
  options: ExperienceCollectorOptions
): ExperienceCollector {
  const now = (): string => {
    try {
      return options.now?.() ?? new Date().toISOString();
    } catch {
      return new Date().toISOString();
    }
  };
  const makeId = options.idFactory ?? defaultExperienceId;

  function collect(input: ExperienceCollectionInput): M12Result<ExperienceRecord> {
    try {
      if (input === null || typeof input !== "object" || Array.isArray(input)) {
        return m12Fail("VALIDATION_FAILED", "experience input must be an object");
      }
      const summary = redactSummary(input.summary);
      if (!summary.ok) return summary;
      const metrics = normalizeMetrics(input.metrics);
      if (!metrics.ok) return metrics;
      const evidenceRefs = normalizeEvidenceRefs(input.evidenceRefs);
      if (!evidenceRefs.ok) return evidenceRefs;

      if (typeof input.sourceEventId !== "string" || input.sourceEventId.trim().length === 0) {
        return m12Fail("VALIDATION_FAILED", "sourceEventId is required");
      }
      if (typeof input.executionMode !== "string" || input.executionMode.trim().length === 0) {
        return m12Fail("VALIDATION_FAILED", "executionMode is required");
      }
      if (typeof input.correlationId !== "string" || input.correlationId.trim().length === 0) {
        return m12Fail("VALIDATION_FAILED", "correlationId is required");
      }

      const sourceEventId = input.sourceEventId.trim();
      if (options.store.hasSourceEvent(sourceEventId)) {
        return m12Fail(
          "DUPLICATE",
          `source event "${sourceEventId}" was already collected`
        );
      }

      const executionMode = input.executionMode.trim();
      const realExecution = executionMode === "real";
      const provenance = realExecution
        ? input.provenance ?? "production"
        : "simulated";
      const trusted =
        realExecution && provenance === "production" && input.trusted === true;
      const experienceId =
        typeof input.experienceId === "string" && input.experienceId.trim().length > 0
          ? input.experienceId.trim()
          : makeId();
      const recordedAt =
        typeof input.recordedAt === "string" && input.recordedAt.length > 0
          ? input.recordedAt
          : now();

      const base = {
        experienceId,
        sourceEventId,
        runId: input.runId,
        taskId: input.taskId,
        projectId: input.projectId,
        kind: input.kind,
        outcome: input.outcome,
        executionMode,
        trusted,
        provenance,
        summary: summary.data,
        evidenceRefs: evidenceRefs.data,
        metrics: metrics.data,
        recordedAt,
        correlationId: input.correlationId.trim(),
        state: "PERSISTED" as const,
      };
      const record: ExperienceRecord = {
        ...base,
        integrityHash: computeExperienceIntegrityHash(base),
      };

      const validation = validateExperienceRecord(record);
      if (!validation.ok) {
        return m12Fail(
          "VALIDATION_FAILED",
          validation.issues.map((entry) => `${entry.path}: ${entry.message}`).join("; ")
        );
      }

      return options.store.save(record);
    } catch (error) {
      return m12Fail(
        "OPERATION_FAILED",
        error instanceof Error ? error.message : "experience collection failed"
      );
    }
  }

  function collectM10Observation(
    observation: M10RunObservation,
    overrides: M10ExperienceOverrides = {}
  ): M12Result<ExperienceRecord> {
    return collect(m10ObservationToExperienceInput(observation, overrides));
  }

  return { collect, collectM10Observation };
}

export function m10ObservationToExperienceInput(
  observation: M10RunObservation,
  overrides: M10ExperienceOverrides = {}
): ExperienceCollectionInput {
  const failed = observation.kind === "failed";
  const realExecution = observation.executionMode === "real";
  const provenance = realExecution ? "production" : "simulated";
  const trusted =
    realExecution && observation.provenance === "production" && observation.trusted;
  const outcome =
    failed
      ? "failure"
      : observation.evaluationStatus === "DEGRADED" ||
          observation.evaluationStatus === "INCONCLUSIVE"
        ? "partial"
        : "success";

  const evidenceBody = {
    observationId: observation.observationId,
    runId: observation.runId,
    kind: observation.kind,
    evaluationStatus: observation.evaluationStatus,
    failureTypes: observation.failureTypes,
    observedAt: observation.observedAt,
  };
  const evidenceText = canonicalStringify(evidenceBody);
  const evidenceRef: EvidenceReference = {
    refId: `obs-${observation.observationId}`.slice(0, M12_LIMITS.MAX_ID_CHARS),
    type: "LOG",
    location: `control-plane:run:${observation.runId}:${observation.kind}`.slice(
      0,
      M12_LIMITS.MAX_LOCATION_CHARS
    ),
    timestamp: observation.observedAt,
    integrityHash: m12Hash(evidenceText),
    sizeBytes: Buffer.byteLength(evidenceText, "utf8"),
    contentType: "application/json",
    provenance,
    trusted,
  };

  const defaultSummary = [
    `run ${observation.runId} ${observation.kind}`,
    `mode=${observation.executionMode}`,
    observation.evaluationStatus ? `evaluation=${observation.evaluationStatus}` : undefined,
    observation.failureTypes?.length
      ? `failures=${observation.failureTypes.join(",")}`
      : undefined,
  ]
    .filter((part): part is string => part !== undefined)
    .join("; ");

  const metrics =
    observation.evaluationConfidence !== undefined &&
    Number.isFinite(observation.evaluationConfidence)
      ? { evaluationConfidence: observation.evaluationConfidence }
      : undefined;

  return {
    sourceEventId: observation.observationId,
    experienceId: overrides.experienceId,
    runId: observation.runId,
    taskId: observation.taskId,
    projectId: overrides.projectId,
    kind: failed ? "failure" : "run",
    outcome,
    executionMode: observation.executionMode,
    trusted,
    provenance,
    summary: overrides.summary ?? defaultSummary,
    evidenceRefs: [evidenceRef],
    metrics,
    recordedAt: observation.observedAt,
    correlationId: observation.runId || observation.observationId,
  };
}
