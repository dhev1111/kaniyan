/**
 * M9 — Deterministic validation for inputs, actions, contexts.
 * Total validators: return { valid, issues } never throw for domain conditions.
 */

import { M9_LIMITS } from "./limits";

export interface ValidationIssue {
  readonly path: string;
  readonly message: string;
}

export interface ValidationResult {
  readonly valid: boolean;
  readonly issues: readonly ValidationIssue[];
}

function issue(path: string, message: string): ValidationIssue {
  return { path, message };
}

function isISO(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/.test(value);
}

function isHexString(value: string, minLen: number): boolean {
  return /^[0-9a-f]{32,}$/.test(value) && value.length >= minLen;
}

function isValidId(value: string, maxChars: number): boolean {
  return typeof value === "string" && value.length > 0 && value.length <= maxChars;
}

// ---------------------------------------------------------------------------
// Input envelope
// ---------------------------------------------------------------------------

export function validateInteractionInput(input: unknown): ValidationResult {
  const issues: ValidationIssue[] = [];
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return { valid: false, issues: [issue("input", "must be an object")] };
  }
  const i = input as Record<string, unknown>;

  if (!isValidId(String(i.inputId ?? ""), M9_LIMITS.MAX_ID_CHARS)) {
    issues.push(issue("inputId", "required, non-empty, ≤ MAX_ID_CHARS"));
  }
  const validKinds = new Set(["text", "image", "screenshot", "audio", "video", "document"]);
  if (!validKinds.has(String(i.kind))) {
    issues.push(issue("kind", "must be a valid InteractionInputKind"));
  }
  const validSourceKinds = new Set(["user", "camera", "microphone", "screen", "browser", "filesystem", "network", "memory", "tool", "agent"]);
  if (!validSourceKinds.has(String(i.sourceKind))) {
    issues.push(issue("sourceKind", "must be a valid InteractionSourceKind"));
  }
  if (!isValidId(String(i.sourceId ?? ""), M9_LIMITS.MAX_ID_CHARS)) {
    issues.push(issue("sourceId", "required"));
  }
  if (typeof i.contentType !== "string" || i.contentType.length === 0) {
    issues.push(issue("contentType", "required"));
  }
  if (typeof i.sizeBytes !== "number" || i.sizeBytes < 0) {
    issues.push(issue("sizeBytes", "must be a non-negative number"));
  }
  if (typeof i.contentHash !== "string" || !isHexString(String(i.contentHash), 32)) {
    issues.push(issue("contentHash", "must be a valid SHA-256 hex string"));
  }
  if (!isISO(String(i.createdAt ?? ""))) {
    issues.push(issue("createdAt", "must be a valid ISO timestamp"));
  }
  if (!i.provenance || typeof i.provenance !== "object") {
    issues.push(issue("provenance", "required"));
  } else {
    const p = i.provenance as Record<string, unknown>;
    if (typeof p.source !== "string" || p.source.length === 0) {
      issues.push(issue("provenance.source", "required"));
    }
  }
  const validTrust = new Set(["system", "internal", "user", "external"]);
  if (!validTrust.has(String(i.trust))) {
    issues.push(issue("trust", "must be a valid TrustClassification"));
  }
  if (i.trust === "system") {
    issues.push(issue("trust", "system trust may only be assigned by internal code"));
  }

  return { valid: issues.length === 0, issues };
}

// ---------------------------------------------------------------------------
// Vision observation
// ---------------------------------------------------------------------------

