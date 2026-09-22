/**
 * M9 — Deterministic secret redaction and credential handles.
 * Pure function: given a string, returns a redacted string.
 * Invariant 8: secrets never reach vision, OCR, web content,
 * untrusted agents, logs, audit details, memory, or model prompts.
 */

import { M9_LIMITS } from "./limits";

const REDACTED = "[redacted]";

const SENSITIVE_KEY_PARTS: readonly string[] = [
  "key", "token", "secret", "password", "passwd",
  "credential", "apikey", "api_key", "accesstoken",
  "access_token", "privatekey", "private_key",
  "authorization", "bearer",
];

const SECRET_VALUE_PATTERNS: readonly RegExp[] = [
  /sk-[A-Za-z0-9]{20,}/,
  /ghp_[A-Za-z0-9]{36}/,
  /AKIA[0-9A-Z]{16}/,
  /Bearer\s+[A-Za-z0-9._-]+/i,
];

export function isSensitiveKey(key: string): boolean {
  const lower = key.toLowerCase().replace(/[^a-z]/g, "");
  return SENSITIVE_KEY_PARTS.some((part) => lower.includes(part.replace(/[^a-z]/g, "")));
}

export function redactSecrets(input: string): string {
  if (!input || input.length === 0) return input;
  let result = input;
  for (const pattern of SECRET_VALUE_PATTERNS) {
    result = result.replace(pattern, REDACTED);
  }
  if (result.length > M9_LIMITS.MAX_TEXT_TRUNCATION_CHARS) {
    result = result.slice(0, M9_LIMITS.MAX_TEXT_TRUNCATION_CHARS) + "...[truncated]";
  }
  return result;
}

export function redactSecretsInObject<T extends Record<string, unknown>>(obj: T): T {
  const result = {} as Record<string, unknown>;
  for (const [key, value] of Object.entries(obj)) {
    if (isSensitiveKey(key)) {
      result[key] = REDACTED;
    } else if (typeof value === "string") {
      result[key] = redactSecrets(value);
    } else if (typeof value === "object" && value !== null && !Array.isArray(value)) {
      result[key] = redactSecretsInObject(value as Record<string, unknown>);
    } else {
      result[key] = value;
    }
  }
  return result as T;
}

export function makeCredentialHandle(credentialId: string): string {
  return `cred-handle:${credentialId}`;
}

export function isCredentialHandle(value: string): boolean {
  return value.startsWith("cred-handle:") && value.length > "cred-handle:".length;
}

export function extractCredentialHandle(value: string): string | null {
  if (isCredentialHandle(value)) {
    return value.slice("cred-handle:".length);
  }
  return null;
}

export function validateCredentialHandle(handle: string): boolean {
  return isCredentialHandle(handle) && handle.length <= M9_LIMITS.MAX_ID_CHARS;
}

export function fingerprintValue(value: string): string {
  if (!value || value.length === 0) return "";
  if (value.length > M9_LIMITS.MAX_TEXT_TRUNCATION_CHARS) {
    return `fingerprint:${value.length}`;
  }
  let hash = 0;
  for (let i = 0; i < value.length; i++) {
    const char = value.charCodeAt(i);
    hash = ((hash << 5) - hash + char) | 0;
  }
  return `fingerprint:${Math.abs(hash).toString(36)}`;
}

export function scrubSecretsFromTranscript(transcript: string): string {
  return redactSecrets(transcript);
}

export function assertNoSecrets(value: string): { clean: boolean; redacted: boolean } {
  const redacted = redactSecrets(value);
  const clean = redacted === value;
  return { clean, redacted: !clean };
}
