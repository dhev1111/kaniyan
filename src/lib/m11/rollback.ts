/**
 * M11 — Automatic rollback.
 *
 * Rollback is only allowed to a checkpoint whose integrity and pre-state hash
 * both verify. The exact authorized previous snapshot is restored through a
 * ROLLBACK permit, then the version registry and candidate state are updated.
 */

import { verifyCheckpointIntegrity } from "../projects/checkpoints";
import { transitionCandidate } from "./candidate";
import type { CheckpointRegistry } from "./activation";
import { computeFilesFingerprint, computeWorkspaceHash } from "./workspace";
import type { PermitAuthority, RepositoryStore } from "./workspace";
import type { VersionRegistry } from "./versions";
import {
  ActivationRecord,
  ImprovementCandidate,
  M11Result,
  RollbackResult,
  m11Fail,
  m11Ok,
} from "./types";

export interface RollbackDependencies {
  readonly store: RepositoryStore;
  readonly versions: VersionRegistry;
  readonly permitAuthority: PermitAuthority;
  readonly checkpoints: CheckpointRegistry;
  readonly now?: () => string;
}

export interface RollbackInput {
  readonly candidate: ImprovementCandidate;
  readonly activation: ActivationRecord;
  readonly reason: string;
}

export interface RollbackOutcome {
  readonly candidate: ImprovementCandidate;
  readonly result: RollbackResult;
}

export function rollbackCandidate(
  deps: RollbackDependencies,
  input: RollbackInput
): M11Result<RollbackOutcome> {
  if (input.candidate.state !== "ACTIVE") {
    return m11Fail("INVALID_STATE", `only ACTIVE candidates can roll back (is ${input.candidate.state})`);
  }

  const record = deps.checkpoints.get(input.activation.checkpointId);
  if (record === undefined) {
    return m11Fail("NOT_FOUND", `checkpoint ${input.activation.checkpointId} not found`);
  }

  const integrity = verifyCheckpointIntegrity(record.checkpoint);
  if (!integrity.valid) {
    return m11Fail(
      "OPERATION_FAILED",
      `refusing to roll back to an unverified checkpoint: ${integrity.error ?? "unknown"}`
    );
  }

  // The pre-state snapshot lives outside the integrity-protected Checkpoint
  // object. Bind it back to the checkpoint hash (which is itself verified
  // above) so a corrupted registry entry cannot smuggle arbitrary files in.
  const snapshotHash = computeWorkspaceHash(record.preState.files);
  if (
    record.preState.hash !== record.checkpoint.projectVersion ||
    snapshotHash !== record.checkpoint.projectVersion
  ) {
    return m11Fail(
      "CONFLICT",
      "checkpoint pre-state snapshot does not match the integrity-protected checkpoint hash"
    );
  }

  if (record.preState.hash !== input.activation.preStateHash) {
    return m11Fail(
      "CONFLICT",
      "checkpoint pre-state hash does not match the activation record"
    );
  }

  // Refuse to touch the live store unless this activation's version is still
  // the ACTIVE one. A superseded activation must never overwrite newer state.
  const version = deps.versions.get(input.activation.versionId);
  if (version === undefined) {
    return m11Fail("NOT_FOUND", `unknown activation version ${input.activation.versionId}`);
  }
  if (version.candidateId !== input.candidate.candidateId) {
    return m11Fail("CONFLICT", "activation version belongs to a different candidate");
  }
  if (version.state !== "ACTIVE") {
    return m11Fail(
      "CONFLICT",
      `version ${input.activation.versionId} is ${version.state}, not ACTIVE; refusing to roll back a superseded activation`
    );
  }

  const rolledBack = transitionCandidate(input.candidate, "ROLLED_BACK", {
    reason: input.reason,
    now: deps.now ? deps.now() : new Date().toISOString(),
  });
  if (!rolledBack.ok) {
    return rolledBack;
  }

  // Capture the live state so any failure after the restore (including a
  // storage implementation that mutates and then throws) can be compensated.
  const current = deps.store.snapshot();
  const compensate = (): void => {
    try {
      deps.store.replaceAll(
        current.files,
        deps.permitAuthority.issue("ROLLBACK", computeFilesFingerprint(current.files))
      );
    } catch {
      // best-effort compensation; the original failure is still reported
    }
  };

  try {
    const restored = deps.store.replaceAll(
      record.preState.files,
      deps.permitAuthority.issue(
        "ROLLBACK",
        computeFilesFingerprint(record.preState.files)
      )
    );
    if (!restored.ok) {
      compensate();
      return m11Fail(restored.error.code, restored.error.message);
    }
    if (deps.store.hash() !== input.activation.preStateHash) {
      compensate();
      return m11Fail("OPERATION_FAILED", "restored live state hash does not match the checkpoint");
    }

    const rolledBackVersion = deps.versions.markRolledBack(input.activation.versionId);
    if (!rolledBackVersion.ok) {
      compensate();
      return m11Fail(rolledBackVersion.error.code, rolledBackVersion.error.message);
    }

    if (input.activation.parentVersionId !== undefined) {
      const parent = deps.versions.reactivate(input.activation.parentVersionId);
      if (!parent.ok) {
        compensate();
        // The current version was already marked ROLLED_BACK. Put it back so
        // the compensated store and the version registry stay consistent.
        try {
          deps.versions.restoreActive(input.activation.versionId);
        } catch {
          // best-effort version compensation
        }
        return m11Fail(
          parent.error.code,
          `restored state but failed to reactivate parent version: ${parent.error.message}`
        );
      }
    }

    const result: RollbackResult = {
      candidateId: input.candidate.candidateId,
      checkpointId: input.activation.checkpointId,
      restoredHash: input.activation.preStateHash,
      rolledBackAt: deps.now ? deps.now() : new Date().toISOString(),
      reason: input.reason,
    };

    return m11Ok({ candidate: rolledBack.data, result });
  } catch (error) {
    compensate();
    // A thrown version-registry failure may have left the current version
    // rolled back; restore it so the compensated store and registry agree.
    try {
      deps.versions.restoreActive(input.activation.versionId);
    } catch {
      // best-effort version compensation
    }
    return m11Fail(
      "OPERATION_FAILED",
      `rollback failed: ${error instanceof Error ? error.message : String(error)}`
    );
  }
}
