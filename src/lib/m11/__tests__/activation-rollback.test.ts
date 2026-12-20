import {
  activateCandidate,
  createIsolatedWorkspace,
  createPermitAuthority,
  createRepositoryStore,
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
import { HUMAN_USER, REVIEWER, makeCandidate } from "./fixtures";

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

function setup(options: { baseFiles?: Record<string, string> } = {}) {
  const authority = createPermitAuthority();
  const store = createRepositoryStore(options.baseFiles ?? {}, authority);
  const versions = createVersionRegistry();
  const checkpoints = new Map<string, CheckpointRecord>();
  const candidate = toApproved(makeCandidate());

  const isolated = createIsolatedWorkspace(store.snapshot());
  const applied = isolated.apply(candidate.changes);
  if (!applied.ok) throw new Error(applied.error.message);

  const input: ActivationInput = {
    candidate,
    isolated,
    ...happyArtifacts(candidate),
    environment: "development",
  };
  const deps = { store, versions, permitAuthority: authority, checkpoints };
  return { deps, input, store, versions, checkpoints, authority };
}

describe("M11 activation — happy path", () => {
  it("activates an approved candidate and mutates the live store", () => {
    const { deps, input, store, versions, checkpoints } = setup();
    const preHash = store.hash();

    const outcome = activateCandidate(deps, input);
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;

    expect(outcome.candidate.state).toBe("ACTIVE");
    expect(store.has("src/feature/hello.ts")).toBe(true);
    expect(outcome.activation.preStateHash).toBe(preHash);
    expect(outcome.activation.postStateHash).toBe(store.hash());
    expect(versions.getActive()?.candidateId).toBe(input.candidate.candidateId);
    expect(checkpoints.size).toBe(1);
  });
});

describe("M11 activation — independent gates", () => {
  it("rejects a candidate that is not APPROVED", () => {
    const { deps } = setup();
    const draft = makeCandidate();
    const isolated = createIsolatedWorkspace(deps.store.snapshot());
    isolated.apply(draft.changes);
    const outcome = activateCandidate(deps, {
      candidate: draft,
      isolated,
      ...happyArtifacts(draft),
      environment: "development",
    });
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.error.code).toBe("INVALID_STATE");
  });

  it("rejects failed tests", () => {
    const { deps, input, store } = setup();
    const outcome = activateCandidate(deps, {
      ...input,
      testReport: { ...input.testReport, passed: false, failed: 1 },
    });
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.candidate.state).toBe("ACTIVATION_FAILED");
    expect(store.has("src/feature/hello.ts")).toBe(false);
  });

  it("rejects an invalid security report", () => {
    const { deps, input } = setup();
    const outcome = activateCandidate(deps, {
      ...input,
      securityReport: { ...input.securityReport, valid: false },
    });
    expect(outcome.ok).toBe(false);
  });

  it("rejects a non-approved review", () => {
    const { deps, input } = setup();
    const outcome = activateCandidate(deps, {
      ...input,
      review: { ...input.review, decision: "REJECTED" },
    });
    expect(outcome.ok).toBe(false);
  });

  it("rejects a non-SUCCESS evaluation", () => {
    const { deps, input } = setup();
    const outcome = activateCandidate(deps, {
      ...input,
      evaluation: { ...input.evaluation, status: "DEGRADED" },
    });
    expect(outcome.ok).toBe(false);
  });

  it("rejects low evaluation confidence", () => {
    const { deps, input } = setup();
    const outcome = activateCandidate(deps, {
      ...input,
      evaluation: { ...input.evaluation, confidence: 0.5 },
    });
    expect(outcome.ok).toBe(false);
  });

  it("rejects an unapproved approval session", () => {
    const { deps, input } = setup();
    const outcome = activateCandidate(deps, {
      ...input,
      approval: { ...input.approval, status: "pending" },
    });
    expect(outcome.ok).toBe(false);
  });

  it("rejects an approval missing the user role", () => {
    const { deps, input } = setup();
    const outcome = activateCandidate(deps, {
      ...input,
      approval: {
        ...input.approval,
        requiredRoles: ["security_engineer"],
        roleApprovals: [
          { role: "security_engineer", approver: HUMAN_USER, approvedAt: NOW },
        ],
      },
    });
    expect(outcome.ok).toBe(false);
  });

  it("rejects an approver that is the requester", () => {
    const { deps, input } = setup();
    const outcome = activateCandidate(deps, {
      ...input,
      approval: {
        ...input.approval,
        roleApprovals: [
          {
            role: "user",
            approver: { id: input.approval.requester.id, kind: "human" },
            approvedAt: NOW,
          },
        ],
      },
    });
    expect(outcome.ok).toBe(false);
  });

  it("rejects a security-root change even if the security report claims valid", () => {
    const candidate = toApproved(
      makeCandidate({
        changes: [
          {
            path: "src/lib/capabilities/policy.ts",
            operation: "CREATE",
            content: "tampered",
          },
        ],
      })
    );
    const authority = createPermitAuthority();
    const store = createRepositoryStore({}, authority);
    const versions = createVersionRegistry();
    const checkpoints = new Map<string, CheckpointRecord>();
    const isolated = createIsolatedWorkspace(store.snapshot());
    isolated.apply(candidate.changes);

    const outcome = activateCandidate(
      { store, versions, permitAuthority: authority, checkpoints },
      {
        candidate,
        isolated,
        ...happyArtifacts(candidate),
        environment: "development",
      }
    );
    expect(outcome.ok).toBe(false);
    expect(store.has("src/lib/capabilities/policy.ts")).toBe(false);
  });

  it("requires explicit production authorization in production", () => {
    const first = setup();
    const rejected = activateCandidate(first.deps, { ...first.input, environment: "production" });
    expect(rejected.ok).toBe(false);

    const second = setup();
    const accepted = activateCandidate(second.deps, {
      ...second.input,
      environment: "production",
      productionAuthorized: true,
    });
    expect(accepted.ok).toBe(true);
  });

  it("detects live-store divergence (stale or tampered candidate)", () => {
    const { deps, input, authority, store } = setup();
    const tampered = store.apply(
      [{ path: "injected.ts", operation: "CREATE", content: "evil" }],
      authority.issue("ACTIVATE")
    );
    expect(tampered.ok).toBe(true);

    const outcome = activateCandidate(deps, input);
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.error.code).toBe("CONFLICT");
    expect(store.has("src/feature/hello.ts")).toBe(false);
  });
});

