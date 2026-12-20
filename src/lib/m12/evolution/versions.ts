/**
 * M12.4 — Candidate version history with regression and rollback records.
 *
 * This registry tracks M12 candidate evidence and rollback links. It does not
 * activate versions in production; M11's version registry and activation gates
 * remain the only live-deployment authority.
 */

import { M12_LIMITS } from "../limits";
import { hashExcluding } from "../serialization";
import { m12Fail, m12Ok } from "../types";
import type { M12Result } from "../types";
import { isIsoTimestamp, isSha256Hex } from "../validation";
import { CANDIDATE_VERSION_STATES } from "./types";
import type {
  CandidateVersion,
  CandidateVersionState,
} from "./types";

export interface RegisterCandidateVersionInput {
  readonly proposalId: string;
  readonly proposalHash: string;
  readonly candidateHash: string;
  readonly evidenceRefIds: readonly string[];
  readonly parentVersionId?: string;
  readonly now?: string;
}

export interface CandidateVersionRegistry {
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
  current(): CandidateVersion | undefined;
  list(): readonly CandidateVersion[];
}

function boundedId(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0 && value.length <= M12_LIMITS.MAX_ID_CHARS;
}

function resolvedNow(now?: string): string | undefined {
  const value = now ?? new Date().toISOString();
  return isIsoTimestamp(value) ? value : undefined;
}

const CANDIDATE_TRANSITIONS: ReadonlyMap<
  CandidateVersionState,
  readonly CandidateVersionState[]
> = new Map([
  ["CANDIDATE", ["VALIDATED", "REGRESSED", "ROLLED_BACK"]],
  ["VALIDATED", ["SUPERSEDED", "REGRESSED", "ROLLED_BACK"]],
  ["REGRESSED", ["ROLLED_BACK"]],
  ["SUPERSEDED", ["VALIDATED"]],
  ["ROLLED_BACK", []],
]);

export function isCandidateVersionTransitionAllowed(
  from: CandidateVersionState,
  to: CandidateVersionState
): boolean {
  return (CANDIDATE_TRANSITIONS.get(from) ?? []).includes(to);
}

export function computeCandidateVersionHash(
  version: Omit<CandidateVersion, "contentHash">
): string {
  return hashExcluding(version as unknown as Record<string, unknown>, ["contentHash"]);
}

export function withCandidateVersionHash(
  version: Omit<CandidateVersion, "contentHash">
): CandidateVersion {
  return {
    ...version,
    contentHash: computeCandidateVersionHash(version),
  };
}

export function verifyCandidateVersion(value: unknown): boolean {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const version = value as CandidateVersion;
  try {
    if (
      !boundedId(version.proposalId) ||
      !isSha256Hex(version.proposalHash) ||
      !isSha256Hex(version.candidateHash) ||
      !(CANDIDATE_VERSION_STATES as readonly string[]).includes(version.state) ||
      !Array.isArray(version.evidenceRefIds) ||
      version.evidenceRefIds.length === 0 ||
      !version.evidenceRefIds.every((refId) => boundedId(refId)) ||
      new Set(version.evidenceRefIds).size !== version.evidenceRefIds.length ||
      !isIsoTimestamp(version.createdAt) ||
      !isIsoTimestamp(version.updatedAt) ||
      (version.verdictHash !== undefined && !isSha256Hex(version.verdictHash)) ||
      (version.parentVersionId !== undefined && !boundedId(version.parentVersionId)) ||
      (version.reason !== undefined && !boundedId(version.reason)) ||
      (version.rolledBackAt !== undefined && !isIsoTimestamp(version.rolledBackAt))
    ) {
      return false;
    }
    return (
      version.contentHash ===
      computeCandidateVersionHash(version as unknown as Omit<CandidateVersion, "contentHash">)
    );
  } catch {
    return false;
  }
}

