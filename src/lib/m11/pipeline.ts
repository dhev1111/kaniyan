/**
 * M11 — Controlled self-improvement pipeline orchestrator.
 *
 * Wires the stages together while enforcing the candidate state machine.
 * Each stage persists its artifacts in a session and records an audit event.
 * Activation and rollback delegate to modules that independently recheck
 * every gate and mutate the live store only through permits.
 */

import type { ApprovalStore } from "../capabilities/approvals";
import type { SecurityPolicy } from "../capabilities";
import type { M10AuditLayer } from "../m10/audit";
import {
  CandidateGenerationInput,
  generateCandidate,
  transitionCandidate,
} from "./candidate";
import { evaluateCandidate } from "./evaluation";
import { runTests } from "./test-runner";
import { SecurityValidationInput, ToolRequest, validateSecurity } from "./policy-validation";
import { reviewCandidate } from "./reviewer";
import { ApprovalGateway, createApprovalGateway } from "./approval";
import { createVersionRegistry, VersionRegistry } from "./versions";
import {
  ActivationRecord,
  ApprovalSession,
  CandidateState,
  DeploymentEnvironment,
  EvaluationReport,
  FileChange,
  HandoffInput,
  ImprovementCandidate,
  M11Actor,
  M11_LIMITS,
  M11Result,
  ReviewReport,
  SecurityReport,
  TestReport,
  TestSpec,
  m11Fail,
  m11Ok,
} from "./types";
import {
  CheckpointRegistry,
  activateCandidate,
} from "./activation";
import { rollbackCandidate } from "./rollback";
import { RuntimeMonitor, createRuntimeMonitor } from "./monitoring";
import { M11AuditLayer, createM11AuditLayer } from "./audit";
import {
  IsolatedWorkspace,
  PermitAuthority,
  RepositoryStore,
  createIsolatedWorkspace,
  createPermitAuthority,
  createRepositoryStore,
} from "./workspace";

export interface PipelineDependencies {
  readonly store?: RepositoryStore;
  readonly initialFiles?: Readonly<Record<string, string>>;
  readonly approvalStore: ApprovalStore;
  readonly versions?: VersionRegistry;
  readonly audit?: M11AuditLayer;
  readonly m10Audit?: M10AuditLayer;
  readonly monitor?: RuntimeMonitor;
  readonly permitAuthority?: PermitAuthority;
  readonly checkpoints?: CheckpointRegistry;
  readonly environment?: DeploymentEnvironment;
  readonly policy?: SecurityPolicy;
  readonly now?: () => string;
}

export interface SubmitInput {
  readonly handoff: HandoffInput;
  readonly changes: readonly FileChange[];
  readonly createdBy: M11Actor;
  readonly correlationId: string;
  readonly title?: string;
  readonly description?: string;
  readonly tests?: readonly TestSpec[];
  readonly security?: {
    readonly requestedPermissions?: readonly string[];
    readonly requestedTools?: readonly string[];
    readonly toolRequest?: ToolRequest;
  };
}

export interface CandidateEvaluationResult {
  readonly candidate: ImprovementCandidate;
  readonly evaluation: EvaluationReport;
}

export interface CandidateStageResult {
  readonly candidate: ImprovementCandidate;
  readonly workspaceHash: string;
}

export interface CandidateTestResult {
  readonly candidate: ImprovementCandidate;
  readonly testReport: TestReport;
}

export interface CandidateSecurityResult {
  readonly candidate: ImprovementCandidate;
  readonly securityReport: SecurityReport;
}

export interface CandidateReviewResult {
  readonly candidate: ImprovementCandidate;
  readonly review: ReviewReport;
}

export interface CandidateActivationResult {
  readonly candidate: ImprovementCandidate;
  readonly activation: ActivationRecord;
}

export interface RuntimeFailureResult {
  readonly rolledBack: boolean;
  readonly candidate?: ImprovementCandidate;
}

