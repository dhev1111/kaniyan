/**
 * M9 — Multimodal + Computer/Browser Interaction contracts.
 * All FUTURE types for the interaction plane.
 */

import type { AuditAction } from "../types";

// ---------------------------------------------------------------------------
// Input & provenance
// ---------------------------------------------------------------------------

export type InteractionInputKind =
  | "text"
  | "image"
  | "screenshot"
  | "audio"
  | "video"
  | "document";

export type TrustClassification =
  | "system"
  | "internal"
  | "user"
  | "external";

export type InteractionSourceKind =
  | "user"
  | "camera"
  | "microphone"
  | "screen"
  | "browser"
  | "filesystem"
  | "network"
  | "memory"
  | "tool"
  | "agent";

export interface InteractionProvenance {
  readonly source: string;
  readonly sourceId?: string;
  readonly capturedAt: string;
  readonly ingestedAt: string;
  readonly derivationChain?: readonly string[];
}

export type InteractionRetention =
  | "ephemeral"
  | "session"
  | "task"
  | "permanent";

export interface InteractionInput {
  readonly inputId: string;
  readonly kind: InteractionInputKind;
  readonly sourceKind: InteractionSourceKind;
  readonly sourceId: string;
  readonly contentType: string;
  readonly sizeBytes: number;
  readonly contentHash: string;
  readonly width?: number;
  readonly height?: number;
  readonly durationMs?: number;
  readonly frameIndex?: number;
  readonly createdAt: string;
  readonly capturedAt?: string;
  readonly provenance: InteractionProvenance;
  readonly trust: TrustClassification;
  readonly retention: InteractionRetention;
  readonly redactionState: "none" | "masked" | "redacted";
  readonly truncated?: boolean;
  readonly originalLength?: number;
  readonly keptLength?: number;
}

// ---------------------------------------------------------------------------
// Vision
// ---------------------------------------------------------------------------

export interface VisionRegion {
  readonly regionId: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly label?: string;
  readonly confidence: number;
}

export interface VisionDetectedText {
  readonly text: string;
  readonly regionId: string;
  readonly confidence: number;
  readonly language?: string;
}

export type VisionControlRole =
  | "button"
  | "input"
  | "link"
  | "menu"
  | "checkbox"
  | "unknown";

export interface VisionControl {
  readonly controlId: string;
  readonly role: VisionControlRole;
  readonly label?: string;
  readonly regionId: string;
  readonly enabled: boolean;
  readonly confidence: number;
}

export interface VisionLayout {
  readonly width: number;
  readonly height: number;
  readonly orientation?: "portrait" | "landscape";
  readonly density?: number;
}

export interface VisionObservation {
  readonly observationId: string;
  readonly sourceId: string;
  readonly timestamp: string;
  readonly regions: readonly VisionRegion[];
  readonly detectedText: readonly VisionDetectedText[];
  readonly objects: readonly VisionRegion[];
  readonly controls: readonly VisionControl[];
  readonly layout: VisionLayout;
  readonly confidence: number;
  readonly provenance: InteractionProvenance;
  readonly trustLevel: "external" | "user";
  readonly modelVersion: string;
}

// ---------------------------------------------------------------------------
// Screen
// ---------------------------------------------------------------------------

export interface ScreenSnapshot {
  readonly snapshotId: string;
  readonly sourceId: string;
  readonly capturedAt: string;
  readonly screenHash: string;
  readonly width: number;
  readonly height: number;
  readonly density?: number;
  readonly observation: VisionObservation;
  readonly targets: readonly ScreenTarget[];
  readonly provenance: InteractionProvenance;
  readonly trustLevel: TrustClassification;
}

export interface ScreenTarget {
  readonly targetId: string;
  readonly snapshotId: string;
  readonly kind: "control" | "text" | "region";
  readonly label?: string;
  readonly region: { readonly x: number; readonly y: number; readonly width: number; readonly height: number };
  readonly confidence: number;
  readonly expectedState: "present" | "enabled" | "disabled";
  readonly role: VisionControlRole;
}

// ---------------------------------------------------------------------------
// Actions
// ---------------------------------------------------------------------------

export type ComputerActionType =
  | "click"
  | "tap"
  | "type"
  | "scroll"
  | "select"
  | "key"
  | "wait"
  | "navigate"
  | "drag";

export type BrowserActionType =
  | "navigate"
  | "inspect"
  | "extract"
  | "click"
  | "type"
  | "select"
  | "scroll"
  | "download"
  | "upload"
  | "wait"
  | "back"
  | "refresh";

export type FileOperationType =
  | "list"
  | "read"
  | "inspect"
  | "copy"
  | "move"
  | "create"
  | "export"
  | "import"
  | "delete";

