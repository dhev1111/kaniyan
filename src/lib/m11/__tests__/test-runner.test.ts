import { createSnapshot, runTests } from "@/lib/m11";
import type { TestSpec } from "@/lib/m11";

const SNAPSHOT = createSnapshot({
  "a.ts": "export const a = 1;\n",
  "b.ts": "export const b = 2;\n",
});

function run(types: TestSpec[]) {
  return runTests(SNAPSHOT, types);
}

describe("M11 test runner — assertion types", () => {
  it("passes FILE_EXISTS and FILE_NOT_EXISTS", () => {
    const result = run([
      { testId: "e1", type: "FILE_EXISTS", path: "a.ts" },
      { testId: "e2", type: "FILE_NOT_EXISTS", path: "c.ts" },
    ]);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.data.report.passed).toBe(true);
      expect(result.data.report.total).toBe(2);
      expect(result.data.failures).toHaveLength(0);
    }
  });

  it("fails FILE_EXISTS for a missing file", () => {
    const result = run([{ testId: "e1", type: "FILE_EXISTS", path: "missing.ts" }]);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.data.report.passed).toBe(false);
      expect(result.data.report.failed).toBe(1);
      expect(result.data.failures.length).toBeGreaterThan(0);
    }
  });

  it("passes and fails FILE_CONTAINS", () => {
    const pass = run([{ testId: "c1", type: "FILE_CONTAINS", path: "a.ts", contains: "const a" }]);
    expect(pass.ok && pass.data.report.passed).toBe(true);
    const fail = run([{ testId: "c2", type: "FILE_CONTAINS", path: "a.ts", contains: "nope" }]);
    expect(fail.ok && fail.data.report.passed).toBe(false);
  });

  it("passes and fails FILE_NOT_CONTAINS", () => {
    const pass = run([
      { testId: "n1", type: "FILE_NOT_CONTAINS", path: "a.ts", contains: "forbidden" },
    ]);
    expect(pass.ok && pass.data.report.passed).toBe(true);
    const fail = run([{ testId: "n2", type: "FILE_NOT_CONTAINS", path: "a.ts", contains: "const a" }]);
    expect(fail.ok && fail.data.report.passed).toBe(false);
  });

  it("supports CUSTOM tests, including throwing tests", () => {
    const pass = run([
      { testId: "x1", type: "CUSTOM", custom: (files) => Object.keys(files).length === 2 },
      {
        testId: "x2",
        type: "CUSTOM",
        custom: () => ({ passed: false, message: "custom negative" }),
      },
      {
        testId: "x3",
        type: "CUSTOM",
        custom: () => {
          throw new Error("boom");
        },
      },
    ]);
    expect(pass.ok).toBe(true);
    if (pass.ok) {
      expect(pass.data.report.passed).toBe(false);
      expect(pass.data.report.failed).toBe(2);
      const results = pass.data.report.results;
      expect(results.find((r) => r.testId === "x1")?.passed).toBe(true);
      expect(results.find((r) => r.testId === "x2")?.message).toBe("custom negative");
      expect(results.find((r) => r.testId === "x3")?.message).toContain("boom");
    }
  });

  it("fails malformed tests structurally", () => {
    const result = run([{ testId: "bad", type: "FILE_EXISTS" }]);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.data.report.passed).toBe(false);
  });
});

describe("M11 test runner — limits and validation", () => {
  it("rejects more than the test limit", () => {
    const tests = Array.from({ length: 101 }, (_, i) => ({
      testId: `t${i}`,
      type: "FILE_EXISTS" as const,
      path: "a.ts",
    }));
    const result = run(tests);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("LIMIT_EXCEEDED");
  });

  it("rejects duplicate test ids", () => {
    const result = run([
      { testId: "dup", type: "FILE_EXISTS", path: "a.ts" },
      { testId: "dup", type: "FILE_EXISTS", path: "b.ts" },
    ]);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("CONFLICT");
  });
});
