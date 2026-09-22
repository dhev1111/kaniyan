/**
 * M6 – Bounded tool executor.
 * Pipeline: validate → lookup → authorize → approval gate → execute
 * (timeout) → validate output → sanitize → cap → audit → result.
 * Never executes unregistered, forbidden, or wildcard tools; never
 * invokes shell, eval, or arbitrary functions by name.
 */

import { M6_LIMITS } from "./limits";
import {
  classifyExecution,
  evaluatePolicy,
  isForbiddenCapability,
  isValidToolIdFormat,
  normalizeToolId,
} from "./policy";
import { validateValueAgainstSchema } from "./tools";
import { fingerprintValue } from "./audit";
import type { AuditLog } from "./audit";
import type { ApprovalStore } from "./approvals";
import type { CapabilityRegistry } from "./registry";
import { sanitizePlainValue, McpCallError } from "./mcp/adapter";
import type {
  CapabilityError,
  CapabilityErrorCode,
  CapabilityResult,
  ExecutionRequest,
  ToolDefinition,
  ToolHandler,
  ValidationIssue,
} from "./types";
import type { SecurityPolicy, AuditAction } from "../types";
import type { ToolPermission } from "../control-plane/types";

export interface ExecutionDeps {
  registry: CapabilityRegistry;
  approvals: ApprovalStore;
  audit: AuditLog;
  policy: SecurityPolicy;
  online: boolean;
  now?: string;
}

function error(
  code: CapabilityErrorCode,
  message: string,
  ticketId?: string,
  issues?: ValidationIssue[]
): CapabilityError {
  return { code, message, ticketId, issues };
}

function inputFingerprint(input: unknown): string {
  return fingerprintValue(input);
}

function inputSize(input: unknown): number {
  try {
    return (JSON.stringify(input) ?? "").length;
  } catch {
    return M6_LIMITS.MAX_TOOL_INPUT_CHARS + 1;
  }
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<T>((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`tool execution timed out after ${ms}ms`));
    }, ms);
  });
  return Promise.race([promise, timeout]).then(
    (value) => {
      if (timer !== undefined) clearTimeout(timer);
      return value;
    },
    (failure: unknown) => {
      if (timer !== undefined) clearTimeout(timer);
      throw failure;
    }
  );
}

function lookupTool(
  registry: CapabilityRegistry,
  toolId: string,
  toolVersion: number | undefined
): { ok: true; definition: ToolDefinition } | { ok: false; message: string } {
  const definition = registry.getTool(toolId, toolVersion);
  if (!definition) {
    return { ok: false, message: `unknown tool: ${toolId}` };
  }
  if (!definition.enabled) {
    return { ok: false, message: `tool is disabled: ${toolId}` };
  }
  return { ok: true, definition };
}

export function validateExecutionRequest(request: unknown): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  if (!request || typeof request !== "object" || Array.isArray(request)) {
    return [{ path: "request", message: "execution request must be an object" }];
  }
  const candidate = request as Partial<ExecutionRequest>;
  if (typeof candidate.toolId !== "string" || candidate.toolId.trim() === "") {
    issues.push({ path: "toolId", message: "toolId must be a non-empty string" });
  } else {
    if (!isValidToolIdFormat(normalizeToolId(candidate.toolId))) {
      issues.push({ path: "toolId", message: "toolId is malformed or contains a wildcard" });
    }
  }
  if (
    candidate.toolVersion !== undefined &&
    (!Number.isInteger(candidate.toolVersion) || candidate.toolVersion < 1)
  ) {
    issues.push({ path: "toolVersion", message: "toolVersion must be an integer >= 1" });
  }
  const context = candidate.context;
  if (!context || typeof context !== "object") {
    issues.push({ path: "context", message: "context must be an object" });
  } else {
    if (typeof context.operationId !== "string" || context.operationId.trim() === "") {
      issues.push({ path: "context.operationId", message: "operationId must be a non-empty string" });
    }
    if (typeof context.caller !== "string" || context.caller.trim() === "") {
      issues.push({ path: "context.caller", message: "caller must be a non-empty string" });
    }
    if (context.callerPermissions !== undefined && !Array.isArray(context.callerPermissions)) {
      issues.push({ path: "context.callerPermissions", message: "callerPermissions must be an array" });
    }
  }
  return issues;
}