export interface CapabilityReference {
  readonly capabilityId: string;
  readonly capabilityVersion: number;
  readonly required: boolean;
}

export interface ComputerActionPayload {
  readonly text?: string;
  readonly keys?: readonly string[];
  readonly scrollDelta?: { readonly x: number; readonly y: number };
  readonly option?: string;
  readonly dragEnd?: { readonly x: number; readonly y: number };
}

export interface ComputerAction {
  readonly actionId: string;
  readonly agentId: string;
  readonly agentVersion: string;
  readonly capability: CapabilityReference;
  readonly type: ComputerActionType;
  readonly target?: ScreenTarget;
  readonly payload?: ComputerActionPayload;
  readonly expectedState: {
    readonly snapshotId: string;
    readonly screenHash: string;
  };
  readonly riskClass: InteractionRisk;
  readonly authorization: InteractionAuthorization;
  readonly timestamp: string;
  readonly timeoutMs: number;
}

export interface BrowserAction {
  readonly actionId: string;
  readonly agentId: string;
  readonly agentVersion: string;
  readonly capability: CapabilityReference;
  readonly type: BrowserActionType;
  readonly url?: string;
  readonly selector?: string;
  readonly payload?: string;
  readonly expectedState: { readonly stateId: string; readonly stateHash: string };
  readonly riskClass: InteractionRisk;
  readonly timeoutMs: number;
}

export interface BrowserState {
  readonly stateId: string;
  readonly url: string;
  readonly finalUrl: string;
  readonly title: string;
  readonly origin: string;
  readonly contentType: string;
  readonly contentHash: string;
  readonly capturedAt: string;
  readonly stateHash: string;
  readonly trustLevel: "external";
  readonly provenance: InteractionProvenance;
}

export interface FileOperation {
  readonly opId: string;
  readonly agentId: string;
  readonly agentVersion: string;
  readonly capability: CapabilityReference;
  readonly op: FileOperationType;
  readonly path: string;
  readonly targetPath?: string;
  readonly sizeBytes?: number;
  readonly contentHash?: string;
  readonly overwrite?: boolean;
  readonly riskClass: InteractionRisk;
  readonly timestamp: string;
}

// ---------------------------------------------------------------------------
// Media
// ---------------------------------------------------------------------------

export type MediaKind = "image" | "audio" | "video" | "document";

export interface MediaInput {
  readonly mediaId: string;
  readonly kind: MediaKind;
  readonly contentType: string;
  readonly sizeBytes: number;
  readonly contentHash: string;
  readonly durationMs?: number;
  readonly dimensions?: { readonly width: number; readonly height: number };
  readonly pageCount?: number;
  readonly provenance: InteractionProvenance;
  readonly trustLevel: TrustClassification;
  readonly retention: InteractionRetention;
}

// ---------------------------------------------------------------------------
// Voice
// ---------------------------------------------------------------------------

export interface VoiceInput {
  readonly voiceId: string;
  readonly inputId: string;
  readonly transcript: string;
  readonly transcriptConfidence: number;
  readonly language?: string;
  readonly speaker: "user" | "unknown" | "other";
  readonly capturedAt: string;
  readonly provenance: InteractionProvenance;
  readonly trustLevel: "external" | "user";
  readonly modelVersion: string;
}

// ---------------------------------------------------------------------------
// Multimodal context
// ---------------------------------------------------------------------------

export type PrivacyClassification =
  | "public"
  | "internal"
  | "confidential"
  | "restricted";

export interface ContextTextItem {
  readonly textId: string;
  readonly text: string;
  readonly sourceKind: InteractionSourceKind;
  readonly trust: TrustClassification;
  readonly capturedAt: string;
  readonly provenance: InteractionProvenance;
}

export interface InteractionStateItem {
  readonly stateId: string;
  readonly kind: string;
  readonly data: string;
  readonly capturedAt: string;
}

export interface MultimodalContext {
  readonly contextId: string;
  readonly createdAt: string;
  readonly requestedBy: { readonly agentId: string; readonly agentVersion: string; readonly actor: string };
  readonly text: readonly ContextTextItem[];
  readonly images: readonly InteractionInput[];
  readonly screenshots: readonly ScreenSnapshot[];
  readonly audio: readonly InteractionInput[];
  readonly videoFrames: readonly InteractionInput[];
  readonly documents: readonly InteractionInput[];
  readonly browser: readonly BrowserState[];
  readonly interaction: readonly InteractionStateItem[];
  readonly totalChars: number;
  readonly totalBytes: number;
  readonly truncated: boolean;
  readonly integrityHash: string;
  readonly retention: InteractionRetention;
  readonly privacy: PrivacyClassification;
}

