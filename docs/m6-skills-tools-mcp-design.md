# M6 — Skills + Tools + MCP: Architecture Design Specification

Status: **DESIGN ONLY — NOT IMPLEMENTED**
Foundation: M5.1–M5.10 (stable, untouched)
Date: 2026-09-15

This document is the implementation-ready specification for KANIYAN
Milestone M6. It defines the controlled capability layer (skills, tools,
tool invocation, permissions, MCP boundary, discovery, validation,
execution context, approval, audit, failure handling, security) that
bridges the existing intelligence/memory foundation (M1–M5) and future
autonomous capabilities (M7–M12).

Nothing in this document authorizes writing production code yet.
Implementation is a separate, explicitly requested step.

---

## 1. M6 objective

Provide a single, deterministic, auditable capability plane through which
all future actors (UI handlers today; agents in M8) request work:

- Declare **skills** (reusable, versioned capability bundles) and **tools**
  (individually invokable functions, local or MCP-backed) with explicit
  contracts.
- Discover capabilities through a **registry**; never by ambient import.
- Decide **authorization** with pure, deterministic policy functions.
  An LLM (or any caller) may REQUEST; only the policy layer PERMITS.
- Gate risky work behind **approval tickets** (SAFE / APPROVAL_REQUIRED /
  FORBIDDEN), resolved externally — never by the requesting actor.
- Execute behind **timeouts, budgets, and result validation**, recording an
  append-only **audit trail** that reconstructs who/what/why/allowed-or-
  blocked/approved-or-not/what-happened/when.
- Treat **MCP as an untrusted external protocol** behind a strict adapter
  boundary with trust classification, permission mapping, and revocation.
- Bind memory access to the **existing M5.10 facade** — no second memory.

Non-objectives (§28): project factory, agent factory, browser/computer
control, learning/evaluation/self-healing, self-modification, model
training, background workers, network clients beyond the MCP adapter
interface.

---

## 2. Current architecture dependencies

M6 builds on these existing, frozen pieces:

| Area | Location | What M6 depends on |
|---|---|---|
| Permission primitives | `src/lib/types.ts` | `PermissionAction` (`allow`\|`deny`\|`ask`), `SecurityPermission`, `SecurityPolicy`, `AuditEvent`, `AuditAction`, `riskLevel` |
| Default deny matrix | `src/lib/store.ts` | `defaultSecurityPolicy` semantics (deny-by-default; terminal/deployment/secrets/self-modify denied) |
| Agent capability refs | `src/lib/control-plane/types.ts` | `ToolPermission {toolId, effect}`, `AgentDefinition.skills/allowedTools/permissions` (M6 resolves these strings against its registry; M8 will populate them) |
| State validation style | `src/lib/control-plane/state-machine.ts` | Total validators returning `{valid, error?}` — M6 policy functions follow the same shape |
| Event pattern | `src/lib/control-plane/events.ts` | `EventBus` emit/getEvents/clear shape — M6 audit log mirrors the bounded in-memory pattern, but is a separate append-only log (not the same bus) |
| Registry precedent | `src/lib/llm/registry.ts` | Map-backed registry class, `enable/disable`, capability scoring, bounded log (`usageLogs` cap-and-slice) |
| Executor registry | `src/lib/control-plane/executor.ts` | Role→implementation map, mock-vs-real mode, default fallback — precedent for tool implementation registry + mock executors in tests |
| Adapter precedent | `src/lib/research/adapters/types.ts` | `ResearchSourceAdapter` (`id`/`name` + methods) — precedent for definition/implementation split and for the MCP adapter interface |
| Approval precedent | `src/lib/learning/evolution.ts` | `RiskLevel`, `SecurityImpact`, `PROHIBITED_SCOPES`, `approveForProduction` → `HumanApprovalRecord` (approval is a recorded external act; activation is separate) |
| Memory facade | `src/lib/memory/api/` | `MemoryOperationContext`, `MemoryAuditMetadata`, `MemoryApiResult` + error taxonomy, boundary validation reusing `MEMORY_LIMITS`, barrel + colocated `__tests__` conventions |
| Limits pattern | `src/lib/memory/limits.ts` | Single `*_LIMITS` const object; M6 adds its own (no edits to `MEMORY_LIMITS`) |
| Test/build config | `jest.config.js`, `tsconfig.json`, `package.json` | `__tests__/*.test.ts` match, strict TS, ES2017 target, `@/*` alias; no new dependencies (no zod/ajv/MCP SDK in this design) |

---

## 3. Existing components reused (do not duplicate)

