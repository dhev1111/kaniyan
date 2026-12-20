/**
 * M11 — Controlled activation.
 *
 * Activation independently rechecks every gate (never trusting the pipeline),
 * creates and verifies an M7 rollback checkpoint BEFORE mutating the live
 * store, and only mutates the live store through an ACTIVATE permit. On any
 * post-mutation failure the exact pre-activation snapshot is restored.
 */

import { createCheckpoint, verifyCheckpointIntegrity } from "../projects/checkpoints";
import type { Checkpoint } from "../projects/types";
import type { ApprovalStore } from "../capabilities/approvals";
import type { SecurityPolicy } from "../capabilities";
import { transitionCandidate, verifyCandidateIntegrity } from "./candidate";
import { ToolRequest, validateSecurity } from "./policy-validation";
import {
  IsolatedWorkspace,
  PermitAuthority,
  RepositoryStore,
  applyChanges,
  computeChangesFingerprint,
  computeFilesFingerprint,
  computeWorkspaceHash,
  createSnapshot,
} from "./workspace";
import {
  ActivationRecord,
  ApprovalSession,
  DeploymentEnvironment,
  EvaluationReport,
  ImprovementCandidate,
  M11Error,
  ReviewReport,
  SecurityReport,
  TestReport,
  WorkspaceSnapshot,
} from "./types";
import type { VersionRegistry } from "./versions";

export interface CheckpointRecord {
  readonly checkpoint: Checkpoint;
  readonly preState: WorkspaceSnapshot;
}

export type CheckpointRegistry = Map<string, CheckpointRecord>;

export interface ActivationDependencies {
  readonly store: RepositoryStore;
  readonly versions: VersionRegistry;
  readonly permitAuthority: PermitAuthority;
  readonly checkpoints: CheckpointRegistry;
  /** Optional M6 store used to bind the approval ticket to the candidate content. */
  readonly approvalStore?: ApprovalStore;
  readonly now?: () => string;
}

export interface ActivationInput {
  readonly candidate: ImprovementCandidate;
  readonly isolated: IsolatedWorkspace;
  readonly evaluation: EvaluationReport;
  readonly testReport: TestReport;
  readonly securityReport: SecurityReport;
  readonly review: ReviewReport;
  readonly approval: ApprovalSession;
  readonly environment: DeploymentEnvironment;
  readonly productionAuthorized?: boolean;
  /** Security context re-applied during the independent activation re-scan. */
  readonly policy?: SecurityPolicy;
  readonly requestedPermissions?: readonly string[];
  readonly requestedTools?: readonly string[];
  readonly toolRequest?: ToolRequest;
}

export type ActivationOutcome =
  | { ok: true; candidate: ImprovementCandidate; activation: ActivationRecord }
  | { ok: false; error: M11Error; candidate: ImprovementCandidate };

function approvalGate(
  candidate: ImprovementCandidate,
  approval: ApprovalSession
): string | undefined {
  if (approval.candidateId !== candidate.candidateId) {
    return "approval does not belong to this candidate";
  }
  if (approval.status !== "approved") {
    return `approval status is ${approval.status}`;
  }
  if (typeof approval.ticketId !== "string" || approval.ticketId.trim() === "") {
    return "approval ticketId is required";
  }
  if (approval.requester.kind !== "ai") {
    return "approval requester must be an AI actor";
  }
  if (approval.requester.id !== candidate.createdBy.id) {
    return "approval requester must be the candidate creator";
  }

  const required = new Set(candidate.requiredApprovals);
  if (!required.has("user")) {
    return "candidate must require the user approval role";
  }
  const approvalRoles = new Set(approval.requiredRoles);
  for (const role of required) {
    if (!approvalRoles.has(role)) {
      return `required role "${role}" missing from approval`;
    }
  }
  for (const role of approvalRoles) {
    if (!required.has(role)) {
      return `approval role "${role}" is not required by this candidate`;
    }
  }

  const covered = new Set<string>();
  const approvers = new Set<string>();
  for (const entry of approval.roleApprovals) {
    if (entry.approver.kind !== "human") {
      return "all approvers must be human";
    }
    if (entry.approver.id === approval.requester.id) {
      return "requester cannot approve their own request";
    }
    if (entry.approver.id === candidate.createdBy.id) {
      return "candidate creator cannot approve its own candidate";
    }
    if (!required.has(entry.role)) {
      return `approval role "${entry.role}" is not required by this candidate`;
    }
    if (covered.has(entry.role)) {
      return `role "${entry.role}" was approved more than once`;
    }
    if (approvers.has(entry.approver.id)) {
      return "one approver cannot cover multiple required roles";
    }
    covered.add(entry.role);
    approvers.add(entry.approver.id);
  }

  for (const role of candidate.requiredApprovals) {
    if (!approval.requiredRoles.includes(role)) {
      return `required role "${role}" missing from approval`;
    }
    if (!covered.has(role)) {
      return `required role "${role}" not approved`;
    }
  }
  return undefined;
}

