/**
 * M12.5 — Durable candidate history.
 *
 * Candidate records remain evidence only. M11 still owns activation and
 * rollback authority; this repository only makes M12's candidate history
 * crash-safe and restart-safe.
 */

import { M12_LIMITS } from "../limits";
import { hashExcluding } from "../serialization";
import { DurableRecordStore } from "../storage/durable-store";
import { M12StorageError } from "../storage/snapshot";
import { m12Fail, m12Ok } from "../types";
import type { M12Result } from "../types";
import { isIsoTimestamp, isPlainObject, isSha256Hex } from "../validation";
import type { M12ValidationReport } from "../validation";
import {
  isCandidateVersionTransitionAllowed,
  verifyCandidateVersion,
  withCandidateVersionHash,
} from "./versions";
import type { RegisterCandidateVersionInput } from "./versions";
import { CANDIDATE_VERSION_STATES } from "./types";
import type { CandidateVersion, CandidateVersionState } from "./types";

export interface CandidateHistoryRecord {
  readonly versionId: string;
  readonly current: CandidateVersion;
  readonly history: readonly CandidateVersion[];
  readonly recordHash: string;
}

export interface DurableCandidateVersionRegistryOptions {
  readonly filePath: string;
  readonly capacity?: number;
  readonly now?: () => string;
  readonly lockTimeoutMs?: number;
}

export interface DurableCandidateVersionRegistry {
  readonly capacity: number;
  readonly recoveredFromBackup: boolean;
  readonly generation: number;
  register(input: RegisterCandidateVersionInput): M12Result<CandidateVersion>;
  markValidated(versionId: string, verdictHash: string, now?: string): M12Result<CandidateVersion>;
  markRegressed(
    versionId: string,
    verdictHash: string,
    reason: string,
    now?: string
  ): M12Result<CandidateVersion>;
  rollback(versionId: string, reason: string, now?: string): M12Result<CandidateVersion>;
  get(versionId: string): CandidateVersion | undefined;
  history(versionId: string): readonly CandidateVersion[];
  current(): CandidateVersion | undefined;
  list(): readonly CandidateVersion[];
  count(): number;
  verify(): boolean;
}

function boundedId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.trim().length > 0 &&
    value.length <= M12_LIMITS.MAX_ID_CHARS
  );
}

function resolvedNow(value?: string): string | undefined {
  const candidate = value ?? new Date().toISOString();
  return isIsoTimestamp(candidate) ? candidate : undefined;
}

function report(issues: { path: string; message: string }[]): M12ValidationReport {
  return { ok: issues.length === 0, issues };
}

function computeRecordHash(record: Omit<CandidateHistoryRecord, "recordHash">): string {
  return hashExcluding(record as unknown as Record<string, unknown>, ["recordHash"]);
}

function withRecordHash(
  record: Omit<CandidateHistoryRecord, "recordHash">
): CandidateHistoryRecord {
  return { ...record, recordHash: computeRecordHash(record) };
}

