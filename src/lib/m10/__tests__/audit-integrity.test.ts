/**
 * M10 audit layer — hash-chain integrity, canonical value domain,
 * retention/anchor semantics, and honest export verification.
 *
 * Public reads return defensive copies, so tampering is simulated through an
 * explicit test-only mutation seam. The seam is installed only when
 * NODE_ENV === "test"; production layers expose no mutation API.
 *
 * The entry schema stores no per-entry `previousHash`, so "removed or
 * reordered entry" is exercised as a broken-chain-link simulation: the
 * stored `integrityHash` of a middle entry is overwritten with its
 * predecessor's hash, which is exactly what a removal/reorder does to the
 * successor's recomputation. Detection is asserted via recomputation.
 */

import {
  AuditCanonicalizationError,
  createM10AuditLayer,
  MAX_CANONICAL_DEPTH,
} from "@/lib/m10/audit";
import type { M10AuditLayer } from "@/lib/m10/audit";
import type { M10AuditEntry } from "@/lib/m10/types";
import { M10_LIMITS } from "@/lib/m10/types";

type RecordableEntry = Omit<M10AuditEntry, "eventId" | "timestamp" | "integrityHash">;

const TEST_MUTATION_SEAM = Symbol.for("kaniyan.m10.audit.testMutationSeam");
type MutationSeam = (mutator: (stored: M10AuditEntry[]) => void) => void;

function mutateStored(
  audit: M10AuditLayer,
  mutator: (stored: M10AuditEntry[]) => void
): void {
  const seam = (audit as unknown as { [key: symbol]: unknown })[TEST_MUTATION_SEAM];
  if (typeof seam !== "function") {
    throw new Error("test mutation seam is unavailable");
  }
  (seam as MutationSeam)(mutator);
}

function entry(overrides: Partial<RecordableEntry> = {}): RecordableEntry {
  return {
    eventType: "STATE_TRANSITION",
    actor: "test",
    objectiveId: "obj-1",
    taskId: "task-1",
    evidenceRefs: [],
    decision: { action: "act", rationale: "because", confidence: 1 },
    authorization: { type: "NONE" },
    result: { outcome: "SUCCESS", details: "ok" },
    correlationId: "m10:run-1",
    ...overrides,
  };
}

/** Captures the code of a thrown AuditCanonicalizationError. */
function rejectionCode(fn: () => unknown): string {
  try {
    fn();
  } catch (error) {
    if (error instanceof AuditCanonicalizationError) return error.code;
    throw error;
  }
  throw new Error("expected the call to throw");
}

