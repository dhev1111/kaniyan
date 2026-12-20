/**
 * M12.6 — Crash recovery and transaction safety.
 *
 * Exercises deterministic recovery at every durable snapshot transaction
 * boundary, verifies read-only inspection, lock serialization, idempotency,
 * and preservation of candidate, authorization and ledger evidence.
 */

import fs from "fs";
import os from "os";
import path from "path";
import {
  EVOLUTION_RECOVERY_ACTIONS,
  EVOLUTION_RECOVERY_BOUNDARIES,
  M12_LIMITS,
  computeEvolutionLedgerEntryHash,
  createDurableAuthorizationRepository,
  createDurableCandidateVersionRegistry,
  createDurableEvolutionLedger,
  createSnapshotEnvelope,
  inspectEvolutionRecovery,
  inspectEvolutionStorage,
  parseSnapshotJson,
  recoverEvolutionStorage,
  validateCandidateHistoryRecord,
  validateDurableAuthorizationRecord,
  validateEvolutionLedgerEntry,
  verifyEvolutionLedgerEntries,
} from "@/lib/m12";
import type {
  EvolutionLedgerEntry,
  M12ValidationReport,
  ParsedSnapshot,
} from "@/lib/m12";
import {
  HUMAN_ARCHITECT,
  HUMAN_USER,
  LATER,
  NOW,
  makeAuthorizationDecision,
  makeAuthorizationRequest,
} from "../__tests__/fixtures";

const STORE = "crash-test-store";
const LATER_TWO = "2026-12-05T00:20:00.000Z";
const temporaryDirectories: string[] = [];

function makeDirectory(): string {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "m12-crash-"));
  temporaryDirectories.push(directory);
  return directory;
}

afterEach(() => {
  while (temporaryDirectories.length > 0) {
    const directory = temporaryDirectories.pop();
    if (directory) fs.rmSync(directory, { recursive: true, force: true });
  }
});

function snapshotJson(
  store: string,
  generation: number,
  records: readonly unknown[],
  updatedAt = LATER
): string {
  const envelope = createSnapshotEnvelope({
    store,
    generation,
    createdAt: NOW,
    updatedAt,
    records,
  });
  return `${JSON.stringify(envelope)}\n`;
}

function writeSnapshotFileFor(
  filePath: string,
  store: string,
  generation: number,
  records: readonly unknown[],
  updatedAt = LATER
): string {
  const serialized = snapshotJson(store, generation, records, updatedAt);
  fs.writeFileSync(filePath, serialized, "utf8");
  return serialized;
}

function readSnapshot(filePath: string, store: string): ParsedSnapshot {
  return parseSnapshotJson(fs.readFileSync(filePath, "utf8"), store, 100);
}

function temporaryPath(filePath: string, label: string): string {
  return `${filePath}.${process.pid}.${label}.tmp`;
}

function directoryState(directory: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const name of fs.readdirSync(directory).sort()) {
    const target = path.join(directory, name);
    const stat = fs.statSync(target);
    result[name] = `${stat.size}:${stat.mtimeMs}:${fs.readFileSync(target, "utf8")}`;
  }
  return result;
}

function ledgerEntry(
  sequence: number,
  previousHash: string,
  recordedAt: string,
  payloadHash: string
): EvolutionLedgerEntry {
  const base = {
    sequence,
    kind: "PROPOSAL" as const,
    subjectId: `ledger-subject-${sequence}`,
    subjectHash: "2".repeat(64),
    previousHash,
    recordedAt,
    payloadHash,
  };
  return {
    ...base,
    integrityHash: computeEvolutionLedgerEntryHash(
      base as unknown as EvolutionLedgerEntry
    ),
  };
}

function ledgerValidation(records: readonly unknown[]): M12ValidationReport {
  const entries = records as readonly EvolutionLedgerEntry[];
  if (verifyEvolutionLedgerEntries(entries)) return { ok: true, issues: [] };
  return {
    ok: false,
    issues: [{ path: "records", message: "ledger sequence or chain is invalid" }],
  };
}

describe("M12.6 bounded recovery vocabulary", () => {
  it("exposes deterministic boundaries and actions", () => {
    expect(EVOLUTION_RECOVERY_BOUNDARIES).toEqual([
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
    ]);
    expect(EVOLUTION_RECOVERY_ACTIONS).toEqual([
      "USE_PRIMARY",
      "USE_BACKUP",
      "USE_EMPTY",
      "FAIL_CLOSED",
    ]);
  });
});