/**
 * When an M6 approval store is supplied, verify the ticket actually references
 * this candidate's content. This closes the gap where a fully forged candidate
 * object could carry a recomputed content hash.
 */
function approvalTicketGate(
  deps: ActivationDependencies,
  candidate: ImprovementCandidate,
  approval: ApprovalSession
): string | undefined {
  if (deps.approvalStore === undefined) return undefined;
  const ticket = deps.approvalStore.get(approval.ticketId);
  if (ticket === undefined) return "approval ticket not found";
  if (ticket.operationId !== candidate.candidateId) {
    return "approval ticket belongs to a different candidate";
  }
  if (ticket.toolId !== "m11.candidate.activate" || ticket.action !== "candidate.activate") {
    return "approval ticket is not scoped to candidate activation";
  }
  if (ticket.inputFingerprint !== candidate.contentHash) {
    return "approval ticket is not bound to this candidate content";
  }
  if (ticket.requester !== candidate.createdBy.id) {
    return "approval ticket requester does not match the candidate creator";
  }
  if (ticket.status !== "approved") {
    return `approval ticket status is ${ticket.status}`;
  }
  return undefined;
}

function generateActivationId(): string {
  return `act-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}

export function activateCandidate(
  deps: ActivationDependencies,
  input: ActivationInput
): ActivationOutcome {
  const now = deps.now ? deps.now() : new Date().toISOString();

  if (input.candidate.state !== "APPROVED") {
    return {
      ok: false,
      error: {
        code: "INVALID_STATE",
        message: `candidate must be APPROVED to activate (is ${input.candidate.state})`,
      },
      candidate: input.candidate,
    };
  }

  const toActivating = transitionCandidate(input.candidate, "ACTIVATING", {
    reason: "activation started",
    now,
  });
  if (!toActivating.ok) {
    return { ok: false, error: toActivating.error, candidate: input.candidate };
  }
  const activating = toActivating.data;

  const fail = (code: M11Error["code"], message: string): ActivationOutcome => {
    const failed = transitionCandidate(activating, "ACTIVATION_FAILED", {
      reason: message,
      now,
    });
    return {
      ok: false,
      error: { code, message },
      candidate: failed.ok ? failed.data : activating,
    };
  };

  // A candidate may be activated at most once. This blocks replaying a stale
  // APPROVED candidate object (and its old approval) after a rollback.
  const existingVersion = deps.versions.getByCandidate(input.candidate.candidateId);
  if (existingVersion !== undefined) {
    return fail(
      "CONFLICT",
      `candidate ${input.candidate.candidateId} already has version ${existingVersion.versionId}; re-activation is not permitted`
    );
  }

  // ---- Independent gate rechecks -----------------------------------------
  if (!input.testReport.passed) {
    return fail("FORBIDDEN", "tests did not pass");
  }
  if (!input.securityReport.valid) {
    return fail("FORBIDDEN", "security report is invalid");
  }
  if (input.review.decision !== "APPROVED") {
    return fail("FORBIDDEN", "independent reviewer did not approve");
  }
  if (
    input.evaluation.status !== "SUCCESS" ||
    input.evaluation.confidence < 0.8 ||
    input.evaluation.coverage < 0.8
  ) {
    return fail("FORBIDDEN", "evaluation did not reach SUCCESS at required confidence/coverage");
  }

  const candidateIntegrity = verifyCandidateIntegrity(input.candidate);
  if (!candidateIntegrity.ok) {
    return fail(candidateIntegrity.error.code, candidateIntegrity.error.message);
  }

  const approvalIssue = approvalGate(input.candidate, input.approval);
  if (approvalIssue !== undefined) {
    return fail("FORBIDDEN", approvalIssue);
  }
  const ticketIssue = approvalTicketGate(deps, input.candidate, input.approval);
  if (ticketIssue !== undefined) {
    return fail("FORBIDDEN", ticketIssue);
  }

  const rescan = validateSecurity({
    candidate: input.candidate,
    policy: input.policy,
    requestedPermissions: input.requestedPermissions,
    requestedTools: input.requestedTools,
    toolRequest: input.toolRequest,
  });
  if (!rescan.valid) {
    const summary = rescan.findings.map((finding) => finding.code).join(", ");
    return fail("FORBIDDEN", `security re-scan failed: ${summary}`);
  }

  if (input.environment === "production" && input.productionAuthorized !== true) {
    return fail("FORBIDDEN", "production activation requires explicit productionAuthorized=true");
  }

  // ---- Tamper check: recompute post-state from the live store -------------
  const recomputed = applyChanges(deps.store.getFiles(), input.candidate.changes);
  if (!recomputed.ok) {
    return fail(recomputed.error.code, recomputed.error.message);
  }
  const expectedPostHash = computeWorkspaceHash(recomputed.data);
  if (expectedPostHash !== input.isolated.hash()) {
    return fail(
      "CONFLICT",
      "live store diverged from the isolated workspace; candidate is stale or tampered"
    );
  }

  // ---- M7 checkpoint (verified before any mutation) -----------------------
  const preSnapshot = createSnapshot(deps.store.getFiles());
  const checkpoint = createCheckpoint(
    `m11:${input.candidate.candidateId}`,
    preSnapshot.hash,
    new Map(),
    [],
    [],
    {
      recoverableExecutionState: "M11_ACTIVATION",
      artifactReferences: [input.candidate.contentHash, expectedPostHash],
      approvalReferences: [input.approval.ticketId],
      actor: input.candidate.createdBy.id,
      operationId: input.candidate.candidateId,
      version: "1.0",
    }
  );
  const checkpointIntegrity = verifyCheckpointIntegrity(checkpoint);
  if (!checkpointIntegrity.valid) {
    return fail(
      "OPERATION_FAILED",
      `rollback checkpoint failed integrity: ${checkpointIntegrity.error ?? "unknown"}`
    );
  }

  // Consume the approval ticket before mutating so an approved ticket can
  // never be replayed. A failed activation burns the approval (fail-closed).
  if (deps.approvalStore !== undefined) {
    const consumed = deps.approvalStore.consume(input.approval.ticketId);
    if (consumed === undefined) {
      return fail("FORBIDDEN", "approval ticket could not be consumed");
    }
  }

  // ---- Live mutation through payload-bound, single-use permits ------------
  const activateFingerprint = computeChangesFingerprint(input.candidate.changes);
  const restoreFingerprint = computeFilesFingerprint(preSnapshot.files);
  const restore = (): void => {
    deps.store.replaceAll(
      preSnapshot.files,
      deps.permitAuthority.issue("ROLLBACK", restoreFingerprint)
    );
  };

  const priorActiveVersion = deps.versions.getActive();

  let createdVersionId: string | undefined;
  try {
    const applied = deps.store.apply(
      input.candidate.changes,
      deps.permitAuthority.issue("ACTIVATE", activateFingerprint)
    );
    if (!applied.ok) {
      // A storage layer may write and then report failure. Restore before
      // returning so a failed activation never leaves a partial write behind.
      try {
        restore();
      } catch {
        // best-effort; the original storage error is still reported
      }
      return fail(applied.error.code, applied.error.message);
    }

    if (deps.store.hash() !== expectedPostHash) {
      restore();
      return fail("OPERATION_FAILED", "post-activation hash mismatch; live state restored");
    }

    const version = deps.versions.activate(input.candidate.candidateId, expectedPostHash);
    if (!version.ok) {
      restore();
      return fail(version.error.code, version.error.message);
    }
    createdVersionId = version.data.versionId;

    const activation: ActivationRecord = {
      activationId: generateActivationId(),
      candidateId: input.candidate.candidateId,
      checkpointId: checkpoint.checkpointId,
      preStateHash: preSnapshot.hash,
      postStateHash: expectedPostHash,
      environment: input.environment,
      productionAuthorized: input.productionAuthorized === true,
      versionId: version.data.versionId,
      parentVersionId: version.data.parentVersionId,
      activatedAt: now,
    };

    const active = transitionCandidate(activating, "ACTIVE", {
      reason: "activation completed",
      now,
    });
    if (!active.ok) {
      deps.versions.markRolledBack(version.data.versionId);
      restore();
      return fail(active.error.code, active.error.message);
    }

    deps.checkpoints.set(checkpoint.checkpointId, { checkpoint, preState: preSnapshot });
    return { ok: true, candidate: active.data, activation };
  } catch (error) {
    // Storage may mutate and then throw (e.g. fsync failure after the write),
    // so `mutated` cannot be trusted as the signal to restore. Always attempt
    // to restore the exact pre-activation snapshot, and roll back any version
    // that the registry created before the failure.
    const createdVersion =
      createdVersionId ?? deps.versions.getByCandidate(input.candidate.candidateId)?.versionId;
    if (createdVersion !== undefined) {
      try {
        deps.versions.markRolledBack(createdVersion);
      } catch {
        // best-effort version cleanup
      }
    }
    // `versions.activate` may have superseded the previously active version
    // before failing. Restore it so a failed activation cannot orphan the
    // running version while the live store is rolled back.
    if (priorActiveVersion !== undefined) {
      try {
        deps.versions.reactivate(priorActiveVersion.versionId);
      } catch {
        // best-effort version restoration
      }
    }
    try {
      restore();
    } catch {
      // best-effort restoration; the failure is still reported below
    }
    return fail(
      "OPERATION_FAILED",
      `activation failed: ${error instanceof Error ? error.message : String(error)}`
    );
  }
}