export function validateCandidateHistoryRecord(value: unknown): M12ValidationReport {
  const issues: { path: string; message: string }[] = [];
  if (!isPlainObject(value)) {
    return report([{ path: "candidateHistory", message: "must be a plain object" }]);
  }
  const record = value as unknown as CandidateHistoryRecord;
  if (!boundedId(record.versionId)) {
    issues.push({ path: "candidateHistory.versionId", message: "is required and bounded" });
  }
  if (!isSha256Hex(record.recordHash)) {
    issues.push({ path: "candidateHistory.recordHash", message: "must be a SHA-256 digest" });
  }
  if (!verifyCandidateVersion(record.current)) {
    issues.push({ path: "candidateHistory.current", message: "candidate integrity verification failed" });
  }
  if (!Array.isArray(record.history) || record.history.length === 0) {
    issues.push({ path: "candidateHistory.history", message: "must contain at least the initial version" });
    return report(issues);
  }
  if (record.history.length > M12_LIMITS.MAX_CANDIDATE_HISTORY_PER_VERSION) {
    issues.push({
      path: "candidateHistory.history",
      message: `exceeds ${M12_LIMITS.MAX_CANDIDATE_HISTORY_PER_VERSION} states`,
    });
  }

  const first = record.history[0];
  if (isPlainObject(first) && first.state !== "CANDIDATE") {
    issues.push({ path: "candidateHistory.history[0].state", message: "must start as CANDIDATE" });
  }

  record.history.forEach((version, index) => {
    const path = `candidateHistory.history[${index}]`;
    if (!verifyCandidateVersion(version)) {
      issues.push({ path, message: "candidate integrity verification failed" });
      return;
    }
    if (version.versionId !== record.versionId) {
      issues.push({ path: `${path}.versionId`, message: "does not match the record id" });
    }
    if (first !== undefined && isPlainObject(first)) {
      if (
        version.proposalId !== first.proposalId ||
        version.proposalHash !== first.proposalHash ||
        version.candidateHash !== first.candidateHash ||
        version.createdAt !== first.createdAt ||
        version.parentVersionId !== first.parentVersionId ||
        JSON.stringify(version.evidenceRefIds) !== JSON.stringify(first.evidenceRefIds)
      ) {
        issues.push({ path, message: "identity fields must not change across history" });
      }
    }
    if (index > 0) {
      const previous = record.history[index - 1];
      if (Date.parse(version.updatedAt) < Date.parse(previous.updatedAt)) {
        issues.push({ path: `${path}.updatedAt`, message: "history time moved backwards" });
      }
      if (!isCandidateVersionTransitionAllowed(previous.state, version.state)) {
        issues.push({
          path: `${path}.state`,
          message: `invalid transition ${previous.state} -> ${version.state}`,
        });
      }
    }
  });

  const last = record.history[record.history.length - 1];
  if (last !== undefined) {
    if (!isPlainObject(record.current) || record.current.contentHash !== last.contentHash) {
      issues.push({ path: "candidateHistory.current", message: "must equal the latest history state" });
    }
  }
  if (isSha256Hex(record.recordHash)) {
    const recalculated = computeRecordHash({
      versionId: record.versionId,
      current: record.current,
      history: record.history,
    });
    if (recalculated !== record.recordHash) {
      issues.push({ path: "candidateHistory.recordHash", message: "does not match record content" });
    }
  }
  return report(issues);
}

function validateCandidateState(records: readonly CandidateHistoryRecord[]): M12ValidationReport {
  const issues: { path: string; message: string }[] = [];
  const ids = new Set(records.map((record) => record.versionId));
  const validatedByProposal = new Map<string, string>();
  for (const [index, record] of records.entries()) {
    const parentId = record.current.parentVersionId;
    if (parentId !== undefined && !ids.has(parentId)) {
      issues.push({
        path: `candidateHistory[${index}].current.parentVersionId`,
        message: "parent version does not exist in the durable store",
      });
    }
    if (parentId === record.versionId) {
      issues.push({
        path: `candidateHistory[${index}].current.parentVersionId`,
        message: "candidate version cannot be its own parent",
      });
    }
    if (record.current.state === "VALIDATED") {
      const existing = validatedByProposal.get(record.current.proposalId);
      if (existing !== undefined) {
        issues.push({
          path: `candidateHistory[${index}].current.state`,
          message: `proposal already has validated candidate "${existing}"`,
        });
      } else {
        validatedByProposal.set(record.current.proposalId, record.versionId);
      }
    }
  }
  return report(issues);
}

function clampCapacity(value: number | undefined, maximum: number): number {
  const candidate = Math.floor(value ?? M12_LIMITS.DEFAULT_CANDIDATE_STORE_CAPACITY);
  if (!Number.isFinite(candidate)) return M12_LIMITS.DEFAULT_CANDIDATE_STORE_CAPACITY;
  return Math.max(1, Math.min(candidate, maximum));
}

function versionNumber(versionId: string): number {
  const match = /^candver-(\d+)$/.exec(versionId);
  if (match === null) return Number.MAX_SAFE_INTEGER;
  return Number(match[1]);
}

