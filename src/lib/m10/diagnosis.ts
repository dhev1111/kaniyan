/**
 * M10.1 — Diagnosis Engine
 * Generates and ranks root-cause hypotheses from evidence.
 */

import {
  FailureSignal,
  RootCauseHypothesis,
  DiagnosisResult,
  EvidenceRef,
  M10_LIMITS,
} from "./types";
import { createEvidenceRef } from "./evaluation";

export interface DiagnosisEngine {
  diagnose(signal: FailureSignal, evidenceBundle: EvidenceBundle): DiagnosisResult;
}

export interface EvidenceBundle {
  logs: EvidenceRef[];
  metrics: EvidenceRef[];
  snapshots: EvidenceRef[];
  checkpoints: EvidenceRef[];
  auditRecords: EvidenceRef[];
  memoryRecords: EvidenceRef[];
  codeDiffs: EvidenceRef[];
}

export interface HypothesisPattern {
  failureType: string;
  pattern: RegExp;
  hypothesis: string;
  causalMechanism: string;
  testablePrediction: string;
  baseConfidence: number;
}

const HYPOTHESIS_PATTERNS: HypothesisPattern[] = [
  {
    failureType: "RUNTIME_FAILURE",
    pattern: /timeout|timed out/i,
    hypothesis: "Network or resource timeout causing execution failure",
    causalMechanism: "External dependency latency exceeds configured timeout",
    testablePrediction: "Increasing timeout or retrying succeeds",
    baseConfidence: 0.7,
  },
  {
    failureType: "RUNTIME_FAILURE",
    pattern: /connection refused|ECONNREFUSED/i,
    hypothesis: "Target service unavailable or incorrect endpoint",
    causalMechanism: "Service not running or network partition",
    testablePrediction: "Service health check fails; correct endpoint succeeds",
    baseConfidence: 0.8,
  },
  {
    failureType: "TEST_FAILURE",
    pattern: /assertion failed|expected.*received/i,
    hypothesis: "Code logic error causing incorrect behavior",
    causalMechanism: "Recent code change introduced regression",
    testablePrediction: "Reverting recent changes passes test",
    baseConfidence: 0.75,
  },
  {
    failureType: "BUILD_FAILURE",
    pattern: /cannot find module|import.*not found/i,
    hypothesis: "Missing or incorrect dependency declaration",
    causalMechanism: "Package.json or import path out of sync",
    testablePrediction: "Installing missing dependency or fixing import resolves",
    baseConfidence: 0.85,
  },
  {
    failureType: "BUILD_FAILURE",
    pattern: /type error|TS[0-9]{4}/i,
    hypothesis: "TypeScript type mismatch after code change",
    causalMechanism: "API signature changed without updating consumers",
    testablePrediction: "Fixing type annotations or updating call sites resolves",
    baseConfidence: 0.8,
  },
  {
    failureType: "REGRESSION",
    pattern: /previously passed|worked before/i,
    hypothesis: "Recent change introduced behavioral regression",
    causalMechanism: "Code modification altered expected behavior",
    testablePrediction: "Bisect identifies causal commit; revert restores behavior",
    baseConfidence: 0.8,
  },
  {
    failureType: "UNEXPECTED_OUTPUT",
    pattern: /schema|validation|unexpected/i,
    hypothesis: "Tool output schema changed or input malformed",
    causalMechanism: "Upstream tool version change or input validation gap",
    testablePrediction: "Fixing input to match schema or updating schema resolves",
    baseConfidence: 0.75,
  },
  {
    failureType: "POLICY_VIOLATION",
    pattern: /permission denied|not authorized|forbidden/i,
    hypothesis: "Capability permissions insufficient for requested operation",
    causalMechanism: "Missing capability grant or overly restrictive policy",
    testablePrediction: "Adding required permission or adjusting policy allows",
    baseConfidence: 0.9,
  },
  {
    failureType: "DEGRADED_PERFORMANCE",
    pattern: /latency|slow|degraded/i,
    hypothesis: "Resource contention or algorithmic inefficiency",
    causalMechanism: "Increased load or suboptimal code path",
    testablePrediction: "Profiling identifies bottleneck; optimization restores performance",
    baseConfidence: 0.65,
  },
];

