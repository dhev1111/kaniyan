/**
 * M9 — Screen understanding with stale-state validation.
 * Implements mandatory revalidation before action execution.
 * Design §10, §23, §49.
 */

import { M9_LIMITS } from "../limits";
import type { ScreenSnapshot, ScreenTarget } from "../types";

function computeIoU(
  a: { x: number; y: number; width: number; height: number },
  b: { x: number; y: number; width: number; height: number },
): number {
  const xOverlap = Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x));
  const yOverlap = Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));
  const intersection = xOverlap * yOverlap;
  const areaA = a.width * a.height;
  const areaB = b.width * b.height;
  const union = areaA + areaB - intersection;
  if (union === 0) return 0;
  return intersection / union;
}

export interface StaleStateResult {
  readonly fresh: boolean;
  readonly reason?: string;
  readonly stale: boolean;
}

export function validateSnapshotAge(
  capturedAt: string,
  now?: string,
): StaleStateResult {
  const nowIso = now ?? new Date().toISOString();
  const captured = new Date(capturedAt).getTime();
  const nowTime = new Date(nowIso).getTime();

  if (nowTime - captured > M9_LIMITS.MAX_SCREEN_SNAPSHOT_AGE_MS) {
    return {
      fresh: false,
      stale: true,
      reason: `snapshot age exceeds MAX_SCREEN_SNAPSHOT_AGE_MS (${M9_LIMITS.MAX_SCREEN_SNAPSHOT_AGE_MS}ms)`,
    };
  }

  return { fresh: true, stale: false };
}

export function validateSnapshotHash(
  expectedHash: string,
  currentHash: string,
): StaleStateResult {
  if (expectedHash !== currentHash) {
    return {
      fresh: false,
      stale: true,
      reason: "screenHash mismatch: snapshot identity changed",
    };
  }

  return { fresh: true, stale: false };
}

export function validateTargetIdentity(
  expectedTarget: ScreenTarget | undefined,
  currentTargets: ReadonlyArray<ScreenTarget>,
  iouTolerance: number = M9_LIMITS.TARGET_IOU_TOLERANCE,
): StaleStateResult {
  if (!expectedTarget) {
    return { fresh: true, stale: false };
  }

  const match = currentTargets.find(
    (t) => t.targetId === expectedTarget.targetId && t.role === expectedTarget.role,
  );

  if (!match) {
    return {
      fresh: false,
      stale: true,
      reason: "target disappeared from current snapshot",
    };
  }

  const iou = computeIoU(expectedTarget.region, match.region);
  if (iou < iouTolerance) {
    return {
      fresh: false,
      stale: true,
      reason: `target IoU (${iou.toFixed(2)}) below tolerance (${iouTolerance})`,
    };
  }

  return { fresh: true, stale: false };
}

export interface RevalidationResult {
  readonly valid: boolean;
  readonly stale: boolean;
  readonly reasons: string[];
}

export function revalidateSnapshot(
  expectedSnapshotId: string,
  expectedScreenHash: string,
  expectedTarget: ScreenTarget | undefined,
  currentSnapshot: ScreenSnapshot,
  now?: string,
): RevalidationResult {
  const reasons: string[] = [];

  const ageResult = validateSnapshotAge(currentSnapshot.capturedAt, now);
  if (ageResult.stale) {
    reasons.push(ageResult.reason!);
  }

  const hashResult = validateSnapshotHash(expectedScreenHash, currentSnapshot.screenHash);
  if (hashResult.stale) {
    reasons.push(hashResult.reason!);
  }

  const targetResult = validateTargetIdentity(expectedTarget, currentSnapshot.targets);
  if (targetResult.stale) {
    reasons.push(targetResult.reason!);
  }

  if (currentSnapshot.snapshotId !== expectedSnapshotId) {
    reasons.push("snapshotId mismatch");
  }

  return {
    valid: reasons.length === 0,
    stale: reasons.length > 0,
    reasons,
  };
}

export function validateSnapshotFreshness(
  snapshot: ScreenSnapshot,
  now?: string,
): boolean {
  const result = validateSnapshotAge(snapshot.capturedAt, now);
  return result.fresh;
}