interface AuditShape {
  operationId: string;
  actor: string;
  capabilityId: string;
  capabilityVersion: number;
  action: AuditAction;
  decision?: string;
  approvalId?: string;
  status: "success" | "failure" | "suspended";
  durationMs?: number;
  errorCode?: CapabilityErrorCode;
  permissions?: string[];
  inputChars?: number;
  outputChars?: number;
  provenance?: string;
  detail?: string;
  now?: string;
}

async function runHandler(
  definition: ToolDefinition,
  handler: ToolHandler,
  input: unknown,
  operationId: string,
  caller: string,
  approvalId: string | undefined,
  deps: ExecutionDeps
): Promise<CapabilityResult<unknown>> {
  const started = Date.now();
  const auditBase = {
    operationId,
    actor: caller,
    capabilityType: "tool" as const,
    capabilityId: definition.id,
    capabilityVersion: definition.version,
    action: "capability.execute" as const,
    approvalId,
    permissions: definition.permissions.slice(),
    inputChars: inputSize(input),
    provenance: definition.provider.kind === "mcp" ? definition.provider.serverId : "builtin",
    now: deps.now,
  };
  let raw: unknown;
  try {
    raw = await withTimeout(
      handler(input, {
        toolId: definition.id,
        toolVersion: definition.version,
        operationId,
        caller,
        approvalId,
      }),
      Math.min(definition.constraints.timeoutMs, M6_LIMITS.MAX_TOOL_TIMEOUT_MS)
    );
  } catch (failure) {
    const durationMs = Date.now() - started;
    if (failure instanceof McpCallError) {
      const entry = deps.audit.append({
        ...auditBase,
        status: "failure",
        durationMs,
        errorCode: failure.code,
        detail: `mcp tool failed: ${failure.message}`,
      });
      return { ok: false, error: error(failure.code, failure.message), audit: { seq: entry.seq, action: entry.action } };
    }
    if (failure instanceof Error && failure.message.indexOf("timed out") >= 0) {
      const entry = deps.audit.append({
        ...auditBase,
        status: "failure",
        durationMs,
        errorCode: "TIMEOUT",
        detail: `tool timed out: ${failure.message}`,
      });
      return {
        ok: false,
        error: error("TIMEOUT", failure.message),
        audit: { seq: entry.seq, action: entry.action },
      };
    }
    const entry = deps.audit.append({
      ...auditBase,
      status: "failure",
      durationMs,
      errorCode: "EXECUTION_FAILED",
      detail: `tool execution failed: ${failure instanceof Error ? failure.message : "unknown error"}`,
    });
    return {
      ok: false,
      error: error("EXECUTION_FAILED", failure instanceof Error ? failure.message : "tool execution failed"),
      audit: { seq: entry.seq, action: entry.action },
    };
  }
  const durationMs = Date.now() - started;
  const outputIssues = validateValueAgainstSchema(definition.outputSchema, raw, "output");
  if (outputIssues.length > 0) {
    const entry = deps.audit.append({
      ...auditBase,
      status: "failure",
      durationMs,
      errorCode: "RESULT_VALIDATION_FAILED",
      detail: `output validation failed: ${outputIssues.map((entry) => entry.message).join("; ")}`,
    });
    return {
      ok: false,
      error: error("RESULT_VALIDATION_FAILED", "tool output failed schema validation", undefined, outputIssues),
      audit: { seq: entry.seq, action: entry.action },
    };
  }
  const cleaned = sanitizePlainValue(raw);
  const outputChars = inputSize(cleaned);
  if (outputChars > definition.constraints.maxResultChars) {
    const entry = deps.audit.append({
      ...auditBase,
      status: "failure",
      durationMs,
      errorCode: "OUTPUT_TOO_LARGE",
      detail: `output exceeds ${definition.constraints.maxResultChars} characters`,
    });
    return {
      ok: false,
      error: error("OUTPUT_TOO_LARGE", `output exceeds ${definition.constraints.maxResultChars} characters`),
      audit: { seq: entry.seq, action: entry.action },
    };
  }
  const entry = deps.audit.append({
    ...auditBase,
    status: "success",
    durationMs,
    outputChars,
    detail: `tool executed: ${definition.id}@${definition.version}`,
  });
  return { ok: true, data: cleaned, audit: { seq: entry.seq, action: entry.action } };
}

