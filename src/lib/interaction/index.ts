/**
 * M9 — Interaction plane barrel.
 * Public API for the controlled interaction layer.
 */

export type {
  InteractionInputKind,
  TrustClassification,
  InteractionSourceKind,
  InteractionProvenance,
  InteractionRetention,
  InteractionInput,
  VisionRegion,
  VisionDetectedText,
  VisionControlRole,
  VisionControl,
  VisionLayout,
  VisionObservation,
  ScreenSnapshot,
  ScreenTarget,
  ComputerActionType,
  BrowserActionType,
  FileOperationType,
  CapabilityReference,
  ComputerActionPayload,
  ComputerAction,
  BrowserAction,
  BrowserState,
  FileOperation,
  MediaKind,
  MediaInput,
  VoiceInput,
  PrivacyClassification,
  ContextTextItem,
  InteractionStateItem,
  MultimodalContext,
  InteractionRisk,
  InteractionAuthorization,
  InteractionRequest,
  InteractionResult,
  InteractionCheckpointPayload,
  InteractionErrorCode,
  InteractionError,
  InteractionEventType,
} from "./types";

export { M9_LIMITS } from "./limits";
export type { M9Limits } from "./limits";

export { validateInteractionInput, validateVisionObservation, validateScreenSnapshot, validateComputerAction, validateBrowserAction, validateBrowserState, validateFileOperation, validateMediaInput, validateVoiceInput, validateUrl, validatePath } from "./validation";
export type { ValidationIssue, ValidationResult } from "./validation";

export { classifyComputerActionRisk, classifyBrowserActionRisk, classifyFileOperationRisk, riskToM6ToolRisk, isDestructiveRisk, requiresApproval, validateRiskMatch } from "./risk";

export { createInteractionError } from "./errors";

export { classifyInjection, normalizeText, isInjectionInContent, assertExternalContentIsData, validateExternalContent } from "./injection";
export type { InjectionSeverity, InjectionResult } from "./injection";

export { redactSecrets, redactSecretsInObject, makeCredentialHandle, isCredentialHandle, extractCredentialHandle, validateCredentialHandle, fingerprintValue, scrubSecretsFromTranscript, assertNoSecrets } from "./secrets";

export { InteractionObservability } from "./observability";
export type { InteractionEventRecord, InteractionMetrics, InteractionCounters } from "./observability";

export { precheckComputerAction, precheckBrowserAction, precheckFileOperation, precheckRiskMatch, validateM9ImmutableSecurityRoot, classifyM9Action } from "./policy";
export type { M9PreCheckResult } from "./policy";
