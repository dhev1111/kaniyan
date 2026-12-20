/**
 * M12.2 — Experience collection, redaction, provenance, dedupe and durable
 * storage tests. These tests prove data behavior only: no activation or
 * approval authority is exercised or exposed.
 */

import fs from "fs";
import os from "os";
import path from "path";
import type {
  MemoryApiResult,
  MemoryFacade,
  FacadeIngestResult,
} from "@/lib/memory/api/types";
import {
  computeExperienceIntegrityHash,
  createDurableExperienceStore,
  createExperienceCollector,
  createInMemoryExperienceStore,
  createSnapshotEnvelope,
  M12_LIMITS,
  m12ContentHash,
  persistExperienceToMemory,
  validateExperienceRecord,
} from "@/lib/m12";
import type { ExperienceCollectionInput, ExperienceStore } from "@/lib/m12";
import type { M10RunObservation } from "@/lib/m10/runtime-observer";
import { makeEvidence, NOW } from "./fixtures";

const temporaryDirectories: string[] = [];

function makeDirectory(): string {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "m12-experience-"));
  temporaryDirectories.push(directory);
  return directory;
}

afterEach(() => {
  while (temporaryDirectories.length > 0) {
    const directory = temporaryDirectories.pop();
    if (directory) fs.rmSync(directory, { recursive: true, force: true });
  }
});

function makeInput(
  overrides: Partial<ExperienceCollectionInput> = {}
): ExperienceCollectionInput {
  return {
    sourceEventId: "event-1",
    experienceId: "exp-1",
    runId: "run-1",
    taskId: "task-1",
    projectId: "project-1",
    kind: "run",
    outcome: "success",
    executionMode: "real",
    trusted: true,
    summary: "run completed normally",
    evidenceRefs: [makeEvidence()],
    metrics: { durationMs: 42, successRate: 1 },
    recordedAt: NOW,
    correlationId: "corr-1",
    ...overrides,
  };
}

function makeObservation(
  overrides: Partial<M10RunObservation> = {}
): M10RunObservation {
  return {
    observationId: "obs-1",
    runId: "run-1",
    taskId: "task-1",
    kind: "completed",
    executionMode: "real",
    trusted: true,
    provenance: "production",
    evaluationStatus: "SUCCESS",
    evaluationConfidence: 0.9,
    observedAt: NOW,
    ...overrides,
  };
}

function makeFakeFacade(
  resultFactory: () => MemoryApiResult<FacadeIngestResult>
): MemoryFacade {
  return {
    ingest: () => resultFactory(),
  } as unknown as MemoryFacade;
}

