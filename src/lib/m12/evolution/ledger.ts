/**
 * M12.4 — Append-only evolution ledger.
 *
 * Entries are hash-chained in memory and verified structurally. This is an
 * evidence/audit surface only: no record in it can authorize or perform a
 * mutation.
 */

import { M12_LIMITS } from "../limits";
import { m12Hash } from "../serialization";
import { m12Fail, m12Ok } from "../types";
import type {
  EvolutionLedgerAnchor,
  EvolutionLedgerEntry,
  EvolutionLedgerKind,
  M12Result,
} from "../types";
import {
  computeEvolutionLedgerEntryHash,
  isIsoTimestamp,
  isSha256Hex,
  validateEvolutionLedgerEntry,
} from "../validation";

export interface AppendLedgerInput {
  readonly kind: EvolutionLedgerKind;
  readonly subjectId: string;
  readonly subjectHash: string;
  readonly payloadHash: string;
  readonly recordedAt?: string;
}

export interface EvolutionLedger {
  append(input: AppendLedgerInput): M12Result<EvolutionLedgerEntry>;
  list(): readonly EvolutionLedgerEntry[];
  verify(entries?: readonly EvolutionLedgerEntry[]): boolean;
  anchor(): EvolutionLedgerAnchor;
}

function cloneEntry(entry: EvolutionLedgerEntry): EvolutionLedgerEntry {
  return { ...entry };
}

/** Verifies sequence, genesis linkage, chain hashes and monotonic time. */
export function verifyEvolutionLedgerEntries(
  chain: readonly EvolutionLedgerEntry[]
): boolean {
  let previousHash = "0".repeat(64);
  let previousTime: number | undefined;
  for (let index = 0; index < chain.length; index += 1) {
    const entry = chain[index];
    if (entry.sequence !== index) return false;
    if (entry.previousHash !== previousHash) return false;
    if (!validateEvolutionLedgerEntry(entry).ok) return false;
    if (entry.integrityHash !== computeEvolutionLedgerEntryHash(entry)) return false;
    const time = Date.parse(entry.recordedAt);
    if (!Number.isFinite(time)) return false;
    if (previousTime !== undefined && time < previousTime) return false;
    previousTime = time;
    previousHash = entry.integrityHash;
  }
  return true;
}

export function createEvolutionLedger(): EvolutionLedger {
  const entries: EvolutionLedgerEntry[] = [];

  return {
    append(input) {
      if (entries.length >= M12_LIMITS.MAX_LEDGER_ENTRIES) {
        return m12Fail("LIMIT_EXCEEDED", "evolution ledger is full");
      }
      if (
        typeof input.subjectId !== "string" ||
        input.subjectId.trim().length === 0 ||
        input.subjectId.length > M12_LIMITS.MAX_ID_CHARS
      ) {
        return m12Fail("VALIDATION_FAILED", "subjectId is required and bounded");
      }
      if (!isSha256Hex(input.subjectHash) || !isSha256Hex(input.payloadHash)) {
        return m12Fail("VALIDATION_FAILED", "subject and payload hashes must be SHA-256 digests");
      }
      const recordedAt = input.recordedAt ?? new Date().toISOString();
      if (!isIsoTimestamp(recordedAt)) {
        return m12Fail("VALIDATION_FAILED", "recordedAt must be an ISO timestamp");
      }
      const previous = entries[entries.length - 1];
      if (previous !== undefined && Date.parse(recordedAt) < Date.parse(previous.recordedAt)) {
        return m12Fail("VALIDATION_FAILED", "ledger time cannot move backwards");
      }

      const base = {
        sequence: entries.length,
        kind: input.kind,
        subjectId: input.subjectId,
        subjectHash: input.subjectHash,
        previousHash: previous?.integrityHash ?? "0".repeat(64),
        recordedAt,
        payloadHash: input.payloadHash,
      };
      const entry: EvolutionLedgerEntry = {
        ...base,
        integrityHash: computeEvolutionLedgerEntryHash(
          base as unknown as EvolutionLedgerEntry
        ),
      };
      const report = validateEvolutionLedgerEntry(entry);
      if (!report.ok) {
        return m12Fail(
          "VALIDATION_FAILED",
          report.issues.map((issue) => `${issue.path}: ${issue.message}`).join("; ")
        );
      }
      entries.push(entry);
      return m12Ok(cloneEntry(entry));
    },

    list() {
      return entries.map(cloneEntry);
    },

    verify(override) {
      return verifyEvolutionLedgerEntries(override ?? entries);
    },

    anchor() {
      const headHash =
        entries.length === 0 ? "0".repeat(64) : entries[entries.length - 1].integrityHash;
      return {
        anchored: true,
        anchorHash: m12Hash(`${entries.length}|${headHash}`),
        evictedCount: 0,
        headHash,
        totalRecords: entries.length,
      };
    },
  };
}
