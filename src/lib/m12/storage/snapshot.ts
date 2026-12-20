/**
 * M12.2 — Durable snapshot envelope, atomic file writes and recovery.
 *
 * Snapshots are canonical, checksum-bound and written through a private lock.
 * The checksum detects accidental or partial tampering; it is unkeyed SHA-256
 * and is not a cryptographic authenticity guarantee.
 */

import crypto from "crypto";
import fs from "fs";
import path from "path";
import { M12_LIMITS } from "../limits";
import {
  canonicalStringifyWithLimit,
  hashEquals,
  m12Hash,
} from "../serialization";
import type { M12ErrorCode } from "../types";
import { isIsoTimestamp, isSha256Hex } from "../validation";

export const M12_STORAGE_FORMAT = "kaniyan/m12-store@1";
export const M12_STORAGE_SCHEMA_VERSION = 1;

export interface M12SnapshotEnvelope<T> {
  readonly format: typeof M12_STORAGE_FORMAT;
  readonly schemaVersion: number;
  readonly store: string;
  readonly generation: number;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly records: readonly T[];
  readonly checksum: string;
}

export interface ParsedSnapshot {
  readonly generation: number;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly records: readonly unknown[];
}

export interface ReadSnapshotResult extends ParsedSnapshot {
  readonly exists: boolean;
  readonly recoveredFromBackup: boolean;
}

export class M12StorageError extends Error {
  readonly code: M12ErrorCode;

  constructor(code: M12ErrorCode, message: string) {
    super(message);
    this.name = "M12StorageError";
    this.code = code;
  }
}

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

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function snapshotChecksum(value: Record<string, unknown>): string {
  const checksummed = { ...value };
  delete checksummed.checksum;
  return m12Hash(canonicalStringifyWithLimit(checksummed, M12_LIMITS.MAX_STORAGE_BYTES));
}

export function createSnapshotEnvelope<T>(input: {
  readonly store: string;
  readonly generation: number;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly records: readonly T[];
}): M12SnapshotEnvelope<T> {
  const body = {
    format: M12_STORAGE_FORMAT,
    schemaVersion: M12_STORAGE_SCHEMA_VERSION,
    store: input.store,
    generation: input.generation,
    createdAt: input.createdAt,
    updatedAt: input.updatedAt,
    records: input.records,
  } as const;
  return {
    ...body,
    checksum: snapshotChecksum(body as unknown as Record<string, unknown>),
  };
}

export function parseSnapshotJson(
  json: string,
  expectedStore: string,
  maxRecords: number
): ParsedSnapshot {
  if (typeof json !== "string" || Buffer.byteLength(json, "utf8") > M12_LIMITS.MAX_STORAGE_BYTES) {
    throw new M12StorageError(
      "CORRUPTION",
      `snapshot exceeds the ${M12_LIMITS.MAX_STORAGE_BYTES} byte bound`
    );
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    throw new M12StorageError("CORRUPTION", "snapshot is not valid JSON");
  }
  if (!isPlainObject(parsed)) {
    throw new M12StorageError("CORRUPTION", "snapshot must be a plain object");
  }

  const allowed = new Set<string>(SNAPSHOT_KEYS);
  for (const key of Object.keys(parsed)) {
    if (!allowed.has(key)) {
      throw new M12StorageError("CORRUPTION", `snapshot has unknown field "${key}"`);
    }
  }

  if (parsed.format !== M12_STORAGE_FORMAT) {
    throw new M12StorageError("CORRUPTION", "snapshot format is not recognized");
  }
  if (parsed.schemaVersion !== M12_STORAGE_SCHEMA_VERSION) {
    throw new M12StorageError(
      "UNSUPPORTED_VERSION",
      `unsupported snapshot schema version: ${String(parsed.schemaVersion)}`
    );
  }
  if (parsed.store !== expectedStore) {
    throw new M12StorageError(
      "CORRUPTION",
      `snapshot store "${String(parsed.store)}" does not match "${expectedStore}"`
    );
  }
  if (
    typeof parsed.generation !== "number" ||
    !Number.isInteger(parsed.generation) ||
    parsed.generation < 0
  ) {
    throw new M12StorageError("CORRUPTION", "snapshot generation must be a non-negative integer");
  }
  if (!isIsoTimestamp(parsed.createdAt) || !isIsoTimestamp(parsed.updatedAt)) {
    throw new M12StorageError("CORRUPTION", "snapshot timestamps must be ISO-8601 UTC");
  }
  if (!Array.isArray(parsed.records)) {
    throw new M12StorageError("CORRUPTION", "snapshot records must be an array");
  }
  if (parsed.records.length > maxRecords) {
    throw new M12StorageError(
      "LIMIT_EXCEEDED",
      `snapshot exceeds the ${maxRecords} record bound`
    );
  }
  const checksum = parsed.checksum;
  if (!isSha256Hex(checksum)) {
    throw new M12StorageError("CORRUPTION", "snapshot checksum must be a SHA-256 digest");
  }

  let expectedChecksum: string;
  try {
    expectedChecksum = snapshotChecksum(parsed);
  } catch {
    throw new M12StorageError("CORRUPTION", "snapshot cannot be canonicalized");
  }
  if (!hashEquals(expectedChecksum, checksum)) {
    throw new M12StorageError("CORRUPTION", "snapshot checksum does not match its content");
  }

  return {
    generation: parsed.generation,
    createdAt: parsed.createdAt,
    updatedAt: parsed.updatedAt,
    records: parsed.records,
  };
}

