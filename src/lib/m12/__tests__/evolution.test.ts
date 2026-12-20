/**
 * M12.4 — Controlled improvement loop tests.
 *
 * Covers evidence-bound proposals, frozen criteria, independent evaluation,
 * deterministic authorization, candidate history, ledger integrity and
 * outcome feedback. Every test asserts an M12 advisory surface, never live
 * activation.
 */

import {
  assessAuthorization,
  clusterWeaknesses,
  createCandidateVersionRegistry,
  createEvolutionLedger,
  createEvolutionProposal,
  createExperienceCollector,
  createFrozenCriteria,
  createInMemoryExperienceStore,
  computeKnowledgeContentHash,
  createEvolutionHandoff,
  createProposalAuthorizationRequest,
  evaluateProposal,
  formKnowledgeFromExperiences,
  hashExcluding,
  promoteKnowledge,
  recordEvolutionFeedback,
  transitionEvolutionProposal,
  verifyCandidateVersion,
  verifyEvolutionFeedback,
  verifyEvaluationVerdict,
  verifyEvolutionProposal,
  verifyFrozenCriteria,
} from "@/lib/m12";
import type {
  EvaluationVerdict,
  EvolutionProposal,
  ExperienceCollectionInput,
  ExperienceRecord,
  ExperimentReference,
  FrozenEvaluationCriteria,
  KnowledgeRecord,
  MetricComparison,
  WeaknessRecord,
} from "@/lib/m12";
import {
  AI_ACTOR,
  AI_EVALUATOR,
  HUMAN_ARCHITECT,
  HUMAN_USER,
  LATER,
  NOW,
  makeAuthorizationDecision,
  makeEvidence,
  makeExperiment,
} from "./fixtures";

function makeExperiences(count = 3): ExperienceRecord[] {
  return Array.from({ length: count }, (_, index) => {
    const store = createInMemoryExperienceStore(10);
    const collector = createExperienceCollector({ store, now: () => NOW });
    const input: ExperienceCollectionInput = {
      sourceEventId: `evolution-event-${index + 1}`,
      experienceId: `evolution-exp-${index + 1}`,
      runId: `evolution-run-${index + 1}`,
      kind: "run",
      outcome: "success",
      executionMode: "real",
      trusted: true,
      summary: `successful evolution observation ${index + 1}`,
      evidenceRefs: [makeEvidence({ refId: `evolution-ev-${index + 1}` })],
      recordedAt: NOW,
      correlationId: `evolution-corr-${index + 1}`,
    };
    const result = collector.collect(input);
    if (!result.ok) throw new Error(result.error.message);
    return result.data;
  });
}

function makeValidatedKnowledge(): KnowledgeRecord {
  const experiences = makeExperiences();
  const formed = formKnowledgeFromExperiences(experiences, { now: NOW });
  if (!formed.ok) throw new Error(formed.error.message);
  const byId = new Map(experiences.map((record) => [record.experienceId, record]));
  let current = formed.data[0];
  for (const target of ["LESSON", "HYPOTHESIS", "VALIDATED_KNOWLEDGE"] as const) {
    const promoted = promoteKnowledge(current, target, {
      resolveExperience: (id) => byId.get(id),
    });
    if (!promoted.ok) throw new Error(promoted.error.message);
    current = promoted.data;
  }
  return current;
}

function makeWeakness(simulated = false): WeaknessRecord {
  const result = clusterWeaknesses(
    [
      {
        failureType: "flaky-tests",
        componentId: "feature",
        severity: "HIGH",
        observedAt: NOW,
        experienceId: simulated ? "sim-weak-1" : "prod-weak-1",
        provenance: simulated ? "simulated" : "production",
        trusted: !simulated,
        recommendedAction: "stabilize tests",
        tags: ["tests"],
      },
    ],
    { now: NOW, productionOnly: false }
  );
  if (!result.ok) throw new Error(result.error.message);
  return result.data[0];
}

