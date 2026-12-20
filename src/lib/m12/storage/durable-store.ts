/**
 * M12.2 — Generic bounded durable record store.
 *
 * Every mutation is performed under a process lock against the latest
 * on-disk snapshot, then persisted atomically. In-memory state changes only
 * after the write succeeds, so a failed write leaves the prior valid snapshot
 * intact. This store carries data only; it exposes no activation authority.
 */

import { M12_LIMITS } from "../limits";
import { m12Fail, m12Ok } from "../types";
import type { M12Result } from "../types";
import type { M12ValidationReport } from "../validation";
import {
  createSnapshotEnvelope,
  M12StorageError,
  readBackupSnapshotFile,
  readSnapshotFile,
  withStorageLock,
  writeSnapshotFile,
} from "./snapshot";
import type { M12SnapshotEnvelope, ReadSnapshotResult } from "./snapshot";

export interface DurableRecordStoreOptions<T> {
  readonly storeName: string;
  readonly filePath: string;
  readonly capacity: number;
  readonly identify: (record: T) => string;
  readonly secondaryKey?: (record: T) => string | undefined;
  readonly validate: (record: unknown) => M12ValidationReport;
  /** Optional whole-store invariant check applied on every load. */
  readonly validateState?: (records: readonly T[]) => M12ValidationReport;
  readonly compare?: (left: T, right: T) => number;
  readonly now?: () => string;
  readonly lockTimeoutMs?: number;
}

interface LoadedState<T> {
  readonly records: Map<string, T>;
  readonly generation: number;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly recoveredFromBackup: boolean;
}

function cloneRecord<T>(record: T): T {
  return JSON.parse(JSON.stringify(record)) as T;
}

function compareById<T>(identify: (record: T) => string) {
  return (left: T, right: T): number => {
    const leftId = identify(left);
    const rightId = identify(right);
    if (leftId < rightId) return -1;
    if (leftId > rightId) return 1;
    return 0;
  };
}

function isPositiveInteger(value: number): boolean {
  return Number.isInteger(value) && value > 0;
}

export class DurableRecordStore<T> {
  private readonly options: DurableRecordStoreOptions<T>;
  private readonly compare: (left: T, right: T) => number;
  private records = new Map<string, T>();
  private generation = 0;
  private createdAt = new Date(0).toISOString();
  private updatedAt = new Date(0).toISOString();
  private loaded = false;
  private recovered = false;

  constructor(options: DurableRecordStoreOptions<T>) {
    if (typeof options.storeName !== "string" || options.storeName.trim().length === 0) {
      throw new M12StorageError("VALIDATION_FAILED", "store name is required");
    }
    if (typeof options.filePath !== "string" || options.filePath.trim().length === 0) {
      throw new M12StorageError("VALIDATION_FAILED", "store file path is required");
    }
    if (!isPositiveInteger(options.capacity)) {
      throw new M12StorageError("VALIDATION_FAILED", "store capacity must be a positive integer");
    }
    this.options = options;
    this.compare = options.compare ?? compareById(options.identify);
    this.loadOrThrow();
  }

  get capacity(): number {
    return this.options.capacity;
  }

  get filePath(): string {
    return this.options.filePath;
  }

  get currentGeneration(): number {
    return this.generation;
  }

  get recoveredFromBackup(): boolean {
    return this.recovered;
  }

  count(): number {
    return this.records.size;
  }

  has(id: string): boolean {
    return this.records.has(id);
  }

  hasSecondary(value: string): boolean {
    const secondaryKey = this.options.secondaryKey;
    if (secondaryKey === undefined) return false;
    for (const record of this.records.values()) {
      if (secondaryKey(record) === value) return true;
    }
    return false;
  }

  get(id: string): T | undefined {
    const found = this.records.get(id);
    return found === undefined ? undefined : cloneRecord(found);
  }

  list(): readonly T[] {
    const records = [...this.records.values()].sort(this.compare);
    return records.map((record) => cloneRecord(record));
  }

  snapshot(): M12SnapshotEnvelope<T> {
    return createSnapshotEnvelope({
      store: this.options.storeName,
      generation: this.generation,
      createdAt: this.createdAt,
      updatedAt: this.updatedAt,
      records: this.list(),
    });
  }

