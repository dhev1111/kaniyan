/**
 * M12.4 — Knowledge formation, promotion, conflict, staleness, supersession,
 * recall and M5 persistence tests.
 */

import type {
  MemoryApiResult,
  MemoryFacade,
  FacadeIngestResult,
} from "@/lib/memory/api/types";
import {
  computeExperienceIntegrityHash,
  computeKnowledgeContentHash,
  createExperienceCollector,
  createInMemoryExperienceStore,
  createInMemoryKnowledgeStore,
  detectEvidenceConflicts,
  formKnowledgeFromExperiences,
  isKnowledgeStale,
  isKnowledgeUsable,
  markKnowledgeStale,
  persistKnowledgeToMemory,
  promoteKnowledge,
  recallKnowledge,
  supersedeKnowledge,
  validateKnowledgeRecord,
} from "@/lib/m12";
import type {
  ExperienceCollectionInput,
  ExperienceRecord,
  KnowledgeRecord,
} from "@/lib/m12";
import { makeEvidence, NOW } from "./fixtures";

const MINIMUM = 3;

function collectExperience(
  overrides: Partial<ExperienceCollectionInput> = {},
  index = 1
): ExperienceRecord {
  const store = createInMemoryExperienceStore(10);
  const collector = createExperienceCollector({ store, now: () => NOW });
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
    ...overrides,
  });
  if (!result.ok) throw new Error(result.error.message);
  return result.data;
}

function makeExperiences(count = MINIMUM): ExperienceRecord[] {
  return Array.from({ length: count }, (_, index) =>
    collectExperience({}, index + 1)
  );
}

function makeResolver(
  experiences: readonly ExperienceRecord[]
): (experienceId: string) => ExperienceRecord | undefined {
  const map = new Map(experiences.map((experience) => [experience.experienceId, experience]));
  return (experienceId) => map.get(experienceId);
}

function formObservation(experiences = makeExperiences()): KnowledgeRecord {
  const formed = formKnowledgeFromExperiences(experiences, { now: NOW });
  if (!formed.ok) throw new Error(formed.error.message);
  expect(formed.data).toHaveLength(1);
  return formed.data[0];
}

function cloneObservation(
  record: KnowledgeRecord,
  suffix: string,
  claim: string
): KnowledgeRecord {
  const base = {
    ...record,
    knowledgeId: `kn-${suffix}`,
    claim,
  };
  return {
    ...base,
    contentHash: computeKnowledgeContentHash(base),
  };
}

function promoteToValidated(
  record: KnowledgeRecord,
  resolveExperience: (experienceId: string) => ExperienceRecord | undefined
): KnowledgeRecord {
  let current = record;
  for (const target of ["LESSON", "HYPOTHESIS", "VALIDATED_KNOWLEDGE"] as const) {
    const promoted = promoteKnowledge(current, target, { resolveExperience });
    if (!promoted.ok) throw new Error(promoted.error.message);
    current = promoted.data;
  }
  return current;
}

function makeFakeFacade(
  resultFactory: () => MemoryApiResult<FacadeIngestResult>
): MemoryFacade {
  return {
    ingest: () => resultFactory(),
  } as unknown as MemoryFacade;
}