describe("M12.6 snapshot transaction boundaries", () => {
  it("uses the primary when a crash occurred before temporary creation", () => {
    const directory = makeDirectory();
    const filePath = path.join(directory, "store.json");
    const original = writeSnapshotFileFor(filePath, STORE, 2, [{ id: "committed" }]);

    const diagnosis = inspectEvolutionRecovery(filePath, { store: STORE });
    expect(diagnosis.readOnly).toBe(true);
    expect(diagnosis.boundary).toBe("CLEAN_PRIMARY");
    expect(diagnosis.action).toBe("USE_PRIMARY");
    expect(diagnosis.source).toBe("PRIMARY");
    expect(diagnosis.recoverable).toBe(true);
    expect(diagnosis.generation).toBe(2);
    expect(diagnosis.recordCount).toBe(1);

    const recovered = recoverEvolutionStorage(filePath, { store: STORE });
    expect(recovered.ok).toBe(true);
    if (!recovered.ok) return;
    expect(recovered.data.repaired).toBe(false);
    expect(recovered.data.restoredFromBackup).toBe(false);
    expect(recovered.data.retainedIncompleteWrites).toEqual([]);
    expect(recovered.data.finalPrimary.valid).toBe(true);
    expect(fs.readFileSync(filePath, "utf8")).toBe(original);
  });

  it("retains but never applies a temporary snapshot after fsync", () => {
    const directory = makeDirectory();
    const filePath = path.join(directory, "store.json");
    const original = writeSnapshotFileFor(filePath, STORE, 1, [{ id: "primary" }]);
    const temporary = temporaryPath(filePath, "fsynced");
    fs.writeFileSync(
      temporary,
      snapshotJson(STORE, 2, [{ id: "uncommitted" }]),
      "utf8"
    );

    expect(inspectEvolutionStorage(filePath).incompleteWrites).toContain(
      path.basename(temporary)
    );
    const diagnosis = inspectEvolutionRecovery(filePath, { store: STORE });
    expect(diagnosis.boundary).toBe("UNCOMMITTED_TEMP");
    expect(diagnosis.action).toBe("USE_PRIMARY");
    expect(diagnosis.generation).toBe(1);

    const recovered = recoverEvolutionStorage(filePath, { store: STORE });
    expect(recovered.ok).toBe(true);
    if (!recovered.ok) return;
    expect(recovered.data.repaired).toBe(false);
    expect(recovered.data.retainedIncompleteWrites).toContain(path.basename(temporary));
    expect(fs.existsSync(temporary)).toBe(true);
    expect(fs.readFileSync(filePath, "utf8")).toBe(original);
    expect(readSnapshot(filePath, STORE).records).toEqual([{ id: "primary" }]);
  });

  it("never commits an interrupted first write with no primary or backup", () => {
    const directory = makeDirectory();
    const filePath = path.join(directory, "store.json");
    const temporary = temporaryPath(filePath, "first");
    fs.writeFileSync(
      temporary,
      snapshotJson(STORE, 1, [{ id: "never-committed" }]),
      "utf8"
    );

    const diagnosis = inspectEvolutionRecovery(filePath, { store: STORE });
    expect(diagnosis.boundary).toBe("INTERRUPTED_FIRST_WRITE");
    expect(diagnosis.action).toBe("USE_EMPTY");
    expect(diagnosis.source).toBe("EMPTY");
    expect(diagnosis.recoverable).toBe(true);
    expect(diagnosis.primary.present).toBe(false);

    const recovered = recoverEvolutionStorage(filePath, { store: STORE });
    expect(recovered.ok).toBe(true);
    if (!recovered.ok) return;
    expect(recovered.data.repaired).toBe(false);
    expect(recovered.data.restoredFromBackup).toBe(false);
    expect(recovered.data.finalPrimary.present).toBe(false);
    expect(recovered.data.finalPrimary.valid).toBe(false);
    expect(recovered.data.retainedIncompleteWrites).toContain(path.basename(temporary));
    expect(fs.existsSync(filePath)).toBe(false);
    expect(fs.existsSync(`${filePath}.bak`)).toBe(false);
    expect(fs.existsSync(temporary)).toBe(true);
  });

  it("restores a verified backup after a crash during backup rotation", () => {
    const directory = makeDirectory();
    const filePath = path.join(directory, "store.json");
    const backup = writeSnapshotFileFor(
      `${filePath}.bak`,
      STORE,
      3,
      [{ id: "rotated-primary" }],
      NOW
    );
    const temporary = temporaryPath(filePath, "rotation");
    fs.writeFileSync(
      temporary,
      snapshotJson(STORE, 4, [{ id: "new-uncommitted" }]),
      "utf8"
    );

    const diagnosis = inspectEvolutionRecovery(filePath, { store: STORE });
    expect(diagnosis.boundary).toBe("INTERRUPTED_ROTATION");
    expect(diagnosis.action).toBe("USE_BACKUP");
    expect(diagnosis.source).toBe("BACKUP");
    expect(diagnosis.recoverable).toBe(true);

    const recovered = recoverEvolutionStorage(filePath, { store: STORE });
    expect(recovered.ok).toBe(true);
    if (!recovered.ok) return;
    expect(recovered.data.repaired).toBe(true);
    expect(recovered.data.restoredFromBackup).toBe(true);
    expect(recovered.data.archivedCorruptPrimary).toBeUndefined();
    expect(recovered.data.retainedIncompleteWrites).toContain(path.basename(temporary));
    expect(fs.existsSync(temporary)).toBe(true);
    expect(fs.readFileSync(`${filePath}.bak`, "utf8")).toBe(backup);
    expect(readSnapshot(filePath, STORE)).toMatchObject({
      generation: 3,
      records: [{ id: "rotated-primary" }],
    });
  });

  it("restores when the primary is missing with a verified backup", () => {
    const directory = makeDirectory();
    const filePath = path.join(directory, "store.json");
    writeSnapshotFileFor(`${filePath}.bak`, STORE, 2, [{ id: "backup" }], NOW);

    const diagnosis = inspectEvolutionRecovery(filePath, { store: STORE });
    expect(diagnosis.boundary).toBe("PRIMARY_MISSING_BACKUP_VALID");
    expect(diagnosis.action).toBe("USE_BACKUP");

    const recovered = recoverEvolutionStorage(filePath, { store: STORE });
    expect(recovered.ok).toBe(true);
    if (!recovered.ok) return;
    expect(recovered.data.repaired).toBe(true);
    expect(recovered.data.restoredFromBackup).toBe(true);
    expect(recovered.data.finalPrimary).toMatchObject({
      present: true,
      valid: true,
      generation: 2,
    });
    expect(readSnapshot(filePath, STORE).records).toEqual([{ id: "backup" }]);
  });

  it("archives a corrupt primary and restores the verified backup", () => {
    const directory = makeDirectory();
    const filePath = path.join(directory, "store.json");
    const backup = writeSnapshotFileFor(
      `${filePath}.bak`,
      STORE,
      5,
      [{ id: "verified-backup" }],
      NOW
    );
    const corrupt = '{"truncated":true';
    fs.writeFileSync(filePath, corrupt, "utf8");

    const diagnosis = inspectEvolutionRecovery(filePath, { store: STORE });
    expect(diagnosis.boundary).toBe("PRIMARY_CORRUPT_BACKUP_VALID");
    expect(diagnosis.action).toBe("USE_BACKUP");
    expect(diagnosis.primary.valid).toBe(false);
    expect(diagnosis.backup.valid).toBe(true);

    const recovered = recoverEvolutionStorage(filePath, { store: STORE });
    expect(recovered.ok).toBe(true);
    if (!recovered.ok) return;
    expect(recovered.data.repaired).toBe(true);
    expect(recovered.data.restoredFromBackup).toBe(true);
    expect(recovered.data.archivedCorruptPrimary).toBeDefined();
    const archived = recovered.data.archivedCorruptPrimary;
    if (archived === undefined) return;
    expect(fs.readFileSync(archived, "utf8")).toBe(corrupt);
    expect(fs.readFileSync(`${filePath}.bak`, "utf8")).toBe(backup);
    expect(readSnapshot(filePath, STORE)).toMatchObject({
      generation: 5,
      records: [{ id: "verified-backup" }],
    });
  });

  it("fails closed without mutation when primary and backup are corrupt", () => {
    const directory = makeDirectory();
    const filePath = path.join(directory, "store.json");
    fs.writeFileSync(filePath, "{corrupt-primary", "utf8");
    fs.writeFileSync(`${filePath}.bak`, "{corrupt-backup", "utf8");
    fs.writeFileSync(temporaryPath(filePath, "abandoned"), "{partial", "utf8");
    const before = directoryState(directory);

    const diagnosis = inspectEvolutionRecovery(filePath, { store: STORE });
    expect(diagnosis.boundary).toBe("UNRECOVERABLE_CORRUPTION");
    expect(diagnosis.action).toBe("FAIL_CLOSED");
    expect(diagnosis.source).toBe("NONE");
    expect(diagnosis.recoverable).toBe(false);
    expect(diagnosis.error?.code).toBe("CORRUPTION");

    const recovered = recoverEvolutionStorage(filePath, { store: STORE });
    expect(recovered.ok).toBe(false);
    if (recovered.ok) return;
    expect(recovered.error.code).toBe("CORRUPTION");
    expect(directoryState(directory)).toEqual(before);
  });
});

