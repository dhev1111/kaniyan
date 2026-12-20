import { createApprovalStore } from "@/lib/capabilities/approvals";
import { createM10AuditLayer } from "@/lib/m10/audit";
import { createSelfImprovementPipeline } from "@/lib/m11";
import type { PipelineDependencies, SelfImprovementPipeline } from "@/lib/m11";
import {
  AI_ACTOR,
  DEFAULT_CHANGES,
  HUMAN_USER,
  REVIEWER,
  makeHandoff,
  makeM10Proposal,
} from "./fixtures";

function newPipeline(options: Partial<PipelineDependencies> = {}) {
  const approvalStore = options.approvalStore ?? createApprovalStore();
  const pipeline = createSelfImprovementPipeline({ ...options, approvalStore });
  return { pipeline, approvalStore };
}

function submit(
  pipeline: SelfImprovementPipeline,
  overrides: Partial<Parameters<SelfImprovementPipeline["submit"]>[0]> = {}
) {
  const result = pipeline.submit({
    handoff: makeHandoff(),
    changes: DEFAULT_CHANGES,
    createdBy: AI_ACTOR,
    correlationId: "corr-1",
    ...overrides,
  });
  if (!result.ok) throw new Error(result.error.message);
  return result.data;
}

function driveToApproved(pipeline: SelfImprovementPipeline, candidateId: string): void {
  expect(pipeline.evaluate(candidateId).ok).toBe(true);
  expect(pipeline.stage(candidateId).ok).toBe(true);
  expect(pipeline.runTests(candidateId).ok).toBe(true);
  expect(pipeline.validateSecurity(candidateId).ok).toBe(true);
  expect(pipeline.review(candidateId, REVIEWER).ok).toBe(true);
  expect(pipeline.requestApproval(candidateId).ok).toBe(true);
  expect(pipeline.approve(candidateId, "user", HUMAN_USER).ok).toBe(true);
}

describe("M11 pipeline — full end-to-end", () => {
  it("drives a candidate from handoff to ACTIVE", () => {
    const { pipeline } = newPipeline();
    const candidate = submit(pipeline);
    expect(candidate.state).toBe("DRAFT");

    driveToApproved(pipeline, candidate.candidateId);
    expect(pipeline.getCandidate(candidate.candidateId)?.state).toBe("APPROVED");

    const activated = pipeline.activate(candidate.candidateId);
    expect(activated.ok).toBe(true);
    if (!activated.ok) return;

    expect(activated.data.candidate.state).toBe("ACTIVE");
    expect(pipeline.getStore().has("src/feature/hello.ts")).toBe(true);
    expect(pipeline.getVersions().getActive()?.candidateId).toBe(candidate.candidateId);
    expect(pipeline.getAudit().verifyChain()).toBe(true);

    const types = pipeline.getAudit().getEvents().map((entry) => entry.eventType);
    expect(types).toContain("CANDIDATE_CREATED");
    expect(types).toContain("CANDIDATE_EVALUATED");
    expect(types).toContain("WORKSPACE_STAGED");
    expect(types).toContain("TEST_COMPLETED");
    expect(types).toContain("SECURITY_VALIDATED");
    expect(types).toContain("REVIEW_COMPLETED");
    expect(types).toContain("APPROVAL_GRANTED");
    expect(types).toContain("CHECKPOINT_CREATED");
    expect(types).toContain("ACTIVATION_COMPLETED");
  });

  it("accepts an approved M10 ImprovementProposal as handoff", () => {
    const { pipeline } = newPipeline();
    const candidate = submit(pipeline, { handoff: makeM10Proposal() });
    expect(candidate.proposalId).toBe("prop-m10");
    expect(candidate.requiredApprovals).toContain("user");
  });

  it("resolves the M6 approval ticket", () => {
    const { pipeline } = newPipeline();
    const candidate = submit(pipeline);
    expect(pipeline.evaluate(candidate.candidateId).ok).toBe(true);
    expect(pipeline.stage(candidate.candidateId).ok).toBe(true);
    expect(pipeline.runTests(candidate.candidateId).ok).toBe(true);
    expect(pipeline.validateSecurity(candidate.candidateId).ok).toBe(true);
    expect(pipeline.review(candidate.candidateId, REVIEWER).ok).toBe(true);
    const session = pipeline.requestApproval(candidate.candidateId);
    expect(session.ok).toBe(true);
    expect(pipeline.approve(candidate.candidateId, "user", HUMAN_USER).ok).toBe(true);
  });
});

