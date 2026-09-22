/**
 * M6 – Execution pipeline tests: authorized runs, refusals, bounds,
 * offline posture, approval suspend/resume, MCP trust, adversarial cases.
 */

import { executeTool, resumeExecution } from "@/lib/capabilities/execution";
import type { ExecutionDeps } from "@/lib/capabilities/execution";
import { createCapabilityRegistry } from "@/lib/capabilities/registry";
import { createApprovalStore } from "@/lib/capabilities/approvals";
import { createAuditLog } from "@/lib/capabilities/audit";
import { registerMcpTool } from "@/lib/capabilities/mcp/adapter";
import { MockMcpAdapter, mockEchoDescription } from "@/lib/capabilities/mcp/mock";
import type { ExecutionRequest, ToolDefinition, ToolHandler } from "@/lib/capabilities/types";
import type { ToolPermission } from "@/lib/control-plane/types";
import { baseTool, baseMcpServer, allowPolicy, STAMP } from "./fixtures";

const NOW = "2026-09-15T12:00:00.000Z";
const GRANT: ToolPermission[] = [{ toolId: "test.echo", effect: "allow" }];

function echoHandler(input: unknown): Promise<unknown> {
  const args = input as Record<string, unknown>;
  return Promise.resolve({ text: args.text });
}

function setup(
  tool: ToolDefinition = baseTool(),
  opts: {
    handler?: ToolHandler;
    online?: boolean;
    now?: string;
  } = {}
) {
  const registry = createCapabilityRegistry();
  registry.registerTool(tool);
  registry.registerToolImplementation({
    toolId: tool.id,
    handler: opts.handler ?? echoHandler,
  });
  const approvals = createApprovalStore();
  const audit = createAuditLog();
  const deps: ExecutionDeps = {
    registry,
    approvals,
    audit,
    policy: allowPolicy(),
    online: opts.online ?? true,
    now: opts.now ?? NOW,
  };
  return { registry, approvals, audit, deps };
}