describe("M10 audit layer — chain integrity", () => {
  it("verifies an empty log (nothing to contradict)", () => {
    const audit = createM10AuditLayer();
    expect(audit.verifyChain()).toBe(true);
    expect(audit.getEvents()).toHaveLength(0);
    expect(audit.verifyIntegrity("missing")).toBe(false);
    const anchor = audit.getChainAnchor();
    expect(anchor.anchored).toBe(false);
    expect(anchor.evictedCount).toBe(0);
    expect(anchor.anchorHash).toBe("0".repeat(64));
  });

  it("verifies after ordinary appends", () => {
    const audit = createM10AuditLayer();
    for (let i = 0; i < 5; i++) {
      audit.record(entry());
    }
    expect(audit.getEvents()).toHaveLength(5);
    expect(audit.verifyChain()).toBe(true);
    const first = audit.getEvents()[0];
    expect(audit.verifyIntegrity(first.eventId)).toBe(true);
    expect(audit.getChainAnchor().anchored).toBe(false);
  });

  it("detects a tampered entry", () => {
    const audit = createM10AuditLayer();
    for (let i = 0; i < 5; i++) audit.record(entry());
    const middle = audit.getEvents()[2];
    mutateStored(audit, (events) => {
      events[2].decision = { action: "tampered", rationale: "x", confidence: 0 };
    });
    expect(audit.verifyChain()).toBe(false);
    expect(audit.verifyIntegrity(middle.eventId)).toBe(false);
  });

  it("detects tampering in nested objects and arrays", () => {
    const audit = createM10AuditLayer();
    for (let i = 0; i < 3; i++) audit.record(entry());
    mutateStored(audit, (events) => {
      events[1].result = { outcome: "SUCCESS", details: "ok", metrics: { latency: 1 } };
    });
    expect(audit.verifyChain()).toBe(false);

    const nested = createM10AuditLayer();
    nested.record(entry({ result: { outcome: "SUCCESS", details: "ok", metrics: { latency: 1 } } }));
    mutateStored(nested, (events) => {
      (events[0].result.metrics as Record<string, number>).latency = 2;
    });
    expect(nested.verifyChain()).toBe(false);
  });

  it("detects tampering inside a nested array element", () => {
    const audit = createM10AuditLayer();
    audit.record(
      entry({
        evidenceRefs: [
          {
            refId: "ev-1",
            type: "LOG",
            location: "run:1",
            timestamp: new Date().toISOString(),
            integrityHash: "abc",
          },
        ],
      })
    );
    expect(audit.verifyChain()).toBe(true);
    mutateStored(audit, (events) => {
      events[0].evidenceRefs[0].location = "run:evil";
    });
    expect(audit.verifyChain()).toBe(false);
  });

  it("detects a removed or reordered entry via a broken chain link", () => {
    const audit = createM10AuditLayer();
    for (let i = 0; i < 5; i++) audit.record(entry());
    mutateStored(audit, (events) => {
      events[2].integrityHash = events[1].integrityHash;
    });
    expect(audit.verifyChain()).toBe(false);
  });

  it("detects a tampered anchor state by mutating a retained link", () => {
    const audit = createM10AuditLayer();
    for (let i = 0; i < 3; i++) audit.record(entry());
    mutateStored(audit, (events) => {
      events[0].integrityHash = "deadbeef";
    });
    expect(audit.verifyChain()).toBe(false);
  });

  it("covers generated eventId and timestamp in the digest", () => {
    const eventIdAudit = createM10AuditLayer();
    const first = eventIdAudit.record(entry());
    mutateStored(eventIdAudit, (events) => {
      events[0].eventId = `${first.eventId}-tampered`;
    });
    expect(eventIdAudit.verifyChain()).toBe(false);

    const timestampAudit = createM10AuditLayer();
    timestampAudit.record(entry());
    mutateStored(timestampAudit, (events) => {
      events[0].timestamp = "1999-01-01T00:00:00.000Z";
    });
    expect(timestampAudit.verifyChain()).toBe(false);
  });
});

