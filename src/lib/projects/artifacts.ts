import { M7_LIMITS } from "./limits";
import type { Artifact, ArtifactType } from "./types";
import crypto from "crypto";

function generateId(): string {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}

function nowISO(): string {
  return new Date().toISOString();
}

export function computeContentHash(content: string): string {
  return crypto.createHash("sha256").update(content).digest("hex");
}

export function createArtifact(
  projectId: string,
  taskId: string,
  type: ArtifactType,
  reference: string,
  content: string,
  options: {
    artifactVersion?: string;
    parentArtifactId?: string | null;
    actor: string;
    operationId: string;
  }
): Artifact {
  const contentHash = computeContentHash(content);
  const size = Buffer.byteLength(content);

  if (size > M7_LIMITS.MAX_ARTIFACT_SIZE) {
    throw new Error(`Artifact exceeds ${M7_LIMITS.MAX_ARTIFACT_SIZE} bytes`);
  }

  return {
    artifactId: generateId(),
    projectId,
    taskId,
    artifactVersion: options.artifactVersion ?? "1.0.0",
    type,
    reference,
    size,
    contentHash,
    createdAt: nowISO(),
    provenance: {
      operationId: options.operationId,
      source: "project-factory",
      actor: options.actor,
      timestamp: nowISO(),
      projectId,
      taskId,
    },
    integrityStatus: "valid",
    parentArtifactId: options.parentArtifactId ?? null,
  };
}

export function verifyArtifactIntegrity(artifact: Artifact, content: string): { valid: boolean; error?: string } {
  const computedHash = computeContentHash(content);
  if (computedHash !== artifact.contentHash) {
    return { valid: false, error: `Artifact ${artifact.artifactId}: hash mismatch` };
  }
  if (Buffer.byteLength(content) !== artifact.size) {
    return { valid: false, error: `Artifact ${artifact.artifactId}: size mismatch` };
  }
  return { valid: true };
}

export function createArtifactVersionChain(
  rootArtifactId: string,
  versionChain: string[],
  knownGood: string
): { rootArtifactId: string; versionChain: string[]; knownGood: string } {
  return { rootArtifactId, versionChain, knownGood };
}

export function isArtifactIdUnique(
  artifactId: string,
  existingArtifacts: Artifact[]
): boolean {
  return !existingArtifacts.some((a) => a.artifactId === artifactId);
}