function req(
  input: unknown,
  callerPermissions: ToolPermission[] = GRANT,
  caller = "agent-a",
  operationId = "op-1"
): ExecutionRequest {
  return { toolId: "test.echo", input, context: { operationId, caller, callerPermissions } };
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe("M6 – authorized execution", () => {
  it("executes and audits success", async () => {
    const { audit, deps } = setup();
    const result = await executeTool(req({ text: "hello" }), deps);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data).toEqual({ text: "hello" });
    expect(audit.count()).toBe(1);
    const entries = audit.list();
    expect(entries[0].status).toBe("success");
    expect(entries[0].capabilityId).toBe("test.echo");
  });

  it("rejects unknown tools", async () => {
    const { audit, deps } = setup();
    const result = await executeTool({ ...req({ text: "hi" }), toolId: "nope.missing" }, deps);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("UNKNOWN_CAPABILITY");
    expect(audit.list()[0].errorCode).toBe("UNKNOWN_CAPABILITY");
  });

  it("rejects wildcard tool ids as invalid requests", async () => {
    const { deps } = setup();
    const result = await executeTool({ ...req({}), toolId: "*" }, deps);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("INVALID_REQUEST");
  });

  it("refuses disabled tools", async () => {
    const { deps, registry } = setup();
    registry.setToolEnabled("test.echo", 1, false);
    const result = await executeTool(req({ text: "hi" }), deps);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("DISABLED_CAPABILITY");
  });

  it("denies callers without a grant (no escalation)", async () => {
    const { deps } = setup();
    const result = await executeTool(req({ text: "hi" }, []), deps);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("PERMISSION_DENIED");
  });

  it("denies ungrantable permission requests", async () => {
    const tool = baseTool({ id: "evil.tool", permissions: ["security:read"] });
    const { deps, registry } = setup(tool);
    registry.registerToolImplementation({ toolId: "evil.tool", handler: echoHandler });
    const grant: ToolPermission[] = [{ toolId: "evil.tool", effect: "allow" }];
    const result = await executeTool(
      { toolId: "evil.tool", input: { text: "hi" }, context: { operationId: "op-1", caller: "agent-a", callerPermissions: grant } },
      deps
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("PERMISSION_DENIED");
  });

  it("fails missing implementations deterministically", async () => {
    const registry = createCapabilityRegistry();
    registry.registerTool(baseTool({ id: "no.impl" }));
    const deps: ExecutionDeps = {
      registry,
      approvals: createApprovalStore(),
      audit: createAuditLog(),
      policy: allowPolicy(),
      online: true,
      now: NOW,
    };
    const result = await executeTool(
      { toolId: "no.impl", input: { text: "hi" }, context: { operationId: "op-1", caller: "a", callerPermissions: [{ toolId: "no.impl", effect: "allow" }] } },
      deps
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("EXECUTION_FAILED");
  });
});

describe("M6 – forbidden execution", () => {
  it("refuses forbidden ids before lookup", async () => {
    const { deps } = setup();
    for (const id of ["terminal.exec", "shell.run", "deploy.prod", "eval.code"]) {
      const result = await executeTool({ ...req({}), toolId: id }, deps);
      expect(result.ok).toBe(false);
      if (result.ok) continue;
      expect(result.error.code).toBe("FORBIDDEN_CAPABILITY");
    }
  });

  it("refuses registered tools with forbidden ids", async () => {
    const tool = baseTool({ id: "terminal.exec" });
    const { deps, registry } = setup(tool);
    registry.registerToolImplementation({ toolId: "terminal.exec", handler: echoHandler });
    const result = await executeTool(
      { toolId: "terminal.exec", input: {}, context: { operationId: "op-1", caller: "a", callerPermissions: [{ toolId: "terminal.exec", effect: "allow" }] } },
      deps
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("FORBIDDEN_CAPABILITY");
  });
});

describe("M6 – bounds", () => {
  it("rejects schema-violating input", async () => {
    const { deps } = setup();
    const result = await executeTool(req({}), deps);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("SCHEMA_VALIDATION_FAILED");
  });

  it("rejects oversized input", async () => {
    const { deps } = setup();
    const result = await executeTool(req({ text: "x".repeat(200001) }), deps);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("LIMIT_EXCEEDED");
  });

  it("rejects oversized output", async () => {
    const tool = baseTool({
      outputSchema: {
        fields: [{ name: "text", type: "string", required: true, maxChars: 5000 }],
      },
      constraints: { ...baseTool().constraints, maxResultChars: 50 },
    });
    const { deps } = setup(tool, {
      handler: async () => ({ text: "x".repeat(100) }),
    });
    const result = await executeTool(req({ text: "hi" }), deps);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("OUTPUT_TOO_LARGE");
  });

  it("rejects malformed output", async () => {
    const { deps } = setup(undefined, { handler: async () => ({ wrong: 1 }) });
    const result = await executeTool(req({ text: "hi" }), deps);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("RESULT_VALIDATION_FAILED");
  });

  it("enforces timeouts and cannot be bypassed by slow handlers", async () => {
    const tool = baseTool({
      constraints: { ...baseTool().constraints, timeoutMs: 20 },
    });
    const { audit, deps } = setup(tool, {
      handler: async () => {
        await sleep(500);
        return { text: "late" };
      },
    });
    const result = await executeTool(req({ text: "hi" }), deps);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("TIMEOUT");
    expect(audit.list()[0].errorCode).toBe("TIMEOUT");
  });

  it("maps handler failures to EXECUTION_FAILED", async () => {
    const { deps } = setup(undefined, {
      handler: async () => {
        throw new Error("handler blew up");
      },
    });
    const result = await executeTool(req({ text: "hi" }), deps);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("EXECUTION_FAILED");
    expect(result.error.message).toContain("handler blew up");
  });
});

describe("M6 – offline posture", () => {
  it("fails closed for online-only tools when offline", async () => {
    const tool = baseTool({ onlineRequired: true });
    const { deps } = setup(tool, { online: false });
    const result = await executeTool(req({ text: "hi" }), deps);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("OFFLINE_REQUIRED");
  });

  it("runs online-only tools when online", async () => {
    const tool = baseTool({ onlineRequired: true });
    const { deps } = setup(tool, { online: true });
    expect((await executeTool(req({ text: "hi" }), deps)).ok).toBe(true);
  });
});

describe("M6 – approval suspend/resume", () => {
  function highRiskSetup() {
    return setup(baseTool({ risk: "high" }));
  }

  it("suspends with a ticket for approval-required tools", async () => {
    const { approvals, audit, deps } = highRiskSetup();
    const result = await executeTool(req({ text: "hi" }), deps);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("APPROVAL_REQUIRED");
    expect(typeof result.error.ticketId).toBe("string");
    expect(approvals.count()).toBe(1);
    expect(audit.list()[0].status).toBe("suspended");
  });

  it("resumes after external approval and consumes the ticket", async () => {
    const { approvals, deps } = highRiskSetup();
    const suspended = await executeTool(req({ text: "hi" }), deps);
    expect(suspended.ok).toBe(false);
    if (suspended.ok) throw new Error("expected suspension");
    const ticketId = suspended.error.ticketId;
    expect(typeof ticketId).toBe("string");
    if (typeof ticketId !== "string") throw new Error("expected ticket id");
    expect(
      approvals.resolve(ticketId, { decision: "approved", approver: "human", now: NOW }).ok
    ).toBe(true);
    const resumed = await resumeExecution(ticketId, req({ text: "hi" }), deps);
    expect(resumed.ok).toBe(true);
    // single-use: second resume fails
    const again = await resumeExecution(ticketId, req({ text: "hi" }), deps);
    expect(again.ok).toBe(false);
    if (!again.ok) expect(again.error.code).toBe("APPROVAL_DENIED");
  });

  it("rejects fake tickets", async () => {
    const { deps } = highRiskSetup();
    const result = await resumeExecution("appr-999", req({ text: "hi" }), deps);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("APPROVAL_DENIED");
  });

  it("rejects scope mismatch (different input)", async () => {
    const { approvals, deps } = highRiskSetup();
    const suspended = await executeTool(req({ text: "original" }), deps);
    expect(suspended.ok).toBe(false);
    if (suspended.ok) throw new Error("expected suspension");
    const ticketId = suspended.error.ticketId;
    expect(typeof ticketId).toBe("string");
    if (typeof ticketId !== "string") throw new Error("expected ticket id");
    approvals.resolve(ticketId, { decision: "approved", approver: "human", now: NOW });
    const result = await resumeExecution(ticketId, req({ text: "changed" }), deps);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("APPROVAL_DENIED");
  });

  it("rejects expired tickets on resume", async () => {
    const { deps } = setup(baseTool({ risk: "high" }), { now: NOW });
    const suspended = await executeTool(req({ text: "hi" }), deps);
    expect(suspended.ok).toBe(false);
    if (suspended.ok) throw new Error("expected suspension");
    const ticketId = suspended.error.ticketId;
    expect(typeof ticketId).toBe("string");
    if (typeof ticketId !== "string") throw new Error("expected ticket id");
    const farFuture = new Date(new Date(NOW).getTime() + 24 * 3600 * 1000).toISOString();
    const result = await resumeExecution(
      ticketId,
      req({ text: "hi" }),
      { ...deps, now: farFuture }
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("APPROVAL_DENIED");
  });

  it("rejects when the approver is the requester", async () => {
    const { approvals, deps } = highRiskSetup();
    const suspended = await executeTool(req({ text: "hi" }, GRANT, "agent-a"), deps);
    expect(suspended.ok).toBe(false);
    if (suspended.ok) throw new Error("expected suspension");
    const ticketId = suspended.error.ticketId;
    if (typeof ticketId !== "string") throw new Error("expected ticket id");
    // store-level self-approval is impossible...
    expect(
      approvals.resolve(ticketId, { decision: "approved", approver: "agent-a", now: NOW }).ok
    ).toBe(false);
    // ...and the execution path independently refuses approver === caller
    expect(
      approvals.resolve(ticketId, { decision: "approved", approver: "human", now: NOW }).ok
    ).toBe(true);
    const direct = await executeTool(
      {
        toolId: "test.echo",
        input: { text: "hi" },
        context: { operationId: "op-1", caller: "human", callerPermissions: GRANT, approvalId: ticketId },
      },
      deps
    );
    expect(direct.ok).toBe(false);
    if (!direct.ok) expect(direct.error.code).toBe("APPROVAL_DENIED");
  });
});

describe("M6 – MCP trust in execution", () => {
  async function mcpSetup() {
    const registry = createCapabilityRegistry();
    const server = baseMcpServer();
    registry.registerMcpServer(server);
    const adapter = new MockMcpAdapter(server.serverId, [
      { description: mockEchoDescription(), handler: (input) => input },
    ]);
    const bound = registerMcpTool(server, mockEchoDescription(), adapter, STAMP);
    if (!bound.ok) throw new Error("binding failed");
    registry.registerTool(bound.registration.definition);
    registry.registerToolImplementation({
      toolId: bound.registration.definition.id,
      handler: bound.registration.handler,
    });
    const approvals = createApprovalStore();
    const audit = createAuditLog();
    const policy = allowPolicy([{ resource: "service", action: "echo" }]);
    const deps: ExecutionDeps = { registry, approvals, audit, policy, online: true, now: NOW };
    return { registry, approvals, audit, deps, toolId: bound.registration.definition.id };
  }

  it("requires approval for MCP tools even when policy allows", async () => {
    const { deps, toolId } = await mcpSetup();
    const result = await executeTool(
      {
        toolId,
        input: { text: "hi" },
        context: {
          operationId: "op-1",
          caller: "agent-a",
          callerPermissions: [{ toolId, effect: "allow" }],
        },
      },
      deps
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("APPROVAL_REQUIRED");
  });

  it("completes MCP execution after approval", async () => {
    const { approvals, deps, toolId } = await mcpSetup();
    const grant = [{ toolId, effect: "allow" as const }];
    const suspended = await executeTool(
      { toolId, input: { text: "hi" }, context: { operationId: "op-1", caller: "agent-a", callerPermissions: grant } },
      deps
    );
    expect(suspended.ok).toBe(false);
    if (suspended.ok) throw new Error("expected suspension");
    const ticketId = suspended.error.ticketId;
    if (typeof ticketId !== "string") throw new Error("expected ticket id");
    approvals.resolve(ticketId, { decision: "approved", approver: "human", now: NOW });
    const resumed = await resumeExecution(
      ticketId,
      { toolId, input: { text: "hi" }, context: { operationId: "op-1", caller: "agent-a", callerPermissions: grant } },
      deps
    );
    expect(resumed.ok).toBe(true);
  });

  it("fails revoked servers with MCP_TRUST_FAILURE", async () => {
    const { registry, deps, toolId } = await mcpSetup();
    registry.unregisterMcpServer("test-server");
    const result = await executeTool(
      {
        toolId,
        input: { text: "hi" },
        context: {
          operationId: "op-1",
          caller: "agent-a",
          callerPermissions: [{ toolId, effect: "allow" }],
        },
      },
      deps
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("MCP_TRUST_FAILURE");
  });
});
