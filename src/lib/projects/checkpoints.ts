import { M7_LIMITS } from "./limits";
import type { Checkpoint, CheckpointProvenance, TaskStatus } from "./types";
import crypto from "crypto";

function generateId(): string {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}

function nowISO(): string {
  return new Date().toISOString();
}

export function canonicalizeCheckpoint(checkpoint: Omit<Checkpoint, "integrityHash">): string {
  const data = {
    projectId: checkpoint.projectId,
    projectVersion: checkpoint.projectVersion,
    taskStates: Object.fromEntries(checkpoint.taskStates),
    completedTasks: checkpoint.completedTasks,
    pendingTasks: checkpoint.pendingTasks,
    recoverableExecutionState: checkpoint.recoverableExecutionState,
    artifactReferences: checkpoint.artifactReferences,
    approvalReferences: checkpoint.approvalReferences,
    capabilityVersions: Object.fromEntries(checkpoint.capabilityVersions),
    memoryReferences: checkpoint.memoryReferences,
    timestamp: checkpoint.timestamp,
    provenance: checkpoint.provenance,
    previousCheckpointId: checkpoint.previousCheckpointId,
    version: checkpoint.version,
  };
  return JSON.stringify(data, Object.keys(data).sort());
}

export function computeIntegrityHash(data: string): string {
  return crypto.createHash("sha256").update(data).digest("hex");
}

export function createCheckpoint(
  projectId: string,
  projectVersion: string,
  taskStates: Map<string, TaskStatus>,
  completedTasks: string[],
  pendingTasks: string[],
  options: {
    recoverableExecutionState?: string | null;
    artifactReferences?: string[];
    approvalReferences?: string[];
    capabilityVersions?: Map<string, number>;
    memoryReferences?: string[];
    previousCheckpointId?: string | null;
    actor: string;
    operationId: string;
    version: string;
  }
): Checkpoint {
  const provenance: CheckpointProvenance = {
    operationId: options.operationId,
    source: "project-factory",
    actor: options.actor,
    timestamp: nowISO(),
    projectId,
    projectVersion,
  };

  const checkpoint: Omit<Checkpoint, "integrityHash"> = {
    checkpointId: generateId(),
    projectId,
    projectVersion,
    taskStates,
    completedTasks,
    pendingTasks,
    recoverableExecutionState: options.recoverableExecutionState ?? null,
    artifactReferences: options.artifactReferences ?? [],
    approvalReferences: options.approvalReferences ?? [],
    capabilityVersions: options.capabilityVersions ?? new Map(),
    memoryReferences: options.memoryReferences ?? [],
    timestamp: nowISO(),
    provenance,
    previousCheckpointId: options.previousCheckpointId ?? null,
    version: options.version,
  };

  const canonical = canonicalizeCheckpoint(checkpoint);
  const integrityHash = computeIntegrityHash(canonical);

  return { ...checkpoint, integrityHash } as Checkpoint;
}

export function verifyCheckpointIntegrity(checkpoint: Checkpoint): { valid: boolean; error?: string } {
  const { integrityHash, ...rest } = checkpoint;
  const canonical = canonicalizeCheckpoint(rest);
  const computedHash = computeIntegrityHash(canonical);

  if (computedHash !== integrityHash) {
    return { valid: false, error: "Checkpoint integrity hash mismatch" };
  }

  const serialized = JSON.stringify(checkpoint);
  if (serialized.length > M7_LIMITS.MAX_CHECKPOINT_SIZE) {
    return { valid: false, error: `Checkpoint exceeds ${M7_LIMITS.MAX_CHECKPOINT_SIZE} bytes` };
  }

  return { valid: true };
}
