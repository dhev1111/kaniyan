/**
 * M12.2 — Bounded durable knowledge store.
 *
 * The store accepts validated records only. A record that claims VALIDATED
 * status must be backed by trusted production experiences resolved at write
 * time; simulated or missing evidence is rejected before persistence.
 */

import { M12_LIMITS } from "../limits";
import { m12Fail, m12Ok } from "../types";
import type { ExperienceRecord, KnowledgeRecord, M12Result } from "../types";
import { DurableRecordStore } from "../storage/durable-store";
import { M12StorageError } from "../storage/snapshot";
import { validateKnowledgeRecord } from "./validation";
import type { KnowledgeValidationOptions } from "./validation";

export interface KnowledgeStoreOptions {
  readonly filePath: string;
  readonly capacity?: number;
  readonly now?: () => string;
  readonly lockTimeoutMs?: number;
  readonly resolveExperience?: (experienceId: string) => ExperienceRecord | undefined;
  readonly minimumIndependentObservations?: number;
}

export interface KnowledgeStore {
  readonly capacity: number;
  save(record: KnowledgeRecord): M12Result<KnowledgeRecord>;
  /** Replaces an existing record (used for hierarchy/staleness transitions). */
  upsert(record: KnowledgeRecord): M12Result<KnowledgeRecord>;
  get(knowledgeId: string): KnowledgeRecord | undefined;
  list(): readonly KnowledgeRecord[];
  count(): number;
  has(knowledgeId: string): boolean;
  clear(): M12Result<void>;
}

function clampCapacity(capacity: number | undefined): number {
  const value = Math.floor(capacity ?? M12_LIMITS.DEFAULT_KNOWLEDGE_STORE_CAPACITY);
  if (!Number.isFinite(value)) return M12_LIMITS.DEFAULT_KNOWLEDGE_STORE_CAPACITY;
  return Math.max(1, Math.min(value, M12_LIMITS.MAX_KNOWLEDGE_RECORDS));
}

function cloneKnowledge(record: KnowledgeRecord): KnowledgeRecord {
  return JSON.parse(JSON.stringify(record)) as KnowledgeRecord;
}

function compareKnowledge(left: KnowledgeRecord, right: KnowledgeRecord): number {
  if (left.createdAt !== right.createdAt) {
    return right.createdAt > left.createdAt ? 1 : -1;
  }
  return left.knowledgeId < right.knowledgeId
    ? -1
    : left.knowledgeId > right.knowledgeId
      ? 1
      : 0;
}

function toValidationOptions(
  options: KnowledgeStoreOptions
): KnowledgeValidationOptions {
  return {
    resolveExperience: options.resolveExperience,
    minimumIndependentObservations: options.minimumIndependentObservations,
  };
}

class InMemoryKnowledgeStore implements KnowledgeStore {
  readonly capacity: number;
  private readonly records = new Map<string, KnowledgeRecord>();
  private readonly validationOptions: KnowledgeValidationOptions;

  constructor(options: KnowledgeStoreOptions) {
    this.capacity = clampCapacity(options.capacity);
    this.validationOptions = toValidationOptions(options);
  }

  save(record: KnowledgeRecord): M12Result<KnowledgeRecord> {
    const validation = validateKnowledgeRecord(record, this.validationOptions);
    if (!validation.ok) {
      return m12Fail(
        "VALIDATION_FAILED",
        validation.issues.map((entry) => `${entry.path}: ${entry.message}`).join("; ")
      );
    }
    if (this.records.has(record.knowledgeId)) {
      return m12Fail("DUPLICATE", `knowledge "${record.knowledgeId}" already exists`);
    }
    if (this.records.size >= this.capacity) {
      return m12Fail("LIMIT_EXCEEDED", `knowledge store is full (capacity ${this.capacity})`);
    }
    const stored = cloneKnowledge(record);
    this.records.set(stored.knowledgeId, stored);
    return m12Ok(cloneKnowledge(stored));
  }

