/**
 * M5.10 – Unified memory facade integration tests.
 * Covers API behavior, boundary validation, delegation to existing M5
 * modules, read-only guarantees, provenance preservation, typed errors,
 * and configured limits. Never weakens existing M5 tests.
 */

import { MEMORY_LIMITS } from "../../limits";
import { constructMemory } from "../../validation";
import { InMemoryMemoryStore } from "../../store/in-memory";
import type { MemoryStore } from "../../store/store";
import type { MemoryReference, MemoryStatus } from "../../types";
import { ingest } from "../../ingestion";
import { recall } from "../../recall";
import { createMemoryFacade } from "../facade";
import type { MemoryFacade } from "../types";

const NOW = "2026-06-01T00:00:00.000Z";

function makeMemory(
  id: string,
  content: string,
  opts: {
    status?: MemoryStatus;
    importance?: "low" | "medium" | "high" | "critical";
    confidence?: "low" | "medium" | "high";
    tags?: string[];
    sourceKind?: "web" | "github" | "text";
  } = {}
): MemoryReference {
  return constructMemory(
    {
      content,
      provenance: { sourceKind: opts.sourceKind ?? "text", ingestedAt: NOW },
      metadata: { scope: "global", tags: opts.tags ?? [], extra: {} },
      confidence: opts.confidence ?? "medium",
      importance: opts.importance ?? "medium",
      status: opts.status ?? "stored",
    },
    { now: NOW, id }
  );
}

function setupStore(memories: MemoryReference[] = []): InMemoryMemoryStore {
  const store = new InMemoryMemoryStore({ capacity: 1000 });
  for (const memory of memories) store.save(memory);
  return store;
}

function snapshot(store: MemoryStore): string {
  return store
    .list()
    .map((m) => `${m.id}|${m.contentHash}|${m.status}|${m.version}`)
    .join(";");
}

function makeFacade(store: MemoryStore): MemoryFacade {
  return createMemoryFacade(store);
}

// ─── RECALL ────────────────────────────────────────────────────────────────