function generateHypotheses(signal: FailureSignal, bundle: EvidenceBundle): RootCauseHypothesis[] {
  const hypotheses: RootCauseHypothesis[] = [];

  // Pattern-based hypothesis generation
  const patterns = HYPOTHESIS_PATTERNS.filter((p) => p.failureType === signal.type);
  const evidenceText = [...bundle.logs, ...bundle.metrics, ...bundle.auditRecords]
    .map((e) => e.location)
    .join(" ");

  for (const pattern of patterns) {
    if (pattern.pattern.test(evidenceText)) {
      const supportingEvidence = bundle.logs
        .filter((e) => pattern.pattern.test(e.location))
        .slice(0, 3);

      hypotheses.push({
        id: `hyp-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        description: pattern.hypothesis,
        evidenceSupport: supportingEvidence,
        confidence: pattern.baseConfidence,
        competingHypotheses: [],
        causalMechanism: pattern.causalMechanism,
        testablePrediction: pattern.testablePrediction,
      });
    }
  }

  // Historical similarity from memory (would query M5 in practice)
  const historicalHypothesis: RootCauseHypothesis = {
    id: `hyp-historical-${Date.now()}`,
    description: "Similar failure pattern observed in history",
    evidenceSupport: bundle.memoryRecords.slice(0, 2),
    confidence: 0.6,
    competingHypotheses: [],
    causalMechanism: "Historical recurrence suggests systematic cause",
    testablePrediction: "Applying previous successful fix resolves",
  };
  hypotheses.push(historicalHypothesis);

  // Code diff analysis (if available)
  if (bundle.codeDiffs.length > 0) {
    hypotheses.push({
      id: `hyp-code-diff-${Date.now()}`,
      description: "Recent code changes may have introduced the failure",
      evidenceSupport: bundle.codeDiffs.slice(0, 2),
      confidence: 0.7,
      competingHypotheses: [],
      causalMechanism: "Code modification altered execution behavior",
      testablePrediction: "Reverting recent changes restores previous behavior",
    });
  }

  // Configuration drift
  hypotheses.push({
    id: `hyp-config-${Date.now()}`,
    description: "Configuration drift from expected baseline",
    evidenceSupport: bundle.snapshots.slice(0, 1),
    confidence: 0.55,
    competingHypotheses: [],
    causalMechanism: "Environment or config diverged from known-good state",
    testablePrediction: "Restoring known-good configuration resolves",
  });

  return hypotheses;
}

function scoreHypotheses(
  hypotheses: RootCauseHypothesis[],
  _signal: FailureSignal,
  _bundle: EvidenceBundle
): RootCauseHypothesis[] {
  return hypotheses
    .map((h) => {
      const evidenceSupport = Math.min(1, h.evidenceSupport.length / 3);
      const historicalFrequency = 0.5; // Would query M5
      const simplicity = 1 / (1 + h.description.length / 100);
      const causalPlausibility = h.causalMechanism ? 0.8 : 0.4;

      const score = evidenceSupport * historicalFrequency * simplicity * causalPlausibility;
      return { ...h, confidence: Math.min(1, h.confidence * score) };
    })
    .sort((a, b) => b.confidence - a.confidence);
}

function calculateUncertainty(hypotheses: RootCauseHypothesis[]): number {
  if (hypotheses.length === 0) return 1;
  const maxConfidence = hypotheses[0].confidence;
  if (maxConfidence < 0.8) return 1 - maxConfidence;

  // Check for competing hypotheses within 0.15
  const competing = hypotheses.filter((h) => hypotheses[0].confidence - h.confidence <= 0.15);
  if (competing.length > 1) return 0.3;

  return 1 - maxConfidence;
}

function identifyEvidenceGaps(signal: FailureSignal, hypotheses: RootCauseHypothesis[]): string[] {
  const gaps: string[] = [];

  if (signal.type === "RUNTIME_FAILURE" && !hypotheses.some((h) => h.description.includes("network"))) {
    gaps.push("Network trace or dependency health check");
  }
  if (signal.type === "TEST_FAILURE" && !hypotheses.some((h) => h.description.includes("code change"))) {
    gaps.push("Recent code diff analysis");
  }
  if (signal.type === "REGRESSION" && hypotheses.length < 2) {
    gaps.push("Behavioral baseline comparison");
  }
  if (hypotheses.every((h) => h.confidence < 0.6)) {
    gaps.push("Additional diagnostic evidence needed");
  }

  return gaps;
}

export function createDiagnosisEngine(): DiagnosisEngine {
  return {
    diagnose(signal: FailureSignal, evidenceBundle: EvidenceBundle): DiagnosisResult {
      const generated = generateHypotheses(signal, evidenceBundle);
      const scored = scoreHypotheses(generated, signal, evidenceBundle);

      // Mark competing hypotheses
      const primary = scored[0];
      if (primary && scored.length > 1) {
        const competing = scored
          .filter((h) => h !== primary && primary.confidence - h.confidence <= 0.15)
          .map((h) => h.id);
        if (competing.length > 0) {
          scored[0] = { ...primary, competingHypotheses: competing };
        }
      }

      const uncertainty = calculateUncertainty(scored);
      const evidenceGaps = identifyEvidenceGaps(signal, scored);

      return {
        hypotheses: scored,
        primaryHypothesis: scored[0],
        uncertainty,
        evidenceGaps,
        diagnosisId: `diag-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`,
        timestamp: new Date().toISOString(),
      };
    },
  };
}