describe("M10 audit layer — canonical value domain", () => {
  it("hashes identically regardless of key insertion order", () => {
    // eventId and timestamp are part of the digest, so freeze their sources
    // to isolate the property-ordering behaviour under test.
    jest.useFakeTimers();
    jest.setSystemTime(new Date("2026-01-01T00:00:00.000Z"));
    const randomSpy = jest.spyOn(Math, "random").mockReturnValue(0.5);
    try {
      const a = createM10AuditLayer();
      const b = createM10AuditLayer();
      const first = a.record({
        correlationId: "m10:run-1",
        actor: "test",
        objectiveId: "obj-1",
        taskId: "task-1",
        eventType: "STATE_TRANSITION",
        evidenceRefs: [],
        decision: { action: "act", rationale: "because", confidence: 1 },
        authorization: { type: "NONE" },
        result: { outcome: "SUCCESS", details: "ok" },
      });
      const second = b.record({
        taskId: "task-1",
        objectiveId: "obj-1",
        actor: "test",
        correlationId: "m10:run-1",
        result: { details: "ok", outcome: "SUCCESS" },
        authorization: { type: "NONE" },
        decision: { confidence: 1, rationale: "because", action: "act" },
        evidenceRefs: [],
        eventType: "STATE_TRANSITION",
      });
      // Both entries are first in their chain (genesis predecessor) and have
      // identical generated metadata, so the digests must match.
      expect(first.integrityHash).toBe(second.integrityHash);
      expect(a.verifyChain()).toBe(true);
      expect(b.verifyChain()).toBe(true);
    } finally {
      randomSpy.mockRestore();
      jest.useRealTimers();
    }
  });

  it("keeps verifying after stored object keys are reordered", () => {
    const audit = createM10AuditLayer();
    audit.record(entry());
    expect(audit.verifyChain()).toBe(true);
    const stored = audit.getEvents()[0];
    const reordered: M10AuditEntry = {
      correlationId: stored.correlationId,
      result: stored.result,
      authorization: stored.authorization,
      decision: stored.decision,
      evidenceRefs: stored.evidenceRefs,
      taskId: stored.taskId,
      objectiveId: stored.objectiveId,
      actor: stored.actor,
      eventType: stored.eventType,
      timestamp: stored.timestamp,
      eventId: stored.eventId,
      integrityHash: stored.integrityHash,
    };
    // Replace the stored entry with a copy whose keys were inserted in a
    // different order. Key order must not affect verification.
    mutateStored(audit, (events) => {
      events[0] = reordered;
    });
    expect(audit.verifyChain()).toBe(true);
  });

  it("gives distinct digests to distinct supported values", () => {
    const variants: RecordableEntry[] = [
      entry({ correlationId: "m10:a" }),
      entry({ correlationId: "m10:b" }),
    ];
    const zero = createM10AuditLayer().record(
      entry({ result: { outcome: "SUCCESS", details: "0" } })
    ).integrityHash;
    const emptyString = createM10AuditLayer().record(
      entry({ result: { outcome: "SUCCESS", details: "" } })
    ).integrityHash;
    const falsy = createM10AuditLayer().record(
      entry({ result: { outcome: "SUCCESS", details: "false" } })
    ).integrityHash;
    const digests = new Set([zero, emptyString, falsy]);
    expect(digests.size).toBe(3);
    const a = createM10AuditLayer().record(variants[0]).integrityHash;
    const b = createM10AuditLayer().record(variants[1]).integrityHash;
    expect(a).not.toBe(b);
  });

  it("rejects values outside the documented domain without appending them", () => {
    const audit = createM10AuditLayer();
    const rejections: Array<[unknown, string]> = [
      [{ ...entry(), extra: undefined }, "UNDEFINED_VALUE"],
      [{ ...entry(), extra: NaN }, "NON_FINITE_NUMBER"],
      [{ ...entry(), extra: Infinity }, "NON_FINITE_NUMBER"],
      [{ ...entry(), extra: -Infinity }, "NON_FINITE_NUMBER"],
      [{ ...entry(), extra: -0 }, "NEGATIVE_ZERO"],
      [{ ...entry(), extra: BigInt(1) }, "UNSUPPORTED_TYPE"],
      [
        { ...entry(), result: { outcome: "SUCCESS", details: "ok", metrics: { big: BigInt(1) } } },
        "UNSUPPORTED_TYPE",
      ],
      [{ ...entry(), extra: () => 1 }, "UNSUPPORTED_TYPE"],
      [{ ...entry(), extra: Symbol("s") }, "UNSUPPORTED_TYPE"],
      [{ ...entry(), extra: new Date() }, "UNSUPPORTED_TYPE"],
      [{ ...entry(), extra: new Map() }, "UNSUPPORTED_TYPE"],
      [{ ...entry(), extra: new Set() }, "UNSUPPORTED_TYPE"],
    ];
    for (const [bad, expectedCode] of rejections) {
      expect(rejectionCode(() => audit.record(bad as RecordableEntry))).toBe(expectedCode);
      expect(audit.getEvents()).toHaveLength(0);
    }
  });

  it("rejects symbol-keyed and non-enumerable properties", () => {
    const audit = createM10AuditLayer();
    const withSymbol = { ...entry() } as Record<PropertyKey, unknown>;
    withSymbol[Symbol("hidden")] = "value";
    expect(rejectionCode(() => audit.record(withSymbol as RecordableEntry))).toBe(
      "UNSUPPORTED_TYPE"
    );

    const withHidden = {} as Record<string, unknown>;
    Object.defineProperty(withHidden, "secret", {
      value: "x",
      enumerable: false,
    });
    Object.assign(withHidden, entry());
    expect(rejectionCode(() => audit.record(withHidden as RecordableEntry))).toBe(
      "UNSUPPORTED_TYPE"
    );
    expect(audit.getEvents()).toHaveLength(0);
  });

  it("rejects accessor properties instead of reading them", () => {
    const audit = createM10AuditLayer();
    const withGetter = { ...entry() } as Record<string, unknown>;
    Object.defineProperty(withGetter, "extra", {
      enumerable: true,
      get: () => "value",
    });
    expect(rejectionCode(() => audit.record(withGetter as RecordableEntry))).toBe(
      "ACCESSOR_PROPERTY"
    );
    expect(audit.getEvents()).toHaveLength(0);
  });

  it("rejects sparse arrays and arrays with extra own properties", () => {
    const audit = createM10AuditLayer();

    const sparse = new Array(2) as unknown[];
    expect(
      rejectionCode(() =>
        audit.record({ ...entry(), evidenceRefs: sparse } as unknown as RecordableEntry)
      )
    ).toBe("SPARSE_ARRAY");

    const extra: unknown[] = [];
    (extra as unknown as Record<string, unknown>).extra = "value";
    expect(
      rejectionCode(() =>
        audit.record({ ...entry(), evidenceRefs: extra } as unknown as RecordableEntry)
      )
    ).toBe("UNSUPPORTED_TYPE");

    expect(audit.getEvents()).toHaveLength(0);
  });

  it("rejects circular references", () => {
    const audit = createM10AuditLayer();
    const circular: Record<string, unknown> = { ...entry() };
    circular.self = circular;
    expect(rejectionCode(() => audit.record(circular as RecordableEntry))).toBe(
      "CIRCULAR_REFERENCE"
    );

    const nestedCircular = entry({
      result: { outcome: "SUCCESS", details: "ok", metrics: {} },
    }) as unknown as Record<string, unknown>;
    (nestedCircular.result as Record<string, unknown>).metrics = { back: nestedCircular };
    expect(
      rejectionCode(() => audit.record(nestedCircular as unknown as RecordableEntry))
    ).toBe("CIRCULAR_REFERENCE");
    expect(audit.getEvents()).toHaveLength(0);
  });

  it("rejects excessively deep structures", () => {
    const audit = createM10AuditLayer();
    let deep: Record<string, unknown> = { leaf: true };
    for (let i = 0; i < MAX_CANONICAL_DEPTH + 5; i++) {
      deep = { nested: deep };
    }
    expect(rejectionCode(() => audit.record(deep as unknown as RecordableEntry))).toBe(
      "MAX_DEPTH_EXCEEDED"
    );
    expect(audit.getEvents()).toHaveLength(0);
  });

  it("accepts structures exactly at the depth limit", () => {
    const audit = createM10AuditLayer();
    // entry=0, result=1, metrics=2, then nested objects up to depth 32.
    // The deepest wrapper sits at depth 31 so its leaf value is at depth 32.
    let deep: Record<string, unknown> = { leaf: true };
    for (let i = 0; i < MAX_CANONICAL_DEPTH - 3; i++) {
      deep = { nested: deep };
    }
    expect(() =>
      audit.record({
        ...entry(),
        result: {
          outcome: "SUCCESS",
          details: "ok",
          metrics: deep as unknown as Record<string, number>,
        },
      })
    ).not.toThrow();
    expect(audit.verifyChain()).toBe(true);
  });
});

