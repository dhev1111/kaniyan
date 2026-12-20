/**
 * M11.3 — Security boundary & durability verification.
 *
 * Tests are written against the secure expectation so that the pre-fix code
 * fails on the reproduced vulnerabilities and the hardened code passes.
 */

import { createApprovalStore } from "@/lib/capabilities/approvals";
import {
  M11_AUDIT_TEST_SEAM,
  activateCandidate,
  createApprovalGateway,
  createIsolatedWorkspace,
  createM11AuditLayer,
  createPermitAuthority,
  createRepositoryStore,
  createSelfImprovementPipeline,
  createVersionRegistry,
  isSecurityRootPath,
  rollbackCandidate,
  transitionCandidate,
  validateSecurity,
} from "@/lib/m11";
import type {
  ActivationInput,
  CandidateState,
  CheckpointRecord,
  EvaluationReport,
  ImprovementCandidate,
  M11AuditEntry,
  RepositoryStore,
  ReviewReport,
  SecurityReport,
  TestReport,
  VersionRegistry,
} from "@/lib/m11";
import {
  AI_ACTOR,
  DEFAULT_CHANGES,
  HUMAN_USER,
  REVIEWER,
  makeCandidate,
  makeHandoff,
} from "./fixtures";

const NOW = new Date().toISOString();

function toApproved(candidate: ImprovementCandidate): ImprovementCandidate {
  const states: CandidateState[] = [
    "EVALUATED",
    "STAGED",
    "TESTED",
    "SECURITY_APPROVED",
    "REVIEW_APPROVED",
    "AWAITING_APPROVAL",
    "APPROVED",
  ];
  let current = candidate;
  for (const state of states) {
    const result = transitionCandidate(current, state);
    if (!result.ok) throw new Error(result.error.message);
    current = result.data;
  }
  return current;
}

function happyArtifacts(candidate: ImprovementCandidate) {
  const evaluation: EvaluationReport = {
    status: "SUCCESS",
    confidence: 0.8,
    coverage: 1,
    evaluationId: "eval-1",
    criteriaResults: [{ criterionId: "c1", met: true, score: 1 }],
    evidenceRefs: [],
    evaluatedAt: NOW,
  };
  const testReport: TestReport = { passed: true, total: 1, failed: 0, results: [], ranAt: NOW };
  const securityReport: SecurityReport = { valid: true, findings: [], checkedAt: NOW };
  const review: ReviewReport = {
    decision: "APPROVED",
    reviewer: REVIEWER,
    findings: [],
    reviewedAt: NOW,
  };
  const approval = {
    candidateId: candidate.candidateId,
    ticketId: "appr-1",
    requester: candidate.createdBy,
    requiredRoles: [...candidate.requiredApprovals],
    roleApprovals: [{ role: "user", approver: HUMAN_USER, approvedAt: NOW }],
    status: "approved" as const,
    createdAt: NOW,
    resolvedAt: NOW,
  };
  return { evaluation, testReport, securityReport, review, approval };
}

function makeInput(
  candidate: ImprovementCandidate,
  isolated: ActivationInput["isolated"],
  overrides: Partial<ActivationInput> = {}
): ActivationInput {
  return {
    candidate,
    isolated,
    ...happyArtifacts(candidate),
    environment: "development",
    ...overrides,
  };
}

function activationDeps(approvalStore?: ReturnType<typeof createApprovalStore>) {
  const authority = createPermitAuthority();
  const store = createRepositoryStore({}, authority);
  const versions = createVersionRegistry();
  const checkpoints = new Map<string, CheckpointRecord>();
  return { store, versions, permitAuthority: authority, checkpoints, approvalStore };
}

function isolatedFor(store: RepositoryStore, candidate: ImprovementCandidate) {
  const isolated = createIsolatedWorkspace(store.snapshot());
  const applied = isolated.apply(candidate.changes);
  if (!applied.ok) throw new Error(applied.error.message);
  return isolated;
}

type AuditSeam = (mutator: (entries: M11AuditEntry[]) => void) => void;

function tamperAudit(
  layer: ReturnType<typeof createM11AuditLayer>,
  mutate: (entries: M11AuditEntry[]) => void
): void {
  const seam = (layer as unknown as Record<symbol, AuditSeam>)[M11_AUDIT_TEST_SEAM];
  seam(mutate);
}

