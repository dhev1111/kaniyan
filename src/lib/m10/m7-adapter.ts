/**
 * M10.1 — M7 Project Integration Adapter
 * Integrates M10 with M7 checkpoints and project state.
 */

import {
  Checkpoint,
  TaskStatus,
  ProjectState,
  ProjectStateTransition,
} from "../projects/types";
import { CheckpointReference } from "./types";
import {
  createCheckpoint,
  verifyCheckpointIntegrity,
} from "../projects/checkpoints";
import { M10CheckpointOptions } from "./types";

export interface M10ProjectAdapter {
  createRecoveryCheckpoint(options: M10CheckpointOptions): Checkpoint;
  verifyCheckpoint(checkpointRef: CheckpointReference): Promise<{ valid: boolean; error?: string }>;
  restoreCheckpoint(checkpointRef: CheckpointReference): Promise<{ success: boolean; error?: string }>;
  getProjectState(projectId: string): Promise<ProjectStateTransition | null>;
}

/**
 * Minimal M7 factory surface consumed by M10 (structural: real factories
 * provide at least these members).
 */
export interface M7ProjectFactoryHooks {
  getCheckpoint?: (checkpointId: string) => Checkpoint | undefined;
  restoreCheckpoint?: (checkpointId: string) => Promise<boolean> | boolean | undefined;
  getProject?: (projectId: string) => { status: ProjectState } | undefined;
}

export function createM10ProjectAdapter(projectFactory: M7ProjectFactoryHooks): M10ProjectAdapter {
  return {
    createRecoveryCheckpoint(options: M10CheckpointOptions): Checkpoint {
      return createCheckpoint(
        options.projectId,
        options.projectVersion,
        options.taskStates,
        options.completedTasks,
        options.pendingTasks,
        {
          recoverableExecutionState: options.recoverableExecutionState,
          artifactReferences: [],
          approvalReferences: [],
          capabilityVersions: new Map(),
          memoryReferences: [],
          previousCheckpointId: null,
          actor: options.actor,
          operationId: options.operationId,
          version: options.version,
        }
      );
    },

    async verifyCheckpoint(checkpointRef: CheckpointReference): Promise<{ valid: boolean; error?: string }> {
      // Would retrieve checkpoint from M7 store
      // For now, simulate verification
      const checkpoint = projectFactory.getCheckpoint?.(checkpointRef.checkpointId);
      if (!checkpoint) {
        return { valid: false, error: "Checkpoint not found" };
      }

      const result = verifyCheckpointIntegrity(checkpoint);
      return result;
    },

    async restoreCheckpoint(checkpointRef: CheckpointReference): Promise<{ success: boolean; error?: string }> {
      const verification = await this.verifyCheckpoint(checkpointRef);
      if (!verification.valid) {
        return { success: false, error: verification.error };
      }

      // Would call M7 restore
      const result = await projectFactory.restoreCheckpoint?.(checkpointRef.checkpointId);
      return { success: !!result, error: result ? undefined : "Restore failed" };
    },

    async getProjectState(projectId: string): Promise<ProjectStateTransition | null> {
      const project = projectFactory.getProject?.(projectId);
      if (!project) return null;

      return {
        from: "running",
        to: project.status,
      };
    },
  };
}