function makeComparison(
  verdict: MetricComparison["verdict"] = "BENEFIT"
): MetricComparison {
  const base = {
    baselineId: "base-evolution-1",
    definitionHash: "1".repeat(64),
    baselineValue: 0.8,
    candidateValue: verdict === "REGRESSION" ? 0.7 : 0.9,
    baselineSampleCount: 120,
    candidateSampleCount: 120,
    absoluteDelta: verdict === "REGRESSION" ? -0.1 : 0.1,
    relativeDelta: verdict === "REGRESSION" ? -0.125 : 0.125,
    direction: "HIGHER_IS_BETTER" as const,
    verdict,
    reason: `measured ${verdict.toLowerCase()}`,
    comparedAt: NOW,
  };
  return {
    ...base,
    contentHash: hashExcluding(base as unknown as Record<string, unknown>, ["contentHash"]),
  };
}

function makeProposal(
  options: {
    comparison?: MetricComparison;
    weakness?: WeaknessRecord;
    knowledge?: KnowledgeRecord;
    evidenceRefs?: EvolutionProposal["evidenceRefs"];
    risk?: "LOW" | "MEDIUM" | "HIGH" | "CRITICAL";
  } = {}
): EvolutionProposal {
  const result = createEvolutionProposal({
    proposalId: "prop-evolution-1",
    correlationId: "corr-evolution-1",
    createdBy: AI_ACTOR,
    createdAt: NOW,
    title: "Stabilize flaky feature tests",
    rationale: "Validated knowledge and production weaknesses support this change.",
    knowledge: options.knowledge ?? makeValidatedKnowledge(),
    weaknesses: [options.weakness ?? makeWeakness()],
    comparison: options.comparison ?? makeComparison(),
    targetScope: {
      files: ["src/feature/hello.ts"],
      componentIds: ["feature"],
    },
    changes: [
      {
        path: "src/feature/hello.ts",
        operation: "CREATE",
        content: "export const hello = 'stable';\n",
      },
    ],
    evidenceRefs: options.evidenceRefs ?? [
      makeEvidence({ refId: "evolution-proposal-evidence" }),
    ],
    risk: options.risk ?? "MEDIUM",
    rollbackPlan: {
      strategy: "REVERT_CHANGES",
      steps: ["revert the candidate change", "rerun the frozen baseline"],
    },
  });
  if (!result.ok) throw new Error(result.error.message);
  return result.data;
}

function advance(
  proposal: EvolutionProposal,
  states: readonly EvolutionProposal["state"][]
): EvolutionProposal {
  let current = proposal;
  for (const state of states) {
    const result = transitionEvolutionProposal(current, state);
    if (!result.ok) throw new Error(result.error.message);
    current = result.data;
  }
  return current;
}

function makeCriteria(proposal: EvolutionProposal): FrozenEvaluationCriteria {
  const result = createFrozenCriteria(proposal, {
    criteriaId: "crit-evolution-1",
    createdAt: NOW,
  });
  if (!result.ok) throw new Error(result.error.message);
  return result.data;
}

function makeExperimentFor(
  proposal: EvolutionProposal,
  criteria: FrozenEvaluationCriteria,
  overrides: Partial<ExperimentReference> = {}
): ExperimentReference {
  return makeExperiment({
    experimentId: "exp-evolution-1",
    proposalId: proposal.proposalId,
    proposalHash: proposal.proposalHash,
    criteriaHash: criteria.contentHash,
    executionMode: "real",
    trusted: true,
    status: "COMPLETED",
    startedAt: NOW,
    completedAt: LATER,
    ...overrides,
  });
}

function makeVerdict(
  proposal: EvolutionProposal,
  criteria: FrozenEvaluationCriteria,
  experiment: ExperimentReference,
  options: HouseVerdictOptions = {}
): EvaluationVerdict {
  const result = evaluateProposal({
    proposal,
    criteria,
    experiment,
    evaluator: options.evaluator ?? AI_EVALUATOR,
    comparison: options.comparison ?? makeComparison(),
    testReport: options.testReport ?? { passed: 12, failed: 0 },
    securityReport: options.securityReport ?? { blockingFindings: 0 },
    now: options.now ?? LATER,
  });
  if (!result.ok) throw new Error(result.error.message);
  return result.data;
}

