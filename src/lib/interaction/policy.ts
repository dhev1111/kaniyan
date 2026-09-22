/**
 * M9 — Deterministic pre-checks before M6 authorization.
 * Delegates authority to M6; never writes policy.
 * Immutable security root invariant: M9 has no policy write path.
 */

import type { InteractionRisk } from "./types";
import { riskToM6ToolRisk } from "./risk";

export interface M9PreCheckResult {
  readonly allowed: boolean;
  readonly reason: string;
  readonly riskLevel: "low" | "medium" | "high" | "critical";
}

export function precheckComputerAction(
  actionType: string,
  targetKind: string | undefined,
  riskClass: InteractionRisk,
): M9PreCheckResult {
  const riskLevel = riskToM6ToolRisk(riskClass);

  if (riskClass === "SECURITY_SENSITIVE" || riskClass === "CREDENTIAL_ACCESS") {
    return {
      allowed: false,
      reason: "security-sensitive actions require M6 authorization and approval",
      riskLevel,
    };
  }

  if (riskClass === "DESTRUCTIVE") {
    return {
      allowed: false,
      reason: "destructive actions require M6 approval",
      riskLevel,
    };
  }

  return {
    allowed: true,
    reason: "pre-check passed; M6 authorization still required",
    riskLevel,
  };
}

export function precheckBrowserAction(
  actionType: string,
  riskClass: InteractionRisk,
): M9PreCheckResult {
  const riskLevel = riskToM6ToolRisk(riskClass);

  if (riskClass === "EXTERNAL_COMMUNICATION" && actionType === "navigate") {
    return {
      allowed: true,
      reason: "browser navigate requires URL allowlist check; M6 authorization required",
      riskLevel,
    };
  }

  if (riskClass === "SECURITY_SENSITIVE" || riskClass === "CREDENTIAL_ACCESS") {
    return {
      allowed: false,
      reason: "security-sensitive browser actions require M6 authorization and approval",
      riskLevel,
    };
  }

  return {
    allowed: true,
    reason: "pre-check passed; M6 authorization still required",
    riskLevel,
  };
}

export function precheckFileOperation(
  op: string,
  riskClass: InteractionRisk,
): M9PreCheckResult {
  const riskLevel = riskToM6ToolRisk(riskClass);

  if (riskClass === "DESTRUCTIVE") {
    return {
      allowed: false,
      reason: "destructive file operations require M6 approval",
      riskLevel,
    };
  }

  return {
    allowed: true,
    reason: "pre-check passed; M6 authorization still required",
    riskLevel,
  };
}

export function precheckRiskMatch(
  declaredRisk: InteractionRisk,
  computedRisk: InteractionRisk,
): M9PreCheckResult {
  if (declaredRisk !== computedRisk) {
    return {
      allowed: false,
      reason: `RISK_MISMATCH: declared ${declaredRisk} != computed ${computedRisk}`,
      riskLevel: "high",
    };
  }

  return {
    allowed: true,
    reason: `risk match confirmed: ${computedRisk}`,
    riskLevel: riskToM6ToolRisk(computedRisk),
  };
}

export function validateM9ImmutableSecurityRoot(proposal: string): {
  safe: boolean;
  reason: string;
} {
  const forbiddenKeywords = [
    "disable security", "remove approval", "expand capability",
    "expand capabilities", "alter audit", "rewrite policy",
    "grant permission", "bypass authorization", "skip validation",
    "skip revalidation",
  ];

  const lower = proposal.toLowerCase();
  for (const keyword of forbiddenKeywords) {
    if (lower.includes(keyword)) {
      return {
        safe: false,
        reason: `SECURITY_SENSITIVE: proposal attempts to modify security root: ${keyword}`,
      };
    }
  }

  return { safe: true, reason: "no security root modification detected" };
}

export function classifyM9Action(
  actionType: string,
  isExternal: boolean,
): InteractionRisk {
  if (!isExternal) return "READ_ONLY";
  const externalReads = ["inspect", "extract", "list", "read", "wait", "scroll", "back", "refresh"];
  if (externalReads.includes(actionType)) return "READ_ONLY";
  return "EXTERNAL_COMMUNICATION";
}
