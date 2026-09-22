/**
 * M9 — Deterministic risk classification.
 * Pure function of observable action fields, not model judgement.
 */

import type {
  ComputerActionType,
  BrowserActionType,
  FileOperationType,
  InteractionRisk,
} from "./types";

const READ_ONLY_OPS: Set<ComputerActionType> = new Set<ComputerActionType>([
  "wait", "inspect", "list", "read", "extract",
] as ComputerActionType[]);

const LOW_RISK_OPS: Set<ComputerActionType> = new Set<ComputerActionType>([
  "scroll", "back", "refresh", "select",
] as ComputerActionType[]);

const DATA_WRITE_OPS: Set<ComputerActionType> = new Set<ComputerActionType>([
  "type", "create", "copy", "move", "export",
] as ComputerActionType[]);

const EXTERNAL_COMM_OPS: Set<BrowserActionType> = new Set<BrowserActionType>([
  "navigate", "upload", "download",
] as BrowserActionType[]);

const READ_ONLY_FILE_OPS: Set<FileOperationType> = new Set<FileOperationType>([
  "list", "read", "inspect",
] as FileOperationType[]);

const DESTRUCTIVE_FILE_OPS: Set<FileOperationType> = new Set<FileOperationType>([
  "delete",
] as FileOperationType[]);

export function classifyComputerActionRisk(
  action: { type: ComputerActionType; target?: unknown },
): InteractionRisk {
  return classifyComputerActionOp(action.type);
}

export function classifyBrowserActionRisk(
  action: { type: BrowserActionType },
): InteractionRisk {
  return classifyBrowserActionOp(action.type);
}

export function classifyFileOperationRisk(
  op: FileOperationType,
): InteractionRisk {
  if (READ_ONLY_FILE_OPS.has(op)) return "READ_ONLY";
  if (DESTRUCTIVE_FILE_OPS.has(op)) return "DESTRUCTIVE";
  return "DATA_WRITE";
}

function classifyComputerActionOp(type: ComputerActionType): InteractionRisk {
  if (READ_ONLY_OPS.has(type)) return "READ_ONLY";
  if (LOW_RISK_OPS.has(type)) return "LOW_RISK_INTERACTION";
  if (DATA_WRITE_OPS.has(type)) return "DATA_WRITE";
  return "LOW_RISK_INTERACTION";
}

function classifyBrowserActionOp(type: BrowserActionType): InteractionRisk {
  if (EXTERNAL_COMM_OPS.has(type)) return "EXTERNAL_COMMUNICATION";
  // Browser actions that map to read-only computer actions
  const readOnlyBrowser = ["inspect", "extract", "back", "refresh", "wait", "scroll", "select"];
  if (readOnlyBrowser.includes(type)) return "READ_ONLY";
  // Browser actions that map to low-risk computer actions
  return "EXTERNAL_COMMUNICATION";
}

export function riskToM6ToolRisk(risk: InteractionRisk): "low" | "medium" | "high" | "critical" {
  switch (risk) {
    case "READ_ONLY":
    case "LOW_RISK_INTERACTION":
      return "low";
    case "DATA_WRITE":
    case "EXTERNAL_COMMUNICATION":
      return "medium";
    case "ACCOUNT_CHANGE":
    case "FINANCIAL":
    case "DESTRUCTIVE":
      return "high";
    case "SECURITY_SENSITIVE":
    case "CREDENTIAL_ACCESS":
      return "critical";
  }
}

export function isDestructiveRisk(risk: InteractionRisk): boolean {
  return risk === "DESTRUCTIVE" || risk === "CREDENTIAL_ACCESS";
}

export function requiresApproval(risk: InteractionRisk): boolean {
  switch (risk) {
    case "READ_ONLY":
    case "LOW_RISK_INTERACTION":
      return false;
    case "DATA_WRITE":
    case "EXTERNAL_COMMUNICATION":
      return false;
    case "ACCOUNT_CHANGE":
    case "FINANCIAL":
    case "DESTRUCTIVE":
    case "SECURITY_SENSITIVE":
    case "CREDENTIAL_ACCESS":
      return true;
  }
}

export function validateRiskMatch(
  declaredRisk: InteractionRisk,
  computedRisk: InteractionRisk,
): boolean {
  return declaredRisk === computedRisk;
}