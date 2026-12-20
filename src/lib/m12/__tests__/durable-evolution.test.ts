/**
 * M12.5 — Durable evolution repository tests.
 *
 * Covers candidate lifecycle history, immutable evaluation evidence,
 * human-only authorization replay protection, append-only ledger integrity,
 * crash recovery, corruption detection and concurrent writers. M11 remains the
 * sole authority for real deployment and rollback.
 */

import fs from "fs";
import os from "os";
import path from "path";
import {
  clusterWeaknesses,
  computeEvolutionLedgerEntryHash,
  createDurableAuthorizationRepository,
  createDurableCandidateVersionRegistry,
  createDurableEvaluationRepository,
  createDurableEvolutionLedger,
  createEvolutionProposal,
  createExperienceCollector,
  createFrozenCriteria,
  createInMemoryExperienceStore,
  createSnapshotEnvelope,
  evaluateProposal,
  formKnowledgeFromExperiences,
  hashExcluding,
  inspectEvolutionStorage,
  promoteKnowledge,
  transitionEvolutionProposal,
  validateCandidateHistoryRecord,
  validateDurableAuthorizationRecord,
  validateEvaluationVerdictRecord,
  validateFrozenCriteriaRecord,
  verifyCandidateVersion,
  verifyEvaluationVerdict,
  verifyEvolutionLedgerEntries,
  verifyFrozenCriteria,
} from "@/lib/m12";
import type {
  EvaluationVerdict,
  EvolutionLedgerEntry,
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
  HUMAN_SECURITY,
  HUMAN_USER,
  LATER,
  NOW,
  makeAuthorizationDecision,
  makeAuthorizationRequest,
  makeEvidence,
  makeExperiment,
} from "./fixtures";

const temporaryDirectories: string[] = [];

function makeDirectory(): string {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "m12-durable-"));
  temporaryDirectories.push(directory);
  return directory;
}

afterEach(() => {
  while (temporaryDirectories.length > 0) {
    const directory = temporaryDirectories.pop();
    if (directory) fs.rmSync(directory, { recursive: true, force: true });
  }
});

