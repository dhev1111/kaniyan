import {
  M12SerializationError,
  M12_LIMITS,
  canonicalStringify,
  hashEquals,
  hashExcluding,
  m12ContentHash,
  m12Hash,
  tryCanonicalStringify,
  tryM12ContentHash,
  verifyHashExcluding,
} from "@/lib/m12";

describe("M12.1 canonical serialization", () => {
  it("is key-order independent and deterministic", () => {
    const left = { b: 2, a: 1, nested: { z: true, y: null } };
    const right = { nested: { y: null, z: true }, a: 1, b: 2 };
    expect(canonicalStringify(left)).toBe(canonicalStringify(right));
    expect(m12ContentHash(left)).toBe(m12ContentHash(right));
    expect(m12ContentHash(left)).toHaveLength(64);
    expect(m12ContentHash(left)).toMatch(/^[a-f0-9]{64}$/);
  });

  it("treats absent and undefined optional properties identically", () => {
    expect(canonicalStringify({ a: 1, optional: undefined })).toBe(canonicalStringify({ a: 1 }));
  });

  it("preserves array order but sorts object keys", () => {
    expect(canonicalStringify([1, 2, 3])).not.toBe(canonicalStringify([3, 2, 1]));
    expect(canonicalStringify({ z: 1, a: 2 })).toBe('{"a":2,"z":1}');
  });

  it("rejects unsupported or unsafe values", () => {
    expect(() => canonicalStringify(undefined)).toThrow(M12SerializationError);
    expect(() => canonicalStringify(() => undefined)).toThrow(M12SerializationError);
    expect(() => canonicalStringify(Symbol("x"))).toThrow(M12SerializationError);
    expect(() => canonicalStringify(BigInt(1))).toThrow(M12SerializationError);
    expect(() => canonicalStringify(Number.NaN)).toThrow(M12SerializationError);
    expect(() => canonicalStringify(Number.POSITIVE_INFINITY)).toThrow(M12SerializationError);
    expect(() => canonicalStringify(new Date())).toThrow(M12SerializationError);
    expect(() => canonicalStringify(new Map())).toThrow(M12SerializationError);
    expect(() => canonicalStringify([1, undefined])).toThrow(M12SerializationError);
  });

  it("rejects cyclic and excessively deep values", () => {
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(() => canonicalStringify(cyclic)).toThrow(/cyclic/);

    let deep: Record<string, unknown> = { leaf: true };
    for (let i = 0; i < M12_LIMITS.MAX_FIELD_DEPTH + 1; i++) {
      deep = { nested: deep };
    }
    expect(() => canonicalStringify(deep)).toThrow(/depth/);
  });

  it("rejects output larger than the canonical byte bound", () => {
    const oversized = "x".repeat(M12_LIMITS.MAX_CANONICAL_BYTES + 1);
    expect(() => canonicalStringify(oversized)).toThrow(/exceeds/);
  });

  it("offers total fail-closed variants", () => {
    expect(tryCanonicalStringify({ a: 1 })).toEqual({ ok: true, data: '{"a":1}' });
    const failed = tryCanonicalStringify(() => undefined);
    expect(failed.ok).toBe(false);
    if (!failed.ok) expect(failed.error.code).toBe("VALIDATION_FAILED");

    expect(tryM12ContentHash({ a: 1 }).ok).toBe(true);
    expect(tryM12ContentHash(undefined).ok).toBe(false);
  });

  it("hashes and verifies content while excluding the hash field", () => {
    const record = { subject: "prop-1", value: 1, contentHash: "" };
    record.contentHash = hashExcluding(record, ["contentHash"]);
    expect(verifyHashExcluding(record, record.contentHash, ["contentHash"])).toBe(true);

    record.value = 2;
    expect(verifyHashExcluding(record, record.contentHash, ["contentHash"])).toBe(false);
  });

  it("compares hashes without leaking length-equality shortcuts", () => {
    const digest = m12Hash("payload");
    expect(hashEquals(digest, digest)).toBe(true);
    expect(hashEquals(digest, m12Hash("other"))).toBe(false);
    expect(hashEquals(digest, digest.slice(0, -1))).toBe(false);
    expect(hashEquals(digest, 123 as unknown as string)).toBe(false);
  });
});
