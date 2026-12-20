/**
 * M12.7 — Evolution integrity and long-term reliability.
 *
 * This module is a read-only assessment layer over the existing M12.6 recovery
 * implementation. It does not introduce a second transaction or migration
 * path: snapshot repair remains exclusively `recoverEvolutionStorage`, and all
 * locking/atomic-write mechanics remain in the existing storage layer.
 *
 * The assessment adds:
 * - explicit schema/format/store compatibility probing;
 * - deterministic fingerprints for repeated inspection;
 * - primary/backup generation consistency checks;
 * - a safe-to-open/recovery-required summary derived from M12.6 diagnosis.
 */

import fs from "fs";
import { M12_LIMITS } from "../limits";
import { m12Hash } from "../serialization";
import {
  M12_STORAGE_FORMAT,
  M12_STORAGE_SCHEMA_VERSION,
} from "../storage/snapshot";
import { m12Fail, m12Ok } from "../types";
import type { M12Result } from "../types";
import { isPlainObject } from "../validation";
import { inspectEvolutionRecovery } from "./recovery";
import type {
  EvolutionRecoveryDiagnosis,
  EvolutionRecoveryOptions,
} from "./recovery";

export const M12_7_SUPPORTED_STORAGE_SCHEMA_VERSIONS = [
  M12_STORAGE_SCHEMA_VERSION,
] as const;

const SNAPSHOT_KEYS = [
  "format",
  "schemaVersion",
  "store",
  "generation",
  "createdAt",
  "updatedAt",
  "records",
  "checksum",
] as const;

export interface EvolutionSnapshotCompatibility {
  readonly path: string;
  readonly present: boolean;
  readonly readable: boolean;
  readonly compatible: boolean;
  readonly format?: string;
  readonly schemaVersion?: number;
  readonly store?: string;
  readonly generation?: number;
  readonly checksum?: string;
  readonly recordCount?: number;
  readonly reason?: string;
}

export interface EvolutionReliabilityAssessment {
  readonly filePath: string;
  readonly store: string;
  readonly readOnly: true;
  readonly diagnosis: EvolutionRecoveryDiagnosis;
  readonly primary: EvolutionSnapshotCompatibility;
  readonly backup: EvolutionSnapshotCompatibility;
  readonly compatible: boolean;
  readonly safeToOpen: boolean;
  readonly requiresRecovery: boolean;
  readonly transactionConsistent: boolean;
  readonly recoveryFingerprint: string;
  readonly warnings: readonly string[];
}

export function isSupportedEvolutionStorageSchemaVersion(
  value: unknown
): value is number {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    (M12_7_SUPPORTED_STORAGE_SCHEMA_VERSIONS as readonly number[]).includes(value)
  );
}

function absentSnapshot(filePath: string): EvolutionSnapshotCompatibility {
  return {
    path: filePath,
    present: false,
    readable: false,
    compatible: false,
    reason: "snapshot is not present",
  };
}

