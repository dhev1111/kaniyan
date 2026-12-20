/**
 * M12.2 — Durable knowledge storage and provenance-gated validation tests.
 */

import fs from "fs";
import os from "os";
import path from "path";
import {
  computeKnowledgeContentHash,
  createDurableKnowledgeStore,
  createExperienceCollector,
  createInMemoryExperienceStore,
  createInMemoryKnowledgeStore,
  validateKnowledgeRecord,
} from "@/lib/m12";
import type {
  ExperienceRecord,
  ExperienceStore,
  KnowledgeRecord,
} from "@/lib/m12";
import { makeEvidence, NOW } from "./fixtures";

const temporaryDirectories: string[] = [];

function makeDirectory(): string {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "m12-knowledge-"));
  temporaryDirectories.push(directory);
  return directory;
}

afterEach(() => {
  while (temporaryDirectories.length > 0) {
    const directory = temporaryDirectories.pop();
    if (directory) fs.rmSync(directory, { recursive: true, force: true });
  }
});

function makeValidatedExperiences(): {
  store: ExperienceStore;
  records: ExperienceRecord[];
} {
  const store = createInMemoryExperienceStore(10);
  const collector = createExperienceCollector({ store, now: () => NOW });
  const records: ExperienceRecord[] = [];
  for (let index = 1; index <= 3; index++) {
    const result = collector.collect({
      sourceEventId: `event-${index}`,
      experienceId: `exp-${index}`,
      runId: `run-${index}`,
      taskId: "task-1",
      projectId: "project-1",
      kind: "run",
      outcome: "success",
      executionMode: "real",
      trusted: true,
      summary: `successful run ${index}`,
      evidenceRefs: [makeEvidence({ refId: `ev-${index}` })],
      recordedAt: NOW,
      correlationId: `corr-${index}`,
    });
    if (!result.ok) throw new Error(result.error.message);
    records.push(result.data);
  }
  return { store, records };
}

function makeKnowledge(
  supportingIds: readonly string[],
  overrides: Partial<KnowledgeRecord> = {}
): KnowledgeRecord {
  const { contentHash, ...rest } = overrides;
  const base = {
    knowledgeId: "knowledge-1",
    type: "VALIDATED_KNOWLEDGE" as const,
    validationStatus: "VALIDATED" as const,
    supportingExperienceIds: supportingIds,
    claim: "Real runs with the current configuration complete successfully.",
    confidence: 0.9,
    applicability: "project-1 production runs",
    evidenceRefs: [makeEvidence({ refId: "ev-knowledge" })],
    provenanceChain: [...supportingIds],
    createdAt: NOW,
    ...rest,
  };
  return {
    ...base,
    contentHash: contentHash ?? computeKnowledgeContentHash(base),
  };
}