describe("M12.2 experience collector", () => {
  it("normalizes a trusted production observation and binds its integrity hash", () => {
    const store = createInMemoryExperienceStore();
    const collector = createExperienceCollector({ store, now: () => NOW });

    const result = collector.collect(makeInput());

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.state).toBe("PERSISTED");
    expect(result.data.trusted).toBe(true);
    expect(result.data.provenance).toBe("production");
    expect(result.data.integrityHash).toBe(computeExperienceIntegrityHash(result.data));
    expect(validateExperienceRecord(result.data).ok).toBe(true);
    expect(store.count()).toBe(1);
  });

  it("redacts secrets before storing the bounded summary", () => {
    const directory = makeDirectory();
    const filePath = path.join(directory, "experience.json");
    const open = createDurableExperienceStore({ filePath, now: () => NOW });
    expect(open.ok).toBe(true);
    if (!open.ok) return;

    const collector = createExperienceCollector({ store: open.data, now: () => NOW });
    const result = collector.collect(
      makeInput({
        summary:
          "token sk-live-abcdefghijkl leaked and Authorization: Bearer abcdefghijklmnop",
        evidenceRefs: [
          makeEvidence({ location: "logs/sk-live-abcdefghijkl/run.log" }),
        ],
      })
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.summary).not.toContain("sk-live-abcdefghijkl");
    expect(result.data.summary.toLowerCase()).toContain("[redacted]");
    expect(result.data.evidenceRefs[0].location).not.toContain("sk-live-abcdefghijkl");

    const persisted = fs.readFileSync(filePath, "utf8");
    expect(persisted).not.toContain("sk-live-abcdefghijkl");
    expect(persisted).not.toContain("Bearer abcdefghijklmnop");
  });

  it("forces simulated execution to be untrusted and non-production", () => {
    const store = createInMemoryExperienceStore();
    const collector = createExperienceCollector({ store, now: () => NOW });

    const result = collector.collect(
      makeInput({ executionMode: "mock", trusted: true, provenance: undefined })
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.trusted).toBe(false);
    expect(result.data.provenance).toBe("simulated");
  });

  it("ignores a forged production provenance claim on simulated execution", () => {
    const store = createInMemoryExperienceStore();
    const collector = createExperienceCollector({ store, now: () => NOW });

    const result = collector.collect(
      makeInput({
        executionMode: "mock",
        provenance: "production",
        trusted: true,
      })
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.provenance).toBe("simulated");
    expect(result.data.trusted).toBe(false);
  });

  it("never allows simulated evidence to be marked trusted", () => {
    const store = createInMemoryExperienceStore();
    const collector = createExperienceCollector({ store, now: () => NOW });

    const result = collector.collect(
      makeInput({
        executionMode: "mock",
        provenance: "simulated",
        trusted: true,
        evidenceRefs: [
          makeEvidence({ provenance: "simulated", trusted: true }),
        ],
      })
    );

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("VALIDATION_FAILED");
  });

  it("deduplicates by source event id", () => {
    const store = createInMemoryExperienceStore();
    const collector = createExperienceCollector({ store, now: () => NOW });

    expect(collector.collect(makeInput()).ok).toBe(true);
    const second = collector.collect(
      makeInput({ experienceId: "exp-2", sourceEventId: "event-1" })
    );

    expect(second.ok).toBe(false);
    if (second.ok) return;
    expect(second.error.code).toBe("DUPLICATE");
    expect(store.count()).toBe(1);
  });

  it("rejects malformed, empty-after-redaction and unbounded inputs", () => {
    const store = createInMemoryExperienceStore();
    const collector = createExperienceCollector({ store, now: () => NOW });

    const empty = collector.collect(makeInput({ summary: "   " }));
    expect(empty.ok).toBe(false);

    const missingEvidence = collector.collect(
      makeInput({ evidenceRefs: [] })
    );
    expect(missingEvidence.ok).toBe(false);

    const metrics: Record<string, number> = {};
    for (let index = 0; index <= M12_LIMITS.MAX_EXPERIENCE_METRICS; index++) {
      metrics[`metric-${index}`] = index;
    }
    const tooManyMetrics = collector.collect(makeInput({ metrics }));
    expect(tooManyMetrics.ok).toBe(false);
    if (tooManyMetrics.ok) return;
    expect(tooManyMetrics.error.code).toBe("LIMIT_EXCEEDED");
  });

  it("enforces the bounded store capacity", () => {
    const store = createInMemoryExperienceStore(1);
    const collector = createExperienceCollector({ store, now: () => NOW });

    expect(collector.collect(makeInput()).ok).toBe(true);
    const second = collector.collect(
      makeInput({ sourceEventId: "event-2", experienceId: "exp-2" })
    );

    expect(second.ok).toBe(false);
    if (second.ok) return;
    expect(second.error.code).toBe("LIMIT_EXCEEDED");
    expect(store.count()).toBe(1);
  });

  it("rejects a tampered experience record", () => {
    const store = createInMemoryExperienceStore();
    const collector = createExperienceCollector({ store, now: () => NOW });
    const result = collector.collect(makeInput());
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    const tampered = { ...result.data, summary: "tampered" };
    const report = validateExperienceRecord(tampered);
    expect(report.ok).toBe(false);
    expect(
      report.issues.some((entry) => entry.path.endsWith("integrityHash"))
    ).toBe(true);
    expect(store.save(tampered).ok).toBe(false);
  });
});

