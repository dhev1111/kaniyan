/**
 * M11 — Test runner.
 *
 * Runs FILE_EXISTS / FILE_NOT_EXISTS / FILE_CONTAINS / FILE_NOT_CONTAINS /
 * CUSTOM assertions against an isolated workspace snapshot. Failures are
 * classified through the M10 failure detector so downstream monitoring and
 * rollback share one failure taxonomy.
 */

import { createFailureDetector, FailureDetector } from "../m10/failure-detector";
import type { FailureContext, FailureSignal } from "../m10/types";
import {
  M11_LIMITS,
  M11Result,
  TestReport,
  TestResult,
  TestSpec,
  WorkspaceSnapshot,
  m11Fail,
  m11Ok,
} from "./types";

export interface RunTestsOptions {
  readonly context?: FailureContext;
  readonly detector?: FailureDetector;
}

export interface RunTestsOutcome {
  readonly report: TestReport;
  readonly failures: readonly FailureSignal[];
}

function defaultContext(): FailureContext {
  return {
    taskId: "m11-test-runner",
    objectiveId: "m11-controlled-self-improvement",
    correlationId: "m11-test-runner",
    executionContext: {},
  };
}

function runSingleTest(
  spec: TestSpec,
  files: Readonly<Record<string, string>>
): TestResult {
  const type = spec.type;
  const path = spec.path;
  const has = (candidate: string): boolean =>
    Object.prototype.hasOwnProperty.call(files, candidate);

  try {
    switch (type) {
      case "FILE_EXISTS": {
        if (typeof path !== "string") {
          return { testId: spec.testId, type, passed: false, message: "path is required" };
        }
        const passed = has(path);
        return {
          testId: spec.testId,
          type,
          passed,
          message: passed ? `${path} exists` : `${path} does not exist`,
        };
      }
      case "FILE_NOT_EXISTS": {
        if (typeof path !== "string") {
          return { testId: spec.testId, type, passed: false, message: "path is required" };
        }
        const passed = !has(path);
        return {
          testId: spec.testId,
          type,
          passed,
          message: passed ? `${path} is absent` : `${path} unexpectedly exists`,
        };
      }
      case "FILE_CONTAINS": {
        if (typeof path !== "string" || typeof spec.contains !== "string") {
          return {
            testId: spec.testId,
            type,
            passed: false,
            message: "path and contains are required",
          };
        }
        if (!has(path)) {
          return { testId: spec.testId, type, passed: false, message: `${path} does not exist` };
        }
        const passed = (files[path] ?? "").includes(spec.contains);
        return {
          testId: spec.testId,
          type,
          passed,
          message: passed
            ? `${path} contains expected content`
            : `${path} does not contain expected content`,
        };
      }
      case "FILE_NOT_CONTAINS": {
        if (typeof path !== "string" || typeof spec.contains !== "string") {
          return {
            testId: spec.testId,
            type,
            passed: false,
            message: "path and contains are required",
          };
        }
        if (!has(path)) {
          return { testId: spec.testId, type, passed: false, message: `${path} does not exist` };
        }
        const passed = !(files[path] ?? "").includes(spec.contains);
        return {
          testId: spec.testId,
          type,
          passed,
          message: passed
            ? `${path} does not contain forbidden content`
            : `${path} unexpectedly contains forbidden content`,
        };
      }
      case "CUSTOM": {
        if (typeof spec.custom !== "function") {
          return {
            testId: spec.testId,
            type,
            passed: false,
            message: "custom test requires a function",
          };
        }
        const outcome = spec.custom(files);
        const passed = typeof outcome === "boolean" ? outcome : outcome.passed;
        const message =
          typeof outcome === "boolean"
            ? passed
              ? "custom test passed"
              : "custom test failed"
            : outcome.message ?? (outcome.passed ? "custom test passed" : "custom test failed");
        return { testId: spec.testId, type, passed, message };
      }
      default:
        return { testId: spec.testId, type, passed: false, message: "unknown test type" };
    }
  } catch (error) {
    return {
      testId: spec.testId,
      type,
      passed: false,
      message: `test threw: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

export function runTests(
  snapshot: WorkspaceSnapshot,
  tests: readonly TestSpec[],
  options: RunTestsOptions = {}
): M11Result<RunTestsOutcome> {
  if (!Array.isArray(tests)) {
    return m11Fail("VALIDATION_FAILED", "tests must be an array");
  }
  if (tests.length > M11_LIMITS.MAX_TESTS_PER_CANDIDATE) {
    return m11Fail(
      "LIMIT_EXCEEDED",
      `candidate exceeds ${M11_LIMITS.MAX_TESTS_PER_CANDIDATE} tests`
    );
  }

  const results: TestResult[] = [];
  const seen = new Set<string>();
  for (const spec of tests) {
    if (typeof spec?.testId !== "string" || spec.testId.trim() === "") {
      return m11Fail("VALIDATION_FAILED", "every test requires a non-empty testId");
    }
    if (seen.has(spec.testId)) {
      return m11Fail("CONFLICT", `duplicate testId: ${spec.testId}`);
    }
    seen.add(spec.testId);
    results.push(runSingleTest(spec, snapshot.files));
  }

  const failed = results.filter((result) => !result.passed);
  const report: TestReport = {
    passed: failed.length === 0,
    total: results.length,
    failed: failed.length,
    results,
    ranAt: new Date().toISOString(),
  };

  const failures: FailureSignal[] = [];
  if (failed.length > 0) {
    const detector = options.detector ?? createFailureDetector();
    const context = options.context ?? defaultContext();
    failures.push(
      ...detector.detect({
        kind: "TEST_RUNNER",
        exitCode: failed.length,
        output: failed.map((result) => `${result.testId}: ${result.message}`).join("\n"),
        context,
      })
    );
  }

  return m11Ok({ report, failures });
}
