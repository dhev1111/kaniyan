import { createM10AuditLayer } from "@/lib/m10/audit";
import type { M10AuditLayer } from "@/lib/m10/audit";
import { M11_AUDIT_TEST_SEAM, createM11AuditLayer } from "@/lib/m11";
import type { M11AuditEntry } from "@/lib/m11";

type Seam = (mutator: (entries: M11AuditEntry[]) => void) => void;

function tamper(layer: ReturnType<typeof createM11AuditLayer>, mutate: (entries: M11AuditEntry[]) => void): void {
  const seam = (layer as unknown as Record<symbol, Seam>)[M11_AUDIT_TEST_SEAM];
  seam(mutate);
}

describe("M11 audit — hash chain", () => {
  it("records entries and verifies an intact chain", () => {
    const layer = createM11AuditLayer();
    layer.record({
      eventType: "CANDIDATE_CREATED",
      actor: "ai-agent",
      candidateId: "cand-1",
      correlationId: "corr-1",
      details: { proposalId: "prop-1" },
    });
    layer.record({
      eventType: "STATE_TRANSITION",
      actor: "ai-agent",
      candidateId: "cand-1",
      correlationId: "corr-1",
      details: { from: "DRAFT", to: "EVALUATED" },
    });
    expect(layer.getEvents()).toHaveLength(2);
    expect(layer.verifyChain()).toBe(true);
  });

  it("detects tampering of a stored entry", () => {
    const layer = createM11AuditLayer();
    layer.record({
      eventType: "CANDIDATE_CREATED",
      actor: "ai-agent",
      candidateId: "cand-1",
      correlationId: "corr-1",
      details: { proposalId: "prop-1" },
    });
    layer.record({
      eventType: "STATE_TRANSITION",
      actor: "ai-agent",
      candidateId: "cand-1",
      correlationId: "corr-1",
      details: {},
    });
    expect(layer.verifyChain()).toBe(true);

    tamper(layer, (entries) => {
      entries[0] = { ...entries[0], details: { proposalId: "tampered" } };
    });
    expect(layer.verifyChain()).toBe(false);
  });

  it("filters events by candidate and type", () => {
    const layer = createM11AuditLayer();
    layer.record({ eventType: "CANDIDATE_CREATED", actor: "a", candidateId: "c1", correlationId: "x" });
    layer.record({ eventType: "CANDIDATE_CREATED", actor: "a", candidateId: "c2", correlationId: "x" });
    layer.record({ eventType: "ROLLBACK_EXECUTED", actor: "a", candidateId: "c1", correlationId: "x" });

    expect(layer.getEvents({ candidateId: "c1" })).toHaveLength(2);
    expect(layer.getEvents({ eventType: "ROLLBACK_EXECUTED" })).toHaveLength(1);
    expect(layer.getEvents({ limit: 1 })).toHaveLength(1);
  });

  it("retains a bounded log and re-anchors verification", () => {
    const layer = createM11AuditLayer({ maxRecords: 2 });
    for (let i = 0; i < 3; i++) {
      layer.record({ eventType: "STATE_TRANSITION", actor: "a", correlationId: "x", details: { i } });
    }
    expect(layer.getEvents()).toHaveLength(2);
    const anchor = layer.getChainAnchor();
    expect(anchor.anchored).toBe(true);
    expect(anchor.evictedCount).toBe(1);
    expect(layer.verifyChain()).toBe(true);
  });

  it("exports a verified snapshot", () => {
    const layer = createM11AuditLayer();
    layer.record({ eventType: "CANDIDATE_CREATED", actor: "a", candidateId: "c1", correlationId: "x" });
    const exported = JSON.parse(layer.exportAudit()) as Array<{ verified: boolean }>;
    expect(exported).toHaveLength(1);
    expect(exported[0].verified).toBe(true);
  });
});

describe("M11 audit — M10 mirror", () => {
  it("mirrors compatible events into the M10 canonical vocabulary", () => {
    const m10 = createM10AuditLayer();
    const layer = createM11AuditLayer({ mirror: m10 });

    layer.record({
      eventType: "CANDIDATE_CREATED",
      actor: "ai-agent",
      candidateId: "cand-1",
      correlationId: "corr-1",
      details: { proposalId: "prop-1" },
    });
    layer.record({
      eventType: "APPROVAL_GRANTED",
      actor: "human-user",
      candidateId: "cand-1",
      correlationId: "corr-1",
      details: { role: "user", ticketId: "appr-1" },
    });

    const mirrored = m10.getEvents();
    expect(mirrored).toHaveLength(2);
    expect(mirrored[0].eventType).toBe("PROPOSAL_CREATED");
    expect(mirrored[1].eventType).toBe("PROPOSAL_APPROVED");
    expect(mirrored[1].authorization.type).toBe("M6_APPROVAL");
    expect(mirrored[1].authorization.approvalId).toBe("appr-1");
    expect(m10.verifyChain()).toBe(true);
  });

  it("records a local AUDIT_MIRROR_FAILED event when the mirror throws", () => {
    const broken = {
      record: () => {
        throw new Error("mirror down");
      },
    } as unknown as M10AuditLayer;
    const layer = createM11AuditLayer({ mirror: broken });

    layer.record({
      eventType: "CANDIDATE_CREATED",
      actor: "ai-agent",
      candidateId: "cand-1",
      correlationId: "corr-1",
    });

    const events = layer.getEvents();
    expect(events.some((entry) => entry.eventType === "AUDIT_MIRROR_FAILED")).toBe(true);
    expect(layer.verifyChain()).toBe(true);
  });
});