function makeExperiences(count = 3): ExperienceRecord[] {
  return Array.from({ length: count }, (_, index) => {
    const store = createInMemoryExperienceStore(10);
    const collector = createExperienceCollector({ store, now: () => NOW });
    const input: ExperienceCollectionInput = {
      sourceEventId: `durable-event-${index + 1}`,
      experienceId: `durable-exp-${index + 1}`,
      runId: `durable-run-${index + 1}`,
      kind: "run",
      outcome: "success",
      executionMode: "real",
      trusted: true,
      summary: `durable evolution observation ${index + 1}`,
      evidenceRefs: [makeEvidence({ refId: `durable-ev-${index + 1}` })],
      recordedAt: NOW,
      correlationId: `durable-corr-${index + 1}`,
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

function makeWeakness(): WeaknessRecord {
  const result = clusterWeaknesses(
    [
      {
        failureType: "flaky-tests",
        componentId: "feature",
        severity: "HIGH",
        observedAt: NOW,
        experienceId: "durable-prod-weak-1",
        provenance: "production",
        trusted: true,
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
    baselineId: "base-durable-1",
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
    proposalId?: string;
    comparison?: MetricComparison;
    knowledge?: KnowledgeRecord;
  } = {}
): EvolutionProposal {
  const result = createEvolutionProposal({
    proposalId: options.proposalId ?? "prop-durable-1",
    correlationId: "corr-durable-1",
    createdBy: AI_ACTOR,
    createdAt: NOW,
    title: "Stabilize flaky feature tests",
    rationale: "Validated knowledge and production weaknesses support this change.",
    knowledge: options.knowledge ?? makeValidatedKnowledge(),
    weaknesses: [makeWeakness()],
    comparison: options.comparison ?? makeComparison(),
    targetScope: {
      files: ["src/feature/hello.ts"],
      componentIds: ["feature"],
    },
    changes: [
      {
        path: "src/feature/hello.ts",
        operation: "CREATE",
        content: "export const hello = 'durable';\n",
      },
    ],
    evidenceRefs: [makeEvidence({ refId: "durable-proposal-evidence" })],
    risk: "MEDIUM",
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
    criteriaId: "crit-durable-1",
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
    experimentId: "exp-durable-1",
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

function setupEvaluated(): {
  proposal: EvolutionProposal;
  criteria: FrozenEvaluationCriteria;
  experiment: ExperimentReference;
  verdict: EvaluationVerdict;
} {
  const validated = advance(makeProposal(), ["VALIDATED"]);
  const criteria = makeCriteria(validated);
  const experiment = makeExperimentFor(validated, criteria);
  const verdictResult = evaluateProposal({
    proposal: validated,
    criteria,
    experiment,
    evaluator: AI_EVALUATOR,
    comparison: makeComparison(),
    testReport: { passed: 12, failed: 0 },
    securityReport: { blockingFindings: 0 },
    now: LATER,
  });
  if (!verdictResult.ok) throw new Error(verdictResult.error.message);
  return { proposal: validated, criteria, experiment, verdict: verdictResult.data };
}

function duplicateSnapshotRecord(
  filePath: string,
  store: string
): void {
  const snapshot = JSON.parse(fs.readFileSync(filePath, "utf8")) as {
    generation: number;
    createdAt: string;
    updatedAt: string;
    records: unknown[];
  };
  const duplicate = createSnapshotEnvelope({
    store,
    generation: snapshot.generation + 1,
    createdAt: snapshot.createdAt,
    updatedAt: snapshot.updatedAt,
    records: [snapshot.records[0], snapshot.records[0]],
  });
  fs.rmSync(`${filePath}.bak`, { force: true });
  fs.writeFileSync(filePath, `${JSON.stringify(duplicate)}\n`, "utf8");
}

function chainEntry(
  sequence: number,
  previousHash: string,
  recordedAt: string,
  payloadHash: string
): EvolutionLedgerEntry {
  const base = {
    sequence,
    kind: "PROPOSAL" as const,
    subjectId: `ledger-subject-${sequence}`,
    subjectHash: "2".repeat(64),
    previousHash,
    recordedAt,
    payloadHash,
  };
  return {
    ...base,
    integrityHash: computeEvolutionLedgerEntryHash(
      base as unknown as EvolutionLedgerEntry
    ),
  };
}

describe("M12.5 durable candidate version repository", () => {
  it("persists lifecycle history, supersession and rollback across restart", () => {
    const directory = makeDirectory();
    const filePath = path.join(directory, "candidates.json");
    const opened = createDurableCandidateVersionRegistry({ filePath, now: () => NOW });
    expect(opened.ok).toBe(true);
    if (!opened.ok) return;
    const registry = opened.data;

    const first = registry.register({
      proposalId: "prop-durable-1",
      proposalHash: "2".repeat(64),
      candidateHash: "c".repeat(64),
      evidenceRefIds: ["durable-proposal-evidence"],
      now: NOW,
    });
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    const validated = registry.markValidated(first.data.versionId, "f".repeat(64), NOW);
    expect(validated.ok).toBe(true);

    const second = registry.register({
      proposalId: "prop-durable-1",
      proposalHash: "2".repeat(64),
      candidateHash: "d".repeat(64),
      evidenceRefIds: ["durable-proposal-evidence"],
      parentVersionId: first.data.versionId,
      now: LATER,
    });
    expect(second.ok).toBe(true);
    if (!second.ok) return;
    expect(registry.markValidated(second.data.versionId, "f".repeat(64), LATER).ok).toBe(true);
    expect(registry.get(first.data.versionId)?.state).toBe("SUPERSEDED");

    const rollback = registry.rollback(
      second.data.versionId,
      "post-validation regression",
      LATER
    );
    expect(rollback.ok).toBe(true);
    expect(registry.get(first.data.versionId)?.state).toBe("VALIDATED");
    expect(registry.get(second.data.versionId)?.state).toBe("ROLLED_BACK");
    expect(registry.verify()).toBe(true);

    const reopened = createDurableCandidateVersionRegistry({
      filePath,
      now: () => LATER,
    });
    expect(reopened.ok).toBe(true);
    if (!reopened.ok) return;
    const restored = reopened.data;
    expect(restored.recoveredFromBackup).toBe(false);
    expect(restored.count()).toBe(2);
    expect(restored.current()?.versionId).toBe(first.data.versionId);
    expect(restored.get(first.data.versionId)?.state).toBe("VALIDATED");
    expect(restored.get(second.data.versionId)?.state).toBe("ROLLED_BACK");
    expect(restored.history(first.data.versionId).map((entry) => entry.state)).toEqual([
      "CANDIDATE",
      "VALIDATED",
      "SUPERSEDED",
      "VALIDATED",
    ]);
    expect(restored.history(second.data.versionId).map((entry) => entry.state)).toEqual([
      "CANDIDATE",
      "VALIDATED",
      "ROLLED_BACK",
    ]);
    expect(restored.list().every((entry) => verifyCandidateVersion(entry))).toBe(true);
    expect(restored.get(second.data.versionId)?.reason).toBe("post-validation regression");
    expect(restored.verify()).toBe(true);
  });

  it("rejects duplicate candidates, invalid transitions and malformed input", () => {
    const directory = makeDirectory();
    const filePath = path.join(directory, "candidates.json");
    const opened = createDurableCandidateVersionRegistry({ filePath, now: () => NOW });
    expect(opened.ok).toBe(true);
    if (!opened.ok) return;
    const registry = opened.data;

    const first = registry.register({
      proposalId: "prop-durable-1",
      proposalHash: "2".repeat(64),
      candidateHash: "e".repeat(64),
      evidenceRefIds: ["durable-proposal-evidence"],
      now: NOW,
    });
    expect(first.ok).toBe(true);
    if (!first.ok) return;

    const duplicateHash = registry.register({
      proposalId: "prop-durable-1",
      proposalHash: "2".repeat(64),
      candidateHash: "e".repeat(64),
      evidenceRefIds: ["durable-proposal-evidence"],
      now: NOW,
    });
    expect(duplicateHash.ok).toBe(false);
    if (!duplicateHash.ok) expect(duplicateHash.error.code).toBe("CONFLICT");

    expect(
      registry.register({
        proposalId: "prop-durable-1",
        proposalHash: "2".repeat(64),
        candidateHash: "a".repeat(64),
        evidenceRefIds: [],
        now: NOW,
      }).ok
    ).toBe(false);
    expect(
      registry.register({
        proposalId: "prop-durable-1",
        proposalHash: "2".repeat(64),
        candidateHash: "b".repeat(64),
        evidenceRefIds: ["durable-proposal-evidence"],
        parentVersionId: "candver-999",
        now: NOW,
      }).ok
    ).toBe(false);

    expect(registry.markValidated(first.data.versionId, "f".repeat(64), NOW).ok).toBe(true);
    const secondValidation = registry.markValidated(
      first.data.versionId,
      "f".repeat(64),
      LATER
    );
    expect(secondValidation.ok).toBe(false);
    if (!secondValidation.ok) expect(secondValidation.error.code).toBe("CONFLICT");

    expect(
      registry.markRegressed(first.data.versionId, "f".repeat(64), "regressed", LATER).ok
    ).toBe(true);
    const regressionCannotValidate = registry.markValidated(
      first.data.versionId,
      "f".repeat(64),
      LATER
    );
    expect(regressionCannotValidate.ok).toBe(false);
    expect(registry.count()).toBe(1);

    const reopened = createDurableCandidateVersionRegistry({ filePath, now: () => LATER });
    expect(reopened.ok).toBe(true);
    if (!reopened.ok) return;
    expect(reopened.data.count()).toBe(1);
    expect(reopened.data.get(first.data.versionId)?.state).toBe("REGRESSED");
    expect(reopened.data.verify()).toBe(true);
  });

  it("fails closed on duplicate record ids or tampered history", () => {
    const directory = makeDirectory();
    const filePath = path.join(directory, "candidates.json");
    const opened = createDurableCandidateVersionRegistry({ filePath, now: () => NOW });
    expect(opened.ok).toBe(true);
    if (!opened.ok) return;
    expect(
      opened.data.register({
        proposalId: "prop-durable-1",
        proposalHash: "2".repeat(64),
        candidateHash: "c".repeat(64),
        evidenceRefIds: ["durable-proposal-evidence"],
        now: NOW,
      }).ok
    ).toBe(true);

    const snapshot = JSON.parse(fs.readFileSync(filePath, "utf8")) as {
      records: Array<{
        current: { state: string };
        history: Array<{ state: string }>;
        recordHash: string;
      }>;
    };
    expect(snapshot.records.length).toBe(1);
    expect(validateCandidateHistoryRecord(snapshot.records[0]).ok).toBe(true);

    duplicateSnapshotRecord(filePath, "candidate-history");
    const duplicate = createDurableCandidateVersionRegistry({ filePath, now: () => NOW });
    expect(duplicate.ok).toBe(false);
    if (!duplicate.ok) expect(duplicate.error.code).toBe("CORRUPTION");
  });
});

describe("M12.5 durable evaluation repository", () => {
  it("persists immutable criteria and verdicts across restart", () => {
    const directory = makeDirectory();
    const filePath = path.join(directory, "evaluations.json");
    const { proposal, criteria, experiment, verdict } = setupEvaluated();
    const opened = createDurableEvaluationRepository({
      filePath,
      now: () => LATER,
    });
    expect(opened.ok).toBe(true);
    if (!opened.ok) return;
    const repository = opened.data;

    const savedCriteria = repository.saveCriteria(criteria, proposal);
    expect(savedCriteria.ok).toBe(true);
    expect(validateFrozenCriteriaRecord(criteria).ok).toBe(true);
    expect(verifyFrozenCriteria(criteria)).toBe(true);
    const duplicateCriteria = repository.saveCriteria(criteria, proposal);
    expect(duplicateCriteria.ok).toBe(false);
    if (!duplicateCriteria.ok) expect(duplicateCriteria.error.code).toBe("DUPLICATE");

    const alternateCriteria = createFrozenCriteria(proposal, {
      criteriaId: "crit-durable-2",
      createdAt: NOW,
    });
    if (!alternateCriteria.ok) throw new Error(alternateCriteria.error.message);
    const secondCriteria = repository.saveCriteria(alternateCriteria.data, proposal);
    expect(secondCriteria.ok).toBe(false);
    if (!secondCriteria.ok) expect(secondCriteria.error.code).toBe("DUPLICATE");

    const savedVerdict = repository.saveVerdict(verdict, criteria, experiment);
    expect(savedVerdict.ok).toBe(true);
    expect(validateEvaluationVerdictRecord(verdict).ok).toBe(true);
    expect(verifyEvaluationVerdict(verdict)).toBe(true);
    const duplicateVerdict = repository.saveVerdict(verdict, criteria, experiment);
    expect(duplicateVerdict.ok).toBe(false);
    if (!duplicateVerdict.ok) expect(duplicateVerdict.error.code).toBe("DUPLICATE");

    const { contentHash: ignoredHash, ...base } = verdict;
    void ignoredHash;
    const alteredVerdict: EvaluationVerdict = {
      ...base,
      reasons: ["alternate rationale"],
      contentHash: hashExcluding(
        { ...base, reasons: ["alternate rationale"] } as unknown as Record<string, unknown>,
        ["contentHash"]
      ),
    };
    const duplicateExperiment = repository.saveVerdict(
      alteredVerdict,
      criteria,
      experiment
    );
    expect(duplicateExperiment.ok).toBe(false);
    if (!duplicateExperiment.ok) {
      expect(duplicateExperiment.error.code).toBe("DUPLICATE");
    }

    const reopened = createDurableEvaluationRepository({
      filePath,
      now: () => LATER,
    });
    expect(reopened.ok).toBe(true);
    if (!reopened.ok) return;
    const restored = reopened.data;
    expect(restored.recoveredFromBackup).toBe(false);
    expect(restored.countCriteria()).toBe(1);
    expect(restored.countVerdicts()).toBe(1);
    expect(restored.getCriteria(criteria.criteriaId)?.contentHash).toBe(
      criteria.contentHash
    );
    expect(restored.criteriaForProposal(proposal.proposalId)?.criteriaId).toBe(
      criteria.criteriaId
    );
    expect(restored.getVerdict(verdict.contentHash)?.contentHash).toBe(
      verdict.contentHash
    );
    expect(restored.verdictForExperiment(experiment.experimentId)?.contentHash).toBe(
      verdict.contentHash
    );
    expect(restored.verify()).toBe(true);
  });

  it("rejects mismatched, unbound or untrusted evaluation records", () => {
    const directory = makeDirectory();
    const filePath = path.join(directory, "evaluations.json");
    const { proposal, criteria, experiment, verdict } = setupEvaluated();
    const opened = createDurableEvaluationRepository({ filePath, now: () => LATER });
    expect(opened.ok).toBe(true);
    if (!opened.ok) return;
    const repository = opened.data;

    const draft = makeProposal();
    const draftSave = repository.saveCriteria(criteria, draft);
    expect(draftSave.ok).toBe(false);
    if (!draftSave.ok) expect(draftSave.error.code).toBe("CONFLICT");

    const otherValidated = advance(makeProposal({ proposalId: "prop-durable-other" }), [
      "VALIDATED",
    ]);
    const otherCriteria = createFrozenCriteria(otherValidated, {
      criteriaId: "crit-durable-other",
      createdAt: NOW,
    });
    if (!otherCriteria.ok) throw new Error(otherCriteria.error.message);
    const mismatchedProposal = repository.saveCriteria(
      otherCriteria.data,
      proposal
    );
    expect(mismatchedProposal.ok).toBe(false);
    if (!mismatchedProposal.ok) {
      expect(mismatchedProposal.error.code).toBe("VALIDATION_FAILED");
    }
    expect(repository.saveCriteria(criteria, proposal).ok).toBe(true);

    const missingCriteria = repository.saveVerdict(verdict, otherCriteria.data, experiment);
    expect(missingCriteria.ok).toBe(false);
    if (!missingCriteria.ok) expect(missingCriteria.error.code).toBe("CONFLICT");

    const mismatchedExperimentHash = makeExperimentFor(proposal, criteria, {
      criteriaHash: "0".repeat(64),
    });
    expect(
      repository.saveVerdict(verdict, criteria, mismatchedExperimentHash).ok
    ).toBe(false);

    const mismatchedExperimentProposal = makeExperimentFor(proposal, criteria, {
      proposalId: "prop-durable-other",
    });
    expect(
      repository.saveVerdict(verdict, criteria, mismatchedExperimentProposal).ok
    ).toBe(false);

    const simulatedExperiment = makeExperimentFor(proposal, criteria, {
      executionMode: "simulated",
    });
    const { contentHash: originalVerdictHash, ...originalVerdictBase } = verdict;
    void originalVerdictHash;
    const simulatedVerdictBase = {
      ...originalVerdictBase,
      experimentHash: simulatedExperiment.contentHash,
    };
    const simulatedVerdict: EvaluationVerdict = {
      ...simulatedVerdictBase,
      contentHash: hashExcluding(
        simulatedVerdictBase as unknown as Record<string, unknown>,
        ["contentHash"]
      ),
    };
    const simulated = repository.saveVerdict(
      simulatedVerdict,
      criteria,
      simulatedExperiment
    );
    expect(simulated.ok).toBe(false);
    if (!simulated.ok) expect(simulated.error.code).toBe("UNAUTHORIZED");

    const tamperedCriteria = { ...criteria, required: ["changed"] };
    expect(repository.saveVerdict(verdict, tamperedCriteria, experiment).ok).toBe(false);
    expect(validateFrozenCriteriaRecord(tamperedCriteria).ok).toBe(false);

    const tamperedVerdict = { ...verdict, reasons: ["tampered"] };
    expect(
      repository.saveVerdict(tamperedVerdict, criteria, experiment).ok
    ).toBe(false);
    expect(validateEvaluationVerdictRecord(tamperedVerdict).ok).toBe(false);
    expect(repository.countCriteria()).toBe(1);
    expect(repository.countVerdicts()).toBe(0);
  });
});

describe("M12.5 durable authorization repository", () => {
  it("persists human decisions, consumes once and rejects replay after restart", () => {
    const directory = makeDirectory();
    const filePath = path.join(directory, "authorizations.json");
    const opened = createDurableAuthorizationRepository({
      filePath,
      now: () => NOW,
    });
    expect(opened.ok).toBe(true);
    if (!opened.ok) return;
    const repository = opened.data;

    const request = makeAuthorizationRequest({
      requestId: "auth-durable-1",
      requiredRoles: ["architect", "user"],
    });
    expect(repository.saveRequest(request, NOW).ok).toBe(true);
    const duplicate = repository.saveRequest(request, NOW);
    expect(duplicate.ok).toBe(false);
    if (!duplicate.ok) expect(duplicate.error.code).toBe("DUPLICATE");

    const userDecision = makeAuthorizationDecision(request, {
      decisionId: "decision-user",
      role: "user",
      approver: HUMAN_USER,
      decidedAt: NOW,
    });
    const firstDecision = repository.recordDecision(userDecision, NOW);
    expect(firstDecision.ok).toBe(true);
    if (firstDecision.ok) {
      expect(firstDecision.data.request.status).toBe("PENDING");
    }

    const duplicateDecision = repository.recordDecision(userDecision, NOW);
    expect(duplicateDecision.ok).toBe(false);
    if (!duplicateDecision.ok) {
      expect(["DUPLICATE", "CONFLICT"]).toContain(duplicateDecision.error.code);
    }

    const architectDecision = makeAuthorizationDecision(request, {
      decisionId: "decision-architect",
      role: "architect",
      approver: HUMAN_ARCHITECT,
      decidedAt: NOW,
    });
    const secondDecision = repository.recordDecision(architectDecision, NOW);
    expect(secondDecision.ok).toBe(true);
    if (secondDecision.ok) {
      expect(secondDecision.data.request.status).toBe("APPROVED");
    }

    const reopened = createDurableAuthorizationRepository({
      filePath,
      now: () => NOW,
    });
    expect(reopened.ok).toBe(true);
    if (!reopened.ok) return;
    const restored = reopened.data;
    expect(restored.recoveredFromBackup).toBe(false);
    expect(restored.count()).toBe(1);
    expect(restored.getRequest(request.requestId)?.status).toBe("APPROVED");
    expect(restored.getDecisions(request.requestId)).toHaveLength(2);
    expect(restored.verify()).toBe(true);
    expect(validateDurableAuthorizationRecord(restored.getRecord(request.requestId)).ok).toBe(
      true
    );

    const assessment = restored.assess(request.requestId, NOW);
    expect(assessment.ok).toBe(true);
    if (assessment.ok) {
      expect(assessment.data.authorized).toBe(true);
      if (assessment.data.authorized) {
        expect(assessment.data.approvedRoles).toEqual(
          expect.arrayContaining(["architect", "user"])
        );
      }
    }

    const consumed = restored.consume(request.requestId, NOW);
    expect(consumed.ok).toBe(true);
    if (consumed.ok) expect(consumed.data.status).toBe("CONSUMED");

    const reopenedAgain = createDurableAuthorizationRepository({
      filePath,
      now: () => NOW,
    });
    expect(reopenedAgain.ok).toBe(true);
    if (!reopenedAgain.ok) return;
    const finalRepository = reopenedAgain.data;
    expect(finalRepository.getRequest(request.requestId)?.status).toBe("CONSUMED");
    expect(finalRepository.getRecord(request.requestId)?.consumedAt).toBe(NOW);
    const reassessed = finalRepository.assess(request.requestId, NOW);
    expect(reassessed.ok).toBe(true);
    if (reassessed.ok) {
      expect(reassessed.data.authorized).toBe(false);
      if (!reassessed.data.authorized) {
        expect(reassessed.data.reason).toContain("consumed");
      }
    }
    const replayConsume = finalRepository.consume(request.requestId, NOW);
    expect(replayConsume.ok).toBe(false);
    if (!replayConsume.ok) expect(replayConsume.error.code).toBe("CONFLICT");
    const replayAuto = finalRepository.authorizeAndConsume(request.requestId, NOW);
    expect(replayAuto.ok).toBe(true);
    if (replayAuto.ok) expect(replayAuto.data.authorized).toBe(false);
  });

  it("preserves denied, expired, invalidated and pending states", () => {
    const directory = makeDirectory();
    const filePath = path.join(directory, "authorizations.json");
    const opened = createDurableAuthorizationRepository({
      filePath,
      now: () => NOW,
    });
    expect(opened.ok).toBe(true);
    if (!opened.ok) return;
    const repository = opened.data;

    const pending = makeAuthorizationRequest({ requestId: "auth-pending" });
    expect(repository.saveRequest(pending, NOW).ok).toBe(true);

    const denied = makeAuthorizationRequest({ requestId: "auth-denied" });
    expect(repository.saveRequest(denied, NOW).ok).toBe(true);
    const deniedDecision = makeAuthorizationDecision(denied, {
      decisionId: "decision-denied",
      approver: HUMAN_USER,
      decision: "DENIED",
      decidedAt: NOW,
    });
    const deniedResult = repository.recordDecision(deniedDecision, NOW);
    expect(deniedResult.ok).toBe(true);
    if (deniedResult.ok) expect(deniedResult.data.request.status).toBe("DENIED");
    expect(repository.consume(denied.requestId, NOW).ok).toBe(false);
    expect(
      repository.recordDecision(
        makeAuthorizationDecision(denied, {
          decisionId: "decision-after-denial",
          approver: HUMAN_USER,
          decidedAt: NOW,
        }),
        NOW
      ).ok
    ).toBe(false);

    const expiring = makeAuthorizationRequest({
      requestId: "auth-expiring",
      expiresAt: "2026-12-05T00:01:00.000Z",
    });
    expect(repository.saveRequest(expiring, NOW).ok).toBe(true);
    expect(repository.expire(expiring.requestId, NOW).ok).toBe(false);
    expect(
      repository.recordDecision(
        makeAuthorizationDecision(expiring, {
          decisionId: "decision-expired",
          approver: HUMAN_USER,
          decidedAt: NOW,
        }),
        "2026-12-05T00:01:00.000Z"
      ).ok
    ).toBe(false);
    const expiredResult = repository.expire(
      expiring.requestId,
      "2026-12-05T00:01:00.000Z"
    );
    expect(expiredResult.ok).toBe(true);
    if (expiredResult.ok) expect(expiredResult.data.status).toBe("EXPIRED");

    const invalidatable = makeAuthorizationRequest({ requestId: "auth-invalidated" });
    expect(repository.saveRequest(invalidatable, NOW).ok).toBe(true);
    const invalidatedResult = repository.invalidate(invalidatable.requestId, NOW);
    expect(invalidatedResult.ok).toBe(true);
    if (invalidatedResult.ok) {
      expect(invalidatedResult.data.status).toBe("INVALIDATED");
    }
    expect(repository.invalidate(invalidatable.requestId, NOW).ok).toBe(false);
    expect(
      repository.recordDecision(
        makeAuthorizationDecision(invalidatable, {
          decisionId: "decision-invalidated",
          approver: HUMAN_USER,
          decidedAt: NOW,
        }),
        NOW
      ).ok
    ).toBe(false);
    expect(repository.consume(invalidatable.requestId, NOW).ok).toBe(false);

    const reopened = createDurableAuthorizationRepository({
      filePath,
      now: () => NOW,
    });
    expect(reopened.ok).toBe(true);
    if (!reopened.ok) return;
    const restored = reopened.data;
    expect(restored.count()).toBe(4);
    expect(restored.getRequest(pending.requestId)?.status).toBe("PENDING");
    expect(restored.getRequest(denied.requestId)?.status).toBe("DENIED");
    expect(restored.getRequest(expiring.requestId)?.status).toBe("EXPIRED");
    expect(restored.getRequest(invalidatable.requestId)?.status).toBe("INVALIDATED");
    expect(restored.verify()).toBe(true);
  });

  it("rejects non-human approvals, self-approval and missing human roles", () => {
    const directory = makeDirectory();
    const filePath = path.join(directory, "authorizations.json");
    const opened = createDurableAuthorizationRepository({ filePath, now: () => NOW });
    expect(opened.ok).toBe(true);
    if (!opened.ok) return;
    const repository = opened.data;

    const noUserRole = makeAuthorizationRequest({
      requestId: "auth-no-user",
      requiredRoles: ["architect"],
    });
    const noUserSave = repository.saveRequest(noUserRole, NOW);
    expect(noUserSave.ok).toBe(false);
    if (!noUserSave.ok) expect(noUserSave.error.code).toBe("VALIDATION_FAILED");

    const request = makeAuthorizationRequest({ requestId: "auth-human-only" });
    expect(repository.saveRequest(request, NOW).ok).toBe(true);
    const aiDecision = makeAuthorizationDecision(request, {
      decisionId: "decision-ai",
      approver: AI_EVALUATOR,
      decidedAt: NOW,
    });
    const aiResult = repository.recordDecision(aiDecision, NOW);
    expect(aiResult.ok).toBe(false);
    if (!aiResult.ok) expect(aiResult.error.code).toBe("VALIDATION_FAILED");

    const selfRequest = makeAuthorizationRequest({
      requestId: "auth-self",
      requestedBy: HUMAN_USER,
    });
    expect(repository.saveRequest(selfRequest, NOW).ok).toBe(true);
    const selfDecision = makeAuthorizationDecision(selfRequest, {
      decisionId: "decision-self",
      approver: HUMAN_USER,
      decidedAt: NOW,
    });
    expect(repository.recordDecision(selfDecision, NOW).ok).toBe(false);
    expect(repository.getDecisions(request.requestId)).toHaveLength(0);
  });

  it("serializes concurrent decision writers and detects duplicate record ids", () => {
    const directory = makeDirectory();
    const filePath = path.join(directory, "authorizations.json");
    const firstHandle = createDurableAuthorizationRepository({
      filePath,
      now: () => NOW,
    });
    const secondHandle = createDurableAuthorizationRepository({
      filePath,
      now: () => NOW,
    });
    expect(firstHandle.ok).toBe(true);
    expect(secondHandle.ok).toBe(true);
    if (!firstHandle.ok || !secondHandle.ok) return;

    const request = makeAuthorizationRequest({
      requestId: "auth-concurrent",
      requiredRoles: ["architect", "user"],
    });
    expect(firstHandle.data.saveRequest(request, NOW).ok).toBe(true);
    const userDecision = makeAuthorizationDecision(request, {
      decisionId: "decision-concurrent-user",
      role: "user",
      approver: HUMAN_USER,
      decidedAt: NOW,
    });
    const architectDecision = makeAuthorizationDecision(request, {
      decisionId: "decision-concurrent-architect",
      role: "architect",
      approver: HUMAN_ARCHITECT,
      decidedAt: NOW,
    });
    expect(secondHandle.data.recordDecision(userDecision, NOW).ok).toBe(true);
    expect(firstHandle.data.recordDecision(architectDecision, NOW).ok).toBe(true);
    expect(firstHandle.data.getRequest(request.requestId)?.status).toBe("APPROVED");
    expect(firstHandle.data.getDecisions(request.requestId)).toHaveLength(2);

    duplicateSnapshotRecord(filePath, "authorization");
    const duplicate = createDurableAuthorizationRepository({
      filePath,
      now: () => NOW,
    });
    expect(duplicate.ok).toBe(false);
    if (!duplicate.ok) expect(duplicate.error.code).toBe("CORRUPTION");
  });
});

describe("M12.5 durable append-only evolution ledger", () => {
  it("persists a verified hash chain across restart without mutation APIs", () => {
    const directory = makeDirectory();
    const filePath = path.join(directory, "ledger.json");
    const opened = createDurableEvolutionLedger({ filePath, now: () => NOW });
    expect(opened.ok).toBe(true);
    if (!opened.ok) return;
    const ledger = opened.data;
    expect((ledger as unknown as Record<string, unknown>).update).toBeUndefined();
    expect((ledger as unknown as Record<string, unknown>).delete).toBeUndefined();
    expect((ledger as unknown as Record<string, unknown>).remove).toBeUndefined();
    expect((ledger as unknown as Record<string, unknown>).clear).toBeUndefined();

    const first = ledger.append({
      kind: "PROPOSAL",
      subjectId: "prop-durable-1",
      subjectHash: "2".repeat(64),
      payloadHash: "a".repeat(64),
      recordedAt: NOW,
    });
    const second = ledger.append({
      kind: "VERDICT",
      subjectId: "prop-durable-1",
      subjectHash: "2".repeat(64),
      payloadHash: "b".repeat(64),
      recordedAt: LATER,
    });
    expect(first.ok).toBe(true);
    expect(second.ok).toBe(true);
    if (!first.ok || !second.ok) return;
    expect(first.data.sequence).toBe(0);
    expect(second.data.sequence).toBe(1);
    expect(second.data.previousHash).toBe(first.data.integrityHash);
    expect(verifyEvolutionLedgerEntries(ledger.list())).toBe(true);
    expect(ledger.verify()).toBe(true);

    const reopened = createDurableEvolutionLedger({ filePath, now: () => LATER });
    expect(reopened.ok).toBe(true);
    if (!reopened.ok) return;
    const restored = reopened.data;
    expect(restored.recoveredFromBackup).toBe(false);
    expect(restored.count()).toBe(2);
    expect(restored.list().map((entry) => entry.sequence)).toEqual([0, 1]);
    expect(restored.head()?.integrityHash).toBe(second.data.integrityHash);
    expect(restored.verify()).toBe(true);
    const anchor = restored.anchor();
    expect(anchor.anchored).toBe(true);
    expect(anchor.totalRecords).toBe(2);
    expect(anchor.headHash).toBe(second.data.integrityHash);

    const backwards = restored.append({
      kind: "OUTCOME",
      subjectId: "prop-durable-1",
      subjectHash: "2".repeat(64),
      payloadHash: "c".repeat(64),
      recordedAt: "2026-12-04T00:00:00.000Z",
    });
    expect(backwards.ok).toBe(false);
    expect(
      restored.append({
        kind: "OUTCOME",
        subjectId: "prop-durable-1",
        subjectHash: "not-a-hash",
        payloadHash: "c".repeat(64),
        recordedAt: LATER,
      }).ok
    ).toBe(false);
    expect(restored.count()).toBe(2);
  });

  it("recovers a verified backup after primary corruption and detects interrupted writes", () => {
    const directory = makeDirectory();
    const filePath = path.join(directory, "ledger.json");
    const opened = createDurableEvolutionLedger({ filePath, now: () => NOW });
    expect(opened.ok).toBe(true);
    if (!opened.ok) return;
    const ledger = opened.data;
    expect(
      ledger.append({
        kind: "PROPOSAL",
        subjectId: "prop-durable-1",
        subjectHash: "2".repeat(64),
        payloadHash: "a".repeat(64),
        recordedAt: NOW,
      }).ok
    ).toBe(true);
    expect(
      ledger.append({
        kind: "OUTCOME",
        subjectId: "prop-durable-1",
        subjectHash: "2".repeat(64),
        payloadHash: "b".repeat(64),
        recordedAt: LATER,
      }).ok
    ).toBe(true);
    expect(fs.existsSync(`${filePath}.bak`)).toBe(true);

    fs.writeFileSync(filePath, "{truncated", "utf8");
    const tempPath = `${filePath}.${process.pid}.interrupted.tmp`;
    fs.writeFileSync(tempPath, '{"partial":true', "utf8");
    const inspection = inspectEvolutionStorage(filePath);
    expect(inspection.primaryPresent).toBe(true);
    expect(inspection.backupPresent).toBe(true);
    expect(inspection.incompleteWrites).toContain(path.basename(tempPath));

    const recovered = createDurableEvolutionLedger({ filePath, now: () => LATER });
    expect(recovered.ok).toBe(true);
    if (!recovered.ok) return;
    expect(recovered.data.recoveredFromBackup).toBe(true);
    expect(recovered.data.count()).toBe(1);
    expect(recovered.data.list()[0].sequence).toBe(0);
    expect(recovered.data.verify()).toBe(true);

    expect(
      recovered.data.append({
        kind: "OUTCOME",
        subjectId: "prop-durable-1",
        subjectHash: "2".repeat(64),
        payloadHash: "c".repeat(64),
        recordedAt: LATER,
      }).ok
    ).toBe(true);
    expect(recovered.data.count()).toBe(2);

    fs.writeFileSync(filePath, "{corrupt-again", "utf8");
    const recoveredAgain = createDurableEvolutionLedger({
      filePath,
      now: () => LATER,
    });
    expect(recoveredAgain.ok).toBe(true);
    if (!recoveredAgain.ok) return;
    expect(recoveredAgain.data.recoveredFromBackup).toBe(true);
    expect(recoveredAgain.data.count()).toBe(1);
  });

  it("recovers when the primary is missing after a partial write", () => {
    const directory = makeDirectory();
    const filePath = path.join(directory, "ledger.json");
    const opened = createDurableEvolutionLedger({ filePath, now: () => NOW });
    expect(opened.ok).toBe(true);
    if (!opened.ok) return;
    expect(
      opened.data.append({
        kind: "PROPOSAL",
        subjectId: "prop-durable-1",
        subjectHash: "2".repeat(64),
        payloadHash: "a".repeat(64),
        recordedAt: NOW,
      }).ok
    ).toBe(true);
    expect(
      opened.data.append({
        kind: "OUTCOME",
        subjectId: "prop-durable-1",
        subjectHash: "2".repeat(64),
        payloadHash: "b".repeat(64),
        recordedAt: LATER,
      }).ok
    ).toBe(true);
    fs.renameSync(filePath, tempPathFor(filePath));

    const recovered = createDurableEvolutionLedger({ filePath, now: () => LATER });
    expect(recovered.ok).toBe(true);
    if (!recovered.ok) return;
    expect(recovered.data.recoveredFromBackup).toBe(true);
    expect(recovered.data.count()).toBe(1);
    expect(recovered.data.verify()).toBe(true);
  });

  it("fails closed on missing or invalid backups and malformed snapshots", () => {
    const directory = makeDirectory();
    const filePath = path.join(directory, "ledger.json");
    const opened = createDurableEvolutionLedger({ filePath, now: () => NOW });
    expect(opened.ok).toBe(true);
    if (!opened.ok) return;
    expect(
      opened.data.append({
        kind: "PROPOSAL",
        subjectId: "prop-durable-1",
        subjectHash: "2".repeat(64),
        payloadHash: "a".repeat(64),
        recordedAt: NOW,
      }).ok
    ).toBe(true);
    fs.writeFileSync(filePath, "{corrupt", "utf8");
    const noBackup = createDurableEvolutionLedger({ filePath, now: () => NOW });
    expect(noBackup.ok).toBe(false);
    if (!noBackup.ok) expect(noBackup.error.code).toBe("CORRUPTION");

    const secondPath = path.join(directory, "ledger-two.json");
    const secondOpened = createDurableEvolutionLedger({
      filePath: secondPath,
      now: () => NOW,
    });
    expect(secondOpened.ok).toBe(true);
    if (!secondOpened.ok) return;
    expect(
      secondOpened.data.append({
        kind: "PROPOSAL",
        subjectId: "prop-durable-1",
        subjectHash: "2".repeat(64),
        payloadHash: "a".repeat(64),
        recordedAt: NOW,
      }).ok
    ).toBe(true);
    expect(
      secondOpened.data.append({
        kind: "OUTCOME",
        subjectId: "prop-durable-1",
        subjectHash: "2".repeat(64),
        payloadHash: "b".repeat(64),
        recordedAt: LATER,
      }).ok
    ).toBe(true);
    fs.writeFileSync(secondPath, "{corrupt", "utf8");
    fs.writeFileSync(`${secondPath}.bak`, "{also-corrupt", "utf8");
    const invalidBackup = createDurableEvolutionLedger({
      filePath: secondPath,
      now: () => NOW,
    });
    expect(invalidBackup.ok).toBe(false);
    if (!invalidBackup.ok) expect(invalidBackup.error.code).toBe("CORRUPTION");

    const sequencePath = path.join(directory, "ledger-sequence.json");
    const first = chainEntry(0, "0".repeat(64), NOW, "a".repeat(64));
    const gap = chainEntry(2, first.integrityHash, LATER, "b".repeat(64));
    const gapSnapshot = createSnapshotEnvelope({
      store: "evolution-ledger",
      generation: 1,
      createdAt: NOW,
      updatedAt: LATER,
      records: [first, gap],
    });
    fs.writeFileSync(sequencePath, `${JSON.stringify(gapSnapshot)}\n`, "utf8");
    const sequenceMismatch = createDurableEvolutionLedger({
      filePath: sequencePath,
      now: () => NOW,
    });
    expect(sequenceMismatch.ok).toBe(false);
    if (!sequenceMismatch.ok) {
      expect(sequenceMismatch.error.code).toBe("CORRUPTION");
    }

    const hashPath = path.join(directory, "ledger-hash.json");
    const brokenLink = chainEntry(
      1,
      "f".repeat(64),
      LATER,
      "b".repeat(64)
    );
    const hashSnapshot = createSnapshotEnvelope({
      store: "evolution-ledger",
      generation: 1,
      createdAt: NOW,
      updatedAt: LATER,
      records: [first, brokenLink],
    });
    fs.writeFileSync(hashPath, `${JSON.stringify(hashSnapshot)}\n`, "utf8");
    const hashMismatch = createDurableEvolutionLedger({
      filePath: hashPath,
      now: () => NOW,
    });
    expect(hashMismatch.ok).toBe(false);
    if (!hashMismatch.ok) expect(hashMismatch.error.code).toBe("CORRUPTION");
    expect(verifyEvolutionLedgerEntries([first, brokenLink])).toBe(false);
  });

  it("allows one writer per lock and preserves concurrent appends", () => {
    const directory = makeDirectory();
    const filePath = path.join(directory, "ledger.json");
    const firstHandle = createDurableEvolutionLedger({ filePath, now: () => NOW });
    const secondHandle = createDurableEvolutionLedger({ filePath, now: () => NOW });
    expect(firstHandle.ok).toBe(true);
    expect(secondHandle.ok).toBe(true);
    if (!firstHandle.ok || !secondHandle.ok) return;

    const first = firstHandle.data.append({
      kind: "PROPOSAL",
      subjectId: "prop-durable-1",
      subjectHash: "2".repeat(64),
      payloadHash: "a".repeat(64),
      recordedAt: NOW,
    });
    expect(first.ok).toBe(true);
    const second = secondHandle.data.append({
      kind: "VERDICT",
      subjectId: "prop-durable-1",
      subjectHash: "2".repeat(64),
      payloadHash: "b".repeat(64),
      recordedAt: LATER,
    });
    expect(second.ok).toBe(true);
    if (!first.ok || !second.ok) return;
    expect(second.data.sequence).toBe(1);
    expect(second.data.previousHash).toBe(first.data.integrityHash);

    const reopened = createDurableEvolutionLedger({ filePath, now: () => LATER });
    expect(reopened.ok).toBe(true);
    if (!reopened.ok) return;
    expect(reopened.data.count()).toBe(2);
    expect(reopened.data.verify()).toBe(true);

    const lockedPath = path.join(directory, "ledger-locked.json");
    const lockedHandle = createDurableEvolutionLedger({
      filePath: lockedPath,
      now: () => NOW,
      lockTimeoutMs: 1,
    });
    expect(lockedHandle.ok).toBe(true);
    if (!lockedHandle.ok) return;
    expect(
      lockedHandle.data.append({
        kind: "PROPOSAL",
        subjectId: "prop-durable-1",
        subjectHash: "2".repeat(64),
        payloadHash: "a".repeat(64),
        recordedAt: NOW,
      }).ok
    ).toBe(true);
    fs.writeFileSync(`${lockedPath}.lock`, "other-writer\n", "utf8");
    const blocked = lockedHandle.data.append({
      kind: "OUTCOME",
      subjectId: "prop-durable-1",
      subjectHash: "2".repeat(64),
      payloadHash: "b".repeat(64),
      recordedAt: LATER,
    });
    expect(blocked.ok).toBe(false);
    if (!blocked.ok) expect(blocked.error.code).toBe("LOCK_TIMEOUT");
    expect(lockedHandle.data.count()).toBe(1);
    fs.rmSync(`${lockedPath}.lock`, { force: true });
    expect(
      lockedHandle.data.append({
        kind: "OUTCOME",
        subjectId: "prop-durable-1",
        subjectHash: "2".repeat(64),
        payloadHash: "b".repeat(64),
        recordedAt: LATER,
      }).ok
    ).toBe(true);
  });

  it("rejects ledger overflow and accepts M12.4-compatible inputs", () => {
    const directory = makeDirectory();
    const filePath = path.join(directory, "ledger-small.json");
    const opened = createDurableEvolutionLedger({
      filePath,
      capacity: 2,
      now: () => NOW,
    });
    expect(opened.ok).toBe(true);
    if (!opened.ok) return;
    expect(
      opened.data.append({
        kind: "PROPOSAL",
        subjectId: "prop-durable-1",
        subjectHash: "2".repeat(64),
        payloadHash: "a".repeat(64),
        recordedAt: NOW,
      }).ok
    ).toBe(true);
    expect(
      opened.data.append({
        kind: "VERDICT",
        subjectId: "prop-durable-1",
        subjectHash: "2".repeat(64),
        payloadHash: "b".repeat(64),
        recordedAt: LATER,
      }).ok
    ).toBe(true);
    const full = opened.data.append({
      kind: "OUTCOME",
      subjectId: "prop-durable-1",
      subjectHash: "2".repeat(64),
      payloadHash: "c".repeat(64),
      recordedAt: LATER,
    });
    expect(full.ok).toBe(false);
    if (!full.ok) expect(full.error.code).toBe("LIMIT_EXCEEDED");
    expect(
      validateCandidateHistoryRecord({
        versionId: "candver-1",
        current: {},
        history: [],
        recordHash: "0".repeat(64),
      }).ok
    ).toBe(false);
    expect(verifyCandidateVersion(null)).toBe(false);
    expect(HUMAN_SECURITY.kind).toBe("human");
    expect(AI_ACTOR.kind).toBe("ai");
  });
});

function tempPathFor(filePath: string): string {
  return `${filePath}.${process.pid}.123.tmp`;
}
