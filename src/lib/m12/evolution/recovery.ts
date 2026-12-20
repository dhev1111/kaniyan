/**
 * M12.5 — Read-only storage recovery inspection.
 *
 * Reports leftover temp/lock artifacts and snapshot presence without deleting,
 * rewriting or otherwise discarding any security-relevant history.
 *
 * M12.6 — Transaction-boundary diagnosis and deterministic recovery.
 *
 * A snapshot transaction commits at the atomic rename of the prepared temp file
 * onto the primary path. Before that commit point the previous primary/backup
 * remains authoritative. Recovery never loads an uncommitted temp file, never
 * applies an operation such as authorization consumption, and repairs only from
 * an independently verified snapshot. Every inspection API in this module is
 * read-only; only the explicit `recoverEvolutionStorage` call may atomically
 * restore a verified backup and archive a corrupt primary for audit.
 */

import fs from "fs";
import path from "path";
import { M12_LIMITS } from "../limits";
import { m12Hash } from "../serialization";
import {
  createSnapshotEnvelope,
  M12StorageError,
  parseSnapshotJson,
  withStorageLock,
  writeSnapshotFile,
} from "../storage/snapshot";
import type { ParsedSnapshot } from "../storage/snapshot";
import { m12Fail, m12Ok } from "../types";
import type { M12ErrorCode, M12Result } from "../types";
import type { M12ValidationReport } from "../validation";

export interface EvolutionStorageInspection {
  readonly filePath: string;
  readonly primaryPresent: boolean;
  readonly backupPresent: boolean;
  readonly lockPresent: boolean;
  readonly incompleteWrites: readonly string[];
}

export function inspectEvolutionStorage(filePath: string): EvolutionStorageInspection {
  const directory = path.dirname(filePath);
  const base = path.basename(filePath);
  let names: string[] = [];
  try {
    names = fs.readdirSync(directory);
  } catch {
    names = [];
  }
  const incompleteWrites = names
    .filter((name) => name.startsWith(`${base}.`) && name.endsWith(".tmp"))
    .sort();
  return {
    filePath,
    primaryPresent: fs.existsSync(filePath),
    backupPresent: fs.existsSync(`${filePath}.bak`),
    lockPresent: fs.existsSync(`${filePath}.lock`),
    incompleteWrites,
  };
}

export const EVOLUTION_RECOVERY_BOUNDARIES = [
  "CLEAN_EMPTY",
  "CLEAN_PRIMARY",
  "PRIMARY_VALID_BACKUP_CORRUPT",
  "COMMITTED_LOCK_PRESENT",
  "UNCOMMITTED_TEMP",
  "INTERRUPTED_FIRST_WRITE",
  "PRIMARY_MISSING_BACKUP_VALID",
  "INTERRUPTED_ROTATION",
  "PRIMARY_CORRUPT_BACKUP_VALID",
  "UNRECOVERABLE_CORRUPTION",
] as const;

export type EvolutionRecoveryBoundary =
  (typeof EVOLUTION_RECOVERY_BOUNDARIES)[number];

export const EVOLUTION_RECOVERY_ACTIONS = [
  "USE_PRIMARY",
  "USE_BACKUP",
  "USE_EMPTY",
  "FAIL_CLOSED",
] as const;

export type EvolutionRecoveryAction =
  (typeof EVOLUTION_RECOVERY_ACTIONS)[number];

export type EvolutionRecoverySource = "PRIMARY" | "BACKUP" | "EMPTY" | "NONE";

export interface EvolutionSnapshotProbe {
  readonly path: string;
  readonly present: boolean;
  readonly valid: boolean;
  readonly bytes?: number;
  readonly generation?: number;
  readonly checksum?: string;
  readonly recordCount?: number;
  readonly errorCode?: M12ErrorCode;
  readonly errorMessage?: string;
}

export interface EvolutionLockProbe {
  readonly path: string;
  readonly present: boolean;
  readonly stale: boolean;
  readonly ageMs?: number;
}

export interface EvolutionRecoveryDiagnosis {
  readonly filePath: string;
  readonly store: string;
  readonly readOnly: true;
  readonly boundary: EvolutionRecoveryBoundary;
  readonly action: EvolutionRecoveryAction;
  readonly recoverable: boolean;
  readonly source: EvolutionRecoverySource;
  readonly primary: EvolutionSnapshotProbe;
  readonly backup: EvolutionSnapshotProbe;
  readonly incompleteWrites: readonly string[];
  readonly lock: EvolutionLockProbe;
  readonly generation?: number;
  readonly checksum?: string;
  readonly recordCount?: number;
  readonly error?: { readonly code: M12ErrorCode; readonly message: string };
}