describe("M10 audit layer — verification failure behavior", () => {
  it("returns false instead of throwing when stored data is malformed", () => {
    const audit = createM10AuditLayer();
    for (let i = 0; i < 3; i++) audit.record(entry());
    expect(audit.verifyChain()).toBe(true);
    const eventId = audit.getEvents()[1].eventId;
    // Corrupt stored content into an unrepresentable value.
    mutateStored(audit, (events) => {
      (events[1] as unknown as Record<string, unknown>).result = { bad: BigInt(7) };
    });
    expect(() => audit.verifyChain()).not.toThrow();
    expect(audit.verifyChain()).toBe(false);
    expect(() => audit.verifyIntegrity(eventId)).not.toThrow();
    expect(audit.verifyIntegrity(eventId)).toBe(false);
  });

  it("does not append invalid records and keeps prior entries verifiable", () => {
    const audit = createM10AuditLayer();
    audit.record(entry());
    const good = audit.getEvents().length;
    expect(rejectionCode(() => audit.record({ ...entry(), extra: NaN } as unknown as RecordableEntry))).toBe(
      "NON_FINITE_NUMBER"
    );
    expect(rejectionCode(() => audit.record({ ...entry(), extra: BigInt(1) } as unknown as RecordableEntry))).toBe(
      "UNSUPPORTED_TYPE"
    );
    // A failed record is never represented as a successful record.
    expect(audit.getEvents()).toHaveLength(good);
    expect(audit.verifyChain()).toBe(true);
  });

  it("stores content detached from the caller's object graph", () => {
    const audit = createM10AuditLayer();
    const decision = { action: "act", rationale: "because", confidence: 1 };
    audit.record(entry({ decision }));
    // Caller mutates its own reference after recording.
    decision.action = "mutated-after-record";
    expect(audit.verifyChain()).toBe(true);
    expect(audit.getEvents()[0].decision.action).toBe("act");
  });

  it("returns defensive copies from record, getEvents, and getEvent", () => {
    const audit = createM10AuditLayer();
    const recorded = audit.record(entry());
    recorded.decision.action = "mutated-record-return";
    expect(() => {
      audit.getEvents()[0].decision.action = "mutated-getEvents";
      audit.getEvent(recorded.eventId)!.decision.action = "mutated-getEvent";
    }).not.toThrow();

    expect(audit.verifyChain()).toBe(true);
    expect(audit.getEvent(recorded.eventId)?.decision.action).toBe("act");
  });

  it("ignores caller-supplied eventId, timestamp, and integrityHash", () => {
    const audit = createM10AuditLayer();
    const hostile = {
      ...entry(),
      eventId: "attacker-event-id",
      timestamp: "1999-01-01T00:00:00.000Z",
      integrityHash: "attacker-hash",
    } as unknown as RecordableEntry;
    const recorded = audit.record(hostile);
    expect(recorded.eventId).not.toBe("attacker-event-id");
    expect(recorded.timestamp).not.toBe("1999-01-01T00:00:00.000Z");
    expect(recorded.integrityHash).not.toBe("attacker-hash");
    expect(audit.getEvents()).toHaveLength(1);
    expect(audit.getEvents()[0].eventId).toBe(recorded.eventId);
    expect(audit.getEvents()[0].integrityHash).toBe(recorded.integrityHash);
    expect(audit.verifyChain()).toBe(true);
  });
});

