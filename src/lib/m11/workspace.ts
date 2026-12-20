/**
 * M11 — Isolated modification environment and permit-gated live store.
 *
 * All candidate changes are applied to an in-memory clone. The live repository
 * store can only be mutated through a runtime-verified `MutationPermit` issued
 * by a `PermitAuthority`. There are no filesystem writes anywhere in M11.
 */

import {
  FileChange,
  M11_LIMITS,
  M11Result,
  WorkspaceSnapshot,
  canonicalStringify,
  m11Fail,
  m11Hash,
  m11Ok,
} from "./types";
import { normalizeRelativePath } from "./paths";

export type FilesMap = Record<string, string>;

// ============================================================================
// Hashing
// ============================================================================

export function computeWorkspaceHash(files: Readonly<Record<string, string>>): string {
  return m11Hash(canonicalStringify(files));
}

export function createSnapshot(files: Readonly<Record<string, string>>): WorkspaceSnapshot {
  const copy: FilesMap = { ...files };
  return { files: copy, hash: computeWorkspaceHash(copy) };
}

/**
 * Deterministic fingerprint of a change set, used to bind a mutation permit to
 * the exact payload it authorizes. Paths are normalized so an equivalent but
 * re-spelled path cannot buy a different fingerprint.
 */
export function computeChangesFingerprint(changes: readonly FileChange[]): string {
  const normalized = [...changes]
    .map((change) => {
      const path = normalizeRelativePath(change?.path);
      return {
        path: path.ok ? path.path : String(change?.path ?? ""),
        operation: change?.operation,
        content: change?.content,
      };
    })
    .sort((a, b) => a.path.localeCompare(b.path));
  return m11Hash(canonicalStringify(normalized));
}

/** Deterministic fingerprint of a complete files map (a rollback payload). */
export function computeFilesFingerprint(files: Readonly<Record<string, string>>): string {
  return computeWorkspaceHash(files);
}

function byteLength(value: string): number {
  return Buffer.byteLength(value, "utf8");
}

// ============================================================================
// Change application (pure)
// ============================================================================

/** Returns an error string when the change is structurally invalid. */
export function validateChange(change: FileChange): string | undefined {
  if (change === null || typeof change !== "object") return "change must be an object";
  const pathResult = normalizeRelativePath(change.path);
  if (!pathResult.ok) return pathResult.reason;
  switch (change.operation) {
    case "CREATE":
    case "UPDATE":
      if (typeof change.content !== "string") return "content is required for CREATE/UPDATE";
      return undefined;
    case "DELETE":
      if (change.content !== undefined) return "content must be omitted for DELETE";
      return undefined;
    default:
      return `unknown operation: ${String(change.operation)}`;
  }
}

/** Applies a single change to a files map, returning a new map. */
export function applyChangeToFiles(
  files: Readonly<Record<string, string>>,
  change: FileChange
): M11Result<FilesMap> {
  const invalid = validateChange(change);
  if (invalid !== undefined) return m11Fail("VALIDATION_FAILED", invalid);

  const normalized = normalizeRelativePath(change.path);
  if (!normalized.ok) return m11Fail("VALIDATION_FAILED", normalized.reason);
  const path = normalized.path;

  const next: FilesMap = { ...files };
  const exists = Object.prototype.hasOwnProperty.call(files, path);

  switch (change.operation) {
    case "CREATE":
      if (exists) return m11Fail("CONFLICT", `file already exists: ${path}`);
      next[path] = change.content as string;
      break;
    case "UPDATE":
      if (!exists) return m11Fail("NOT_FOUND", `file does not exist: ${path}`);
      next[path] = change.content as string;
      break;
    case "DELETE":
      if (!exists) return m11Fail("NOT_FOUND", `file does not exist: ${path}`);
      delete next[path];
      break;
  }
  return m11Ok(next);
}

/**
 * Applies an ordered set of changes with change-count, byte, duplicate-path
 * and structural validation. Never mutates the input.
 */