describe("M12.4 knowledge formation", () => {
  it("forms an observation only from the minimum independent trusted production sources", () => {
    const two = formKnowledgeFromExperiences(makeExperiences(2), { now: NOW });
    expect(two.ok).toBe(true);
    if (two.ok) expect(two.data).toEqual([]);

    const experiences = makeExperiences();
    const formed = formKnowledgeFromExperiences(experiences, { now: NOW });
    expect(formed.ok).toBe(true);
    if (!formed.ok) return;
    expect(formed.data).toHaveLength(1);

    const record = formed.data[0];
    expect(record.type).toBe("OBSERVATION");
    expect(record.validationStatus).toBe("UNVALIDATED");
    expect(record.supportingExperienceIds).toEqual(["exp-1", "exp-2", "exp-3"]);
    expect(record.provenanceChain).toEqual(["exp-1", "exp-2", "exp-3"]);
    expect(record.evidenceRefs).toHaveLength(3);
    expect(record.confidence).toBe(0.5);
    expect(record.claim).toContain("3 independent trusted production");
    expect(record.validUntil).toBe("2027-03-05T00:00:00.000Z");
    expect(isKnowledgeStale(record, NOW)).toBe(false);
    expect(validateKnowledgeRecord(record).ok).toBe(true);
  });

  it("excludes simulated and non-persisted experiences", () => {
    const normalized = collectExperience(
      { sourceEventId: "event-normalized", experienceId: "exp-normalized" },
      4
    );
    const normalizedBase = { ...normalized, state: "NORMALIZED" as const };
    const nonPersisted: ExperienceRecord = {
      ...normalizedBase,
      integrityHash: computeExperienceIntegrityHash(normalizedBase),
    };
    const experiences = [
      ...makeExperiences(),
      collectExperience(
        {
          sourceEventId: "event-sim",
          experienceId: "exp-sim",
          executionMode: "simulated",
          trusted: true,
        },
        4
      ),
      nonPersisted,
    ];

    const formed = formKnowledgeFromExperiences(experiences, { now: NOW });
    expect(formed.ok).toBe(true);
    if (!formed.ok) return;
    expect(formed.data).toHaveLength(1);
    expect(formed.data[0].supportingExperienceIds).toEqual(["exp-1", "exp-2", "exp-3"]);
  });

  it("treats repeated source events as one independent observation", () => {
    const experiences = [
      collectExperience({ sourceEventId: "event-shared" }, 1),
      collectExperience({ sourceEventId: "event-shared" }, 2),
      collectExperience({ sourceEventId: "event-shared" }, 3),
    ];

    const formed = formKnowledgeFromExperiences(experiences, { now: NOW });
    expect(formed.ok).toBe(true);
    if (formed.ok) expect(formed.data).toEqual([]);
  });

  it("rejects conflicting provenance for the same source event", () => {
    const trusted = collectExperience({ sourceEventId: "event-shared" }, 1);
    const simulated = collectExperience(
      {
        sourceEventId: "event-shared",
        experienceId: "exp-sim",
        executionMode: "simulated",
      },
      2
    );

    const conflicts = detectEvidenceConflicts([trusted, simulated]);
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0].key).toBe("event-shared");

    const formed = formKnowledgeFromExperiences([trusted, simulated], { now: NOW });
    expect(formed.ok).toBe(false);
    if (!formed.ok) expect(formed.error.code).toBe("CONFLICT");
  });

  it("rejects malformed experience input and oversized batches", () => {
    const malformed = formKnowledgeFromExperiences(
      [{ experienceId: "bad" } as unknown as ExperienceRecord],
      { now: NOW }
    );
    expect(malformed.ok).toBe(false);
    if (!malformed.ok) expect(malformed.error.code).toBe("VALIDATION_FAILED");

    const tooLarge = Array.from(
      { length: 10_001 },
      () => ({}) as ExperienceRecord
    );
    const oversized = formKnowledgeFromExperiences(tooLarge, { now: NOW });
    expect(oversized.ok).toBe(false);
    if (!oversized.ok) expect(oversized.error.code).toBe("LIMIT_EXCEEDED");
  });
});