export function validateVisionObservation(obs: unknown): ValidationResult {
  const issues: ValidationIssue[] = [];
  if (!obs || typeof obs !== "object" || Array.isArray(obs)) {
    return { valid: false, issues: [issue("observation", "must be an object")] };
  }
  const o = obs as Record<string, unknown>;

  if (!isValidId(String(o.observationId ?? ""), M9_LIMITS.MAX_ID_CHARS)) {
    issues.push(issue("observationId", "required"));
  }
  if (!isValidId(String(o.sourceId ?? ""), M9_LIMITS.MAX_ID_CHARS)) {
    issues.push(issue("sourceId", "required"));
  }
  if (!isISO(String(o.timestamp ?? ""))) {
    issues.push(issue("timestamp", "must be ISO"));
  }
  if (!Array.isArray(o.regions)) {
    issues.push(issue("regions", "must be an array"));
  } else if (o.regions.length > M9_LIMITS.MAX_VISION_REGIONS) {
    issues.push(issue("regions", `exceeds MAX_VISION_REGIONS (${M9_LIMITS.MAX_VISION_REGIONS})`));
  }
  if (!Array.isArray(o.detectedText)) {
    issues.push(issue("detectedText", "must be an array"));
  }
  if (!Array.isArray(o.controls)) {
    issues.push(issue("controls", "must be an array"));
  } else if (o.controls.length > M9_LIMITS.MAX_VISION_CONTROLS) {
    issues.push(issue("controls", `exceeds MAX_VISION_CONTROLS (${M9_LIMITS.MAX_VISION_CONTROLS})`));
  }
  if (typeof o.confidence !== "number" || !Number.isFinite(o.confidence) || o.confidence < 0 || o.confidence > 1) {
    issues.push(issue("confidence", "must be a number in [0,1]"));
  }
  const validTrust = new Set(["system", "internal", "user", "external"]);
  if (!validTrust.has(String(o.trustLevel))) {
    issues.push(issue("trustLevel", "must be a valid TrustClassification"));
  }
  if (o.trustLevel === "system" || o.trustLevel === "internal") {
    issues.push(issue("trustLevel", "vision observation must be external or user"));
  }
  if (typeof o.modelVersion !== "string" || o.modelVersion.length === 0) {
    issues.push(issue("modelVersion", "required"));
  }

  return { valid: issues.length === 0, issues };
}

// ---------------------------------------------------------------------------
// Screen snapshot
// ---------------------------------------------------------------------------

export function validateScreenSnapshot(snap: unknown): ValidationResult {
  const issues: ValidationIssue[] = [];
  if (!snap || typeof snap !== "object" || Array.isArray(snap)) {
    return { valid: false, issues: [issue("snapshot", "must be an object")] };
  }
  const s = snap as Record<string, unknown>;

  if (!isValidId(String(s.snapshotId ?? ""), M9_LIMITS.MAX_ID_CHARS)) {
    issues.push(issue("snapshotId", "required"));
  }
  if (!isISO(String(s.capturedAt ?? ""))) {
    issues.push(issue("capturedAt", "must be ISO"));
  }
  if (typeof s.screenHash !== "string" || s.screenHash.length === 0) {
    issues.push(issue("screenHash", "required"));
  }
  if (typeof s.width !== "number" || s.width <= 0) {
    issues.push(issue("width", "must be positive"));
  }
  if (typeof s.height !== "number" || s.height <= 0) {
    issues.push(issue("height", "must be positive"));
  }
  if (s.observation) {
    const obsResult = validateVisionObservation(s.observation);
    if (!obsResult.valid) {
      issues.push(...obsResult.issues.map(i => issue(`observation.${i.path}`, i.message)));
    }
  }

  return { valid: issues.length === 0, issues };
}

// ---------------------------------------------------------------------------
// Computer action
// ---------------------------------------------------------------------------

export function validateComputerAction(action: unknown): ValidationResult {
  const issues: ValidationIssue[] = [];
  if (!action || typeof action !== "object" || Array.isArray(action)) {
    return { valid: false, issues: [issue("action", "must be an object")] };
  }
  const a = action as Record<string, unknown>;

  if (!isValidId(String(a.actionId ?? ""), M9_LIMITS.MAX_ID_CHARS)) {
    issues.push(issue("actionId", "required"));
  }
  if (!isValidId(String(a.agentId ?? ""), M9_LIMITS.MAX_ID_CHARS)) {
    issues.push(issue("agentId", "required"));
  }
  if (typeof a.agentVersion !== "string" || a.agentVersion.length === 0) {
    issues.push(issue("agentVersion", "required"));
  }
  if (!a.capability || typeof a.capability !== "object") {
    issues.push(issue("capability", "required CapabilityReference"));
  }
  const validTypes = new Set(["click", "tap", "type", "scroll", "select", "key", "wait", "navigate", "drag"]);
  if (!validTypes.has(String(a.type))) {
    issues.push(issue("type", "must be a valid ComputerActionType"));
  }
  if (!a.expectedState || typeof a.expectedState !== "object") {
    issues.push(issue("expectedState", "required"));
  }
  if (typeof a.timeoutMs !== "number" || a.timeoutMs <= 0 || a.timeoutMs > M9_LIMITS.MAX_COMPUTER_ACTION_TIMEOUT_MS) {
    issues.push(issue("timeoutMs", `must be in (0, ${M9_LIMITS.MAX_COMPUTER_ACTION_TIMEOUT_MS}]`));
  }

  return { valid: issues.length === 0, issues };
}