describe("M12.2 durable experience storage", () => {
  it("persists across reopen and retains no raw secret", () => {
    const directory = makeDirectory();
    const filePath = path.join(directory, "experience.json");
    const opened = createDurableExperienceStore({ filePath, now: () => NOW });
    expect(opened.ok).toBe(true);
    if (!opened.ok) return;

    const collector = createExperienceCollector({ store: opened.data, now: () => NOW });
    expect(
      collector.collect(makeInput({ summary: "password=sk-live-abcdefghijkl" })).ok
    ).toBe(true);
    expect(
      collector.collect(
        makeInput({ sourceEventId: "event-2", experienceId: "exp-2" })
      ).ok
    ).toBe(true);

    const reopened = createDurableExperienceStore({ filePath, now: () => NOW });
    expect(reopened.ok).toBe(true);
    if (!reopened.ok) return;
    expect(reopened.data.count()).toBe(2);
    expect(reopened.data.list().map((record) => record.experienceId).sort()).toEqual([
      "exp-1",
      "exp-2",
    ]);
    expect(fs.readFileSync(filePath, "utf8")).not.toContain("sk-live-abcdefghijkl");
  });

  it("recovers the previous snapshot when the primary file is corrupt", () => {
    const directory = makeDirectory();
    const filePath = path.join(directory, "experience.json");
    const opened = createDurableExperienceStore({ filePath, now: () => NOW });
    expect(opened.ok).toBe(true);
    if (!opened.ok) return;

    const collector = createExperienceCollector({ store: opened.data, now: () => NOW });
    expect(collector.collect(makeInput()).ok).toBe(true);
    expect(
      collector.collect(
        makeInput({ sourceEventId: "event-2", experienceId: "exp-2" })
      ).ok
    ).toBe(true);

    fs.writeFileSync(filePath, "{not-json", "utf8");

    const recovered = createDurableExperienceStore({ filePath, now: () => NOW });
    expect(recovered.ok).toBe(true);
    if (!recovered.ok) return;
    expect(recovered.data.count()).toBe(1);
    expect(recovered.data.list()[0].experienceId).toBe("exp-1");
  });

  it("does not replace a known-good backup after recovering from corruption", () => {
    const directory = makeDirectory();
    const filePath = path.join(directory, "experience.json");
    const opened = createDurableExperienceStore({ filePath, now: () => NOW });
    expect(opened.ok).toBe(true);
    if (!opened.ok) return;

    const collector = createExperienceCollector({ store: opened.data, now: () => NOW });
    expect(collector.collect(makeInput()).ok).toBe(true);
    expect(
      collector.collect(
        makeInput({ sourceEventId: "event-2", experienceId: "exp-2" })
      ).ok
    ).toBe(true);
    fs.writeFileSync(filePath, "{not-json", "utf8");

    const recovered = createDurableExperienceStore({ filePath, now: () => NOW });
    expect(recovered.ok).toBe(true);
    if (!recovered.ok) return;
    expect(recovered.data.count()).toBe(1);

    const recoveredCollector = createExperienceCollector({
      store: recovered.data,
      now: () => NOW,
    });
    expect(
      recoveredCollector.collect(
        makeInput({ sourceEventId: "event-3", experienceId: "exp-3" })
      ).ok
    ).toBe(true);

    fs.writeFileSync(filePath, "{still-not-json", "utf8");
    const recoveredAgain = createDurableExperienceStore({ filePath, now: () => NOW });
    expect(recoveredAgain.ok).toBe(true);
    if (!recoveredAgain.ok) return;
    expect(recoveredAgain.data.count()).toBe(1);
    expect(recoveredAgain.data.list()[0].experienceId).toBe("exp-1");
  });

  it("fails closed on checksum corruption without a usable backup", () => {
    const directory = makeDirectory();
    const filePath = path.join(directory, "experience.json");
    const opened = createDurableExperienceStore({ filePath, now: () => NOW });
    expect(opened.ok).toBe(true);
    if (!opened.ok) return;

    const collector = createExperienceCollector({ store: opened.data, now: () => NOW });
    expect(collector.collect(makeInput()).ok).toBe(true);

    const snapshot = JSON.parse(fs.readFileSync(filePath, "utf8")) as Record<string, unknown>;
    snapshot.summary = "tampered";
    fs.writeFileSync(filePath, JSON.stringify(snapshot), "utf8");

    const reopened = createDurableExperienceStore({ filePath, now: () => NOW });
    expect(reopened.ok).toBe(false);
    if (reopened.ok) return;
    expect(reopened.error.code).toBe("CORRUPTION");
  });

  it("rejects unsupported schema versions without silently downgrading", () => {
    const directory = makeDirectory();
    const filePath = path.join(directory, "experience.json");
    const opened = createDurableExperienceStore({ filePath, now: () => NOW });
    expect(opened.ok).toBe(true);
    if (!opened.ok) return;
    const collector = createExperienceCollector({ store: opened.data, now: () => NOW });
    expect(collector.collect(makeInput()).ok).toBe(true);

    const snapshot = JSON.parse(fs.readFileSync(filePath, "utf8")) as Record<string, unknown>;
    snapshot.schemaVersion = 99;
    fs.writeFileSync(filePath, JSON.stringify(snapshot), "utf8");

    const reopened = createDurableExperienceStore({ filePath, now: () => NOW });
    expect(reopened.ok).toBe(false);
    if (reopened.ok) return;
    expect(reopened.error.code).toBe("UNSUPPORTED_VERSION");
  });

  it("recovers a valid backup when the primary has a valid checksum but invalid records", () => {
    const directory = makeDirectory();
    const filePath = path.join(directory, "experience.json");
    const opened = createDurableExperienceStore({ filePath, now: () => NOW });
    expect(opened.ok).toBe(true);
    if (!opened.ok) return;
    const collector = createExperienceCollector({ store: opened.data, now: () => NOW });
    expect(collector.collect(makeInput()).ok).toBe(true);

    fs.copyFileSync(filePath, `${filePath}.bak`);
    const invalidSnapshot = createSnapshotEnvelope({
      store: "experience",
      generation: 2,
      createdAt: NOW,
      updatedAt: NOW,
      records: [{ experienceId: "invalid" }],
    });
    fs.writeFileSync(filePath, JSON.stringify(invalidSnapshot), "utf8");

    const recovered = createDurableExperienceStore({ filePath, now: () => NOW });
    expect(recovered.ok).toBe(true);
    if (!recovered.ok) return;
    expect(recovered.data.count()).toBe(1);
    expect(recovered.data.get("exp-1")).toBeDefined();
  });

  it("rejects a validly checksummed snapshot containing an invalid record", () => {
    const directory = makeDirectory();
    const filePath = path.join(directory, "experience.json");
    fs.mkdirSync(directory, { recursive: true });
    const snapshot = createSnapshotEnvelope({
      store: "experience",
      generation: 1,
      createdAt: NOW,
      updatedAt: NOW,
      records: [{ experienceId: "invalid" }],
    });
    fs.writeFileSync(filePath, JSON.stringify(snapshot), "utf8");

    const opened = createDurableExperienceStore({ filePath, now: () => NOW });
    expect(opened.ok).toBe(false);
    if (opened.ok) return;
    expect(opened.error.code).toBe("CORRUPTION");
  });

  it("fails closed with a lock timeout instead of racing a live writer", () => {
    const directory = makeDirectory();
    const filePath = path.join(directory, "experience.json");
    const opened = createDurableExperienceStore({
      filePath,
      now: () => NOW,
      lockTimeoutMs: 1,
    });
    expect(opened.ok).toBe(true);
    if (!opened.ok) return;
    const collector = createExperienceCollector({ store: opened.data, now: () => NOW });
    const first = collector.collect(makeInput());
    expect(first.ok).toBe(true);

    fs.writeFileSync(`${filePath}.lock`, "other-process\n", "utf8");
    const blocked = collector.collect(
      makeInput({ experienceId: "exp-blocked", sourceEventId: "event-blocked" })
    );

    expect(blocked.ok).toBe(false);
    if (blocked.ok) return;
    expect(blocked.error.code).toBe("LOCK_TIMEOUT");
  });
});