describe("M12.4 hierarchy and promotion", () => {
  it("allows only one hierarchy edge at a time", () => {
    const observation = formObservation();
    const skipped = promoteKnowledge(observation, "HYPOTHESIS");
    expect(skipped.ok).toBe(false);
    if (!skipped.ok) expect(skipped.error.code).toBe("CONFLICT");

    const lesson = promoteKnowledge(observation, "LESSON");
    expect(lesson.ok).toBe(true);
    if (!lesson.ok) return;
    expect(lesson.data.type).toBe("LESSON");
    expect(lesson.data.contentHash).not.toBe(observation.contentHash);

    const hypothesis = promoteKnowledge(lesson.data, "HYPOTHESIS");
    expect(hypothesis.ok).toBe(true);
    if (hypothesis.ok) expect(hypothesis.data.type).toBe("HYPOTHESIS");
  });

  it("validates knowledge only with resolver-proven independent production experiences", () => {
    const experiences = makeExperiences();
    const validated = promoteToValidated(
      formObservation(experiences),
      makeResolver(experiences)
    );
    expect(validated.type).toBe("VALIDATED_KNOWLEDGE");
    expect(validated.validationStatus).toBe("VALIDATED");
    expect(isKnowledgeUsable(validated, NOW)).toBe(true);

    const observation = formObservation(experiences);
    const lesson = promoteKnowledge(observation, "LESSON");
    expect(lesson.ok).toBe(true);
    if (!lesson.ok) return;
    const hypothesis = promoteKnowledge(lesson.data, "HYPOTHESIS");
    expect(hypothesis.ok).toBe(true);
    if (!hypothesis.ok) return;
    const missing = promoteKnowledge(hypothesis.data, "VALIDATED_KNOWLEDGE");
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.error.code).toBe("VALIDATION_FAILED");
  });

  it("rejects validation when a supporting experience is simulated", () => {
    const experiences = makeExperiences();
    const observation = formObservation(experiences);
    const resolver = makeResolver([
      experiences[0],
      experiences[1],
      collectExperience(
        {
          sourceEventId: "event-sim-2",
          experienceId: "exp-3",
          executionMode: "simulated",
        },
        3
      ),
    ]);

    const lesson = promoteKnowledge(observation, "LESSON");
    expect(lesson.ok).toBe(true);
    if (!lesson.ok) return;
    const hypothesis = promoteKnowledge(lesson.data, "HYPOTHESIS");
    expect(hypothesis.ok).toBe(true);
    if (!hypothesis.ok) return;
    const validated = promoteKnowledge(hypothesis.data, "VALIDATED_KNOWLEDGE", {
      resolveExperience: resolver,
    });
    expect(validated.ok).toBe(false);
    if (!validated.ok) expect(validated.error.code).toBe("VALIDATION_FAILED");
  });

  it("rejects a resolver that cannot find a supporting experience", () => {
    const observation = formObservation();
    const lesson = promoteKnowledge(observation, "LESSON");
    const hypothesis = lesson.ok ? promoteKnowledge(lesson.data, "HYPOTHESIS") : lesson;
    expect(hypothesis.ok).toBe(true);
    if (!hypothesis.ok) return;
    const validated = promoteKnowledge(hypothesis.data, "VALIDATED_KNOWLEDGE", {
      resolveExperience: () => undefined,
    });
    expect(validated.ok).toBe(false);
  });
});

