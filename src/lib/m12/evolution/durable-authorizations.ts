/**
 * M12.5 — Durable authorization requests and human decisions.
 *
 * Requests and decisions survive restart, but this repository still only
 * records and assesses evidence. It grants no permit and performs no
 * activation; M11 remains the sole authority.
 */

import { M12_LIMITS } from "../limits";
import { hashExcluding } from "../serialization";
import { DurableRecordStore } from "../storage/durable-store";
import { M12StorageError } from "../storage/snapshot";
import { m12Fail, m12Ok } from "../types";
import type {
  AuthorizationDecision,
  AuthorizationRequest,
  M12Result,
} from "../types";
import {
  isIsoTimestamp,
  isPlainObject,
  validateAuthorizationDecision,
  validateAuthorizationRequest,
} from "../validation";
import type { M12ValidationReport } from "../validation";
import { assessAuthorization } from "./authorization";
import type { AuthorizationAssessment } from "./types";

export interface DurableAuthorizationRecord {
  readonly request: AuthorizationRequest;
  readonly decisions: readonly AuthorizationDecision[];
  readonly consumedAt?: string;
  readonly updatedAt: string;
  readonly recordHash: string;
}

export interface DurableAuthorizationRepositoryOptions {
  readonly filePath: string;
  readonly capacity?: number;
  readonly now?: () => string;
  readonly lockTimeoutMs?: number;
}

export interface DurableAuthorizationRepository {
  readonly recoveredFromBackup: boolean;
  readonly generation: number;
  saveRequest(request: AuthorizationRequest, now?: string): M12Result<AuthorizationRequest>;
  getRequest(requestId: string): AuthorizationRequest | undefined;
  getRecord(requestId: string): DurableAuthorizationRecord | undefined;
  getDecisions(requestId: string): readonly AuthorizationDecision[];
  listRequests(): readonly AuthorizationRequest[];
  count(): number;
  recordDecision(
    decision: AuthorizationDecision,
    now?: string
  ): M12Result<DurableAuthorizationRecord>;
  assess(requestId: string, now?: string): M12Result<AuthorizationAssessment>;
  consume(requestId: string, now?: string): M12Result<AuthorizationRequest>;
  authorizeAndConsume(requestId: string, now?: string): M12Result<AuthorizationAssessment>;
  expire(requestId: string, now?: string): M12Result<AuthorizationRequest>;
  invalidate(requestId: string, now?: string): M12Result<AuthorizationRequest>;
  verify(): boolean;
}

function resolvedNow(value?: string): string | undefined {
  const candidate = value ?? new Date().toISOString();
  return isIsoTimestamp(candidate) ? candidate : undefined;
}

function report(issues: { path: string; message: string }[]): M12ValidationReport {
  return { ok: issues.length === 0, issues };
}

function computeRecordHash(
  record: Omit<DurableAuthorizationRecord, "recordHash">
): string {
  return hashExcluding(record as unknown as Record<string, unknown>, ["recordHash"]);
}

function withRecordHash(
  record: Omit<DurableAuthorizationRecord, "recordHash">
): DurableAuthorizationRecord {
  return { ...record, recordHash: computeRecordHash(record) };
}

function approvedRoles(decisions: readonly AuthorizationDecision[]): Set<string> {
  return new Set(
    decisions
      .filter((decision) => decision.decision === "APPROVED")
      .map((decision) => decision.role)
  );
}

function allRolesApproved(
  request: AuthorizationRequest,
  decisions: readonly AuthorizationDecision[]
): boolean {
  const approved = approvedRoles(decisions);
  return request.requiredRoles.every((role) => approved.has(role));
}

function hasDenial(decisions: readonly AuthorizationDecision[]): boolean {
  return decisions.some((decision) => decision.decision === "DENIED");
}

