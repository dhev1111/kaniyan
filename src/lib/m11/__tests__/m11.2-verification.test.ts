/**
 * M11.2 — Independent security verification.
 *
 * Each test below reproduces a concrete attack against the M11.1 controls.
 * They are written to assert the *secure* behaviour, so they fail on the
 * vulnerable code and pass after the corresponding fix.
 */

import { createApprovalStore } from "@/lib/capabilities/approvals";
import {
  activateCandidate,
  computeCandidateContentHash,
  createApprovalGateway,
  createIsolatedWorkspace,
  createPermitAuthority,
  createRepositoryStore,
  createSelfImprovementPipeline,
  createVersionRegistry,
  rollbackCandidate,
  transitionCandidate,
} from "@/lib/m11";
import type {
  ActivationInput,
  ApprovalSession,
  CandidateState,
  CheckpointRecord,
  EvaluationReport,
  ImprovementCandidate,
  ReviewReport,
  SecurityReport,
  TestReport,
} from "@/lib/m11";
import {
  AI_ACTOR,
  DEFAULT_CHANGES,
  HUMAN_USER,
  REVIEWER,
  makeApprovalRequirement,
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
  const approval: ApprovalSession = {
    candidateId: candidate.candidateId,
    ticketId: "appr-1",
    requester: candidate.createdBy,
    requiredRoles: [...candidate.requiredApprovals],
    roleApprovals: [{ role: "user", approver: HUMAN_USER, approvedAt: NOW }],
    status: "approved",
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

function isolatedFor(
  store: ReturnType<typeof createRepositoryStore>,
  candidate: ImprovementCandidate
) {
  const isolated = createIsolatedWorkspace(store.snapshot());
  const applied = isolated.apply(candidate.changes);
  if (!applied.ok) throw new Error(applied.error.message);
  return isolated;
}

describe("M11.2 attack — approval replay after rollback", () => {
  it("refuses to re-activate a rolled-back candidate with a stale approval", () => {
    const approvalStore = createApprovalStore();
    const gateway = createApprovalGateway(approvalStore);
    const candidate = toApproved(makeCandidate());
    const requested = gateway.request({ candidate, requester: candidate.createdBy });
    if (!requested.ok) throw new Error(requested.error.message);
    const approved = gateway.approve(candidate.candidateId, "user", HUMAN_USER);
    if (!approved.ok) throw new Error(approved.error.message);

    const deps = activationDeps(approvalStore);
    const first = activateCandidate(
      deps,
      makeInput(candidate, isolatedFor(deps.store, candidate), { approval: approved.data })
    );
    if (!first.ok) throw new Error(first.error.message);

    const rolled = rollbackCandidate(deps, {
      candidate: first.candidate,
      activation: first.activation,
      reason: "runtime regression",
    });
    if (!rolled.ok) throw new Error(rolled.error.message);

    const replay = activateCandidate(
      deps,
      makeInput(candidate, isolatedFor(deps.store, candidate), { approval: approved.data })
    );
    expect(replay.ok).toBe(false);
    expect(deps.store.has("src/feature/hello.ts")).toBe(false);
  });
});

describe("M11.2 attack — forged approval session with no role approvals", () => {
  it("rejects a candidate that drops the mandatory user role", () => {
    const deps = activationDeps();
    const base = makeCandidate();
    const requiredApprovals: string[] = [];
    const forged: ImprovementCandidate = {
      ...base,
      state: "APPROVED",
      requiredApprovals,
      contentHash: computeCandidateContentHash(
        base.proposalId,
        base.title,
        base.description,
        base.changes,
        requiredApprovals
      ),
    };
    const forgedApproval: ApprovalSession = {
      candidateId: forged.candidateId,
      ticketId: "appr-forged",
      requester: forged.createdBy,
      requiredRoles: ["user"],
      roleApprovals: [],
      status: "approved",
      createdAt: NOW,
      resolvedAt: NOW,
    };

    const outcome = activateCandidate(
      deps,
      makeInput(forged, isolatedFor(deps.store, forged), { approval: forgedApproval })
    );
    expect(outcome.ok).toBe(false);
    expect(deps.store.has("src/feature/hello.ts")).toBe(false);
  });
});

describe("M11.2 attack — approval ticket scope", () => {
  it("rejects an approved ticket issued for a different action", () => {
    const approvalStore = createApprovalStore();
    const candidate = toApproved(makeCandidate());
    const issued = approvalStore.issue({
      operationId: candidate.candidateId,
      toolId: "some.other.tool",
      toolVersion: 1,
      action: "some.other.action",
      inputFingerprint: candidate.contentHash,
      requester: candidate.createdBy.id,
      ttlMs: 60_000,
    });
    if (!issued.ok) throw new Error(issued.issues.map((i) => i.message).join("; "));
    const resolved = approvalStore.resolve(issued.ticket.ticketId, {
      decision: "approved",
      approver: HUMAN_USER.id,
    });
    if (!resolved.ok) throw new Error(resolved.issues.map((i) => i.message).join("; "));

    const session: ApprovalSession = {
      candidateId: candidate.candidateId,
      ticketId: issued.ticket.ticketId,
      requester: candidate.createdBy,
      requiredRoles: ["user"],
      roleApprovals: [{ role: "user", approver: HUMAN_USER, approvedAt: NOW }],
      status: "approved",
      createdAt: NOW,
      resolvedAt: NOW,
    };

    const deps = activationDeps(approvalStore);
    const outcome = activateCandidate(
      deps,
      makeInput(candidate, isolatedFor(deps.store, candidate), { approval: session })
    );
    expect(outcome.ok).toBe(false);
    expect(deps.store.has("src/feature/hello.ts")).toBe(false);
  });
});

describe("M11.2 attack — production environment downgrade", () => {
  it("does not let a production pipeline be downgraded to skip authorization", () => {
    const pipeline = createSelfImprovementPipeline({
      approvalStore: createApprovalStore(),
      environment: "production",
    });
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

    const downgraded = pipeline.activate(id, { environment: "development" });
    expect(downgraded.ok).toBe(false);
    expect(pipeline.getStore().has("src/feature/hello.ts")).toBe(false);
  });
});

describe("M11.2 attack — approval role omission", () => {
  it("rejects an approval that omits a required role", () => {
    const deps = activationDeps();
    const candidate = toApproved(
      makeCandidate({
        handoff: makeHandoff({
          requiredApprovals: [
            makeApprovalRequirement("security_engineer"),
            makeApprovalRequirement("user"),
          ],
        }),
      })
    );
    const session: ApprovalSession = {
      candidateId: candidate.candidateId,
      ticketId: "appr-subset",
      requester: candidate.createdBy,
      requiredRoles: ["user"],
      roleApprovals: [{ role: "user", approver: HUMAN_USER, approvedAt: NOW }],
      status: "approved",
      createdAt: NOW,
      resolvedAt: NOW,
    };

    const outcome = activateCandidate(
      deps,
      makeInput(candidate, isolatedFor(deps.store, candidate), { approval: session })
    );
    expect(outcome.ok).toBe(false);
    expect(deps.store.has("src/feature/hello.ts")).toBe(false);
  });
});

describe("M11.2 attack — concurrent / stale activation", () => {
  it("rejects a stale isolated workspace after another activation", () => {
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

    const aIsolated = isolatedFor(deps.store, a);
    const bIsolated = isolatedFor(deps.store, b);

    const first = activateCandidate(deps, makeInput(a, aIsolated));
    expect(first.ok).toBe(true);
    const afterFirst = deps.store.hash();

    const stale = activateCandidate(deps, makeInput(b, bIsolated));
    expect(stale.ok).toBe(false);
    if (!stale.ok) expect(stale.error.code).toBe("CONFLICT");
    expect(deps.store.hash()).toBe(afterFirst);
    expect(deps.store.has("src/b.ts")).toBe(false);
  });

  it("refuses a second rollback and leaves the restored store intact", () => {
    const deps = activationDeps();
    const candidate = toApproved(makeCandidate());
    const first = activateCandidate(
      deps,
      makeInput(candidate, isolatedFor(deps.store, candidate))
    );
    if (!first.ok) throw new Error(first.error.message);

    const rolled = rollbackCandidate(deps, {
      candidate: first.candidate,
      activation: first.activation,
      reason: "first rollback",
    });
    if (!rolled.ok) throw new Error(rolled.error.message);
    const restored = deps.store.hash();

    const second = rollbackCandidate(deps, {
      candidate: first.candidate,
      activation: first.activation,
      reason: "second rollback",
    });
    expect(second.ok).toBe(false);
    expect(deps.store.hash()).toBe(restored);
  });
});

describe("M11.2 attack — duplicate activation", () => {
  it("does not activate the same candidate twice or corrupt the store", () => {
    const deps = activationDeps();
    const candidate = toApproved(makeCandidate());
    const isolated = isolatedFor(deps.store, candidate);
    const first = activateCandidate(deps, makeInput(candidate, isolated));
    if (!first.ok) throw new Error(first.error.message);
    const postHash = deps.store.hash();

    const second = activateCandidate(deps, makeInput(candidate, isolated));
    expect(second.ok).toBe(false);
    expect(deps.store.hash()).toBe(postHash);
    expect(deps.versions.getHistory().length).toBe(1);
  });
});