function auditFailure(
  deps: ExecutionDeps,
  shape: AuditShape
): { seq: number; action: AuditAction } {
  const entry = deps.audit.append({
    operationId: shape.operationId,
    actor: shape.actor,
    capabilityType: "tool",
    capabilityId: shape.capabilityId,
    capabilityVersion: shape.capabilityVersion,
    action: shape.action,
    decision: shape.decision,
    approvalId: shape.approvalId,
    status: shape.status,
    durationMs: shape.durationMs,
    errorCode: shape.errorCode,
    permissions: shape.permissions,
    inputChars: shape.inputChars,
    outputChars: shape.outputChars,
    provenance: shape.provenance,
    detail: shape.detail,
    now: shape.now,
  });
  return { seq: entry.seq, action: entry.action };
}

/**
 * Executes an already-formed request through the full pipeline.
 * Approval-required tools suspend with a ticket unless the request
 * carries a valid, approved, unconsumed ticket scope.
 */
export async function executeTool(
  request: ExecutionRequest,
  deps: ExecutionDeps
): Promise<CapabilityResult<unknown>> {
  const requestIssues = validateExecutionRequest(request);
  const operationId =
    request && typeof request === "object" && (request as Partial<ExecutionRequest>).context
      ? (request as ExecutionRequest).context.operationId ?? "unresolved"
      : "unresolved";
  const caller =
    request && typeof request === "object" && (request as Partial<ExecutionRequest>).context
      ? (request as ExecutionRequest).context.caller ?? "unknown"
      : "unknown";
  if (requestIssues.length > 0) {
    return {
      ok: false,
      error: error(
        "INVALID_REQUEST",
        requestIssues.map((entry) => entry.message).join("; "),
        undefined,
        requestIssues
      ),
      audit: auditFailure(deps, {
        operationId,
        actor: caller,
        capabilityId: typeof request === "object" && request !== null
          ? String((request as Partial<ExecutionRequest>).toolId ?? "unknown")
          : "unknown",
        capabilityVersion: 0,
        action: "capability.execute",
        status: "failure",
        errorCode: "INVALID_REQUEST",
        detail: "invalid execution request",
        now: deps.now,
      }),
    };
  }

  const toolId = normalizeToolId(request.toolId);
  if (isForbiddenCapability(toolId)) {
    return {
      ok: false,
      error: error("FORBIDDEN_CAPABILITY", `forbidden capability: ${request.toolId}`),
      audit: auditFailure(deps, {
        operationId,
        actor: caller,
        capabilityId: request.toolId,
        capabilityVersion: request.toolVersion ?? 0,
        action: "capability.execute",
        decision: "FORBIDDEN",
        status: "failure",
        errorCode: "FORBIDDEN_CAPABILITY",
        detail: `forbidden capability rejected: ${request.toolId}`,
        now: deps.now,
      }),
    };
  }

  const found = lookupTool(deps.registry, toolId, request.toolVersion);
  if (!found.ok) {
    const code = found.message.indexOf("disabled") >= 0 ? "DISABLED_CAPABILITY" : "UNKNOWN_CAPABILITY";
    return {
      ok: false,
      error: error(code, found.message),
      audit: auditFailure(deps, {
        operationId,
        actor: caller,
        capabilityId: request.toolId,
        capabilityVersion: request.toolVersion ?? 0,
        action: "capability.execute",
        decision: code,
        status: "failure",
        errorCode: code,
        detail: found.message,
        now: deps.now,
      }),
    };
  }
  const definition = found.definition;

  if (definition.onlineRequired && !deps.online) {
    return {
      ok: false,
      error: error("OFFLINE_REQUIRED", `tool requires online access: ${definition.id}`),
      audit: auditFailure(deps, {
        operationId,
        actor: caller,
        capabilityId: definition.id,
        capabilityVersion: definition.version,
        action: "capability.execute",
        decision: "OFFLINE_REQUIRED",
        status: "failure",
        errorCode: "OFFLINE_REQUIRED",
        detail: "offline fail-closed: online-only tool",
        now: deps.now,
      }),
    };
  }

  const callerPermissions: ToolPermission[] = request.context.callerPermissions ?? [];
  if (callerPermissions.length > M6_LIMITS.MAX_CAPABILITIES_PER_CALLER) {
    return {
      ok: false,
      error: error("LIMIT_EXCEEDED", "caller permission list exceeds the bound"),
      audit: auditFailure(deps, {
        operationId,
        actor: caller,
        capabilityId: definition.id,
        capabilityVersion: definition.version,
        action: "capability.execute",
        status: "failure",
        errorCode: "LIMIT_EXCEEDED",
        detail: "caller permission list too large",
        now: deps.now,
      }),
    };
  }

  if (inputSize(request.input) > M6_LIMITS.MAX_TOOL_INPUT_CHARS) {
    return {
      ok: false,
      error: error("LIMIT_EXCEEDED", `input exceeds ${M6_LIMITS.MAX_TOOL_INPUT_CHARS} characters`),
      audit: auditFailure(deps, {
        operationId,
        actor: caller,
        capabilityId: definition.id,
        capabilityVersion: definition.version,
        action: "capability.execute",
        status: "failure",
        errorCode: "LIMIT_EXCEEDED",
        detail: "input too large",
        now: deps.now,
      }),
    };
  }

  const evaluation = evaluatePolicy(deps.policy, callerPermissions, definition);
  if (evaluation.effect === "deny") {
    return {
      ok: false,
      error: error("PERMISSION_DENIED", evaluation.reasons.join("; ") || "policy denied the request"),
      audit: auditFailure(deps, {
        operationId,
        actor: caller,
        capabilityId: definition.id,
        capabilityVersion: definition.version,
        action: "capability.execute",
        decision: "deny",
        status: "failure",
        errorCode: "PERMISSION_DENIED",
        permissions: definition.permissions.slice(),
        detail: evaluation.reasons.join("; "),
        now: deps.now,
      }),
    };
  }

  if (definition.provider.kind === "mcp") {
    const serverId = definition.provider.serverId;
    const server = deps.registry.getMcpServer(serverId);
    if (!server || !server.enabled) {
      return {
        ok: false,
        error: error("MCP_TRUST_FAILURE", `MCP server unavailable or revoked: ${serverId}`),
        audit: auditFailure(deps, {
          operationId,
          actor: caller,
          capabilityId: definition.id,
          capabilityVersion: definition.version,
          action: "capability.execute",
          status: "failure",
          errorCode: "MCP_TRUST_FAILURE",
          provenance: serverId,
          detail: "MCP server unavailable or revoked",
          now: deps.now,
        }),
      };
    }
  }

  const category = classifyExecution({
    tool: definition,
    policyEffect: evaluation.effect,
    trust: definition.trust,
  });
  if (category === "FORBIDDEN") {
    return {
      ok: false,
      error: error("FORBIDDEN_CAPABILITY", `forbidden capability: ${definition.id}`),
      audit: auditFailure(deps, {
        operationId,
        actor: caller,
        capabilityId: definition.id,
        capabilityVersion: definition.version,
        action: "capability.execute",
        decision: "FORBIDDEN",
        status: "failure",
        errorCode: "FORBIDDEN_CAPABILITY",
        detail: "classification refused the capability",
        now: deps.now,
      }),
    };
  }

  if (category === "APPROVAL_REQUIRED" && !request.context.approvalId) {
    const issued = deps.approvals.issue({
      operationId,
      toolId: definition.id,
      toolVersion: definition.version,
      action: "tool.execute",
      inputFingerprint: inputFingerprint(request.input),
      requester: caller,
      now: deps.now,
    });
    if (!issued.ok) {
      return {
        ok: false,
        error: error("POLICY_VIOLATION", issued.issues.map((entry) => entry.message).join("; "), undefined, issued.issues),
        audit: auditFailure(deps, {
          operationId,
          actor: caller,
          capabilityId: definition.id,
          capabilityVersion: definition.version,
          action: "capability.execute",
          status: "failure",
          errorCode: "POLICY_VIOLATION",
          detail: "approval ticket could not be issued",
          now: deps.now,
        }),
      };
    }
    const ref = auditFailure(deps, {
      operationId,
      actor: caller,
      capabilityId: definition.id,
      capabilityVersion: definition.version,
      action: "capability.execute",
      decision: "APPROVAL_REQUIRED",
      status: "suspended",
      errorCode: "APPROVAL_REQUIRED",
      permissions: definition.permissions.slice(),
      inputChars: inputSize(request.input),
      detail: `suspended awaiting approval: ${issued.ticket.ticketId}`,
      now: deps.now,
    });
    return {
      ok: false,
      error: error("APPROVAL_REQUIRED", `approval required: ${issued.ticket.ticketId}`, issued.ticket.ticketId),
      audit: ref,
    };
  }

  const approvalId = request.context.approvalId;
  if (category === "APPROVAL_REQUIRED" && approvalId) {
    const ticket = deps.approvals.get(approvalId, deps.now);
    const scopeOk =
      ticket !== undefined &&
      ticket.status === "approved" &&
      ticket.toolId === definition.id &&
      ticket.toolVersion === definition.version &&
      ticket.action === "tool.execute" &&
      ticket.inputFingerprint === inputFingerprint(request.input) &&
      ticket.approvalRecord !== undefined &&
      ticket.approvalRecord.approver !== caller;
    if (!scopeOk) {
      return {
        ok: false,
        error: error("APPROVAL_DENIED", "approval ticket is invalid, expired, or out of scope"),
        audit: auditFailure(deps, {
          operationId,
          actor: caller,
          capabilityId: definition.id,
          capabilityVersion: definition.version,
          action: "capability.execute",
          decision: "APPROVAL_DENIED",
          approvalId,
          status: "failure",
          errorCode: "APPROVAL_DENIED",
          detail: "approval scope check failed",
          now: deps.now,
        }),
      };
    }
    deps.approvals.consume(approvalId);
  }

  const inputIssues = validateValueAgainstSchema(definition.inputSchema, request.input, "input");
  if (inputIssues.length > 0) {
    return {
      ok: false,
      error: error("SCHEMA_VALIDATION_FAILED", "input failed schema validation", undefined, inputIssues),
      audit: auditFailure(deps, {
        operationId,
        actor: caller,
        capabilityId: definition.id,
        capabilityVersion: definition.version,
        action: "capability.execute",
        approvalId,
        status: "failure",
        errorCode: "SCHEMA_VALIDATION_FAILED",
        detail: inputIssues.map((entry) => entry.message).join("; "),
        now: deps.now,
      }),
    };
  }

  const impl = deps.registry.getToolImplementation(definition.id);
  if (!impl) {
    return {
      ok: false,
      error: error("EXECUTION_FAILED", `no implementation registered: ${definition.id}`),
      audit: auditFailure(deps, {
        operationId,
        actor: caller,
        capabilityId: definition.id,
        capabilityVersion: definition.version,
        action: "capability.execute",
        approvalId,
        status: "failure",
        errorCode: "EXECUTION_FAILED",
        detail: "missing tool implementation",
        now: deps.now,
      }),
    };
  }

  return runHandler(definition, impl.handler, request.input, operationId, caller, approvalId, deps);
}