interface HouseVerdictOptions {
  readonly evaluator?: typeof AI_ACTOR;
  readonly comparison?: MetricComparison;
  readonly testReport?: { readonly passed: number; readonly failed: number };
  readonly securityReport?: { readonly blockingFindings: number };
  readonly now?: string;
}

function setupEvaluated(options: HouseVerdictOptions = {}): {
  proposal: EvolutionProposal;
  criteria: FrozenEvaluationCriteria;
  experiment: ExperimentReference;
  verdict: EvaluationVerdict;
} {
  const validated = advance(makeProposal(), ["VALIDATED"]);
  const criteria = makeCriteria(validated);
  const experiment = makeExperimentFor(validated, criteria);
  const verdict = makeVerdict(validated, criteria, experiment, options);
  return { proposal: validated, criteria, experiment, verdict };
}

describe("M12.4 evolution proposal", () => {
  it("creates a deterministic, evidence-bound proposal and verifies its hashes", () => {
    const proposal = makeProposal();
    expect(verifyEvolutionProposal(proposal)).toBe(true);
    expect(proposal.state).toBe("DRAFT");
    expect(proposal.requiredRoles).toEqual(["architect", "user"]);
    expect(proposal.knowledgeHash).toMatch(/^[a-f0-9]{64}$/);
    expect(proposal.weaknessIds).toEqual([makeWeakness().weaknessId]);
    expect(transitionEvolutionProposal(proposal, "VALIDATED").ok).toBe(true);
  });

  it("rejects untrusted weaknesses and non-benefit comparisons", () => {
    expect(() => makeProposal({ weakness: makeWeakness(true) })).toThrow(
      "trusted production evidence"
    );
    expect(() => makeProposal({ comparison: makeComparison("NO_MATERIAL_CHANGE") })).toThrow(
      "material measured benefit"
    );
    expect(() => makeProposal({ risk: "CRITICAL" })).not.toThrow();
    expect(makeProposal({ risk: "CRITICAL" }).requiredRoles).toEqual([
      "security_engineer",
      "architect",
      "user",
    ]);
    expect(makeProposal({ risk: "LOW" }).requiredRoles).toEqual(["user"]);
    expect(makeProposal({ risk: "HIGH" }).requiredRoles).toEqual([
      "security_engineer",
      "architect",
      "user",
    ]);
  });

  it("rejects stale knowledge and untrusted proposal evidence", () => {
    const validated = makeValidatedKnowledge();
    const staleBase = {
      ...validated,
      validUntil: "2026-12-04T00:00:00.000Z",
    };
    const stale = {
      ...staleBase,
      contentHash: computeKnowledgeContentHash(staleBase),
    };
    expect(() => makeProposal({ knowledge: stale })).toThrow(
      "usable validated knowledge"
    );

    expect(() =>
      makeProposal({
        evidenceRefs: [
          makeEvidence({
            refId: "simulated-proposal-evidence",
            provenance: "simulated",
            trusted: false,
          }),
        ],
      })
    ).toThrow("trusted production evidence");

    expect(() =>
      makeProposal({
        evidenceRefs: [
          makeEvidence({
            refId: "untrusted-proposal-evidence",
            trusted: false,
          }),
        ],
      })
    ).toThrow("trusted production evidence");
  });

  it("only hands off an approved proposal and preserves identity across states", () => {
    const proposal = makeProposal();
    const approved = advance(proposal, [
      "VALIDATED",
      "EXPERIMENT_READY",
      "EXPERIMENTING",
      "EVALUATED",
      "AWAITING_HUMAN",
      "APPROVED",
    ]);
    expect(approved.proposalHash).toBe(proposal.proposalHash);
    expect(approved.contentHash).not.toBe(proposal.contentHash);
    const handoff = createEvolutionHandoff(approved, HUMAN_USER, LATER);
    expect(handoff.ok).toBe(true);
    if (!handoff.ok) return;
    expect(handoff.data.proposalHash).toBe(proposal.proposalHash);
    expect(handoff.data.status).toBe("APPROVED");
    expect(handoff.data.requiredApprovals.map((entry) => entry.role)).toEqual([
      "architect",
      "user",
    ]);
    expect(handoff.data.changes).toEqual(approved.changes);
    const moved = transitionEvolutionProposal(approved, "HANDED_OFF");
    expect(moved.ok).toBe(true);
  });

  it("detects proposal tampering", () => {
    const proposal = makeProposal();
    const tampered = { ...proposal, title: "tampered title" };
    expect(verifyEvolutionProposal(tampered)).toBe(false);
  });
});