export interface EvolutionRecoveryOptions {
  readonly store: string;
  readonly maxRecords?: number;
  readonly validateRecord?: (record: unknown) => M12ValidationReport;
  readonly validateRecords?: (records: readonly unknown[]) => M12ValidationReport;
  readonly lockTimeoutMs?: number;
  readonly nowMs?: number;
}

export interface EvolutionRecoveryResult {
  readonly diagnosis: EvolutionRecoveryDiagnosis;
  readonly repaired: boolean;
  readonly restoredFromBackup: boolean;
  readonly archivedCorruptPrimary?: string;
  readonly retainedIncompleteWrites: readonly string[];
  readonly finalPrimary: EvolutionSnapshotProbe;
}

interface SnapshotEvaluation {
  readonly probe: EvolutionSnapshotProbe;
  readonly parsed?: ParsedSnapshot;
}

interface DiagnosisInternal {
  readonly diagnosis: EvolutionRecoveryDiagnosis;
  readonly primaryEvaluation: SnapshotEvaluation;
  readonly backupEvaluation: SnapshotEvaluation;
}

function reportMessage(report: M12ValidationReport): string {
  return report.issues
    .map((entry) => `${entry.path}: ${entry.message}`)
    .join("; ");
}

function resolvedMaxRecords(value: number | undefined): number {
  if (value === undefined) return M12_LIMITS.MAX_STORAGE_RECORDS;
  const candidate = Math.floor(value);
  if (!Number.isFinite(candidate)) return M12_LIMITS.MAX_STORAGE_RECORDS;
  return Math.max(1, Math.min(candidate, M12_LIMITS.MAX_STORAGE_RECORDS));
}

function evaluateSnapshotFile(
  filePath: string,
  store: string,
  maxRecords: number,
  validateRecord?: (record: unknown) => M12ValidationReport,
  validateRecords?: (records: readonly unknown[]) => M12ValidationReport
): SnapshotEvaluation {
  let raw: string;
  try {
    raw = fs.readFileSync(filePath, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return {
        probe: { path: filePath, present: false, valid: false },
      };
    }
    return {
      probe: {
        path: filePath,
        present: true,
        valid: false,
        errorCode: "OPERATION_FAILED",
        errorMessage: error instanceof Error ? error.message : "failed to read snapshot",
      },
    };
  }

  const bytes = Buffer.byteLength(raw, "utf8");
  try {
    const parsed = parseSnapshotJson(raw, store, maxRecords);
    if (validateRecord !== undefined) {
      for (let index = 0; index < parsed.records.length; index += 1) {
        const report = validateRecord(parsed.records[index]);
        if (!report.ok) {
          throw new M12StorageError(
            "CORRUPTION",
            `snapshot record ${index} is invalid: ${reportMessage(report)}`
          );
        }
      }
    }
    if (validateRecords !== undefined) {
      const report = validateRecords(parsed.records);
      if (!report.ok) {
        throw new M12StorageError(
          "CORRUPTION",
          `snapshot record state is invalid: ${reportMessage(report)}`
        );
      }
    }
    let checksum: string | undefined;
    try {
      const envelope = JSON.parse(raw) as { checksum?: unknown };
      if (typeof envelope.checksum === "string") checksum = envelope.checksum;
    } catch {
      checksum = undefined;
    }
    return {
      parsed,
      probe: {
        path: filePath,
        present: true,
        valid: true,
        bytes,
        generation: parsed.generation,
        checksum,
        recordCount: parsed.records.length,
      },
    };
  } catch (error) {
    const code = error instanceof M12StorageError ? error.code : "CORRUPTION";
    const message = error instanceof Error ? error.message : "snapshot validation failed";
    return {
      probe: {
        path: filePath,
        present: true,
        valid: false,
        bytes,
        errorCode: code,
        errorMessage: message,
      },
    };
  }
}

function probeLock(filePath: string, nowMs: number): EvolutionLockProbe {
  const lockPath = `${filePath}.lock`;
  try {
    const stat = fs.statSync(lockPath);
    const ageMs = Math.max(0, nowMs - stat.mtimeMs);
    return {
      path: lockPath,
      present: true,
      stale: ageMs > M12_LIMITS.STORAGE_LOCK_STALE_MS,
      ageMs,
    };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return { path: lockPath, present: false, stale: false };
    }
    return { path: lockPath, present: true, stale: false };
  }
}

function listIncompleteWrites(filePath: string): readonly string[] {
  const directory = path.dirname(filePath);
  const base = path.basename(filePath);
  let names: string[] = [];
  try {
    names = fs.readdirSync(directory);
  } catch {
    names = [];
  }
  return names
    .filter((name) => name.startsWith(`${base}.`) && name.endsWith(".tmp"))
    .sort();
}

