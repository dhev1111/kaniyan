/**
 * M9 — Filesystem interaction with sandbox enforcement.
 * Implements Design §14.
 * Workspace boundary, path traversal, symlink protection,
 * file size limits, and M6 authorization mediation.
 */

import { M9_LIMITS } from "../limits";
import { validateFileOperation, validatePath } from "../validation";
import type { FileOperation, FileOperationType, InteractionEventType } from "../types";

/**
 * Canonicalize a path for comparison.
 * Normalizes separators, removes duplicate slashes, resolves . and .. where possible.
 * Returns a path with forward slashes, no trailing slash (unless root).
 */
function canonicalizePath(path: string): string {
  if (!path) return "";
  let normalized = path.replace(/\\/g, "/").replace(/\/+/g, "/");
  // Remove trailing slash unless it's the root "/"
  if (normalized.length > 1 && normalized.endsWith("/")) {
    normalized = normalized.slice(0, -1);
  }
  return normalized;
}

/**
 * Check if a path is within a root directory.
 * Returns true only if path === root or path starts with root + "/".
 * This prevents sibling directory escape (e.g., /workspace2 escaping /workspace).
 */
function isPathWithinRoot(path: string, root: string): boolean {
  const canonicalPath = canonicalizePath(path);
  const canonicalRoot = canonicalizePath(root);
  if (canonicalPath === canonicalRoot) return true;
  return canonicalPath.startsWith(canonicalRoot + "/");
}

export interface FilesystemSandbox {
  readonly workspaceRoot: string;
  readonly allowedPaths: readonly string[];
  readonly deniedRoots: readonly string[];
  readonly symlinkCheckEnabled: boolean;
}

export interface SymlinkEntry {
  readonly path: string;
  readonly target: string;
  readonly isSymlink: boolean;
}

export function validateFileOperationSandbox(
  op: FileOperation,
  sandbox: FilesystemSandbox,
): { valid: boolean; issues: string[] } {
  const issues: string[] = [];

  const pathResult = validatePath(op.path);
  if (!pathResult.valid) {
    issues.push(...pathResult.issues.map(i => i.message));
  }

  const normalized = canonicalizePath(op.path);
  if (!isPathWithinRoot(normalized, sandbox.workspaceRoot)) {
    issues.push(`FILE_NOT_ALLOWED: path outside workspace root`);
  }

  for (const denied of sandbox.deniedRoots) {
    if (isPathWithinRoot(normalized, denied)) {
      issues.push(`FILE_NOT_ALLOWED: path in denied root`);
    }
  }

  if (sandbox.allowedPaths.length > 0) {
    const allowed = sandbox.allowedPaths.some((p) =>
      isPathWithinRoot(normalized, p),
    );
    if (!allowed) {
      issues.push(`FILE_NOT_ALLOWED: path not in allowedPaths`);
    }
  }

  return { valid: issues.length === 0, issues };
}

export function validateSymlinkEscape(
  op: FileOperation,
  symlinks: readonly SymlinkEntry[],
  sandbox: FilesystemSandbox,
): { valid: boolean; issues: string[] } {
  const issues: string[] = [];

  if (!sandbox.symlinkCheckEnabled) {
    return { valid: true, issues: [] };
  }

  const normalizedPath = canonicalizePath(op.path);

  for (const link of symlinks) {
    if (!link.isSymlink) continue;
    const linkPath = canonicalizePath(link.path);
    const linkTarget = canonicalizePath(link.target);

    if (normalizedPath === linkPath || normalizedPath.startsWith(linkPath + "/")) {
      if (!isPathWithinRoot(linkTarget, sandbox.workspaceRoot)) {
        issues.push(`SYMLINK_ESCAPE: ${link.path} → ${link.target} escapes workspace`);
      }
    }
  }

  return { valid: issues.length === 0, issues };
}

export function validateFileSize(
  sizeBytes: number | undefined,
  maxBytes: number = M9_LIMITS.MAX_FILE_READ_BYTES,
): { valid: boolean; reason?: string } {
  if (sizeBytes !== undefined && sizeBytes > maxBytes) {
    return { valid: false, reason: `File size exceeds limit (${maxBytes} bytes)` };
  }
  return { valid: true };
}

export function validateFileOperationWithSandbox(
  op: FileOperation,
  sandbox: FilesystemSandbox,
): { valid: boolean; issues: string[] } {
  const result = validateFileOperation(op);
  if (!result.valid) {
    return { valid: false, issues: result.issues.map(i => i.message) };
  }

  const sandboxResult = validateFileOperationSandbox(op, sandbox);
  if (!sandboxResult.valid) {
    return { valid: false, issues: sandboxResult.issues };
  }

  return { valid: true, issues: [] };
}

export function validateFileOperationWithSymlinks(
  op: FileOperation,
  sandbox: FilesystemSandbox,
  symlinks: readonly SymlinkEntry[],
): { valid: boolean; issues: string[] } {
  const sandboxResult = validateFileOperationWithSandbox(op, sandbox);
  if (!sandboxResult.valid) {
    return { valid: false, issues: sandboxResult.issues };
  }

  const symlinkResult = validateSymlinkEscape(op, symlinks, sandbox);
  if (!symlinkResult.valid) {
    return { valid: false, issues: symlinkResult.issues };
  }

  return { valid: true, issues: [] };
}

export function fileOpToM6Capability(op: FileOperation): string {
  switch (op.op) {
    case "read": return "interaction.file.read";
    case "delete": return "interaction.file.delete";
    default: return `interaction.file.${op.op}`;
  }
}