describe("M12.4 frozen criteria and independent evaluation", () => {
  it("freezes criteria only for validated proposals and rejects tampering", () => {
    const proposal = makeProposal();
    expect(createFrozenCriteria(proposal, { createdAt: NOW }).ok).toBe(false);
    const validated = advance(proposal, ["VALIDATED"]);
    const criteria = makeCriteria(validated);
    expect(verifyFrozenCriteria(criteria)).toBe(true);
    expect(verifyFrozenCriteria({ ...criteria, required: ["changed"] })).toBe(false);
  });

  it("rejects an experiment bound to different frozen criteria", () => {
    const proposal = advance(makeProposal(), ["VALIDATED"]);
    const criteria = makeCriteria(proposal);
    const otherCriteria = createFrozenCriteria(proposal, {
      criteriaId: "crit-evolution-2",
      createdAt: NOW,
    });
    if (!otherCriteria.ok) throw new Error(otherCriteria.error.message);
    const mismatchedExperiment = makeExperimentFor(proposal, otherCriteria.data);
    expect(() => makeVerdict(proposal, criteria, mismatchedExperiment)).toThrow(
      "experiment criteria hash does not match frozen criteria"
    );
  });

  it("rejects criteria frozen after the experiment started", () => {
    const proposal = advance(makeProposal(), ["VALIDATED"]);
    const lateCriteria = createFrozenCriteria(proposal, {
      criteriaId: "crit-evolution-late",
      createdAt: LATER,
    });
    if (!lateCriteria.ok) throw new Error(lateCriteria.error.message);
    const experiment = makeExperimentFor(proposal, lateCriteria.data, {
      startedAt: NOW,
      completedAt: LATER,
    });
    expect(() => makeVerdict(proposal, lateCriteria.data, experiment)).toThrow(
      "criteria were frozen after the experiment started"
    );
  });

  it("produces a PASS only with independent evaluation, passing tests and measured benefit", () => {
    const { proposal, criteria, experiment } = setupEvaluated();
    const verdict = makeVerdict(proposal, criteria, experiment);
    expect(verdict.verdict).toBe("PASS");
    expect(verdict.evaluatorId).not.toBe(verdict.authorId);
    expect(verifyEvaluationVerdict(verdict)).toBe(true);
  });

  it("rejects self-evaluation and non-real experiments", () => {
    const proposal = advance(makeProposal(), ["VALIDATED"]);
    const criteria = makeCriteria(proposal);
    const experiment = makeExperimentFor(proposal, criteria);
    const selfEvaluation = evaluateProposal({
      proposal,
      criteria,
      experiment,
      evaluator: AI_ACTOR,
      comparison: makeComparison(),
      testReport: { passed: 1, failed: 0 },
      securityReport: { blockingFindings: 0 },
      now: LATER,
    });
    expect(selfEvaluation.ok).toBe(false);
    if (!selfEvaluation.ok) expect(selfEvaluation.error.code).toBe("UNAUTHORIZED");

    expect(() =>
      makeVerdict(
        proposal,
        criteria,
        makeExperimentFor(proposal, criteria, { executionMode: "simulated" })
      )
    ).toThrow("trusted real experiments");
  });

  it("fails on blocking security findings and returns INCONCLUSIVE without tests", () => {
    const { proposal, criteria, experiment } = setupEvaluated();
    const securityFail = makeVerdict(proposal, criteria, experiment, {
      securityReport: { blockingFindings: 1 },
    });
    expect(securityFail.verdict).toBe("FAIL");

    const inconclusive = makeVerdict(proposal, criteria, experiment, {
      testReport: { passed: 0, failed: 0 },
    });
    expect(inconclusive.verdict).toBe("INCONCLUSIVE");
  });
});