export interface SelfImprovementPipeline {
  submit(input: SubmitInput): M11Result<ImprovementCandidate>;
  evaluate(candidateId: string): M11Result<CandidateEvaluationResult>;
  stage(candidateId: string): M11Result<CandidateStageResult>;
  runTests(candidateId: string): M11Result<CandidateTestResult>;
  validateSecurity(candidateId: string): M11Result<CandidateSecurityResult>;
  review(candidateId: string, reviewer: M11Actor): M11Result<CandidateReviewResult>;
  requestApproval(candidateId: string): M11Result<ApprovalSession>;
  approve(
    candidateId: string,
    role: string,
    approver: M11Actor,
    reason?: string
  ): M11Result<ApprovalSession>;
  deny(candidateId: string, approver: M11Actor, reason?: string): M11Result<ApprovalSession>;
  activate(
    candidateId: string,
    options?: { environment?: DeploymentEnvironment; productionAuthorized?: boolean }
  ): M11Result<CandidateActivationResult>;
  rollback(candidateId: string, reason: string): M11Result<RuntimeFailureResult>;
  recordRuntimeSuccess(candidateId: string): M11Result<void>;
  recordRuntimeFailure(candidateId: string, detail: string): M11Result<RuntimeFailureResult>;
  getCandidate(candidateId: string): ImprovementCandidate | undefined;
  getAudit(): M11AuditLayer;
  getVersions(): VersionRegistry;
  getStore(): RepositoryStore;
  getMonitor(): RuntimeMonitor;
}

interface PipelineSession {
  candidate: ImprovementCandidate;
  tests: readonly TestSpec[];
  securityOptions?: SubmitInput["security"];
  isolated?: IsolatedWorkspace;
  evaluation?: EvaluationReport;
  expectedPostHash?: string;
  testReport?: TestReport;
  securityReport?: SecurityReport;
  review?: ReviewReport;
  approval?: ApprovalSession;
  activation?: ActivationRecord;
}

function defaultTests(changes: readonly FileChange[]): TestSpec[] {
  return changes.map((change, index) => ({
    testId: `default-test-${index + 1}`,
    type: change.operation === "DELETE" ? "FILE_NOT_EXISTS" : "FILE_EXISTS",
    path: change.path,
    description: `default ${change.operation} check for ${change.path}`,
  }));
}