describe("M12.4 staleness, supersession and recall", () => {
  it("marks stale knowledge without deleting it and excludes it from usable recall", () => {
    const experiences = makeExperiences();
    const resolver = makeResolver(experiences);
    const validationStore = createInMemoryKnowledgeStore({ resolveExperience: resolver });
    const observation = formObservation(experiences);
    expect(validationStore.save(observation).ok).toBe(true);

    const validated = promoteToValidated(observation, resolver);
    expect(validationStore.upsert(validated).ok).toBe(true);

    const stale = markKnowledgeStale(validationStore, validated.knowledgeId, {
      resolveExperience: resolver,
    });
    expect(stale.ok).toBe(true);
    if (!stale.ok) return;
    expect(stale.data.type).toBe("STALE");
    expect(validationStore.count()).toBe(1);
    expect(validationStore.get(validated.knowledgeId)?.type).toBe("STALE");
    expect(recallKnowledge(validationStore, { usableOnly: true, now: NOW })).toEqual([]);

    const cannotRevive = promoteKnowledge(stale.data, "LESSON");
    expect(cannotRevive.ok).toBe(false);
  });

  it("detects expiry and age-based staleness", () => {
    const record = formObservation();
    expect(isKnowledgeStale(record, NOW)).toBe(false);
    const afterExpiry = new Date(Date.parse(record.validUntil as string) + 1).toISOString();
    expect(isKnowledgeStale(record, afterExpiry)).toBe(true);

    const oldNow = new Date(
      Date.parse(record.createdAt) + 7_776_000_000 + 1
    ).toISOString();
    expect(isKnowledgeStale({ ...record, validUntil: undefined }, oldNow)).toBe(true);
  });

  it("supersedes a validated claim with a usable same-applicability replacement", () => {
    const experiences = makeExperiences();
    const resolver = makeResolver(experiences);
    const store = createInMemoryKnowledgeStore({ resolveExperience: resolver });
    const observation = formObservation(experiences);

    const first = promoteToValidated(
      cloneObservation(observation, "first", "Claim A"),
      resolver
    );
    const second = promoteToValidated(
      cloneObservation(observation, "second", "Claim B"),
      resolver
    );
    expect(store.save(first).ok).toBe(true);
    expect(store.save(second).ok).toBe(true);

    const superseded = supersedeKnowledge(store, first.knowledgeId, second.knowledgeId, {
      resolveExperience: resolver,
      now: NOW,
    });
    expect(superseded.ok).toBe(true);
    if (!superseded.ok) return;
    expect(superseded.data.type).toBe("SUPERSEDED");
    expect(store.count()).toBe(2);
    expect(store.get(first.knowledgeId)?.type).toBe("SUPERSEDED");

    const usable = recallKnowledge(store, { usableOnly: true, now: NOW });
    expect(usable.map((record) => record.knowledgeId)).toEqual([second.knowledgeId]);

    const missing = supersedeKnowledge(store, first.knowledgeId, "missing", { now: NOW });
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.error.code).toBe("NOT_FOUND");

    const NOT_USABLE = store.get(observation.knowledgeId);
    expect(NOT_USABLE).toBeUndefined();
  });

  it("rejects self-supersession and non-usable replacements", () => {
    const experiences = makeExperiences();
    const resolver = makeResolver(experiences);
    const store = createInMemoryKnowledgeStore({ resolveExperience: resolver });
    const observation = formObservation(experiences);
    const validated = promoteToValidated(
      cloneObservation(observation, "valid", "Claim A"),
      resolver
    );
    expect(store.save(observation).ok).toBe(true);
    expect(store.save(validated).ok).toBe(true);

    const self = supersedeKnowledge(store, validated.knowledgeId, validated.knowledgeId, {
      now: NOW,
    });
    expect(self.ok).toBe(false);
    if (!self.ok) expect(self.error.code).toBe("CONFLICT");

    const nonUsable = supersedeKnowledge(
      store,
      validated.knowledgeId,
      observation.knowledgeId,
      { now: NOW }
    );
    expect(nonUsable.ok).toBe(false);
    if (!nonUsable.ok) expect(nonUsable.error.code).toBe("CONFLICT");
  });

  it("recalls knowledge deterministically with filters and bounds", () => {
    const experiences = makeExperiences();
    const resolver = makeResolver(experiences);
    const store = createInMemoryKnowledgeStore({ resolveExperience: resolver });
    const observation = formObservation(experiences);
    const validated = promoteToValidated(
      cloneObservation(observation, "valid", "Validated claim"),
      resolver
    );
    expect(store.save(observation).ok).toBe(true);
    expect(store.save(validated).ok).toBe(true);

    expect(recallKnowledge(store).map((record) => record.knowledgeId).sort()).toEqual(
      [observation.knowledgeId, validated.knowledgeId].sort()
    );
    expect(
      recallKnowledge(store, { types: ["VALIDATED_KNOWLEDGE"], now: NOW }).map(
        (record) => record.knowledgeId
      )
    ).toEqual([validated.knowledgeId]);
    expect(recallKnowledge(store, { text: "validated claim" })).toHaveLength(1);
    expect(recallKnowledge(store, { text: "no-such-text" })).toEqual([]);
    expect(recallKnowledge(store, { limit: 1 })).toHaveLength(1);
  });

  it("replaces records on upsert without growing the store", () => {
    const store = createInMemoryKnowledgeStore();
    const observation = formObservation();
    expect(store.save(observation).ok).toBe(true);
    const lesson = promoteKnowledge(observation, "LESSON");
    expect(lesson.ok).toBe(true);
    if (!lesson.ok) return;
    expect(store.upsert(lesson.data).ok).toBe(true);
    expect(store.count()).toBe(1);
    expect(store.get(observation.knowledgeId)?.type).toBe("LESSON");
  });
});