describe("M10 audit layer — retention and anchor semantics", () => {
  it(
    "stays bounded and verifies after exceeding MAX_AUDIT_RECORDS (no throw)",
    () => {
      const limit = M10_LIMITS.MAX_AUDIT_RECORDS;
      const audit = createM10AuditLayer();
      // Capture the entry that will be evicted so the anchor can be
      // asserted exactly, not just by flag.
      const first = audit.record(entry());
      for (let i = 1; i <= limit; i++) {
        expect(() => audit.record(entry())).not.toThrow();
      }
      const events = audit.getEvents();
      expect(events).toHaveLength(limit); // bounded retention preserved
      const anchor = audit.getChainAnchor();
      expect(anchor.anchored).toBe(true);
      expect(anchor.evictedCount).toBe(1);
      // The anchor must be exactly the evicted entry's hash.
      expect(anchor.anchorHash).toBe(first.integrityHash);
      expect(audit.verifyChain()).toBe(true);
    },
    120000
  );

  it(
    "keeps verifying across multiple evictions with the exact final anchor",
    () => {
      const limit = M10_LIMITS.MAX_AUDIT_RECORDS;
      const audit = createM10AuditLayer();
      const early = [
        audit.record(entry()),
        audit.record(entry()),
        audit.record(entry()),
      ];
      for (let i = 3; i < limit + 3; i++) audit.record(entry());
      expect(audit.getEvents()).toHaveLength(limit);
      const anchor = audit.getChainAnchor();
      expect(anchor.anchored).toBe(true);
      expect(anchor.evictedCount).toBe(3);
      // Eviction is oldest-first, so the anchor is the third entry's hash.
      expect(anchor.anchorHash).toBe(early[2].integrityHash);
      expect(audit.verifyChain()).toBe(true);
    },
    120000
  );

  it(
    "does not claim evicted history is proven after eviction",
    () => {
      const limit = M10_LIMITS.MAX_AUDIT_RECORDS;
      const audit = createM10AuditLayer();
      for (let i = 0; i <= limit; i++) audit.record(entry());
      expect(audit.verifyChain()).toBe(true);
      expect(audit.getChainAnchor().anchored).toBe(true);
      expect(audit.getChainAnchor().evictedCount).toBe(1);
      const exported = JSON.parse(audit.exportAudit()) as Array<{
        chainAnchored: boolean;
        evictedCount: number;
      }>;
      expect(exported).toHaveLength(limit);
      expect(exported.every((e) => e.chainAnchored === true)).toBe(true);
      expect(exported.every((e) => e.evictedCount === 1)).toBe(true);
    },
    120000
  );

  it(
    "still detects tampering within the retained segment after eviction",
    () => {
      const limit = M10_LIMITS.MAX_AUDIT_RECORDS;
      const audit = createM10AuditLayer();
      for (let i = 0; i <= limit; i++) audit.record(entry());
      expect(audit.verifyChain()).toBe(true);
      mutateStored(audit, (events) => {
        events[0].decision = { action: "tampered", rationale: "x", confidence: 0 };
      });
      expect(audit.verifyChain()).toBe(false);
    },
    120000
  );
});

