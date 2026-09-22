/**
 * M9 — Browser M6 executeTool adapter.
 * Registers browser actions as M6 ExecutionRequest objects.
 * Design §5.4, §19.4.
 */

import type { BrowserAction, BrowserActionType } from "../types";
import type { ExecutionRequest } from "../../capabilities/types";

export function createBrowserExecuteRequest(
  action: BrowserAction,
  operationId: string,
  caller: string,
): ExecutionRequest {
  return {
    toolId: `interaction.browser.${action.type}`,
    toolVersion: 1,
    input: {
      actionId: action.actionId,
      type: action.type,
      url: action.url,
      selector: action.selector,
      payload: action.payload,
      riskClass: action.riskClass,
    },
    context: {
      operationId,
      caller,
      approvalId: undefined,
    },
  };
}

export function validateBrowserActionForExecution(action: BrowserAction): {
  valid: boolean;
  issues: string[];
} {
  const issues: string[] = [];

  if (!action.expectedState || !action.expectedState.stateId || !action.expectedState.stateHash) {
    issues.push("expectedState with stateId and stateHash required");
  }

  if (action.timeoutMs > 30000) {
    issues.push("timeoutMs exceeds M6 limit");
  }

  return { valid: issues.length === 0, issues };
}

export function browserActionToM6Capability(action: BrowserAction): string {
  switch (action.type) {
    case "navigate": return "interaction.browser.navigate";
    case "extract": return "interaction.browser.extract";
    case "download": return "interaction.browser.download";
    case "upload": return "interaction.browser.upload";
    default: return `interaction.browser.${action.type}`;
  }
}
