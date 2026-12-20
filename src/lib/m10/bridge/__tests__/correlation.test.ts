/**
 * M10 bridge — correlation-ID convention tests (pure helpers only).
 *
 * Proves the `m10:{runId}` format, strict run-ID validation, lossless
 * extraction, and exact-equality matching. These helpers operate on
 * strings only: they do not write M6 audit entries, and this suite does
 * not pretend M6 `AuditEntry` stores a `correlationId` field (it does
 * not — see `capabilities/audit.ts`, which carries `operationId` only).
 */

import {
  BRIDGE_CORRELATION_PREFIX,
  buildBridgeCorrelation,
  correlationsMatch,
  extractRunId,
  isBridgeCorrelation,
} from "@/lib/m10/bridge/correlation";

describe("bridge correlation", () => {
  it("mints the documented m10:{runId} format for valid run IDs", () => {
    expect(BRIDGE_CORRELATION_PREFIX).toBe("m10");
    const built = buildBridgeCorrelation("run-1");
    expect(built.ok).toBe(true);
    if (built.ok) {
      expect(built.correlation).toBe("m10:run-1");
    }
  });

  it("rejects empty, malformed, or overlong run IDs", () => {
    const bad = ["", "   ", "run 1", "run/1", "../etc", "m10:", "a".repeat(129)];
    for (const runId of bad) {
      const built = buildBridgeCorrelation(runId);
      expect(built.ok).toBe(false);
      if (!built.ok) {
        expect(built.error).toBe("INVALID_RUN_ID");
      }
    }
  });

  it("extracts the run ID back from a valid correlation string", () => {
    expect(extractRunId("m10:run-1")).toBe("run-1");
    expect(extractRunId("not-a-correlation")).toBeUndefined();
    expect(extractRunId("m10:")).toBeUndefined();
    expect(extractRunId("m10:run 1")).toBeUndefined();
    expect(extractRunId("")).toBeUndefined();
  });

  it("round-trips build then extract losslessly", () => {
    const built = buildBridgeCorrelation("abc_123-XYZ");
    expect(built.ok).toBe(true);
    if (built.ok) {
      expect(extractRunId(built.correlation)).toBe("abc_123-XYZ");
    }
  });

  it("requires exact, non-empty equality when joining IDs", () => {
    expect(correlationsMatch("m10:run-1", "m10:run-1")).toBe(true);
    expect(correlationsMatch("m10:run-1", "M10:run-1")).toBe(false);
    expect(correlationsMatch("m10:run-1", " m10:run-1")).toBe(false);
    expect(correlationsMatch("m10:run-1", "m10:run-2")).toBe(false);
    expect(correlationsMatch("", "m10:run-1")).toBe(false);
    expect(correlationsMatch("m10:run-1", "")).toBe(false);
  });

  it("treats the minted string as usable verbatim on both audit sides", () => {
    // The join works if and only if the caller reuses one string as the M6
    // operationId and the M10 correlationId. The helper guarantees format;
    // reuse remains the caller's explicit duty.
    const built = buildBridgeCorrelation("run-9");
    expect(built.ok).toBe(true);
    if (built.ok) {
      const m6OperationId: string = built.correlation;
      const m10CorrelationId: string = built.correlation;
      expect(correlationsMatch(m6OperationId, m10CorrelationId)).toBe(true);
      expect(isBridgeCorrelation(m6OperationId)).toBe(true);
    }
  });
});
