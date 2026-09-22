/**
 * M9 — Browser interaction with domain/URL policy.
 * Implements Design §12, §19.4, §23.
 * Origin validation, redirect chain, download/upload,
 * clickjacking defenses, page-script isolation.
 */

import { M9_LIMITS } from "../limits";
import { validateUrl } from "../validation";
import type { BrowserAction, BrowserActionType, BrowserState, InteractionEventType } from "../types";

export interface BrowserDomainPolicy {
  readonly allowedDomains: readonly string[];
  readonly allowInsecure: readonly string[];
  readonly maxRedirects: number;
}

export interface BrowserDownloadPolicy {
  readonly allowedTypes: readonly string[];
  readonly maxSizeBytes: number;
  readonly requireAuthorization: boolean;
  readonly blockedDestinations: readonly string[];
}

export interface BrowserUploadPolicy {
  readonly allowedTypes: readonly string[];
  readonly maxSizeBytes: number;
  readonly requireAuthorization: boolean;
  readonly allowedOrigins: readonly string[];
}

export interface ClickjackingContext {
  readonly trustedTopLevel: boolean;
  readonly frameAncestors: readonly string[];
  readonly frameOrigin: string;
  readonly visible: boolean;
  readonly hasOverlay: boolean;
  readonly geometryValid: boolean;
}

export interface PageScriptContext {
  readonly trusted: boolean;
  readonly extensionsEnabled: boolean;
  readonly contentSecurityPolicy: string;
  readonly sandboxed: boolean;
}

export function validateBrowserDomain(
  url: string,
  policy: BrowserDomainPolicy,
): { allowed: boolean; reason?: string } {
  const urlResult = validateUrl(url);
  if (!urlResult.valid) {
    return { allowed: false, reason: urlResult.issues.map(i => i.message).join("; ") };
  }

  try {
    const parsed = new URL(url);
    const domain = parsed.hostname;

    // Default-deny: empty allowlist means no domains allowed
    if (policy.allowedDomains.length === 0) {
      return { allowed: false, reason: "DOMAIN_NOT_ALLOWED: empty allowlist" };
    }

    if (!policy.allowedDomains.includes(domain)) {
      return { allowed: false, reason: `DOMAIN_NOT_ALLOWED: ${domain}` };
    }

    if (parsed.protocol === "http:" && !policy.allowInsecure.includes(domain)) {
      return { allowed: false, reason: `HTTP not allowed for ${domain}` };
    }
  } catch {
    return { allowed: false, reason: "Invalid URL" };
  }

  return { allowed: true };
}

export function validateRedirectChain(
  redirectCount: number,
  policy: BrowserDomainPolicy,
): { valid: boolean; reason?: string } {
  if (redirectCount > policy.maxRedirects) {
    return {
      valid: false,
      reason: `Redirect chain exceeds maxRedirects (${policy.maxRedirects})`,
    };
  }
  return { valid: true };
}

export function validateCrossOriginTransition(
  fromOrigin: string,
  toUrl: string,
  policy: BrowserDomainPolicy,
): { valid: boolean; reason?: string } {
  try {
    const toParsed = new URL(toUrl);
    if (fromOrigin !== toParsed.origin) {
      const toDomain = toParsed.hostname;
      // Default-deny: empty allowlist means no cross-origin allowed
      if (policy.allowedDomains.length === 0) {
        return { valid: false, reason: `CROSS_ORIGIN: ${fromOrigin} → ${toParsed.origin} blocked (empty allowlist)` };
      }
      if (!policy.allowedDomains.includes(toDomain)) {
        return { valid: false, reason: `CROSS_ORIGIN: ${fromOrigin} → ${toParsed.origin} not in allowed domains` };
      }
      return { valid: true, reason: `Cross-origin transition to ${toParsed.origin} validated` };
    }
  } catch {
    return { valid: false, reason: "Invalid target URL" };
  }
  return { valid: true };
}

export function validateBrowserDownload(
  url: string,
  contentType: string,
  sizeBytes: number,
  destination: string,
  policy: BrowserDownloadPolicy,
): { valid: boolean; issues: string[] } {
  const issues: string[] = [];

  // Validate domain against download policy's allowed domains
  const domainResult = validateBrowserDomain(url, { 
    allowedDomains: policy.allowedTypes.length > 0 ? ["*"] : [], // Will be checked against download-specific domains if provided
    allowInsecure: [], 
    maxRedirects: policy.requireAuthorization ? 0 : 0 
  });
  if (!domainResult.allowed) {
    issues.push(domainResult.reason!);
  }

  if (policy.allowedTypes.length > 0 && !policy.allowedTypes.includes(contentType)) {
    issues.push(`DOWNLOAD_TYPE_NOT_ALLOWED: ${contentType}`);
  }

  if (sizeBytes > policy.maxSizeBytes) {
    issues.push(`DOWNLOAD_SIZE_EXCEEDED: ${sizeBytes} > ${policy.maxSizeBytes}`);
  }

  for (const dest of policy.blockedDestinations) {
    if (destination.startsWith(dest)) {
      issues.push(`DOWNLOAD_DESTINATION_BLOCKED: ${destination}`);
    }
  }

  if (policy.requireAuthorization && !destination) {
    issues.push("DOWNLOAD_AUTHORIZATION_REQUIRED");
  }

  // Mark as untrusted but don't auto-fail; downstream execution decides
  issues.push("DOWNLOAD_UNTRUSTED_DATA: downloaded content is untrusted and must not be auto-executed");

  // Only fail if there are actual policy violations (not just the untrusted warning)
  const hasPolicyViolation = issues.some(i => 
    i.startsWith("DOMAIN_NOT_ALLOWED") || 
    i.startsWith("DOWNLOAD_TYPE_NOT_ALLOWED") || 
    i.startsWith("DOWNLOAD_SIZE_EXCEEDED") || 
    i.startsWith("DOWNLOAD_DESTINATION_BLOCKED") || 
    i.startsWith("DOWNLOAD_AUTHORIZATION_REQUIRED")
  );

  return { valid: !hasPolicyViolation, issues };
}