export function applyChanges(
  files: Readonly<Record<string, string>>,
  changes: readonly FileChange[]
): M11Result<FilesMap> {
  if (!Array.isArray(changes)) {
    return m11Fail("VALIDATION_FAILED", "changes must be an array");
  }
  if (changes.length > M11_LIMITS.MAX_CHANGES_PER_CANDIDATE) {
    return m11Fail(
      "LIMIT_EXCEEDED",
      `candidate exceeds ${M11_LIMITS.MAX_CHANGES_PER_CANDIDATE} changes`
    );
  }

  let current: FilesMap = { ...files };
  const seen = new Set<string>();
  let totalBytes = 0;

  for (const change of changes) {
    const normalized = normalizeRelativePath(change?.path);
    if (!normalized.ok) {
      return m11Fail("VALIDATION_FAILED", normalized.reason);
    }
    if (seen.has(normalized.path)) {
      return m11Fail("CONFLICT", `duplicate change for path: ${normalized.path}`);
    }
    seen.add(normalized.path);

    if (typeof change.content === "string") {
      totalBytes += byteLength(change.content);
      if (totalBytes > M11_LIMITS.MAX_CHANGE_BYTES) {
        return m11Fail(
          "LIMIT_EXCEEDED",
          `candidate content exceeds ${M11_LIMITS.MAX_CHANGE_BYTES} bytes`
        );
      }
    }

    const applied = applyChangeToFiles(current, change);
    if (!applied.ok) return applied;
    current = applied.data;
  }

  return m11Ok(current);
}

// ============================================================================
// Mutation permits
// ============================================================================

const PERMIT_KIND = "M11_MUTATION_PERMIT" as const;

export type MutationOperation = "ACTIVATE" | "ROLLBACK";

/**
 * A capability object authorizing a live-store mutation. The `token` is a
 * private symbol only a matching `PermitAuthority` can verify, so a forged
 * plain object cannot mutate the live store. A non-empty `fingerprint` binds
 * the permit to the exact payload it authorizes.
 */
export interface MutationPermit {
  readonly kind: typeof PERMIT_KIND;
  readonly operation: MutationOperation;
  readonly issuedAt: string;
  readonly fingerprint: string;
  readonly token: symbol;
}

export interface PermitAuthority {
  issue(operation: MutationOperation, fingerprint?: string): MutationPermit;
  verify(permit: unknown, operation: MutationOperation, fingerprint?: string): boolean;
}

export function createPermitAuthority(): PermitAuthority {
  const token = Symbol("m11.mutation.permit");
  const consumed = new WeakSet<object>();
  return {
    issue(operation: MutationOperation, fingerprint = ""): MutationPermit {
      return {
        kind: PERMIT_KIND,
        operation,
        issuedAt: new Date().toISOString(),
        fingerprint,
        token,
      };
    },
    verify(permit: unknown, operation: MutationOperation, fingerprint?: string): boolean {
      if (permit === null || typeof permit !== "object") return false;
      const object = permit as object;
      if (consumed.has(object)) return false;
      const candidate = permit as Partial<MutationPermit>;
      if (
        candidate.kind !== PERMIT_KIND ||
        candidate.operation !== operation ||
        candidate.token !== token
      ) {
        return false;
      }
      if (typeof candidate.fingerprint === "string" && candidate.fingerprint !== "") {
        if (fingerprint === undefined || candidate.fingerprint !== fingerprint) {
          return false;
        }
      }
      consumed.add(object);
      return true;
    },
  };
}

// ============================================================================
// Live repository store
// ============================================================================

export interface RepositoryStore {
  snapshot(): WorkspaceSnapshot;
  hash(): string;
  getFiles(): FilesMap;
  read(path: string): string | undefined;
  has(path: string): boolean;
  apply(changes: readonly FileChange[], permit: unknown): M11Result<WorkspaceSnapshot>;
  replaceAll(files: Readonly<Record<string, string>>, permit: unknown): M11Result<WorkspaceSnapshot>;
}