function inspectSnapshotCompatibility(
  filePath: string,
  expectedStore: string
): EvolutionSnapshotCompatibility {
  let raw: string;
  try {
    const stat = fs.statSync(filePath);
    if (stat.size > M12_LIMITS.MAX_STORAGE_BYTES) {
      return {
        path: filePath,
        present: true,
        readable: false,
        compatible: false,
        reason: "snapshot exceeds the storage byte bound",
      };
    }
    raw = fs.readFileSync(filePath, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return absentSnapshot(filePath);
    }
    return {
      path: filePath,
      present: true,
      readable: false,
      compatible: false,
      reason: error instanceof Error ? error.message : "snapshot cannot be read",
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return {
      path: filePath,
      present: true,
      readable: true,
      compatible: false,
      reason: "snapshot is not valid JSON",
    };
  }
  if (!isPlainObject(parsed)) {
    return {
      path: filePath,
      present: true,
      readable: true,
      compatible: false,
      reason: "snapshot must be a plain object",
    };
  }

  const metadata: {
    format?: string;
    schemaVersion?: number;
    store?: string;
    generation?: number;
    checksum?: string;
    recordCount?: number;
  } = {};
  if (typeof parsed.format === "string") metadata.format = parsed.format;
  if (typeof parsed.schemaVersion === "number") {
    metadata.schemaVersion = parsed.schemaVersion;
  }
  if (typeof parsed.store === "string") metadata.store = parsed.store;
  if (typeof parsed.generation === "number") {
    metadata.generation = parsed.generation;
  }
  if (typeof parsed.checksum === "string") metadata.checksum = parsed.checksum;
  if (Array.isArray(parsed.records)) {
    metadata.recordCount = parsed.records.length;
  }

  const allowed = new Set<string>(SNAPSHOT_KEYS);
  let reason: string | undefined;
  if (Object.keys(parsed).some((key) => !allowed.has(key))) {
    reason = "snapshot contains unknown fields";
  } else if (parsed.format !== M12_STORAGE_FORMAT) {
    reason = "snapshot format is not recognized";
  } else if (!isSupportedEvolutionStorageSchemaVersion(parsed.schemaVersion)) {
    reason = `unsupported snapshot schema version: ${String(parsed.schemaVersion)}`;
  } else if (parsed.store !== expectedStore) {
    reason = `snapshot store does not match "${expectedStore}"`;
  } else if (
    typeof parsed.generation !== "number" ||
    !Number.isInteger(parsed.generation) ||
    parsed.generation < 0
  ) {
    reason = "snapshot generation must be a non-negative integer";
  } else if (typeof parsed.checksum !== "string") {
    reason = "snapshot checksum is missing";
  }

  return {
    path: filePath,
    present: true,
    readable: true,
    ...metadata,
    compatible: reason === undefined,
    ...(reason !== undefined ? { reason } : {}),
  };
}

function transactionConsistencyWarning(
  diagnosis: EvolutionRecoveryDiagnosis
): string | undefined {
  if (!diagnosis.primary.valid || !diagnosis.backup.valid) return undefined;
  const primaryGeneration = diagnosis.primary.generation;
  const backupGeneration = diagnosis.backup.generation;
  if (primaryGeneration === undefined || backupGeneration === undefined) {
    return undefined;
  }
  if (backupGeneration > primaryGeneration) {
    return "backup generation exceeds primary generation";
  }
  if (primaryGeneration - backupGeneration > 1) {
    return "backup generation lags primary by more than one committed generation";
  }
  return undefined;
}

function recoveryFingerprint(
  filePath: string,
  diagnosis: EvolutionRecoveryDiagnosis,
  primary: EvolutionSnapshotCompatibility,
  backup: EvolutionSnapshotCompatibility
): string {
  const stable = {
    filePath,
    store: diagnosis.store,
    boundary: diagnosis.boundary,
    action: diagnosis.action,
    source: diagnosis.source,
    primary: {
      present: primary.present,
      compatible: primary.compatible,
      schemaVersion: primary.schemaVersion ?? null,
      generation: primary.generation ?? null,
      checksum: primary.checksum ?? null,
      recordCount: primary.recordCount ?? null,
    },
    backup: {
      present: backup.present,
      compatible: backup.compatible,
      schemaVersion: backup.schemaVersion ?? null,
      generation: backup.generation ?? null,
      checksum: backup.checksum ?? null,
      recordCount: backup.recordCount ?? null,
    },
    incompleteWrites: [...diagnosis.incompleteWrites],
  };
  return m12Hash(JSON.stringify(stable));
}

function assessmentWarnings(
  diagnosis: EvolutionRecoveryDiagnosis,
  primary: EvolutionSnapshotCompatibility,
  backup: EvolutionSnapshotCompatibility,
  transactionWarning: string | undefined
): readonly string[] {
  const warnings: string[] = [];
  if (diagnosis.incompleteWrites.length > 0) {
    warnings.push("incomplete temporary writes are retained and ignored");
  }
  if (diagnosis.lock.present) {
    warnings.push(
      diagnosis.lock.stale
        ? "stale storage lock will be reclaimed by recovery"
        : "storage lock is held; recovery may time out"
    );
  }
  if (primary.present && !primary.compatible) {
    warnings.push("primary snapshot metadata is not upgrade-compatible");
  } else if (primary.present && !diagnosis.primary.valid) {
    warnings.push("primary snapshot failed integrity validation");
  }
  if (backup.present && !backup.compatible) {
    warnings.push("backup snapshot metadata is not upgrade-compatible");
  } else if (backup.present && !diagnosis.backup.valid) {
    warnings.push("backup snapshot failed integrity validation");
  }
  if (diagnosis.action === "USE_BACKUP") {
    warnings.push("verified backup restoration is required");
  }
  if (diagnosis.action === "FAIL_CLOSED") {
    warnings.push("storage requires operator intervention");
  }
  if (transactionWarning !== undefined) {
    warnings.push(transactionWarning);
  }
  return warnings;
}

/**
 * Read-only long-term reliability assessment. Never writes, repairs, migrates
 * or deletes any snapshot, lock or temporary artifact.
 */
export function inspectEvolutionReliability(
  filePath: string,
  options: EvolutionRecoveryOptions
): M12Result<EvolutionReliabilityAssessment> {
  if (typeof filePath !== "string" || filePath.trim().length === 0) {
    return m12Fail("VALIDATION_FAILED", "storage file path is required");
  }
  if (typeof options.store !== "string" || options.store.trim().length === 0) {
    return m12Fail("VALIDATION_FAILED", "reliability store name is required");
  }

  try {
    const diagnosis = inspectEvolutionRecovery(filePath, options);
    const primary = inspectSnapshotCompatibility(filePath, options.store);
    const backup = inspectSnapshotCompatibility(
      `${filePath}.bak`,
      options.store
    );
    const transactionWarning = transactionConsistencyWarning(diagnosis);
    const transactionConsistent = transactionWarning === undefined;
    const compatible =
      diagnosis.action === "USE_PRIMARY"
        ? primary.compatible
        : diagnosis.action === "USE_BACKUP"
          ? backup.compatible
          : diagnosis.action === "USE_EMPTY"
            ? true
            : false;
    const requiresRecovery =
      diagnosis.action === "USE_BACKUP" ||
      diagnosis.action === "FAIL_CLOSED";
    const safeToOpen = diagnosis.action !== "FAIL_CLOSED" && compatible;

    return m12Ok({
      filePath,
      store: options.store,
      readOnly: true,
      diagnosis,
      primary,
      backup,
      compatible,
      safeToOpen,
      requiresRecovery,
      transactionConsistent,
      recoveryFingerprint: recoveryFingerprint(
        filePath,
        diagnosis,
        primary,
        backup
      ),
      warnings: assessmentWarnings(
        diagnosis,
        primary,
        backup,
        transactionWarning
      ),
    });
  } catch (error) {
    return m12Fail(
      "OPERATION_FAILED",
      error instanceof Error ? error.message : "evolution reliability assessment failed"
    );
  }
}
