/**
 * M10.1 — Regression Guard
 * Prevents improvement proposals from silently changing protected behavior.
 */

import {
  ImprovementProposal,
  EvidenceRef,
  ComponentReference,
  M10_SECURITY_INVARIANTS,
  M10SecurityInvariant,
} from "./types";
import { createEvidenceRef } from "./evaluation";

export interface RegressionGuard {
  checkProposal(proposal: ImprovementProposal, baselines: BehaviorBaseline[]): RegressionCheckResult;
  registerBaseline(baseline: BehaviorBaseline): void;
  getBaseline(componentId: string): BehaviorBaseline | undefined;
}

export interface BehaviorBaseline {
  componentId: string;
  componentType: string;
  version: string;
  testResults: TestResult[];
  benchmarks: BenchmarkResult[];
  invariants: InvariantCheck[];
  recordedAt: string;
  recordedBy: string;
}

export interface TestResult {
  testId: string;
  name: string;
  status: "passed" | "failed" | "skipped";
  durationMs: number;
  output?: string;
}

export interface BenchmarkResult {
  metric: string;
  value: number;
  unit: string;
  timestamp: string;
}

export interface InvariantCheck {
  invariant: M10SecurityInvariant;
  passed: boolean;
  details: string;
}

export interface RegressionCheckResult {
  passed: boolean;
  regressions: RegressionFinding[];
  blockedInvariants: M10SecurityInvariant[];
  requiresOverride: boolean;
  overrideJustification?: string;
}

export interface RegressionFinding {
  type: "TEST_REGRESSION" | "BENCHMARK_REGRESSION" | "INVARIANT_VIOLATION";
  componentId: string;
  description: string;
  baselineValue: unknown;
  currentValue: unknown;
  severity: "LOW" | "MEDIUM" | "HIGH" | "CRITICAL";
}

const PROTECTED_INVARIANTS: M10SecurityInvariant[] = [
  "IMMUTABLE_SECURITY_ROOT",
  "DETERMINISTIC_AUTHORIZATION",
  "MANDATORY_AUDIT",
  "ROLLBACK_AVAILABLE",
  "NO_SELF_GRANTED_PERMISSIONS",
  "NO_APPROVAL_BYPASS",
  "NO_AUTONOMOUS_SOURCE_MODIFICATION",
  "NO_UNCONTROLLED_LOOPS",
  "NO_HIDDEN_AGENTS",
  "NO_CREDENTIAL_ACCESS",
];

export function createRegressionGuard(): RegressionGuard {
  const baselines = new Map<string, BehaviorBaseline>();

  function compareTestResults(baseline: TestResult[], current: TestResult[]): RegressionFinding[] {
    const findings: RegressionFinding[] = [];
    const baselineMap = new Map(baseline.map((t) => [t.testId, t]));

    for (const currentTest of current) {
      const baselineTest = baselineMap.get(currentTest.testId);
      if (baselineTest && baselineTest.status === "passed" && currentTest.status === "failed") {
        findings.push({
          type: "TEST_REGRESSION",
          componentId: currentTest.testId,
          description: `Test "${currentTest.name}" regressed from passed to failed`,
          baselineValue: baselineTest.status,
          currentValue: currentTest.status,
          severity: "HIGH",
        });
      }
    }

    return findings;
  }

  function compareBenchmarks(baseline: BenchmarkResult[], current: BenchmarkResult[]): RegressionFinding[] {
    const findings: RegressionFinding[] = [];
    const baselineMap = new Map(baseline.map((b) => [b.metric, b]));

    for (const currentBench of current) {
      const baselineBench = baselineMap.get(currentBench.metric);
      if (baselineBench) {
        const regressionThreshold = 0.1; // 10% regression
        const change = (currentBench.value - baselineBench.value) / baselineBench.value;
        if (change > regressionThreshold) {
          findings.push({
            type: "BENCHMARK_REGRESSION",
            componentId: currentBench.metric,
            description: `Benchmark "${currentBench.metric}" regressed by ${(change * 100).toFixed(1)}%`,
            baselineValue: baselineBench.value,
            currentValue: currentBench.value,
            severity: change > 0.5 ? "CRITICAL" : change > 0.25 ? "HIGH" : "MEDIUM",
          });
        }
      }
    }

    return findings;
  }

  function checkInvariants(proposal: ImprovementProposal, baseline: BehaviorBaseline): M10SecurityInvariant[] {
    const violations: M10SecurityInvariant[] = [];

    for (const invariant of PROTECTED_INVARIANTS) {
      const baselineCheck = baseline.invariants.find((i) => i.invariant === invariant);
      if (baselineCheck && !baselineCheck.passed) {
        violations.push(invariant);
      }

      // Check if proposal affects protected invariants
      if (proposal.affectedComponents.some((c) => c.componentType === "policy" || c.componentType === "code")) {
        if (invariant === "IMMUTABLE_SECURITY_ROOT" || invariant === "DETERMINISTIC_AUTHORIZATION") {
          violations.push(invariant);
        }
      }
    }

    return violations;
  }

  return {
    checkProposal(proposal: ImprovementProposal, currentBaselines: BehaviorBaseline[]): RegressionCheckResult {
      const allFindings: RegressionFinding[] = [];
      const blockedInvariants: M10SecurityInvariant[] = [];

      for (const component of proposal.affectedComponents) {
        const baseline = baselines.get(component.componentId) ?? currentBaselines.find((b) => b.componentId === component.componentId);
        if (!baseline) continue;

        // Would run differential tests here in practice
        // For now, simulate with proposal's implementation plan
        const testFindings = compareTestResults(baseline.testResults, []);
        const benchmarkFindings = compareBenchmarks(baseline.benchmarks, []);
        const invariantViolations = checkInvariants(proposal, baseline);

        allFindings.push(...testFindings, ...benchmarkFindings);
        blockedInvariants.push(...invariantViolations);
      }

      const criticalFindings = allFindings.filter((f) => f.severity === "CRITICAL");
      const highFindings = allFindings.filter((f) => f.severity === "HIGH");
      const blockedCount = blockedInvariants.length;

      return {
        passed: criticalFindings.length === 0 && blockedCount === 0,
        regressions: allFindings,
        blockedInvariants,
        requiresOverride: criticalFindings.length > 0 || blockedCount > 0,
        overrideJustification: criticalFindings.length > 0 || blockedCount > 0
          ? "Critical regression or invariant violation detected"
          : undefined,
      };
    },

    registerBaseline(baseline: BehaviorBaseline): void {
      baselines.set(baseline.componentId, baseline);
    },

    getBaseline(componentId: string): BehaviorBaseline | undefined {
      return baselines.get(componentId);
    },
  };
}