  save(record: T): M12Result<T> {
    const result = this.mutate((next) => {
      const id = this.options.identify(record);
      if (next.has(id)) {
        return m12Fail("DUPLICATE", `record "${id}" already exists`);
      }
      const secondary = this.options.secondaryKey?.(record);
      if (secondary !== undefined && this.containsSecondary(next, secondary)) {
        return m12Fail("DUPLICATE", "record with the same source key already exists");
      }
      if (next.size >= this.options.capacity) {
        return m12Fail("LIMIT_EXCEEDED", `store is full (capacity ${this.options.capacity})`);
      }
      next.set(id, cloneRecord(record));
      return m12Ok(record);
    });
    if (!result.ok) return result;
    if (result.data === undefined) {
      return m12Fail("OPERATION_FAILED", "save did not produce a record");
    }
    return m12Ok(result.data);
  }

  upsert(record: T): M12Result<T> {
    const result = this.mutate((next) => {
      const id = this.options.identify(record);
      if (!next.has(id) && next.size >= this.options.capacity) {
        return m12Fail("LIMIT_EXCEEDED", `store is full (capacity ${this.options.capacity})`);
      }
      const secondary = this.options.secondaryKey?.(record);
      if (secondary !== undefined && this.containsSecondary(next, secondary, id)) {
        return m12Fail("DUPLICATE", "record with the same source key already exists");
      }
      next.set(id, cloneRecord(record));
      return m12Ok(record);
    });
    if (!result.ok) return result;
    if (result.data === undefined) {
      return m12Fail("OPERATION_FAILED", "upsert did not produce a record");
    }
    return m12Ok(result.data);
  }

  clear(): M12Result<void> {
    const result = this.mutate((next) => {
      next.clear();
      return m12Ok(undefined);
    });
    if (!result.ok) return result;
    return m12Ok(undefined);
  }

  reload(): M12Result<void> {
    try {
      const state = this.load();
      this.applyState(state);
      return m12Ok(undefined);
    } catch (error) {
      return this.errorResult(error);
    }
  }

  /**
   * Atomically mutates multiple records under the store lock. The change
   * callback must return `ok` only after all in-map changes are prepared; the
   * entire map is then persisted in one snapshot.
   */
  transaction(change: (records: Map<string, T>) => M12Result<void>): M12Result<void> {
    const result = this.mutate((records) => {
      const changed = change(records);
      if (!changed.ok) return changed;
      return m12Ok(undefined);
    });
    if (!result.ok) return result;
    return m12Ok(undefined);
  }

  private containsSecondary(
    records: Map<string, T>,
    secondary: string,
    exceptId?: string
  ): boolean {
    const keyOf = this.options.secondaryKey;
    if (keyOf === undefined) return false;
    for (const [id, record] of records) {
      if (exceptId !== undefined && id === exceptId) continue;
      if (keyOf(record) === secondary) return true;
    }
    return false;
  }

  private now(): string {
    let candidate: string;
    try {
      candidate = this.options.now?.() ?? new Date().toISOString();
    } catch {
      candidate = new Date().toISOString();
    }
    return typeof candidate === "string" && candidate.length > 0
      ? candidate
      : new Date().toISOString();
  }

  private errorResult<T>(error: unknown): M12Result<T> {
    if (error instanceof M12StorageError) return m12Fail(error.code, error.message);
    return m12Fail(
      "OPERATION_FAILED",
      error instanceof Error ? error.message : "durable store operation failed"
    );
  }

  private loadOrThrow(): void {
    try {
      this.applyState(this.load());
    } catch (error) {
      throw error;
    }
  }

  private applyState(state: LoadedState<T>): void {
    this.records = state.records;
    this.generation = state.generation;
    this.createdAt = state.createdAt;
    this.updatedAt = state.updatedAt;
    this.recovered = state.recoveredFromBackup;
    this.loaded = true;
  }

  private maxRecords(): number {
    return Math.min(this.options.capacity, M12_LIMITS.MAX_STORAGE_RECORDS);
  }