function compareRecords(left: CandidateHistoryRecord, right: CandidateHistoryRecord): number {
  const difference = versionNumber(left.versionId) - versionNumber(right.versionId);
  if (difference !== 0) return difference;
  return left.versionId.localeCompare(right.versionId);
}

function transitionRecord(
  record: CandidateHistoryRecord,
  state: CandidateVersionState,
  changes: Partial<CandidateVersion>,
  at: string
): M12Result<CandidateHistoryRecord> {
  if (!(CANDIDATE_VERSION_STATES as readonly string[]).includes(state)) {
    return m12Fail("VALIDATION_FAILED", "unknown candidate version state");
  }
  if (!isCandidateVersionTransitionAllowed(record.current.state, state)) {
    return m12Fail(
      "CONFLICT",
      `candidate version cannot transition ${record.current.state} -> ${state}`
    );
  }
  if (Date.parse(at) < Date.parse(record.current.updatedAt)) {
    return m12Fail("VALIDATION_FAILED", "candidate version time cannot move backwards");
  }
  const next = withCandidateVersionHash({
    ...record.current,
    ...changes,
    state,
    updatedAt: at,
  });
  if (!verifyCandidateVersion(next)) {
    return m12Fail("VALIDATION_FAILED", "candidate version integrity verification failed");
  }
  if (record.history.length >= M12_LIMITS.MAX_CANDIDATE_HISTORY_PER_VERSION) {
    return m12Fail("LIMIT_EXCEEDED", "candidate history is full");
  }
  const updated = withRecordHash({
    versionId: record.versionId,
    current: next,
    history: [...record.history, next],
  });
  const validation = validateCandidateHistoryRecord(updated);
  if (!validation.ok) {
    return m12Fail(
      "VALIDATION_FAILED",
      validation.issues.map((issue) => `${issue.path}: ${issue.message}`).join("; ")
    );
  }
  return m12Ok(updated);
}

function makeRecord(version: CandidateVersion): CandidateHistoryRecord {
  return withRecordHash({
    versionId: version.versionId,
    current: version,
    history: [version],
  });
}

class DurableCandidateVersionRegistryImpl implements DurableCandidateVersionRegistry {
  readonly capacity: number;
  private readonly store: DurableRecordStore<CandidateHistoryRecord>;

  constructor(options: DurableCandidateVersionRegistryOptions) {
    this.capacity = clampCapacity(options.capacity, M12_LIMITS.MAX_CANDIDATE_VERSIONS);
    this.store = new DurableRecordStore<CandidateHistoryRecord>({
      storeName: "candidate-history",
      filePath: options.filePath,
      capacity: this.capacity,
      identify: (record) => record.versionId,
      secondaryKey: (record) => record.current.candidateHash,
      validate: (record) => validateCandidateHistoryRecord(record),
      validateState: (records) => validateCandidateState(records),
      compare: compareRecords,
      now: options.now,
      lockTimeoutMs: options.lockTimeoutMs,
    });
  }

  get recoveredFromBackup(): boolean {
    return this.store.recoveredFromBackup;
  }

  get generation(): number {
    return this.store.currentGeneration;
  }

