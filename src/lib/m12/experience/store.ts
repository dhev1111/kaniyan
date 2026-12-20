/**
 * M12.2 — Bounded experience stores.
 *
 * Both stores are data-only. They enforce capacity, identity and source-event
 * deduplication, and they never expose activation, permit or approval APIs.
 */

import { M12_LIMITS } from "../limits";
import { m12Fail, m12Ok } from "../types";
import type { ExperienceRecord, M12Result } from "../types";
import { DurableRecordStore } from "../storage/durable-store";
import { M12StorageError } from "../storage/snapshot";
import { validateExperienceRecord } from "./validation";

export interface ExperienceStoreOptions {
  readonly filePath: string;
  readonly capacity?: number;
  readonly now?: () => string;
  readonly lockTimeoutMs?: number;
}

export interface ExperienceStore {
  readonly capacity: number;
  save(record: ExperienceRecord): M12Result<ExperienceRecord>;
  get(experienceId: string): ExperienceRecord | undefined;
  list(): readonly ExperienceRecord[];
  count(): number;
  has(experienceId: string): boolean;
  hasSourceEvent(sourceEventId: string): boolean;
  clear(): M12Result<void>;
}

function clampCapacity(capacity: number | undefined): number {
  const value = Math.floor(capacity ?? M12_LIMITS.DEFAULT_EXPERIENCE_STORE_CAPACITY);
  if (!Number.isFinite(value)) return M12_LIMITS.DEFAULT_EXPERIENCE_STORE_CAPACITY;
  return Math.max(1, Math.min(value, M12_LIMITS.MAX_EXPERIENCES));
}

function cloneExperience(record: ExperienceRecord): ExperienceRecord {
  return JSON.parse(JSON.stringify(record)) as ExperienceRecord;
}

class InMemoryExperienceStore implements ExperienceStore {
  readonly capacity: number;
  private readonly records = new Map<string, ExperienceRecord>();
  private readonly sourceEvents = new Set<string>();

  constructor(capacity?: number) {
    this.capacity = clampCapacity(capacity);
  }

  save(record: ExperienceRecord): M12Result<ExperienceRecord> {
    const validation = validateExperienceRecord(record);
    if (!validation.ok) {
      return m12Fail(
        "VALIDATION_FAILED",
        validation.issues.map((entry) => `${entry.path}: ${entry.message}`).join("; ")
      );
    }
    if (this.records.has(record.experienceId)) {
      return m12Fail("DUPLICATE", `experience "${record.experienceId}" already exists`);
    }
    if (this.sourceEvents.has(record.sourceEventId)) {
      return m12Fail("DUPLICATE", `source event "${record.sourceEventId}" was already collected`);
    }
    if (this.records.size >= this.capacity) {
      return m12Fail("LIMIT_EXCEEDED", `experience store is full (capacity ${this.capacity})`);
    }
    const stored = cloneExperience(record);
    this.records.set(stored.experienceId, stored);
    this.sourceEvents.add(stored.sourceEventId);
    return m12Ok(cloneExperience(stored));
  }

  get(experienceId: string): ExperienceRecord | undefined {
    const found = this.records.get(experienceId);
    return found === undefined ? undefined : cloneExperience(found);
  }

  list(): readonly ExperienceRecord[] {
    return [...this.records.values()]
      .sort((left, right) => {
        if (left.recordedAt !== right.recordedAt) {
          return right.recordedAt > left.recordedAt ? 1 : -1;
        }
        return left.experienceId < right.experienceId ? -1 : left.experienceId > right.experienceId ? 1 : 0;
      })
      .map((record) => cloneExperience(record));
  }

  count(): number {
    return this.records.size;
  }

  has(experienceId: string): boolean {
    return this.records.has(experienceId);
  }

  hasSourceEvent(sourceEventId: string): boolean {
    return this.sourceEvents.has(sourceEventId);
  }

  clear(): M12Result<void> {
    this.records.clear();
    this.sourceEvents.clear();
    return m12Ok(undefined);
  }
}

class DurableExperienceStore implements ExperienceStore {
  readonly capacity: number;
  private readonly store: DurableRecordStore<ExperienceRecord>;

  constructor(options: ExperienceStoreOptions) {
    this.capacity = clampCapacity(options.capacity);
    this.store = new DurableRecordStore<ExperienceRecord>({
      storeName: "experience",
      filePath: options.filePath,
      capacity: this.capacity,
      identify: (record) => record.experienceId,
      secondaryKey: (record) => record.sourceEventId,
      validate: (record) => validateExperienceRecord(record),
      compare: (left, right) => {
        if (left.recordedAt !== right.recordedAt) {
          return right.recordedAt > left.recordedAt ? 1 : -1;
        }
        return left.experienceId < right.experienceId
          ? -1
          : left.experienceId > right.experienceId
            ? 1
            : 0;
      },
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

  save(record: ExperienceRecord): M12Result<ExperienceRecord> {
    const validation = validateExperienceRecord(record);
    if (!validation.ok) {
      return m12Fail(
        "VALIDATION_FAILED",
        validation.issues.map((entry) => `${entry.path}: ${entry.message}`).join("; ")
      );
    }
    return this.store.save(record);
  }

  get(experienceId: string): ExperienceRecord | undefined {
    return this.store.get(experienceId);
  }

  list(): readonly ExperienceRecord[] {
    return this.store.list();
  }

  count(): number {
    return this.store.count();
  }

  has(experienceId: string): boolean {
    return this.store.has(experienceId);
  }

  hasSourceEvent(sourceEventId: string): boolean {
    return this.store.hasSecondary(sourceEventId);
  }

  clear(): M12Result<void> {
    return this.store.clear();
  }
}

export function createInMemoryExperienceStore(
  capacity?: number
): ExperienceStore {
  return new InMemoryExperienceStore(capacity);
}

export function createDurableExperienceStore(
  options: ExperienceStoreOptions
): M12Result<ExperienceStore> {
  try {
    if (typeof options.filePath !== "string" || options.filePath.trim().length === 0) {
      return m12Fail("VALIDATION_FAILED", "experience store file path is required");
    }
    return m12Ok(new DurableExperienceStore(options));
  } catch (error) {
    if (error instanceof M12StorageError) return m12Fail(error.code, error.message);
    return m12Fail(
      "OPERATION_FAILED",
      error instanceof Error ? error.message : "failed to open experience store"
    );
  }
}
