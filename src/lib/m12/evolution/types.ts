/**
 * M12.4 — Controlled improvement feedback contracts.
 *
 * These types describe evidence-bound proposals, frozen evaluation criteria,
 * independent verdicts, deterministic authorization requirements, candidate
 * version history and outcome feedback. They grant no activation authority.
 */

import type {
  AuthorizationRequest,
  EvidenceReference,
  EvolutionProposalState,
  FileChange,
  KnowledgeRecord,
  M11Actor,
  ProposalTargetScope,
} from "../types";
import type { MetricComparison, WeaknessRecord } from "../measurement/types";

export const PROPOSAL_RISK_LEVELS = ["LOW", "MEDIUM", "HIGH", "CRITICAL"] as const;

export type ProposalRiskLevel = (typeof PROPOSAL_RISK_LEVELS)[number];

export interface EvolutionRollbackPlan {
  readonly strategy: "RESTORE_CHECKPOINT" | "REVERT_CHANGES";
  readonly targetVersionId?: string;
  readonly steps: readonly string[];
}

export interface EvolutionProposal {
  readonly proposalId: string;
  /** Identity hash: status and evidence-derived annotations are excluded. */
  readonly proposalHash: string;
  readonly correlationId: string;
  readonly createdBy: M11Actor;
  readonly createdAt: string;
  readonly title: string;
  readonly rationale: string;
  readonly knowledgeId: string;
  readonly knowledgeHash: string;
  readonly weaknessIds: readonly string[];
  readonly baselineId: string;
  readonly definitionHash: string;
  readonly comparisonHash: string;
  readonly expectedBenefit: number;
  readonly risk: ProposalRiskLevel;
  readonly targetScope: ProposalTargetScope;
  readonly changes: readonly FileChange[];
  readonly evidenceRefs: readonly EvidenceReference[];
  readonly requiredRoles: readonly string[];
  readonly rollbackPlan: EvolutionRollbackPlan;
  readonly state: EvolutionProposalState;
  readonly contentHash: string;
}

export interface FrozenEvaluationCriteria {
  readonly criteriaId: string;
  readonly proposalId: string;
  readonly proposalHash: string;
  readonly baselineId: string;
  readonly definitionHash: string;
  readonly required: readonly string[];
  readonly createdAt: string;
  readonly contentHash: string;
}

export const EVALUATION_VERDICTS = ["PASS", "FAIL", "INCONCLUSIVE"] as const;

export type EvaluationVerdictKind = (typeof EVALUATION_VERDICTS)[number];

export interface EvaluationVerdict {
  readonly verdict: EvaluationVerdictKind;
  readonly proposalId: string;
  readonly proposalHash: string;
  readonly experimentId: string;
  readonly experimentHash: string;
  readonly criteriaHash: string;
  readonly evaluatorId: string;
  readonly authorId: string;
  readonly reasons: readonly string[];
  readonly evaluatedAt: string;
  readonly contentHash: string;
}

export type AuthorizationAssessment =
  | {
      readonly authorized: true;
      readonly request: AuthorizationRequest;
      readonly approvedRoles: readonly string[];
      readonly assessedAt: string;
    }
  | {
      readonly authorized: false;
      readonly request: AuthorizationRequest;
      readonly reason: string;
      readonly assessedAt: string;
    };

export const CANDIDATE_VERSION_STATES = [
  "CANDIDATE",
  "VALIDATED",
  "REGRESSED",
  "SUPERSEDED",
  "ROLLED_BACK",
] as const;

export type CandidateVersionState = (typeof CANDIDATE_VERSION_STATES)[number];

export interface CandidateVersion {
  readonly versionId: string;
  readonly proposalId: string;
  readonly proposalHash: string;
  readonly candidateHash: string;
  readonly evidenceRefIds: readonly string[];
  readonly state: CandidateVersionState;
  readonly verdictHash?: string;
  readonly reason?: string;
  readonly parentVersionId?: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly rolledBackAt?: string;
  readonly contentHash: string;
}

export const OUTCOME_KINDS = [
  "SUCCESS",
  "FAILURE",
  "INCONCLUSIVE",
  "REGRESSION",
  "ROLLBACK",
] as const;

export type OutcomeKind = (typeof OUTCOME_KINDS)[number];

export interface EvolutionFeedback {
  readonly feedbackId: string;
  readonly proposalId: string;
  readonly proposalHash: string;
  readonly knowledgeId: string;
  readonly weaknessIds: readonly string[];
  readonly evidenceRefIds: readonly string[];
  readonly experimentId: string;
  readonly versionId?: string;
  readonly verdict: EvaluationVerdictKind;
  readonly outcome: OutcomeKind;
  readonly nextActions: readonly string[];
  readonly recordedAt: string;
  readonly contentHash: string;
}

export interface EvolutionProposalInput {
  readonly proposalId: string;
  readonly correlationId: string;
  readonly createdBy: M11Actor;
  readonly createdAt?: string;
  readonly title: string;
  readonly rationale: string;
  readonly knowledge: KnowledgeRecord;
  readonly weaknesses: readonly WeaknessRecord[];
  readonly comparison: MetricComparison;
  readonly targetScope: ProposalTargetScope;
  readonly changes: readonly FileChange[];
  readonly evidenceRefs: readonly EvidenceReference[];
  readonly risk: ProposalRiskLevel;
  readonly rollbackPlan: EvolutionRollbackPlan;
}