function diagnoseStorage(
  filePath: string,
  options: EvolutionRecoveryOptions,
  ignoreLock: boolean
): DiagnosisInternal {
  const store = options.store;
  const maxRecords = resolvedMaxRecords(options.maxRecords);
  const primaryEvaluation = evaluateSnapshotFile(
    filePath,
    store,
    maxRecords,
    options.validateRecord,
    options.validateRecords
  );
  const backupEvaluation = evaluateSnapshotFile(
    `${filePath}.bak`,
    store,
    maxRecords,
    options.validateRecord,
    options.validateRecords
  );
  const primary = primaryEvaluation.probe;
  const backup = backupEvaluation.probe;
  const incompleteWrites = listIncompleteWrites(filePath);
  const lock = ignoreLock
    ? { path: `${filePath}.lock`, present: false, stale: false }
    : probeLock(filePath, options.nowMs ?? Date.now());
  const temporaryCount = incompleteWrites.length;

  let boundary: EvolutionRecoveryBoundary;
  let action: EvolutionRecoveryAction;
  let source: EvolutionRecoverySource;
  let recoverable = true;
  let error: { code: M12ErrorCode; message: string } | undefined;

  if (primary.valid) {
    if (temporaryCount > 0) {
      boundary = "UNCOMMITTED_TEMP";
    } else if (backup.present && !backup.valid) {
      boundary = "PRIMARY_VALID_BACKUP_CORRUPT";
    } else if (lock.present) {
      boundary = "COMMITTED_LOCK_PRESENT";
    } else {
      boundary = "CLEAN_PRIMARY";
    }
    action = "USE_PRIMARY";
    source = "PRIMARY";
  } else if (
    backup.valid &&
    (!primary.present || primary.errorCode === "CORRUPTION")
  ) {
    // Only a corrupt primary is recoverable from a verified backup. An
    // unsupported schema or unreadable file must fail closed rather than
    // silently downgrade to older history.
    if (!primary.present && temporaryCount > 0) {
      boundary = "INTERRUPTED_ROTATION";
    } else if (!primary.present) {
      boundary = "PRIMARY_MISSING_BACKUP_VALID";
    } else {
      boundary = "PRIMARY_CORRUPT_BACKUP_VALID";
    }
    action = "USE_BACKUP";
    source = "BACKUP";
  } else if (!primary.present && !backup.present) {
    if (temporaryCount > 0) {
      boundary = "INTERRUPTED_FIRST_WRITE";
    } else {
      boundary = "CLEAN_EMPTY";
    }
    action = "USE_EMPTY";
    source = "EMPTY";
  } else {
    boundary = "UNRECOVERABLE_CORRUPTION";
    action = "FAIL_CLOSED";
    source = "NONE";
    recoverable = false;
    const primaryDetail = primary.present
      ? `${primary.errorCode ?? "CORRUPTION"}: ${primary.errorMessage ?? "invalid primary"}`
      : "primary missing";
    const backupDetail = backup.present
      ? `${backup.errorCode ?? "CORRUPTION"}: ${backup.errorMessage ?? "invalid backup"}`
      : "backup missing";
    error = {
      code: primary.errorCode ?? backup.errorCode ?? "CORRUPTION",
      message: `unrecoverable snapshot state (${primaryDetail}; ${backupDetail})`,
    };
  }

  const chosen =
    source === "PRIMARY"
      ? primaryEvaluation
      : source === "BACKUP"
        ? backupEvaluation
        : undefined;

  const diagnosis: EvolutionRecoveryDiagnosis = {
    filePath,
    store,
    readOnly: true,
    boundary,
    action,
    recoverable,
    source,
    primary,
    backup,
    incompleteWrites,
    lock,
    ...(chosen?.parsed !== undefined
      ? {
          generation: chosen.parsed.generation,
          checksum: chosen.probe.checksum,
          recordCount: chosen.parsed.records.length,
        }
      : {}),
    ...(error !== undefined ? { error } : {}),
  };
  return { diagnosis, primaryEvaluation, backupEvaluation };
}

/** Read-only transaction-boundary diagnosis. Never writes or removes files. */
export function inspectEvolutionRecovery(
  filePath: string,
  options: EvolutionRecoveryOptions
): EvolutionRecoveryDiagnosis {
  if (typeof filePath !== "string" || filePath.trim().length === 0) {
    throw new M12StorageError("VALIDATION_FAILED", "storage file path is required");
  }
  if (typeof options.store !== "string" || options.store.trim().length === 0) {
    throw new M12StorageError("VALIDATION_FAILED", "recovery store name is required");
  }
  return diagnoseStorage(filePath, options, false).diagnosis;
}