export function validateDurableAuthorizationRecord(value: unknown): M12ValidationReport {
  const issues: { path: string; message: string }[] = [];
  if (!isPlainObject(value)) {
    return report([{ path: "authorizationRecord", message: "must be a plain object" }]);
  }
  const allowed = new Set(["request", "decisions", "consumedAt", "updatedAt", "recordHash"]);
  if (Object.keys(value).some((key) => !allowed.has(key))) {
    issues.push({ path: "authorizationRecord", message: "contains unknown fields" });
  }
  const record = value as unknown as DurableAuthorizationRecord;
  const requestValidation = validateAuthorizationRequest(
    record.request,
    { allowNonPending: true, now: isPlainObject(record.request) ? record.request.createdAt : undefined },
    "authorizationRecord.request"
  );
  issues.push(...requestValidation.issues);

  if (!isPlainObject(record.request) || !record.request.requiredRoles.includes("user")) {
    issues.push({
      path: "authorizationRecord.request.requiredRoles",
      message: "human user approval is always required",
    });
  }

  if (!isIsoTimestamp(record.updatedAt)) {
    issues.push({ path: "authorizationRecord.updatedAt", message: "must be an ISO timestamp" });
  }
  if (
    isPlainObject(record.request) &&
    isIsoTimestamp(record.request.createdAt) &&
    isIsoTimestamp(record.updatedAt) &&
    Date.parse(record.updatedAt) < Date.parse(record.request.createdAt)
  ) {
    issues.push({
      path: "authorizationRecord.updatedAt",
      message: "cannot precede the authorization request",
    });
  }

  const decisionIds = new Set<string>();
  const decisionRoles = new Set<string>();
  const approverIds = new Set<string>();
  const decisions = Array.isArray(record.decisions) ? record.decisions : [];
  if (!Array.isArray(record.decisions)) {
    issues.push({ path: "authorizationRecord.decisions", message: "must be an array" });
  } else if (record.decisions.length > M12_LIMITS.MAX_AUTHORIZATION_DECISIONS) {
    issues.push({
      path: "authorizationRecord.decisions",
      message: `exceeds ${M12_LIMITS.MAX_AUTHORIZATION_DECISIONS} decisions`,
    });
  }

  if (isPlainObject(record.request)) {
    const historicalRequest = { ...record.request, status: "PENDING" as const };
    decisions.forEach((decision, index) => {
      const path = `authorizationRecord.decisions[${index}]`;
      const validation = validateAuthorizationDecision(decision, historicalRequest, path);
      issues.push(...validation.issues);
      if (!isPlainObject(decision)) return;
      if (typeof decision.decisionId === "string") {
        if (decisionIds.has(decision.decisionId)) {
          issues.push({ path: `${path}.decisionId`, message: "duplicate decision id" });
        } else {
          decisionIds.add(decision.decisionId);
        }
      }
      if (typeof decision.role === "string") {
        if (decisionRoles.has(decision.role)) {
          issues.push({ path: `${path}.role`, message: "duplicate decision role" });
        } else {
          decisionRoles.add(decision.role);
        }
      }
      if (isPlainObject(decision.approver) && typeof decision.approver.id === "string") {
        if (approverIds.has(decision.approver.id)) {
          issues.push({
            path: `${path}.approver.id`,
            message: "one human cannot satisfy multiple roles",
          });
        } else {
          approverIds.add(decision.approver.id);
        }
      }
      if (
        isIsoTimestamp(decision.decidedAt) &&
        isIsoTimestamp(record.updatedAt) &&
        Date.parse(decision.decidedAt) > Date.parse(record.updatedAt)
      ) {
        issues.push({
          path: `${path}.decidedAt`,
          message: "cannot be later than the record update time",
        });
      }
    });

    const status = record.request.status;
    const denied = hasDenial(decisions);
    const complete = allRolesApproved(record.request, decisions);
    if (status === "PENDING" && (denied || complete)) {
      issues.push({
        path: "authorizationRecord.request.status",
        message: "pending request has a resolved decision set",
      });
    }
    if (status === "APPROVED" && (denied || !complete)) {
      issues.push({
        path: "authorizationRecord.request.status",
        message: "approved request is missing approvals or contains a denial",
      });
    }
    if (status === "DENIED" && !denied) {
      issues.push({
        path: "authorizationRecord.request.status",
        message: "denied request has no denial decision",
      });
    }
    if (status === "CONSUMED" && (denied || !complete)) {
      issues.push({
        path: "authorizationRecord.request.status",
        message: "consumed request is missing approvals or contains a denial",
      });
    }
    if (record.consumedAt !== undefined && status !== "CONSUMED") {
      issues.push({
        path: "authorizationRecord.consumedAt",
        message: "is only permitted for a consumed request",
      });
    }
    if (status === "CONSUMED") {
      if (!isIsoTimestamp(record.consumedAt)) {
        issues.push({
          path: "authorizationRecord.consumedAt",
          message: "consumed request requires an ISO consumption time",
        });
      } else if (
        isIsoTimestamp(record.request.createdAt) &&
        isIsoTimestamp(record.request.expiresAt) &&
        (Date.parse(record.consumedAt) < Date.parse(record.request.createdAt) ||
          Date.parse(record.consumedAt) >= Date.parse(record.request.expiresAt))
      ) {
        issues.push({
          path: "authorizationRecord.consumedAt",
          message: "consumption time is outside the authorization window",
        });
      }
    }
  }

  if (!isPlainObject(record)) {
    issues.push({ path: "authorizationRecord", message: "must be an object" });
  }
  if (typeof record.recordHash !== "string" || record.recordHash.length !== 64) {
    issues.push({ path: "authorizationRecord.recordHash", message: "must be a SHA-256 digest" });
  } else {
    const recalculated = computeRecordHash({
      request: record.request,
      decisions: record.decisions,
      consumedAt: record.consumedAt,
      updatedAt: record.updatedAt,
    });
    if (recalculated !== record.recordHash) {
      issues.push({
        path: "authorizationRecord.recordHash",
        message: "does not match record content",
      });
    }
  }
  return report(issues);
}

