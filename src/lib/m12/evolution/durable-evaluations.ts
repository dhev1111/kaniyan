/**
 * M12.5 — Durable frozen criteria and evaluation verdicts.
 *
 * Criteria are write-once per proposal and verdicts are write-once per
 * experiment. Both remain evidence only; M11 still owns every approval and
 * activation decision.
 */

import { M12_LIMITS } from "../limits";
import { DurableRecordStore } from "../storage/durable-store";
import { M12StorageError } from "../storage/snapshot";
import { m12Fail, m12Ok } from "../types";
import type { ExperimentReference, M12Result } from "../types";
import { isIsoTimestamp, isPlainObject, isSha256Hex, validateExperimentReference } from "../validation";
import type { M12ValidationReport } from "../validation";
import { verifyEvaluationVerdict, verifyFrozenCriteria } from "./evaluation";
import { verifyEvolutionProposal } from "./proposal";
import { EVALUATION_VERDICTS } from "./types";
import type {
  EvaluationVerdict,
  EvolutionProposal,
  FrozenEvaluationCriteria,
} from "./types";

export interface DurableEvaluationRepositoryOptions {
  readonly filePath: string;
  readonly verdictFilePath?: string;
  readonly capacity?: number;
  readonly now?: () => string;
  readonly lockTimeoutMs?: number;
}

export interface DurableEvaluationRepository {
  readonly recoveredFromBackup: boolean;
  readonly criteriaGeneration: number;
  readonly verdictGeneration: number;
  saveCriteria(
    criteria: FrozenEvaluationCriteria,
    proposal: EvolutionProposal
  ): M12Result<FrozenEvaluationCriteria>;
  getCriteria(criteriaId: string): FrozenEvaluationCriteria | undefined;
  criteriaForProposal(proposalId: string): FrozenEvaluationCriteria | undefined;
  listCriteria(): readonly FrozenEvaluationCriteria[];
  countCriteria(): number;
  saveVerdict(
    verdict: EvaluationVerdict,
    criteria: FrozenEvaluationCriteria,
    experiment: ExperimentReference
  ): M12Result<EvaluationVerdict>;
  getVerdict(contentHash: string): EvaluationVerdict | undefined;
  verdictForExperiment(experimentId: string): EvaluationVerdict | undefined;
  listVerdicts(): readonly EvaluationVerdict[];
  countVerdicts(): number;
  verify(): boolean;
}

function boundedId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.trim().length > 0 &&
    value.length <= M12_LIMITS.MAX_ID_CHARS
  );
}

function boundedText(value: unknown, maxChars: number): value is string {
  return typeof value === "string" && value.trim().length > 0 && value.length <= maxChars;
}

function report(issues: { path: string; message: string }[]): M12ValidationReport {
  return { ok: issues.length === 0, issues };
}

function hasOnlyKeys(value: Record<string, unknown>, allowed: readonly string[]): boolean {
  const keys = new Set(allowed);
  return Object.keys(value).every((key) => keys.has(key));
}