  register(input: RegisterCandidateVersionInput): M12Result<CandidateVersion> {
    if (
      !boundedId(input.proposalId) ||
      !isSha256Hex(input.proposalHash) ||
      !isSha256Hex(input.candidateHash)
    ) {
      return m12Fail("VALIDATION_FAILED", "proposalId and hashes are required");
    }
    if (
      !Array.isArray(input.evidenceRefIds) ||
      input.evidenceRefIds.length === 0 ||
      input.evidenceRefIds.length > M12_LIMITS.MAX_EVIDENCE_PER_RECORD ||
      !input.evidenceRefIds.every((refId) => boundedId(refId)) ||
      new Set(input.evidenceRefIds).size !== input.evidenceRefIds.length
    ) {
      return m12Fail("VALIDATION_FAILED", "bounded, unique evidence references are required");
    }
    const at = resolvedNow(input.now);
    if (at === undefined) {
      return m12Fail("VALIDATION_FAILED", "registration time must be an ISO timestamp");
    }

    let created: CandidateVersion | undefined;
    const changed = this.store.transaction((records) => {
      if (input.parentVersionId !== undefined && !records.has(input.parentVersionId)) {
        return m12Fail("NOT_FOUND", "parent candidate version was not found");
      }
      for (const record of records.values()) {
        if (record.current.candidateHash === input.candidateHash) {
          return m12Fail("CONFLICT", "candidate hash is already registered");
        }
      }
      if (records.size >= this.capacity) {
        return m12Fail("LIMIT_EXCEEDED", `candidate store is full (capacity ${this.capacity})`);
      }
      let index = 0;
      for (const versionId of records.keys()) {
        index = Math.max(index, versionNumber(versionId));
      }
      const version = withCandidateVersionHash({
        versionId: `candver-${index + 1}`,
        proposalId: input.proposalId,
        proposalHash: input.proposalHash,
        candidateHash: input.candidateHash,
        evidenceRefIds: [...input.evidenceRefIds].sort(),
        state: "CANDIDATE",
        parentVersionId: input.parentVersionId,
        createdAt: at,
        updatedAt: at,
      });
      const record = makeRecord(version);
      const validation = validateCandidateHistoryRecord(record);
      if (!validation.ok) {
        return m12Fail(
          "VALIDATION_FAILED",
          validation.issues.map((issue) => `${issue.path}: ${issue.message}`).join("; ")
        );
      }
      records.set(version.versionId, record);
      created = version;
      return m12Ok(undefined);
    });
    if (!changed.ok) return changed;
    if (created === undefined) {
      return m12Fail("OPERATION_FAILED", "candidate registration did not produce a version");
    }
    return m12Ok({ ...created });
  }

  markValidated(versionId: string, verdictHash: string, now?: string): M12Result<CandidateVersion> {
    if (!isSha256Hex(verdictHash)) {
      return m12Fail("VALIDATION_FAILED", "verdict hash is required");
    }
    const at = resolvedNow(now);
    if (at === undefined) return m12Fail("VALIDATION_FAILED", "time must be an ISO timestamp");

    let result: CandidateVersion | undefined;
    const changed = this.store.transaction((records) => {
      const target = records.get(versionId);
      if (target === undefined) return m12Fail("NOT_FOUND", "candidate version was not found");
      if (target.current.state !== "CANDIDATE") {
        return m12Fail("CONFLICT", "only a candidate version can be validated");
      }
      const updates: CandidateHistoryRecord[] = [];
      for (const record of records.values()) {
        if (
          record.versionId !== versionId &&
          record.current.proposalId === target.current.proposalId &&
          record.current.state === "VALIDATED"
        ) {
          const superseded = transitionRecord(record, "SUPERSEDED", {}, at);
          if (!superseded.ok) return superseded;
          updates.push(superseded.data);
        }
      }
      const next = transitionRecord(
        target,
        "VALIDATED",
        { verdictHash, reason: undefined },
        at
      );
      if (!next.ok) return next;
      for (const record of updates) records.set(record.versionId, record);
      records.set(versionId, next.data);
      result = next.data.current;
      return m12Ok(undefined);
    });
    if (!changed.ok) return changed;
    if (result === undefined) return m12Fail("NOT_FOUND", "candidate version was not found");
    return m12Ok({ ...result });
  }

  markRegressed(
    versionId: string,
    verdictHash: string,
    reason: string,
    now?: string
  ): M12Result<CandidateVersion> {
    if (!isSha256Hex(verdictHash)) {
      return m12Fail("VALIDATION_FAILED", "verdict hash is required");
    }
    if (!boundedId(reason)) {
      return m12Fail("VALIDATION_FAILED", "regression reason is required");
    }
    const at = resolvedNow(now);
    if (at === undefined) return m12Fail("VALIDATION_FAILED", "time must be an ISO timestamp");

    let result: CandidateVersion | undefined;
    const changed = this.store.transaction((records) => {
      const target = records.get(versionId);
      if (target === undefined) return m12Fail("NOT_FOUND", "candidate version was not found");
      if (target.current.state !== "CANDIDATE" && target.current.state !== "VALIDATED") {
        return m12Fail("CONFLICT", "version cannot be marked regressed from its current state");
      }
      const next = transitionRecord(
        target,
        "REGRESSED",
        { verdictHash, reason },
        at
      );
      if (!next.ok) return next;
      records.set(versionId, next.data);
      result = next.data.current;
      return m12Ok(undefined);
    });
    if (!changed.ok) return changed;
    if (result === undefined) return m12Fail("NOT_FOUND", "candidate version was not found");
    return m12Ok({ ...result });
  }