1. **`PermissionAction`, `SecurityPermission`, `SecurityPolicy`** (`src/lib/types.ts`)
   — M6 policy evaluation consumes these directly. `defaultEffect: "deny"`
   is mandatory; a policy without explicit deny-default is rejected at
   registration.
2. **`AuditEvent`** (`src/lib/types.ts`) — M6 audit records are
   `AuditEvent`-compatible. The closed `AuditAction` union MUST be extended
   at implementation time with capability actions (explicit, reviewable
   source diff; see §22).
3. **`ToolPermission`** (`src/lib/control-plane/types.ts`) — per-caller
   tool grants keep this exact `{toolId, effect}` shape.
4. **`ModelRegistry` class pattern** (`src/lib/llm/registry.ts`) — M6
   `CapabilityRegistry` copies the structure (private Maps, enable/disable,
   bounded logs) but is constructor-injectable; the module singleton is a
   convenience export only, and tests MUST use fresh instances.
5. **`ResearchSourceAdapter` pattern** — M6 `McpAdapter` interface mirrors
   it (`id`/`name`/`serverType` + methods); `MockSourceAdapter` justifies a
   `MockMcpAdapter` for tests.
6. **`approveForProduction` pattern** — M6 `resolveApproval` mirrors it:
   returns an approval record; only `approve_for_human_review`-equivalent
   states (here: `approval-required` tickets) can be approved; activation/
   execution is a separate step.
7. **`MemoryOperationContext` / `MemoryApiResult`** (`src/lib/memory/api/`) —
   M6 `ExecutionContext` extends the operation-context concept (adds caller,
   capability, approval state, deadline); M6 `CapabilityResult<T>` mirrors
   the `{ok:true;data,audit}|{ok:false;error,audit}` shape and reuses code
   names where semantics match (§15).
8. **Total validators** (M5 `validate*` returning issues; control-plane
   `validateAgentTransition`) — all M6 validation/policy functions are
   total: they return decisions, never throw for domain conditions.
9. **Deny-by-default matrix** (`src/lib/store.ts`) — M6 ships no tool that
   contradicts it (no terminal-execute, no deployment, no secrets-read, no
   self-modify tools in M6 scope).

---

## 4. Proposed module architecture

New top-level module `src/lib/capabilities/` (one home for the whole
capability plane; a bare `src/lib/tools/` would scatter policy/audit/MCP):

```
src/lib/capabilities/
  types.ts        # §5–§7 contracts: Skill, Tool, Capability, permissions, risk
  limits.ts       # §M6_LIMITS (all bounds; mirrors MEMORY_LIMITS pattern)
  policy.ts       # pure authorization + risk/approval-category functions (§8–§10)
  registry.ts     # CapabilityRegistry: skills, tools, MCP servers (§17)
  skills.ts       # skill validation + composition checks + enable/disable helpers
  tools.ts        # tool definition validation + implementation registry
  execution.ts    # async invocation pipeline: validate→auth→gate→run→verify→audit (§11)
  approvals.ts    # tickets: issue, resolve, expire; approval records (§10)
  audit.ts        # append-only bounded audit log (§16)
  memory.ts       # built-in memory tool bindings onto the M5.10 facade (§13)
  mcp/
    types.ts      # McpServer, McpTool binding, trust classification (§12)
    adapter.ts    # McpAdapter interface (mirrors ResearchSourceAdapter)
    mock.ts       # MockMcpAdapter for tests (mirrors MockSourceAdapter)
  index.ts        # barrel (mirrors src/lib/memory/index.ts conventions)
  __tests__/
    policy.test.ts
    registry.test.ts
    skills-tools.test.ts
    execution.test.ts
    approvals.test.ts
    audit.test.ts
    mcp.test.ts
    memory-bindings.test.ts
```

Responsibility summary per file is in §22; test requirements per file in §23.

Design rules for the module:

- `policy.ts`, `skills.ts`, `tools.ts` (validators), `approvals.ts`
  (validators/records) are **pure and synchronous**. No I/O, no clock
  (timestamps injected as `now?` parameters, M5-style), no randomness.
- Only `execution.ts` (runner) and `mcp/adapter.ts` implementations may be
  `async`. Async work is always wrapped in timeout + budget enforcement.
- `registry.ts` and `audit.ts` are small stateful classes with explicit
  bounds; no hidden module-global mutable state besides the optional
  default-singleton exports (same convention as `modelRegistry`,
  `agentRegistry`, `eventBus`).