function clampCapacity(value: number | undefined): number {
  const candidate = Math.floor(value ?? M12_LIMITS.DEFAULT_AUTHORIZATION_STORE_CAPACITY);
  if (!Number.isFinite(candidate)) return M12_LIMITS.DEFAULT_AUTHORIZATION_STORE_CAPACITY;
  return Math.max(1, Math.min(candidate, M12_LIMITS.MAX_AUTHORIZATION_REQUESTS));
}

function validationFailure(validation: M12ValidationReport): M12Result<never> {
  return m12Fail(
    "VALIDATION_FAILED",
    validation.issues.map((entry) => `${entry.path}: ${entry.message}`).join("; ")
  );
}

class DurableAuthorizationRepositoryImpl implements DurableAuthorizationRepository {
  private readonly capacity: number;
  private readonly store: DurableRecordStore<DurableAuthorizationRecord>;

  constructor(options: DurableAuthorizationRepositoryOptions) {
    this.capacity = clampCapacity(options.capacity);
    this.store = new DurableRecordStore<DurableAuthorizationRecord>({
      storeName: "authorization",
      filePath: options.filePath,
      capacity: this.capacity,
      identify: (record) => record.request.requestId,
      secondaryKey: (record) => record.request.contentHash,
      validate: (record) => validateDurableAuthorizationRecord(record),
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

  saveRequest(request: AuthorizationRequest, now?: string): M12Result<AuthorizationRequest> {
    const at = resolvedNow(now);
    if (at === undefined) {
      return m12Fail("VALIDATION_FAILED", "request time must be an ISO timestamp");
    }
    const validation = validateAuthorizationRequest(request, { now: at });
    if (!validation.ok) return validationFailure(validation);
    if (!request.requiredRoles.includes("user")) {
      return m12Fail("VALIDATION_FAILED", "human user approval is always required");
    }
    const record = withRecordHash({
      request,
      decisions: [],
      updatedAt: request.createdAt,
    });
    const recordValidation = validateDurableAuthorizationRecord(record);
    if (!recordValidation.ok) return validationFailure(recordValidation);
    const saved = this.store.save(record);
    if (!saved.ok) return saved;
    return m12Ok({ ...saved.data.request });
  }

  getRequest(requestId: string): AuthorizationRequest | undefined {
    const record = this.store.get(requestId);
    return record === undefined ? undefined : { ...record.request };
  }

  getRecord(requestId: string): DurableAuthorizationRecord | undefined {
    return this.store.get(requestId);
  }

  getDecisions(requestId: string): readonly AuthorizationDecision[] {
    const record = this.store.get(requestId);
    return record === undefined ? [] : record.decisions.map((decision) => ({ ...decision }));
  }

  listRequests(): readonly AuthorizationRequest[] {
    return this.store.list().map((record) => ({ ...record.request }));
  }

  count(): number {
    return this.store.count();
  }

  recordDecision(
    decision: AuthorizationDecision,
    now?: string
  ): M12Result<DurableAuthorizationRecord> {
    const at = resolvedNow(now);
    if (at === undefined) {
      return m12Fail("VALIDATION_FAILED", "decision time must be an ISO timestamp");
    }
    let updated: DurableAuthorizationRecord | undefined;
    const changed = this.store.transaction((records) => {
      const existing = records.get(decision.requestId);
      if (existing === undefined) {
        return m12Fail("NOT_FOUND", "authorization request was not found");
      }
      if (existing.request.status !== "PENDING") {
        return m12Fail("CONFLICT", "authorization request is not open for a decision");
      }
      const atMs = Date.parse(at);
      if (
        atMs < Date.parse(existing.request.createdAt) ||
        atMs >= Date.parse(existing.request.expiresAt)
      ) {
        return m12Fail("CONFLICT", "authorization request is not currently valid");
      }
      if (
        isIsoTimestamp(decision.decidedAt) &&
        Date.parse(decision.decidedAt) > atMs
      ) {
        return m12Fail("VALIDATION_FAILED", "decision time cannot be in the future");
      }
      const decisionValidation = validateAuthorizationDecision(decision, existing.request);
      if (!decisionValidation.ok) return validationFailure(decisionValidation);
      if (
        existing.decisions.some((entry) => entry.decisionId === decision.decisionId)
      ) {
        return m12Fail("DUPLICATE", "decision id was already recorded");
      }
      if (existing.decisions.some((entry) => entry.role === decision.role)) {
        return m12Fail("DUPLICATE", "decision role was already recorded");
      }
      if (existing.decisions.some((entry) => entry.approver.id === decision.approver.id)) {
        return m12Fail("DUPLICATE", "this human already decided another role");
      }

      const decisions = [...existing.decisions, { ...decision }].sort((left, right) => {
        if (left.decidedAt !== right.decidedAt) {
          return left.decidedAt < right.decidedAt ? -1 : 1;
        }
        return left.decisionId.localeCompare(right.decisionId);
      });
      const status = hasDenial(decisions)
        ? "DENIED"
        : allRolesApproved(existing.request, decisions)
          ? "APPROVED"
          : "PENDING";
      const request = { ...existing.request, status } as const;
      const updatedAt = Date.parse(at) < Date.parse(existing.updatedAt)
        ? existing.updatedAt
        : at;
      const next = withRecordHash({
        request,
        decisions,
        updatedAt,
      });
      const validation = validateDurableAuthorizationRecord(next);
      if (!validation.ok) return validationFailure(validation);
      records.set(request.requestId, next);
      updated = next;
      return m12Ok(undefined);
    });
    if (!changed.ok) return changed;
    if (updated === undefined) {
      return m12Fail("OPERATION_FAILED", "decision was not recorded");
    }
    return m12Ok(updated);
  }

  assess(requestId: string, now?: string): M12Result<AuthorizationAssessment> {
    const at = resolvedNow(now);
    if (at === undefined) {
      return m12Fail("VALIDATION_FAILED", "assessment time must be an ISO timestamp");
    }
    const record = this.store.get(requestId);
    if (record === undefined) {
      return m12Fail("NOT_FOUND", "authorization request was not found");
    }
    if (record.request.status === "CONSUMED") {
      return m12Ok({
        authorized: false,
        request: record.request,
        reason: "authorization request has already been consumed",
        assessedAt: at,
      });
    }
    if (
      record.request.status === "DENIED" ||
      record.request.status === "EXPIRED" ||
      record.request.status === "INVALIDATED"
    ) {
      return m12Ok({
        authorized: false,
        request: record.request,
        reason: `authorization request is ${record.request.status.toLowerCase()}`,
        assessedAt: at,
      });
    }
    return assessAuthorization(record.request, record.decisions, at);
  }

  consume(requestId: string, now?: string): M12Result<AuthorizationRequest> {
    const at = resolvedNow(now);
    if (at === undefined) {
      return m12Fail("VALIDATION_FAILED", "consumption time must be an ISO timestamp");
    }
    let consumed: AuthorizationRequest | undefined;
    const changed = this.store.transaction((records) => {
      const existing = records.get(requestId);
      if (existing === undefined) {
        return m12Fail("NOT_FOUND", "authorization request was not found");
      }
      if (existing.request.status === "CONSUMED") {
        return m12Fail("CONFLICT", "authorization request has already been consumed");
      }
      if (existing.request.status !== "APPROVED") {
        return m12Fail("CONFLICT", "only an approved authorization request can be consumed");
      }
      const atMs = Date.parse(at);
      if (
        atMs < Date.parse(existing.request.createdAt) ||
        atMs >= Date.parse(existing.request.expiresAt)
      ) {
        return m12Fail("CONFLICT", "authorization request is not currently valid");
      }
      const request = { ...existing.request, status: "CONSUMED" as const };
      const next = withRecordHash({
        request,
        decisions: existing.decisions,
        consumedAt: at,
        updatedAt: at,
      });
      const validation = validateDurableAuthorizationRecord(next);
      if (!validation.ok) return validationFailure(validation);
      records.set(requestId, next);
      consumed = request;
      return m12Ok(undefined);
    });
    if (!changed.ok) return changed;
    if (consumed === undefined) {
      return m12Fail("OPERATION_FAILED", "authorization request was not consumed");
    }
    return m12Ok({ ...consumed });
  }

  authorizeAndConsume(
    requestId: string,
    now?: string
  ): M12Result<AuthorizationAssessment> {
    const at = resolvedNow(now);
    if (at === undefined) {
      return m12Fail("VALIDATION_FAILED", "assessment time must be an ISO timestamp");
    }
    let assessment: AuthorizationAssessment | undefined;
    const changed = this.store.transaction((records) => {
      const existing = records.get(requestId);
      if (existing === undefined) {
        return m12Fail("NOT_FOUND", "authorization request was not found");
      }
      const result = this.assess(requestId, at);
      if (!result.ok) return result;
      if (!result.data.authorized) {
        assessment = result.data;
        return m12Ok(undefined);
      }
      if (existing.request.status !== "APPROVED") {
        assessment = {
          authorized: false,
          request: existing.request,
          reason: "authorization request is not approved",
          assessedAt: at,
        };
        return m12Ok(undefined);
      }
      const request = { ...existing.request, status: "CONSUMED" as const };
      const next = withRecordHash({
        request,
        decisions: existing.decisions,
        consumedAt: at,
        updatedAt: at,
      });
      const validation = validateDurableAuthorizationRecord(next);
      if (!validation.ok) return validationFailure(validation);
      records.set(requestId, next);
      assessment = {
        authorized: true,
        request,
        approvedRoles: [...approvedRoles(existing.decisions)],
        assessedAt: at,
      };
      return m12Ok(undefined);
    });
    if (!changed.ok) return changed;
    if (assessment === undefined) {
      return m12Fail("OPERATION_FAILED", "authorization assessment was not produced");
    }
    return m12Ok(assessment);
  }

  expire(requestId: string, now?: string): M12Result<AuthorizationRequest> {
    const at = resolvedNow(now);
    if (at === undefined) {
      return m12Fail("VALIDATION_FAILED", "expiration time must be an ISO timestamp");
    }
    let expired: AuthorizationRequest | undefined;
    const changed = this.store.transaction((records) => {
      const existing = records.get(requestId);
      if (existing === undefined) {
        return m12Fail("NOT_FOUND", "authorization request was not found");
      }
      if (
        existing.request.status !== "PENDING" &&
        existing.request.status !== "APPROVED"
      ) {
        return m12Fail("CONFLICT", "authorization request cannot be expired from its state");
      }
      if (Date.parse(at) < Date.parse(existing.request.expiresAt)) {
        return m12Fail("CONFLICT", "authorization request has not expired");
      }
      const request = { ...existing.request, status: "EXPIRED" as const };
      const next = withRecordHash({
        request,
        decisions: existing.decisions,
        updatedAt: at,
      });
      const validation = validateDurableAuthorizationRecord(next);
      if (!validation.ok) return validationFailure(validation);
      records.set(requestId, next);
      expired = request;
      return m12Ok(undefined);
    });
    if (!changed.ok) return changed;
    if (expired === undefined) {
      return m12Fail("OPERATION_FAILED", "authorization request was not expired");
    }
    return m12Ok({ ...expired });
  }

  invalidate(requestId: string, now?: string): M12Result<AuthorizationRequest> {
    const at = resolvedNow(now);
    if (at === undefined) {
      return m12Fail("VALIDATION_FAILED", "invalidation time must be an ISO timestamp");
    }
    let invalidated: AuthorizationRequest | undefined;
    const changed = this.store.transaction((records) => {
      const existing = records.get(requestId);
      if (existing === undefined) {
        return m12Fail("NOT_FOUND", "authorization request was not found");
      }
      if (
        existing.request.status !== "PENDING" &&
        existing.request.status !== "APPROVED"
      ) {
        return m12Fail(
          "CONFLICT",
          "authorization request cannot be invalidated from its current state"
        );
      }
      if (Date.parse(at) < Date.parse(existing.updatedAt)) {
        return m12Fail("VALIDATION_FAILED", "invalidation time cannot move backwards");
      }
      const request = { ...existing.request, status: "INVALIDATED" as const };
      const next = withRecordHash({
        request,
        decisions: existing.decisions,
        updatedAt: at,
      });
      const validation = validateDurableAuthorizationRecord(next);
      if (!validation.ok) return validationFailure(validation);
      records.set(requestId, next);
      invalidated = request;
      return m12Ok(undefined);
    });
    if (!changed.ok) return changed;
    if (invalidated === undefined) {
      return m12Fail("OPERATION_FAILED", "authorization request was not invalidated");
    }
    return m12Ok({ ...invalidated });
  }

  verify(): boolean {
    return this.store.list().every((record) => validateDurableAuthorizationRecord(record).ok);
  }
}

export function createDurableAuthorizationRepository(
  options: DurableAuthorizationRepositoryOptions
): M12Result<DurableAuthorizationRepository> {
  try {
    if (typeof options.filePath !== "string" || options.filePath.trim().length === 0) {
      return m12Fail("VALIDATION_FAILED", "authorization store file path is required");
    }
    return m12Ok(new DurableAuthorizationRepositoryImpl(options));
  } catch (error) {
    if (error instanceof M12StorageError) return m12Fail(error.code, error.message);
    return m12Fail(
      "OPERATION_FAILED",
      error instanceof Error ? error.message : "failed to open authorization store"
    );
  }
}