describe("M11 rollback", () => {
  function activated() {
    const ctx = setup();
    const outcome = activateCandidate(ctx.deps, ctx.input);
    if (!outcome.ok) throw new Error(outcome.error.message);
    return { ...ctx, outcome };
  }

  it("restores the exact pre-activation snapshot", () => {
    const ctx = activated();
    const preHash = ctx.outcome.activation.preStateHash;

    const rollback = rollbackCandidate(ctx.deps, {
      candidate: ctx.outcome.candidate,
      activation: ctx.outcome.activation,
      reason: "runtime failure",
    });
    expect(rollback.ok).toBe(true);
    if (!rollback.ok) return;
    expect(rollback.data.candidate.state).toBe("ROLLED_BACK");
    expect(ctx.store.hash()).toBe(preHash);
    expect(ctx.store.has("src/feature/hello.ts")).toBe(false);
    expect(ctx.versions.get(ctx.outcome.activation.versionId)?.state).toBe("ROLLED_BACK");
  });

  it("reactivates the superseded parent version", () => {
    const ctx = setup();
    const parent = ctx.versions.activate("previous-candidate", "previous-hash");
    expect(parent.ok).toBe(true);

    const outcome = activateCandidate(ctx.deps, ctx.input);
    expect(outcome.ok).toBe(true);
    if (!outcome.ok || !parent.ok) return;
    expect(outcome.activation.parentVersionId).toBe(parent.data.versionId);

    const rollback = rollbackCandidate(ctx.deps, {
      candidate: outcome.candidate,
      activation: outcome.activation,
      reason: "runtime failure",
    });
    expect(rollback.ok).toBe(true);
    expect(ctx.versions.get(parent.data.versionId)?.state).toBe("ACTIVE");
  });

  it("refuses to roll back to an unverified checkpoint", () => {
    const ctx = activated();
    const record = ctx.checkpoints.get(ctx.outcome.activation.checkpointId);
    expect(record).toBeDefined();
    if (record === undefined) return;
    ctx.checkpoints.set(ctx.outcome.activation.checkpointId, {
      ...record,
      checkpoint: { ...record.checkpoint, integrityHash: "0".repeat(64) },
    });

    const rollback = rollbackCandidate(ctx.deps, {
      candidate: ctx.outcome.candidate,
      activation: ctx.outcome.activation,
      reason: "runtime failure",
    });
    expect(rollback.ok).toBe(false);
    if (!rollback.ok) expect(rollback.error.code).toBe("OPERATION_FAILED");
    expect(ctx.store.has("src/feature/hello.ts")).toBe(true);
  });

  it("refuses when the checkpoint pre-state hash diverges from the activation record", () => {
    const ctx = activated();
    const record = ctx.checkpoints.get(ctx.outcome.activation.checkpointId);
    if (record === undefined) return;
    ctx.checkpoints.set(ctx.outcome.activation.checkpointId, {
      ...record,
      preState: { ...record.preState, hash: "f".repeat(64) },
    });

    const rollback = rollbackCandidate(ctx.deps, {
      candidate: ctx.outcome.candidate,
      activation: ctx.outcome.activation,
      reason: "runtime failure",
    });
    expect(rollback.ok).toBe(false);
    if (!rollback.ok) expect(rollback.error.code).toBe("CONFLICT");
  });

  it("rejects a missing checkpoint", () => {
    const ctx = activated();
    ctx.checkpoints.delete(ctx.outcome.activation.checkpointId);
    const rollback = rollbackCandidate(ctx.deps, {
      candidate: ctx.outcome.candidate,
      activation: ctx.outcome.activation,
      reason: "runtime failure",
    });
    expect(rollback.ok).toBe(false);
    if (!rollback.ok) expect(rollback.error.code).toBe("NOT_FOUND");
  });

  it("rejects rollback of a non-ACTIVE candidate", () => {
    const ctx = activated();
    const rollback = rollbackCandidate(ctx.deps, {
      candidate: makeCandidate(),
      activation: ctx.outcome.activation,
      reason: "runtime failure",
    });
    expect(rollback.ok).toBe(false);
    if (!rollback.ok) expect(rollback.error.code).toBe("INVALID_STATE");
  });
});
