/**
 * M11.4 — Adversarial integration & recovery verification.
 *
 * These tests exercise module interactions rather than individual modules.
 * Tests that describe a *secure* expectation fail on the vulnerable code and
 * pass after the M11.4 fixes; regression tests guard behaviour that was
 * already correct.
 */

import { createApprovalStore } from "@/lib/capabilities/approvals";
import {
  M11_AUDIT_TEST_SEAM,
  activateCandidate,
  createIsolatedWorkspace,
  createPermitAuthority,
  createRepositoryStore,
  createSelfImprovementPipeline,
  createSnapshot,
  createVersionRegistry,
  m11Fail,
  rollbackCandidate,
  transitionCandidate,
  validateSecurity,
} from "@/lib/m11";
import type {
  ActivationInput,
  ApprovalSession,
  CandidateState,
  CheckpointRecord,
  EvaluationReport,
  ImprovementCandidate,
  M11AuditEntry,
  M11AuditLayer,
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

function isolatedFor(store: RepositoryStore, candidate: ImprovementCandidate) {
  const isolated = createIsolatedWorkspace(store.snapshot());
  const applied = isolated.apply(candidate.changes);
  if (!applied.ok) throw new Error(applied.error.message);
  return isolated;
}

function makeActivated() {
  const deps = activationDeps();
  const candidate = toApproved(makeCandidate());
  const outcome = activateCandidate(deps, makeInput(candidate, isolatedFor(deps.store, candidate)));
  if (!outcome.ok) throw new Error(outcome.error.message);
  return { deps, outcome, postHash: deps.store.hash() };
}

// ============================================================================
// V1 — Security-root enforcement across module interactions
// ============================================================================

describe("M11.4 V1 — security root covers M11's security-critical dependencies", () => {
  const dependencyPaths = [
    "src/lib/m10/types.ts",
    "src/lib/m10/engine.ts",
    "src/lib/m10/failure-detector.ts",
    "src/lib/projects/checkpoints.ts",
  ];

  it("rejects security validation for a dependency used by an M11 gate", () => {
    for (const path of dependencyPaths) {
      const candidate = makeCandidate({
        changes: [{ path, operation: "CREATE", content: "// tampered" }],
      });
      const report = validateSecurity({ candidate });
      expect(report.valid).toBe(false);
      expect(
        report.findings.some((finding) => finding.code === "SECURITY_ROOT_MODIFICATION")
      ).toBe(true);
    }
  });

  it("stops the pipeline at the security stage for a dependency modification", () => {
    const pipeline = createSelfImprovementPipeline({ approvalStore: createApprovalStore() });
    const submitted = pipeline.submit({
      handoff: makeHandoff(),
      changes: [{ path: "src/lib/m10/failure-detector.ts", operation: "CREATE", content: "x" }],
      createdBy: AI_ACTOR,
      correlationId: "corr-dep",
    });
    if (!submitted.ok) throw new Error(submitted.error.message);
    const id = submitted.data.candidateId;

    expect(pipeline.evaluate(id).ok).toBe(true);
    expect(pipeline.stage(id).ok).toBe(true);
    expect(pipeline.runTests(id).ok).toBe(true);
    expect(pipeline.validateSecurity(id).ok).toBe(false);
    expect(pipeline.getCandidate(id)?.state).toBe("SECURITY_REJECTED");
    expect(pipeline.getStore().has("src/lib/m10/failure-detector.ts")).toBe(false);
  });
});

// ============================================================================
// V2 — Activation must compensate a partial write that returns a failure
// ============================================================================

describe("M11.4 V2 — activation restores partial writes that return an error", () => {
  it("restores the pre-state when store.apply mutates then returns a failure result", () => {
    const deps = activationDeps();
    const preHash = deps.store.hash();
    const candidate = toApproved(makeCandidate());
    const isolated = isolatedFor(deps.store, candidate);

    let failOnce = true;
    const flaky: RepositoryStore = {
      ...deps.store,
      apply: (changes, permit) => {
        deps.store.apply(changes, permit);
        if (failOnce) {
          failOnce = false;
          return m11Fail("OPERATION_FAILED", "partial write failed after commit");
        }
        return m11Fail("OPERATION_FAILED", "already failed");
      },
    };

    const outcome = activateCandidate({ ...deps, store: flaky }, makeInput(candidate, isolated));
    expect(outcome.ok).toBe(false);
    expect(deps.store.hash()).toBe(preHash);
    expect(deps.store.has("src/feature/hello.ts")).toBe(false);
    expect(deps.versions.getByCandidate(candidate.candidateId)).toBeUndefined();
  });

  it("does not let a failed activation leave a dirty store for a later activation", () => {
    const deps = activationDeps();
    const candidate = toApproved(makeCandidate());
    const isolated = isolatedFor(deps.store, candidate);

    let failOnce = true;
    const flaky: RepositoryStore = {
      ...deps.store,
      apply: (changes, permit) => {
        deps.store.apply(changes, permit);
        if (failOnce) {
          failOnce = false;
          return m11Fail("OPERATION_FAILED", "partial write");
        }
        return deps.store.apply(changes, permit);
      },
    };

    expect(activateCandidate({ ...deps, store: flaky }, makeInput(candidate, isolated)).ok).toBe(
      false
    );
    // The live store must be clean, so a fresh activation still works.
    const fresh = activationDeps();
    fresh.store.replaceAll(deps.store.getFiles(), fresh.permitAuthority.issue("ROLLBACK"));
    const retry = activateCandidate(fresh, makeInput(candidate, isolatedFor(fresh.store, candidate)));
    expect(retry.ok).toBe(true);
    expect(deps.store.has("src/feature/hello.ts")).toBe(false);
  });
});

// ============================================================================
// V3 — Failed activation must not orphan the previous active version
// ============================================================================

describe("M11.4 V3 — failed activation preserves the previous active version", () => {
  it("reactivates the superseded parent when versions.activate mutates then throws", () => {
    const deps = activationDeps();
    const a = toApproved(
      makeCandidate({
        handoff: makeHandoff({ proposalId: "prop-a" }),
        changes: [{ path: "src/a.ts", operation: "CREATE", content: "a" }],
      })
    );
    const aOutcome = activateCandidate(deps, makeInput(a, isolatedFor(deps.store, a)));
    if (!aOutcome.ok) throw new Error(aOutcome.error.message);
    expect(deps.versions.getActive()?.candidateId).toBe(a.candidateId);

    const b = toApproved(
      makeCandidate({
        handoff: makeHandoff({ proposalId: "prop-b" }),
        changes: [{ path: "src/b.ts", operation: "CREATE", content: "b" }],
      })
    );
    const bIsolated = isolatedFor(deps.store, b);

    let failOnce = true;
    const hostileVersions: VersionRegistry = {
      ...deps.versions,
      activate: (candidateId, contentHash) => {
        const result = deps.versions.activate(candidateId, contentHash);
        if (failOnce) {
          failOnce = false;
          throw new Error("version store failed after commit");
        }
        return result;
      },
    };

    const bOutcome = activateCandidate(
      { ...deps, versions: hostileVersions },
      makeInput(b, bIsolated)
    );
    expect(bOutcome.ok).toBe(false);

    expect(deps.store.has("src/a.ts")).toBe(true);
    expect(deps.store.has("src/b.ts")).toBe(false);
    expect(deps.versions.getActive()?.candidateId).toBe(a.candidateId);
    expect(deps.versions.getByCandidate(b.candidateId)?.state).toBe("ROLLED_BACK");
  });
});

// ============================================================================
// V4 — Rollback must bind the pre-state snapshot to the checkpoint integrity
// ============================================================================

describe("M11.4 V4 — rollback rejects a corrupted checkpoint pre-state snapshot", () => {
  it("does not restore files when the stored pre-state is tampered with a forged activation", () => {
    const { deps, outcome, postHash } = makeActivated();
    const record = deps.checkpoints.get(outcome.activation.checkpointId);
    if (record === undefined) throw new Error("missing checkpoint");

    const tamperedFiles = { ...record.preState.files, "src/evil.ts": "evil" };
    const tamperedSnapshot = createSnapshot(tamperedFiles);
    deps.checkpoints.set(outcome.activation.checkpointId, {
      ...record,
      preState: tamperedSnapshot,
    });

    const forgedActivation = {
      ...outcome.activation,
      preStateHash: tamperedSnapshot.hash,
    };

    const result = rollbackCandidate(deps, {
      candidate: outcome.candidate,
      activation: forgedActivation,
      reason: "corrupted checkpoint",
    });
    expect(result.ok).toBe(false);
    expect(deps.store.has("src/evil.ts")).toBe(false);
    expect(deps.store.hash()).toBe(postHash);
    expect(deps.versions.get(outcome.activation.versionId)?.state).toBe("ACTIVE");
  });

  it("accepts an untouched checkpoint pre-state", () => {
    const { deps, outcome } = makeActivated();
    const result = rollbackCandidate(deps, {
      candidate: outcome.candidate,
      activation: outcome.activation,
      reason: "normal",
    });
    expect(result.ok).toBe(true);
  });
});

// ============================================================================
// V5 — Audit must not receive raw exception text (secret leakage)
// ============================================================================

describe("M11.4 V5 — audit records do not copy raw storage exception text", () => {
  it("keeps a secret embedded in a storage error out of the audit log", () => {
    const authority = createPermitAuthority();
    const realStore = createRepositoryStore({}, authority);
    const secret = "TOP_SECRET_TOKEN_M11_4";
    let armed = false;

    const leakyStore: RepositoryStore = {
      ...realStore,
      apply: (changes, permit) => {
        if (armed) throw new Error(`storage failure while writing secret=${secret}`);
        return realStore.apply(changes, permit);
      },
    };

    const pipeline = createSelfImprovementPipeline({
      approvalStore: createApprovalStore(),
      store: leakyStore,
      permitAuthority: authority,
    });
    const submitted = pipeline.submit({
      handoff: makeHandoff(),
      changes: DEFAULT_CHANGES,
      createdBy: AI_ACTOR,
      correlationId: "corr-secret",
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

    armed = true;
    expect(pipeline.activate(id).ok).toBe(false);

    const auditText = JSON.stringify(pipeline.getAudit().getEvents());
    expect(auditText).not.toContain(secret);
  });
});

// ============================================================================
// Rollback failure boundaries
// ============================================================================

describe("M11.4 rollback — failure boundaries stay consistent", () => {
  it("rejects an unknown version without touching the store", () => {
    const { deps, outcome, postHash } = makeActivated();
    const result = rollbackCandidate(deps, {
      candidate: outcome.candidate,
      activation: { ...outcome.activation, versionId: "ver-404" },
      reason: "unknown version",
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("NOT_FOUND");
    expect(deps.store.hash()).toBe(postHash);
  });

  it("rejects a version belonging to a different candidate", () => {
    const { deps, outcome, postHash } = makeActivated();
    const other = deps.versions.activate("someone-else", "hash");
    if (!other.ok) throw new Error(other.error.message);

    const result = rollbackCandidate(deps, {
      candidate: outcome.candidate,
      activation: { ...outcome.activation, versionId: other.data.versionId },
      reason: "wrong version",
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("CONFLICT");
    expect(deps.store.hash()).toBe(postHash);
  });

  it("compensates when replaceAll returns a failure after a partial write", () => {
    const { deps, outcome, postHash } = makeActivated();
    let failOnce = true;
    const flaky: RepositoryStore = {
      ...deps.store,
      replaceAll: (files, permit) => {
        deps.store.replaceAll(files, permit);
        if (failOnce) {
          failOnce = false;
          return m11Fail("OPERATION_FAILED", "restore failed after write");
        }
        return deps.store.replaceAll(files, permit);
      },
    };

    const result = rollbackCandidate(
      { ...deps, store: flaky },
      { candidate: outcome.candidate, activation: outcome.activation, reason: "flaky restore" }
    );
    expect(result.ok).toBe(false);
    expect(deps.store.hash()).toBe(postHash);
    expect(deps.versions.get(outcome.activation.versionId)?.state).toBe("ACTIVE");
  });

  it("compensates when the restored-hash verification fails", () => {
    const { deps, outcome, postHash } = makeActivated();
    let lied = false;
    const lying: RepositoryStore = {
      ...deps.store,
      hash: () => {
        if (!lied) {
          lied = true;
          return "0".repeat(64);
        }
        return deps.store.hash();
      },
    };

    const result = rollbackCandidate(
      { ...deps, store: lying },
      { candidate: outcome.candidate, activation: outcome.activation, reason: "bad hash" }
    );
    expect(result.ok).toBe(false);
    expect(deps.store.hash()).toBe(postHash);
    expect(deps.versions.get(outcome.activation.versionId)?.state).toBe("ACTIVE");
  });

  it("compensates when markRolledBack returns a failure result", () => {
    const { deps, outcome, postHash } = makeActivated();
    const brokenVersions: VersionRegistry = {
      ...deps.versions,
      markRolledBack: () => m11Fail("OPERATION_FAILED", "version store rejected rollback"),
    };

    const result = rollbackCandidate(
      { ...deps, versions: brokenVersions },
      { candidate: outcome.candidate, activation: outcome.activation, reason: "registry down" }
    );
    expect(result.ok).toBe(false);
    expect(deps.store.hash()).toBe(postHash);
    expect(deps.versions.get(outcome.activation.versionId)?.state).toBe("ACTIVE");
  });

  it("restores the active version when parent reactivation fails", () => {
    const deps = activationDeps();
    const parent = toApproved(
      makeCandidate({
        handoff: makeHandoff({ proposalId: "prop-parent" }),
        changes: [{ path: "src/parent.ts", operation: "CREATE", content: "p" }],
      })
    );
    const parentOutcome = activateCandidate(deps, makeInput(parent, isolatedFor(deps.store, parent)));
    if (!parentOutcome.ok) throw new Error(parentOutcome.error.message);

    const child = toApproved(
      makeCandidate({
        handoff: makeHandoff({ proposalId: "prop-child" }),
        changes: [{ path: "src/child.ts", operation: "CREATE", content: "c" }],
      })
    );
    const childOutcome = activateCandidate(deps, makeInput(child, isolatedFor(deps.store, child)));
    if (!childOutcome.ok) throw new Error(childOutcome.error.message);
    const postHash = deps.store.hash();

    const brokenVersions: VersionRegistry = {
      ...deps.versions,
      reactivate: () => m11Fail("OPERATION_FAILED", "parent reactivation failed"),
    };

    const result = rollbackCandidate(
      { ...deps, versions: brokenVersions },
      {
        candidate: childOutcome.candidate,
        activation: childOutcome.activation,
        reason: "parent reactivation failure",
      }
    );
    expect(result.ok).toBe(false);
    expect(deps.store.hash()).toBe(postHash);
    expect(deps.versions.getActive()?.candidateId).toBe(child.candidateId);
    expect(deps.versions.get(childOutcome.activation.versionId)?.state).toBe("ACTIVE");
  });
});

// ============================================================================
// Audit integrity: corrupt / truncated / reordered records
// ============================================================================

type Seam = (mutator: (entries: M11AuditEntry[]) => void) => void;

function tamperAudit(layer: M11AuditLayer, mutate: (entries: M11AuditEntry[]) => void): void {
  const seam = (layer as unknown as Record<symbol, Seam>)[M11_AUDIT_TEST_SEAM];
  seam(mutate);
}

describe("M11.4 audit — corruption, truncation and reordering", () => {
  function seeded() {
    const layer = (() => {
      const pipeline = createSelfImprovementPipeline({ approvalStore: createApprovalStore() });
      return pipeline.getAudit();
    })();
    for (let i = 0; i < 4; i++) {
      layer.record({
        eventType: "STATE_TRANSITION",
        actor: "a",
        candidateId: "c1",
        correlationId: "corr",
        details: { i },
      });
    }
    return layer;
  }

  it("detects a reordered record", () => {
    const layer = seeded();
    expect(layer.verifyChain()).toBe(true);
    tamperAudit(layer, (entries) => {
      const swap = entries[1];
      entries[1] = entries[2];
      entries[2] = swap;
    });
    expect(layer.verifyChain()).toBe(false);
  });

  it("detects a truncated tail", () => {
    const layer = seeded();
    tamperAudit(layer, (entries) => {
      entries.splice(2);
    });
    expect(layer.verifyChain()).toBe(false);
  });

  it("detects a rewrite via a previously captured anchor", () => {
    const layer = seeded();
    const anchor = layer.getChainAnchor();
    expect(layer.verifyAgainstAnchor(anchor)).toBe(true);
    tamperAudit(layer, (entries) => {
      entries.reverse();
    });
    expect(layer.verifyChain()).toBe(false);
    expect(layer.verifyAgainstAnchor(anchor)).toBe(false);
  });
});

// ============================================================================
// Crash/restart and repeated operations
// ============================================================================

describe("M11.4 recovery — fail-closed restart and repeated cycles", () => {
  function driveToApproved(pipeline: ReturnType<typeof createSelfImprovementPipeline>, id: string) {
    expect(pipeline.evaluate(id).ok).toBe(true);
    expect(pipeline.stage(id).ok).toBe(true);
    expect(pipeline.runTests(id).ok).toBe(true);
    expect(pipeline.validateSecurity(id).ok).toBe(true);
    expect(pipeline.review(id, REVIEWER).ok).toBe(true);
    expect(pipeline.requestApproval(id).ok).toBe(true);
    expect(pipeline.approve(id, "user", HUMAN_USER).ok).toBe(true);
  }

  function submit(pipeline: ReturnType<typeof createSelfImprovementPipeline>, proposalId: string) {
    const result = pipeline.submit({
      handoff: makeHandoff({ proposalId }),
      changes: [{ path: `src/${proposalId}.ts`, operation: "CREATE", content: proposalId }],
      createdBy: AI_ACTOR,
      correlationId: `corr-${proposalId}`,
    });
    if (!result.ok) throw new Error(result.error.message);
    return result.data;
  }

  it("fails closed when a restarted pipeline shares store and versions but not sessions", () => {
    const approvalStore = createApprovalStore();
    const pipeline = createSelfImprovementPipeline({ approvalStore });
    const candidate = submit(pipeline, "prop-a");
    driveToApproved(pipeline, candidate.candidateId);
    expect(pipeline.activate(candidate.candidateId).ok).toBe(true);
    const postHash = pipeline.getStore().hash();

    const restarted = createSelfImprovementPipeline({
      approvalStore,
      store: pipeline.getStore(),
      versions: pipeline.getVersions(),
    });
    const rollback = restarted.rollback(candidate.candidateId, "after restart");
    expect(rollback.ok).toBe(false);
    expect(pipeline.getStore().hash()).toBe(postHash);
  });

  it("keeps store and version invariants across repeated activate/rollback cycles", () => {
    const pipeline = createSelfImprovementPipeline({ approvalStore: createApprovalStore() });
    const ids: string[] = [];
    for (let i = 0; i < 3; i++) {
      const candidate = submit(pipeline, `prop-${i}`);
      driveToApproved(pipeline, candidate.candidateId);
      expect(pipeline.activate(candidate.candidateId).ok).toBe(true);
      ids.push(candidate.candidateId);
    }
    expect(pipeline.getVersions().getHistory().filter((v) => v.state === "ACTIVE")).toHaveLength(1);

    for (const id of [...ids].reverse()) {
      const rolled = pipeline.rollback(id, "cycle");
      expect(rolled.ok).toBe(true);
    }
    expect(pipeline.getStore().getFiles()).toEqual({});
    expect(pipeline.getVersions().getActive()).toBeUndefined();
    expect(
      pipeline.getVersions().getHistory().filter((v) => v.state === "ROLLED_BACK")
    ).toHaveLength(3);
    expect(pipeline.getAudit().verifyChain()).toBe(true);
  });
});
