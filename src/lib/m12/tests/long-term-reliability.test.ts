/**
 * M12.7 — Evolution integrity and long-term reliability.
 *
 * Focused reliability tests layered over the existing M12.6 recovery contract:
 * idempotency, repeated restart, backup integrity, transaction consistency,
 * concurrent recovery, upgrade compatibility and M12.6 regression behavior.
 */

import fs from "fs";
import os from "os";
import path from "path";
import {
  M12_7_SUPPORTED_STORAGE_SCHEMA_VERSIONS,
  M12_STORAGE_FORMAT,
  M12_STORAGE_SCHEMA_VERSION,
  createDurableEvolutionLedger,
  createSnapshotEnvelope,
  inspectEvolutionRecovery,
  inspectEvolutionReliability,
  inspectEvolutionStorage,
  isSupportedEvolutionStorageSchemaVersion,
  parseSnapshotJson,
  recoverEvolutionStorage,
  validateEvolutionLedgerEntry,
  verifyEvolutionLedgerEntries,
} from "@/lib/m12";
import type {
  DurableEvolutionLedger,
  EvolutionLedgerEntry,
  EvolutionLedgerKind,
  M12ValidationReport,
  ParsedSnapshot,
} from "@/lib/m12";
import { LATER, NOW } from "../__tests__/fixtures";

const STORE = "m12-7-reliability-store";
const LATER_TWO = "2026-12-05T00:20:00.000Z";
const temporaryDirectories: string[] = [];

function makeDirectory(): string {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "m12-7-"));
  temporaryDirectories.push(directory);
  return directory;
}

afterEach(() => {
  while (temporaryDirectories.length > 0) {
    const directory = temporaryDirectories.pop();
    if (directory) fs.rmSync(directory, { recursive: true, force: true });
  }
});

function writeSnapshotFor(
  filePath: string,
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
  const serialized = `${JSON.stringify(envelope)}\n`;
  fs.writeFileSync(filePath, serialized, "utf8");
  return serialized;
}

function writeFutureSnapshotFor(
  filePath: string,
  store: string,
  generation: number,
  records: readonly unknown[],
  schemaVersion = M12_STORAGE_SCHEMA_VERSION + 1
): string {
  const envelope = createSnapshotEnvelope({
    store,
    generation,
    createdAt: NOW,
    updatedAt: LATER,
    records,
  });
  const serialized = `${JSON.stringify({ ...envelope, schemaVersion })}\n`;
  fs.writeFileSync(filePath, serialized, "utf8");
  return serialized;
}

function writeChecksumMismatchFor(
  filePath: string,
  store: string,
  generation: number,
  records: readonly unknown[]
): string {
  const envelope = createSnapshotEnvelope({
    store,
    generation,
    createdAt: NOW,
    updatedAt: LATER,
    records,
  });
  const serialized = `${JSON.stringify({
    ...envelope,
    checksum: "0".repeat(64),
  })}\n`;
  fs.writeFileSync(filePath, serialized, "utf8");
  return serialized;
}

