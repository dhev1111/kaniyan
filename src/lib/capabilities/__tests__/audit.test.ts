/**
 * M6 – Audit log tests: append, bounds, redaction, approval refs,
 * failure records, AuditEvent compatibility.
 */

import { createAuditLog, redactSecrets, fingerprintValue } from "@/lib/capabilities/audit";
import { M6_LIMITS } from "@/lib/capabilities/limits";
import { STAMP } from "./fixtures";

function entry(overrides = {}) {
  return {
    operationId: "op-1",
    actor: "agent-a",
    capabilityType: "tool" as const,
    capabilityId: "test.echo",
    capabilityVersion: 1,
    action: "capability.execute" as const,
    status: "success" as const,
    detail: "executed",
    now: STAMP,
    ...overrides,
  };
}

describe("M6 – audit log", () => {
  it("appends sequenced entries", () => {
    const audit = createAuditLog();
    const first = audit.append(entry());
    const second = audit.append(entry({ operationId: "op-2" }));
    expect(first.seq).toBe(1);
    expect(second.seq).toBe(2);
    expect(audit.count()).toBe(2);
    expect(audit.list().length).toBe(2);
  });

  it("bounds the record buffer", () => {
    const audit = createAuditLog();
    for (let i = 0; i < M6_LIMITS.MAX_AUDIT_RECORDS + 10; i++) {
      audit.append(entry({ operationId: `op-${i}` }));
    }
    expect(audit.count()).toBe(M6_LIMITS.MAX_AUDIT_RECORDS);
    expect(audit.list()[0].operationId).toBe("op-10");
  });

  it("redacts secrets by key name at any depth", () => {
    const cleaned = redactSecrets({
      apiKey: "sk-live-123",
      nested: { password: "hunter2", ok: "fine" },
      list: [{ token: "abc" }],
      normal: "visible",
    }) as Record<string, unknown>;
    expect(cleaned.apiKey).toBe("[redacted]");
    expect((cleaned.nested as Record<string, unknown>).password).toBe("[redacted]");
    expect((cleaned.nested as Record<string, unknown>).ok).toBe("fine");
    expect(cleaned.normal).toBe("visible");
  });

  it("never stores raw credentials in entry details", () => {
    const audit = createAuditLog();
    const written = audit.append(
      entry({ detail: "called with apiKey sk-live-abc123xyz789", status: "failure" as const, errorCode: "EXECUTION_FAILED" as const })
    );
    expect(JSON.stringify(written)).not.toContain("sk-live-abc123xyz789");
    expect(JSON.stringify(written)).toContain("[redacted]");
  });

  it("records approval references and failure codes", () => {
    const audit = createAuditLog();
    const written = audit.append(
      entry({ approvalId: "appr-1", status: "failure" as const, errorCode: "PERMISSION_DENIED" as const })
    );
    expect(written.approvalId).toBe("appr-1");
    expect(written.errorCode).toBe("PERMISSION_DENIED");
  });

  it("converts to AuditEvent compatibly", () => {
    const audit = createAuditLog();
    const written = audit.append(entry());
    const event = audit.toAuditEvent(written);
    expect(event.action).toBe("capability.execute");
    expect(event.entityType).toBe("tool");
    expect(event.entityId).toBe("test.echo");
    expect(event.actor).toBe("agent-a");
    expect(event.metadata.operationId).toBe("op-1");
    expect(typeof event.timestamp).toBe("string");
  });

  it("fingerprints values deterministically", () => {
    expect(fingerprintValue({ a: 1 })).toBe(fingerprintValue({ a: 1 }));
    expect(fingerprintValue({ a: 1 })).not.toBe(fingerprintValue({ a: 2 }));
  });
});
