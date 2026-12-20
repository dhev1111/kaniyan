/**
 * M10.1 — Learning, Evaluation, Self-Healing & Controlled Improvement
 * Foundation & Contracts - Main Export
 */

// Core Types
export * from "./types";

// Engines
export { createEvaluationEngine } from "./engine";
export { createFailureDetector } from "./failure-detector";
export { createDiagnosisEngine } from "./diagnosis";
export { createRecoveryPlanner } from "./recovery-planner";
export { createSelfHealingController } from "./controller";
export { createLearningEngine } from "./learning";
export { createProposalEngine } from "./proposal";
export { createRegressionGuard } from "./regression-guard";
export {
  createM10AuditLayer,
  createM10AuditRecorder,
  validateCanonicalM10AuditEntry,
  M10AuditValidationError,
  M10_CANONICAL_EVENT_TYPES,
} from "./audit";
export { createM10CycleAuditCoordinator } from "./audit/coordinator";

// Evaluation state machine — explicit named exports. The six names below that
// also exist in "./types" (EvaluationInput, EvaluationMetrics, EvaluationResult,
// EvaluationStatus, ExpectedOutcome, isValidEvaluationTransition) resolve to
// the "./types" versions via the star export above; they are intentionally
// omitted here to avoid TS2308 ambiguity. createEvidenceRef is likewise
// omitted (it names a different helper in "./types"); import it from
// "./evaluation" or "./evidence" directly.
export type {
  TerminalEvaluationStatus,
  SuccessCriteriaType,
  SuccessCriteria,
  ObservedOutcome,
  EvaluationRecord,
} from "./evaluation";
export {
  getAllowedEvaluationTransitions,
  isTerminalEvaluationStatus,
  validateEvaluationTransition,
  createEvaluationRecord,
  validateEvaluationInput,
  computeConfidence,
  determineEvaluationStatus,
} from "./evaluation";

// Adapters
export { createM10MemoryAdapter } from "./m5-adapter";
export { createM10CapabilityAdapter } from "./m6-adapter";
export { createM10ProjectAdapter } from "./m7-adapter";
export { createM10InteractionAdapter } from "./m9-adapter";

// Phase 5 integration orchestrator: failure → diagnosis → recovery → verify.
// Exported by name (never `export *`) to avoid collisions with "./types".
export { createSelfHealingOrchestrator } from "./integration";
export type {
  SelfHealingOutcome,
  SelfHealingLifecycle,
  SelfHealingExecutionStatus,
  SelfHealingCycleInput,
  SelfHealingOrchestratorDeps,
  SelfHealingCycleResult,
  SelfHealingOrchestrator,
} from "./integration";

// Re-export key engine/adapter interfaces from their canonical modules
// (they are defined alongside their factories, not in "./types").
export type { EvaluationEngine } from "./engine";
export type { FailureDetector } from "./failure-detector";
export type { DiagnosisEngine } from "./diagnosis";
export type { RecoveryPlanner } from "./recovery-planner";
export type {
  SelfHealingController,
  SelfHealingControllerDeps,
  ExecutionContext,
  RecoveryExecutionResult,
  VerificationResult,
  M10ExecutionStatus,
  M10RollbackStatus,
} from "./controller";
export type { LearningEngine } from "./learning";
export type { ProposalEngine } from "./proposal";
export type { RegressionGuard } from "./regression-guard";
export type {
  M10AuditLayer,
  M10AuditEntryContent,
  M10CanonicalAuditDraft,
} from "./audit";
export type {
  M10CycleAuditCoordinator,
  M10CycleAuditIdentity,
  M10CycleAuditStatus,
  M10CycleAuditWriteResult,
} from "./audit/coordinator";
export type { M10MemoryAdapter } from "./m5-adapter";
export type { M10CapabilityAdapter } from "./m6-adapter";
export type { M10ProjectAdapter } from "./m7-adapter";
export type { M10InteractionAdapter } from "./m9-adapter";