  private readState(): LoadedState<T> {
    const snapshot = readSnapshotFile(
      this.options.filePath,
      this.options.storeName,
      this.maxRecords()
    );
    try {
      return this.validateSnapshot(snapshot);
    } catch (error) {
      if (
        !(error instanceof M12StorageError) ||
        error.code !== "CORRUPTION" ||
        snapshot.recoveredFromBackup
      ) {
        throw error;
      }
      const backup = readBackupSnapshotFile(
        this.options.filePath,
        this.options.storeName,
        this.maxRecords()
      );
      if (backup === undefined) throw error;
      try {
        const state = this.validateSnapshot({
          ...backup,
          exists: true,
          recoveredFromBackup: true,
        });
        return state;
      } catch {
        throw error;
      }
    }
  }

  private load(): LoadedState<T> {
    return this.readState();
  }

  private validateSnapshot(snapshot: ReadSnapshotResult): LoadedState<T> {
    const records = new Map<string, T>();
    const secondaryKeys = new Set<string>();

    snapshot.records.forEach((raw, index) => {
      const validation = this.options.validate(raw);
      if (!validation.ok) {
        const detail = validation.issues
          .map((entry) => `${entry.path}: ${entry.message}`)
          .join("; ");
        throw new M12StorageError(
          "CORRUPTION",
          `snapshot record ${index} is invalid: ${detail}`
        );
      }
      const record = raw as T;
      const id = this.options.identify(record);
      if (records.has(id)) {
        throw new M12StorageError(
          "CORRUPTION",
          `snapshot contains duplicate record id "${id}"`
        );
      }
      const secondary = this.options.secondaryKey?.(record);
      if (secondary !== undefined) {
        if (secondaryKeys.has(secondary)) {
          throw new M12StorageError(
            "CORRUPTION",
            "snapshot contains duplicate source keys"
          );
        }
        secondaryKeys.add(secondary);
      }
      records.set(id, cloneRecord(record));
    });

    const ordered = [...records.values()].sort(this.compare);
    const stateValidation = this.options.validateState?.(ordered);
    if (stateValidation !== undefined && !stateValidation.ok) {
      const detail = stateValidation.issues
        .map((entry) => `${entry.path}: ${entry.message}`)
        .join("; ");
      throw new M12StorageError(
        "CORRUPTION",
        `snapshot state is invalid: ${detail}`
      );
    }

    return {
      records,
      generation: snapshot.generation,
      createdAt: snapshot.createdAt,
      updatedAt: snapshot.updatedAt,
      recoveredFromBackup: snapshot.recoveredFromBackup,
    };
  }

  private mutate(
    change: (records: Map<string, T>) => M12Result<T | undefined>
  ): M12Result<T | undefined> {
    if (!this.loaded) {
      const loaded = this.reload();
      if (!loaded.ok) return m12Fail(loaded.error.code, loaded.error.message);
    }
    try {
      return withStorageLock(
        this.options.filePath,
        this.options.lockTimeoutMs ?? M12_LIMITS.STORAGE_LOCK_TIMEOUT_MS,
        () => {
          const state = this.readState();
          const next = new Map(state.records);
          const result = change(next);
          if (!result.ok) return result;

          const applicable = result.data === undefined ? undefined : result.data;
          if (applicable !== undefined) {
            const id = this.options.identify(applicable);
            if (!next.has(id)) next.set(id, cloneRecord(applicable));
          }

          const now = this.now();
          const envelope = createSnapshotEnvelope({
            store: this.options.storeName,
            generation: state.generation + 1,
            createdAt:
              state.generation === 0 && state.createdAt === new Date(0).toISOString()
                ? now
                : state.createdAt,
            updatedAt: now,
            records: [...next.values()].sort(this.compare),
          });
          writeSnapshotFile(this.options.filePath, envelope, {
            preserveBackup: state.recoveredFromBackup,
          });

          this.records = next;
          this.generation = state.generation + 1;
          this.createdAt = envelope.createdAt;
          this.updatedAt = envelope.updatedAt;
          this.recovered = false;
          this.loaded = true;

          if (result.data === undefined) return m12Ok(undefined);
          return m12Ok(cloneRecord(next.get(this.options.identify(result.data)) as T));
        }
      );
    } catch (error) {
      return this.errorResult(error);
    }
  }
}
