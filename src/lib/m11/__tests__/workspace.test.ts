import {
  applyChangeToFiles,
  applyChanges,
  computeWorkspaceHash,
  createIsolatedWorkspace,
  createPermitAuthority,
  createRepositoryStore,
  createSnapshot,
} from "@/lib/m11";

describe("M11 workspace — change application", () => {
  it("creates, updates and deletes files", () => {
    const created = applyChanges({}, [
      { path: "a.ts", operation: "CREATE", content: "1" },
    ]);
    expect(created.ok).toBe(true);
    if (!created.ok) return;

    const updated = applyChanges(created.data, [
      { path: "a.ts", operation: "UPDATE", content: "2" },
    ]);
    expect(updated.ok).toBe(true);
    if (!updated.ok) return;
    expect(updated.data["a.ts"]).toBe("2");

    const deleted = applyChanges(updated.data, [{ path: "a.ts", operation: "DELETE" }]);
    expect(deleted.ok).toBe(true);
    if (!deleted.ok) return;
    expect(deleted.data["a.ts"]).toBeUndefined();
  });

  it("rejects CREATE of an existing file and UPDATE of a missing file", () => {
    expect(
      applyChanges({ "a.ts": "1" }, [{ path: "a.ts", operation: "CREATE", content: "2" }]).ok
    ).toBe(false);
    expect(
      applyChanges({}, [{ path: "a.ts", operation: "UPDATE", content: "2" }]).ok
    ).toBe(false);
    expect(
      applyChanges({}, [{ path: "a.ts", operation: "DELETE" }]).ok
    ).toBe(false);
  });

  it("rejects duplicate paths", () => {
    const result = applyChanges({}, [
      { path: "a.ts", operation: "CREATE", content: "1" },
      { path: "a.ts", operation: "UPDATE", content: "2" },
    ]);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("CONFLICT");
  });

  it("rejects path traversal and absolute paths", () => {
    for (const path of ["../escape.ts", "/abs.ts", "a/../../b.ts", "C:/x.ts", "a\\b.ts"]) {
      const result = applyChanges({}, [{ path, operation: "CREATE", content: "x" }]);
      expect(result.ok).toBe(false);
    }
  });

  it("rejects structural errors", () => {
    expect(applyChangeToFiles({}, { path: "a.ts", operation: "CREATE" }).ok).toBe(false);
    expect(
      applyChangeToFiles({}, { path: "a.ts", operation: "DELETE", content: "x" }).ok
    ).toBe(false);
  });

  it("enforces the change-count limit", () => {
    const changes = Array.from({ length: 51 }, (_, i) => ({
      path: `f${i}.ts`,
      operation: "CREATE" as const,
      content: "x",
    }));
    const result = applyChanges({}, changes);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("LIMIT_EXCEEDED");
  });

  it("enforces the byte limit", () => {
    const result = applyChanges({}, [
      { path: "big.ts", operation: "CREATE", content: "x".repeat(200_001) },
    ]);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("LIMIT_EXCEEDED");
  });
});

describe("M11 workspace — hashing and isolation", () => {
  it("hashes deterministically regardless of key order", () => {
    expect(computeWorkspaceHash({ a: "1", b: "2" })).toBe(
      computeWorkspaceHash({ b: "2", a: "1" })
    );
  });

  it("isolated workspace never mutates the base snapshot", () => {
    const base = createSnapshot({ "a.ts": "1" });
    const workspace = createIsolatedWorkspace(base);
    const applied = workspace.apply([
      { path: "a.ts", operation: "UPDATE", content: "2" },
      { path: "b.ts", operation: "CREATE", content: "3" },
    ]);
    expect(applied.ok).toBe(true);
    expect(base.files["a.ts"]).toBe("1");
    expect(base.files["b.ts"]).toBeUndefined();
    expect(workspace.read("a.ts")).toBe("2");
    expect(workspace.diff()).toHaveLength(2);
    expect(workspace.hash()).toBe(computeWorkspaceHash({ "a.ts": "2", "b.ts": "3" }));
  });
});

describe("M11 workspace — permit-gated live store", () => {
  it("rejects mutations without a valid permit", () => {
    const authority = createPermitAuthority();
    const store = createRepositoryStore({}, authority);
    const noPermit = store.apply(
      [{ path: "a.ts", operation: "CREATE", content: "1" }],
      undefined
    );
    expect(noPermit.ok).toBe(false);
    if (!noPermit.ok) expect(noPermit.error.code).toBe("UNAUTHORIZED");
    expect(store.has("a.ts")).toBe(false);
  });

  it("rejects a forged permit object", () => {
    const authority = createPermitAuthority();
    const store = createRepositoryStore({}, authority);
    const forged = {
      kind: "M11_MUTATION_PERMIT",
      operation: "ACTIVATE",
      issuedAt: new Date().toISOString(),
      token: Symbol("forged"),
    };
    const result = store.apply(
      [{ path: "a.ts", operation: "CREATE", content: "1" }],
      forged
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("UNAUTHORIZED");
  });

  it("applies with an ACTIVATE permit and restores with a ROLLBACK permit", () => {
    const authority = createPermitAuthority();
    const store = createRepositoryStore({ "a.ts": "1" }, authority);
    const pre = store.snapshot();

    const applied = store.apply(
      [{ path: "a.ts", operation: "UPDATE", content: "2" }],
      authority.issue("ACTIVATE")
    );
    expect(applied.ok).toBe(true);
    expect(store.read("a.ts")).toBe("2");

    const restored = store.replaceAll(pre.files, authority.issue("ROLLBACK"));
    expect(restored.ok).toBe(true);
    expect(store.hash()).toBe(pre.hash);
  });

  it("rejects a permit with the wrong operation", () => {
    const authority = createPermitAuthority();
    const store = createRepositoryStore({}, authority);
    const result = store.replaceAll({}, authority.issue("ACTIVATE"));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("UNAUTHORIZED");
  });
});
