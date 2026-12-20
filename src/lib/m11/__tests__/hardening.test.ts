/**
 * M11.1 — Reliability & security hardening regression tests.
 *
 * These tests cover the adversarial paths added during the M11.1 audit:
 * forged/tampered candidates, approval-ticket binding, payload-bound and
 * single-use permits, independent security re-scanning, stale rollback
 * rejection, activation exception safety and pipeline state preconditions.
 */

import { createApprovalStore } from "@/lib/capabilities/approvals";
import {
  activateCandidate,
  computeCandidateContentHash,
  computeChangesFingerprint,
  createApprovalGateway,
  createIsolatedWorkspace,
  createPermitAuthority,
  createRepositoryStore,
  createSelfImprovementPipeline,
  createVersionRegistry,
  rollbackCandidate,
  transitionCandidate,
  verifyCandidateIntegrity,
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
  VersionRegistry,
} from "@/lib/m11";
import {
  AI_ACTOR,
  DEFAULT_CHANGES,
  HUMAN_SECURITY,
  HUMAN_USER,
  REVIEWER,
  makeCandidate,
  makeHandoff,
  makePolicy,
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
    requiredRoles: ["user"],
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

function setup(options: { baseFiles?: Record<string, string> } = {}) {
  const authority = createPermitAuthority();
  const store = createRepositoryStore(options.baseFiles ?? {}, authority);
  const versions = createVersionRegistry();
  const checkpoints = new Map<string, CheckpointRecord>();
  const candidate = toApproved(makeCandidate());

  const isolated = createIsolatedWorkspace(store.snapshot());
  const applied = isolated.apply(candidate.changes);
  if (!applied.ok) throw new Error(applied.error.message);

  const deps = { store, versions, permitAuthority: authority, checkpoints };
  return {
    authority,
    store,
    versions,
    checkpoints,
    candidate,
    isolated,
    deps,
    input: makeInput(candidate, isolated),
  };
}

function activateOne(
  deps: Parameters<typeof activateCandidate>[0],
  store: ReturnType<typeof createRepositoryStore>,
  candidate: ImprovementCandidate
) {
  const isolated = createIsolatedWorkspace(store.snapshot());
  const applied = isolated.apply(candidate.changes);
  if (!applied.ok) throw new Error(applied.error.message);
  const outcome = activateCandidate(deps, makeInput(candidate, isolated));
  if (!outcome.ok) throw new Error(outcome.error.message);
  return outcome;
}

describe("M11.1 — payload-bound single-use permits", () => {
  it("rejects an ACTIVATE permit bound to a different change set", () => {
    const authority = createPermitAuthority();
    const store = createRepositoryStore({}, authority);
    const permit = authority.issue(
      "ACTIVATE",
      computeChangesFingerprint([{ path: "a.ts", operation: "CREATE", content: "1" }])
    );
    const result = store.apply(
      [{ path: "b.ts", operation: "CREATE", content: "2" }],
      permit
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("UNAUTHORIZED");
    expect(store.has("b.ts")).toBe(false);
  });

  it("rejects replayed permits", () => {
    const authority = createPermitAuthority();
    const store = createRepositoryStore({}, authority);
    const changes = [{ path: "a.ts", operation: "CREATE" as const, content: "1" }];
    const permit = authority.issue("ACTIVATE", computeChangesFingerprint(changes));
    expect(store.apply(changes, permit).ok).toBe(true);

    const replay = store.apply(
      [{ path: "c.ts", operation: "CREATE", content: "2" }],
      permit
    );
    expect(replay.ok).toBe(false);
    if (!replay.ok) expect(replay.error.code).toBe("UNAUTHORIZED");
  });

  it("binds ROLLBACK permits to the restore payload", () => {
    const authority = createPermitAuthority();
    const store = createRepositoryStore({ "a.ts": "1" }, authority);
    const pre = store.snapshot();
    store.apply(
      [{ path: "a.ts", operation: "UPDATE", content: "2" }],
      authority.issue("ACTIVATE")
    );

    const permit = authority.issue("ROLLBACK", "0".repeat(64));
    const result = store.replaceAll(pre.files, permit);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("UNAUTHORIZED");
    expect(store.read("a.ts")).toBe("2");
  });
});

describe("M11.1 — candidate integrity", () => {
  it("accepts a freshly generated candidate", () => {
    expect(verifyCandidateIntegrity(makeCandidate()).ok).toBe(true);
  });

  it("detects post-generation changes that keep the old hash", () => {
    const candidate = makeCandidate();
    const tampered: ImprovementCandidate = {
      ...candidate,
      changes: [{ path: "src/evil.ts", operation: "CREATE", content: "evil" }],
    };
    const result = verifyCandidateIntegrity(tampered);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("FORBIDDEN");
  });

  it("refuses to open an approval request for a tampered candidate", () => {
    const gateway = createApprovalGateway(createApprovalStore());
    const candidate = makeCandidate();
    const tampered: ImprovementCandidate = {
      ...candidate,
      changes: [{ path: "src/evil.ts", operation: "CREATE", content: "evil" }],
    };
    const result = gateway.request({ candidate: tampered, requester: tampered.createdBy });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("FORBIDDEN");
  });

  it("rejects a tampered candidate at activation", () => {
    const ctx = setup();
    const tampered: ImprovementCandidate = {
      ...ctx.candidate,
      changes: [{ path: "src/evil.ts", operation: "CREATE", content: "evil" }],
    };
    const isolated = createIsolatedWorkspace(ctx.store.snapshot());
    isolated.apply(tampered.changes);

    const outcome = activateCandidate(ctx.deps, makeInput(tampered, isolated));
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.error.code).toBe("FORBIDDEN");
    expect(ctx.store.has("src/evil.ts")).toBe(false);
  });
});

describe("M11.1 — approval binding and gate hardening", () => {
  it("rejects an approval whose requester is not the AI creator", () => {
    const ctx = setup();
    const outcome = activateCandidate(ctx.deps, {
      ...ctx.input,
      approval: {
        ...ctx.input.approval,
        requester: { id: "someone-else", kind: "human" },
      },
    });
    expect(outcome.ok).toBe(false);
  });

  it("rejects a role approval that the candidate never required", () => {
    const ctx = setup();
    const outcome = activateCandidate(ctx.deps, {
      ...ctx.input,
      approval: {
        ...ctx.input.approval,
        requiredRoles: ["user", "security_engineer"],
        roleApprovals: [
          { role: "user", approver: HUMAN_USER, approvedAt: NOW },
          { role: "security_engineer", approver: HUMAN_SECURITY, approvedAt: NOW },
        ],
      },
    });
    expect(outcome.ok).toBe(false);
  });

  it("rejects an approval ticket not bound to the candidate content", () => {
    const approvalStore = createApprovalStore();
    const gateway = createApprovalGateway(approvalStore);
    const candidate = toApproved(makeCandidate());
    const requested = gateway.request({ candidate, requester: candidate.createdBy });
    if (!requested.ok) throw new Error(requested.error.message);
    const approved = gateway.approve(candidate.candidateId, "user", HUMAN_USER);
    if (!approved.ok) throw new Error(approved.error.message);

    const authority = createPermitAuthority();
    const store = createRepositoryStore({}, authority);
    const versions = createVersionRegistry();
    const checkpoints = new Map<string, CheckpointRecord>();

    const forgedChanges = [
      { path: "src/forged.ts", operation: "CREATE" as const, content: "evil" },
    ];
    const forged: ImprovementCandidate = {
      ...candidate,
      changes: forgedChanges,
      contentHash: computeCandidateContentHash(
        candidate.proposalId,
        candidate.title,
        candidate.description,
        forgedChanges,
        candidate.requiredApprovals
      ),
    };
    const isolated = createIsolatedWorkspace(store.snapshot());
    isolated.apply(forged.changes);

    const outcome = activateCandidate(
      { store, versions, permitAuthority: authority, checkpoints, approvalStore },
      makeInput(forged, isolated, { approval: approved.data })
    );
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.error.code).toBe("FORBIDDEN");
    expect(store.has("src/forged.ts")).toBe(false);
  });
});

