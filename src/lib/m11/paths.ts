/**
 * M11 — Repository-relative path validation.
 * Pure, deterministic; no filesystem access.
 */

export type PathValidation =
  | { ok: true; path: string }
  | { ok: false; reason: string };

const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

/**
 * Validates and normalizes a repository-relative path.
 * Rejects absolute paths, drive letters, backslashes, control characters,
 * empty segments and any "." / ".." traversal segment.
 */
export function normalizeRelativePath(raw: unknown): PathValidation {
  if (typeof raw !== "string") {
    return { ok: false, reason: "path must be a string" };
  }
  if (raw.length === 0) {
    return { ok: false, reason: "path must not be empty" };
  }
  if (CONTROL_CHARS.test(raw)) {
    return { ok: false, reason: "path must not contain control characters" };
  }
  if (raw.includes("\\")) {
    return { ok: false, reason: "path must use forward slashes" };
  }
  if (raw.startsWith("/")) {
    return { ok: false, reason: "path must be relative" };
  }
  if (/^[A-Za-z]:/.test(raw)) {
    return { ok: false, reason: "path must not contain a drive letter" };
  }

  const segments = raw.split("/");
  const normalized: string[] = [];
  for (const segment of segments) {
    if (segment === "" || segment === "." || segment === "..") {
      return { ok: false, reason: `path contains a forbidden segment "${segment}"` };
    }
    normalized.push(segment);
  }
  return { ok: true, path: normalized.join("/") };
}