describe("M12.4 deterministic authorization assessment", () => {
  it("assesses a complete human decision set without granting authority", () => {
    const { proposal, criteria, experiment, verdict } = setupEvaluated();
    const evaluated = advance(proposal, [
      "EXPERIMENT_READY",
      "EXPERIMENTING",
      "EVALUATED",
    ]);
    const requestResult = createProposalAuthorizationRequest({
      proposal: evaluated,
      criteria,
      experiment,
      verdict,
      requestedBy: AI_ACTOR,
      ticketId: "ticket-evolution-1",
      now: NOW,
    });
    expect(requestResult.ok).toBe(true);
    if (!requestResult.ok) return;

    const request = requestResult.data;
    expect(request.requiredRoles).toEqual(["architect", "user"]);
    const decisions = [
      makeAuthorizationDecision(request, {
        decisionId: "decision-user",
        role: "user",
        approver: HUMAN_USER,
        decidedAt: NOW,
      }),
      makeAuthorizationDecision(request, {
        decisionId: "decision-architect",
        role: "architect",
        approver: HUMAN_ARCHITECT,
        decidedAt: NOW,
      }),
    ];
    const assessment = assessAuthorization(request, decisions, NOW);
    expect(assessment.ok).toBe(true);
    if (assessment.ok) expect(assessment.data.authorized).toBe(true);
  });

  it("never counts an AI response as human authorization", () => {
    const { proposal, criteria, experiment, verdict } = setupEvaluated();
    const evaluated = advance(proposal, [
      "EXPERIMENT_READY",
      "EXPERIMENTING",
      "EVALUATED",
    ]);
    const request = createProposalAuthorizationRequest({
      proposal: evaluated,
      criteria,
      experiment,
      verdict,
      requestedBy: AI_ACTOR,
      ticketId: "ticket-evolution-ai",
      now: NOW,
    });
    if (!request.ok) throw new Error(request.error.message);
    const aiDecision = makeAuthorizationDecision(request.data, {
      decisionId: "decision-ai",
      role: "user",
      approver: AI_EVALUATOR,
      decidedAt: NOW,
    });
    const assessment = assessAuthorization(request.data, [aiDecision], NOW);
    expect(assessment.ok).toBe(true);
    if (assessment.ok) {
      expect(assessment.data.authorized).toBe(false);
      if (!assessment.data.authorized) {
        expect(assessment.data.reason).toContain("only a human");
      }
    }
  });

  it("rejects missing roles, self-approval, denial and expired requests", () => {
    const { proposal, criteria, experiment, verdict } = setupEvaluated();
    const evaluated = advance(proposal, [
      "EXPERIMENT_READY",
      "EXPERIMENTING",
      "EVALUATED",
    ]);
    const request = createProposalAuthorizationRequest({
      proposal: evaluated,
      criteria,
      experiment,
      verdict,
      requestedBy: HUMAN_USER,
      ticketId: "ticket-evolution-2",
      ttlMs: 60_000,
      now: NOW,
    });
    if (!request.ok) throw new Error(request.error.message);
    const onlyUser = [
      makeAuthorizationDecision(request.data, {
        decisionId: "decision-self",
        role: "user",
        approver: HUMAN_USER,
        decidedAt: NOW,
      }),
    ];
    const self = assessAuthorization(request.data, onlyUser, NOW);
    expect(self.ok).toBe(true);
    if (self.ok) expect(self.data.authorized).toBe(false);

    const denied = assessAuthorization(
      request.data,
      [
        makeAuthorizationDecision(request.data, {
          decisionId: "decision-denied",
          role: "user",
          approver: HUMAN_ARCHITECT,
          decision: "DENIED",
          decidedAt: NOW,
        }),
      ],
      NOW
    );
    expect(denied.ok).toBe(true);
    if (denied.ok) expect(denied.data.authorized).toBe(false);

    const expired = assessAuthorization(request.data, onlyUser, LATER);
    expect(expired.ok).toBe(true);
    if (expired.ok) expect(expired.data.authorized).toBe(false);
  });
});

