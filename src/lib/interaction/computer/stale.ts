/**
 * M9 — Stale-state validation helpers shared by screen and computer modules.
 * Design §10, §23, §49.
 */

import { M9_LIMITS } from "../limits";
import type { ScreenTarget } from "../types";

export function computeIoU(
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

export function validateTargetIdentity(
  expectedTarget: ScreenTarget | undefined,
  currentTargets: ReadonlyArray<ScreenTarget>,
  iouTolerance: number = M9_LIMITS.TARGET_IOU_TOLERANCE,
): { match: boolean; reason?: string } {
  if (!expectedTarget) return { match: true };

  const match = currentTargets.find(
    (t) => t.targetId === expectedTarget!.targetId && t.role === expectedTarget!.role,
  );

  if (!match) return { match: false, reason: "target disappeared from current snapshot" };

  const iou = computeIoU(expectedTarget.region, match.region);
  if (iou < iouTolerance) {
    return { match: false, reason: `target IoU (${iou.toFixed(2)}) below tolerance (${iouTolerance})` };
  }

  return { match: true };
}