describe("M11.3 vulnerability — M11 enforcement modules are outside the security root", () => {
  const enforcementModules = [
    "src/lib/m11/activation.ts",
    "src/lib/m11/rollback.ts",
    "src/lib/m11/workspace.ts",
    "src/lib/m11/candidate.ts",
    "src/lib/m11/versions.ts",
    "src/lib/m11/audit.ts",
    "src/lib/m11/pipeline.ts",
    "src/lib/m11/evaluation.ts",
    "src/lib/m11/test-runner.ts",
    "src/lib/m11/reviewer.ts",
    "src/lib/m11/monitoring.ts",
    "src/lib/m11/paths.ts",
    "src/lib/m11/types.ts",
    "src/lib/m11/index.ts",
  ];

  it("treats every M11 enforcement module as security root", () => {
    for (const path of enforcementModules) {
      expect(isSecurityRootPath(path)).toBe(true);
    }
  });

  it("rejects security validation for a change to an M11 enforcement module", () => {
    for (const path of enforcementModules) {
      const candidate = makeCandidate({
        changes: [{ path, operation: "UPDATE", content: "// tampered" }],
      });
      const report = validateSecurity({ candidate });
      expect(report.valid).toBe(false);
      expect(report.findings.some((finding) => finding.code === "SECURITY_ROOT_MODIFICATION")).toBe(
        true
      );
    }
  });

  it("blocks activation of a candidate that modifies an M11 enforcement module", () => {
    const deps = activationDeps();
    const candidate = toApproved(
      makeCandidate({
        changes: [
          { path: "src/lib/m11/activation.ts", operation: "CREATE", content: "// tampered" },
        ],
      })
    );
    const outcome = activateCandidate(deps, makeInput(candidate, isolatedFor(deps.store, candidate)));
    expect(outcome.ok).toBe(false);
    expect(deps.store.has("src/lib/m11/activation.ts")).toBe(false);
  });
});

describe("M11.3 vulnerability — activation loses state when storage mutates then throws", () => {
  it("restores the pre-activation snapshot after a mutating-then-throwing store apply", () => {
    const deps = activationDeps();
    const preHash = deps.store.hash();
    const candidate = toApproved(makeCandidate());
    const isolated = isolatedFor(deps.store, candidate);

    let failOnce = true;
    const flaky: RepositoryStore = {
      ...deps.store,
      apply: (changes, permit) => {
        const result = deps.store.apply(changes, permit);
        if (failOnce) {
          failOnce = false;
          throw new Error("storage fsync failed after write");
        }
        return result;
      },
    };

    const outcome = activateCandidate(
      { ...deps, store: flaky },
      makeInput(candidate, isolated)
    );
    expect(outcome.ok).toBe(false);
    expect(deps.store.hash()).toBe(preHash);
    expect(deps.store.has("src/feature/hello.ts")).toBe(false);
  });
});

describe("M11.3 vulnerability — rollback leaves inconsistent state on storage failure", () => {
  function activated() {
    const deps = activationDeps();
    const candidate = toApproved(makeCandidate());
    const outcome = activateCandidate(deps, makeInput(candidate, isolatedFor(deps.store, candidate)));
    if (!outcome.ok) throw new Error(outcome.error.message);
    return { deps, outcome, postHash: deps.store.hash() };
  }

  it("compensates when replaceAll mutates then throws", () => {
    const { deps, outcome, postHash } = activated();

    let failOnce = true;
    const flaky: RepositoryStore = {
      ...deps.store,
      replaceAll: (files, permit) => {
        const result = deps.store.replaceAll(files, permit);
        if (failOnce) {
          failOnce = false;
          throw new Error("storage failure after restore write");
        }
        return result;
      },
    };

    const result = rollbackCandidate(
      { ...deps, store: flaky },
      { candidate: outcome.candidate, activation: outcome.activation, reason: "storage failure" }
    );
    expect(result.ok).toBe(false);
    expect(deps.store.hash()).toBe(postHash);
    expect(deps.versions.get(outcome.activation.versionId)?.state).toBe("ACTIVE");
  });

  it("compensates when the version registry fails after the store was restored", () => {
    const { deps, outcome, postHash } = activated();

    const brokenVersions: VersionRegistry = {
      ...deps.versions,
      markRolledBack: () => {
        throw new Error("version store unavailable");
      },
    };

    const result = rollbackCandidate(
      { ...deps, versions: brokenVersions },
      { candidate: outcome.candidate, activation: outcome.activation, reason: "storage failure" }
    );
    expect(result.ok).toBe(false);
    expect(deps.store.hash()).toBe(postHash);
    // The real version registry was never mutated.
    expect(deps.versions.get(outcome.activation.versionId)?.state).toBe("ACTIVE");
  });
});

