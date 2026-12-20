/**
 * M12.1 — Canonical serialization and content hashing.
 *
 * Deterministic key ordering, bounded depth and bounded output make every M12
 * content hash reproducible. Unsupported values (functions, symbols, bigint,
 * undefined, non-finite numbers, class instances, cycles) are rejected rather
 * than silently coerced, so a hash can never hide data the proposer supplied.
 */

import crypto from "crypto";
import { M12_LIMITS } from "./limits";
import { m12Fail, m12Ok } from "./types";
import type { M12Result } from "./types";

export class M12SerializationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "M12SerializationError";
  }
}

function isPlainObject(value: object): boolean {
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function serialize(value: unknown, depth: number, stack: WeakSet<object>): string {
  if (depth > M12_LIMITS.MAX_FIELD_DEPTH) {
    throw new M12SerializationError(
      `value exceeds maximum field depth ${M12_LIMITS.MAX_FIELD_DEPTH}`
    );
  }

  if (value === null) return "null";

  switch (typeof value) {
    case "string":
      return JSON.stringify(value);
    case "boolean":
      return value ? "true" : "false";
    case "number":
      if (!Number.isFinite(value)) {
        throw new M12SerializationError("non-finite numbers are not canonical");
      }
      return JSON.stringify(value);
    case "undefined":
      throw new M12SerializationError("undefined is not canonical");
    case "function":
      throw new M12SerializationError("functions are not canonical");
    case "symbol":
      throw new M12SerializationError("symbols are not canonical");
    case "bigint":
      throw new M12SerializationError("bigint values are not canonical");
    default:
      break;
  }

  if (Array.isArray(value)) {
    if (stack.has(value)) {
      throw new M12SerializationError("cyclic values are not canonical");
    }
    stack.add(value);
    const parts: string[] = [];
    for (const item of value) {
      parts.push(serialize(item, depth + 1, stack));
    }
    stack.delete(value);
    return `[${parts.join(",")}]`;
  }

  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    if (!isPlainObject(record)) {
      throw new M12SerializationError("only plain objects are canonical");
    }
    if (stack.has(record)) {
      throw new M12SerializationError("cyclic values are not canonical");
    }
    stack.add(record);
    const keys = Object.keys(record).sort();
    const parts: string[] = [];
    for (const key of keys) {
      const nested = record[key];
      // Optional contract fields are represented as absent, exactly like JSON.
      if (nested === undefined) continue;
      parts.push(`${JSON.stringify(key)}:${serialize(nested, depth + 1, stack)}`);
    }
    stack.delete(record);
    return `{${parts.join(",")}}`;
  }

  throw new M12SerializationError(`unsupported value type: ${typeof value}`);
}

/**
 * Strict canonical JSON with an explicit output bound. Used by durable
 * snapshots, whose legitimate size can exceed the per-contract hash bound.
 */
export function canonicalStringifyWithLimit(value: unknown, maxBytes: number): string {
  if (!Number.isFinite(maxBytes) || maxBytes <= 0) {
    throw new M12SerializationError("canonical output bound must be positive");
  }
  const serialized = serialize(value, 0, new WeakSet<object>());
  const bytes = Buffer.byteLength(serialized, "utf8");
  if (bytes > maxBytes) {
    throw new M12SerializationError(`canonical value exceeds ${maxBytes} bytes`);
  }
  return serialized;
}

/**
 * Strict canonical JSON. Throws `M12SerializationError` on unsupported input,
 * cycles, excessive depth or excessive output size.
 */
export function canonicalStringify(value: unknown): string {
  return canonicalStringifyWithLimit(value, M12_LIMITS.MAX_CANONICAL_BYTES);
}

/** Total, fail-closed variant of {@link canonicalStringify}. */
export function tryCanonicalStringify(value: unknown): M12Result<string> {
  try {
    return m12Ok(canonicalStringify(value));
  } catch (error) {
    return m12Fail(
      "VALIDATION_FAILED",
      error instanceof Error ? error.message : "canonical serialization failed"
    );
  }
}

/** SHA-256 of a UTF-8 string, lowercase hex. */
export function m12Hash(data: string): string {
  return crypto.createHash("sha256").update(data, "utf8").digest("hex");
}

/** Canonical content hash of a value. Throws on unsupported input. */
export function m12ContentHash(value: unknown): string {
  return m12Hash(canonicalStringify(value));
}

/** Total, fail-closed variant of {@link m12ContentHash}. */
export function tryM12ContentHash(value: unknown): M12Result<string> {
  try {
    return m12Ok(m12ContentHash(value));
  } catch (error) {
    return m12Fail(
      "VALIDATION_FAILED",
      error instanceof Error ? error.message : "content hashing failed"
    );
  }
}

/**
 * Hashes a plain object after removing the named top-level fields. Used to
 * verify content hashes without hashing the hash field itself.
 */
export function hashExcluding(
  value: Record<string, unknown>,
  excludedKeys: readonly string[]
): string {
  const copy: Record<string, unknown> = {};
  const excluded = new Set(excludedKeys);
  for (const key of Object.keys(value)) {
    if (!excluded.has(key)) copy[key] = value[key];
  }
  return m12ContentHash(copy);
}

/** Constant-time comparison of two hex digests. */
export function hashEquals(left: string, right: string): boolean {
  if (typeof left !== "string" || typeof right !== "string") return false;
  if (left.length !== right.length) return false;
  const leftBytes = Buffer.from(left, "utf8");
  const rightBytes = Buffer.from(right, "utf8");
  return crypto.timingSafeEqual(leftBytes, rightBytes);
}

/** True when `expectedHash` is the canonical hash of the object minus fields. */
export function verifyHashExcluding(
  value: Record<string, unknown>,
  expectedHash: string,
  excludedKeys: readonly string[]
): boolean {
  try {
    return hashEquals(hashExcluding(value, excludedKeys), expectedHash);
  } catch {
    return false;
  }
}
