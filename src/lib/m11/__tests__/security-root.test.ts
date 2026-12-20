import {
  M11_SECURITY_ROOT_FILES,
  M11_SECURITY_ROOT_PATHS,
  M11_SECURITY_ROOT_PREFIXES,
  findForbiddenToolPattern,
  isForbiddenToolId,
  isSecurityRootPath,
  isUngrantablePermissionAtom,
} from "@/lib/m11";

describe("M11 security root — protected paths", () => {
  it("protects every listed exact file", () => {
    for (const file of M11_SECURITY_ROOT_FILES) {
      expect(isSecurityRootPath(file)).toBe(true);
    }
  });

  it("protects security directories and their contents", () => {
    for (const prefix of M11_SECURITY_ROOT_PREFIXES) {
      expect(isSecurityRootPath(prefix.slice(0, -1))).toBe(true);
      expect(isSecurityRootPath(`${prefix}nested/file.ts`)).toBe(true);
    }
  });

  it("exposes the combined list", () => {
    expect(M11_SECURITY_ROOT_PATHS.length).toBe(
      M11_SECURITY_ROOT_PREFIXES.length + M11_SECURITY_ROOT_FILES.length
    );
  });

  it("does not flag ordinary source files", () => {
    expect(isSecurityRootPath("src/feature/hello.ts")).toBe(false);
    expect(isSecurityRootPath("src/lib/projects/descriptor.ts")).toBe(false);
    expect(isSecurityRootPath("src/lib/capabilities/registry.ts")).toBe(false);
  });

  it("protects the entire M11 enforcement surface", () => {
    expect(isSecurityRootPath("src/lib/m11/evaluation.ts")).toBe(true);
    expect(isSecurityRootPath("src/lib/m11/__tests__/fixtures.ts")).toBe(true);
  });

  it("protects the dependencies M11 gates rely on", () => {
    expect(isSecurityRootPath("src/lib/m10/types.ts")).toBe(true);
    expect(isSecurityRootPath("src/lib/m10/engine.ts")).toBe(true);
    expect(isSecurityRootPath("src/lib/m10/failure-detector.ts")).toBe(true);
    expect(isSecurityRootPath("src/lib/projects/checkpoints.ts")).toBe(true);
  });

  it("does not treat traversal as a security-root path", () => {
    expect(isSecurityRootPath("../security/policy.ts")).toBe(false);
    expect(isSecurityRootPath("/security/policy.ts")).toBe(false);
  });
});

describe("M11 security root — tool and permission checks", () => {
  it("rejects forbidden tool ids via M6 patterns", () => {
    expect(isForbiddenToolId("terminal.run")).toBe(true);
    expect(isForbiddenToolId("self-modify")).toBe(true);
    expect(isForbiddenToolId("deploy.prod")).toBe(true);
    expect(findForbiddenToolPattern("shell.exec")).toBeDefined();
    expect(isForbiddenToolId("tool.read")).toBe(false);
  });

  it("rejects ungrantable permission atoms", () => {
    expect(isUngrantablePermissionAtom("security:write")).toBe(true);
    expect(isUngrantablePermissionAtom("self:modify")).toBe(true);
    expect(isUngrantablePermissionAtom("memory:read")).toBe(false);
  });
});
