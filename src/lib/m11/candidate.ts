/**
 * M11 — Candidate generator and candidate state machine.
 *
 * M11 consumes an approved M10 handoff artifact (or the field-compatible
 * `ImprovementProposal` from `src/lib/m10/types.ts`) and produces a concrete
 * `ImprovementCandidate` with explicit file changes. M11 does NOT consume the
 * structurally different `ImprovementProposal` from
 * `src/lib/m10/improvement/index.ts` (its action vocabulary has no mapping).
 */

import { isM11HandoffReady } from "../m10/types";
import {
  CandidateState,
  FileChange,
  HandoffInput,
  ImprovementCandidate,
  M11Actor,
  M11_LIMITS,
  M11Result,
  NormalizedHandoff,
  canonicalStringify,
  isValidCandidateTransition,
  m11Fail,
  m11Hash,
  m11Ok,
} from "./types";
import { validateChange } from "./workspace";
import { normalizeRelativePath } from "./paths";

export interface CandidateGenerationInput {
  readonly handoff: HandoffInput;
  readonly changes: readonly FileChange[];
  readonly createdBy: M11Actor;
  readonly correlationId: string;
  readonly title?: string;
  readonly description?: string;
  readonly candidateId?: string;
  readonly now?: string;
}

function isHandoffArtifact(handoff: HandoffInput): handoff is Extract<HandoffInput, { handedOffAt: string }> {
  return Object.prototype.hasOwnProperty.call(handoff, "handedOffAt");
}

/** Derives the required human approval roles, always including "user". */
export function deriveRequiredRoles(handoff: HandoffInput): string[] {
  const roles = new Set<string>();
  for (const requirement of handoff.requiredApprovals ?? []) {
    if (requirement.required && requirement.role !== "auto") {
      roles.add(requirement.role);
    }
  }
  roles.add("user");
  return [...roles];
}

/**
 * Validates a handoff and extracts the M11-relevant fields. Fails closed on
 * any proposal that is not APPROVED or still requires "auto" approval.
 */
export function normalizeHandoff(handoff: HandoffInput): M11Result<NormalizedHandoff> {
  if (handoff === null || typeof handoff !== "object") {
    return m11Fail("VALIDATION_FAILED", "handoff must be an object");
  }
  if (typeof handoff.proposalId !== "string" || handoff.proposalId.trim() === "") {
    return m11Fail("VALIDATION_FAILED", "handoff.proposalId is required");
  }

  if (isHandoffArtifact(handoff)) {
    if (handoff.status !== "APPROVED") {
      return m11Fail("FORBIDDEN", "only APPROVED handoff artifacts may enter M11");
    }
    if (!Array.isArray(handoff.requiredApprovals)) {
      return m11Fail("VALIDATION_FAILED", "handoff.requiredApprovals must be an array");
    }
    if (handoff.requiredApprovals.some((entry) => entry.required && entry.role === "auto")) {
      return m11Fail("FORBIDDEN", "handoff artifact still requires auto approval");
    }
  } else {
    if (!isM11HandoffReady(handoff)) {
      return m11Fail("FORBIDDEN", "proposal is not APPROVED or still requires auto approval");
    }
  }

  return m11Ok({
    proposalId: handoff.proposalId,
    requiredRoles: deriveRequiredRoles(handoff),
    evidence: Array.isArray(handoff.evidence) ? [...handoff.evidence] : [],
  });
}