export function createSelfImprovementPipeline(
  deps: PipelineDependencies
): SelfImprovementPipeline {
  const now = deps.now;
  const permitAuthority = deps.permitAuthority ?? createPermitAuthority();
  const store =
    deps.store ?? createRepositoryStore(deps.initialFiles ?? {}, permitAuthority);
  const versions = deps.versions ?? createVersionRegistry();
  const monitor = deps.monitor ?? createRuntimeMonitor();
  const checkpoints: CheckpointRegistry = deps.checkpoints ?? new Map();
  const audit =
    deps.audit ?? createM11AuditLayer(deps.m10Audit ? { mirror: deps.m10Audit } : {});
  const gateway: ApprovalGateway = createApprovalGateway(deps.approvalStore);
  const environment: DeploymentEnvironment = deps.environment ?? "development";
  const sessions = new Map<string, PipelineSession>();

  function timestamp(): string {
    return now ? now() : new Date().toISOString();
  }

  function requireSession(candidateId: string): M11Result<PipelineSession> {
    const session = sessions.get(candidateId);
    if (session === undefined) {
      return m11Fail("NOT_FOUND", `unknown candidate ${candidateId}`);
    }
    return m11Ok(session);
  }

  function advance(
    session: PipelineSession,
    to: CandidateState,
    reason: string
  ): M11Result<ImprovementCandidate> {
    const result = transitionCandidate(session.candidate, to, { reason, now: timestamp() });
    if (!result.ok) return result;
    session.candidate = result.data;
    return result;
  }

  function record(
    eventType: Parameters<M11AuditLayer["record"]>[0]["eventType"],
    actor: string,
    candidateId: string | undefined,
    correlationId: string,
    details?: Record<string, unknown>
  ): void {
    audit.record({ eventType, actor, candidateId, correlationId, details });
  }

  function rollbackInternal(
    candidateId: string,
    reason: string
  ): M11Result<RuntimeFailureResult> {
    const sessionResult = requireSession(candidateId);
    if (!sessionResult.ok) return sessionResult;
    const session = sessionResult.data;

    if (session.candidate.state !== "ACTIVE" || session.activation === undefined) {
      return m11Fail(
        "INVALID_STATE",
        `rollback requires ACTIVE with an activation (is ${session.candidate.state})`
      );
    }

    const rolledBack = rollbackCandidate(
      { store, versions, permitAuthority, checkpoints, now },
      { candidate: session.candidate, activation: session.activation, reason }
    );
    if (!rolledBack.ok) return rolledBack;

    session.candidate = rolledBack.data.candidate;
    monitor.reset(candidateId);
    record("ROLLBACK_EXECUTED", "m11-monitor", candidateId, session.candidate.correlationId, {
      checkpointId: rolledBack.data.result.checkpointId,
      restoredHash: rolledBack.data.result.restoredHash,
      reason,
    });
    return m11Ok({ rolledBack: true, candidate: session.candidate });
  }

  return {
    submit(input: SubmitInput): M11Result<ImprovementCandidate> {
      if (sessions.size >= M11_LIMITS.MAX_CANDIDATES_PER_SESSION) {
        return m11Fail(
          "LIMIT_EXCEEDED",
          `session exceeds ${M11_LIMITS.MAX_CANDIDATES_PER_SESSION} candidates`
        );
      }
      const generationInput: CandidateGenerationInput = {
        handoff: input.handoff,
        changes: input.changes,
        createdBy: input.createdBy,
        correlationId: input.correlationId,
        title: input.title,
        description: input.description,
      };
      const generated = generateCandidate(generationInput);
      if (!generated.ok) return generated;

      const candidate = generated.data;
      sessions.set(candidate.candidateId, {
        candidate,
        tests: input.tests ?? defaultTests(input.changes),
        securityOptions: input.security,
      });
      record(
        "CANDIDATE_CREATED",
        candidate.createdBy.id,
        candidate.candidateId,
        candidate.correlationId,
        {
          proposalId: candidate.proposalId,
          contentHash: candidate.contentHash,
          changeCount: candidate.changes.length,
          requiredRoles: [...candidate.requiredApprovals],
        }
      );
      return m11Ok(candidate);
    },

    evaluate(candidateId: string): M11Result<CandidateEvaluationResult> {
      const sessionResult = requireSession(candidateId);
      if (!sessionResult.ok) return sessionResult;
      const session = sessionResult.data;

      if (session.candidate.state !== "DRAFT") {
        return m11Fail(
          "INVALID_STATE",
          `evaluate requires DRAFT (is ${session.candidate.state})`
        );
      }

      const evaluated = evaluateCandidate(session.candidate, store.getFiles());
      if (!evaluated.ok) {
        advance(session, "EVALUATION_FAILED", evaluated.error.message);
        record(
          "CANDIDATE_EVALUATED",
          session.candidate.createdBy.id,
          candidateId,
          session.candidate.correlationId,
          { status: "FAILURE", error: evaluated.error.message }
        );
        return m11Fail(evaluated.error.code, evaluated.error.message);
      }

      session.evaluation = evaluated.data.report;
      session.expectedPostHash = evaluated.data.expectedPostHash;

      if (evaluated.data.report.status !== "SUCCESS") {
        advance(session, "EVALUATION_FAILED", `evaluation status ${evaluated.data.report.status}`);
        record(
          "CANDIDATE_EVALUATED",
          session.candidate.createdBy.id,
          candidateId,
          session.candidate.correlationId,
          { status: evaluated.data.report.status, confidence: evaluated.data.report.confidence }
        );
        return m11Fail(
          "VALIDATION_FAILED",
          `evaluation status ${evaluated.data.report.status}`
        );
      }

      const advanced = advance(session, "EVALUATED", "evaluation succeeded");
      if (!advanced.ok) return advanced;
      record(
        "CANDIDATE_EVALUATED",
        session.candidate.createdBy.id,
        candidateId,
        session.candidate.correlationId,
        {
          status: evaluated.data.report.status,
          confidence: evaluated.data.report.confidence,
          coverage: evaluated.data.report.coverage,
        }
      );
      return m11Ok({ candidate: session.candidate, evaluation: evaluated.data.report });
    },

    stage(candidateId: string): M11Result<CandidateStageResult> {
      const sessionResult = requireSession(candidateId);
      if (!sessionResult.ok) return sessionResult;
      const session = sessionResult.data;

      if (session.candidate.state !== "EVALUATED" || session.evaluation === undefined) {
        return m11Fail(
          "INVALID_STATE",
          `stage requires EVALUATED (is ${session.candidate.state})`
        );
      }

      const workspace = createIsolatedWorkspace(store.snapshot());
      const applied = workspace.apply(session.candidate.changes);
      if (!applied.ok) {
        advance(session, "REJECTED", applied.error.message);
        return m11Fail(applied.error.code, applied.error.message);
      }

      if (
        session.expectedPostHash !== undefined &&
        workspace.hash() !== session.expectedPostHash
      ) {
        advance(session, "REJECTED", "live store changed since evaluation");
        return m11Fail("CONFLICT", "live store changed since evaluation; candidate is stale");
      }

      session.isolated = workspace;
      const advanced = advance(session, "STAGED", "changes staged in isolated workspace");
      if (!advanced.ok) return advanced;
      record(
        "WORKSPACE_STAGED",
        session.candidate.createdBy.id,
        candidateId,
        session.candidate.correlationId,
        { workspaceHash: workspace.hash(), baseHash: workspace.baseHash() }
      );
      return m11Ok({ candidate: session.candidate, workspaceHash: workspace.hash() });
    },

    runTests(candidateId: string): M11Result<CandidateTestResult> {
      const sessionResult = requireSession(candidateId);
      if (!sessionResult.ok) return sessionResult;
      const session = sessionResult.data;

      if (session.candidate.state !== "STAGED" || session.isolated === undefined) {
        return m11Fail(
          "INVALID_STATE",
          `runTests requires STAGED (is ${session.candidate.state})`
        );
      }

      const outcome = runTests(session.isolated.snapshot(), session.tests);
      if (!outcome.ok) return outcome;
      session.testReport = outcome.data.report;

      if (!outcome.data.report.passed) {
        advance(session, "TEST_FAILED", `${outcome.data.report.failed} test(s) failed`);
        record(
          "TEST_COMPLETED",
          session.candidate.createdBy.id,
          candidateId,
          session.candidate.correlationId,
          { passed: false, failed: outcome.data.report.failed, total: outcome.data.report.total }
        );
        return m11Fail("VALIDATION_FAILED", `${outcome.data.report.failed} test(s) failed`);
      }

      const advanced = advance(session, "TESTED", "tests passed");
      if (!advanced.ok) return advanced;
      record(
        "TEST_COMPLETED",
        session.candidate.createdBy.id,
        candidateId,
        session.candidate.correlationId,
        { passed: true, total: outcome.data.report.total }
      );
      return m11Ok({ candidate: session.candidate, testReport: outcome.data.report });
    },

    validateSecurity(candidateId: string): M11Result<CandidateSecurityResult> {
      const sessionResult = requireSession(candidateId);
      if (!sessionResult.ok) return sessionResult;
      const session = sessionResult.data;

      if (session.candidate.state !== "TESTED" || session.isolated === undefined) {
        return m11Fail(
          "INVALID_STATE",
          `validateSecurity requires TESTED (is ${session.candidate.state})`
        );
      }

      const validationInput: SecurityValidationInput = {
        candidate: session.candidate,
        snapshot: session.isolated.snapshot(),
        policy: deps.policy,
        requestedPermissions: session.securityOptions?.requestedPermissions,
        requestedTools: session.securityOptions?.requestedTools,
        toolRequest: session.securityOptions?.toolRequest,
      };
      const report = validateSecurity(validationInput);
      session.securityReport = report;

      if (!report.valid) {
        advance(session, "SECURITY_REJECTED", "security validation failed");
        record(
          "SECURITY_VIOLATION",
          session.candidate.createdBy.id,
          candidateId,
          session.candidate.correlationId,
          { findings: report.findings.map((finding) => finding.code) }
        );
        return m11Fail(
          "FORBIDDEN",
          `security validation failed: ${report.findings.map((finding) => finding.code).join(", ")}`
        );
      }

      const advanced = advance(session, "SECURITY_APPROVED", "security validation passed");
      if (!advanced.ok) return advanced;
      record(
        "SECURITY_VALIDATED",
        session.candidate.createdBy.id,
        candidateId,
        session.candidate.correlationId,
        { findings: report.findings.length }
      );
      return m11Ok({ candidate: session.candidate, securityReport: report });
    },

    review(candidateId: string, reviewer: M11Actor): M11Result<CandidateReviewResult> {
      const sessionResult = requireSession(candidateId);
      if (!sessionResult.ok) return sessionResult;
      const session = sessionResult.data;

      if (
        session.candidate.state !== "SECURITY_APPROVED" ||
        session.evaluation === undefined ||
        session.testReport === undefined ||
        session.securityReport === undefined
      ) {
        return m11Fail(
          "INVALID_STATE",
          `review requires SECURITY_APPROVED with complete artifacts (is ${session.candidate.state})`
        );
      }

      const report = reviewCandidate({
        candidate: session.candidate,
        evaluation: session.evaluation,
        testReport: session.testReport,
        securityReport: session.securityReport,
        reviewer,
      });
      session.review = report;

      if (report.decision !== "APPROVED") {
        advance(session, "REVIEW_REJECTED", "independent review rejected");
        record(
          "REVIEW_COMPLETED",
          reviewer.id,
          candidateId,
          session.candidate.correlationId,
          { decision: report.decision, findings: report.findings.map((finding) => finding.code) }
        );
        return m11Fail(
          "FORBIDDEN",
          `review rejected: ${report.findings.map((finding) => finding.code).join(", ")}`
        );
      }

      const advanced = advance(session, "REVIEW_APPROVED", "independent review approved");
      if (!advanced.ok) return advanced;
      record(
        "REVIEW_COMPLETED",
        reviewer.id,
        candidateId,
        session.candidate.correlationId,
        { decision: report.decision }
      );
      return m11Ok({ candidate: session.candidate, review: report });
    },

    requestApproval(candidateId: string): M11Result<ApprovalSession> {
      const sessionResult = requireSession(candidateId);
      if (!sessionResult.ok) return sessionResult;
      const session = sessionResult.data;

      if (session.candidate.state !== "REVIEW_APPROVED") {
        return m11Fail(
          "INVALID_STATE",
          `requestApproval requires REVIEW_APPROVED (is ${session.candidate.state})`
        );
      }

      const requested = gateway.request({
        candidate: session.candidate,
        requester: session.candidate.createdBy,
        requiredRoles: session.candidate.requiredApprovals,
      });
      if (!requested.ok) return requested;

      session.approval = requested.data;
      const advanced = advance(session, "AWAITING_APPROVAL", "approval requested");
      if (!advanced.ok) return advanced;
      record(
        "APPROVAL_REQUESTED",
        session.candidate.createdBy.id,
        candidateId,
        session.candidate.correlationId,
        { ticketId: requested.data.ticketId, requiredRoles: [...requested.data.requiredRoles] }
      );
      return m11Ok(requested.data);
    },

    approve(
      candidateId: string,
      role: string,
      approver: M11Actor,
      reason?: string
    ): M11Result<ApprovalSession> {
      const sessionResult = requireSession(candidateId);
      if (!sessionResult.ok) return sessionResult;
      const session = sessionResult.data;

      if (session.candidate.state !== "AWAITING_APPROVAL") {
        return m11Fail(
          "INVALID_STATE",
          `approve requires AWAITING_APPROVAL (is ${session.candidate.state})`
        );
      }

      const approved = gateway.approve(candidateId, role, approver, { reason });
      if (!approved.ok) return approved;
      session.approval = approved.data;

      record(
        "APPROVAL_GRANTED",
        approver.id,
        candidateId,
        session.candidate.correlationId,
        { role, complete: approved.data.status === "approved", ticketId: approved.data.ticketId }
      );

      if (approved.data.status === "approved") {
        const advanced = advance(session, "APPROVED", "all required roles approved");
        if (!advanced.ok) return advanced;
      }
      return m11Ok(approved.data);
    },

    deny(candidateId: string, approver: M11Actor, reason?: string): M11Result<ApprovalSession> {
      const sessionResult = requireSession(candidateId);
      if (!sessionResult.ok) return sessionResult;
      const session = sessionResult.data;

      if (session.candidate.state !== "AWAITING_APPROVAL") {
        return m11Fail(
          "INVALID_STATE",
          `deny requires AWAITING_APPROVAL (is ${session.candidate.state})`
        );
      }

      const denied = gateway.deny(candidateId, approver, reason);
      if (!denied.ok) return denied;
      session.approval = denied.data;

      advance(session, "APPROVAL_DENIED", reason ?? "approval denied");
      record(
        "APPROVAL_DENIED",
        approver.id,
        candidateId,
        session.candidate.correlationId,
        { reason: reason ?? "denied", ticketId: denied.data.ticketId }
      );
      return m11Ok(denied.data);
    },

    activate(
      candidateId: string,
      options: { environment?: DeploymentEnvironment; productionAuthorized?: boolean } = {}
    ): M11Result<CandidateActivationResult> {
      const sessionResult = requireSession(candidateId);
      if (!sessionResult.ok) return sessionResult;
      const session = sessionResult.data;

      if (
        session.candidate.state !== "APPROVED" ||
        session.isolated === undefined ||
        session.evaluation === undefined ||
        session.testReport === undefined ||
        session.securityReport === undefined ||
        session.review === undefined ||
        session.approval === undefined
      ) {
        return m11Fail(
          "INVALID_STATE",
          `activate requires APPROVED with complete artifacts (is ${session.candidate.state})`
        );
      }

      // A production-configured pipeline can never be downgraded per call.
      const effectiveEnvironment: DeploymentEnvironment =
        environment === "production" ? "production" : options.environment ?? environment;

      const outcome = activateCandidate(
        { store, versions, permitAuthority, checkpoints, now, approvalStore: deps.approvalStore },
        {
          candidate: session.candidate,
          isolated: session.isolated,
          evaluation: session.evaluation,
          testReport: session.testReport,
          securityReport: session.securityReport,
          review: session.review,
          approval: session.approval,
          environment: effectiveEnvironment,
          productionAuthorized: options.productionAuthorized,
          policy: deps.policy,
          requestedPermissions: session.securityOptions?.requestedPermissions,
          requestedTools: session.securityOptions?.requestedTools,
          toolRequest: session.securityOptions?.toolRequest,
        }
      );

      session.candidate = outcome.candidate;

      if (!outcome.ok) {
        record(
          "ACTIVATION_COMPLETED",
          session.candidate.createdBy.id,
          candidateId,
          session.candidate.correlationId,
          // Never copy raw exception text into the audit log: storage errors
          // can embed secrets (DSNs, tokens). The caller still receives the
          // detailed error; the audit keeps only the stable error code.
          { ok: false, error: outcome.error.code }
        );
        return m11Fail(outcome.error.code, outcome.error.message);
      }

      session.activation = outcome.activation;
      record(
        "CHECKPOINT_CREATED",
        "m11-activation",
        candidateId,
        session.candidate.correlationId,
        {
          checkpointId: outcome.activation.checkpointId,
          preStateHash: outcome.activation.preStateHash,
          postStateHash: outcome.activation.postStateHash,
        }
      );
      record(
        "ACTIVATION_COMPLETED",
        session.candidate.createdBy.id,
        candidateId,
        session.candidate.correlationId,
        {
          ok: true,
          versionId: outcome.activation.versionId,
          environment: outcome.activation.environment,
        }
      );
      return m11Ok({ candidate: session.candidate, activation: outcome.activation });
    },

    rollback(candidateId: string, reason: string): M11Result<RuntimeFailureResult> {
      return rollbackInternal(candidateId, reason);
    },

    recordRuntimeSuccess(candidateId: string): M11Result<void> {
      const sessionResult = requireSession(candidateId);
      if (!sessionResult.ok) return sessionResult;
      const session = sessionResult.data;
      if (session.candidate.state !== "ACTIVE") {
        return m11Fail(
          "INVALID_STATE",
          "runtime monitoring only applies to ACTIVE candidates"
        );
      }
      monitor.recordSuccess(candidateId);
      return m11Ok(undefined);
    },

    recordRuntimeFailure(candidateId: string, detail: string): M11Result<RuntimeFailureResult> {
      const sessionResult = requireSession(candidateId);
      if (!sessionResult.ok) return sessionResult;
      const session = sessionResult.data;

      if (session.candidate.state !== "ACTIVE") {
        return m11Fail("INVALID_STATE", "runtime monitoring only applies to ACTIVE candidates");
      }

      const result = monitor.recordFailure(candidateId, detail);
      record(
        "FAILURE_DETECTED",
        "m11-monitor",
        candidateId,
        session.candidate.correlationId,
        {
          consecutiveFailures: result.consecutiveFailures,
          thresholdReached: result.thresholdReached,
          failureType: result.failureSignal?.type,
        }
      );

      if (!result.thresholdReached) {
        return m11Ok({ rolledBack: false });
      }

      const rolledBack = rollbackInternal(candidateId, `failure threshold reached: ${detail}`);
      if (!rolledBack.ok) return rolledBack;
      return m11Ok({ rolledBack: true, candidate: rolledBack.data.candidate });
    },

    getCandidate(candidateId: string): ImprovementCandidate | undefined {
      return sessions.get(candidateId)?.candidate;
    },

    getAudit(): M11AuditLayer {
      return audit;
    },

    getVersions(): VersionRegistry {
      return versions;
    },

    getStore(): RepositoryStore {
      return store;
    },

    getMonitor(): RuntimeMonitor {
      return monitor;
    },
  };
}