function readJsonFile(file: string): string | undefined {
  try {
    return fs.readFileSync(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw new M12StorageError("OPERATION_FAILED", `failed to read snapshot: ${file}`);
  }
}

/** Reads only the `.bak` snapshot, if present. */
export function readBackupSnapshotFile(
  filePath: string,
  store: string,
  maxRecords: number
): ParsedSnapshot | undefined {
  const backupJson = readJsonFile(`${filePath}.bak`);
  if (backupJson === undefined) return undefined;
  return parseSnapshotJson(backupJson, store, maxRecords);
}

export function readSnapshotFile(
  filePath: string,
  store: string,
  maxRecords: number
): ReadSnapshotResult {
  const backupPath = `${filePath}.bak`;
  const primaryJson = readJsonFile(filePath);

  if (primaryJson === undefined) {
    const backupJson = readJsonFile(backupPath);
    if (backupJson === undefined) {
      return {
        exists: false,
        recoveredFromBackup: false,
        generation: 0,
        createdAt: new Date(0).toISOString(),
        updatedAt: new Date(0).toISOString(),
        records: [],
      };
    }
    const parsed = parseSnapshotJson(backupJson, store, maxRecords);
    return { ...parsed, exists: true, recoveredFromBackup: true };
  }

  try {
    const parsed = parseSnapshotJson(primaryJson, store, maxRecords);
    return { ...parsed, exists: true, recoveredFromBackup: false };
  } catch (error) {
    if (!(error instanceof M12StorageError) || error.code !== "CORRUPTION") throw error;
    const backupJson = readJsonFile(backupPath);
    if (backupJson === undefined) throw error;
    try {
      const parsed = parseSnapshotJson(backupJson, store, maxRecords);
      return { ...parsed, exists: true, recoveredFromBackup: true };
    } catch {
      throw error;
    }
  }
}

function fsyncDirectory(directory: string): void {
  let descriptor: number | undefined;
  try {
    descriptor = fs.openSync(directory, "r");
    fs.fsyncSync(descriptor);
  } catch {
    // Directory fsync is not supported on every filesystem; the file itself
    // was already fsynced before rename.
  } finally {
    if (descriptor !== undefined) {
      try {
        fs.closeSync(descriptor);
      } catch {
        // ignore close failure
      }
    }
  }
}

export interface WriteSnapshotOptions {
  /**
   * When loading recovered from `.bak` because the primary was corrupt, keep
   * that known-good backup instead of replacing it with the corrupt primary.
   */
  readonly preserveBackup?: boolean;
}

export function writeSnapshotFile<T>(
  filePath: string,
  snapshot: M12SnapshotEnvelope<T>,
  options: WriteSnapshotOptions = {}
): void {
  let serialized: string;
  try {
    serialized = `${canonicalStringifyWithLimit(snapshot, M12_LIMITS.MAX_STORAGE_BYTES)}\n`;
  } catch (error) {
    throw new M12StorageError(
      "LIMIT_EXCEEDED",
      error instanceof Error ? error.message : "snapshot exceeds the storage bound"
    );
  }

  const directory = path.dirname(filePath);
  try {
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  } catch {
    throw new M12StorageError("OPERATION_FAILED", `failed to create storage directory: ${directory}`);
  }

  const tempPath = `${filePath}.${process.pid}.${crypto.randomUUID()}.tmp`;
  const backupPath = `${filePath}.bak`;
  let descriptor: number | undefined;

  try {
    descriptor = fs.openSync(tempPath, "wx", 0o600);
    fs.writeFileSync(descriptor, serialized, "utf8");
    fs.fsyncSync(descriptor);
    fs.closeSync(descriptor);
    descriptor = undefined;

    if (!options.preserveBackup && fs.existsSync(filePath)) {
      try {
        fs.unlinkSync(backupPath);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
      fs.renameSync(filePath, backupPath);
      fsyncDirectory(directory);
    }

    fs.renameSync(tempPath, filePath);
    fsyncDirectory(directory);
  } catch (error) {
    if (descriptor !== undefined) {
      try {
        fs.closeSync(descriptor);
      } catch {
        // ignore close failure
      }
    }
    try {
      fs.unlinkSync(tempPath);
    } catch {
      // temp file may already have been renamed or removed
    }
    if (error instanceof M12StorageError) throw error;
    throw new M12StorageError(
      "OPERATION_FAILED",
      error instanceof Error ? error.message : "failed to write snapshot"
    );
  }
}

function sleepSync(milliseconds: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, milliseconds);
}

export function withStorageLock<T>(
  filePath: string,
  timeoutMs: number,
  operation: () => T
): T {
  const directory = path.dirname(filePath);
  try {
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  } catch {
    throw new M12StorageError("OPERATION_FAILED", `failed to create storage directory: ${directory}`);
  }

  const lockPath = `${filePath}.lock`;
  const timeout = Math.max(1, Math.min(timeoutMs, M12_LIMITS.STORAGE_LOCK_TIMEOUT_MS));
  const deadline = Date.now() + timeout;
  let descriptor: number | undefined;

  while (descriptor === undefined) {
    try {
      descriptor = fs.openSync(lockPath, "wx", 0o600);
      fs.writeFileSync(descriptor, `${process.pid}\n${Date.now()}\n`, "utf8");
      fs.fsyncSync(descriptor);
    } catch (error) {
      if (descriptor !== undefined) {
        try {
          fs.closeSync(descriptor);
        } catch {
          // ignore close failure
        }
        descriptor = undefined;
      }
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") {
        throw new M12StorageError(
          "OPERATION_FAILED",
          error instanceof Error ? error.message : "failed to acquire storage lock"
        );
      }

      try {
        const stat = fs.statSync(lockPath);
        if (Date.now() - stat.mtimeMs > M12_LIMITS.STORAGE_LOCK_STALE_MS) {
          fs.unlinkSync(lockPath);
          continue;
        }
      } catch (statError) {
        if ((statError as NodeJS.ErrnoException).code === "ENOENT") continue;
      }

      if (Date.now() >= deadline) {
        throw new M12StorageError(
          "LOCK_TIMEOUT",
          `timed out waiting for storage lock: ${lockPath}`
        );
      }
      sleepSync(10);
    }
  }

  try {
    fs.fsyncSync(descriptor);
    return operation();
  } finally {
    if (descriptor !== undefined) {
      try {
        fs.closeSync(descriptor);
      } catch {
        // ignore close failure
      }
    }
    try {
      fs.unlinkSync(lockPath);
    } catch {
      // lock may already have been removed by stale-lock recovery
    }
  }
}
