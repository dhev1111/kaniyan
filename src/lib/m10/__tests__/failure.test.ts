/**
 * M10.1 — Failure classification and detection tests.
 */

import {
  FailureType,
  FailureSeverity,
  FailureCategory,
  FAILURE_CATEGORIES,
  getFailureCategory,
  FailureSignal,
  FailureContext,
  createFailureSignal,
  validateFailureSignal,
  DEFAULT_FAILURE_THRESHOLDS,
  classifyFailure,
} from "@/lib/m10/failure";
import { EvidenceRef, EvidenceId } from "@/lib/m10/evidence";

describe("M10.1 — Failure Contract", () => {
  describe("all nine failure types", () => {
    const expectedTypes: FailureType[] = [
      "RUNTIME_FAILURE",
      "TEST_FAILURE",
      "BUILD_FAILURE",
      "REGRESSION",
      "TIMEOUT",
      "UNEXPECTED_OUTPUT",
      "POLICY_VIOLATION",
      "DEGRADED_PERFORMANCE",
      "REPEATED_FAILURE",
    ];

    it("defines all nine failure types", () => {
      expect(FAILURE_CATEGORIES.size).toBe(9);
      expectedTypes.forEach(type => {
        expect(FAILURE_CATEGORIES.has(type)).toBe(true);
      });
    });

    it("maps each failure type to a category", () => {
      expectedTypes.forEach(type => {
        const category = getFailureCategory(type);
        expect(["TRANSIENT", "SYSTEMATIC", "FUNDAMENTAL"]).toContain(category);
      });
    });

    it("maps RUNTIME_FAILURE to SYSTEMATIC", () => {
      expect(getFailureCategory("RUNTIME_FAILURE")).toBe("SYSTEMATIC");
    });

    it("maps TEST_FAILURE to SYSTEMATIC", () => {
      expect(getFailureCategory("TEST_FAILURE")).toBe("SYSTEMATIC");
    });

    it("maps BUILD_FAILURE to SYSTEMATIC", () => {
      expect(getFailureCategory("BUILD_FAILURE")).toBe("SYSTEMATIC");
    });

    it("maps REGRESSION to FUNDAMENTAL", () => {
      expect(getFailureCategory("REGRESSION")).toBe("FUNDAMENTAL");
    });

    it("maps TIMEOUT to TRANSIENT", () => {
      expect(getFailureCategory("TIMEOUT")).toBe("TRANSIENT");
    });

    it("maps UNEXPECTED_OUTPUT to SYSTEMATIC", () => {
      expect(getFailureCategory("UNEXPECTED_OUTPUT")).toBe("SYSTEMATIC");
    });

    it("maps POLICY_VIOLATION to FUNDAMENTAL", () => {
      expect(getFailureCategory("POLICY_VIOLATION")).toBe("FUNDAMENTAL");
    });

    it("maps DEGRADED_PERFORMANCE to SYSTEMATIC", () => {
      expect(getFailureCategory("DEGRADED_PERFORMANCE")).toBe("SYSTEMATIC");
    });

    it("maps REPEATED_FAILURE to SYSTEMATIC", () => {
      expect(getFailureCategory("REPEATED_FAILURE")).toBe("SYSTEMATIC");
    });
  });

  describe("valid failure construction", () => {
    const mockEvidenceRefs: readonly EvidenceRef[] = [
      {
        refId: "ev-1" as EvidenceId,
        type: "LOG",
        location: "test.log",
        timestamp: new Date().toISOString(),
        integrityHash: "abc123",
        sizeBytes: 100,
      },
    ];

    const mockContext: FailureContext = {
      component: "test-component",
      operation: "test-operation",
      error: "test error",
    };

    it("creates failure signal with all required fields", () => {
      const signal = createFailureSignal(
        "fail-1",
        "RUNTIME_FAILURE",
        "HIGH",
        mockEvidenceRefs,
        mockContext,
        0,
        0
      );

      expect(signal.failureId).toBe("fail-1");
      expect(signal.type).toBe("RUNTIME_FAILURE");
      expect(signal.severity).toBe("HIGH");
      expect(signal.category).toBe("SYSTEMATIC");
      expect(signal.evidenceRefs).toBe(mockEvidenceRefs);
      expect(signal.context).toBe(mockContext);
      expect(signal.repeatCount).toBe(0);
      expect(signal.similarFailures).toBe(0);
      expect(signal.escalationLevel).toBe(0);
      expect(signal.timestamp).toBeDefined();
    });

    it("sets escalation level based on repeat count", () => {
      const signal0 = createFailureSignal("f1", "RUNTIME_FAILURE", "HIGH", mockEvidenceRefs, mockContext, 0, 0);
      expect(signal0.escalationLevel).toBe(0);

      const signal1 = createFailureSignal("f2", "RUNTIME_FAILURE", "HIGH", mockEvidenceRefs, mockContext, 1, 0);
      expect(signal1.escalationLevel).toBe(1);

      const signal3 = createFailureSignal("f3", "RUNTIME_FAILURE", "HIGH", mockEvidenceRefs, mockContext, 3, 0);
      expect(signal3.escalationLevel).toBe(2);

      const signal5 = createFailureSignal("f4", "RUNTIME_FAILURE", "HIGH", mockEvidenceRefs, mockContext, 5, 0);
      expect(signal5.escalationLevel).toBe(2);
    });
  });

  describe("invalid failure construction", () => {
    const mockEvidenceRefs: readonly EvidenceRef[] = [
      {
        refId: "ev-1" as EvidenceId,
        type: "LOG",
        location: "test.log",
        timestamp: new Date().toISOString(),
        integrityHash: "abc123",
        sizeBytes: 100,
      },
    ];

    const baseContext: FailureContext = {
      component: "test-component",
      operation: "test-operation",
    };

    it("rejects missing failureId", () => {
      const signal: FailureSignal = {
        failureId: "",
        type: "RUNTIME_FAILURE",
        severity: "HIGH",
        category: "SYSTEMATIC",
        evidenceRefs: mockEvidenceRefs,
        context: baseContext,
        timestamp: new Date().toISOString(),
        repeatCount: 0,
        lastOccurrence: new Date().toISOString(),
        similarFailures: 0,
        escalationLevel: 0,
      };
      const result = validateFailureSignal(signal);
      expect(result.valid).toBe(false);
      expect(result.issues.some(i => i.path === "failureId")).toBe(true);
    });

    it("rejects unknown failure type", () => {
      const signal: FailureSignal = {
        failureId: "fail-1",
        type: "UNKNOWN_TYPE" as unknown as FailureType,
        severity: "HIGH",
        category: "SYSTEMATIC",
        evidenceRefs: mockEvidenceRefs,
        context: baseContext,
        timestamp: new Date().toISOString(),
        repeatCount: 0,
        lastOccurrence: new Date().toISOString(),
        similarFailures: 0,
        escalationLevel: 0,
      };
      const result = validateFailureSignal(signal);
      expect(result.valid).toBe(false);
      expect(result.issues.some(i => i.path === "type")).toBe(true);
    });

    it("rejects invalid severity", () => {
      const signal: FailureSignal = {
        failureId: "fail-1",
        type: "RUNTIME_FAILURE",
        severity: "INVALID" as unknown as FailureSeverity,
        category: "SYSTEMATIC",
        evidenceRefs: mockEvidenceRefs,
        context: baseContext,
        timestamp: new Date().toISOString(),
        repeatCount: 0,
        lastOccurrence: new Date().toISOString(),
        similarFailures: 0,
        escalationLevel: 0,
      };
      const result = validateFailureSignal(signal);
      expect(result.valid).toBe(false);
      expect(result.issues.some(i => i.path === "severity")).toBe(true);
    });

    it("rejects empty evidence refs", () => {
      const signal: FailureSignal = {
        failureId: "fail-1",
        type: "RUNTIME_FAILURE",
        severity: "HIGH",
        category: "SYSTEMATIC",
        evidenceRefs: [],
        context: baseContext,
        timestamp: new Date().toISOString(),
        repeatCount: 0,
        lastOccurrence: new Date().toISOString(),
        similarFailures: 0,
        escalationLevel: 0,
      };
      const result = validateFailureSignal(signal);
      expect(result.valid).toBe(false);
      expect(result.issues.some(i => i.path === "evidenceRefs")).toBe(true);
    });

    it("rejects missing component in context", () => {
      const signal: FailureSignal = {
        failureId: "fail-1",
        type: "RUNTIME_FAILURE",
        severity: "HIGH",
        category: "SYSTEMATIC",
        evidenceRefs: mockEvidenceRefs,
        context: { component: "", operation: "test" },
        timestamp: new Date().toISOString(),
        repeatCount: 0,
        lastOccurrence: new Date().toISOString(),
        similarFailures: 0,
        escalationLevel: 0,
      };
      const result = validateFailureSignal(signal);
      expect(result.valid).toBe(false);
      expect(result.issues.some(i => i.path === "context.component")).toBe(true);
    });
  });

  describe("failure classification", () => {
    const mockEvidenceRefs: readonly EvidenceRef[] = [];
    const baseContext: FailureContext = {
      component: "test-component",
      operation: "test-operation",
    };

    it("classifies timeout errors", () => {
      const result = classifyFailure(new Error("connection timeout"), baseContext, mockEvidenceRefs);
      expect(result.type).toBe("TIMEOUT");
      expect(result.severity).toBe("HIGH");
      expect(result.confidence).toBe(0.9);
    });

    it("classifies timed out errors", () => {
      const result = classifyFailure("operation timed out", baseContext, mockEvidenceRefs);
      expect(result.type).toBe("TIMEOUT");
    });

    it("classifies build failures", () => {
      const buildContext: FailureContext = { ...baseContext, operation: "build" };
      const result = classifyFailure(new Error("compilation error"), buildContext, mockEvidenceRefs);
      expect(result.type).toBe("BUILD_FAILURE");
      expect(result.severity).toBe("HIGH");
    });

    it("classifies typescript errors as build failures", () => {
      const result = classifyFailure(new Error("typescript error TS123"), baseContext, mockEvidenceRefs);
      expect(result.type).toBe("BUILD_FAILURE");
    });

    it("classifies test failures", () => {
      const testContext: FailureContext = { ...baseContext, operation: "test" };
      const result = classifyFailure(new Error("assertion failed"), testContext, mockEvidenceRefs);
      expect(result.type).toBe("TEST_FAILURE");
      expect(result.severity).toBe("MEDIUM");
    });

    it("classifies expect/assert errors as test failures", () => {
      const result = classifyFailure("expect(received).toBe(expected)", baseContext, mockEvidenceRefs);
      expect(result.type).toBe("TEST_FAILURE");
    });

    it("classifies policy violations", () => {
      const result = classifyFailure(new Error("permission denied"), baseContext, mockEvidenceRefs);
      expect(result.type).toBe("POLICY_VIOLATION");
      expect(result.severity).toBe("CRITICAL");
    });

    it("classifies unauthorized as policy violation", () => {
      const result = classifyFailure("unauthorized access", baseContext, mockEvidenceRefs);
      expect(result.type).toBe("POLICY_VIOLATION");
    });

    it("classifies unexpected output", () => {
      const result = classifyFailure(new Error("schema validation failed"), baseContext, mockEvidenceRefs);
      expect(result.type).toBe("UNEXPECTED_OUTPUT");
      expect(result.severity).toBe("HIGH");
    });

    it("classifies degraded performance", () => {
      const perfContext: FailureContext = {
        ...baseContext,
        metrics: { latencyMs: 5000, expectedLatencyMs: 1000 },
      };
      const result = classifyFailure("slow", perfContext, mockEvidenceRefs);
      expect(result.type).toBe("DEGRADED_PERFORMANCE");
      expect(result.severity).toBe("MEDIUM");
    });

    it("defaults to runtime failure", () => {
      const runtimeContext: FailureContext = {
        component: "runtime-component",
        operation: "execute",
      };
      const result = classifyFailure(new Error("unknown error"), runtimeContext, mockEvidenceRefs);
      expect(result.type).toBe("RUNTIME_FAILURE");
      expect(result.severity).toBe("MEDIUM");
      expect(result.confidence).toBe(0.6);
    });
  });

  describe("default thresholds", () => {
    it("has correct default timeout threshold", () => {
      expect(DEFAULT_FAILURE_THRESHOLDS.timeoutMs).toBe(300_000);
    });

    it("has correct performance degradation threshold", () => {
      expect(DEFAULT_FAILURE_THRESHOLDS.performanceDegradationPercent).toBe(50);
    });

    it("has correct repeat threshold", () => {
      expect(DEFAULT_FAILURE_THRESHOLDS.repeatThreshold).toBe(3);
    });

    it("has correct confidence threshold", () => {
      expect(DEFAULT_FAILURE_THRESHOLDS.confidenceThreshold).toBe(0.7);
    });
  });
});