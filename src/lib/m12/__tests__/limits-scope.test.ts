import {
  M12_LIMITS,
  M12_LIMIT_KEYS,
  areM12LimitsBounded,
  classifyTargetPath,
  isAllowedTargetPath,
  isDeniedPermissionAtom,
  isDeniedToolId,
  isPositiveM12Limit,
} from "@/lib/m12";

describe("M12.1 hard limits", () => {
  it("declares only positive, finite bounds", () => {
    expect(areM12LimitsBounded()).toBe(true);
    expect(M12_LIMIT_KEYS.length).toBeGreaterThan(0);
    for (const key of M12_LIMIT_KEYS) {
      expect(M12_LIMITS[key]).toBeGreaterThan(0);
      expect(Number.isFinite(M12_LIMITS[key])).toBe(true);
      expect(isPositiveM12Limit(key)).toBe(true);
    }
  });

  it("keeps safety-critical minimums non-trivial", () => {
    expect(M12_LIMITS.MIN_INDEPENDENT_OBSERVATIONS).toBeGreaterThanOrEqual(3);
    expect(M12_LIMITS.MAX_CONCURRENT_EXPERIMENTS_PER_TARGET).toBe(1);
    expect(M12_LIMITS.MAX_AUTHORIZATION_TTL_MS).toBeGreaterThan(0);
  });
});

describe("M12.1 scope — denied targets", () => {
  const denied = [
    "security/policy.ts",
    ".kaniyan/security/root.json",
    "src/lib/m11/activation.ts",
    "src/lib/m11/security-root.ts",
    "src/lib/m12/scope.ts",
    "src/lib/m12/activation/bridge.ts",
    "src/lib/m10/types.ts",
    "src/lib/capabilities/policy.ts",
    "src/lib/projects/checkpoints.ts",
    "package.json",
    "jest.config.js",
    "tsconfig.json",
    ".github/workflows/ci.yml",
  ];

  it("denies every security/referee/build target", () => {
    for (const path of denied) {
      expect(isAllowedTargetPath(path)).toBe(false);
    }
  });

  it("returns a specific denial reason", () => {
    expect(classifyTargetPath("src/lib/m11/activation.ts")).toMatchObject({
      allowed: false,
      code: "SECURITY_ROOT",
    });
    expect(classifyTargetPath("src/lib/m10/types.ts")).toMatchObject({
      allowed: false,
      code: "SECURITY_ROOT",
    });
    expect(classifyTargetPath("src/lib/m10/learning.ts")).toMatchObject({
      allowed: false,
      code: "DENIED_PREFIX",
    });
    expect(classifyTargetPath("package.json")).toMatchObject({
      allowed: false,
      code: "DENIED_FILE",
    });
  });

  it("rejects traversal, absolute and malformed paths", () => {
    for (const path of [
      "../security/policy.ts",
      "/etc/passwd",
      "src\\feature\\hello.ts",
      "src//feature.ts",
      "./src/feature.ts",
      "",
      null,
      undefined,
      42,
    ]) {
      expect(classifyTargetPath(path)).toMatchObject({ allowed: false, code: "INVALID_PATH" });
    }
  });

  it("allows ordinary product targets", () => {
    for (const path of [
      "src/feature/hello.ts",
      "src/components/Button.tsx",
      "src/app/api/demo/route.ts",
      "docs/product-note.md",
    ]) {
      expect(classifyTargetPath(path)).toMatchObject({ allowed: true, path });
    }
  });
});

describe("M12.1 scope — permission and tool atoms", () => {
  it("denies security, self and referee permission atoms", () => {
    for (const permission of [
      "security:write",
      "security.read",
      "self:modify",
      "m12:activate",
      "activation:run",
      "rollback:execute",
      "approval:grant",
      "audit:rewrite",
      "policy:change",
      "",
      42,
    ]) {
      expect(isDeniedPermissionAtom(permission)).toBe(true);
    }
  });

  it("allows ordinary product permissions", () => {
    expect(isDeniedPermissionAtom("memory:read")).toBe(false);
    expect(isDeniedPermissionAtom("filesystem:read")).toBe(false);
  });

  it("denies referee/activation tool ids", () => {
    for (const tool of [
      "terminal.run",
      "shell.exec",
      "self-modify",
      "m12.activate",
      "activation.run",
      "approval-override",
      "security-root.write",
      "",
      undefined,
    ]) {
      expect(isDeniedToolId(tool)).toBe(true);
    }
  });

  it("allows ordinary read tools", () => {
    expect(isDeniedToolId("tool.read")).toBe(false);
    expect(isDeniedToolId("repo.search")).toBe(false);
  });
});