  upsert(record: KnowledgeRecord): M12Result<KnowledgeRecord> {
    const validation = validateKnowledgeRecord(record, this.validationOptions);
    if (!validation.ok) {
      return m12Fail(
        "VALIDATION_FAILED",
        validation.issues.map((entry) => `${entry.path}: ${entry.message}`).join("; ")
      );
    }
    if (!this.records.has(record.knowledgeId) && this.records.size >= this.capacity) {
      return m12Fail("LIMIT_EXCEEDED", `knowledge store is full (capacity ${this.capacity})`);
    }
    const stored = cloneKnowledge(record);
    this.records.set(stored.knowledgeId, stored);
    return m12Ok(cloneKnowledge(stored));
  }

  get(knowledgeId: string): KnowledgeRecord | undefined {
    const found = this.records.get(knowledgeId);
    return found === undefined ? undefined : cloneKnowledge(found);
  }

  list(): readonly KnowledgeRecord[] {
    return [...this.records.values()]
      .sort(compareKnowledge)
      .map((record) => cloneKnowledge(record));
  }

  count(): number {
    return this.records.size;
  }

  has(knowledgeId: string): boolean {
    return this.records.has(knowledgeId);
  }

  clear(): M12Result<void> {
    this.records.clear();
    return m12Ok(undefined);
  }
}

class DurableKnowledgeStore implements KnowledgeStore {
  readonly capacity: number;
  private readonly store: DurableRecordStore<KnowledgeRecord>;
  private readonly validationOptions: KnowledgeValidationOptions;
  private readonly loadValidationOptions: KnowledgeValidationOptions;

  constructor(options: KnowledgeStoreOptions) {
    this.capacity = clampCapacity(options.capacity);
    this.validationOptions = toValidationOptions(options);
    this.loadValidationOptions = {
      ...this.validationOptions,
      requireResolverForValidated: false,
    };
    this.store = new DurableRecordStore<KnowledgeRecord>({
      storeName: "knowledge",
      filePath: options.filePath,
      capacity: this.capacity,
      identify: (record) => record.knowledgeId,
      validate: (record) => validateKnowledgeRecord(record, this.loadValidationOptions),
      compare: compareKnowledge,
      now: options.now,
      lockTimeoutMs: options.lockTimeoutMs,
    });
  }

  get generation(): number {
    return this.store.currentGeneration;
  }

  get recoveredFromBackup(): boolean {
    return this.store.recoveredFromBackup;
  }

  save(record: KnowledgeRecord): M12Result<KnowledgeRecord> {
    const validation = validateKnowledgeRecord(record, this.validationOptions);
    if (!validation.ok) {
      return m12Fail(
        "VALIDATION_FAILED",
        validation.issues.map((entry) => `${entry.path}: ${entry.message}`).join("; ")
      );
    }
    return this.store.save(record);
  }

  upsert(record: KnowledgeRecord): M12Result<KnowledgeRecord> {
    const validation = validateKnowledgeRecord(record, this.validationOptions);
    if (!validation.ok) {
      return m12Fail(
        "VALIDATION_FAILED",
        validation.issues.map((entry) => `${entry.path}: ${entry.message}`).join("; ")
      );
    }
    return this.store.upsert(record);
  }

  get(knowledgeId: string): KnowledgeRecord | undefined {
    return this.store.get(knowledgeId);
  }

  list(): readonly KnowledgeRecord[] {
    return this.store.list();
  }

  count(): number {
    return this.store.count();
  }

  has(knowledgeId: string): boolean {
    return this.store.has(knowledgeId);
  }

  clear(): M12Result<void> {
    return this.store.clear();
  }
}

export function createInMemoryKnowledgeStore(
  options: Omit<KnowledgeStoreOptions, "filePath"> = {}
): KnowledgeStore {
  return new InMemoryKnowledgeStore({
    ...options,
    filePath: "memory://knowledge",
  });
}

export function createDurableKnowledgeStore(
  options: KnowledgeStoreOptions
): M12Result<KnowledgeStore> {
  try {
    if (typeof options.filePath !== "string" || options.filePath.trim().length === 0) {
      return m12Fail("VALIDATION_FAILED", "knowledge store file path is required");
    }
    return m12Ok(new DurableKnowledgeStore(options));
  } catch (error) {
    if (error instanceof M12StorageError) return m12Fail(error.code, error.message);
    return m12Fail(
      "OPERATION_FAILED",
      error instanceof Error ? error.message : "failed to open knowledge store"
    );
  }
}