/**
 * Resumes a suspended execution after external approval.
 * Re-validates scope (exact tool/version/action/fingerprint, approver is
 * not the requester) and consumes the ticket exactly once.
 */
export async function resumeExecution(
  ticketId: string,
  request: ExecutionRequest,
  deps: ExecutionDeps
): Promise<CapabilityResult<unknown>> {
  const requestIssues = validateExecutionRequest(request);
  if (requestIssues.length > 0) {
    return {
      ok: false,
      error: error("INVALID_REQUEST", requestIssues.map((entry) => entry.message).join("; "), ticketId, requestIssues),
      audit: { seq: 0, action: "capability.execute" },
    };
  }
  const caller = request.context.caller;
  const ticket = deps.approvals.get(ticketId, deps.now);
  if (!ticket || ticket.status !== "approved") {
    return {
      ok: false,
      error: error("APPROVAL_DENIED", "ticket is not approved", ticketId),
      audit: { seq: 0, action: "capability.execute" },
    };
  }
  if (
    ticket.toolId !== normalizeToolId(request.toolId) ||
    (request.toolVersion !== undefined && ticket.toolVersion !== request.toolVersion) ||
    ticket.action !== "tool.execute" ||
    ticket.inputFingerprint !== inputFingerprint(request.input) ||
    !ticket.approvalRecord ||
    ticket.approvalRecord.approver === caller
  ) {
    return {
      ok: false,
      error: error("APPROVAL_DENIED", "approval ticket does not match this operation", ticketId),
      audit: { seq: 0, action: "capability.execute" },
    };
  }
  // Consumption happens inside executeTool's approvalId path, exactly once.
  return executeTool(
    {
      ...request,
      context: { ...request.context, approvalId: ticketId },
    },
    deps
  );
}