export function validateFrozenCriteriaRecord(value: unknown): M12ValidationReport {
  const issues: { path: string; message: string }[] = [];
  if (!isPlainObject(value)) {
    return report([{ path: "criteria", message: "must be a plain object" }]);
  }
  if (
    !hasOnlyKeys(value, [
      "criteriaId",
      "proposalId",
      "proposalHash",
      "baselineId",
      "definitionHash",
      "required",
      "createdAt",
      "contentHash",
    ])
  ) {
    issues.push({ path: "criteria", message: "contains unknown fields" });
  }
  const criteria = value as unknown as FrozenEvaluationCriteria;
  if (!boundedId(criteria.criteriaId)) {
    issues.push({ path: "criteria.criteriaId", message: "is required and bounded" });
  }
  if (!boundedId(criteria.proposalId)) {
    issues.push({ path: "criteria.proposalId", message: "is required and bounded" });
  }
  if (!isSha256Hex(criteria.proposalHash)) {
    issues.push({ path: "criteria.proposalHash", message: "must be a SHA-256 digest" });
  }
  if (!boundedId(criteria.baselineId)) {
    issues.push({ path: "criteria.baselineId", message: "is required and bounded" });
  }
  if (!isSha256Hex(criteria.definitionHash)) {
    issues.push({ path: "criteria.definitionHash", message: "must be a SHA-256 digest" });
  }
  if (!isIsoTimestamp(criteria.createdAt)) {
    issues.push({ path: "criteria.createdAt", message: "must be an ISO timestamp" });
  }
  if (!isSha256Hex(criteria.contentHash)) {
    issues.push({ path: "criteria.contentHash", message: "must be a SHA-256 digest" });
  }
  if (!Array.isArray(criteria.required)) {
    issues.push({ path: "criteria.required", message: "must be an array" });
  } else if (criteria.required.length === 0 || criteria.required.length > M12_LIMITS.MAX_CRITERIA) {
    issues.push({
      path: "criteria.required",
      message: `must contain 1-${M12_LIMITS.MAX_CRITERIA} entries`,
    });
  } else {
    const seen = new Set<string>();
    criteria.required.forEach((entry, index) => {
      if (!boundedText(entry, M12_LIMITS.MAX_ID_CHARS)) {
        issues.push({ path: `criteria.required[${index}]`, message: "is required and bounded" });
      } else if (seen.has(entry)) {
        issues.push({ path: `criteria.required[${index}]`, message: "duplicate criterion" });
      } else {
        seen.add(entry);
      }
    });
  }
  if (!verifyFrozenCriteria(criteria)) {
    issues.push({ path: "criteria.contentHash", message: "does not match frozen criteria" });
  }
  return report(issues);
}

export function validateEvaluationVerdictRecord(value: unknown): M12ValidationReport {
  const issues: { path: string; message: string }[] = [];
  if (!isPlainObject(value)) {
    return report([{ path: "verdict", message: "must be a plain object" }]);
  }
  if (
    !hasOnlyKeys(value, [
      "verdict",
      "proposalId",
      "proposalHash",
      "experimentId",
      "experimentHash",
      "criteriaHash",
      "evaluatorId",
      "authorId",
      "reasons",
      "evaluatedAt",
      "contentHash",
    ])
  ) {
    issues.push({ path: "verdict", message: "contains unknown fields" });
  }
  const verdict = value as unknown as EvaluationVerdict;
  if (
    typeof verdict.verdict !== "string" ||
    !(EVALUATION_VERDICTS as readonly string[]).includes(verdict.verdict)
  ) {
    issues.push({ path: "verdict.verdict", message: "unknown evaluation verdict" });
  }
  for (const [field, fieldValue] of [
    ["proposalId", verdict.proposalId],
    ["experimentId", verdict.experimentId],
    ["evaluatorId", verdict.evaluatorId],
    ["authorId", verdict.authorId],
  ] as const) {
    if (!boundedId(fieldValue)) {
      issues.push({ path: `verdict.${field}`, message: "is required and bounded" });
    }
  }
  for (const [field, fieldValue] of [
    ["proposalHash", verdict.proposalHash],
    ["experimentHash", verdict.experimentHash],
    ["criteriaHash", verdict.criteriaHash],
    ["contentHash", verdict.contentHash],
  ] as const) {
    if (!isSha256Hex(fieldValue)) {
      issues.push({ path: `verdict.${field}`, message: "must be a SHA-256 digest" });
    }
  }
  if (!isIsoTimestamp(verdict.evaluatedAt)) {
    issues.push({ path: "verdict.evaluatedAt", message: "must be an ISO timestamp" });
  }
  if (!Array.isArray(verdict.reasons)) {
    issues.push({ path: "verdict.reasons", message: "must be an array" });
  } else if (verdict.reasons.length > M12_LIMITS.MAX_CRITERIA) {
    issues.push({
      path: "verdict.reasons",
      message: `exceeds ${M12_LIMITS.MAX_CRITERIA} entries`,
    });
  } else {
    verdict.reasons.forEach((reason, index) => {
      if (!boundedText(reason, M12_LIMITS.MAX_SUMMARY_CHARS)) {
        issues.push({ path: `verdict.reasons[${index}]`, message: "is required and bounded" });
      }
    });
  }
  if (!verifyEvaluationVerdict(verdict)) {
    issues.push({ path: "verdict.contentHash", message: "does not match the evaluation verdict" });
  }
  return report(issues);
}

