/**
 * M6 – Capability plane barrel.
 * Public API for future milestones; internal files stay importable
 * for tests but consumers should use this entry point.
 */

export type {
  CapabilityPermission,
  PermissionDomain,
  ExecutionCategory,
  TrustClass,
  CapabilityKind,
  FieldType,
  FieldSchema,
  StructSchema,
  ExecutionPolicy,
  SkillDefinition,
  ToolConstraints,
  ToolProvider,
  ToolDefinition,
  ToolHandlerContext,
  ToolHandler,
  ToolImplementation,
  ExecutionContext,
  CapabilityErrorCode,
  CapabilityError,
  CapabilityAuditRef,
  CapabilityResult,
  ExecutionRequest,
  SkillClosure,
} from "./types";

export type {
  PermissionAction,
  SecurityPolicy,
  AuditAction,
  AuditEvent,
  ToolPermission,
  RiskLevel,
  ValidationIssue,
} from "./types";

export { M6_LIMITS } from "./limits";
export type { M6Limits } from "./limits";

export {
  UNGRANTABLE_PERMISSION_PREFIXES,
  FORBIDDEN_TOOL_PATTERNS,
  normalizeToolId,
  isValidToolIdFormat,
  matchesForbiddenPattern,
  isForbiddenCapability,
  isUngrantablePermission,
  matchPermission,
  evaluatePolicy,
  classifyExecution,
  validateSecurityPolicy,
} from "./policy";
export type { PolicyEvaluation, ClassificationInput } from "./policy";

export {
  CapabilityRegistry,
  createCapabilityRegistry,
  capabilityRegistry,
} from "./registry";
export type { RegistrationResult } from "./registry";

export {
  validateToolDefinition,
  validateStructSchema,
  validateValueAgainstSchema,
} from "./tools";

export {
  validateSkillDefinition,
  resolveSkillClosure,
  requiresApprovalForSkill,
} from "./skills";
export type { SkillLookup, ClosureResult } from "./skills";

export {
  ApprovalStore,
  createApprovalStore,
} from "./approvals";
export type {
  ApprovalStatus,
  ApprovalTicket,
  ApprovalRecord,
  ApprovalResolution,
  TicketResult,
  IssueTicketInput,
} from "./approvals";

export {
  AuditLog,
  createAuditLog,
  redactSecrets,
  fingerprintValue,
} from "./audit";
export type { AuditEntryInput, AuditEntry } from "./audit";

export {
  executeTool,
  resumeExecution,
  validateExecutionRequest,
} from "./execution";
export type { ExecutionDeps } from "./execution";

export {
  MEMORY_RECALL_TOOL_ID,
  MEMORY_INGEST_TOOL_ID,
  createMemoryToolDefinitions,
  createMemoryToolHandlers,
  createMemoryBindings,
} from "./memory";
export type { MemoryBindingRegistration } from "./memory";

export type {
  McpTransport,
  McpServerDefinition,
  McpToolDescription,
  McpProvenance,
} from "./mcp/types";
export {
  mcpToolId,
  parseMcpToolId,
  isMcpToolId,
} from "./mcp/types";

export type { McpAdapter, McpCallOptions, SanitizeResult, McpRegistration } from "./mcp/adapter";
export {
  validateMcpServerDefinition,
  validateMcpToolDescription,
  sanitizeMcpOutput,
  sanitizePlainValue,
  McpCallError,
  createMcpToolHandler,
  registerMcpTool,
} from "./mcp/adapter";
export type { McpCallErrorCode, McpHandlerOptions } from "./mcp/adapter";

export { MockMcpAdapter, mockEchoDescription } from "./mcp/mock";
export type { MockMcpToolScript } from "./mcp/mock";