- Dependency direction: `execution → {policy, registry, approvals, audit}`;
  `memory → {tools(registration), M5.10 facade}`; `mcp/* → {tools, policy}`;
  nothing in `capabilities/` imports from `control-plane/executor`,
  `llm/executor`, or UI code. M5 stays independent: the dependency is
  `capabilities → memory/api` (facade), never the reverse.

---

## 5. Skill contract

```ts
// src/lib/capabilities/types.ts (proposed)

type SkillId = string;          // stable, e.g. "memory-research-summarize"
type SkillVersion = number;     // integer >= 1, bumped on any change

type CapabilityPermission = `${string}:${string}`;
  // atom: "<domain>:<verb>", e.g. "memory:read", "network:fetch",
  // "fs:read", "research:search". Closed domain vocabulary (§8).

interface SkillInputSchema { /* field validators, M5 total-style (§7) */ }
interface SkillOutputSchema { /* same */ }

interface SkillDefinition {
  id: SkillId;
  version: SkillVersion;
  name: string;                 // human-readable, non-empty, <= 128 chars
  description: string;          // non-empty, <= 2048 chars
  capabilities: string[];       // free-text capability tags for discovery
  requiredTools: string[];      // tool IDs; must all resolve in registry
  requiredPermissions: CapabilityPermission[]; // union needed at runtime
  inputSchema: SkillInputSchema;
  outputSchema: SkillOutputSchema;
  executionPolicy: ExecutionPolicy;   // timeouts, budgets, retry=no-by-default
  risk: RiskLevel;              // low|medium|high|critical (reuse AuditEvent scale)
  enabled: boolean;
  metadata: Record<string, string>;   // string-only, bounded (<=16 keys)
  createdAt: string; updatedAt: string; // ISO, injected in tests
}

interface ExecutionPolicy {
  timeoutMs: number;            // 1..M6_LIMITS.MAX_TOOL_TIMEOUT_MS
  maxResultChars: number;       // 1..M6_LIMITS.MAX_TOOL_RESULT_CHARS
  retries: 0;                   // M6: skills/tools do not retry internally;
                                // retry is the caller's (M8) decision
  approvalOverride?: "always-ask"; // optional stricter gate; never loosens
}
```

Skill rules:

- A skill NEVER executes directly. It resolves to an ordered list of tool
  calls executed one-by-one through the §11 pipeline. There is no skill
  bytecode, no embedded code, no template engine in M6.
- Skills do not receive permissions because they exist or because another
  skill requested them. At invocation, the caller must hold (via
  `ToolPermission` grants + policy) every permission in the skill's
  transitive closure (`requiredPermissions` ∪ each tool's `permissions`).
  Missing grant ⇒ `permission-denied`, deterministically.
- Composition (`skill A includes skill B`) is allowed only if: B is
  registered + enabled, A declares B's tools/permissions in its own
  closure (no transitive smuggling), depth ≤
  `M6_LIMITS.MAX_SKILL_COMPOSITION_DEPTH` (default 3), and no cycles
  (registry rejects cyclic includes at registration with
  `invalid-composition`).
- `enabled=false` ⇒ `disabled-capability` for any use, including as a
  sub-skill. Disabling a tool disables all skills requiring it
  (resolution-time check, not cascade mutation).

---

## 6. Tool contract

Three separated concepts — never conflated:

```ts
// 6a. DEFINITION (static, versioned, registered)
interface ToolDefinition {
  id: string;                   // stable, e.g. "memory.recall" or "mcp:<srv>:<tool>"
  version: number;
  name: string;
  description: string;
  inputSchema: ToolInputSchema;   // §7
  outputSchema: ToolOutputSchema; // §7
  permissions: CapabilityPermission[]; // minimum required (least privilege)
  risk: RiskLevel;
  constraints: ToolConstraints;
  enabled: boolean;
  provider: ToolProvider;       // { kind: "builtin" } | { kind: "mcp"; serverId }
  metadata: Record<string, string>;
  createdAt: string; updatedAt: string;
}

interface ToolConstraints {
  timeoutMs: number;            // per-tool ceiling; execution uses min(tool, call)
  maxResultChars: number;
  allowNetwork: boolean;        // default false; true only for declared fetchers
  allowFilesystem: boolean;     // default false; M6 builtins: false
  destructive: boolean;         // default false; true ⇒ min APPROVAL_REQUIRED
}

// 6b. IMPLEMENTATION (handler, registered separately)
type ToolHandler = (input: unknown, ctx: ToolHandlerContext) => Promise<unknown>;
interface ToolHandlerContext {
  toolId: st
...[truncated 21150 chars]