  rollback(versionId: string, reason: string, now?: string): M12Result<CandidateVersion> {
    if (!boundedId(reason)) {
      return m12Fail("VALIDATION_FAILED", "rollback reason is required");
    }
    const at = resolvedNow(now);
    if (at === undefined) return m12Fail("VALIDATION_FAILED", "time must be an ISO timestamp");

    let result: CandidateVersion | undefined;
    const changed = this.store.transaction((records) => {
      const target = records.get(versionId);
      if (target === undefined) return m12Fail("NOT_FOUND", "candidate version was not found");
      if (target.current.state !== "VALIDATED" && target.current.state !== "REGRESSED") {
        return m12Fail("CONFLICT", "only validated or regressed versions can be rolled back");
      }
      const next = transitionRecord(
        target,
        "ROLLED_BACK",
        { reason, rolledBackAt: at },
        at
      );
      if (!next.ok) return next;

      let restoredParent: CandidateHistoryRecord | undefined;
      if (target.current.parentVersionId !== undefined) {
        const parent = records.get(target.current.parentVersionId);
        if (parent?.current.state === "SUPERSEDED") {
          const restored = transitionRecord(parent, "VALIDATED", {}, at);
          if (!restored.ok) return restored;
          restoredParent = restored.data;
        }
      }

      records.set(versionId, next.data);
      if (restoredParent !== undefined) {
        records.set(restoredParent.versionId, restoredParent);
      }
      result = next.data.current;
      return m12Ok(undefined);
    });
    if (!changed.ok) return changed;
    if (result === undefined) return m12Fail("NOT_FOUND", "candidate version was not found");
    return m12Ok({ ...result });
  }

  get(versionId: string): CandidateVersion | undefined {
    const record = this.store.get(versionId);
    return record === undefined ? undefined : { ...record.current };
  }

  history(versionId: string): readonly CandidateVersion[] {
    const record = this.store.get(versionId);
    return record === undefined ? [] : record.history.map((version) => ({ ...version }));
  }

  current(): CandidateVersion | undefined {
    let latest: CandidateVersion | undefined;
    for (const record of this.store.list()) {
      const version = record.current;
      if (version.state !== "VALIDATED") continue;
      if (latest === undefined || version.updatedAt > latest.updatedAt) latest = version;
    }
    return latest === undefined ? undefined : { ...latest };
  }

  list(): readonly CandidateVersion[] {
    return this.store
      .list()
      .map((record) => ({ ...record.current }))
      .sort((left, right) => {
        if (left.createdAt !== right.createdAt) {
          return left.createdAt < right.createdAt ? -1 : 1;
        }
        return versionNumber(left.versionId) - versionNumber(right.versionId);
      });
  }

  count(): number {
    return this.store.count();
  }

  verify(): boolean {
    const records = this.store.list();
    return (
      records.every((record) => validateCandidateHistoryRecord(record).ok) &&
      validateCandidateState(records).ok
    );
  }
}

export function createDurableCandidateVersionRegistry(
  options: DurableCandidateVersionRegistryOptions
): M12Result<DurableCandidateVersionRegistry> {
  try {
    if (typeof options.filePath !== "string" || options.filePath.trim().length === 0) {
      return m12Fail("VALIDATION_FAILED", "candidate store file path is required");
    }
    return m12Ok(new DurableCandidateVersionRegistryImpl(options));
  } catch (error) {
    if (error instanceof M12StorageError) return m12Fail(error.code, error.message);
    return m12Fail(
      "OPERATION_FAILED",
      error instanceof Error ? error.message : "failed to open candidate store"
    );
  }
}