describe("M11 pipeline — ordering and rejection", () => {
  it("enforces stage ordering", () => {
    const { pipeline } = newPipeline();
    const candidate = submit(pipeline);
    expect(pipeline.stage(candidate.candidateId).ok).toBe(false);
    expect(pipeline.runTests(candidate.candidateId).ok).toBe(false);
    expect(pipeline.activate(candidate.candidateId).ok).toBe(false);
  });

  it("stops on approval denial", () => {
    const { pipeline } = newPipeline();
    const candidate = submit(pipeline);
    pipeline.evaluate(candidate.candidateId);
    pipeline.stage(candidate.candidateId);
    pipeline.runTests(candidate.candidateId);
    pipeline.validateSecurity(candidate.candidateId);
    pipeline.review(candidate.candidateId, REVIEWER);
    pipeline.requestApproval(candidate.candidateId);

    const denied = pipeline.deny(candidate.candidateId, HUMAN_USER, "no");
    expect(denied.ok).toBe(true);
    expect(pipeline.getCandidate(candidate.candidateId)?.state).toBe("APPROVAL_DENIED");
    expect(pipeline.activate(candidate.candidateId).ok).toBe(false);
  });

  it("stops on failing tests", () => {
    const { pipeline } = newPipeline();
    const candidate = submit(pipeline, {
      tests: [
        {
          testId: "t1",
          type: "FILE_CONTAINS",
          path: "src/feature/hello.ts",
          contains: "absent-marker",
        },
      ],
    });
    pipeline.evaluate(candidate.candidateId);
    pipeline.stage(candidate.candidateId);
    const tests = pipeline.runTests(candidate.candidateId);
    expect(tests.ok).toBe(false);
    expect(pipeline.getCandidate(candidate.candidateId)?.state).toBe("TEST_FAILED");
    expect(pipeline.activate(candidate.candidateId).ok).toBe(false);
  });

  it("stops on a security-root modification", () => {
    const { pipeline } = newPipeline();
    const candidate = submit(pipeline, {
      changes: [
        { path: "src/lib/capabilities/policy.ts", operation: "CREATE", content: "tampered" },
      ],
    });
    pipeline.evaluate(candidate.candidateId);
    pipeline.stage(candidate.candidateId);
    pipeline.runTests(candidate.candidateId);
    const security = pipeline.validateSecurity(candidate.candidateId);
    expect(security.ok).toBe(false);
    expect(pipeline.getCandidate(candidate.candidateId)?.state).toBe("SECURITY_REJECTED");
    expect(pipeline.getStore().has("src/lib/capabilities/policy.ts")).toBe(false);
  });

  it("rejects a non-independent reviewer", () => {
    const { pipeline } = newPipeline();
    const candidate = submit(pipeline);
    pipeline.evaluate(candidate.candidateId);
    pipeline.stage(candidate.candidateId);
    pipeline.runTests(candidate.candidateId);
    pipeline.validateSecurity(candidate.candidateId);
    const review = pipeline.review(candidate.candidateId, candidate.createdBy);
    expect(review.ok).toBe(false);
    expect(pipeline.getCandidate(candidate.candidateId)?.state).toBe("REVIEW_REJECTED");
  });
});

describe("M11 pipeline — runtime monitoring and rollback", () => {
  it("automatically rolls back after the failure threshold", () => {
    const { pipeline } = newPipeline();
    const candidate = submit(pipeline);
    driveToApproved(pipeline, candidate.candidateId);
    expect(pipeline.activate(candidate.candidateId).ok).toBe(true);

    expect(pipeline.recordRuntimeSuccess(candidate.candidateId).ok).toBe(true);
    const first = pipeline.recordRuntimeFailure(candidate.candidateId, "err 1");
    const second = pipeline.recordRuntimeFailure(candidate.candidateId, "err 2");
    const third = pipeline.recordRuntimeFailure(candidate.candidateId, "err 3");
    expect(first.ok && first.data.rolledBack).toBe(false);
    expect(second.ok && second.data.rolledBack).toBe(false);
    expect(third.ok && third.data.rolledBack).toBe(true);

    expect(pipeline.getCandidate(candidate.candidateId)?.state).toBe("ROLLED_BACK");
    expect(pipeline.getStore().has("src/feature/hello.ts")).toBe(false);
    expect(
      pipeline.getAudit().getEvents({ eventType: "ROLLBACK_EXECUTED" }).length
    ).toBeGreaterThan(0);
  });

  it("resets the counter on success", () => {
    const { pipeline } = newPipeline();
    const candidate = submit(pipeline);
    driveToApproved(pipeline, candidate.candidateId);
    pipeline.activate(candidate.candidateId);
    pipeline.recordRuntimeFailure(candidate.candidateId, "a");
    pipeline.recordRuntimeFailure(candidate.candidateId, "b");
    pipeline.recordRuntimeSuccess(candidate.candidateId);
    expect(pipeline.getMonitor().getConsecutiveFailures(candidate.candidateId)).toBe(0);
    const next = pipeline.recordRuntimeFailure(candidate.candidateId, "c");
    expect(next.ok && next.data.rolledBack).toBe(false);
  });

  it("rejects monitoring a non-active candidate", () => {
    const { pipeline } = newPipeline();
    const candidate = submit(pipeline);
    expect(pipeline.recordRuntimeFailure(candidate.candidateId, "x").ok).toBe(false);
  });
});

