import { validateProjectPermissions, isProjectSelfAuthorization, checkCapabilityAvailable } from "@/lib/projects/permissions";
import { defaultPolicy } from "./fixtures";
import { createCapabilityRegistry } from "@/lib/capabilities/registry";

describe("M7 – capability integration", () => {
  it("validates project permissions", () => {
    const result = validateProjectPermissions(
      ["memory:read"],
      defaultPolicy,
      createCapabilityRegistry()
    );
    expect(result.valid).toBe(true);
  });

  it("rejects ungrantable permissions", () => {
    const result = validateProjectPermissions(
      ["security:root"],
      defaultPolicy,
      createCapabilityRegistry()
    );
    expect(result.valid).toBe(false);
  });

  it("rejects self-authorization", () => {
    const result = isProjectSelfAuthorization(["SECURITY-SENSITIVE", "DEPLOYMENT"]);
    expect(result.valid).toBe(false);
  });

  it("allows safe capabilities", () => {
    const result = isProjectSelfAuthorization(["memory:read", "fs:read"]);
    expect(result.valid).toBe(true);
  });

  it("returns false for non-existent capability", () => {
    const registry = createCapabilityRegistry();
    const result = checkCapabilityAvailable("nonexistent.cap", registry);
    expect(result).toBe(false);
  });
});
