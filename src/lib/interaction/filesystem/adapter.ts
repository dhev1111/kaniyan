/**
 * M9 — Filesystem M6 executeTool adapter.
 * Registers filesystem actions as M6 ExecutionRequest objects.
 * Design §5.4, §14.4.
 */

import type { FileOperation, FileOperationType } from "../types";
import type { ExecutionRequest } from "../../capabilities/types";

export function createFileExecuteRequest(
  op: FileOperation,
  operationId: string,
  caller: string,
): ExecutionRequest {
  return {
    toolId: `interaction.file.${op.op}`,
    toolVersion: 1,
    input: {
      opId: op.opId,
      op: op.op,
      path: op.path,
      targetPath: op.targetPath,
      overwrite: op.overwrite,
      riskClass: op.riskClass,
    },
    context: {
      operationId,
      caller,
      approvalId: undefined,
    },
  };
}

export function validateFileOperationForExecution(op: FileOperation): {
  valid: boolean;
  issues: string[];
} {
  const issues: string[] = [];

  if (!op.path || op.path.length === 0) {
    issues.push("path required");
  }

  return { valid: issues.length === 0, issues };
}

export function fileOpToM6Capability(op: FileOperation): string {
  switch (op.op) {
    case "read": return "interaction.file.read";
    case "delete": return "interaction.file.delete";
    default: return `interaction.file.${op.op}`;
  }
}