function readSnapshot(filePath: string, store: string): ParsedSnapshot {
  return parseSnapshotJson(fs.readFileSync(filePath, "utf8"), store, 100);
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

function ledgerValidation(records: readonly unknown[]): M12ValidationReport {
  const entries = records as readonly EvolutionLedgerEntry[];
  if (verifyEvolutionLedgerEntries(entries)) return { ok: true, issues: [] };
  return {
    ok: false,
    issues: [{ path: "records", message: "ledger sequence or chain is invalid" }],
  };
}

function appendLedger(
  ledger: DurableEvolutionLedger,
  kind: EvolutionLedgerKind,
  payloadHash: string,
  recordedAt: string
) {
  return ledger.append({
    kind,
    subjectId: "prop-m12-7",
    subjectHash: "2".repeat(64),
    payloadHash,
    recordedAt,
  });
}

describe("M12.7 upgrade compatibility", () => {
  it("reports supported schema metadata and stable read-only fingerprints", () => {
    const directory = makeDirectory();
    const filePath = path.join(directory, "store.json");
    const serialized = writeSnapshotFor(filePath, STORE, 2, [{ id: "v1" }]);

    expect(M12_7_SUPPORTED_STORAGE_SCHEMA_VERSIONS).toEqual([
      M12_STORAGE_SCHEMA_VERSION,
    ]);
    expect(isSupportedEvolutionStorageSchemaVersion(M12_STORAGE_SCHEMA_VERSION)).toBe(
      true
    );
    expect(
      isSupportedEvolutionStorageSchemaVersion(M12_STORAGE_SCHEMA_VERSION + 1)
    ).toBe(false);

    const first = inspectEvolutionReliability(filePath, { store: STORE });
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    expect(first.data.readOnly).toBe(true);
    expect(first.data.compatible).toBe(true);
    expect(first.data.safeToOpen).toBe(true);
    expect(first.data.requiresRecovery).toBe(false);
    expect(first.data.transactionConsistent).toBe(true);
    expect(first.data.primary).toMatchObject({
      present: true,
      readable: true,
      compatible: true,
      format: M12_STORAGE_FORMAT,
      schemaVersion: M12_STORAGE_SCHEMA_VERSION,
      store: STORE,
      generation: 2,
      recordCount: 1,
    });
    expect(first.data.backup.present).toBe(false);
    expect(first.data.recoveryFingerprint).toMatch(/^[a-f0-9]{64}$/);

    const second = inspectEvolutionReliability(filePath, { store: STORE });
    expect(second.ok).toBe(true);
    if (!second.ok) return;
    expect(second.data.recoveryFingerprint).toBe(first.data.recoveryFingerprint);
    expect(fs.readFileSync(filePath, "utf8")).toBe(serialized);
  });

  it("fails closed on an unsupported future schema without migration", () => {
    const directory = makeDirectory();
    const filePath = path.join(directory, "store.json");
    const primary = writeFutureSnapshotFor(filePath, STORE, 2, [{ id: "future" }]);
    const backup = writeSnapshotFor(
      `${filePath}.bak`,
      STORE,
      1,
      [{ id: "current" }],
      NOW
    );
    const before = directoryState(directory);

    const assessment = inspectEvolutionReliability(filePath, { store: STORE });
    expect(assessment.ok).toBe(true);
    if (!assessment.ok) return;
    expect(assessment.data.primary).toMatchObject({
      present: true,
      readable: true,
      compatible: false,
      schemaVersion: M12_STORAGE_SCHEMA_VERSION + 1,
    });
    expect(assessment.data.primary.reason).toContain("unsupported snapshot schema");
    expect(assessment.data.backup.compatible).toBe(true);
    expect(assessment.data.diagnosis.action).toBe("FAIL_CLOSED");
    expect(assessment.data.compatible).toBe(false);
    expect(assessment.data.safeToOpen).toBe(false);
    expect(assessment.data.requiresRecovery).toBe(true);
    expect(assessment.data.warnings).toContain(
      "primary snapshot metadata is not upgrade-compatible"
    );

    const recovered = recoverEvolutionStorage(filePath, { store: STORE });
    expect(recovered.ok).toBe(false);
    if (recovered.ok) return;
    expect(recovered.error.code).toBe("UNSUPPORTED_VERSION");
    expect(fs.readFileSync(filePath, "utf8")).toBe(primary);
    expect(fs.readFileSync(`${filePath}.bak`, "utf8")).toBe(backup);
    expect(directoryState(directory)).toEqual(before);
  });
});

describe("M12.7 recovery idempotency and restart reliability", () => {
  it("restores once, preserves the backup and reports stable later state", () => {
    const directory = makeDirectory();
    const filePath = path.join(directory, "store.json");
    const backup = writeSnapshotFor(
      `${filePath}.bak`,
      STORE,
      3,
      [{ id: "verified-backup" }],
      NOW
    );
    fs.writeFileSync(filePath, "{corrupt-primary", "utf8");

    const before = inspectEvolutionReliability(filePath, { store: STORE });
    expect(before.ok).toBe(true);
    if (!before.ok) return;
    expect(before.data.diagnosis.action).toBe("USE_BACKUP");
    expect(before.data.requiresRecovery).toBe(true);
    expect(before.data.compatible).toBe(true);
    expect(before.data.safeToOpen).toBe(true);
    expect(before.data.warnings).toContain("verified backup restoration is required");

    const first = recoverEvolutionStorage(filePath, { store: STORE });
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    expect(first.data.repaired).toBe(true);
    expect(first.data.restoredFromBackup).toBe(true);
    expect(first.data.archivedCorruptPrimary).toBeDefined();
    const repairedJson = fs.readFileSync(filePath, "utf8");

    const second = recoverEvolutionStorage(filePath, { store: STORE });
    expect(second.ok).toBe(true);
    if (!second.ok) return;
    expect(second.data.repaired).toBe(false);
    expect(second.data.restoredFromBackup).toBe(false);
    expect(second.data.archivedCorruptPrimary).toBeUndefined();
    expect(second.data.finalPrimary.checksum).toBe(first.data.finalPrimary.checksum);
    expect(fs.readFileSync(filePath, "utf8")).toBe(repairedJson);
    expect(fs.readFileSync(`${filePath}.bak`, "utf8")).toBe(backup);
    expect(
      fs
        .readdirSync(directory)
        .filter((name) => name.startsWith("store.json.corrupt."))
    ).toHaveLength(1);

    const afterFirst = inspectEvolutionReliability(filePath, { store: STORE });
    const afterSecond = inspectEvolutionReliability(filePath, { store: STORE });
    expect(afterFirst.ok).toBe(true);
    expect(afterSecond.ok).toBe(true);
    if (!afterFirst.ok || !afterSecond.ok) return;
    expect(afterFirst.data.requiresRecovery).toBe(false);
    expect(afterSecond.data.requiresRecovery).toBe(false);
    expect(afterSecond.data.recoveryFingerprint).toBe(
      afterFirst.data.recoveryFingerprint
    );
    expect(readSnapshot(filePath, STORE)).toMatchObject({
      generation: 3,
      records: [{ id: "verified-backup" }],
    });
  });

  it("survives repeated ledger crash/restart cycles with sequence integrity", () => {
    const directory = makeDirectory();
    const filePath = path.join(directory, "ledger.json");
    const opened = createDurableEvolutionLedger({
      filePath,
      now: () => NOW,
    });
    expect(opened.ok).toBe(true);
    if (!opened.ok) return;
    const firstEntry = appendLedger(opened.data, "PROPOSAL", "a".repeat(64), NOW);
    const secondEntry = appendLedger(opened.data, "VERDICT", "b".repeat(64), LATER);
    expect(firstEntry.ok).toBe(true);
    expect(secondEntry.ok).toBe(true);

    fs.writeFileSync(filePath, "{corrupt-cycle-one", "utf8");
    const firstRecovery = recoverEvolutionStorage(filePath, {
      store: "evolution-ledger",
      validateRecord: validateEvolutionLedgerEntry,
      validateRecords: ledgerValidation,
    });
    expect(firstRecovery.ok).toBe(true);
    if (!firstRecovery.ok) return;
    expect(firstRecovery.data.restoredFromBackup).toBe(true);

    const reopened = createDurableEvolutionLedger({
      filePath,
      now: () => LATER,
    });
    expect(reopened.ok).toBe(true);
    if (!reopened.ok) return;
    expect(reopened.data.count()).toBe(1);
    expect(reopened.data.list().map((entry) => entry.sequence)).toEqual([0]);
    expect(reopened.data.verify()).toBe(true);

    const replacement = appendLedger(reopened.data, "VERDICT", "c".repeat(64), LATER);
    const next = appendLedger(reopened.data, "CANDIDATE", "d".repeat(64), LATER_TWO);
    expect(replacement.ok).toBe(true);
    expect(next.ok).toBe(true);
    if (!replacement.ok || !next.ok) return;

    const temporary = `${filePath}.${process.pid}.cycle.tmp`;
    fs.writeFileSync(temporary, '{"partial":true', "utf8");
    fs.writeFileSync(filePath, "{corrupt-cycle-two", "utf8");
    const secondRecovery = recoverEvolutionStorage(filePath, {
      store: "evolution-ledger",
      validateRecord: validateEvolutionLedgerEntry,
      validateRecords: ledgerValidation,
    });
    expect(secondRecovery.ok).toBe(true);
    if (!secondRecovery.ok) return;
    expect(secondRecovery.data.restoredFromBackup).toBe(true);
    expect(secondRecovery.data.retainedIncompleteWrites).toContain(
      path.basename(temporary)
    );
    expect(fs.existsSync(temporary)).toBe(true);

    const finalOpened = createDurableEvolutionLedger({
      filePath,
      now: () => LATER_TWO,
    });
    expect(finalOpened.ok).toBe(true);
    if (!finalOpened.ok) return;
    expect(finalOpened.data.count()).toBe(2);
    expect(finalOpened.data.list().map((entry) => entry.sequence)).toEqual([0, 1]);
    expect(finalOpened.data.head()?.integrityHash).toBe(
      replacement.data.integrityHash
    );
    expect(finalOpened.data.verify()).toBe(true);

    const appended = appendLedger(
      finalOpened.data,
      "OUTCOME",
      "e".repeat(64),
      LATER_TWO
    );
    expect(appended.ok).toBe(true);
    if (!appended.ok) return;
    expect(appended.data.sequence).toBe(2);
    expect(appended.data.previousHash).toBe(replacement.data.integrityHash);
    expect(finalOpened.data.verify()).toBe(true);
  });
});

describe("M12.7 backup integrity and transaction consistency", () => {
  it("never downgrades a valid primary because the backup is unsupported", () => {
    const directory = makeDirectory();
    const filePath = path.join(directory, "store.json");
    const primary = writeSnapshotFor(filePath, STORE, 2, [{ id: "primary" }]);
    const backup = writeFutureSnapshotFor(
      `${filePath}.bak`,
      STORE,
      1,
      [{ id: "future-backup" }]
    );

    const assessment = inspectEvolutionReliability(filePath, { store: STORE });
    expect(assessment.ok).toBe(true);
    if (!assessment.ok) return;
    expect(assessment.data.diagnosis.action).toBe("USE_PRIMARY");
    expect(assessment.data.primary.compatible).toBe(true);
    expect(assessment.data.backup.compatible).toBe(false);
    expect(assessment.data.diagnosis.backup.valid).toBe(false);
    expect(assessment.data.compatible).toBe(true);
    expect(assessment.data.safeToOpen).toBe(true);
    expect(assessment.data.requiresRecovery).toBe(false);

    const recovered = recoverEvolutionStorage(filePath, { store: STORE });
    expect(recovered.ok).toBe(true);
    if (!recovered.ok) return;
    expect(recovered.data.repaired).toBe(false);
    expect(recovered.data.restoredFromBackup).toBe(false);
    expect(fs.readFileSync(filePath, "utf8")).toBe(primary);
    expect(fs.readFileSync(`${filePath}.bak`, "utf8")).toBe(backup);
  });

  it("detects inconsistent backup generations without mutating storage", () => {
    const directory = makeDirectory();
    const filePath = path.join(directory, "store.json");
    const primary = writeSnapshotFor(filePath, STORE, 2, [{ id: "primary" }]);
    const backup = writeSnapshotFor(
      `${filePath}.bak`,
      STORE,
      5,
      [{ id: "newer-backup" }],
      NOW
    );

    const ahead = inspectEvolutionReliability(filePath, { store: STORE });
    expect(ahead.ok).toBe(true);
    if (!ahead.ok) return;
    expect(ahead.data.diagnosis.action).toBe("USE_PRIMARY");
    expect(ahead.data.transactionConsistent).toBe(false);
    expect(ahead.data.warnings).toContain(
      "backup generation exceeds primary generation"
    );
    expect(ahead.data.primary.generation).toBe(2);
    expect(ahead.data.backup.generation).toBe(5);

    const recovered = recoverEvolutionStorage(filePath, { store: STORE });
    expect(recovered.ok).toBe(true);
    if (!recovered.ok) return;
    expect(recovered.data.repaired).toBe(false);
    expect(fs.readFileSync(filePath, "utf8")).toBe(primary);
    expect(fs.readFileSync(`${filePath}.bak`, "utf8")).toBe(backup);
    expect(readSnapshot(filePath, STORE).records).toEqual([{ id: "primary" }]);

    const laggingPath = path.join(directory, "lagging.json");
    const laggingPrimary = writeSnapshotFor(laggingPath, STORE, 5, [
      { id: "lagging-primary" },
    ]);
    const laggingBackup = writeSnapshotFor(
      `${laggingPath}.bak`,
      STORE,
      2,
      [{ id: "stale-backup" }],
      NOW
    );

    const lagging = inspectEvolutionReliability(laggingPath, { store: STORE });
    expect(lagging.ok).toBe(true);
    if (!lagging.ok) return;
    expect(lagging.data.diagnosis.action).toBe("USE_PRIMARY");
    expect(lagging.data.transactionConsistent).toBe(false);
    expect(lagging.data.warnings).toContain(
      "backup generation lags primary by more than one committed generation"
    );

    const laggingRecovered = recoverEvolutionStorage(laggingPath, {
      store: STORE,
    });
    expect(laggingRecovered.ok).toBe(true);
    if (!laggingRecovered.ok) return;
    expect(laggingRecovered.data.repaired).toBe(false);
    expect(fs.readFileSync(laggingPath, "utf8")).toBe(laggingPrimary);
    expect(fs.readFileSync(`${laggingPath}.bak`, "utf8")).toBe(laggingBackup);
    expect(readSnapshot(laggingPath, STORE).records).toEqual([
      { id: "lagging-primary" },
    ]);
  });

  it("fails closed when the backup checksum is invalid", () => {
    const directory = makeDirectory();
    const filePath = path.join(directory, "store.json");
    const corrupt = "{corrupt-primary";
    fs.writeFileSync(filePath, corrupt, "utf8");
    const backup = writeChecksumMismatchFor(
      `${filePath}.bak`,
      STORE,
      2,
      [{ id: "tampered-backup" }]
    );
    const before = directoryState(directory);

    const assessment = inspectEvolutionReliability(filePath, { store: STORE });
    expect(assessment.ok).toBe(true);
    if (!assessment.ok) return;
    expect(assessment.data.backup).toMatchObject({
      present: true,
      readable: true,
      compatible: true,
    });
    expect(assessment.data.diagnosis.backup.valid).toBe(false);
    expect(assessment.data.diagnosis.action).toBe("FAIL_CLOSED");
    expect(assessment.data.compatible).toBe(false);
    expect(assessment.data.safeToOpen).toBe(false);
    expect(assessment.data.requiresRecovery).toBe(true);
    expect(assessment.data.warnings).toContain(
      "backup snapshot failed integrity validation"
    );

    const recovered = recoverEvolutionStorage(filePath, { store: STORE });
    expect(recovered.ok).toBe(false);
    if (recovered.ok) return;
    expect(recovered.error.code).toBe("CORRUPTION");
    expect(fs.readFileSync(filePath, "utf8")).toBe(corrupt);
    expect(fs.readFileSync(`${filePath}.bak`, "utf8")).toBe(backup);
    expect(directoryState(directory)).toEqual(before);
  });
});

describe("M12.7 concurrency and M12.6 regression compatibility", () => {
  it("serializes competing recovery attempts without mutating storage", () => {
    const directory = makeDirectory();
    const filePath = path.join(directory, "store.json");
    const backup = writeSnapshotFor(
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

    const assessment = inspectEvolutionReliability(filePath, { store: STORE });
    expect(assessment.ok).toBe(true);
    if (!assessment.ok) return;
    expect(assessment.data.diagnosis.lock.present).toBe(true);
    expect(assessment.data.warnings).toContain(
      "storage lock is held; recovery may time out"
    );

    const blocked = recoverEvolutionStorage(filePath, {
      store: STORE,
      lockTimeoutMs: 1,
    });
    expect(blocked.ok).toBe(false);
    if (blocked.ok) return;
    expect(blocked.error.code).toBe("LOCK_TIMEOUT");
    expect(fs.readFileSync(filePath, "utf8")).toBe(corrupt);
    expect(fs.readFileSync(`${filePath}.bak`, "utf8")).toBe(backup);
    expect(
      fs
        .readdirSync(directory)
        .filter((name) => name.startsWith("store.json.corrupt."))
    ).toHaveLength(0);

    fs.rmSync(lockPath);
    const recovered = recoverEvolutionStorage(filePath, {
      store: STORE,
      lockTimeoutMs: 1_000,
    });
    expect(recovered.ok).toBe(true);
    if (!recovered.ok) return;
    expect(recovered.data.restoredFromBackup).toBe(true);
    expect(readSnapshot(filePath, STORE).records).toEqual([{ id: "backup" }]);
  });

  it("preserves M12.6 diagnosis and uncommitted-write retention", () => {
    const directory = makeDirectory();
    const filePath = path.join(directory, "store.json");
    const primary = writeSnapshotFor(filePath, STORE, 1, [{ id: "primary" }]);
    const temporary = `${filePath}.${process.pid}.uncommitted.tmp`;
    fs.writeFileSync(temporary, '{"partial":true', "utf8");

    const recoveryDiagnosis = inspectEvolutionRecovery(filePath, { store: STORE });
    expect(recoveryDiagnosis.boundary).toBe("UNCOMMITTED_TEMP");
    expect(recoveryDiagnosis.action).toBe("USE_PRIMARY");
    expect(
      inspectEvolutionStorage(filePath).incompleteWrites
    ).toContain(path.basename(temporary));

    const assessment = inspectEvolutionReliability(filePath, { store: STORE });
    expect(assessment.ok).toBe(true);
    if (!assessment.ok) return;
    expect(assessment.data.diagnosis.boundary).toBe("UNCOMMITTED_TEMP");
    expect(assessment.data.requiresRecovery).toBe(false);
    expect(assessment.data.compatible).toBe(true);
    expect(assessment.data.warnings).toContain(
      "incomplete temporary writes are retained and ignored"
    );

    const recovered = recoverEvolutionStorage(filePath, { store: STORE });
    expect(recovered.ok).toBe(true);
    if (!recovered.ok) return;
    expect(recovered.data.repaired).toBe(false);
    expect(recovered.data.retainedIncompleteWrites).toContain(
      path.basename(temporary)
    );
    expect(fs.existsSync(temporary)).toBe(true);
    expect(fs.readFileSync(filePath, "utf8")).toBe(primary);
  });
});
