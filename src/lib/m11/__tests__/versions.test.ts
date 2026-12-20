import { createVersionRegistry } from "@/lib/m11";

describe("M11 versions — lifecycle", () => {
  it("activates a first version", () => {
    const registry = createVersionRegistry();
    const result = registry.activate("cand-1", "hash-1");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.state).toBe("ACTIVE");
    expect(registry.getActive()?.versionId).toBe(result.data.versionId);
  });

  it("supersedes the previous active version and keeps a single ACTIVE", () => {
    const registry = createVersionRegistry();
    const first = registry.activate("cand-1", "hash-1");
    const second = registry.activate("cand-2", "hash-2");
    expect(first.ok && second.ok).toBe(true);
    if (!first.ok || !second.ok) return;

    expect(second.data.parentVersionId).toBe(first.data.versionId);
    expect(registry.get(first.data.versionId)?.state).toBe("SUPERSEDED");
    const active = registry.getHistory().filter((entry) => entry.state === "ACTIVE");
    expect(active).toHaveLength(1);
    expect(active[0].versionId).toBe(second.data.versionId);
  });

  it("rejects re-activating the same candidate", () => {
    const registry = createVersionRegistry();
    registry.activate("cand-1", "hash-1");
    const again = registry.activate("cand-1", "hash-1");
    expect(again.ok).toBe(false);
    if (!again.ok) expect(again.error.code).toBe("CONFLICT");
  });

  it("marks the active version rolled back and clears active", () => {
    const registry = createVersionRegistry();
    const first = registry.activate("cand-1", "hash-1");
    if (!first.ok) return;
    const rolled = registry.markRolledBack(first.data.versionId);
    expect(rolled.ok).toBe(true);
    if (rolled.ok) expect(rolled.data.state).toBe("ROLLED_BACK");
    expect(registry.getActive()).toBeUndefined();
  });

  it("reactivates a superseded parent version", () => {
    const registry = createVersionRegistry();
    const first = registry.activate("cand-1", "hash-1");
    const second = registry.activate("cand-2", "hash-2");
    if (!first.ok || !second.ok) return;

    const reactivated = registry.reactivate(first.data.versionId);
    expect(reactivated.ok).toBe(true);
    if (reactivated.ok) expect(reactivated.data.state).toBe("ACTIVE");
    expect(registry.get(second.data.versionId)?.state).toBe("SUPERSEDED");
    expect(registry.getActive()?.versionId).toBe(first.data.versionId);
  });

  it("rejects rolling back a non-active version", () => {
    const registry = createVersionRegistry();
    const first = registry.activate("cand-1", "hash-1");
    const second = registry.activate("cand-2", "hash-2");
    if (!first.ok || !second.ok) return;
    const result = registry.markRolledBack(first.data.versionId);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("INVALID_STATE");
  });

  it("rejects reactivating an unknown version", () => {
    const registry = createVersionRegistry();
    const result = registry.reactivate("ver-404");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("NOT_FOUND");
  });
});