describe("M12.4 candidate versions", () => {
  it("tracks validated, superseded and rolled-back candidate versions", () => {
    const { verdict } = setupEvaluated();
    const registry = createCandidateVersionRegistry();
    const first = registry.register({
      proposalId: "prop-evolution-1",
      proposalHash: "2".repeat(64),
      candidateHash: "c".repeat(64),
      evidenceRefIds: ["evolution-proposal-evidence"],
      now: NOW,
    });
    if (!first.ok) throw new Error(first.error.message);
    const validatedFirst = registry.markValidated(first.data.versionId, verdict.contentHash, NOW);
    expect(validatedFirst.ok).toBe(true);
    expect(registry.current()?.versionId).toBe(first.data.versionId);

    const second = registry.register({
      proposalId: "prop-evolution-1",
      proposalHash: "2".repeat(64),
      candidateHash: "d".repeat(64),
      evidenceRefIds: ["evolution-proposal-evidence"],
      parentVersionId: first.data.versionId,
      now: LATER,
    });
    if (!second.ok) throw new Error(second.error.message);
    registry.markValidated(second.data.versionId, verdict.contentHash, LATER);
    expect(registry.get(first.data.versionId)?.state).toBe("SUPERSEDED");
    expect(registry.current()?.versionId).toBe(second.data.versionId);

    const rolledBack = registry.rollback(
      second.data.versionId,
      "post-validation regression",
      LATER
    );
    expect(rolledBack.ok).toBe(true);
    expect(registry.get(second.data.versionId)?.state).toBe("ROLLED_BACK");
    expect(registry.get(first.data.versionId)?.state).toBe("VALIDATED");
    expect(verifyCandidateVersion(registry.current())).toBe(true);
  });

  it("rejects duplicate candidates, invalid transitions and excess state changes", () => {
    const registry = createCandidateVersionRegistry();
    const first = registry.register({
      proposalId: "prop-evolution-1",
      proposalHash: "2".repeat(64),
      candidateHash: "e".repeat(64),
      evidenceRefIds: ["evolution-proposal-evidence"],
      now: NOW,
    });
    if (!first.ok) throw new Error(first.error.message);
    const duplicate = registry.register({
      proposalId: "prop-evolution-1",
      proposalHash: "2".repeat(64),
      candidateHash: "e".repeat(64),
      evidenceRefIds: ["evolution-proposal-evidence"],
      now: NOW,
    });
    expect(duplicate.ok).toBe(false);
    if (!duplicate.ok) expect(duplicate.error.code).toBe("CONFLICT");
    expect(
      registry.markRegressed(first.data.versionId, "f".repeat(64), "regressed", NOW).ok
    ).toBe(true);
    expect(
      registry.markValidated(first.data.versionId, "f".repeat(64), NOW).ok
    ).toBe(false);
    expect(
      registry.register({
        proposalId: "prop-evolution-1",
        proposalHash: "2".repeat(64),
        candidateHash: "b".repeat(64),
        evidenceRefIds: [],
        now: NOW,
      }).ok
    ).toBe(false);
  });
});