describe("M11.1 — activation re-scans security context", () => {
  it("re-applies a deny self-modification policy even with a forged valid report", () => {
    const ctx = setup();
    const outcome = activateCandidate(ctx.deps, {
      ...ctx.input,
      policy: makePolicy({ selfModification: "deny" }),
    });
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.error.code).toBe("FORBIDDEN");
    expect(ctx.store.has("src/feature/hello.ts")).toBe(false);
  });

  it("re-checks forbidden tools at activation", () => {
    const ctx = setup();
    const outcome = activateCandidate(ctx.deps, {
      ...ctx.input,
      requestedTools: ["shell.exec"],
    });
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.error.code).toBe("FORBIDDEN");
    expect(ctx.store.has("src/feature/hello.ts")).toBe(false);
  });

  it("re-checks ungrantable permissions at activation", () => {
    const ctx = setup();
    const outcome = activateCandidate(ctx.deps, {
      ...ctx.input,
      requestedPermissions: ["security:root"],
    });
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.error.code).toBe("FORBIDDEN");
  });
});

describe("M11.1 — stale rollback and exception safety", () => {
  it("refuses a stale rollback of a superseded activation without corrupting state", () => {
    const authority = createPermitAuthority();
    const store = createRepositoryStore({}, authority);
    const versions = createVersionRegistry();
    const checkpoints = new Map<string, CheckpointRecord>();
    const deps = { store, versions, permitAuthority: authority, checkpoints };

    const a = toApproved(
      makeCandidate({
        handoff: makeHandoff({ proposalId: "prop-a" }),
        changes: [{ path: "src/a.ts", operation: "CREATE", content: "a" }],
      })
    );
    const aOutcome = activateOne(deps, store, a);

    const b = toApproved(
      makeCandidate({
        handoff: makeHandoff({ proposalId: "prop-b" }),
        changes: [{ path: "src/b.ts", operation: "CREATE", content: "b" }],
      })
    );
    activateOne(deps, store, b);

    expect(store.has("src/a.ts")).toBe(true);
    expect(store.has("src/b.ts")).toBe(true);
    const before = store.hash();

    const stale = rollbackCandidate(deps, {
      candidate: aOutcome.candidate,
      activation: aOutcome.activation,
      reason: "stale rollback",
    });
    expect(stale.ok).toBe(false);
    if (!stale.ok) expect(stale.error.code).toBe("CONFLICT");
    expect(store.hash()).toBe(before);
    expect(store.has("src/a.ts")).toBe(true);
    expect(store.has("src/b.ts")).toBe(true);
  });

  it("restores the live store when version activation throws", () => {
    const ctx = setup();
    const preHash = ctx.store.hash();
    const throwing: VersionRegistry = {
      ...ctx.versions,
      activate: () => {
        throw new Error("boom");
      },
    };

    const outcome = activateCandidate(
      { ...ctx.deps, versions: throwing },
      ctx.input
    );
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) {
      expect(outcome.error.code).toBe("OPERATION_FAILED");
      expect(outcome.candidate.state).toBe("ACTIVATION_FAILED");
    }
    expect(ctx.store.hash()).toBe(preHash);
    expect(ctx.store.has("src/feature/hello.ts")).toBe(false);
  });
});

