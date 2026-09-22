/**
 * M9 — M7 checkpoint integration adapter.
 * Validates M9 checkpoint state, constructs M7 checkpoint input,
 * calls M7 createCheckpoint/verifyCheckpointIntegrity.
 */

import { M7_LIMITS } from "../../projects/limits";
import {
  createCheckpoint,
  verifyCheckpointIntegrity,
  canonicalizeCheckpoint,
  computeIntegrityHash,
} from "../../projects/checkpoints";
import { M9_LIMITS } from "../limits";
import { nowIso } from "../../memory/util";
import type { InteractionCheckpointPayload, CapabilityReference } from "../types";
import type { Checkpoint, TaskStatus } from "../../projects/types";

export interface M9CheckpointInput {
  readonly projectId: string;
  readonly projectVersion: string;
  readonly taskStates: Map<string, TaskStatus>;
  readonly completedTasks: string[];
  readonly pendingTasks: string[];
  readonly recoverableExecutionState: string;
  readonly capabilityVersions: Map<string, number>;
  readonly artifactReferences: string[];
  readonly approvalReferences: string[];
  readonly actor: string;
  readonly operationId: string;
  readonly version: string;
}

export interface M9CheckpointResult {
  readonly ok: boolean;
  readonly checkpoint?: Checkpoint;
  readonly error?: string;
}

export function validateCheckpointPayload(
  payload: InteractionCheckpointPayload,
): { valid: boolean; issues: string[] } {
  const issues: string[] = [];

  const state = payload.recoverableExecutionState;
  if (state && state.length > M7_LIMITS.MAX_CHECKPOINT_RECOVERABLE_STATE_CHARS) {
    issues.push(
      `recoverableExecutionState exceeds ${M7_LIMITS.MAX_CHECKPOINT_RECOVERABLE_STATE_CHARS} chars`,
    );
  }

  const serialized = JSON.stringify(payload);
  if (serialized.length > M7_LIMITS.MAX_CHECKPOINT_SIZE) {
    issues.push(`checkpoint payload exceeds M7 MAX_CHECKPOINT_SIZE`);
  }

  const allRefs = [
    ...(payload.artifactReferences ?? []),
    ...(payload.approvalReferences ?? []),
  ];
  if (allRefs.length > M7_LIMITS.MAX_CHECKPOINT_SIZE) {
    issues.push(`too many artifact/approval references`);
  }

  return { valid: issues.length === 0, issues };
}

export function constructM7CheckpointInput(
  payload: InteractionCheckpointPayload,
  opts: {
    projectId: string;
    projectVersion: string;
    actor: string;
    operationId: string;
    version: string;
  },
): M9CheckpointInput {
  const state = payload.recoverableExecutionState ?? "";

  return {
    projectId: opts.projectId,
    projectVersion: opts.projectVersion,
    taskStates: new Map<string, TaskStatus>(),
    completedTasks: [...(payload.progress.completed)],
    pendingTasks: [...(payload.progress.pending)],
    recoverableExecutionState: state.length > M7_LIMITS.MAX_CHECKPOINT_RECOVERABLE_STATE_CHARS
      ? state.slice(0, M7_LIMITS.MAX_CHECKPOINT_RECOVERABLE_STATE_CHARS)
      : state,
    capabilityVersions: new Map(Object.entries(payload.capabilityVersions)),
    artifactReferences: [...(payload.artifactReferences ?? [])],
    approvalReferences: [...(payload.approvalReferences ?? [])],
    actor: opts.actor,
    operationId: opts.operationId,
    version: opts.version,
  };
}

export function createM9Checkpoint(
  input: M9CheckpointInput,
): M9CheckpointResult {
  const validation = validateCheckpointPayload({
    interactionVersion: input.version,
    agentRef: { agentId: input.actor, agentVersion: input.version },
    environmentRef: { deviceId: "", sessionId: "" },
    snapshotRef: { snapshotId: "", screenHash: "", stateHash: "" },
    recoverableExecutionState: input.recoverableExecutionState,
    capabilityVersions: Object.fromEntries(input.capabilityVersions),
    artifactReferences: input.artifactReferences,
    approvalReferences: input.approvalReferences,
    interactionState: { currentStep: 0, totalSteps: 0, kind: "" },
    progress: { completed: input.completedTasks, pending: input.pendingTasks },
  });

  if (!validation.valid) {
    return { ok: false, error: validation.issues.join("; ") };
  }

  try {
    const taskStates = new Map<string, TaskStatus>();
    const checkpoint = createCheckpoint(
      input.projectId,
      input.projectVersion,
      taskStates,
      input.completedTasks,
      input.pendingTasks,
      {
        recoverableExecutionState: input.recoverableExecutionState,
        artifactReferences: input.artifactReferences,
        approvalReferences: input.approvalReferences,
        capabilityVersions: input.capabilityVersions,
        actor: input.actor,
        operationId: input.operationId,
        version: input.version,
      },
    );

    const verification = verifyCheckpointIntegrity(checkpoint);
    if (!verification.valid) {
      return { ok: false, error: verification.error };
    }

    return { ok: true, checkpoint };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
}

export function verifyM9Checkpoint(checkpoint: Checkpoint): { valid: boolean; error?: string } {
  return verifyCheckpointIntegrity(checkpoint);
}

export function computeM9CheckpointHash(payload: InteractionCheckpointPayload): string {
  const canonical = JSON.stringify(payload, Object.keys(payload).sort());
  return computeIntegrityHash(canonical);
}