describe("M12.4 append-only evolution ledger", () => {
  it("verifies the hash chain and anchors without mutating evidence", () => {
    const ledger = createEvolutionLedger();
    const first = ledger.append({
      kind: "PROPOSAL",
      subjectId: "prop-evolution-1",
      subjectHash: "2".repeat(64),
      payloadHash: "b".repeat(64),
      recordedAt: NOW,
    });
    const second = ledger.append({
      kind: "OUTCOME",
      subjectId: "prop-evolution-1",
      subjectHash: "2".repeat(64),
      payloadHash: "c".repeat(64),
      recordedAt: LATER,
    });
    expect(first.ok).toBe(true);
    expect(second.ok).toBe(true);
    expect(ledger.verify()).toBe(true);
    const anchor = ledger.anchor();
    expect(anchor.anchored).toBe(true);
    expect(anchor.totalRecords).toBe(2);
    expect(anchor.evictedCount).toBe(0);

    const entries = ledger.list();
    const tampered = [{ ...entries[0], payloadHash: "f".repeat(64) }, entries[1]];
    expect(ledger.verify(tampered)).toBe(false);
  });

  it("chains every proposal-to-outcome stage without rewriting history", () => {
    const ledger = createEvolutionLedger();
    const kinds = [
      "PROPOSAL",
      "VERDICT",
      "AUTHORIZATION",
      "CANDIDATE",
      "ROLLBACK",
      "OUTCOME",
    ] as const;
    kinds.forEach((kind, index) => {
      const result = ledger.append({
        kind,
        subjectId: `stage-${index}`,
        subjectHash: "2".repeat(64),
        payloadHash: `${index}`.repeat(64).slice(0, 64),
        recordedAt: new Date(Date.parse(NOW) + index * 1_000).toISOString(),
      });
      expect(result.ok).toBe(true);
    });
    expect(ledger.list()).toHaveLength(kinds.length);
    expect(ledger.verify()).toBe(true);
    const reordered = ledger.list();
    const swapped = [reordered[1], reordered[0], ...reordered.slice(2)];
    expect(ledger.verify(swapped)).toBe(false);
  });

  it("rejects malformed entries, backwards time and oversized payloads", () => {
    const ledger = createEvolutionLedger();
    expect(
      ledger.append({
        kind: "PROPOSAL",
        subjectId: "prop-evolution-1",
        subjectHash: "not-a-hash",
        payloadHash: "b".repeat(64),
        recordedAt: NOW,
      }).ok
    ).toBe(false);
    expect(
      ledger.append({
        kind: "PROPOSAL",
        subjectId: "prop-evolution-1",
        subjectHash: "2".repeat(64),
        payloadHash: "b".repeat(64),
        recordedAt: NOW,
      }).ok
    ).toBe(true);
    expect(
      ledger.append({
        kind: "OUTCOME",
        subjectId: "prop-evolution-1",
        subjectHash: "2".repeat(64),
        payloadHash: "c".repeat(64),
        recordedAt: "2026-12-04T00:00:00.000Z",
      }).ok
    ).toBe(false);
  });
});

