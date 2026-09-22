/**
 * M9 — Computer M6 executeTool adapter.
 * Registers computer actions as M6 ExecutionRequest objects.
 * Design §5.4, §11.5.
 */

import type { ComputerAction, ComputerActionType } from "../types";
import type { ExecutionRequest } from "../../capabilities/types";

export function createComputerExecuteRequest(
  action: ComputerAction,
  operationId: string,
  caller: string,
): ExecutionRequest {
  return {
    toolId: `interaction.computer.${action.type}`,
    toolVersion: 1,
    input: {
      actionId: action.actionId,
      type: action.type,
      target: action.target,
      payload: action.payload,
      riskClass: action.riskClass,
    },
    context: {
      operationId,
      caller,
      approvalId: action.authorization.approvalId,
    },
  };
}

export function validateComputerActionForExecution(action: ComputerAction): {
  valid: boolean;
  issues: string[];
} {
  const issues: string[] = [];

  if (!action.expectedState || !action.expectedState.snapshotId || !action.expectedState.screenHash) {
    issues.push("expectedState with snapshotId and screenHash required");
  }

  if (action.timeoutMs > 30000) {
    issues.push("timeoutMs exceeds M6 limit");
  }

  return { valid: issues.length === 0, issues };
}

export function computerActionToM6Capability(action: ComputerAction): string {
  switch (action.type) {
    case "click": return "interaction.computer.act";
    case "type": return "interaction.computer.act";
    case "navigate": return "interaction.computer.act";
    default: return `interaction.computer.${action.type}`;
  }
}