// ---------------------------------------------------------------------------
// Browser action
// ---------------------------------------------------------------------------

export function validateBrowserAction(action: unknown): ValidationResult {
  const issues: ValidationIssue[] = [];
  if (!action || typeof action !== "object" || Array.isArray(action)) {
    return { valid: false, issues: [issue("action", "must be an object")] };
  }
  const a = action as Record<string, unknown>;

  if (!isValidId(String(a.actionId ?? ""), M9_LIMITS.MAX_ID_CHARS)) {
    issues.push(issue("actionId", "required"));
  }
  if (!isValidId(String(a.agentId ?? ""), M9_LIMITS.MAX_ID_CHARS)) {
    issues.push(issue("agentId", "required"));
  }
  const validTypes = new Set(["navigate", "inspect", "extract", "click", "type", "select", "scroll", "download", "upload", "wait", "back", "refresh"]);
  if (!validTypes.has(String(a.type))) {
    issues.push(issue("type", "must be a valid BrowserActionType"));
  }
  if (a.type === "navigate" && typeof a.url !== "string") {
    issues.push(issue("url", "required for navigate"));
  }
  if (!a.expectedState || typeof a.expectedState !== "object") {
    issues.push(issue("expectedState", "required"));
  }

  return { valid: issues.length === 0, issues };
}

// ---------------------------------------------------------------------------
// Browser state
// ---------------------------------------------------------------------------

export function validateBrowserState(state: unknown): ValidationResult {
  const issues: ValidationIssue[] = [];
  if (!state || typeof state !== "object" || Array.isArray(state)) {
    return { valid: false, issues: [issue("state", "must be an object")] };
  }
  const s = state as Record<string, unknown>;

  if (!isValidId(String(s.stateId ?? ""), M9_LIMITS.MAX_ID_CHARS)) {
    issues.push(issue("stateId", "required"));
  }
  if (typeof s.url !== "string" || s.url.length === 0) {
    issues.push(issue("url", "required"));
  }
  if (typeof s.origin !== "string" || s.origin.length === 0) {
    issues.push(issue("origin", "required"));
  }
  if (typeof s.stateHash !== "string" || s.stateHash.length === 0) {
    issues.push(issue("stateHash", "required"));
  }
  if (!isISO(String(s.capturedAt ?? ""))) {
    issues.push(issue("capturedAt", "must be ISO"));
  }

  return { valid: issues.length === 0, issues };
}

// ---------------------------------------------------------------------------
// File operation
// ---------------------------------------------------------------------------

export function validateFileOperation(op: unknown): ValidationResult {
  const issues: ValidationIssue[] = [];
  if (!op || typeof op !== "object" || Array.isArray(op)) {
    return { valid: false, issues: [issue("op", "must be an object")] };
  }
  const o = op as Record<string, unknown>;

  if (!isValidId(String(o.opId ?? ""), M9_LIMITS.MAX_ID_CHARS)) {
    issues.push(issue("opId", "required"));
  }
  const validOps = new Set(["list", "read", "inspect", "copy", "move", "create", "export", "import", "delete"]);
  if (!validOps.has(String(o.op))) {
    issues.push(issue("op", "must be a valid FileOperationType"));
  }
  const pathStr = typeof o.path === "string" ? o.path : "";
  if (pathStr.length === 0) {
    issues.push(issue("path", "required"));
  }
  if (pathStr.length > M9_LIMITS.MAX_PATH_CHARS) {
    issues.push(issue("path", `exceeds MAX_PATH_CHARS (${M9_LIMITS.MAX_PATH_CHARS})`));
  }
  const normalized = pathStr.replace(/\\/g, "/").replace(/\/+/g, "/");
  if (normalized.includes("/../") || normalized.endsWith("/..") || normalized.startsWith("../")) {
    issues.push(issue("path", "path traversal not allowed"));
  }

  return { valid: issues.length === 0, issues };
}