describe("M11.1 — pipeline state preconditions", () => {
  function newPipeline() {
    return createSelfImprovementPipeline({ approvalStore: createApprovalStore() });
  }

  function submit(pipeline: ReturnType<typeof newPipeline>) {
    const result = pipeline.submit({
      handoff: makeHandoff(),
      changes: DEFAULT_CHANGES,
      createdBy: AI_ACTOR,
      correlationId: "corr-1",
    });
    if (!result.ok) throw new Error(result.error.message);
    return result.data;
  }

  it("rejects out-of-order stage calls", () => {
    const pipeline = newPipeline();
    const candidate = submit(pipeline);

    expect(pipeline.evaluate(candidate.candidateId).ok).toBe(true);
    const secondEvaluate = pipeline.evaluate(candidate.candidateId);
    expect(secondEvaluate.ok).toBe(false);
    if (!secondEvaluate.ok) expect(secondEvaluate.error.code).toBe("INVALID_STATE");

    expect(pipeline.stage(candidate.candidateId).ok).toBe(true);
    const secondStage = pipeline.stage(candidate.candidateId);
    expect(secondStage.ok).toBe(false);
    if (!secondStage.ok) expect(secondStage.error.code).toBe("INVALID_STATE");
  });

  it("rejects tests/security/review/approval/activation out of order", () => {
    const pipeline = newPipeline();
    const candidate = submit(pipeline);
    const id = candidate.candidateId;

    expect(pipeline.runTests(id).ok).toBe(false);
    expect(pipeline.validateSecurity(id).ok).toBe(false);
    expect(pipeline.review(id, REVIEWER).ok).toBe(false);
    expect(pipeline.requestApproval(id).ok).toBe(false);
    expect(pipeline.activate(id).ok).toBe(false);
  });

  it("rejects runtime success for a non-active candidate", () => {
    const pipeline = newPipeline();
    const candidate = submit(pipeline);
    expect(pipeline.recordRuntimeSuccess(candidate.candidateId).ok).toBe(false);
  });
});