function generateCandidateId(): string {
  return `cand-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}

/** Deterministic content hash over the candidate's identity-bearing fields. */
export function computeCandidateContentHash(
  proposalId: string,
  title: string,
  description: string,
  changes: readonly FileChange[],
  requiredRoles: readonly string[]
): string {
  const normalizedChanges = [...changes]
    .map((change) => {
      const path = normalizeRelativePath(change.path);
      return {
        path: path.ok ? path.path : change.path,
        operation: change.operation,
        content: change.content,
      };
    })
    .sort((a, b) => a.path.localeCompare(b.path));
  return m11Hash(
    canonicalStringify({
      proposalId,
      title,
      description,
      changes: normalizedChanges,
      requiredRoles: [...requiredRoles].sort(),
    })
  );
}

/**
 * Re-derives a candidate's content hash from its identity-bearing fields.
 * Any post-generation mutation of the changes, title, description, proposal
 * or required roles invalidates the stored hash and is rejected.
 */
export function verifyCandidateIntegrity(
  candidate: ImprovementCandidate
): M11Result<ImprovementCandidate> {
  if (candidate === null || typeof candidate !== "object") {
    return m11Fail("VALIDATION_FAILED", "candidate must be an object");
  }
  if (typeof candidate.contentHash !== "string" || candidate.contentHash.trim() === "") {
    return m11Fail("VALIDATION_FAILED", "candidate.contentHash is required");
  }
  if (!Array.isArray(candidate.changes) || candidate.changes.length === 0) {
    return m11Fail("VALIDATION_FAILED", "candidate must contain at least one change");
  }
  if (candidate.changes.length > M11_LIMITS.MAX_CHANGES_PER_CANDIDATE) {
    return m11Fail(
      "LIMIT_EXCEEDED",
      `candidate exceeds ${M11_LIMITS.MAX_CHANGES_PER_CANDIDATE} changes`
    );
  }
  if (!Array.isArray(candidate.requiredApprovals)) {
    return m11Fail("VALIDATION_FAILED", "candidate.requiredApprovals must be an array");
  }
  if (candidate.createdBy === undefined || candidate.createdBy.kind !== "ai") {
    return m11Fail("FORBIDDEN", "candidate must be created by an AI actor");
  }
  if (!candidate.requiredApprovals.includes("user")) {
    return m11Fail("FORBIDDEN", "candidate must require the user approval role");
  }

  const seenPaths = new Set<string>();
  for (const change of candidate.changes) {
    const invalid = validateChange(change);
    if (invalid !== undefined) return m11Fail("VALIDATION_FAILED", invalid);
    const normalized = normalizeRelativePath(change.path);
    if (!normalized.ok) return m11Fail("VALIDATION_FAILED", normalized.reason);
    if (seenPaths.has(normalized.path)) {
      return m11Fail("CONFLICT", `duplicate change for path: ${normalized.path}`);
    }
    seenPaths.add(normalized.path);
  }

  const expected = computeCandidateContentHash(
    candidate.proposalId,
    candidate.title,
    candidate.description,
    candidate.changes,
    candidate.requiredApprovals
  );
  if (expected !== candidate.contentHash) {
    return m11Fail(
      "FORBIDDEN",
      "candidate content hash mismatch: candidate was modified after generation"
    );
  }
  return m11Ok(candidate);
}

/** Creates a candidate in the DRAFT state from validated inputs. */
export function generateCandidate(input: CandidateGenerationInput): M11Result<ImprovementCandidate> {
  if (input.createdBy === undefined || input.createdBy.kind !== "ai") {
    return m11Fail("FORBIDDEN", "M11 candidates must be generated by an AI actor");
  }
  if (typeof input.correlationId !== "string" || input.correlationId.trim() === "") {
    return m11Fail("VALIDATION_FAILED", "correlationId is required");
  }

  const handoff = normalizeHandoff(input.handoff);
  if (!handoff.ok) return handoff;

  if (!Array.isArray(input.changes) || input.changes.length === 0) {
    return m11Fail("VALIDATION_FAILED", "candidate must contain at least one change");
  }
  if (input.changes.length > M11_LIMITS.MAX_CHANGES_PER_CANDIDATE) {
    return m11Fail(
      "LIMIT_EXCEEDED",
      `candidate exceeds ${M11_LIMITS.MAX_CHANGES_PER_CANDIDATE} changes`
    );
  }

  const seenPaths = new Set<string>();
  for (const change of input.changes) {
    const invalid = validateChange(change);
    if (invalid !== undefined) return m11Fail("VALIDATION_FAILED", invalid);
    const normalized = normalizeRelativePath(change.path);
    if (!normalized.ok) return m11Fail("VALIDATION_FAILED", normalized.reason);
    if (seenPaths.has(normalized.path)) {
      return m11Fail("CONFLICT", `duplicate change for path: ${normalized.path}`);
    }
    seenPaths.add(normalized.path);
  }

  const now = input.now ?? new Date().toISOString();
  const title = input.title ?? `Improvement ${handoff.data.proposalId}`;
  const description = input.description ?? "Controlled self-improvement candidate";
  const requiredRoles = handoff.data.requiredRoles;

  const candidate: ImprovementCandidate = {
    candidateId: input.candidateId ?? generateCandidateId(),
    proposalId: handoff.data.proposalId,
    title,
    description,
    createdBy: input.createdBy,
    correlationId: input.correlationId,
    changes: input.changes.map((change) => ({ ...change })),
    requiredApprovals: requiredRoles,
    evidence: handoff.data.evidence,
    contentHash: computeCandidateContentHash(
      handoff.data.proposalId,
      title,
      description,
      input.changes,
      requiredRoles
    ),
    state: "DRAFT",
    createdAt: now,
    updatedAt: now,
    history: [],
  };

  return m11Ok(candidate);
}

/** Validates and applies one candidate state transition. */
export function transitionCandidate(
  candidate: ImprovementCandidate,
  to: CandidateState,
  options: { reason?: string; now?: string } = {}
): M11Result<ImprovementCandidate> {
  if (!isValidCandidateTransition(candidate.state, to)) {
    return m11Fail(
      "INVALID_STATE",
      `invalid candidate transition ${candidate.state} -> ${to}`
    );
  }
  const at = options.now ?? new Date().toISOString();
  return m11Ok({
    ...candidate,
    state: to,
    updatedAt: at,
    history: [
      ...candidate.history,
      {
        from: candidate.state,
        to,
        at,
        reason: options.reason,
      },
    ],
  });
}