function clampCapacity(value: number | undefined, maximum: number): number {
  const candidate = Math.floor(value ?? M12_LIMITS.DEFAULT_EVALUATION_STORE_CAPACITY);
  if (!Number.isFinite(candidate)) return M12_LIMITS.DEFAULT_EVALUATION_STORE_CAPACITY;
  return Math.max(1, Math.min(candidate, maximum));
}

class DurableEvaluationRepositoryImpl implements DurableEvaluationRepository {
  private readonly criteriaStore: DurableRecordStore<FrozenEvaluationCriteria>;
  private readonly verdictStore: DurableRecordStore<EvaluationVerdict>;

  constructor(options: DurableEvaluationRepositoryOptions) {
    const capacity = clampCapacity(options.capacity, M12_LIMITS.MAX_EVALUATION_CRITERIA);
    const verdictFilePath = options.verdictFilePath ?? `${options.filePath}.verdicts`;
    this.criteriaStore = new DurableRecordStore<FrozenEvaluationCriteria>({
      storeName: "evaluation-criteria",
      filePath: options.filePath,
      capacity,
      identify: (record) => record.criteriaId,
      secondaryKey: (record) => record.proposalId,
      validate: (record) => validateFrozenCriteriaRecord(record),
      now: options.now,
      lockTimeoutMs: options.lockTimeoutMs,
    });
    this.verdictStore = new DurableRecordStore<EvaluationVerdict>({
      storeName: "evaluation-verdicts",
      filePath: verdictFilePath,
      capacity: clampCapacity(options.capacity, M12_LIMITS.MAX_EVALUATION_VERDICTS),
      identify: (record) => record.contentHash,
      secondaryKey: (record) => record.experimentId,
      validate: (record) => validateEvaluationVerdictRecord(record),
      now: options.now,
      lockTimeoutMs: options.lockTimeoutMs,
    });
  }

  get recoveredFromBackup(): boolean {
    return this.criteriaStore.recoveredFromBackup || this.verdictStore.recoveredFromBackup;
  }

  get criteriaGeneration(): number {
    return this.criteriaStore.currentGeneration;
  }

  get verdictGeneration(): number {
    return this.verdictStore.currentGeneration;
  }

  saveCriteria(
    criteria: FrozenEvaluationCriteria,
    proposal: EvolutionProposal
  ): M12Result<FrozenEvaluationCriteria> {
    const criteriaValidation = validateFrozenCriteriaRecord(criteria);
    if (!criteriaValidation.ok) {
      return m12Fail(
        "VALIDATION_FAILED",
        criteriaValidation.issues.map((entry) => `${entry.path}: ${entry.message}`).join("; ")
      );
    }
    if (!verifyEvolutionProposal(proposal)) {
      return m12Fail("VALIDATION_FAILED", "proposal integrity verification failed");
    }
    if (proposal.state !== "VALIDATED" && proposal.state !== "EXPERIMENT_READY") {
      return m12Fail("CONFLICT", "criteria can only be frozen for a validated proposal");
    }
    if (
      criteria.proposalId !== proposal.proposalId ||
      criteria.proposalHash !== proposal.proposalHash ||
      criteria.baselineId !== proposal.baselineId ||
      criteria.definitionHash !== proposal.definitionHash
    ) {
      return m12Fail("VALIDATION_FAILED", "criteria are bound to different proposal evidence");
    }
    if (Date.parse(criteria.createdAt) < Date.parse(proposal.createdAt)) {
      return m12Fail("CONFLICT", "criteria predate the proposal");
    }
    return this.criteriaStore.save(criteria);
  }

  getCriteria(criteriaId: string): FrozenEvaluationCriteria | undefined {
    return this.criteriaStore.get(criteriaId);
  }

  criteriaForProposal(proposalId: string): FrozenEvaluationCriteria | undefined {
    return this.criteriaStore.list().find((record) => record.proposalId === proposalId);
  }

  listCriteria(): readonly FrozenEvaluationCriteria[] {
    return this.criteriaStore.list();
  }

  countCriteria(): number {
    return this.criteriaStore.count();
  }