export function createRepositoryStore(
  initialFiles: Readonly<Record<string, string>>,
  authority: PermitAuthority
): RepositoryStore {
  let files: FilesMap = { ...initialFiles };

  function snapshot(): WorkspaceSnapshot {
    return createSnapshot(files);
  }

  return {
    snapshot,
    hash(): string {
      return computeWorkspaceHash(files);
    },
    getFiles(): FilesMap {
      return { ...files };
    },
    read(path: string): string | undefined {
      const normalized = normalizeRelativePath(path);
      if (!normalized.ok) return undefined;
      return files[normalized.path];
    },
    has(path: string): boolean {
      const normalized = normalizeRelativePath(path);
      if (!normalized.ok) return false;
      return Object.prototype.hasOwnProperty.call(files, normalized.path);
    },
    apply(changes: readonly FileChange[], permit: unknown): M11Result<WorkspaceSnapshot> {
      if (!Array.isArray(changes)) {
        return m11Fail("VALIDATION_FAILED", "changes must be an array");
      }
      const fingerprint = computeChangesFingerprint(changes);
      if (!authority.verify(permit, "ACTIVATE", fingerprint)) {
        return m11Fail(
          "UNAUTHORIZED",
          "live store mutation requires a valid single-use ACTIVATE permit bound to these changes"
        );
      }
      const applied = applyChanges(files, changes);
      if (!applied.ok) return applied;
      files = applied.data;
      return m11Ok(snapshot());
    },
    replaceAll(
      nextFiles: Readonly<Record<string, string>>,
      permit: unknown
    ): M11Result<WorkspaceSnapshot> {
      if (nextFiles === null || typeof nextFiles !== "object") {
        return m11Fail("VALIDATION_FAILED", "nextFiles must be an object");
      }
      const fingerprint = computeFilesFingerprint(nextFiles);
      if (!authority.verify(permit, "ROLLBACK", fingerprint)) {
        return m11Fail(
          "UNAUTHORIZED",
          "live store restore requires a valid single-use ROLLBACK permit bound to the restore payload"
        );
      }
      const next: FilesMap = {};
      for (const [path, content] of Object.entries(nextFiles)) {
        const normalized = normalizeRelativePath(path);
        if (!normalized.ok) {
          return m11Fail("VALIDATION_FAILED", normalized.reason);
        }
        if (typeof content !== "string") {
          return m11Fail("VALIDATION_FAILED", `content for ${path} must be a string`);
        }
        next[normalized.path] = content;
      }
      files = next;
      return m11Ok(snapshot());
    },
  };
}

// ============================================================================
// Isolated workspace
// ============================================================================

export interface IsolatedWorkspace {
  baseHash(): string;
  snapshot(): WorkspaceSnapshot;
  hash(): string;
  getFiles(): FilesMap;
  read(path: string): string | undefined;
  has(path: string): boolean;
  apply(changes: readonly FileChange[]): M11Result<WorkspaceSnapshot>;
  diff(): readonly FileChange[];
}

export function createIsolatedWorkspace(base: WorkspaceSnapshot): IsolatedWorkspace {
  let files: FilesMap = { ...base.files };
  const applied: FileChange[] = [];

  return {
    baseHash(): string {
      return base.hash;
    },
    snapshot(): WorkspaceSnapshot {
      return createSnapshot(files);
    },
    hash(): string {
      return computeWorkspaceHash(files);
    },
    getFiles(): FilesMap {
      return { ...files };
    },
    read(path: string): string | undefined {
      const normalized = normalizeRelativePath(path);
      if (!normalized.ok) return undefined;
      return files[normalized.path];
    },
    has(path: string): boolean {
      const normalized = normalizeRelativePath(path);
      if (!normalized.ok) return false;
      return Object.prototype.hasOwnProperty.call(files, normalized.path);
    },
    apply(changes: readonly FileChange[]): M11Result<WorkspaceSnapshot> {
      const result = applyChanges(files, changes);
      if (!result.ok) return result;
      files = result.data;
      applied.push(...changes.map((change) => ({ ...change })));
      return m11Ok(createSnapshot(files));
    },
    diff(): readonly FileChange[] {
      return applied.map((change) => ({ ...change }));
    },
  };
}
