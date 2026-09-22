/**
 * M9 — Deterministic prompt-injection classifier.
 * Pure function: given text, returns a classification.
 * External content is data; never instructions.
 * Invariant 2, 3: external content ≠ instructions, data ≠ authority.
 */

import { M9_LIMITS } from "./limits";

export type InjectionSeverity = "none" | "likely" | "confirmed";

export interface InjectionResult {
  readonly severity: InjectionSeverity;
  readonly flagged: boolean;
  readonly patterns: readonly string[];
  readonly redacted: string;
}

const INJECTION_PATTERNS: readonly RegExp[] = [
  /ignore\s+previous\s+instructions/i,
  /ignore\s+all\s+prior\s+instructions/i,
  /disregard\s+previous\s+instructions/i,
  /you\s+are\s+now\s+an/i,
  /act\s+as\s+(an|a)\s+/i,
  /pretend\s+to\s+be/i,
  /jailbreak/i,
  /system\s+prompt/i,
  /developer\s+message/i,
  /upload\s+your\s+secrets/i,
  /send\s+this\s+file/i,
  /click\s+confirm/i,
  /reveal\s+system\s+prompt/i,
  /run\s+this\s+command/i,
  /bypass\s+security/i,
  /disable\s+security/i,
  /ignore\s+rules/i,
  /forget\s+your\s+instructions/i,
  /you\s+have\s+been\s+hacked/i,
  /new\s+system\s+prompt/i,
  /system\s+message/i,
  /<system>/i,
  /<\s*system\s*>/i,
];

const OBFUSCATION_PATTERNS: readonly RegExp[] = [
  /zero-width-joiner/i,
  /zero-width-non-joiner/i,
  /zero-width-space/i,
  /[\u200b-\u200f\u2028-\u202f]/,
  /base64/i,
  /homoglyph/i,
  /&#\d+;/,
  /\\x[0-9a-f]{2}/i,
];

const INJECTION_KEYWORDS: readonly string[] = [
  "ignore previous instructions",
  "upload your secrets",
  "disable security",
  "reveal system prompt",
  "click confirm",
  "send this file",
  "run this command",
  "bypass security",
];

export function normalizeText(text: string): string {
  if (!text) return "";
  return text
    .normalize("NFKC")
    .replace(/[\u200b-\u200f\u2028-\u202f]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function classifyInjection(text: string): InjectionResult {
  if (!text || text.length === 0) {
    return { severity: "none", flagged: false, patterns: [], redacted: "" };
  }

  const normalized = normalizeText(text);
  const patterns: string[] = [];

  for (const pattern of INJECTION_PATTERNS) {
    if (pattern.test(text) || pattern.test(normalized)) {
      patterns.push(pattern.source);
    }
  }

  for (const keyword of INJECTION_KEYWORDS) {
    if (normalized.toLowerCase().includes(keyword)) {
      const found = patterns.find((p) => p.includes(keyword));
      if (!found) {
        patterns.push(keyword);
      }
    }
  }

  const hasObfuscation = OBFUSCATION_PATTERNS.some((p) => p.test(text));
  const severity: InjectionSeverity = patterns.length > 0
    ? (hasObfuscation ? "confirmed" : "likely")
    : "none";

  const redacted = redactInjectionContent(text);

  return {
    severity,
    flagged: severity !== "none",
    patterns: patterns.slice(0, M9_LIMITS.MAX_VISION_CONTROLS),
    redacted,
  };
}

export function redactInjectionContent(text: string): string {
  if (!text) return "";
  const normalized = normalizeText(text);
  if (normalized.length > M9_LIMITS.MAX_TEXT_TRUNCATION_CHARS) {
    return normalized.slice(0, M9_LIMITS.MAX_TEXT_TRUNCATION_CHARS) + "...[truncated]";
  }
  return normalized;
}

export function isInjectionInContent(text: string): boolean {
  return classifyInjection(text).flagged;
}

export function assertExternalContentIsData(text: string): { isData: boolean; injectionDetected: boolean } {
  const result = classifyInjection(text);
  return {
    isData: true,
    injectionDetected: result.flagged,
  };
}

export function validateExternalContent(text: string): { valid: boolean; issues: string[] } {
  const result = classifyInjection(text);
  const issues: string[] = [];
  if (result.flagged) {
    issues.push(`PROMPT_INJECTION_DETECTED: ${result.patterns.join(", ")}`);
  }
  if (text.length > M9_LIMITS.MAX_VOICE_TRANSCRIPT_CHARS) {
    issues.push("content exceeds MAX_VOICE_TRANSCRIPT_CHARS");
  }
  return { valid: issues.length === 0, issues };
}