  saveVerdict(
    verdict: EvaluationVerdict,
    criteria: FrozenEvaluationCriteria,
    experiment: ExperimentReference
  ): M12Result<EvaluationVerdict> {
    const verdictValidation = validateEvaluationVerdictRecord(verdict);
    if (!verdictValidation.ok) {
      return m12Fail(
        "VALIDATION_FAILED",
        verdictValidation.issues.map((entry) => `${entry.path}: ${entry.message}`).join("; ")
      );
    }
    const criteriaValidation = validateFrozenCriteriaRecord(criteria);
    if (!criteriaValidation.ok) {
      return m12Fail(
        "VALIDATION_FAILED",
        criteriaValidation.issues.map((entry) => `${entry.path}: ${entry.message}`).join("; ")
      );
    }
    const stored = this.criteriaStore.get(criteria.criteriaId);
    if (stored === undefined || stored.contentHash !== criteria.contentHash) {
      return m12Fail("CONFLICT", "frozen criteria are not present in the durable repository");
    }
    const experimentReport = validateExperimentReference(experiment);
    if (!experimentReport.ok) {
      return m12Fail(
        "VALIDATION_FAILED",
        experimentReport.issues.map((entry) => `${entry.path}: ${entry.message}`).join("; ")
      );
    }
    if (
      verdict.proposalId !== criteria.proposalId ||
      verdict.proposalHash !== criteria.proposalHash ||
      verdict.criteriaHash !== criteria.contentHash ||
      experiment.proposalId !== criteria.proposalId ||
      experiment.proposalHash !== criteria.proposalHash ||
      experiment.criteriaHash !== criteria.contentHash ||
      verdict.experimentId !== experiment.experimentId ||
      verdict.experimentHash !== experiment.contentHash
    ) {
      return m12Fail("VALIDATION_FAILED", "verdict, criteria and experiment bindings do not match");
    }
    if (experiment.trusted !== true || experiment.executionMode !== "real") {
      return m12Fail("UNAUTHORIZED", "only trusted real experiments may be persisted");
    }
    if (
      experiment.status !== "COMPLETED" &&
      experiment.status !== "FAILED" &&
      experiment.status !== "ABORTED" &&
      experiment.status !== "EVALUATED"
    ) {
      return m12Fail("CONFLICT", "experiment must be finished before evaluation");
    }
    if (Date.parse(criteria.createdAt) > Date.parse(experiment.startedAt)) {
      return m12Fail("CONFLICT", "criteria were frozen after the experiment started");
    }
    const evaluatedAt = Date.parse(verdict.evaluatedAt);
    if (
      evaluatedAt < Date.parse(experiment.startedAt) ||
      evaluatedAt - Date.parse(experiment.startedAt) > M12_LIMITS.EVALUATION_MAX_AGE_MS
    ) {
      return m12Fail("VALIDATION_FAILED", "evaluation time is outside the experiment window");
    }
    return this.verdictStore.save(verdict);
  }

  getVerdict(contentHash: string): EvaluationVerdict | undefined {
    return this.verdictStore.get(contentHash);
  }

  verdictForExperiment(experimentId: string): EvaluationVerdict | undefined {
    return this.verdictStore.list().find((record) => record.experimentId === experimentId);
  }

  listVerdicts(): readonly EvaluationVerdict[] {
    return this.verdictStore.list();
  }

  countVerdicts(): number {
    return this.verdictStore.count();
  }

  verify(): boolean {
    const criteria = this.criteriaStore.list();
    if (!criteria.every((record) => validateFrozenCriteriaRecord(record).ok)) return false;
    const byHash = new Map(criteria.map((record) => [record.contentHash, record]));
    return this.verdictStore.list().every((record) => {
      if (!validateEvaluationVerdictRecord(record).ok) return false;
      const bound = byHash.get(record.criteriaHash);
      return (
        bound !== undefined &&
        bound.proposalId === record.proposalId &&
        bound.proposalHash === record.proposalHash
      );
    });
  }
}

export function createDurableEvaluationRepository(
  options: DurableEvaluationRepositoryOptions
): M12Result<DurableEvaluationRepository> {
  try {
    if (typeof options.filePath !== "string" || options.filePath.trim().length === 0) {
      return m12Fail("VALIDATION_FAILED", "evaluation store file path is required");
    }
    return m12Ok(new DurableEvaluationRepositoryImpl(options));
  } catch (error) {
    if (error instanceof M12StorageError) return m12Fail(error.code, error.message);
    return m12Fail(
      "OPERATION_FAILED",
      error instanceof Error ? error.message : "failed to open evaluation store"
    );
  }
}
