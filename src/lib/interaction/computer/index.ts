/**
 * M9 — Computer interaction with stale-state validation.
 * Implements mandatory revalidation before action execution.
 * Design §11, §23, §49.
 */

import { M9_LIMITS } from "../limits";
import type { ComputerAction, ComputerActionType, ScreenTarget, ScreenSnapshot } from "../types";
import { validateComputerAction } from "../validation";
import { classifyComputerActionRisk } from "../risk";
import { validateTargetIdentity, computeIoU } from "./stale";

export interface ComputerActionContext {
  readonly snapshotId: string;
  readonly screenHash: string;
  readonly expectedTarget?: ScreenTarget;
  readonly currentSnapshot?: ScreenSnapshot;
  readonly now?: string;
}

export interface ComputerActionValidationResult {
  readonly valid: boolean;
  readonly stale: boolean;
  readonly reasons: string[];
  readonly action: ComputerAction;
}

export function validateComputerActionWithContext(
  action: ComputerAction,
  context: ComputerActionContext,
): ComputerActionValidationResult {
  const validation = validateComputerAction(action);
  if (!validation.valid) {
    return { valid: false, stale: false, reasons: validation.issues.map(i => i.message), action };
  }

  const reasons: string[] = [];

  if (context.currentSnapshot && context.expectedTarget) {
    const targetResult = validateTargetIdentity(context.expectedTarget, context.currentSnapshot.targets);
    if (!targetResult.match) {
      reasons.push(targetResult.reason!);
    }
  }

  if (context.now && context.currentSnapshot) {
    const captured = new Date(context.currentSnapshot.capturedAt).getTime();
    const nowTime = new Date(context.now).getTime();
    if (nowTime - captured > M9_LIMITS.MAX_SCREEN_SNAPSHOT_AGE_MS) {
      reasons.push(`snapshot age exceeds MAX_SCREEN_SNAPSHOT_AGE_MS`);
    }
  }

  return {
    valid: reasons.length === 0,
    stale: reasons.length > 0,
    reasons,
    action,
  };
}

export function requireFreshSnapshot(action: ComputerAction): { ok: true } | { ok: false; error: string } {
  if (!action.expectedState) {
    return { ok: false, error: "STALE_STATE: action requires expectedState with snapshotId and screenHash" };
  }
  return { ok: true };
}

export function classifyComputerAction(action: ComputerAction) {
  return classifyComputerActionRisk({
    type: action.type,
    target: action.target,
  });
}