export function createCandidateVersionRegistry(): CandidateVersionRegistry {
  const versions = new Map<string, CandidateVersion>();
  let counter = 0;

  function update(
    versionId: string,
    state: CandidateVersionState,
    changes: Partial<CandidateVersion>
  ): CandidateVersion | undefined {
    const existing = versions.get(versionId);
    if (existing === undefined) return undefined;
    const base = { ...existing, ...changes, state };
    const next = withCandidateVersionHash(base);
    versions.set(versionId, next);
    return next;
  }

  return {
    register(input) {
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
      if (input.parentVersionId !== undefined && !versions.has(input.parentVersionId)) {
        return m12Fail("NOT_FOUND", "parent candidate version was not found");
      }
      for (const existing of versions.values()) {
        if (existing.candidateHash === input.candidateHash) {
          return m12Fail("CONFLICT", "candidate hash is already registered");
        }
      }
      const now = resolvedNow(input.now);
      if (now === undefined) {
        return m12Fail("VALIDATION_FAILED", "registration time must be an ISO timestamp");
      }
      if (versions.size >= M12_LIMITS.MAX_EXPERIMENTS_PER_PROPOSAL * M12_LIMITS.MAX_PROPOSALS_PER_SESSION * 10) {
        return m12Fail("LIMIT_EXCEEDED", "candidate version registry is full");
      }
      counter += 1;
      const version = withCandidateVersionHash({
        versionId: `candver-${counter}`,
        proposalId: input.proposalId,
        proposalHash: input.proposalHash,
        candidateHash: input.candidateHash,
        evidenceRefIds: [...input.evidenceRefIds].sort(),
        state: "CANDIDATE",
        parentVersionId: input.parentVersionId,
        createdAt: now,
        updatedAt: now,
      });
      versions.set(version.versionId, version);
      return m12Ok(version);
    },

    markValidated(versionId, verdictHash, now) {
      const existing = versions.get(versionId);
      if (existing === undefined) return m12Fail("NOT_FOUND", "candidate version was not found");
      if (existing.state !== "CANDIDATE") {
        return m12Fail("CONFLICT", "only a candidate version can be validated");
      }
      if (!isSha256Hex(verdictHash)) {
        return m12Fail("VALIDATION_FAILED", "verdict hash is required");
      }
      const at = resolvedNow(now);
      if (at === undefined) return m12Fail("VALIDATION_FAILED", "time must be an ISO timestamp");

      for (const other of versions.values()) {
        if (
          other.versionId !== versionId &&
          other.proposalId === existing.proposalId &&
          other.state === "VALIDATED"
        ) {
          update(other.versionId, "SUPERSEDED", { updatedAt: at });
        }
      }
      const next = update(versionId, "VALIDATED", {
        verdictHash,
        updatedAt: at,
        reason: undefined,
      });
      return next === undefined
        ? m12Fail("NOT_FOUND", "candidate version was not found")
        : m12Ok(next);
    },

    markRegressed(versionId, verdictHash, reason, now) {
      const existing = versions.get(versionId);
      if (existing === undefined) return m12Fail("NOT_FOUND", "candidate version was not found");
      if (existing.state !== "CANDIDATE" && existing.state !== "VALIDATED") {
        return m12Fail("CONFLICT", "version cannot be marked regressed from its current state");
      }
      if (!isSha256Hex(verdictHash)) {
        return m12Fail("VALIDATION_FAILED", "verdict hash is required");
      }
      if (!boundedId(reason)) {
        return m12Fail("VALIDATION_FAILED", "regression reason is required");
      }
      const at = resolvedNow(now);
      if (at === undefined) return m12Fail("VALIDATION_FAILED", "time must be an ISO timestamp");
      const next = update(versionId, "REGRESSED", {
        verdictHash,
        reason,
        updatedAt: at,
      });
      return next === undefined
        ? m12Fail("NOT_FOUND", "candidate version was not found")
        : m12Ok(next);
    },

    rollback(versionId, reason, now) {
      const existing = versions.get(versionId);
      if (existing === undefined) return m12Fail("NOT_FOUND", "candidate version was not found");
      if (existing.state !== "VALIDATED" && existing.state !== "REGRESSED") {
        return m12Fail("CONFLICT", "only validated or regressed versions can be rolled back");
      }
      if (!boundedId(reason)) {
        return m12Fail("VALIDATION_FAILED", "rollback reason is required");
      }
      const at = resolvedNow(now);
      if (at === undefined) return m12Fail("VALIDATION_FAILED", "time must be an ISO timestamp");

      const next = update(versionId, "ROLLED_BACK", {
        reason,
        rolledBackAt: at,
        updatedAt: at,
      });
      if (existing.parentVersionId !== undefined) {
        const parent = versions.get(existing.parentVersionId);
        if (parent?.state === "SUPERSEDED") {
          update(parent.versionId, "VALIDATED", { updatedAt: at });
        }
      }
      return next === undefined
        ? m12Fail("NOT_FOUND", "candidate version was not found")
        : m12Ok(next);
    },

    get(versionId) {
      const found = versions.get(versionId);
      return found === undefined ? undefined : { ...found };
    },

    current() {
      let latest: CandidateVersion | undefined;
      for (const version of versions.values()) {
        if (version.state !== "VALIDATED") continue;
        if (latest === undefined || version.updatedAt > latest.updatedAt) latest = version;
      }
      return latest === undefined ? undefined : { ...latest };
    },

    list() {
      return [...versions.values()]
        .sort((left, right) => {
          if (left.createdAt !== right.createdAt) {
            return left.createdAt < right.createdAt ? -1 : 1;
          }
          return left.versionId < right.versionId ? -1 : left.versionId > right.versionId ? 1 : 0;
        })
        .map((version) => ({ ...version }));
    },
  };
}