function archiveCorruptPrimary(filePath: string): string {
  let raw: string;
  try {
    raw = fs.readFileSync(filePath, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      throw new M12StorageError("OPERATION_FAILED", "corrupt primary disappeared");
    }
    throw new M12StorageError(
      "OPERATION_FAILED",
      error instanceof Error ? error.message : "failed to read corrupt primary"
    );
  }
  const digest = m12Hash(raw).slice(0, 16);
  for (let index = 0; index < 10_000; index += 1) {
    const suffix = index === 0 ? digest : `${digest}.${index}`;
    const target = `${filePath}.corrupt.${suffix}`;
    if (!fs.existsSync(target)) {
      try {
        fs.renameSync(filePath, target);
      } catch (error) {
        throw new M12StorageError(
          "OPERATION_FAILED",
          error instanceof Error ? error.message : "failed to archive corrupt primary"
        );
      }
      return target;
    }
    try {
      if (fs.readFileSync(target, "utf8") === raw) {
        try {
          fs.unlinkSync(filePath);
        } catch (error) {
          throw new M12StorageError(
            "OPERATION_FAILED",
            error instanceof Error ? error.message : "failed to remove duplicate corrupt primary"
          );
        }
        return target;
      }
    } catch (error) {
      if (error instanceof M12StorageError) throw error;
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        throw new M12StorageError(
          "OPERATION_FAILED",
          error instanceof Error ? error.message : "failed to inspect corrupt archive"
        );
      }
    }
  }
  throw new M12StorageError("LIMIT_EXCEEDED", "corrupt primary archive limit exceeded");
}

/**
 * Deterministic, idempotent recovery under the storage lock.
 *
 * - A valid primary is authoritative; uncommitted temp files are retained and
 *   reported, never applied.
 * - If the primary is missing/corrupt and the backup verifies, the corrupt
 *   primary (when present) is archived with content-addressed naming and the
 *   primary is atomically restored from the verified backup.
 * - If neither snapshot verifies, recovery fails closed without mutation.
 */
export function recoverEvolutionStorage(
  filePath: string,
  options: EvolutionRecoveryOptions
): M12Result<EvolutionRecoveryResult> {
  if (typeof filePath !== "string" || filePath.trim().length === 0) {
    return m12Fail("VALIDATION_FAILED", "storage file path is required");
  }
  if (typeof options.store !== "string" || options.store.trim().length === 0) {
    return m12Fail("VALIDATION_FAILED", "recovery store name is required");
  }
  const maxRecords = resolvedMaxRecords(options.maxRecords);
  try {
    return withStorageLock(
      filePath,
      options.lockTimeoutMs ?? M12_LIMITS.STORAGE_LOCK_TIMEOUT_MS,
      () => {
        const internal = diagnoseStorage(filePath, options, true);
        const diagnosis = internal.diagnosis;
        if (diagnosis.action === "FAIL_CLOSED") {
          return m12Fail(
            diagnosis.error?.code ?? "CORRUPTION",
            diagnosis.error?.message ?? "unrecoverable snapshot state"
          );
        }
        const evaluateFinal = (): EvolutionSnapshotProbe =>
          evaluateSnapshotFile(
            filePath,
            options.store,
            maxRecords,
            options.validateRecord,
            options.validateRecords
          ).probe;
        if (diagnosis.action === "USE_PRIMARY" || diagnosis.action === "USE_EMPTY") {
          return m12Ok({
            diagnosis,
            repaired: false,
            restoredFromBackup: false,
            retainedIncompleteWrites: diagnosis.incompleteWrites,
            finalPrimary: evaluateFinal(),
          });
        }

        const backupParsed = internal.backupEvaluation.parsed;
        if (backupParsed === undefined) {
          return m12Fail("CORRUPTION", "verified backup snapshot is unavailable");
        }
        let archivedCorruptPrimary: string | undefined;
        if (diagnosis.primary.present) {
          archivedCorruptPrimary = archiveCorruptPrimary(filePath);
        }
        const envelope = createSnapshotEnvelope<unknown>({
          store: options.store,
          generation: backupParsed.generation,
          createdAt: backupParsed.createdAt,
          updatedAt: backupParsed.updatedAt,
          records: backupParsed.records,
        });
        writeSnapshotFile(filePath, envelope, { preserveBackup: true });
        const finalPrimary = evaluateFinal();
        if (!finalPrimary.valid) {
          return m12Fail(
            finalPrimary.errorCode ?? "OPERATION_FAILED",
            finalPrimary.errorMessage ?? "restored primary failed verification"
          );
        }
        return m12Ok({
          diagnosis,
          repaired: true,
          restoredFromBackup: true,
          ...(archivedCorruptPrimary !== undefined ? { archivedCorruptPrimary } : {}),
          retainedIncompleteWrites: diagnosis.incompleteWrites,
          finalPrimary,
        });
      }
    );
  } catch (error) {
    if (error instanceof M12StorageError) return m12Fail(error.code, error.message);
    return m12Fail(
      "OPERATION_FAILED",
      error instanceof Error ? error.message : "evolution storage recovery failed"
    );
  }
}