describe("M12.2 knowledge validation", () => {
  it("accepts validated knowledge only when the resolver verifies independent trusted production experiences", () => {
    const { store, records } = makeValidatedExperiences();
    const supportingIds = records.map((record) => record.experienceId);
    const knowledge = makeKnowledge(supportingIds);

    const withResolver = validateKnowledgeRecord(knowledge, {
      resolveExperience: (id) => store.get(id),
    });
    expect(withResolver.ok).toBe(true);

    const withoutResolver = validateKnowledgeRecord(knowledge);
    expect(withoutResolver.ok).toBe(false);
    expect(
      withoutResolver.issues.some((entry) => entry.message.includes("resolver"))
    ).toBe(true);
  });

  it("rejects validation backed by simulated, missing or insufficient experiences", () => {
    const { store, records } = makeValidatedExperiences();
    const supportingIds = records.map((record) => record.experienceId);

    const insufficient = makeKnowledge(supportingIds.slice(0, 2));
    expect(
      validateKnowledgeRecord(insufficient, {
        resolveExperience: (id) => store.get(id),
      }).ok
    ).toBe(false);

    const missing = makeKnowledge([...supportingIds, "exp-missing"]);
    expect(
      validateKnowledgeRecord(missing, {
        resolveExperience: (id) => store.get(id),
      }).ok
    ).toBe(false);

    const simulatedStore = createInMemoryExperienceStore(10);
    const collector = createExperienceCollector({ store: simulatedStore, now: () => NOW });
    const simulated = collector.collect({
      sourceEventId: "sim-event",
      experienceId: "sim-exp",
      kind: "run",
      outcome: "success",
      executionMode: "mock",
      summary: "simulated run",
      evidenceRefs: [makeEvidence({ provenance: "simulated", trusted: false })],
      recordedAt: NOW,
      correlationId: "sim-corr",
    });
    expect(simulated.ok).toBe(true);
    if (!simulated.ok) return;

    const poisoned = makeKnowledge([
      ...supportingIds.slice(0, 2),
      simulated.data.experienceId,
    ]);
    const poisonedReport = validateKnowledgeRecord(poisoned, {
      resolveExperience: (id) =>
        id === simulated.data.experienceId ? simulated.data : store.get(id),
    });
    expect(poisonedReport.ok).toBe(false);
    expect(
      poisonedReport.issues.some((entry) =>
        entry.message.includes("trusted production")
      )
    ).toBe(true);
  });

  it("rejects validated knowledge whose content hash was altered", () => {
    const { store, records } = makeValidatedExperiences();
    const knowledge = makeKnowledge(records.map((record) => record.experienceId));
    const tampered = { ...knowledge, claim: "tampered claim" };

    const report = validateKnowledgeRecord(tampered, {
      resolveExperience: (id) => store.get(id),
    });
    expect(report.ok).toBe(false);
    expect(
      report.issues.some((entry) => entry.path.endsWith("contentHash"))
    ).toBe(true);
  });

  it("accepts an unvalidated observation without requiring promotion evidence", () => {
    const knowledge = makeKnowledge(["exp-1"], {
      type: "OBSERVATION",
      validationStatus: "UNVALIDATED",
    });
    const report = validateKnowledgeRecord(knowledge);
    expect(report.ok).toBe(true);
  });
});

describe("M12.2 durable knowledge store", () => {
  it("persists validated knowledge across reopen", () => {
    const directory = makeDirectory();
    const filePath = path.join(directory, "knowledge.json");
    const { store: experienceStore, records } = makeValidatedExperiences();
    const resolver = (id: string) => experienceStore.get(id);
    const opened = createDurableKnowledgeStore({
      filePath,
      now: () => NOW,
      resolveExperience: resolver,
    });
    expect(opened.ok).toBe(true);
    if (!opened.ok) return;

    const knowledge = makeKnowledge(records.map((record) => record.experienceId));
    expect(opened.data.save(knowledge).ok).toBe(true);

    const reopened = createDurableKnowledgeStore({ filePath, now: () => NOW });
    expect(reopened.ok).toBe(true);
    if (!reopened.ok) return;
    expect(reopened.data.count()).toBe(1);
    expect(reopened.data.get("knowledge-1")?.contentHash).toBe(knowledge.contentHash);
  });

  it("rejects a validated record without a trusted resolver before writing", () => {
    const { store: experienceStore, records } = makeValidatedExperiences();
    const store = createInMemoryKnowledgeStore();
    const knowledge = makeKnowledge(records.map((record) => record.experienceId));
    expect(store.save(knowledge).ok).toBe(false);
    expect(store.count()).toBe(0);
    expect(experienceStore.count()).toBe(3);
  });

  it("rejects duplicate knowledge ids and capacity overflow", () => {
    const store = createInMemoryKnowledgeStore({ capacity: 1 });
    const observation = makeKnowledge(["exp-1"], {
      type: "OBSERVATION",
      validationStatus: "UNVALIDATED",
    });
    expect(store.save(observation).ok).toBe(true);

    const duplicate = store.save(observation);
    expect(duplicate.ok).toBe(false);
    if (duplicate.ok) return;
    expect(duplicate.error.code).toBe("DUPLICATE");

    const second = makeKnowledge(["exp-2"], {
      knowledgeId: "knowledge-2",
      type: "OBSERVATION",
      validationStatus: "UNVALIDATED",
    });
    const full = store.save(second);
    expect(full.ok).toBe(false);
    if (full.ok) return;
    expect(full.error.code).toBe("LIMIT_EXCEEDED");
  });
});