describe("M11 pipeline — versioning across candidates", () => {
  it("supersedes the previous version and rolls back to the parent", () => {
    const { pipeline } = newPipeline();
    const a = submit(pipeline, {
      handoff: makeHandoff({ proposalId: "prop-a" }),
      changes: [{ path: "src/a.ts", operation: "CREATE", content: "a" }],
    });
    const b = submit(pipeline, {
      handoff: makeHandoff({ proposalId: "prop-b" }),
      changes: [{ path: "src/b.ts", operation: "CREATE", content: "b" }],
    });

    driveToApproved(pipeline, a.candidateId);
    expect(pipeline.activate(a.candidateId).ok).toBe(true);

    driveToApproved(pipeline, b.candidateId);
    expect(pipeline.activate(b.candidateId).ok).toBe(true);
    expect(pipeline.getVersions().getActive()?.candidateId).toBe(b.candidateId);
    expect(pipeline.getStore().has("src/a.ts")).toBe(true);
    expect(pipeline.getStore().has("src/b.ts")).toBe(true);

    const rollback = pipeline.rollback(b.candidateId, "regression");
    expect(rollback.ok).toBe(true);
    expect(pipeline.getStore().has("src/b.ts")).toBe(false);
    expect(pipeline.getStore().has("src/a.ts")).toBe(true);
    expect(pipeline.getVersions().getActive()?.candidateId).toBe(a.candidateId);
  });

  it("enforces the per-session candidate limit", () => {
    const { pipeline } = newPipeline();
    for (let i = 0; i < 10; i++) {
      submit(pipeline, {
        handoff: makeHandoff({ proposalId: `prop-${i}` }),
        changes: [{ path: `src/f${i}.ts`, operation: "CREATE", content: "x" }],
      });
    }
    const over = pipeline.submit({
      handoff: makeHandoff({ proposalId: "prop-over" }),
      changes: [{ path: "src/over.ts", operation: "CREATE", content: "x" }],
      createdBy: AI_ACTOR,
      correlationId: "corr-over",
    });
    expect(over.ok).toBe(false);
    if (!over.ok) expect(over.error.code).toBe("LIMIT_EXCEEDED");
  });
});

describe("M11 pipeline — production authorization", () => {
  it("requires productionAuthorized in production", () => {
    const { pipeline: okPipeline } = newPipeline({ environment: "production" });
    const okCandidate = submit(okPipeline);
    driveToApproved(okPipeline, okCandidate.candidateId);
    expect(
      okPipeline.activate(okCandidate.candidateId, { productionAuthorized: true }).ok
    ).toBe(true);

    const { pipeline: badPipeline } = newPipeline({ environment: "production" });
    const badCandidate = submit(badPipeline);
    driveToApproved(badPipeline, badCandidate.candidateId);
    expect(badPipeline.activate(badCandidate.candidateId).ok).toBe(false);
  });
});

describe("M11 pipeline — M10 audit mirror integration", () => {
  it("mirrors candidate events into the M10 audit layer", () => {
    const m10 = createM10AuditLayer();
    const { pipeline } = newPipeline({ m10Audit: m10 });
    const candidate = submit(pipeline);
    pipeline.evaluate(candidate.candidateId);

    expect(m10.getEvents().length).toBeGreaterThan(0);
    expect(m10.verifyChain()).toBe(true);
    expect(m10.getEvents().some((entry) => entry.eventType === "PROPOSAL_CREATED")).toBe(true);
    expect(pipeline.getAudit().verifyChain()).toBe(true);
  });
});