describe("M5.10 – facade recall", () => {
  it("recalls through M5.9 with provenance and audit", () => {
    const store = setupStore([
      makeMemory("m1", "TypeScript generic constraints guide", { tags: ["ts"] }),
      makeMemory("m2", "Unrelated cooking notes"),
    ]);
    const facade = makeFacade(store);
    const result = facade.recall(
      { text: "typescript" },
      { operationId: "op-recall-1", actor: "tester" }
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.totalCandidatesFound).toBe(1);
    expect(result.data.context.items[0].memoryId).toBe("m1");
    expect(result.audit.operation).toBe("recall");
    expect(result.audit.operationId).toBe("op-recall-1");
    expect(result.audit.actor).toBe("tester");
    expect(result.audit.success).toBe(true);
  });

  it("matches direct M5.9 recall (delegation proof)", () => {
    const store = setupStore([
      makeMemory("m1", "TypeScript generic constraints guide"),
      makeMemory("m2", "TypeScript handbook notes"),
    ]);
    const facade = makeFacade(store);
    const viaFacade = facade.recall({ text: "typescript" });
    const direct = recall(store, { text: "typescript" });
    expect(viaFacade.ok).toBe(true);
    expect(direct.ok).toBe(true);
    if (!viaFacade.ok || !direct.ok) return;
    expect(viaFacade.data.totalCandidatesFound).toBe(direct.result.totalCandidatesFound);
    expect(viaFacade.data.totalRecalled).toBe(direct.result.totalRecalled);
  });

  it("applies a valid limit by reusing context assembly", () => {
    const store = setupStore([
      makeMemory("m1", "TypeScript alpha"),
      makeMemory("m2", "TypeScript beta"),
      makeMemory("m3", "TypeScript gamma"),
    ]);
    const facade = makeFacade(store);
    const result = facade.recall({ text: "typescript", limit: 2 });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.totalRecalled).toBe(2);
    expect(result.data.context.items.length).toBe(2);
    expect(result.data.totalCandidatesFound).toBe(3);
  });

  it("rejects empty queries as INVALID_INPUT", () => {
    const facade = makeFacade(setupStore());
    const result = facade.recall({ text: "   " });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("INVALID_INPUT");
    expect(result.audit.success).toBe(false);
    expect(result.audit.errorCode).toBe("INVALID_INPUT");
  });

  it("rejects over-long queries as LIMIT_EXCEEDED", () => {
    const facade = makeFacade(setupStore());
    const result = facade.recall({
      text: "a".repeat(MEMORY_LIMITS.MAX_RECALL_QUERY_LENGTH + 1),
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("LIMIT_EXCEEDED");
  });

  it("rejects unknown filter enums as INVALID_INPUT", () => {
    const facade = makeFacade(setupStore());
    const result = facade.recall({
      text: "hello",
      memoryTypes: ["nonsense" as never],
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("INVALID_INPUT");
  });

  it("rejects over-budget context as LIMIT_EXCEEDED", () => {
    const facade = makeFacade(setupStore());
    const result = facade.recall({
      text: "hello",
      contextBudget: MEMORY_LIMITS.MAX_RECALL_CONTEXT_BUDGET + 1,
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("LIMIT_EXCEEDED");
  });

  it("rejects malformed operation context without mutating", () => {
    const store = setupStore([makeMemory("m1", "hello world")]);
    const before = snapshot(store);
    const facade = makeFacade(store);
    const result = facade.recall({ text: "hello" }, { actor: "" });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("INVALID_INPUT");
    expect(snapshot(store)).toBe(before);
  });

  it("recall is read-only", () => {
    const store = setupStore([
      makeMemory("m1", "TypeScript notes"),
      makeMemory("m2", "More TypeScript notes"),
    ]);
    const before = snapshot(store);
    const facade = makeFacade(store);
    facade.recall({ text: "typescript", limit: 1 });
    facade.recall({ text: "missing-content-xyz" });
    expect(snapshot(store)).toBe(before);
    expect(store.count()).toBe(2);
  });

  it("maps internal failures to OPERATION_FAILED", () => {
    const broken = {
      list: () => {
        throw new Error("boom");
      },
    } as unknown as MemoryStore;
    const facade = makeFacade(broken);
    const result = facade.recall({ text: "hello" });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("OPERATION_FAILED");
  });
});

// ─── INGEST ────────────────────────────────────────────────────────────────

describe("M5.10 – facade ingest", () => {
  it("ingests through M5.2 and persists candidates", () => {
    const store = setupStore();
    const facade = makeFacade(store);
    const result = facade.ingest(
      { sources: [{ id: "src-1", kind: "github", text: "KANIYAN memory design notes" }] },
      { operationId: "op-ingest-1", actor: "tester" }
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.saved).toBe(1);
    expect(result.data.rejected).toEqual([]);
    expect(store.count()).toBe(1);
    const stored = store.list()[0];
    expect(stored.provenance.sourceKind).toBe("github");
    expect(stored.provenance.sourceId).toBe("src-1");
    expect(result.audit.operation).toBe("ingest");
    expect(result.audit.operationId).toBe("op-ingest-1");
  });

  it("matches direct M5.2 ingest candidates (delegation proof)", () => {
    const facade = makeFacade(setupStore());
    const request = {
      sources: [{ id: "src-9", kind: "text" as const, text: "delegation check content" }],
    };
    const viaFacade = facade.ingest(request);
    const direct = ingest(request);
    expect(viaFacade.ok).toBe(true);
    if (!viaFacade.ok) return;
    expect(viaFacade.data.candidates.length).toBe(direct.candidates.length);
    expect(viaFacade.data.stats.chunks).toBe(direct.stats.chunks);
  });

  it("treats duplicate ingestion as per-source rejection, not mutation", () => {
    const store = setupStore();
    const facade = makeFacade(store);
    const request = {
      sources: [{ id: "src-d", kind: "text" as const, text: "duplicate me" }],
    };
    const first = facade.ingest(request);
    expect(first.ok).toBe(true);
    const second = facade.ingest(request);
    expect(second.ok).toBe(true);
    if (!second.ok) return;
    expect(second.data.saved).toBe(0);
    expect(second.data.rejected.length).toBe(1);
    expect(second.data.rejected[0].reason).toMatch("duplicate");
    expect(store.count()).toBe(1);
  });

  it("rejects empty source batches as INVALID_INPUT", () => {
    const store = setupStore();
    const facade = makeFacade(store);
    const result = facade.ingest({ sources: [] });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("INVALID_INPUT");
    expect(store.count()).toBe(0);
  });

  it("rejects oversized batches using the configured limit", () => {
    const store = setupStore();
    const facade = makeFacade(store);
    const sources = Array.from({ length: MEMORY_LIMITS.MAX_MEMORY_PAGE_SIZE + 1 }, (_, i) => ({
      id: `s-${i}`,
      kind: "text" as const,
      text: "hello",
    }));
    const result = facade.ingest({ sources });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("LIMIT_EXCEEDED");
    expect(store.count()).toBe(0);
  });

  it("maps store capacity exhaustion to LIMIT_EXCEEDED", () => {
    const store = new InMemoryMemoryStore({ capacity: 1 });
    store.save(makeMemory("m0", "existing record"));
    const facade = makeFacade(store);
    const result = facade.ingest({
      sources: [{ id: "src-full", kind: "text", text: "no room for this" }],
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("LIMIT_EXCEEDED");
    expect(store.count()).toBe(1);
  });

  it("rejects invalid context without mutating", () => {
    const store = setupStore();
    const facade = makeFacade(store);
    const result = facade.ingest(
      { sources: [{ id: "src-x", kind: "text", text: "hello" }] },
      { requestedAt: "not-a-date" }
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("INVALID_INPUT");
    expect(store.count()).toBe(0);
  });
});

// ─── GET ───────────────────────────────────────────────────────────────────

describe("M5.10 – facade get", () => {
  it("returns the record with provenance intact", () => {
    const store = setupStore([
      makeMemory("m1", "provenance check", { sourceKind: "web" }),
    ]);
    const facade = makeFacade(store);
    const result = facade.get("m1", { operationId: "op-get-1" });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.id).toBe("m1");
    expect(result.data.provenance.sourceKind).toBe("web");
    expect(result.data.contentHash).toBe(store.get("m1")?.contentHash);
    expect(result.audit.operation).toBe("get");
    expect(result.audit.operationId).toBe("op-get-1");
  });

  it("returns NOT_FOUND with the caller's operation id", () => {
    const facade = makeFacade(setupStore());
    const result = facade.get("mem-missing", { operationId: "op-get-2" });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("NOT_FOUND");
    expect(result.error.operationId).toBe("op-get-2");
  });

  it("rejects invalid identifiers as INVALID_INPUT", () => {
    const facade = makeFacade(setupStore());
    for (const bad of ["", "   ", 123, null]) {
      const result = facade.get(bad as unknown as string);
      expect(result.ok).toBe(false);
      if (result.ok) continue;
      expect(result.error.code).toBe("INVALID_INPUT");
    }
  });

  it("get is read-only", () => {
    const store = setupStore([makeMemory("m1", "stable content")]);
    const before = snapshot(store);
    const facade = makeFacade(store);
    facade.get("m1");
    facade.get("mem-missing");
    expect(snapshot(store)).toBe(before);
  });
});

// ─── REVISE ────────────────────────────────────────────────────────────────

describe("M5.10 – facade revise", () => {
  it("creates a revision through M5.8 and persists it", () => {
    const store = setupStore([makeMemory("m1", "original content")]);
    const facade = makeFacade(store);
    const result = facade.revise(
      { memoryId: "m1", content: "updated content", changeNote: "clarify" },
      { operationId: "op-revise-1" }
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.record.versionNumber).toBe(2);
    expect(result.data.diff.contentChanged).toBe(true);
    expect(result.data.lineage.versions.length).toBe(2);
    expect(result.data.memory.version).toBe(2);
    expect(result.data.memory.content).toBe("updated content");
    const stored = store.get("m1");
    expect(stored?.version).toBe(2);
    expect(stored?.content).toBe("updated content");
    expect(result.audit.operation).toBe("revise");
  });

  it("chains revisions preserving lineage", () => {
    const store = setupStore([makeMemory("m1", "v1 content")]);
    const facade = makeFacade(store);
    const first = facade.revise({ memoryId: "m1", content: "v2 content" });
    expect(first.ok).toBe(true);
    const second = facade.revise({ memoryId: "m1", confidence: "high" });
    expect(second.ok).toBe(true);
    if (!second.ok) return;
    expect(second.data.record.versionNumber).toBe(3);
    expect(second.data.lineage.versions.length).toBe(3);
    expect(store.get("m1")?.version).toBe(3);
    expect(store.get("m1")?.confidence).toBe("high");
    expect(store.get("m1")?.content).toBe("v2 content");
  });

  it("returns NOT_FOUND for missing memories", () => {
    const facade = makeFacade(setupStore());
    const result = facade.revise({ memoryId: "mem-missing", content: "x" });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("NOT_FOUND");
  });

  it("rejects empty revisions as INVALID_INPUT", () => {
    const store = setupStore([makeMemory("m1", "content")]);
    const facade = makeFacade(store);
    const result = facade.revise({ memoryId: "m1" });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("INVALID_INPUT");
    expect(store.get("m1")?.version).toBe(1);
  });

  it("rejects over-long content using the configured limit", () => {
    const facade = makeFacade(setupStore([makeMemory("m1", "content")]));
    const result = facade.revise({
      memoryId: "m1",
      content: "a".repeat(MEMORY_LIMITS.MAX_MEMORY_CONTENT_CHARS + 1),
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("LIMIT_EXCEEDED");
  });

  it("maps downstream domain rejection to VALIDATION_FAILED", () => {
    const store = setupStore([makeMemory("m1", "content")]);
    const facade = makeFacade(store);
    const result = facade.revise({ memoryId: "m1", content: "   " });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("VALIDATION_FAILED");
    expect(store.get("m1")?.version).toBe(1);
  });
});

// ─── LIFECYCLE ─────────────────────────────────────────────────────────────

describe("M5.10 – facade lifecycle", () => {
  it("transitions through M5.6 rules", () => {
    const store = setupStore([makeMemory("m1", "active record")]);
    const facade = makeFacade(store);
    const result = facade.transitionLifecycle(
      { memoryId: "m1", to: "archived" },
      { operationId: "op-life-1" }
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.status).toBe("archived");
    expect(store.get("m1")?.status).toBe("archived");
    expect(result.audit.operation).toBe("transitionLifecycle");
  });

  it("rejects illegal transitions as CONFLICT", () => {
    const store = setupStore([makeMemory("m1", "archived record", { status: "archived" })]);
    const facade = makeFacade(store);
    const result = facade.transitionLifecycle({ memoryId: "m1", to: "retrievable" });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("CONFLICT");
    expect(store.get("m1")?.status).toBe("archived");
  });

  it("returns NOT_FOUND for missing memories", () => {
    const facade = makeFacade(setupStore());
    const result = facade.transitionLifecycle({ memoryId: "mem-missing", to: "archived" });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("NOT_FOUND");
  });

  it("rejects unknown statuses as INVALID_INPUT", () => {
    const facade = makeFacade(setupStore([makeMemory("m1", "content")]));
    const result = facade.transitionLifecycle({
      memoryId: "m1",
      to: "vaporized" as never,
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("INVALID_INPUT");
  });
});

// ─── MAINTENANCE ───────────────────────────────────────────────────────────

describe("M5.10 – facade maintenance", () => {
  it("runs M5.7 maintenance in dry-run without mutating", () => {
    const store = setupStore([
      makeMemory("m1", "healthy record one"),
      makeMemory("m2", "healthy record two"),
    ]);
    const before = snapshot(store);
    const facade = makeFacade(store);
    const result = facade.runMaintenance(
      { dryRun: true, asOf: NOW },
      { operationId: "op-maint-1" }
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.bounded).toBe(true);
    expect(result.data.scanned).toBe(2);
    expect(snapshot(store)).toBe(before);
    expect(result.audit.operation).toBe("runMaintenance");
  });

  it("rejects non-positive maxOperations as INVALID_INPUT", () => {
    const facade = makeFacade(setupStore());
    const result = facade.runMaintenance({ maxOperations: 0 });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("INVALID_INPUT");
  });

  it("rejects over-limit maxOperations using the configured limit", () => {
    const facade = makeFacade(setupStore());
    const result = facade.runMaintenance({
      maxOperations: MEMORY_LIMITS.MAX_MAINTENANCE_RECORDS + 1,
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("LIMIT_EXCEEDED");
  });

  it("rejects malformed options without mutating", () => {
    const store = setupStore([makeMemory("m1", "content")]);
    const before = snapshot(store);
    const facade = makeFacade(store);
    const result = facade.runMaintenance({ asOf: "not-a-date" });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("INVALID_INPUT");
    expect(snapshot(store)).toBe(before);
  });
});

// ─── SURFACE & CONTEXT ─────────────────────────────────────────────────────

describe("M5.10 – facade surface", () => {
  it("exposes only the six facade operations", () => {
    const facade = makeFacade(setupStore());
    for (const method of ["recall", "ingest", "get", "revise", "transitionLifecycle", "runMaintenance"]) {
      expect(typeof (facade as unknown as Record<string, unknown>)[method]).toBe("function");
    }
    for (const forbidden of ["save", "upsert", "delete", "clear", "restore", "snapshot"]) {
      expect(forbidden in facade).toBe(false);
    }
  });

  it("resolves default context deterministically", () => {
    const facade = makeFacade(setupStore([makeMemory("m1", "content")]));
    const result = facade.get("m1");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(typeof result.audit.operationId).toBe("string");
    expect(result.audit.operationId.length).toBeGreaterThan(0);
    expect(typeof result.audit.requestedAt).toBe("string");
  });

  it("propagates correlation and provenance fields to audit", () => {
    const facade = makeFacade(setupStore());
    const result = facade.get("mem-missing", {
      operationId: "op-ctx",
      actor: "analyst",
      source: "tests",
      correlationId: "corr-1",
      provenance: "suite",
      requestedAt: NOW,
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.audit.operationId).toBe("op-ctx");
    expect(result.audit.actor).toBe("analyst");
    expect(result.audit.source).toBe("tests");
    expect(result.audit.correlationId).toBe("corr-1");
    expect(result.audit.provenance).toBe("suite");
    expect(result.audit.requestedAt).toBe(NOW);
    expect(result.error.operationId).toBe("op-ctx");
  });
});