describe("M12.6 locking, concurrency and idempotency", () => {
  it("detects held and stale locks and recovers after staleness", () => {
    const directory = makeDirectory();
    const filePath = path.join(directory, "store.json");
    const original = writeSnapshotFileFor(filePath, STORE, 1, [{ id: "primary" }]);
    const lockPath = `${filePath}.lock`;
    fs.writeFileSync(lockPath, "active-writer\n", "utf8");

    const active = inspectEvolutionRecovery(filePath, { store: STORE });
    expect(active.lock.present).toBe(true);
    expect(active.lock.stale).toBe(false);
    expect(active.boundary).toBe("COMMITTED_LOCK_PRESENT");

    const staleTime = new Date(
      Date.now() - M12_LIMITS.STORAGE_LOCK_STALE_MS - 1_000
    );
    fs.utimesSync(lockPath, staleTime, staleTime);
    const stale = inspectEvolutionRecovery(filePath, { store: STORE });
    expect(stale.lock.present).toBe(true);
    expect(stale.lock.stale).toBe(true);
    expect(stale.lock.ageMs).toBeGreaterThan(M12_LIMITS.STORAGE_LOCK_STALE_MS);

    const recovered = recoverEvolutionStorage(filePath, {
      store: STORE,
      lockTimeoutMs: 1_000,
    });
    expect(recovered.ok).toBe(true);
    if (!recovered.ok) return;
    expect(recovered.data.repaired).toBe(false);
    expect(fs.existsSync(lockPath)).toBe(false);
    expect(fs.readFileSync(filePath, "utf8")).toBe(original);
  });

  it("serializes concurrent recovery attempts with a lock timeout", () => {
    const directory = makeDirectory();
    const filePath = path.join(directory, "store.json");
    const backup = writeSnapshotFileFor(
      `${filePath}.bak`,
      STORE,
      2,
      [{ id: "backup" }],
      NOW
    );
    const corrupt = "{corrupt-primary";
    fs.writeFileSync(filePath, corrupt, "utf8");
    const lockPath = `${filePath}.lock`;
    fs.writeFileSync(lockPath, "competing-recovery\n", "utf8");

    const blocked = recoverEvolutionStorage(filePath, {
      store: STORE,
      lockTimeoutMs: 1,
    });
    expect(blocked.ok).toBe(false);
    if (blocked.ok) return;
    expect(blocked.error.code).toBe("LOCK_TIMEOUT");
    expect(fs.readFileSync(filePath, "utf8")).toBe(corrupt);
    expect(fs.readFileSync(`${filePath}.bak`, "utf8")).toBe(backup);
    expect(fs.readdirSync(directory).sort()).toEqual([
      "store.json",
      "store.json.bak",
      "store.json.lock",
    ]);

    fs.rmSync(lockPath);
    const recovered = recoverEvolutionStorage(filePath, {
      store: STORE,
      lockTimeoutMs: 1_000,
    });
    expect(recovered.ok).toBe(true);
    if (!recovered.ok) return;
    expect(recovered.data.repaired).toBe(true);
    expect(recovered.data.restoredFromBackup).toBe(true);
    expect(readSnapshot(filePath, STORE).records).toEqual([{ id: "backup" }]);
  });

  it("produces identical results across repeated recovery calls", () => {
    const directory = makeDirectory();
    const filePath = path.join(directory, "store.json");
    const backup = writeSnapshotFileFor(
      `${filePath}.bak`,
      STORE,
      4,
      [{ id: "stable" }],
      NOW
    );
    fs.writeFileSync(filePath, "{corrupt", "utf8");

    const first = recoverEvolutionStorage(filePath, { store: STORE });
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    expect(first.data.repaired).toBe(true);
    expect(first.data.restoredFromBackup).toBe(true);
    const archived = first.data.archivedCorruptPrimary;
    if (archived === undefined) return;

    const repairedJson = fs.readFileSync(filePath, "utf8");
    const afterFirst = directoryState(directory);
    expect(fs.readFileSync(`${filePath}.bak`, "utf8")).toBe(backup);

    const second = recoverEvolutionStorage(filePath, { store: STORE });
    expect(second.ok).toBe(true);
    if (!second.ok) return;
    expect(second.data.repaired).toBe(false);
    expect(second.data.restoredFromBackup).toBe(false);
    expect(second.data.archivedCorruptPrimary).toBeUndefined();
    expect(second.data.finalPrimary.checksum).toBe(first.data.finalPrimary.checksum);
    expect(second.data.finalPrimary.generation).toBe(4);
    expect(fs.readFileSync(filePath, "utf8")).toBe(repairedJson);
    expect(fs.existsSync(archived)).toBe(true);
    expect(directoryState(directory)).toEqual(afterFirst);
  });

  it("keeps inspection strictly read-only", () => {
    const directory = makeDirectory();
    const filePath = path.join(directory, "store.json");
    writeSnapshotFileFor(filePath, STORE, 2, [{ id: "primary" }], NOW);
    writeSnapshotFileFor(`${filePath}.bak`, STORE, 1, [{ id: "backup" }], NOW);
    fs.writeFileSync(temporaryPath(filePath, "uncommitted"), "{partial", "utf8");
    fs.writeFileSync(`${filePath}.lock`, "active\n", "utf8");
    const before = directoryState(directory);

    expect(inspectEvolutionStorage(filePath).primaryPresent).toBe(true);
    const diagnosis = inspectEvolutionRecovery(filePath, { store: STORE });
    expect(diagnosis.readOnly).toBe(true);
    expect(diagnosis.boundary).toBe("UNCOMMITTED_TEMP");
    expect(directoryState(directory)).toEqual(before);
  });
});