describe("M12.2 integration adapters", () => {
  it("maps an M10 observation to a redacted, evidence-bound experience", () => {
    const store: ExperienceStore = createInMemoryExperienceStore();
    const collector = createExperienceCollector({
      store,
      now: () => NOW,
      idFactory: () => "exp-m10",
    });

    const result = collector.collectM10Observation(
      makeObservation({
        failureTypes: ["RUNTIME_FAILURE"],
        kind: "failed",
        evaluationStatus: undefined,
      })
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.kind).toBe("failure");
    expect(result.data.outcome).toBe("failure");
    expect(result.data.evidenceRefs).toHaveLength(1);
    expect(result.data.evidenceRefs[0].provenance).toBe("production");
    expect(result.data.trusted).toBe(true);
  });

  it("fails closed when the M5 facade rejects persistence", () => {
    const store = createInMemoryExperienceStore();
    const collector = createExperienceCollector({ store, now: () => NOW });
    const collected = collector.collect(makeInput());
    expect(collected.ok).toBe(true);
    if (!collected.ok) return;

    const failed = makeFakeFacade(() => ({
      ok: false,
      error: {
        code: "OPERATION_FAILED",
        message: "store unavailable",
        operationId: "op-1",
      },
      audit: {
        operationId: "op-1",
        operation: "ingest",
        requestedAt: NOW,
        success: false,
      },
    }));
    const result = persistExperienceToMemory(failed, collected.data);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("OPERATION_FAILED");
  });

  it("persists only the redacted summary through the M5 facade", () => {
    const store = createInMemoryExperienceStore();
    const collector = createExperienceCollector({ store, now: () => NOW });
    const collected = collector.collect(
      makeInput({ summary: "secret=sk-live-abcdefghijkl failed" })
    );
    expect(collected.ok).toBe(true);
    if (!collected.ok) return;

    let ingestedText = "";
    const facadeResult = {
      saved: 1,
      stats: {
        sources: 1,
        acceptedSources: 1,
        chunks: 1,
        deduplicated: 0,
        totalChars: collected.data.summary.length,
      },
      rejected: [],
      candidates: [
        {
          reference: { id: "memory-1" },
          sourceRef: "src",
          contentHash: m12ContentHash("summary"),
          chunkIndex: 0,
        },
      ],
    } as unknown as FacadeIngestResult;
    const facade = {
      ingest: (request: { sources: Array<{ text: string }> }) => {
        ingestedText = request.sources[0].text;
        return {
          ok: true,
          data: facadeResult,
          audit: {
            operationId: "op-1",
            operation: "ingest",
            requestedAt: NOW,
            success: true,
          },
        } as MemoryApiResult<FacadeIngestResult>;
      },
    } as unknown as MemoryFacade;

    const result = persistExperienceToMemory(facade, collected.data);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.saved).toBe(1);
    expect(result.data.memoryIds).toEqual(["memory-1"]);
    expect(ingestedText).not.toContain("sk-live-abcdefghijkl");
    expect(ingestedText).toContain("[redacted]");
  });
});