// ---------------------------------------------------------------------------
// Media input
// ---------------------------------------------------------------------------

export function validateMediaInput(media: unknown): ValidationResult {
  const issues: ValidationIssue[] = [];
  if (!media || typeof media !== "object" || Array.isArray(media)) {
    return { valid: false, issues: [issue("media", "must be an object")] };
  }
  const m = media as Record<string, unknown>;

  if (!isValidId(String(m.mediaId ?? ""), M9_LIMITS.MAX_ID_CHARS)) {
    issues.push(issue("mediaId", "required"));
  }
  const validKinds = new Set(["image", "audio", "video", "document"]);
  if (!validKinds.has(String(m.kind))) {
    issues.push(issue("kind", "must be a valid MediaKind"));
  }
  if (typeof m.sizeBytes !== "number" || m.sizeBytes < 0) {
    issues.push(issue("sizeBytes", "must be non-negative"));
  }

  return { valid: issues.length === 0, issues };
}

// ---------------------------------------------------------------------------
// Voice input
// ---------------------------------------------------------------------------

export function validateVoiceInput(voice: unknown): ValidationResult {
  const issues: ValidationIssue[] = [];
  if (!voice || typeof voice !== "object" || Array.isArray(voice)) {
    return { valid: false, issues: [issue("voice", "must be an object")] };
  }
  const v = voice as Record<string, unknown>;

  if (!isValidId(String(v.voiceId ?? ""), M9_LIMITS.MAX_ID_CHARS)) {
    issues.push(issue("voiceId", "required"));
  }
  const transcriptStr = typeof v.transcript === "string" ? v.transcript : "";
  if (transcriptStr.length === 0) {
    issues.push(issue("transcript", "required"));
  }
  if (transcriptStr.length > M9_LIMITS.MAX_VOICE_TRANSCRIPT_CHARS) {
    issues.push(issue("transcript", "exceeds MAX_VOICE_TRANSCRIPT_CHARS"));
  }
  if (typeof v.transcriptConfidence !== "number" || !Number.isFinite(v.transcriptConfidence) || v.transcriptConfidence < 0 || v.transcriptConfidence > 1) {
    issues.push(issue("transcriptConfidence", "must be in [0,1]"));
  }

  return { valid: issues.length === 0, issues };
}

// ---------------------------------------------------------------------------
// URL validation
// ---------------------------------------------------------------------------

export function validateUrl(url: string): ValidationResult {
  const issues: ValidationIssue[] = [];
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      issues.push(issue("url", "only http/https protocols allowed"));
    }
    if (parsed.protocol === "http:") {
      issues.push(issue("url", "http requires explicit allowInsecure"));
    }
    if (/javascript:|data:|file:|blob:/.test(url.toLowerCase())) {
      issues.push(issue("url", "forbidden scheme"));
    }
    if (/[\x00-\x1f]/.test(url)) {
      issues.push(issue("url", "control characters not allowed"));
    }
    if (parsed.username || parsed.password) {
      issues.push(issue("url", "credentials in URL not allowed"));
    }
  } catch {
    issues.push(issue("url", "invalid URL format"));
  }
  return { valid: issues.length === 0, issues };
}

// ---------------------------------------------------------------------------
// Path validation
// ---------------------------------------------------------------------------

export function validatePath(path: string): ValidationResult {
  const issues: ValidationIssue[] = [];
  if (!path || path.length === 0) {
    issues.push(issue("path", "required"));
    return { valid: false, issues };
  }
  if (path.length > M9_LIMITS.MAX_PATH_CHARS) {
    issues.push(issue("path", "exceeds MAX_PATH_CHARS"));
  }
  if (/\x00/.test(path)) {
    issues.push(issue("path", "NUL characters not allowed"));
  }
  if (path.includes("\n") || path.includes("\r")) {
    issues.push(issue("path", "control characters not allowed"));
  }
  const normalized = path.replace(/\\/g, "/").replace(/\/+/g, "/");
  if (normalized.includes("/../") || normalized.endsWith("/..") || normalized.startsWith("../")) {
    issues.push(issue("path", "path traversal not allowed"));
  }
  return { valid: issues.length === 0, issues };
}