describe("M12.6 durable evidence preservation", () => {
  it("keeps recovered candidate versions in CANDIDATE state only", () => {
    const directory = makeDirectory();
    const filePath = path.join(directory, "candidates.json");
    const opened = createDurableCandidateVersionRegistry({
      filePath,
      now: () => NOW,
    });
    expect(opened.ok).toBe(true);
    if (!opened.ok) return;
    const first = opened.data.register({
      proposalId: "prop-recovery",
      proposalHash: "2".repeat(64),
      candidateHash: "c".repeat(64),
      evidenceRefIds: ["evidence-recovery"],
      now: NOW,
    });
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    const second = opened.data.register({
      proposalId: "prop-recovery",
      proposalHash: "2".repeat(64),
      candidateHash: "d".repeat(64),
      evidenceRefIds: ["evidence-recovery"],
      now: LATER,
    });
    expect(second.ok).toBe(true);
    expect(fs.existsSync(`${filePath}.bak`)).toBe(true);

    fs.writeFileSync(filePath, "{corrupt-primary", "utf8");
    const recovered = recoverEvolutionStorage(filePath, {
      store: "candidate-history",
      validateRecord: validateCandidateHistoryRecord,
    });
    expect(recovered.ok).toBe(true);
    if (!recovered.ok) return;
    expect(recovered.data.repaired).toBe(true);
    expect(recovered.data.restoredFromBackup).toBe(true);
    expect(recovered.data.archivedCorruptPrimary).toBeDefined();

    const reopened = createDurableCandidateVersionRegistry({
      filePath,
      now: () => LATER,
    });
    expect(reopened.ok).toBe(true);
    if (!reopened.ok) return;
    expect(reopened.data.recoveredFromBackup).toBe(false);
    expect(reopened.data.count()).toBe(1);
    expect(reopened.data.get(first.data.versionId)?.state).toBe("CANDIDATE");
    expect(reopened.data.current()).toBeUndefined();
    expect(reopened.data.verify()).toBe(true);
  });

  it("preserves pending and consumed authorizations and rejects replay", () => {
    const directory = makeDirectory();
    const filePath = path.join(directory, "authorizations.json");
    const opened = createDurableAuthorizationRepository({
      filePath,
      now: () => NOW,
    });
    expect(opened.ok).toBe(true);
    if (!opened.ok) return;
    const repository = opened.data;

    const pending = makeAuthorizationRequest({
      requestId: "auth-recovery-pending",
    });
    expect(repository.saveRequest(pending, NOW).ok).toBe(true);

    const consumable = makeAuthorizationRequest({
      requestId: "auth-recovery-consumable",
      requiredRoles: ["architect", "user"],
    });
    expect(repository.saveRequest(consumable, NOW).ok).toBe(true);

    const userDecision = makeAuthorizationDecision(consumable, {
      decisionId: "decision-recovery-user",
      role: "user",
      approver: HUMAN_USER,
      decidedAt: NOW,
    });
    expect(repository.recordDecision(userDecision, NOW).ok).toBe(true);

    const architectDecision = makeAuthorizationDecision(consumable, {
      decisionId: "decision-recovery-architect",
      role: "architect",
      approver: HUMAN_ARCHITECT,
      decidedAt: NOW,
    });
    expect(repository.recordDecision(architectDecision, NOW).ok).toBe(true);
    expect(repository.consume(consumable.requestId, NOW).ok).toBe(true);

    const laterRequest = makeAuthorizationRequest({
      requestId: "auth-recovery-after-consume",
    });
    expect(repository.saveRequest(laterRequest, NOW).ok).toBe(true);
    expect(fs.existsSync(`${filePath}.bak`)).toBe(true);

    fs.writeFileSync(filePath, "{corrupt-primary", "utf8");
    const recovered = recoverEvolutionStorage(filePath, {
      store: "authorization",
      validateRecord: validateDurableAuthorizationRecord,
    });
    expect(recovered.ok).toBe(true);
    if (!recovered.ok) return;
    expect(recovered.data.restoredFromBackup).toBe(true);

    const reopened = createDurableAuthorizationRepository({
      filePath,
      now: () => NOW,
    });
    expect(reopened.ok).toBe(true);
    if (!reopened.ok) return;
    const restored = reopened.data;
    expect(restored.count()).toBe(2);
    expect(restored.getRequest(pending.requestId)?.status).toBe("PENDING");
    expect(restored.getDecisions(pending.requestId)).toHaveLength(0);
    expect(restored.getRequest(consumable.requestId)?.status).toBe("CONSUMED");
    expect(restored.getRecord(consumable.requestId)?.consumedAt).toBe(NOW);
    expect(restored.getDecisions(consumable.requestId)).toHaveLength(2);
    expect(restored.getRequest(laterRequest.requestId)).toBeUndefined();
    expect(restored.verify()).toBe(true);

    const pendingAssessment = restored.assess(pending.requestId, NOW);
    expect(pendingAssessment.ok).toBe(true);
    if (pendingAssessment.ok) {
      expect(pendingAssessment.data.authorized).toBe(false);
    }
    expect(restored.consume(pending.requestId, NOW).ok).toBe(false);

    const replay = restored.consume(consumable.requestId, NOW);
    expect(replay.ok).toBe(false);
    if (!replay.ok) expect(replay.error.code).toBe("CONFLICT");

    const autoReplay = restored.authorizeAndConsume(consumable.requestId, NOW);
    expect(autoReplay.ok).toBe(true);
    if (autoReplay.ok) {
      expect(autoReplay.data.authorized).toBe(false);
    }
    const consumedAssessment = restored.assess(consumable.requestId, NOW);
    expect(consumedAssessment.ok).toBe(true);
    if (consumedAssessment.ok) {
      expect(consumedAssessment.data.authorized).toBe(false);
      if (!consumedAssessment.data.authorized) {
        expect(consumedAssessment.data.reason).toContain("consumed");
      }
    }
  });

  it("never creates authorization state during recovery", () => {
    const directory = makeDirectory();
    const filePath = path.join(directory, "authorizations.json");
    const recovered = recoverEvolutionStorage(filePath, {
      store: "authorization",
      validateRecord: validateDurableAuthorizationRecord,
    });
    expect(recovered.ok).toBe(true);
    if (!recovered.ok) return;
    expect(recovered.data.repaired).toBe(false);
    expect(recovered.data.finalPrimary.present).toBe(false);
    expect(fs.existsSync(filePath)).toBe(false);
    expect(fs.readdirSync(directory)).toEqual([]);

    const opened = createDurableAuthorizationRepository({
      filePath,
      now: () => NOW,
    });
    expect(opened.ok).toBe(true);
    if (!opened.ok) return;
    expect(opened.data.count()).toBe(0);
    expect(fs.existsSync(filePath)).toBe(false);
  });

  it("preserves ledger sequence and hash-chain integrity across recovery", () => {
    const directory = makeDirectory();
    const filePath = path.join(directory, "ledger.json");
    const opened = createDurableEvolutionLedger({
      filePath,
      now: () => NOW,
    });
    expect(opened.ok).toBe(true);
    if (!opened.ok) return;
    const ledger = opened.data;
    const first = ledger.append({
      kind: "PROPOSAL",
      subjectId: "prop-recovery",
      subjectHash: "2".repeat(64),
      payloadHash: "a".repeat(64),
      recordedAt: NOW,
    });
    const second = ledger.append({
      kind: "VERDICT",
      subjectId: "prop-recovery",
      subjectHash: "2".repeat(64),
      payloadHash: "b".repeat(64),
      recordedAt: LATER,
    });
    const third = ledger.append({
      kind: "CANDIDATE",
      subjectId: "prop-recovery",
      subjectHash: "2".repeat(64),
      payloadHash: "c".repeat(64),
      recordedAt: LATER,
    });
    expect(first.ok).toBe(true);
    expect(second.ok).toBe(true);
    expect(third.ok).toBe(true);
    if (!first.ok || !second.ok || !third.ok) return;
    expect(fs.existsSync(`${filePath}.bak`)).toBe(true);

    fs.writeFileSync(filePath, "{corrupt-primary", "utf8");
    const recovered = recoverEvolutionStorage(filePath, {
      store: "evolution-ledger",
      validateRecord: validateEvolutionLedgerEntry,
      validateRecords: ledgerValidation,
    });
    expect(recovered.ok).toBe(true);
    if (!recovered.ok) return;
    expect(recovered.data.restoredFromBackup).toBe(true);

    const reopened = createDurableEvolutionLedger({
      filePath,
      now: () => LATER,
    });
    expect(reopened.ok).toBe(true);
    if (!reopened.ok) return;
    const restored = reopened.data;
    expect(restored.recoveredFromBackup).toBe(false);
    expect(restored.count()).toBe(2);
    expect(restored.list().map((entry) => entry.sequence)).toEqual([0, 1]);
    expect(restored.head()?.integrityHash).toBe(second.data.integrityHash);
    expect(restored.verify()).toBe(true);
    expect(restored.anchor()).toMatchObject({
      anchored: true,
      totalRecords: 2,
      headHash: second.data.integrityHash,
    });

    const appended = restored.append({
      kind: "OUTCOME",
      subjectId: "prop-recovery",
      subjectHash: "2".repeat(64),
      payloadHash: "d".repeat(64),
      recordedAt: LATER_TWO,
    });
    expect(appended.ok).toBe(true);
    if (!appended.ok) return;
    expect(appended.data.sequence).toBe(2);
    expect(appended.data.previousHash).toBe(second.data.integrityHash);
    expect(restored.verify()).toBe(true);
    expect(restored.count()).toBe(3);
  });

  it("fails closed instead of restoring an invalid semantic backup", () => {
    const directory = makeDirectory();
    const filePath = path.join(directory, "ledger.json");
    const first = ledgerEntry(0, "0".repeat(64), NOW, "a".repeat(64));
    const broken = ledgerEntry(1, "f".repeat(64), LATER, "b".repeat(64));
    const corrupt = "{corrupt-primary";
    fs.writeFileSync(filePath, corrupt, "utf8");
    const backup = writeSnapshotFileFor(
      `${filePath}.bak`,
      "evolution-ledger",
      2,
      [first, broken],
      LATER
    );

    const recovered = recoverEvolutionStorage(filePath, {
      store: "evolution-ledger",
      validateRecord: validateEvolutionLedgerEntry,
      validateRecords: ledgerValidation,
    });
    expect(recovered.ok).toBe(false);
    if (recovered.ok) return;
    expect(recovered.error.code).toBe("CORRUPTION");
    expect(fs.readFileSync(filePath, "utf8")).toBe(corrupt);
    expect(fs.readFileSync(`${filePath}.bak`, "utf8")).toBe(backup);
    expect(fs.readdirSync(directory).sort()).toEqual([
      "ledger.json",
      "ledger.json.bak",
    ]);
  });
});