describe("M10 audit layer — export verification honesty", () => {
  it("reports verified=true only after a successful verification", () => {
    const audit = createM10AuditLayer();
    for (let i = 0; i < 3; i++) audit.record(entry());
    const exported = JSON.parse(audit.exportAudit()) as Array<{
      verified: boolean;
      chainAnchored: boolean;
    }>;
    expect(exported).toHaveLength(3);
    expect(exported.every((e) => e.verified === true)).toBe(true);
    expect(exported.every((e) => e.chainAnchored === false)).toBe(true);
  });

  it("reports verified=false when the chain is tampered", () => {
    const audit = createM10AuditLayer();
    for (let i = 0; i < 3; i++) audit.record(entry());
    mutateStored(audit, (events) => {
      events[1].decision = { action: "tampered", rationale: "x", confidence: 0 };
    });
    expect(audit.verifyChain()).toBe(false);
    const exported = JSON.parse(audit.exportAudit()) as Array<{ verified: boolean }>;
    expect(exported.every((e) => e.verified === false)).toBe(true);
  });

  it("exports an empty JSON array for an empty log", () => {
    const audit = createM10AuditLayer();
    const exported = JSON.parse(audit.exportAudit()) as unknown[];
    expect(Array.isArray(exported)).toBe(true);
    expect(exported).toHaveLength(0);
  });

  it("works when called as a detached method", () => {
    const audit = createM10AuditLayer();
    audit.record(entry());
    const detached = audit.exportAudit;
    expect(() => detached()).not.toThrow();
    const parsed = JSON.parse(detached()) as Array<{ verified: boolean }>;
    expect(parsed).toHaveLength(1);
    expect(parsed[0].verified).toBe(true);
  });

  it("keeps detached export honest for a tampered chain", () => {
    const audit = createM10AuditLayer();
    audit.record(entry());
    audit.record(entry());
    mutateStored(audit, (events) => {
      events[0].result.details = "tampered";
    });
    const detached = audit.exportAudit;
    const parsed = JSON.parse(detached()) as Array<{ verified: boolean }>;
    expect(parsed).toHaveLength(2);
    expect(parsed.every((e) => e.verified === false)).toBe(true);
  });

  it("keeps the exported array shape backward-compatible", () => {
    const audit = createM10AuditLayer();
    audit.record(entry());
    const parsed = JSON.parse(audit.exportAudit()) as unknown[];
    expect(Array.isArray(parsed)).toBe(true);
    const element = parsed[0] as Record<string, unknown>;
    for (const field of [
      "eventId",
      "eventType",
      "timestamp",
      "actor",
      "decision",
      "result",
      "correlationId",
      "integrityHash",
      "verified",
    ]) {
      expect(element).toHaveProperty(field);
    }
  });
});

describe("M10 audit layer — public API compatibility", () => {
  it("exposes the documented method surface", () => {
    const audit = createM10AuditLayer();
    for (const method of [
      "record",
      "getEvents",
      "getEvent",
      "verifyIntegrity",
      "verifyChain",
      "exportAudit",
      "getChainAnchor",
    ]) {
      expect(typeof (audit as unknown as Record<string, unknown>)[method]).toBe("function");
    }
  });

  it("keeps filtering and lookup behaviour", () => {
    const audit = createM10AuditLayer();
    audit.record(entry({ correlationId: "m10:run-a", actor: "alpha" }));
    audit.record(entry({ correlationId: "m10:run-b", actor: "beta" }));
    expect(audit.getEvents({ correlationId: "m10:run-a" })).toHaveLength(1);
    expect(audit.getEvents({ actor: "beta" })).toHaveLength(1);
    expect(audit.getEvents({ eventType: "STATE_TRANSITION" })).toHaveLength(2);
    const some = audit.getEvents()[0];
    expect(audit.getEvent(some.eventId)?.eventId).toBe(some.eventId);
    expect(audit.getEvent("nope")).toBeUndefined();
  });
});