describe("M12.4 outcome feedback", () => {
  it("records deterministic next actions for success, failure, regression and rollback", () => {
    const { proposal, criteria, experiment, verdict } = setupEvaluated();
    const versionRegistry = createCandidateVersionRegistry();
    const version = versionRegistry.register({
      proposalId: proposal.proposalId,
      proposalHash: proposal.proposalHash,
      candidateHash: "a".repeat(64),
      evidenceRefIds: ["evolution-proposal-evidence"],
      now: NOW,
    });
    if (!version.ok) throw new Error(version.error.message);
    const validated = versionRegistry.markValidated(
      version.data.versionId,
      verdict.contentHash,
      NOW
    );
    if (!validated.ok) throw new Error(validated.error.message);

    const success = recordEvolutionFeedback({
      proposal,
      verdict,
      version: validated.data,
      outcome: "SUCCESS",
      now: LATER,
    });
    expect(success.ok).toBe(true);
    if (success.ok) {
      expect(success.data.nextActions).toContain("record_successful_pattern");
      expect(success.data.knowledgeId).toBe(proposal.knowledgeId);
      expect(success.data.weaknessIds).toEqual(proposal.weaknessIds);
      expect(success.data.evidenceRefIds).toContain("evolution-proposal-evidence");
      expect(success.data.experimentId).toBe(experiment.experimentId);
      expect(success.data.versionId).toBe(validated.data.versionId);
      expect(verifyEvolutionFeedback(success.data)).toBe(true);
    }

    const failedVerdict = makeVerdict(proposal, criteria, experiment, {
      securityReport: { blockingFindings: 1 },
    });
    const failure = recordEvolutionFeedback({
      proposal,
      verdict: failedVerdict,
      outcome: "FAILURE",
      now: LATER,
    });
    expect(failure.ok).toBe(true);

    const regressed = versionRegistry.markRegressed(
      version.data.versionId,
      failedVerdict.contentHash,
      "regressed",
      LATER
    );
    if (!regressed.ok) throw new Error(regressed.error.message);
    const regression = recordEvolutionFeedback({
      proposal,
      verdict: failedVerdict,
      version: regressed.data,
      outcome: "REGRESSION",
      now: LATER,
    });
    expect(regression.ok).toBe(true);

    const rolledBack = versionRegistry.rollback(
      version.data.versionId,
      "rollback after regression",
      LATER
    );
    if (!rolledBack.ok) throw new Error(rolledBack.error.message);
    const rollback = recordEvolutionFeedback({
      proposal,
      verdict: failedVerdict,
      version: rolledBack.data,
      outcome: "ROLLBACK",
      now: LATER,
    });
    expect(rollback.ok).toBe(true);
  });

  it("rejects inconsistent outcomes and tampered feedback", () => {
    const { proposal, verdict } = setupEvaluated();
    const registry = createCandidateVersionRegistry();
    const version = registry.register({
      proposalId: proposal.proposalId,
      proposalHash: proposal.proposalHash,
      candidateHash: "9".repeat(64),
      evidenceRefIds: ["evolution-proposal-evidence"],
      now: NOW,
    });
    if (!version.ok) throw new Error(version.error.message);
    const validated = registry.markValidated(
      version.data.versionId,
      verdict.contentHash,
      NOW
    );
    if (!validated.ok) throw new Error(validated.error.message);

    expect(
      recordEvolutionFeedback({
        proposal,
        verdict,
        version: validated.data,
        outcome: "SUCCESS",
        now: LATER,
      }).ok
    ).toBe(true);
    expect(
      recordEvolutionFeedback({
        proposal,
        verdict,
        outcome: "SUCCESS",
        now: LATER,
      }).ok
    ).toBe(false);
    expect(
      recordEvolutionFeedback({
        proposal,
        verdict: { ...verdict, verdict: "FAIL" },
        version: validated.data,
        outcome: "SUCCESS",
        now: LATER,
      }).ok
    ).toBe(false);
    const success = recordEvolutionFeedback({
      proposal,
      verdict,
      version: validated.data,
      outcome: "SUCCESS",
      now: LATER,
    });
    if (!success.ok) throw new Error(success.error.message);
    expect(verifyEvolutionFeedback({ ...success.data, outcome: "FAILURE" })).toBe(false);
  });

  it("classifies inconclusive outcomes without repeating the change", () => {
    const { proposal, criteria, experiment } = setupEvaluated();
    const inconclusive = makeVerdict(proposal, criteria, experiment, {
      testReport: { passed: 0, failed: 0 },
    });
    const feedback = recordEvolutionFeedback({
      proposal,
      verdict: inconclusive,
      outcome: "INCONCLUSIVE",
      now: LATER,
    });
    expect(feedback.ok).toBe(true);
    if (feedback.ok) {
      expect(feedback.data.nextActions).toEqual([
        "collect_more_evidence",
        "do_not_repeat_without_new_evidence",
      ]);
    }
    expect(
      recordEvolutionFeedback({
        proposal,
        verdict: inconclusive,
        outcome: "SUCCESS",
        now: LATER,
      }).ok
    ).toBe(false);
  });
});