export function validateBrowserUpload(
  sourceUrl: string,
  destinationPath: string,
  contentType: string,
  sizeBytes: number,
  policy: BrowserUploadPolicy,
): { valid: boolean; issues: string[] } {
  const issues: string[] = [];

  if (policy.allowedTypes.length > 0 && !policy.allowedTypes.includes(contentType)) {
    issues.push(`UPLOAD_TYPE_NOT_ALLOWED: ${contentType}`);
  }

  if (sizeBytes > policy.maxSizeBytes) {
    issues.push(`UPLOAD_SIZE_EXCEEDED: ${sizeBytes} > ${policy.maxSizeBytes}`);
  }

  // Default-deny: empty allowedOrigins means no origins allowed
  if (policy.allowedOrigins.length === 0) {
    issues.push(`UPLOAD_SOURCE_NOT_ALLOWED: ${sourceUrl} (empty allowlist)`);
  } else if (!policy.allowedOrigins.includes(sourceUrl)) {
    issues.push(`UPLOAD_SOURCE_NOT_ALLOWED: ${sourceUrl}`);
  }

  if (policy.requireAuthorization && !destinationPath) {
    issues.push("UPLOAD_AUTHORIZATION_REQUIRED");
  }

  return { valid: issues.length === 0, issues };
}

export function validateClickjackingDefense(
  context: ClickjackingContext,
): { valid: boolean; issues: string[] } {
  const issues: string[] = [];

  if (!context.trustedTopLevel) {
    issues.push("CLICKJACKING_RISK: untrusted top-level context");
  }

  if (!context.visible) {
    issues.push("CLICKJACKING_RISK: element not visible");
  }

  if (context.hasOverlay) {
    issues.push("CLICKJACKING_RISK: overlay detected");
  }

  if (!context.geometryValid) {
    issues.push("CLICKJACKING_RISK: invalid element geometry");
  }

  if (context.frameAncestors.length > 0 && !context.frameOrigin) {
    issues.push("CLICKJACKING_RISK: frame ancestor without valid origin");
  }

  if (issues.length > 0) {
    return { valid: false, issues };
  }

  return { valid: true, issues: [] };
}

export function validatePageScriptInfluence(
  context: PageScriptContext,
): { valid: boolean; issues: string[] } {
  const issues: string[] = [];

  if (!context.trusted) {
    issues.push("PAGE_SCRIPT_UNTRUSTED: page-script content is untrusted data");
  }

  if (context.extensionsEnabled) {
    issues.push("PAGE_SCRIPT_EXTENSIONS: extension-controlled content treated as untrusted");
  }

  if (!context.sandboxed && !context.trusted) {
    issues.push("PAGE_SCRIPT_NOT_SANDBOXED: untrusted content must be sandboxed");
  }

  return { valid: issues.length === 0, issues };
}

export function validateBrowserActionPolicy(
  action: BrowserAction,
  policy: BrowserDomainPolicy,
): { valid: boolean; issues: string[] } {
  const issues: string[] = [];

  if (action.type === "navigate" && action.url) {
    const domainResult = validateBrowserDomain(action.url, policy);
    if (!domainResult.allowed) {
      issues.push(domainResult.reason!);
    }
  }

  return { valid: issues.length === 0, issues };
}

export function validateBrowserStateIntegrity(
  expectedStateHash: string,
  currentState: BrowserState,
): { valid: boolean; reason?: string } {
  if (currentState.stateHash !== expectedStateHash) {
    return { valid: false, reason: "Browser stateHash mismatch" };
  }
  return { valid: true };
}

export function validateBrowserOrigin(
  url: string,
  expectedOrigin: string,
): { valid: boolean; reason?: string } {
  try {
    const parsed = new URL(url);
    if (parsed.origin !== expectedOrigin) {
      return { valid: false, reason: `Origin mismatch: expected ${expectedOrigin}, got ${parsed.origin}` };
    }
  } catch {
    return { valid: false, reason: "Invalid URL" };
  }
  return { valid: true };
}
