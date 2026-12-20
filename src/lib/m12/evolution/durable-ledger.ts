/**
 * M12.5 — Durable append-only evolution ledger.
 *
 * Entries are written atomically and verified as a contiguous hash chain on
 * every load. There is deliberately no update or delete operation.
 */

import { M12_LIMITS } from "../limits";
import { m12Hash } from "../serialization";
import { DurableRecordStore } from "../storage/durable-store";
import { M12StorageError } from "../storage/snapshot";
import { m12Fail, m12Ok } from "../types";
import type { EvolutionLedgerAnchor, EvolutionLedgerEntry, M12Result } from "../types";
import {
  computeEvolutionLedgerEntryHash,
  isIsoTimestamp,
  isSha256Hex,
  validateEvolutionLedgerEntry,
} from "../validation";
import type { M12ValidationReport } from "../validation";
import { verifyEvolutionLedgerEntries } from "./ledger";
import type { AppendLedgerInput } from "./ledger";

export interface DurableEvolutionLedgerOptions {
  readonly filePath: string;
  readonly capacity?: number;
  readonly now?: () => string;
  readonly lockTimeoutMs?: number;
}

export interface DurableEvolutionLedger {
  readonly recoveredFromBackup: boolean;
  readonly generation: number;
  append(input: AppendLedgerInput): M12Result<EvolutionLedgerEntry>;
  list(): readonly EvolutionLedgerEntry[];
  count(): number;
  head(): EvolutionLedgerEntry | undefined;
  verify(entries?: readonly EvolutionLedgerEntry[]): boolean;
  anchor(): EvolutionLedgerAnchor;
}

function ledgerStateReport(entries: readonly EvolutionLedgerEntry[]): M12ValidationReport {
  if (verifyEvolutionLedgerEntries(entries)) return { ok: true, issues: [] };
  return {
    ok: false,
    issues: [{ path: "ledger", message: "sequence or hash chain verification failed" }],
  };
}

function clampCapacity(value: number | undefined): number {
  const candidate = Math.floor(value ?? M12_LIMITS.MAX_LEDGER_ENTRIES);
  if (!Number.isFinite(candidate)) return M12_LIMITS.MAX_LEDGER_ENTRIES;
  return Math.max(1, Math.min(candidate, M12_LIMITS.MAX_LEDGER_ENTRIES));
}

class DurableEvolutionLedgerImpl implements DurableEvolutionLedger {
  private readonly capacity: number;
  private readonly store: DurableRecordStore<EvolutionLedgerEntry>;

  constructor(options: DurableEvolutionLedgerOptions) {
    this.capacity = clampCapacity(options.capacity);
    this.store = new DurableRecordStore<EvolutionLedgerEntry>({
      storeName: "evolution-ledger",
      filePath: options.filePath,
      capacity: this.capacity,
      identify: (record) => String(record.sequence),
      secondaryKey: (record) => record.integrityHash,
      validate: (record) => validateEvolutionLedgerEntry(record),
      validateState: (records) => ledgerStateReport(records),
      compare: (left, right) => left.sequence - right.sequence,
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

  append(input: AppendLedgerInput): M12Result<EvolutionLedgerEntry> {
    let created: EvolutionLedgerEntry | undefined;
    const changed = this.store.transaction((records) => {
      const entries = [...records.values()].sort((left, right) => left.sequence - right.sequence);
      if (entries.length >= this.capacity) {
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
      if (previous !== undefined && previous.sequence !== entries.length - 1) {
        return m12Fail("CORRUPTION", "ledger sequence is not contiguous");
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
        integrityHash: computeEvolutionLedgerEntryHash(base as unknown as EvolutionLedgerEntry),
      };
      const validation = validateEvolutionLedgerEntry(entry);
      if (!validation.ok) {
        return m12Fail(
          "VALIDATION_FAILED",
          validation.issues.map((issue) => `${issue.path}: ${issue.message}`).join("; ")
        );
      }
      records.set(String(entry.sequence), entry);
      created = entry;
      return m12Ok(undefined);
    });
    if (!changed.ok) return changed;
    if (created === undefined) {
      return m12Fail("OPERATION_FAILED", "ledger append did not produce an entry");
    }
    return m12Ok({ ...created });
  }

  list(): readonly EvolutionLedgerEntry[] {
    return this.store.list().map((entry) => ({ ...entry }));
  }

  count(): number {
    return this.store.count();
  }

  head(): EvolutionLedgerEntry | undefined {
    const entries = this.store.list();
    const last = entries[entries.length - 1];
    return last === undefined ? undefined : { ...last };
  }

  verify(entries?: readonly EvolutionLedgerEntry[]): boolean {
    return verifyEvolutionLedgerEntries(entries ?? this.store.list());
  }

  anchor(): EvolutionLedgerAnchor {
    const entries = this.store.list();
    const headHash =
      entries.length === 0 ? "0".repeat(64) : entries[entries.length - 1].integrityHash;
    return {
      anchored: true,
      anchorHash: m12Hash(`${entries.length}|${headHash}`),
      evictedCount: 0,
      headHash,
      totalRecords: entries.length,
    };
  }
}

export function createDurableEvolutionLedger(
  options: DurableEvolutionLedgerOptions
): M12Result<DurableEvolutionLedger> {
  try {
    if (typeof options.filePath !== "string" || options.filePath.trim().length === 0) {
      return m12Fail("VALIDATION_FAILED", "ledger file path is required");
    }
    return m12Ok(new DurableEvolutionLedgerImpl(options));
  } catch (error) {
    if (error instanceof M12StorageError) return m12Fail(error.code, error.message);
    return m12Fail(
      "OPERATION_FAILED",
      error instanceof Error ? error.message : "failed to open evolution ledger"
    );
  }
}
