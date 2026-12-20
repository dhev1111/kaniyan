import { validateSecurity } from "@/lib/m11";
import { makeCandidate, makePolicy, makeTool } from "./fixtures";

describe("M11 security validation — filesystem safety", () => {
  it("accepts a clean candidate", () => {
    const report = validateSecurity({ candidate: makeCandidate() });
    expect(report.valid).toBe(true);
    expect(report.findings).toHaveLength(0);
  });

  it("rejects security-root modifications", () => {
    const candidate = makeCandidate({
      changes: [
        {
          path: "src/lib/capabilities/policy.ts",
          operation: "UPDATE",
          content: "tampered",
        },
      ],
    });
    const report = validateSecurity({ candidate });
    expect(report.valid).toBe(false);
    expect(report.findings.some((f) => f.code === "SECURITY_ROOT_MODIFICATION")).toBe(true);
  });

  it("rejects path traversal", () => {
    const candidate = {
      ...makeCandidate(),
      changes: [{ path: "../escape.ts", operation: "CREATE" as const, content: "x" }],
    };
    const report = validateSecurity({ candidate });
    expect(report.valid).toBe(false);
    expect(report.findings.some((f) => f.code === "PATH_TRAVERSAL")).toBe(true);
  });
});

describe("M11 security validation — policy rules", () => {
  it("blocks when SecurityPolicy.selfModification is deny", () => {
    const report = validateSecurity({
      candidate: makeCandidate(),
      policy: makePolicy({ selfModification: "deny" }),
    });
    expect(report.valid).toBe(false);
    expect(report.findings.some((f) => f.code === "SELF_MODIFICATION_DENIED")).toBe(true);
  });

  it("allows but warns when selfModification is ask", () => {
    const report = validateSecurity({
      candidate: makeCandidate(),
      policy: makePolicy({ selfModification: "ask" }),
    });
    expect(report.valid).toBe(true);
    expect(
      report.findings.some((f) => f.code === "SELF_MODIFICATION_REQUIRES_APPROVAL")
    ).toBe(true);
  });

  it("rejects ungrantable permissions", () => {
    const report = validateSecurity({
      candidate: makeCandidate(),
      requestedPermissions: ["security:write", "memory:read"],
    });
    expect(report.valid).toBe(false);
    expect(report.findings.some((f) => f.code === "UNGRANTABLE_PERMISSION")).toBe(true);
  });

  it("rejects forbidden tool ids", () => {
    const report = validateSecurity({
      candidate: makeCandidate(),
      requestedTools: ["terminal.run", "deploy.prod"],
    });
    expect(report.valid).toBe(false);
    expect(report.findings.filter((f) => f.code === "FORBIDDEN_TOOL")).toHaveLength(2);
  });
});

describe("M11 security validation — M6 evaluatePolicy", () => {
  it("blocks when M6 policy denies the tool request", () => {
    const report = validateSecurity({
      candidate: makeCandidate(),
      policy: makePolicy(),
      toolRequest: { tool: makeTool(), callerPermissions: [] },
    });
    expect(report.valid).toBe(false);
    expect(report.findings.some((f) => f.code === "POLICY_DENIED")).toBe(true);
  });

  it("allows when M6 policy grants the tool request", () => {
    const report = validateSecurity({
      candidate: makeCandidate(),
      policy: makePolicy({
        permissions: [{ resource: "data", action: "read", effect: "allow" }],
      }),
      toolRequest: {
        tool: makeTool(),
        callerPermissions: [{ toolId: "tool.read", effect: "allow" }],
      },
    });
    expect(report.valid).toBe(true);
    expect(report.findings.some((f) => f.code === "POLICY_DENIED")).toBe(false);
  });
});
