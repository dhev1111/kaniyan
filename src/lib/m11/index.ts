/**
 * M11 — Controlled Self-Improvement barrel.
 * Public API for the M11 subsystem.
 */

export * from "./types";

// Paths
export { normalizeRelativePath } from "./paths";
export type { PathValidation } from "./paths";

// Security root
export {
  M11_SECURITY_ROOT_PATHS,
  M11_SECURITY_ROOT_PREFIXES,
  M11_SECURITY_ROOT_FILES,
  isSecurityRootPath,
  isForbiddenToolId,
  findForbiddenToolPattern,
  isUngrantablePermissionAtom,
} from "./security-root";

// Workspace
export {
  computeWorkspaceHash,
  computeChangesFingerprint,
  computeFilesFingerprint,
  createSnapshot,
  validateChange,
  applyChangeToFiles,
  applyChanges,
  createPermitAuthority,
  createRepositoryStore,
  createIsolatedWorkspace,
} from "./workspace";
export type {
  FilesMap,
  MutationOperation,
  MutationPermit,
  PermitAuthority,
  RepositoryStore,
  IsolatedWorkspace,
} from "./workspace";

// Candidate
export {
  generateCandidate,
  transitionCandidate,
  deriveRequiredRoles,
  normalizeHandoff,
  computeCandidateContentHash,
  verifyCandidateIntegrity,
} from "./candidate";
export type { CandidateGenerationInput } from "./candidate";

// Evaluation
export { evaluateCandidate } from "./evaluation";
export type { EvaluationOutcome } from "./evaluation";

// Test runner
export { runTests } from "./test-runner";
export type { RunTestsOptions, RunTestsOutcome } from "./test-runner";

// Security validation
export { validateSecurity, hasBlockingFindings } from "./policy-validation";
export type { SecurityValidationInput, ToolRequest } from "./policy-validation";

// Independent review
export { reviewCandidate } from "./reviewer";
export type { ReviewInput } from "./reviewer";

// Human approval
export { createApprovalGateway } from "./approval";
export type { ApprovalGateway, ApprovalRequestInput, ApproveRoleOptions } from "./approval";

// Version management
export { createVersionRegistry } from "./versions";
export type { VersionRegistry } from "./versions";

// Activation
export { activateCandidate } from "./activation";
export type {
  ActivationDependencies,
  ActivationInput,
  ActivationOutcome,
  CheckpointRecord,
  CheckpointRegistry,
} from "./activation";

// Rollback
export { rollbackCandidate } from "./rollback";
export type {
  RollbackDependencies,
  RollbackInput,
  RollbackOutcome,
} from "./rollback";

// Runtime monitoring
export { createRuntimeMonitor } from "./monitoring";
export type { RuntimeMonitor, RuntimeMonitorOptions } from "./monitoring";

// Audit
export { createM11AuditLayer, M11_AUDIT_TEST_SEAM } from "./audit";
export type { M11AuditLayer, M11AuditOptions, M11AuditRecordInput } from "./audit";

// Pipeline
export { createSelfImprovementPipeline } from "./pipeline";
export type {
  PipelineDependencies,
  SubmitInput,
  SelfImprovementPipeline,
  CandidateEvaluationResult,
  CandidateStageResult,
  CandidateTestResult,
  CandidateSecurityResult,
  CandidateReviewResult,
  CandidateActivationResult,
  RuntimeFailureResult,
} from "./pipeline";
