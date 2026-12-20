/**
 * M10.1 — Evidence and integrity types.
 * Immutable evidence records with SHA-256 integrity for audit trail.
 * Re-exports canonical types from types.ts.
 */

export type {
  Confidence,
  IsoTimestamp,
  EvidenceId,
  CorrelationId,
  ActorId,
  EvidenceType,
  EvidenceRef,
  EvidenceRecord,
  EvidenceMetadata,
  EvidenceBundle,
} from "../types";

export {
  createConfidence,
  computeIntegrityHash,
  verifyEvidenceIntegrity,
  createEvidenceRef,
  createEvidenceBundle,
} from "../types";