describe("M12.4 M5 memory persistence", () => {
  it("persists bounded validated knowledge with production provenance", () => {
    const experiences = makeExperiences();
    const validated = promoteToValidated(formObservation(experiences), makeResolver(experiences));

    let request: {
      sources: Array<{ text: string; tags: string[] }>;
    } | undefined;
    let contextProvenance = "";
    const facadeResult = {
      saved: 1,
      stats: {
        sources: 1,
        acceptedSources: 1,
        chunks: 1,
        deduplicated: 0,
        totalChars: validated.claim.length,
      },
      rejected: [],
      candidates: [
        {
          reference: { id: "memory-1" },
          sourceRef: "src",
          contentHash: "1".repeat(64),
          chunkIndex: 0,
        },
      ],
    } as unknown as FacadeIngestResult;
    const facade = {
      ingest: (
        input: { sources: Array<{ text: string; tags: string[] }> },
        context?: { provenance?: string }
      ) => {
        request = input;
        contextProvenance = context?.provenance ?? "";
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

    const persisted = persistKnowledgeToMemory(facade, validated);
    expect(persisted.ok).toBe(true);
    if (!persisted.ok) return;
    expect(persisted.data.saved).toBe(1);
    expect(persisted.data.memoryIds).toEqual(["memory-1"]);
    expect(request?.sources[0].text).toContain(validated.claim);
    expect(request?.sources[0].text).toContain(validated.applicability);
    expect(request?.sources[0].tags).toContain("knowledge");
    expect(request?.sources[0].tags).toContain("VALIDATED");
    expect(contextProvenance).toBe("production");
  });

  it("marks unvalidated knowledge as simulated memory provenance", () => {
    const observation = formObservation();
    let contextProvenance = "";
    const facade = {
      ingest: (
        _input: unknown,
        context?: { provenance?: string }
      ) => {
        contextProvenance = context?.provenance ?? "";
        return {
          ok: true,
          data: {
            saved: 1,
            stats: { sources: 1, acceptedSources: 1, chunks: 1, deduplicated: 0, totalChars: 1 },
            rejected: [],
            candidates: [{ reference: { id: "memory-1" }, sourceRef: "s", contentHash: "1".repeat(64), chunkIndex: 0 }],
          },
          audit: { operationId: "op-1", operation: "ingest", requestedAt: NOW, success: true },
        } as unknown as MemoryApiResult<FacadeIngestResult>;
      },
    } as unknown as MemoryFacade;

    const persisted = persistKnowledgeToMemory(facade, observation);
    expect(persisted.ok).toBe(true);
    expect(contextProvenance).toBe("simulated");
  });

  it("fails closed when the facade rejects, throws or persists nothing", () => {
    const experiences = makeExperiences();
    const validated = promoteToValidated(
      formObservation(experiences),
      makeResolver(experiences)
    );

    const rejected = makeFakeFacade(() => ({
      ok: false,
      error: { code: "OPERATION_FAILED", message: "down", operationId: "op-1" },
      audit: { operationId: "op-1", operation: "ingest", requestedAt: NOW, success: false },
    }));
    const rejectedResult = persistKnowledgeToMemory(rejected, validated);
    expect(rejectedResult.ok).toBe(false);
    if (!rejectedResult.ok) expect(rejectedResult.error.code).toBe("OPERATION_FAILED");

    const throwing = {
      ingest: () => {
        throw new Error("boom");
      },
    } as unknown as MemoryFacade;
    expect(persistKnowledgeToMemory(throwing, validated).ok).toBe(false);

    const nothing = makeFakeFacade(() => ({
      ok: true,
      data: {
        saved: 0,
        stats: { sources: 1, acceptedSources: 0, chunks: 0, deduplicated: 1, totalChars: 0 },
        rejected: [],
        candidates: [],
      },
      audit: { operationId: "op-1", operation: "ingest", requestedAt: NOW, success: true },
    } as unknown as MemoryApiResult<FacadeIngestResult>));
    expect(persistKnowledgeToMemory(nothing, validated).ok).toBe(false);
  });

  it("rejects malformed records before touching the facade", () => {
    let called = false;
    const facade = {
      ingest: () => {
        called = true;
        throw new Error("should not be called");
      },
    } as unknown as MemoryFacade;
    const result = persistKnowledgeToMemory(facade, {} as KnowledgeRecord);
    expect(result.ok).toBe(false);
    expect(called).toBe(false);
  });
});