// ---------------------------------------------------------------------------
// Risk
// ---------------------------------------------------------------------------

export type InteractionRisk =
  | "READ_ONLY"
  | "LOW_RISK_INTERACTION"
  | "DATA_WRITE"
  | "EXTERNAL_COMMUNICATION"
  | "ACCOUNT_CHANGE"
  | "FINANCIAL"
  | "DESTRUCTIVE"
  | "SECURITY_SENSITIVE"
  | "CREDENTIAL_ACCESS";

export type InteractionEventType =
  | "interaction.observation"
  | "interaction.vision.completed"
  | "interaction.screen.capture"
  | "interaction.screen.revalidated"
  | "interaction.screen.stale"
  | "interaction.browser.content.observed"
  | "interaction.file.metadata"
  | "interaction.media.inspected"
  | "interaction.injection.detected"
  | "interaction.secret.blocked"
  | "interaction.offline.queued"
  | "interaction.authorization.granted"
  | "interaction.authorization.denied"
  | "interaction.action.executed"
  | "interaction.action.failed"
  | "interaction.action.cancelled"
  | "interaction.checkpoint.created"
  | "interaction.checkpoint.resumed";

// ---------------------------------------------------------------------------
// Authorization
// ---------------------------------------------------------------------------

export interface InteractionAuthorization {
  readonly effect: "allow" | "deny" | "ask";
  readonly reasons: readonly string[];
  readonly category: "SAFE" | "APPROVAL_REQUIRED" | "FORBIDDEN";
  readonly approvalId?: string;
}

// ---------------------------------------------------------------------------
// Request / Result
// ---------------------------------------------------------------------------

export interface InteractionRequest {
  readonly requestId: string;
  readonly agentId: string;
  readonly agentVersion: string;
  readonly capability: CapabilityReference;
  readonly intent: string;
  readonly context: MultimodalContext;
  readonly createdAt: string;
}

export interface InteractionResult {
  readonly requestId: string;
  readonly status:
    | "success"
    | "denied"
    | "approval_required"
    | "stale"
    | "failed"
    | "cancelled"
    | "offline";
  readonly observation?: VisionObservation;
  readonly screen?: ScreenSnapshot;
  readonly browser?: BrowserState;
  readonly action?: ComputerAction | BrowserAction | FileOperation;
  readonly error?: InteractionError;
  readonly m6AuditRef?: { readonly seq: number; readonly action: AuditAction };
  readonly m9InteractionAuditRef?: { readonly seq: number; readonly action: InteractionEventType };
  readonly timestamp: string;
}

// ---------------------------------------------------------------------------
// Checkpoint
// ---------------------------------------------------------------------------

export interface InteractionCheckpointPayload {
  readonly interactionVersion: string;
  readonly agentRef: { readonly agentId: string; readonly agentVersion: string };
  readonly environmentRef: { readonly deviceId: string; readonly sessionId: string };
  readonly snapshotRef: {
    readonly snapshotId?: string;
    readonly screenHash?: string;
    readonly stateHash?: string;
  };
  readonly recoverableExecutionState?: string;
  readonly capabilityVersions: Record<string, number>;
  readonly artifactReferences: string[];
  readonly approvalReferences: string[];
  readonly interactionState: {
    readonly currentStep: number;
    readonly totalSteps: number;
    readonly kind: string;
  };
  readonly progress: {
    readonly completed: readonly string[];
    readonly pending: readonly string[];
  };
}

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

export type InteractionErrorCode =
  | "INVALID_INPUT"
  | "UNSUPPORTED_MEDIA"
  | "STALE_STATE"
  | "AUTHORIZATION_REQUIRED"
  | "AUTHORIZATION_DENIED"
  | "CAPABILITY_NOT_ALLOWED"
  | "DOMAIN_NOT_ALLOWED"
  | "FILE_NOT_ALLOWED"
  | "SECRET_EXPOSURE_BLOCKED"
  | "PROMPT_INJECTION_DETECTED"
  | "RESOURCE_LIMIT_EXCEEDED"
  | "OFFLINE_REQUIRED"
  | "TIMEOUT"
  | "ENVIRONMENT_CHANGED"
  | "INTEGRITY_FAILURE"
  | "HOST_CAPABILITY_UNAVAILABLE"
  | "CHECKPOINT_OVERFLOW"
  | "RISK_MISMATCH";

export interface InteractionError {
  readonly code: InteractionErrorCode;
  readonly message: string;
  readonly retryable: boolean;
  readonly approvalRequired: boolean;
  readonly securityCritical: boolean;
}