describe("M11.3 vulnerability — audit chain tail truncation is not detected", () => {
  it("detects tail truncation in verifyChain", () => {
    const layer = createM11AuditLayer();
    for (let i = 0; i < 3; i++) {
      layer.record({
        eventType: "STATE_TRANSITION",
        actor: "a",
        candidateId: "c1",
        correlationId: "corr",
        details: { i },
      });
    }
    expect(layer.verifyChain()).toBe(true);

    tamperAudit(layer, (entries) => {
      entries.splice(1);
    });
    expect(layer.verifyChain()).toBe(false);
  });
});

describe("M11.3 durability — fail-closed and approval consumption", () => {
  it("consumes the approval ticket during activation", () => {
    const approvalStore = createApprovalStore();
    const gateway = createApprovalGateway(approvalStore);
    const candidate = toApproved(makeCandidate());
    const requested = gateway.request({ candidate, requester: candidate.createdBy });
    if (!requested.ok) throw new Error(requested.error.message);
    const approved = gateway.approve(candidate.candidateId, "user", HUMAN_USER);
    if (!approved.ok) throw new Error(approved.error.message);

    const deps = activationDeps(approvalStore);
    const outcome = activateCandidate(
      deps,
      makeInput(candidate, isolatedFor(deps.store, candidate), { approval: approved.data })
    );
    expect(outcome.ok).toBe(true);
    expect(approvalStore.get(requested.data.ticketId)?.status).toBe("consumed");
  });

  it("fails closed across a simulated restart because session state is in-memory", () => {
    const approvalStore = createApprovalStore();
    const pipeline = createSelfImprovementPipeline({ approvalStore });
    const submitted = pipeline.submit({
      handoff: makeHandoff(),
      changes: DEFAULT_CHANGES,
      createdBy: AI_ACTOR,
      correlationId: "corr-1",
    });
    if (!submitted.ok) throw new Error(submitted.error.message);
    const id = submitted.data.candidateId;
    expect(pipeline.evaluate(id).ok).toBe(true);
    expect(pipeline.stage(id).ok).toBe(true);
    expect(pipeline.runTests(id).ok).toBe(true);
    expect(pipeline.validateSecurity(id).ok).toBe(true);
    expect(pipeline.review(id, REVIEWER).ok).toBe(true);
    expect(pipeline.requestApproval(id).ok).toBe(true);
    expect(pipeline.approve(id, "user", HUMAN_USER).ok).toBe(true);

    const restarted = createSelfImprovementPipeline({ approvalStore });
    const attempted = restarted.activate(id);
    expect(attempted.ok).toBe(false);
    expect(restarted.getStore().has("src/feature/hello.ts")).toBe(false);
  });

  it("keeps sequential activate/rollback consistent across versions", () => {
    const deps = activationDeps();
    const a = toApproved(
      makeCandidate({
        handoff: makeHandoff({ proposalId: "prop-a" }),
        changes: [{ path: "src/a.ts", operation: "CREATE", content: "a" }],
      })
    );
    const b = toApproved(
      makeCandidate({
        handoff: makeHandoff({ proposalId: "prop-b" }),
        changes: [{ path: "src/b.ts", operation: "CREATE", content: "b" }],
      })
    );

    const aOutcome = activateCandidate(deps, makeInput(a, isolatedFor(deps.store, a)));
    if (!aOutcome.ok) throw new Error(aOutcome.error.message);
    const bOutcome = activateCandidate(deps, makeInput(b, isolatedFor(deps.store, b)));
    if (!bOutcome.ok) throw new Error(bOutcome.error.message);
    expect(deps.store.has("src/a.ts")).toBe(true);
    expect(deps.store.has("src/b.ts")).toBe(true);

    const rollbackB = rollbackCandidate(deps, {
      candidate: bOutcome.candidate,
      activation: bOutcome.activation,
      reason: "b regressed",
    });
    if (!rollbackB.ok) throw new Error(rollbackB.error.message);
    expect(deps.store.has("src/a.ts")).toBe(true);
    expect(deps.store.has("src/b.ts")).toBe(false);

    const rollbackA = rollbackCandidate(deps, {
      candidate: aOutcome.candidate,
      activation: aOutcome.activation,
      reason: "a regressed",
    });
    if (!rollbackA.ok) throw new Error(rollbackA.error.message);
    expect(deps.store.has("src/a.ts")).toBe(false);
    expect(deps.store.getFiles()).toEqual({});
  });
});
