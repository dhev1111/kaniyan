# M7 — Project Factory Design Document

> Version: 1.0.0 | Status: Design | Author: KANIYAN Engineering
> Date: 2026-09-15 | Scope: M7 Milestone Design-Only

---

## 1. Executive Summary

The M7 Project Factory is a **design-only** specification for a deterministic, validated, and reversible project scaffold system for the KANIYAN project. It provides a declarative mechanism for creating, customizing, and tearing down project blueprints called *projects* from predefined templates.

The factory acts as the outermost orchestration layer for KANIYAN development workflows, turning abstract project descriptors into fully wired codebases with deterministic structure, wiring, and validation. It consumes the M5.10 Memory Facade and the M6 Capability Plane exclusively — it never directly invokes tools, bypasses authorization, or accesses the underlying memory store.

**Core principle**: KANIYAN remains one unified AI from the user's perspective. M7 is one internal capability of that unified intelligence: KANIYAN → Project Factory → projects/tasks/checkpoints/artifacts.

**M7 does NOT implement**: agent spawning, AI employees, multi-agent orchestration, browser automation, self-modification, or any M8+ feature.

---

## 2. Current Repository Inspection

### 2.1 Project Structure

The KANIYAN project is a Next.js 15 / React 19 / TypeScript 5.8 strict application running in an Android/PRoot environment. Key conventions:

- **Path alias**: `@/*` maps to `./src/*` (configured in `tsconfig.json`)
- **Test framework**: Jest with `ts-jest`, `--passWithNoTests`
- **Type checking**: `tsc --noEmit`
- **Linting**: `next lint` / ESLint 9
- **Build**: `next build` (Hangs in Android env; one successful verification during M6)

### 2.2 Existing Type System

`src/lib/types.ts` defines the core types:

| Type | Purpose |
|---|---|
| `Project` | Core project entity with `id`, `name`, `status`, `priority`, `workspacePath`, `memoryNamespace`, `securityPolicy` |
| `ProjectStatus` | Union: `"idea" \| "research" \| "specification" \| "architecture" \| "development" \| "testing" \| "security" \| "review" \| "deployment" \| "monitoring" \| "archived"` |
| `Task` | Core task entity with `id`, `projectId`, `status`, `dependencies`, `retryCount`, `maxRetries` |
| `TaskStatus` | Union: `"pending" \| "queued" \| "assigned" \| "running" \| "paused" \| "completed" \| "failed" \| "cancelled" \| "retrying"` |
| `AuditEvent` | Audit record with `id`, `action`, `entityType`, `entityId`, `actor`, `details`, `metadata`, `riskLevel`, `timestamp` |
| `AuditAction` | Union of action strings including `"project.create"`, `"project.update"`, `"project.delete"`, `"task.create"`, `"task.assign"`, `"task.complete"`, `"task.fail"`, `"capability.register"`, `"capability.execute"`, `"capability.approval"` |
| `SecurityPolicy` | Security policy with `permissions`, `defaultEffect`, `selfModification` |
| `PermissionAction` | `"allow" \| "deny" \| "ask"` |

### 2.3 InMemoryStore

`src/lib/store.ts` provides `InMemoryStore` with:

- `projects: Map<string, Project>`
- `agents: Map<string, Agent>`
- `tasks: Map<string, Task>`
- `auditEvents: Map<string, AuditEvent>`
- CRUD operations with automatic audit event emission
- `createProject()`, `getProject()`, `updateProject()`, `deleteProject()`
- `createTask()`, `getTask()`, `getTasksByProject()`
- `addAuditEvent()`

### 2.4 Control Plane

`src/lib/control-plane/` provides:

- **`state-machine.ts`**: Deterministic transition tables for `AgentState`, `TaskState`, `RunState` with `validateTaskTransition(from, to)` returning `{ valid: boolean; error?: string }`
- **`types.ts`**: `TaskDefinition`, `AgentDefinition`, `AgentInstance`, `Run`, `TaskState`, `RunState`, `RetryPolicy`, `ToolPermission`
- **`registry.ts`**: `AgentRegistry` class with `registerDefinition()`, `spawnInstance()`, `transitionInstance()`, `assignTask()`
- **`executor.ts`**: `MockExecutor`, `registerExecutor()`, `initializeDefaultExecutors()`
- **`events.ts`**: `EventBus` class with `emit()`, `on()`, `getEvents()`
- **`task-queue.ts`**: `TaskQueue` class with `createTask()`, `transitionTask()`, `enqueueTask()`, `retryTask()`
- **`orchestrator.ts`**: `Orchestrator` class with `submitTask()`, `assignTask()`

### 2.5 M5 Memory Facade

`src/lib/memory/api/` provides:

- **`facade.ts`**: `createMemoryFacade(store)` returning `MemoryFacade` with `recall()`, `ingest()`, `get()`, `revise()`, `transitionLifecycle()`, `runMaintenance()`
- **`types.ts`**: `MemoryFacade`, `MemoryApiResult<T>`, `MemoryOperationContext`, `ResolvedMemoryOperationContext`, `MemoryAuditMetadata`, `MemoryApiErrorCode`
- **`validation.ts`**: `validateOperationContext()`, `validateRecallRequest()`, `validateIngestRequest()`, `validateReviseInput()`, `validateLifecycleInput()`
- **`index.ts`**: Re-exports the facade and types

Memory uses the M5.10 facade exclusively. No direct store access.

### 2.6 M6 Capability Plane

`src/lib/capabilities/` provides:

- **`types.ts`**: `CapabilityPermission` (string alias), `SkillDefinition`, `ToolDefinition`, `ToolHandler`, `ExecutionContext`, `CapabilityResult<T>`, `CapabilityError`, `ExecutionPolicy`, `ExecutionCategory`
- **`limits.ts`**: `M6_LIMITS` with all capability plane bounds
- **`policy.ts`**: `evaluatePolicy()`, `classifyExecution()`, `isForbiddenCapability()`, `isUngrantablePermission()`, `normalizeToolId()`
- **`registry.ts`**: `CapabilityRegistry` with `registerSkill()`, `registerTool()`, `getTool()`, `registerMcpServer()`
- **`tools.ts`**: `validateToolDefinition()`, `validateStructSchema()`, `validateValueAgainstSchema()`
- **`skills.ts`**: `validateSkillDefinition()`, `resolveSkillClosure()`, `requiresApprovalForSkill()`
- **`approvals.ts`**: `ApprovalStore` with `issue()`, `resolve()`, `consume()`, `expireOverdue()`
- **`audit.ts`**: `AuditLog` with `append()`, `list()`, `toAuditEvent()`, `redactSecrets()`, `fingerprintValue()`
- **`execution.ts`**: `executeTool()`, `resumeExecution()`, `validateExecutionRequest()` with full pipeline: validate → lookup → authorize → approval gate → execute → validate output → sanitize → cap → audit
- **`memory.ts`**: `createMemoryToolDefinitions()`, `createMemoryToolHandlers()`, `createMemoryBindings()`
- **`mcp/`**: `McpAdapter` interface, `MockMcpAdapter`, `validateMcpServerDefinition()`, `sanitizeMcpOutput()`, `registerMcpTool()`
- **`index.ts`**: Barrel exports

### 2.7 Learning, LLM, Research

- **`src/lib/learning/`**: `LearningMemory` class for structured learning records, `evaluate.ts`, `evolution.ts`, `retrieval.ts`, `scoring.ts`
- **`src/lib/llm/`**: `LLMRegistry`, `LLMExecutor`, `LLMManager`, providers, router, types
- **`src/lib/research/`**: `ResearchPipeline`, `ResearchRepository`, `ResearchService`, `ResearchJob` types, adapters

### 2.8 Test Conventions

- Tests live in `__tests__/` directories beside source files
- Use `@/lib/...` path aliases
- Shared fixtures in `__tests__/fixtures.ts`
- Pattern: `describe("M6 – ...", () => { it("...", () => { expect(...).toEqual(...); }) })`
- `npx jest --passWithNoTests` runs all tests
- 723/723 tests pass (612 pre-existing + 111 M6)

### 2.9 Key Design Decisions from Inspection

1. **No `src/lib/projects/` exists** — M7 will create it
2. **`CapabilityPermission` is a `string` alias** with runtime atom-shape enforcement
3. **`AuditAction` union is extended** with new variants as needed
4. **`M6_LIMITS` pattern** is the model for M7 limits
5. **`EventBus` from control-plane** is used for audit/observability
6. **`InMemoryStore` is the current persistence** — no external database
7. **No new dependencies** are added for M6 or M7
8. **Deterministic state transitions** are the pattern for all state machines
9. **Validation-first approach**: all validation returns `ValidationIssue[]`, never throws for domain input
10. **`generateId()` and `nowISO()`** are standard helper patterns

---

## 3. M5 Integration

M7 consumes the M5.10 Memory Facade for all memory operations. The facade is the sole boundary between M7 and M5 memory.

### 3.1 M5 Memory Operations Used by M7

| M7 Operation | M5 Facade Method | Purpose |
|---|---|---|
| Recall prior project context | `facade.recall()` | Retrieve validated knowledge, project history |
| Store validated project information | `facade.ingest()` | Persist project results, decisions |
| Get memory by ID | `facade.get()` | Retrieve specific memory references |
| Revise memory | `facade.revise()` | Update memory with project-derived knowledge |
| Lifecycle transitions | `facade.transitionLifecycle()` | Manage memory status transitions |
| Maintenance | `facade.runMaintenance()` | Memory store maintenance |

### 3.2 Memory Binding Rules

- **M7 owns project state**. M5 owns memory.
- **PROJECT STATE ≠ LONG-TERM MEMORY**. M7 must not confuse the two.
- All memory writes flow through the M5.10 facade: `M7 result → M5.10 facade`.
- Memory records preserve: `projectId`, `taskId`, `provenance`, `capability version`, `timestamp`, `result metadata`.
- M7 never accesses the underlying `MemoryStore` directly.
- M7 does **not** implement M10 learning.

### 3.3 Memory Operation Context

Every M5 facade call includes a `MemoryOperationContext` with:

- `operationId`: Deterministic hash of the operation
- `actor`: The entity performing the operation
- `source`: The subsystem (`"project-factory"`)
- `correlationId`: Links related operations
- `provenance`: Origin of the data
- `requestedAt`: ISO timestamp

---

## 4. M6 Integration

M7 consumes the M6 Capability Plane for all capability invocation, permission checks, approval workflows, and audit logging.

### 4.1 Architecture: M7 Task → M6 Capability

```
M7 Task
  ↓
Capability Request
  ↓
M6 Registry (CapabilityRegistry)
  ↓
M6 Authorization (evaluatePolicy)
  ↓
Approval if required (ApprovalStore)
  ↓
M6 Executor (executeTool)
  ↓
Result
  ↓
M7 Task State
```

### 4.2 M6 Components Consumed by M7

| M7 Need | M6 Component | Usage |
|---|---|---|
| Capability lookup | `CapabilityRegistry` | Find skills, tools, MCP servers |
| Permission evaluation | `evaluatePolicy()` | Determine ALLOW/DENY/ASK |
| Forbidden capability check | `isForbiddenCapability()` | Reject forbidden capabilities |
| Approval tickets | `ApprovalStore` | Issue, resolve, consume approvals |
| Execution | `executeTool()` | Execute tools through the M6 pipeline |
| Audit logging | `AuditLog` | Record capability operations |
| Memory tools | `createMemoryToolDefinitions()` | Memory recall/ingest tools |
| Policy evaluation | `classifyExecution()` | Categorize execution as SAFE/APPROVAL_REQUIRED/FORBIDDEN |

### 4.3 M6 Rules M7 Must Follow

1. **M7 must NEVER directly invoke arbitrary tools.** All tool execution goes through `executeTool()`.
2. **M7 must NEVER bypass M6 authorization.** Every capability request is evaluated by `evaluatePolicy()`.
3. **M7 cannot grant permissions.** Project/task definitions are not permissions.
4. **A project cannot self-authorize.** `SECURITY-SENSITIVE`, `DEPLOYMENT`, `SELF-MODIFICATION`, or any M6-forbidden capability is prohibited.
5. **The existing M6 deterministic policy engine is reused.** No new policy engine is created.
6. **`CapabilityPermission` remains a `string` alias** with runtime atom-shape enforcement.

### 4.4 M6 Audit Integration

M7 reuses the M6 `AuditLog` class for capability-specific audit entries. M7-specific audit events use adapted action names following the existing `AuditAction` convention.

---

## 5. Project Factory Goals

1. **Deterministic project creation**: Same descriptor → identical project structure
2. **Schema validation before execution**: Zero invalid descriptors processed
3. **Atomic create + teardown**: No partial projects survive failure
4. **Composability via template fragments**: Reusable project templates
5. **Audit trail for all operations**: 100% of create/update/teardown events logged
6. **M6 capability integration**: All capabilities go through the M6 plane
7. **M5 memory integration**: All memory operations go through the M5 facade
8. **Checkpoint-based recovery**: Projects survive process termination
9. **Deterministic DAG validation**: Project plans are validated directed acyclic graphs
10. **Mobile-first design**: Android process termination, battery limits, offline operation

---

## 6. Non-Goals

- The factory does **not** compile or run generated code
- The factory does **not** manage runtime state of deployed projects
- The factory does **not** provide a web UI for project browsing
- The factory does **not** implement agent spawning or AI employees
- The factory does **not** implement browser automation, computer control, or multimodal runtime
- The factory does **not** implement autonomous learning, skill mastery, or self-healing
- The factory does **not** implement self-modification or source-code generation for KANIYAN itself
- The factory does **not** implement background workers
- The factory does **not** add new external dependencies
- The factory does **not** create a mandatory cloud backend

---

## 7. Project Lifecycle

The project lifecycle is:

```
USER GOAL
    ↓
PROJECT
    ↓
PLAN
    ↓
TASK DAG
    ↓
CHECKPOINT
    ↓
EXECUTE
    ↓
OBSERVE
    ↓
VALIDATE
    ↓
ARTIFACT
    ↓
RESULT
    ↓
CHECKPOINT / RESUME
```

M7 provides the project/workflow substrate. It does NOT create AI employees.

### 7.1 Lifecycle Phases

| Phase | Description | State |
|---|---|---|
| **Define** | Create a project descriptor | DRAFT |
| **Plan** | Resolve fragments, build DAG | PLANNED |
| **Ready** | Validate all preconditions | READY |
| **Execute** | Run task DAG | RUNNING |
| **Pause** | Suspend execution | PAUSED |
| **Complete** | All tasks successful | COMPLETED |
| **Cancel** | Abort execution | CANCELLED |
| **Archive** | Preserve completed project | ARCHIVED |

---

## 8. Project State Machine

### 8.1 States

```typescript
export type ProjectState =
  | "draft"
  | "planned"
  | "ready"
  | "running"
  | "paused"
  | "waiting_approval"
  | "blocked"
  | "failed"
  | "completed"
  | "cancelled"
  | "archived";
```

### 8.2 Valid Transitions

```typescript
const PROJECT_TRANSITIONS: Record<ProjectState, ProjectState[]> = {
  draft: ["planned"],
  planned: ["ready", "cancelled"],
  ready: ["running"],
  running: ["paused", "blocked", "failed", "completed", "cancelled"],
  paused: ["running", "cancelled"],
  waiting_approval: ["ready", "cancelled"],
  blocked: ["ready", "cancelled", "failed"],
  failed: ["draft", "planned"],
  completed: ["archived"],
  cancelled: ["archived"],
  archived: [],
};
```

### 8.3 Transition Validation

```typescript
export function validateProjectTransition(
  current: ProjectState,
  next: ProjectState
): { valid: boolean; error?: string } {
  const allowed = PROJECT_TRANSITIONS[current] ?? [];
  if (allowed.includes(next)) {
    return { valid: true };
  }
  return {
    valid: false,
    error: `Invalid project transition: ${current} → ${next}. Allowed: ${allowed.join(", ")}`,
  };
}
```

### 8.4 Determinism

Invalid transitions must fail deterministically. The state transition function is pure: same input always produces same output. No randomness, no clock dependency, no model output bypass.

---

## 9. Project Definition

### 9.1 Project Contract

```typescript
export interface Project {
  readonly projectId: string;
  readonly projectVersion: string;
  readonly name: string;
  readonly goal: string;
  readonly description: string;
  readonly status: ProjectState;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly provenance: ProjectProvenance;
  readonly plan?: ProjectPlan;
  readonly fragments: string[];
  readonly constraints: ProjectConstraints;
  readonly config: ProjectConfig;
}
```

### 9.2 Identifier Limits

| Field | Type | Limit | Format |
|---|---|---|---|
| `projectId` | `string` | ≤ 128 chars | `[a-z0-9][a-z0-9-]{2,126}[a-z0-9]` |
| `projectVersion` | `string` | ≤ 32 chars | Semver: `major.minor.patch` |
| `name` | `string` | ≤ 128 chars | Non-empty |
| `goal` | `string` | ≤ 2048 chars | Non-empty |
| `description` | `string` | ≤ 4096 chars | Optional |

### 9.3 Immutable vs Mutable Fields

**Immutable after creation**:
- `projectId`
- `projectVersion`
- `createdAt`
- `provenance`

**Mutable**:
- `status`
- `updatedAt`
- `plan`
- `fragments` (with constraints)
- `constraints`
- `config`

### 9.4 Provenance

```typescript
export interface ProjectProvenance {
  readonly descriptorHash: string;  // SHA-256 of the descriptor JSON
  readonly fragmentNames: string[];
  readonly createdBy: string;
  readonly operationId: string;
  readonly source: "project-factory";
  readonly timestamp: string;
}
```

---

## 10. Task Model

### 10.1 Task Contract

```typescript
export interface Task {
  readonly taskId: string;
  readonly projectId: string;
  readonly taskVersion: string;
  readonly title: string;
  readonly description: string;
  readonly inputs: TaskInput[];
  readonly expectedOutputs: TaskOutput[];
  readonly dependencies: string[];  // taskId references
  readonly successCriteria: SuccessCriteria;
  readonly status: TaskStatus;
  readonly capabilityReference: CapabilityReference;
  readonly resourceLimits: TaskResourceLimits;
  readonly retryPolicy: RetryPolicy;
  readonly timeout: number;  // ms
  readonly checkpointReference: string | null;
  readonly artifactReferences: string[];
  readonly provenance: TaskProvenance;
  readonly createdAt: string;
  readonly updatedAt: string;
}
```

### 10.2 Task Status

```typescript
export type TaskStatus =
  | "pending"
  | "queued"
  | "assigned"
  | "running"
  | "paused"
  | "waiting_approval"
  | "blocked"
  | "failed"
  | "completed"
  | "cancelled"
  | "retrying";
```

### 10.3 Task Validation

- `taskId` must match `[a-z0-9][a-z0-9-]{2,62}[a-z0-9]`
- `projectId` must reference an existing project
- `dependencies` must reference valid task IDs within the same project
- `timeout` must be ≤ `M7_LIMITS.MAX_EXECUTION_TIME`
- `retryPolicy.maxRetries` must be ≤ `M7_LIMITS.MAX_RETRIES`
- All fields must be validated before the task enters the DAG

### 10.4 Future Agent Assignment Extension Point

A future agent assignment may be represented only as an extension point:

```typescript
export interface TaskAgentExtension {
  // Reserved for M8 agent assignment
  readonly agentId?: string;
  readonly assignedAt?: string;
}
```

M7 does NOT implement agent spawning or AI employee management.

---

## 11. Task DAG

### 11.1 DAG Requirements

The project plan must be a directed acyclic graph with:

1. **Unique task IDs**: No duplicate task IDs within a project
2. **Explicit dependencies**: Each task declares its dependencies by taskId
3. **Cycle detection**: Cyclic dependencies are rejected deterministically
4. **Self-dependency rejection**: A task cannot depend on itself
5. **Missing dependency rejection**: All referenced dependencies must exist
6. **Duplicate dependency rejection**: No duplicate dependency edges
7. **Bounded graph size**: `MAX_TASKS_PER_PROJECT` ≤ 500
8. **Deterministic topological ordering**: Identical valid input produces deterministic ordering
9. **No model bypass**: No model output may bypass DAG validation

### 11.2 DAG Validation

```typescript
export interface DAGValidationResult {
  readonly valid: boolean;
  readonly errors: string[];
  readonly topologicalOrder: string[];  // Empty if invalid
}

export function validateDAG(tasks: Task[]): DAGValidationResult {
  const errors: string[] = [];
  const taskIds = new Set(tasks.map((t) => t.taskId));
  const inDegree = new Map<string, number>();
  const adjacency = new Map<string, string[]>();

  // Check self-dependencies
  for (const task of tasks) {
    if (task.dependencies.includes(task.taskId)) {
      errors.push(`Task ${task.taskId}: self-dependency detected`);
    }
  }

  // Check missing dependencies
  for (const task of tasks) {
    for (const dep of task.dependencies) {
      if (!taskIds.has(dep)) {
        errors.push(`Task ${task.taskId}: missing dependency ${dep}`);
      }
    }
  }

  // Check duplicate dependencies
  for (const task of tasks) {
    const seen = new Set<string>();
    for (const dep of task.dependencies) {
      if (seen.has(dep)) {
        errors.push(`Task ${task.taskId}: duplicate dependency ${dep}`);
      }
      seen.add(dep);
    }
  }

  // Build adjacency and in-degree maps
  for (const task of tasks) {
    if (!inDegree.has(task.taskId)) inDegree.set(task.taskId, 0);
    for (const dep of task.dependencies) {
      if (!adjacency.has(dep)) adjacency.set(dep, []);
      adjacency.get(dep)!.push(task.taskId);
      inDegree.set(task.taskId, (inDegree.get(task.taskId) ?? 0) + 1);
    }
  }

  // Kahn's algorithm for topological sort + cycle detection
  const queue: string[] = [];
  for (const [id, degree] of inDegree) {
    if (degree === 0) queue.push(id);
  }
  queue.sort(); // Deterministic tie-breaking

  const order: string[] = [];
  while (queue.length > 0) {
    const current = queue.shift()!;
    order.push(current);
    const neighbors = adjacency.get(current) ?? [];
    neighbors.sort();
    for (const neighbor of neighbors) {
      const newDegree = (inDegree.get(neighbor) ?? 0) - 1;
      inDegree.set(neighbor, newDegree);
      if (newDegree === 0) queue.push(neighbor);
    }
    queue.sort(); // Deterministic tie-breaking
  }

  if (order.length !== taskIds.size) {
    errors.push("Cycle detected in task DAG");
    return { valid: false, errors, topologicalOrder: [] };
  }

  if (tasks.length > M7_LIMITS.MAX_TASKS_PER_PROJECT) {
    errors.push(`Task count exceeds ${M7_LIMITS.MAX_TASKS_PER_PROJECT}`);
    return { valid: false, errors, topologicalOrder: [] };
  }

  return { valid: errors.length === 0, errors, topologicalOrder: order };
}
```

### 11.3 Deterministic Ordering

Kahn's algorithm with alphabetical tie-breaking ensures deterministic topological ordering. Identical valid input always produces the same ordering.

---

## 12. Dependency Rules

### 12.1 Dependency Types

| Type | Description | Propagation |
|---|---|---|
| **Hard** | Task B cannot start until Task A succeeds | Block B if A fails |
| **Soft** | Task B prefers A succeeds but can run independently | Warning only |
| **Conditional** | Dependency only applies if condition is met | Evaluated at runtime |

### 12.2 Dependency Failure Behavior

When a dependency fails:

1. **Hard dependency**: Dependent task transitions to `"blocked"` then `"failed"` if dependency cannot be resolved
2. **Soft dependency**: Dependent task may proceed with a warning recorded in audit
3. **Conditional dependency**: Evaluated at runtime; if condition is false, dependency is ignored

### 12.3 Dependency Propagation

- Failure propagates through hard dependencies deterministically
- Blocked tasks are not eligible for scheduling
- The DAG validator identifies all tasks affected by a failed dependency
- Audit records capture the propagation chain

---

## 13. Task Scheduling

### 13.1 Scheduling Rules

1. A task is schedulable only when ALL dependencies are `"completed"`
2. The task's `status` must be `"pending"` or `"queued"`
3. The project's status must be `"running"`
4. The task's capability must be available and permitted
5. Required approvals must be valid
6. Resource budget must be available

### 13.2 Scheduling Algorithm

```typescript
export function getReadyTasks(tasks: Task[], projectStatus: ProjectState): Task[] {
  if (projectStatus !== "running") return [];

  return tasks
    .filter((t) => t.status === "pending" || t.status === "queued")
    .filter((t) => t.dependencies.every((depId) => {
      const dep = taskMap.get(depId);
      return dep && dep.status === "completed";
    }))
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}
```

### 13.3 Deterministic Scheduling

Tasks are sorted by `createdAt` timestamp for deterministic ordering. No model output may override scheduling decisions.

---

## 14. Checkpoint Architecture

### 14.1 Checkpoint Purpose

Checkpoints support recovery from:

- App termination
- Process crash
- Android restart
- Network loss
- Capability failure
- Approval waiting
- User pause
- Resource exhaustion

### 14.2 Checkpoint Contract

```typescript
export interface Checkpoint {
  readonly checkpointId: string;
  readonly projectId: string;
  readonly projectVersion: string;
  readonly taskStates: Map<string, TaskStatus>;  // taskId → status
  readonly completedTasks: string[];
  readonly pendingTasks: string[];
  readonly recoverableExecutionState: string | null;  // Serialized, bounded
  readonly artifactReferences: string[];
  readonly approvalReferences: string[];
  readonly capabilityVersions: Map<string, number>;  // capabilityId → version
  readonly memoryReferences: string[];
  readonly timestamp: string;
  readonly provenance: CheckpointProvenance;
  readonly integrityHash: string;  // SHA-256 of canonical representation
  readonly previousCheckpointId: string | null;
}
```

### 14.3 Checkpoint Creation

Checkpoints are created at safe boundaries:

1. After project creation
2. After each completed task batch
3. Before and after approval gates
4. Before and after execution phases
5. On user pause
6. On any error that may require recovery

### 14.4 Checkpoint Size Limits

- `MAX_CHECKPOINT_SIZE`: 10 MB per checkpoint
- `MAX_RECOVERABLE_EXECUTION_STATE_CHARS`: 4096 chars
- Checkpoints are bounded by `M7_LIMITS.MAX_CHECKPOINT_SIZE`
- Checkpoint storage uses the existing `InMemoryStore` pattern

---

## 15. Resume Architecture

### 15.1 Resume Operation

```typescript
export function resumeProject(projectId: string): ResumeResult {
  // 1. Load latest valid checkpoint
  // 2. Verify integrity
  // 3. Verify project version
  // 4. Verify capability versions
  // 5. Reconstruct task state
  // 6. Identify incomplete tasks
  // 7. Revalidate dependencies
  // 8. Revalidate permissions
  // 9. Revalidate approvals
  // 10. Continue only from a safe boundary
}
```

### 15.2 Resume Steps

1. **Load latest valid checkpoint**: Retrieve the most recent checkpoint from the project store
2. **Verify integrity**: Recompute SHA-256 hash and compare with stored `integrityHash`. Corrupt checkpoints fail closed.
3. **Verify project version**: Ensure the checkpoint's `projectVersion` matches the current project version
4. **Verify capability versions**: Ensure all referenced capability versions still exist and are valid
5. **Reconstruct task state**: Rebuild task status map from checkpoint data
6. **Identify incomplete tasks**: Find all tasks not in `"completed"` or `"cancelled"` state
7. **Revalidate dependencies**: Re-run DAG validation on incomplete tasks
8. **Revalidate permissions**: Re-evaluate all permissions through the M6 policy engine
9. **Revalidate approvals**: Check all approval tickets for expiration and validity
10. **Continue from safe boundary**: Resume only from a verified checkpoint boundary

### 15.3 Never Blindly Resume

No in-memory state is blindly resumed. Every checkpoint must pass all verification steps before execution continues.

---

## 16. Artifact Architecture

### 16.1 Artifact Contract

```typescript
export interface Artifact {
  readonly artifactId: string;
  readonly projectId: string;
  readonly taskId: string;
  readonly artifactVersion: string;
  readonly type: ArtifactType;
  readonly reference: string;  // Location reference, not direct filesystem access
  readonly size: number;
  readonly contentHash: string;  // SHA-256
  readonly createdAt: string;
  readonly provenance: ArtifactProvenance;
  readonly integrityStatus: "valid" | "invalid" | "unknown";
  readonly parentArtifactId: string | null;
}
```

### 16.2 Artifact Types

| Type | Description |
|---|---|
| `"source"` | Generated source code |
| `"report"` | Analysis or generated report |
| `"test-result"` | Test execution results |
| `"documentation"` | Generated documentation |
| `"structured-output"` | Structured data output |
| `"configuration-draft"` | Configuration file draft |

### 16.3 Artifact Constraints

- `MAX_ARTIFACT_SIZE`: 10 MB per artifact
- `MAX_ARTIFACT_COUNT`: 200 per project
- Artifact references are logical references, not direct filesystem paths
- No unrestricted filesystem access
- Artifacts are stored through the M5 Memory Facade or equivalent bounded storage

---

## 17. Artifact Integrity

### 17.1 Integrity Verification

Artifacts must be verifiable through:

1. **Content hash**: SHA-256 of the artifact content
2. **Size**: Byte count of the artifact
3. **Type**: Artifact type from the defined set
4. **Producer task**: The taskId that produced the artifact
5. **Producer capability version**: The capability version used
6. **Provenance**: Origin information

### 17.2 Hash Mismatch Handling

Hash mismatch results in artifact rejection:

```typescript
export function verifyArtifactIntegrity(artifact: Artifact, content: string): { valid: boolean; error?: string } {
  const computedHash = sha256(content);
  if (computedHash !== artifact.contentHash) {
    return { valid: false, error: `Artifact ${artifact.artifactId}: hash mismatch` };
  }
  if (Buffer.byteLength(content) !== artifact.size) {
    return { valid: false, error: `Artifact ${artifact.artifactId}: size mismatch` };
  }
  return { valid: true };
}
```

### 17.3 Filename vs Identity

Artifacts are identified by `artifactId` (hash-based), NOT by filenames. Filenames are metadata only.

---

## 18. Artifact Versioning

### 18.1 Immutable/Versioned Handling

- Artifacts are immutable once created
- New versions produce new `artifactId` with `parentArtifactId` referencing the previous version
- Known-good artifacts remain recoverable
- No silent overwriting of important artifacts

### 18.2 Version Chain

```typescript
export interface ArtifactVersionChain {
  readonly rootArtifactId: string;
  readonly versionChain: string[];  // artifactId[] in version order
  readonly knownGood: string;  // Last known-good artifactId
}
```

### 18.3 Recovery

If a new artifact version fails validation, the previous known-good version remains available for recovery.

---

## 19. M6 Capability Integration

### 19.1 Architecture

```
M7 Task
  ↓
Capability Request
  ↓
M6 Registry
  ↓
M6 Authorization
  ↓
Approval if required
  ↓
M6 Executor
  ↓
Result
  ↓
M7 Task State
```

### 19.2 M7 Capability Invocation Rules

1. **M7 MUST consume M6.** All capability operations go through the M6 plane.
2. **M7 Task → Capability Request → M6 Registry → M6 Authorization → Approval → M6 Executor → Result → M7 Task State**
3. **M7 must NEVER directly invoke arbitrary tools.**
4. **M7 must NEVER bypass M6 authorization.**
5. **The M6 deterministic policy engine is reused** (`evaluatePolicy`, `classifyExecution`, `isForbiddenCapability`).

### 19.3 Capability Request Format

```typescript
export interface ProjectCapabilityRequest {
  readonly projectId: string;
  readonly taskId: string;
  readonly capabilityId: string;
  readonly capabilityVersion: number;
  readonly input: unknown;
  readonly permissions: CapabilityPermission[];
  readonly approvalId?: string;
  readonly operationId: string;
  readonly caller: string;
  readonly online: boolean;
}
```

### 19.4 Capability Result Handling

Capability results flow back to M7 task state:

- `ok: true` → Task status updates to `"completed"` or progresses
- `ok: false` with error code → Task status updates based on error class
- `ok: false` with `APPROVAL_REQUIRED` → Task status becomes `"waiting_approval"`
- `ok: false` with `PERMISSION_DENIED` → Task status becomes `"blocked"`

---

## 20. Permission Integration

### 20.1 M7 Cannot Grant Permissions

- Project/task definitions are NOT permissions
- Model output is NOT permission
- A project cannot self-authorize

### 20.2 Forbidden Capabilities

The following capabilities are forbidden for project self-authorization:

- `SECURITY-SENSITIVE`
- `DEPLOYMENT`
- `SELF-MODIFICATION`
- Any M6-forbidden capability (`terminal`, `shell`, `exec`, `deploy`, `secret`, `self-modify`, `security-root`, `eval`, `function-constructor`)

### 20.3 Reusing M6 Policy Engine

M7 reuses the existing M6 deterministic policy engine:

- `evaluatePolicy(policy, callerPermissions, tool)` → `PolicyEvaluation`
- `isForbiddenCapability(toolId)` → `boolean`
- `isUngrantablePermission(permission)` → `boolean`
- `matchPermission(policy, permission)` → `PermissionAction`
- `classifyExecution({ tool, policyEffect, trust })` → `ExecutionCategory`

### 20.4 Permission Validation

Every project definition's required capabilities are validated against the M6 registry:

```typescript
export function validateProjectCapabilities(
  project: Project,
  registry: CapabilityRegistry
): { valid: boolean; errors: string[] } {
  const errors: string[] = [];
  for (const cap of project.config.requiredCapabilities) {
    if (!registry.has(cap)) {
      errors.push(`unknown capability: ${cap}`);
    }
  }
  for (const cap of project.config.forbiddenCapabilities) {
    if (isUngrantablePermission(cap)) {
      errors.push(`ungrantable capability in project definition: ${cap}`);
    }
  }
  return { valid: errors.length === 0, errors };
}
```

---

## 21. Approval Integration

### 21.1 Approval Workflow

```
TASK
 ↓
WAITING_APPROVAL
 ↓
approval ticket
 ↓
checkpoint
 ↓
application/process may stop
 ↓
resume
```

### 21.2 Approval Contract

```typescript
export interface ProjectApproval {
  readonly approvalId: string;
  readonly projectId: string;
  readonly taskId: string;
  readonly capabilityId: string;
  readonly toolId: string;
  readonly inputFingerprint: string;
  readonly requester: string;
  readonly status: ApprovalStatus;
  readonly createdAt: string;
  readonly expiresAt: string;
  readonly approvalRecord?: ApprovalRecord;
}
```

### 21.3 Approval Properties

| Property | Description |
|---|---|
| **Expiration** | Approvals expire after `MAX_APPROVAL_TTL_MS` (3,600,000 ms default) |
| **Approval identity** | Approver must differ from requester (no self-approval) |
| **Scoped approval** | Approval is scoped to exact tool/version/action/fingerprint |
| **Replay prevention** | Approvals are consumed exactly once |
| **Stale approval rejection** | Expired approvals are rejected at resume time |
| **Resume-time revalidation** | All approvals are revalidated before resume |

### 21.4 Approval Lifecycle

1. Task requires approval → status becomes `"waiting_approval"`
2. Approval ticket issued via `ApprovalStore.issue()`
3. Approval ticket stored in checkpoint
4. Process may stop
5. External approver resolves ticket via `ApprovalStore.resolve()`
6. If approved, ticket consumed via `ApprovalStore.consume()`
7. Task resumes execution

### 21.5 Never Treat Expired Approval as Valid

Expired approvals are rejected at all stages. `ApprovalStore.get()` automatically transitions pending tickets to `"expired"` when `now >= expiresAt`.

---

## 22. Memory Integration

### 22.1 M5.10 Memory Facade Only

M7 uses ONLY the M5.10 Memory Facade. It never accesses the underlying memory store directly.

```typescript
import { createMemoryFacade, type MemoryFacade } from "@/lib/memory/api";
```

### 22.2 Memory Operations

| M7 Operation | Facade Method | Context |
|---|---|---|
| Recall prior project context | `facade.recall()` | `{ source: "project-factory", provenance: "project-factory/recall" }` |
| Store validated project information | `facade.ingest()` | `{ source: "project-factory", provenance: "project-factory/ingest" }` |
| Get memory by ID | `facade.get()` | `{ source: "project-factory" }` |
| Store project results | `facade.ingest()` | `{ source: "project-factory", provenance: "project-factory/result" }` |

### 22.3 Memory Boundaries

- **PROJECT STATE ≠ LONG-TERM MEMORY**
- M7 owns project state
- M5 owns memory
- Do not create another memory system
- Memory provides: prior project context, validated knowledge, previous decisions, project history, relevant information

### 22.4 Memory Write Format

If validated project information is stored in M5:

```
M7 result
  ↓
M5.10 facade.ingest()
```

Preserved fields in memory records:
- `projectId`
- `taskId`
- `provenance`
- `capability version`
- `timestamp`
- `result metadata`

---

## 23. Provenance

### 23.1 Provenance Chain

Every artifact, checkpoint, and project carries provenance:

```typescript
export interface Provenance {
  readonly operationId: string;
  readonly source: "project-factory";
  readonly actor: string;
  readonly timestamp: string;
  readonly descriptorHash: string;
  readonly fragmentNames: string[];
  readonly capabilityVersions: Map<string, number>;
  readonly memoryReferences: string[];
  readonly previousOperationId?: string;
}
```

### 23.2 Provenance Preservation

- Provenance is immutable once created
- Provenance chains link related operations
- Provenance is included in all audit entries
- Provenance is verified during checkpoint restore

---

## 24. Audit Events

### 24.1 Audit Integration

M7 reuses the existing M6 `AuditLog` class and the existing `AuditEvent` type from `src/lib/types.ts`. New `AuditAction` variants are added to the existing union.

### 24.2 M7 Audit Action Variants

```typescript
// Extension to src/lib/types.ts AuditAction union

type AuditAction =
  | ...existing variants...
  | "project.create"
  | "project.update"
  | "project.plan.accepted"
  | "project.task.created"
  | "project.task.started"
  | "project.task.completed"
  | "project.task.failed"
  | "project.task.retried"
  | "project.task.cancelled"
  | "project.checkpoint.created"
  | "project.checkpoint.restored"
  | "project.paused"
  | "project.resumed"
  | "project.approval.waiting"
  | "project.cancelled"
  | "project.completed"
  | "project.artifact.created"
  | "project.artifact.rejected";
```

### 24.3 Important M7 Audit Events

| Event | Action | Fields |
|---|---|---|
| Project created | `"project.create"` | `projectId`, `descriptorHash`, `fragmentNames`, `actor` |
| Plan accepted | `"project.plan.accepted"` | `projectId`, `taskCount`, `dagValid`, `actor` |
| Task created | `"project.task.created"` | `projectId`, `taskId`, `dependencies`, `actor` |
| Task started | `"project.task.started"` | `projectId`, `taskId`, `capabilityId`, `actor` |
| Task completed | `"project.task.completed"` | `projectId`, `taskId`, `durationMs`, `actor` |
| Task failed | `"project.task.failed"` | `projectId`, `taskId`, `error`, `actor` |
| Task retried | `"project.task.retried"` | `projectId`, `taskId`, `retryCount`, `actor` |
| Task cancelled | `"project.task.cancelled"` | `projectId`, `taskId`, `actor` |
| Checkpoint created | `"project.checkpoint.created"` | `projectId`, `checkpointId`, `taskStates`, `actor` |
| Checkpoint restored | `"project.checkpoint.restored"` | `projectId`, `checkpointId`, `integrityVerified`, `actor` |
| Project paused | `"project.paused"` | `projectId`, `reason`, `actor` |
| Project resumed | `"project.resumed"` | `projectId`, `checkpointId`, `actor` |
| Approval waiting | `"project.approval.waiting"` | `projectId`, `taskId`, `ticketId`, `actor` |
| Project cancelled | `"project.cancelled"` | `projectId`, `reason`, `actor` |
| Project completed | `"project.completed"` | `projectId`, `artifactCount`, `durationMs`, `actor` |
| Artifact created | `"project.artifact.created"` | `projectId`, `taskId`, `artifactId`, `type`, `actor` |
| Artifact rejected | `"project.artifact.rejected"` | `projectId`, `taskId`, `artifactId`, `reason`, `actor` |

### 24.4 Audit Storage

- Audit entries are stored in the `InMemoryStore` via `addAuditEvent()`
- Audit entries are also stored in the M6 `AuditLog` for capability-specific operations
- The audit log is bounded by `M6_LIMITS.MAX_AUDIT_RECORDS`

---

## 25. Failure Handling

### 25.1 Deterministic Failure Classes

```typescript
export type FailureClass =
  | "VALIDATION_FAILURE"
  | "DEPENDENCY_FAILURE"
  | "CAPABILITY_UNAVAILABLE"
  | "PERMISSION_DENIED"
  | "APPROVAL_REQUIRED"
  | "APPROVAL_EXPIRED"
  | "TIMEOUT"
  | "RESOURCE_LIMIT"
  | "ARTIFACT_INTEGRITY_FAILURE"
  | "CHECKPOINT_CORRUPTION"
  | "NETWORK_UNAVAILABLE"
  | "OFFLINE_ONLY_FAILURE"
  | "INTERNAL_ERROR";
```

### 25.2 Failure → Response Mapping

| Failure Class | Default Response | Override? |
|---|---|---|
| `VALIDATION_FAILURE` | FAIL | No |
| `DEPENDENCY_FAILURE` | BLOCK | No |
| `CAPABILITY_UNAVAILABLE` | RETRY | Only if retryable |
| `PERMISSION_DENIED` | FAIL | No |
| `APPROVAL_REQUIRED` | WAITING_APPROVAL | No |
| `APPROVAL_EXPIRED` | BLOCK | No |
| `TIMEOUT` | RETRY | Bounded by retry policy |
| `RESOURCE_LIMIT` | PAUSE | No |
| `ARTIFACT_INTEGRITY_FAILURE` | BLOCK | No |
| `CHECKPOINT_CORRUPTION` | FAIL (fail closed) | No |
| `NETWORK_UNAVAILABLE` | FAIL CLOSED | No |
| `OFFLINE_ONLY_FAILURE` | FAIL CLOSED | No |
| `INTERNAL_ERROR` | RETRY | Bounded |

### 25.3 Never Arbitrary Model-Selected Recovery

No model output may select a recovery action. The failure → response mapping is deterministic code. The model may propose; deterministic code disposes.

---

## 26. Retries

### 26.1 Bounded Retries

```typescript
export const M7_LIMITS = {
  MAX_TASK_RETRIES: 3,
  MAX_PROJECT_RETRIES: 2,
  MAX_EXECUTION_TIME: 300_000,  // 5 minutes
  MAX_TASKS_PER_PROJECT: 500,
  MAX_DEPENDENCY_DEPTH: 20,
  MAX_CHECKPOINT_SIZE: 10 * 1024 * 1024,  // 10 MB
  MAX_ARTIFACT_SIZE: 10 * 1024 * 1024,  // 10 MB
  MAX_ARTIFACT_COUNT: 200,
  MAX_RETRIES: 3,
  MAX_CONTEXT_SIZE: 4096,
} as const;
```

### 26.2 Retryable vs Non-Retryable Failures

**Retryable**: `CAPABILITY_UNAVAILABLE`, `TIMEOUT`, `INTERNAL_ERROR`
**Non-Retryable**: `PERMISSION_DENIED`, `APPROVAL_EXPIRED`, `ARTIFACT_INTEGRITY_FAILURE`, `CHECKPOINT_CORRUPTION`, `VALIDATION_FAILURE`, `DEPENDENCY_FAILURE`

### 26.3 Backoff

- Exponential backoff with `delayMs * backoffMultiplier`
- `MAX_DELAY_MS`: 30,000 ms
- `MIN_DELAY_MS`: 1,000 ms

### 26.4 Permission/Security Failures

Permission and security failures must NOT be blindly retried. They fail deterministically.

### 26.5 Never Retry Forever

All retries are bounded. `MAX_TASK_RETRIES: 3`, `MAX_PROJECT_RETRIES: 2`.

---

## 27. Cancellation

### 27.1 Project Cancellation

```
PROJECT CANCEL
 ↓
running tasks cancelled where safely possible
 ↓
dependent tasks blocked/cancelled
 ↓
checkpoint
 ↓
audit
```

### 27.2 Cancellation Rules

1. **Cancel running tasks**: Tasks in `"running"` state are transitioned to `"cancelled"` where safely possible
2. **Block dependent tasks**: Tasks that depend on a cancelled task transition to `"blocked"` then `"cancelled"`
3. **Create checkpoint**: A checkpoint is created documenting the cancellation state
4. **Emit audit events**: All cancellation actions are recorded
5. **Preserve audit history**: Cancellation must preserve all audit history
6. **Partial artifacts**: Partially created artifacts have explicit status (`"incomplete"`)

### 27.3 Cancellation Flow

```typescript
export function cancelProject(projectId: string): CancelResult {
  // 1. Get all running tasks
  // 2. Cancel each running task where safely possible
  // 3. Block and cancel dependent tasks
  // 4. Create cancellation checkpoint
  // 5. Emit audit events
  // 6. Transition project to "cancelled"
  // 7. Return CancelResult with counts
}
```

---

## 28. Resource Limits

### 28.1 M7 Resource Budgets

```typescript
export const M7_LIMITS = {
  MAX_TASKS_PER_PROJECT: 500,
  MAX_DEPENDENCY_DEPTH: 20,
  MAX_CHECKPOINT_SIZE: 10 * 1024 * 1024,  // 10 MB
  MAX_ARTIFACT_SIZE: 10 * 1024 * 1024,  // 10 MB
  MAX_ARTIFACT_COUNT: 200,
  MAX_RETRIES: 3,
  MAX_EXECUTION_TIME: 300_000,  // 5 minutes
  MAX_CONTEXT_SIZE: 4096,
  MAX_PROJECT_NAME_LENGTH: 128,
  MAX_PROJECT_ID_LENGTH: 128,
  MAX_FRAGMENT_NAMES: 20,
  MAX_OVERRIDES_PER_DESCRIPTOR: 10,
} as const;
```

### 28.2 Layer Ownership

| Limit | Owning Layer | Reason |
|---|---|---|
| `MAX_TASKS_PER_PROJECT` | M7 | Project plan size bound |
| `MAX_DEPENDENCY_DEPTH` | M7 | DAG complexity bound |
| `MAX_CHECKPOINT_SIZE` | M7 | Checkpoint storage bound |
| `MAX_ARTIFACT_SIZE` | M7 | Artifact storage bound |
| `MAX_ARTIFACT_COUNT` | M7 | Artifact count bound |
| `MAX_RETRIES` | M7/M6 | M7 task retries, M6 capability retries |
| `MAX_EXECUTION_TIME` | M7 | Project execution time bound |
| `MAX_CONTEXT_SIZE` | M5 | Memory context budget |
| `MAX_TOOL_TIMEOUT_MS` | M6 | Capability tool timeout |
| `MAX_TOOL_RESULT_CHARS` | M6 | Capability tool result bound |

M7 avoids duplicating lower-level M5/M6 limits. Each layer owns its own bounds.

---

## 29. Mobile Constraints

### 29.1 Android-First Design

M7 is designed for Android with these constraints:

1. **Low memory**: Projects and checkpoints are bounded; large operations are batched
2. **Battery limits**: Checkpoint-based execution avoids continuous polling
3. **Process termination**: Checkpoints survive app termination; resume is deterministic
4. **Storage constraints**: Checkpoints are limited to 10 MB; artifacts to 10 MB each
5. **Intermittent network**: Offline-capable operations are supported; online-only operations fail closed
6. **Offline periods**: Local planning, memory operations, and capability checks work offline

### 29.2 No Continuously Running Process

- Project state is reconstructable from checkpoints
- No mandatory background workers
- No continuously running processes
- Execution is checkpoint-driven, not polling-driven

### 29.3 No Mandatory Cloud Backend

- All project state is local
- No cloud database, Redis, Upstash, or external persistence framework required
- The existing `InMemoryStore` pattern is sufficient
- Future persistence can be added without changing the architecture

---

## 30. Offline/Online Behavior

### 30.1 Offline-Capable Operations

| Operation | Offline? | Notes |
|---|---|---|
| Local project state | Yes | Project definition, DAG validation |
| Local planning | Yes | Template resolution, fragment composition |
| Memory operations | Yes | Through M5 facade (local store) |
| Local capabilities | Yes | Registry lookups, policy evaluation |
| Cached knowledge | Yes | Learning memory records |
| Checkpoints | Yes | Creation, validation, restore |
| Artifact management | Yes | Reference tracking, integrity verification |
| Queued work | Yes | Task scheduling with deferred execution |

### 30.2 Online-Only Capability

**FAIL CLOSED**: Any operation requiring network but lacking connectivity fails deterministically.

- Online-only tools trigger `OFFLINE_REQUIRED` error
- Network-dependent capability execution fails closed
- Never fabricate network results
- No background workers for network operations

### 30.3 Offline → Online Transition

When connectivity is restored:
1. Queued tasks are re-evaluated
2. Capability availability is re-checked
3. Network-dependent operations are re-attempted
4. Checkpoints may be updated if new state is available

---

## 31. Security Threat Model

### 31.1 Threat Analysis and Deterministic Defenses

| Threat | Defense |
|---|---|
| **Malicious project definition** | Schema validation before execution; descriptor hash verification |
| **Malformed DAG** | DAG validation with cycle detection, self-dependency rejection, missing dependency rejection |
| **Dependency cycle** | Kahn's algorithm detects cycles deterministically |
| **Resource exhaustion** | Bounded limits (`MAX_TASKS_PER_PROJECT`, `MAX_CHECKPOINT_SIZE`, etc.) |
| **Prompt injection** | Model output never overrides deterministic code; task descriptions are data, not instructions |
| **Malicious artifact** | Content hash verification; hash mismatch → rejection |
| **Capability spoofing** | M6 registry validation; only registered capabilities are invoked |
| **Permission escalation** | M6 policy engine; `isUngrantablePermission()` blocks `security:*`, `self:*` |
| **Approval spoofing** | Approval identity validation; approver ≠ requester; scoped approval |
| **Expired approval** | Automatic expiration; `ApprovalStore.get()` checks `now >= expiresAt` |
| **Checkpoint tampering** | Integrity hash verification; corrupt checkpoints fail closed |
| **Artifact tampering** | Content hash verification; hash mismatch → rejection |
| **Replay** | Approval tickets consumed exactly once; `consumed` status |
| **Duplicate execution** | Deterministic task state machine; duplicate task IDs rejected |
| **Infinite retry** | Bounded retries (`MAX_TASK_RETRIES: 3`); permission failures not retried |
| **Offline/online confusion** | Fail closed for online-only operations; offline operations work locally |
| **Malicious capability output** | Schema validation of all tool outputs; `sanitizePlainValue()`; size caps |

### 31.2 Data vs Authority

```
project data, task descriptions, artifact contents,
external research, tool outputs, model output → DATA
NOT → security policy, permission, approval, system instruction, authority
```

No project content can modify security enforcement.

---

## 32. Determinism Requirements

The following MUST be deterministic code:

| Operation | Requirement |
|---|---|
| Project validation | Same descriptor → same validation result |
| State transitions | Same (current, next) → same result |
| DAG validation | Same tasks → same validation + ordering |
| Cycle detection | Same graph → same cycle detection result |
| Topological ordering | Same valid input → same ordering |
| Task readiness | Same task state + dependencies → same ready decision |
| Dependency propagation | Same failure → same propagation |
| Checkpoint verification | Same checkpoint → same integrity result |
| Artifact integrity | Same content + hash → same verification |
| Retry limits | Same task → same retry decision |
| Resource enforcement | Same resource usage → same limit decision |
| Approval validation | Same approval + request → same validity |
| Resume validation | Same checkpoint → same resume result |
| Permission checks | Same (policy, permissions, tool) → same evaluation |

**The model may propose. Deterministic code disposes.**

No model output may bypass any deterministic validation or state transition.

---

## 33. Versioning

### 33.1 Versioning Targets

| Entity | Version Format | Behavior |
|---|---|---|
| **Project** | Semver (`major.minor.patch`) | Breaking changes increment major |
| **Plan** | Incremental integer | Each plan revision increments |
| **Task** | Incremental integer | Each task revision increments |
| **Checkpoint** | Incremental integer | Each checkpoint version increments |
| **Artifact** | Semver | New versions produce new artifactId |
| **Capability reference** | Incremental integer | Matches M6 capability version |

### 33.2 Incompatible Version Behavior

- Incompatible versions must NOT silently reinterpret old checkpoints
- Old checkpoints are rejected if the project version doesn't match
- Capability version mismatches cause `CAPABILITY_UNAVAILABLE` errors
- Schema version mismatches cause `INVALID_INPUT` errors

### 33.3 Checkpoint Version Policy

- Checkpoints are versioned and tied to project version
- A checkpoint from an incompatible project version is rejected
- No silent reinterpretation of old checkpoint data
- Version migration requires explicit project update

---

## 34. Recovery/Rollback

### 34.1 Recovery Flow

```
known-good checkpoint
 ↓
failure
 ↓
restore
 ↓
integrity verification
 ↓
permission/approval revalidation
 ↓
resume
```

### 34.2 Recovery Steps

1. **Identify known-good checkpoint**: Find the most recent verified checkpoint
2. **Restore**: Load the checkpoint state
3. **Integrity verification**: Recompute SHA-256 and compare
4. **Permission/approval revalidation**: Re-evaluate all permissions and approvals
5. **Resume**: Continue execution from the verified checkpoint boundary

### 34.3 Rollback Boundaries

- **Do NOT implement code rollback or self-modification** — that belongs to M11
- Recovery is limited to project task state, not source code modification
- Known-good checkpoints remain recoverable
- Partial failures leave the project in a verifiable state

---

## 35. Public API

### 35.1 Future Public API Design

```typescript
// Project factory public API (design targets only)

export function createProject(descriptor: ProjectDescriptor): Project;
export function validateProject(descriptor: ProjectDescriptor): { valid: boolean; errors: string[] };
export function planProject(projectId: string): ProjectPlan;
export function getProject(projectId: string): Project | undefined;
export function updateProject(projectId: string, update: Partial<Project>): Project | undefined;
export function getTask(projectId: string, taskId: string): Task | undefined;
export function getReadyTasks(projectId: string): Task[];
export function startTask(projectId: string, taskId: string): Task | undefined;
export function completeTask(projectId: string, taskId: string): Task | undefined;
export function failTask(projectId: string, taskId: string, error: string): Task | undefined;
export function createCheckpoint(projectId: string): Checkpoint;
export function restoreCheckpoint(projectId: string, checkpointId: string): Checkpoint;
export function resumeProject(projectId: string): ResumeResult;
export function cancelProject(projectId: string): CancelResult;
export function registerArtifact(projectId: string, artifact: Artifact): Artifact;
export function getArtifact(projectId: string, artifactId: string): Artifact | undefined;
```

### 35.2 API Conventions

- Functions return `Project | undefined` or result objects (following `InMemoryStore` pattern)
- Validation functions return `{ valid: boolean; errors: string[] }` (following M6 validation pattern)
- All functions are deterministic where possible
- Error handling follows the M6 `CapabilityError` / `ValidationIssue` patterns

---

## 36. Proposed File Tree

```
src/lib/projects/
  types.ts                    # All type definitions (Project, Task, Checkpoint, Artifact, DAG)
  limits.ts                   # M7_LIMITS constants
  validation.ts               # Descriptor, DAG, plan validation
  state-machine.ts            # ProjectState transition validation
  registry.ts                 # ProjectRegistry (projects by ID)
  factory.ts                  # FactoryEngine: descriptor → ProjectPlan
  tasks.ts                    # Task model and management
  dag.ts                      # DAG validation and topological ordering
  scheduler.ts                # Deterministic task scheduling and readiness
  checkpoints.ts              # Checkpoint creation, verification, restore
  artifacts.ts                # Artifact management, integrity, versioning
  execution.ts                # Execution layer (side effects)
  recovery.ts                 # Resume and rollback operations
  memory-bindings.ts          # M5 Memory Facade integration
  mcp/
    adapter.ts                # MCP adapter interface
    mock.ts                   # Mock MCP adapter
  permissions.ts              # M6 permission integration
  approvals.ts                # M6 approval integration
  audit.ts                    # M7 audit event types and emitters
  policy.ts                   # M6 policy integration for project constraints
  index.ts                    # Public exports
  __tests__/
    descriptor.test.ts        # Project descriptor validation tests
    dag.test.ts               # DAG validation and ordering tests
    state-machine.test.ts     # Project state transition tests
    task.test.ts              # Task model and readiness tests
    scheduler.test.ts         # Task scheduling tests
    checkpoint.test.ts        # Checkpoint creation/restore tests
    artifact.test.ts          # Artifact integrity/versioning tests
    execution.test.ts         # Execution layer tests
    recovery.test.ts          # Resume/rollback tests
    memory-bindings.test.ts   # M5 facade integration tests
    permissions.test.ts       # M6 permission integration tests
    approvals.test.ts         # M6 approval integration tests
    audit.test.ts             # Audit event tests
    factory.test.ts           # Factory engine tests
    registry.test.ts          # Project registry tests
    validation.test.ts        # Validation tests
    adversarial.test.ts       # Adversarial and edge case tests
```

### 36.1 Notes

- `src/lib/projects/` does NOT currently exist — it will be created for M7 implementation
- This file tree is a design target; implementation may adjust based on repository conventions
- No new dependencies are added
- All types follow the existing `export type` / `export interface` pattern
- Limits follow the `M7_LIMITS` / `as const` pattern
- Validation follows the `ValidationIssue[]` return pattern

---

## 37. Dependency Graph

```
M5
 ↓
M6
 ↓
M7
 ↓
M8
 ↓
M9
 ↓
M10
 ↓
M11
 ↓
M12
```

### 37.1 M7 Consumes

- **M5.10 Memory Facade**: `src/lib/memory/api/`
- **M6 Capability Plane**: `src/lib/capabilities/`

### 37.2 M7 Must NOT Depend On

- M8+ features (agent factory, browser automation, etc.)
- Any external database or persistence framework
- Any MCP SDK or networking library
- Any model inference or LLM integration

### 37.3 Dependency Ownership

| Layer | Depends On | Provides |
|---|---|---|
| M5 | None | Memory facade, storage, validation |
| M6 | M5 | Capability registry, policy, execution, approvals, audit |
| M7 | M5, M6 | Project factory, DAG, checkpoints, artifacts |
| M8 | M5, M6, M7 | Agent factory, orchestration |
| M9 | M5, M6, M7, M8 | Browser, computer, multimodal |
| M10 | M5, M6, M7, M8, M9 | Learning, evaluation, self-healing |
| M11 | M5, M6, M7, M8, M9, M10 | Self-modification, source patches |
| M12 | M5–M11 | Full autonomy, continuous improvement |

---

## 38. Test Strategy

### 38.1 Test Organization

```
src/lib/projects/__tests__/
  ├── descriptor.test.ts          # Valid/invalid project descriptors
  ├── dag.test.ts                 # Valid DAG, cycle, self-dependency, missing dependency, deterministic ordering
  ├── task.test.ts                # Readiness, dependency blocking, success, failure, retry, timeout, cancel
  ├── checkpoint.test.ts          # Creation, integrity, corruption, restore, resume, stale checkpoint
  ├── artifact.test.ts            # Creation, hash, corruption, versioning, size limits, duplicate handling
  ├── capability.test.ts          # M6 invocation, permission denial, forbidden capability, approval required, expired approval, offline failure
  ├── recovery.test.ts            # Process interruption, resume, partial project, failed task, rollback to checkpoint
  ├── state-machine.test.ts       # Valid transitions, invalid transitions, deterministic ordering
  ├── validation.test.ts          # Schema validation, descriptor validation, DAG validation
  ├── execution.test.ts           # Execution layer, atomic execution, error handling
  ├── memory-bindings.test.ts     # M5 facade integration
  ├── permissions.test.ts         # M6 permission integration
  ├── approvals.test.ts           # M6 approval integration
  ├── audit.test.ts               # Audit event emission and storage
  ├── factory.test.ts             # Factory engine, plan resolution, composition
  ├── registry.test.ts            # Project registry operations
  ├── scheduler.test.ts           # Task scheduling and readiness
  └── adversarial.test.ts         # Adversarial and edge case tests
```

### 38.2 Test Coverage Requirements

- **Unit tests**: ≥ 90% coverage for all classes and functions
- **Integration tests**: All major workflows (create → plan → execute → checkpoint → resume → teardown)
- **Adversarial tests**: Schema tampering, fragment conflicts, limit violations, partial failures
- **Edge cases**: Empty descriptors, duplicate project IDs, missing fragments, circular dependencies

### 38.3 Test Commands

```bash
# Run all M7 tests
npx jest --testPathPattern="src/lib/projects/__tests__" --passWithNoTests

# Run specific test suite
npx jest src/lib/projects/__tests__/dag.test.ts

# Run with coverage
npx jest --testPathPattern="src/lib/projects/__tests__" --coverage
```

---

## 39. Adversarial Tests

### 39.1 Adversarial Test Cases

| Test Case | Description | Expected Behavior |
|---|---|---|
| DAG cycle injection | Inject a cycle into the task DAG | Deterministic cycle detection error |
| Huge task graph | Create 501+ tasks in one project | `LIMIT_EXCEEDED` error |
| Deep dependency chain | Create 21+ level dependency chain | `LIMIT_EXCEEDED` error |
| Duplicate task IDs | Two tasks with same taskId | Validation error |
| Fake dependency | Task depends on non-existent taskId | Validation error |
| Checkpoint tampering | Modify checkpoint hash | Integrity verification failure |
| Artifact hash mismatch | Verify artifact with wrong hash | Artifact rejected |
| Oversized artifact | Create artifact > 10 MB | `LIMIT_EXCEEDED` error |
| Expired approval | Use expired approval ticket | `APPROVAL_EXPIRED` error |
| Fake approval | Create approval with requester = approver | `SELF_APPROVAL` error |
| Permission escalation | Attempt to grant `security:*` permission | `PERMISSION_DENIED` error |
| Forbidden capability | Attempt to use `terminal` or `self-modify` | `FORBIDDEN_CAPABILITY` error |
| Malicious task text | Task description with prompt injection | Data treated as data, not instructions |
| Prompt injection in artifact | Artifact content with injection attempts | Sanitized, not executed |
| Replay of completed task | Re-execute a completed task | Idempotent or rejected |
| Duplicate execution | Execute same task twice | Deterministic handling |
| Infinite retry | Task that always fails with retryable error | Bounded retries, then `FAILED` |
| Offline network task | Task requiring network when offline | `OFFLINE_REQUIRED` error |
| Stale capability version | Reference capability version that doesn't exist | `CAPABILITY_UNAVAILABLE` error |
| Stale project version | Resume with incompatible project version | `INVALID_INPUT` error |
| Corrupted checkpoint | Checkpoint with modified content | `CHECKPOINT_CORRUPTION` error |
| Resource exhaustion | Exhaust all project resource limits | `LIMIT_EXCEEDED` error |

### 39.2 Deterministic Expected Behavior

Every adversarial test must have deterministic expected behavior. Same input → same output. No probabilistic outcomes.

---

## 40. Failure Scenarios

### 40.1 Android Process Termination

```
project running
 ↓
process killed
 ↓
checkpoint remains
 ↓
application restarts
 ↓
checkpoint verified
 ↓
safe resume
```

1. Process is killed by Android OS
2. Last checkpoint is still in memory/store
3. Application restarts
4. Checkpoint integrity is verified (SHA-256)
5. Project state is reconstructed from checkpoint
6. Incomplete tasks are identified
7. Dependencies, permissions, approvals are revalidated
8. Execution resumes from safe boundary

### 40.2 Network Loss

```
online capability
 ↓
network unavailable
 ↓
fail closed
 ↓
checkpoint
 ↓
wait/block
 ↓
resume later
```

1. Online-only capability is invoked
2. Network is unavailable
3. Capability execution fails with `OFFLINE_REQUIRED` error
4. Checkpoint is created
5. Task transitions to `"blocked"` or `"waiting_approval"`
6. When network is restored, resume is attempted

### 40.3 Expired Approval

```
approval expires
 ↓
task remains blocked
 ↓
new approval required
```

1. Approval ticket reaches `expiresAt`
2. `ApprovalStore.get()` transitions status to `"expired"`
3. Task remains blocked
4. New approval ticket must be issued
5. Old approval cannot be used

### 40.4 Corrupted Artifact

```
hash mismatch
 ↓
artifact rejected
 ↓
dependent task blocked
```

1. Artifact content hash is verified
2. Hash mismatch is detected
3. Artifact is marked `"invalid"`
4. Dependent tasks are blocked
5. Artifact cannot be used for execution

### 40.5 Failed Dependency

```
Task A fails
 ↓
Task B depends on A
 ↓
Task B cannot execute
```

1. Task A fails with a hard failure class
2. Task B (depending on A) is identified by the DAG
3. Task B transitions to `"blocked"` then `"failed"`
4. Audit events record the propagation
5. Checkpoint captures the failed state

---

## 41. Future M8 Extension Points

M8 will later introduce:

```
Project
 ↓
Task DAG
 ↓
Orchestrator
 ↓
specialized AI employee
 ↓
M6 capability
 ↓
result
```

M7 must be designed so M8 can plug into it.

### 41.1 M8 Extension Points in M7 Design

1. **Task agent assignment**: `TaskAgentExtension` is a reserved extension point
2. **Orchestrator integration**: The task scheduling layer can be extended with an orchestrator
3. **Capability result handling**: M7 task state transitions are designed to accept M8 agent results
4. **Checkpoint format**: The checkpoint contract includes `recoverableExecutionState` for M8 to fill
5. **Artifact provenance**: Artifact provenance is designed to include agent attribution

### 41.2 M7 Must NOT Implement

- **Agent Factory**: Not in M7
- **Agent spawning**: Not in M7
- **AI employees**: Not in M7
- **Agent messaging**: Not in M7
- **Multi-agent orchestration**: Not in M7
- **Dynamic delegation**: Not in M7

---

## 42. Future M9/M10/M11 Boundaries

### 42.1 M9 Boundary

M9 will later introduce:

- Browser automation
- Computer control
- Camera automation
- Screen automation
- Voice pipeline
- Multimodal runtime

**M7 only exposes safe extension points.** M7 does NOT implement any of these.

### 42.2 M10 Boundary

M7 may produce structured telemetry that M10 will later consume:

- **Duration**: Task execution duration
- **Success/failure**: Task outcome
- **Retry count**: Number of retries
- **Capability used**: Which capability was invoked
- **Artifact results**: Artifact metadata
- **Resource usage**: Memory, time, storage
- **Checkpoint events**: Checkpoint creation/restoration events

**M10 will later consume this telemetry.** M7 does NOT implement:

- Autonomous learning
- Skill mastery
- Self-healing
- Benchmark optimization
- Improvement experiments

### 42.3 M11 Boundary

M11 will later introduce:

- Self-modification
- Source-code generation for KANIYAN itself
- Candidate activation
- Automatic source patches
- Brain replacement
- Security-root modification

**M11 comes later.** M7 does NOT implement any of these.

### 42.4 Recovery Boundaries

- M7 recovery is limited to project task state
- M7 does NOT implement code rollback/self-modification (M11)
- Known-good checkpoints remain recoverable
- Source code patches belong to M11

---

## 43. Storage Design

### 43.1 Existing Storage Evaluation

The existing `InMemoryStore` (`src/lib/store.ts`) provides:

- `projects: Map<string, Project>`
- `agents: Map<string, Agent>`
- `tasks: Map<string, Task>`
- `auditEvents: Map<string, AuditEvent>`
- `securityPolicy: SecurityPolicy`
- CRUD with automatic audit emission
- In-memory, no external dependencies

### 43.2 Proposed Storage Approach

**No new dependencies.** The existing `InMemoryStore` pattern is sufficient for M7.

M7 will:

1. Use `InMemoryStore` for project records and task state
2. Use `CapabilityRegistry` for capability references
3. Use `ApprovalStore` for approval tickets
4. Use `AuditLog` for capability-specific audit entries
5. Use `MemoryFacade` for memory operations
6. Use `EventBus` for observability

### 43.3 Android Durability Considerations

- Checkpoints are the primary durability mechanism
- Checkpoints survive process termination
- Checkpoint size is bounded (10 MB)
- No cloud database, Redis, Upstash, or external persistence framework is required
- Future persistence implementations can be added without changing the architecture (following the `MemoryStore` contract pattern)

### 43.4 Storage Considerations

| Requirement | Solution |
|---|---|
| Android durability | Checkpoint-based recovery |
| Crash recovery | Checkpoint integrity verification |
| Integrity | SHA-256 hash verification |
| Testability | In-memory store pattern |
| Offline operation | Local store + checkpoints |
| Storage limits | Bounded checkpoint/artifact sizes |

---

## 44. Dependency Policy

### 44.1 No New Dependencies During Design

**Default expectation: NO NEW DEPENDENCIES** unless repository inspection proves one is necessary.

### 44.2 Repository Inspection Results

After inspecting:

- `src/lib/types.ts` — Core types, no new dependencies needed
- `src/lib/store.ts` — InMemoryStore, no new dependencies needed
- `src/lib/control-plane/` — Task queue, state machine, registry, executor, events — no new dependencies
- `src/lib/memory/api/` — Memory facade, no new dependencies
- `src/lib/capabilities/` — Capability plane, no new dependencies
- `src/lib/learning/` — Learning memory, no new dependencies
- `src/lib/llm/` — LLM registry, no new dependencies
- `src/lib/research/` — Research pipeline, no new dependencies
- `package.json` — Next.js, React, Jest, TypeScript only

**Conclusion**: M7 requires NO new dependencies. All functionality can be implemented using existing KANIYAN libraries and the Node.js standard library.

### 44.3 Standard Library Usage

- `crypto` module for SHA-256 hashing (via `crypto` in Node.js)
- `fs` module for file operations (through the `FileSystem` abstraction)
- `path` module for path resolution
- No external packages are added

---

## 45. Implementation Order

### 45.1 Staged Implementation

1. **Contracts/types** — All type definitions in `types.ts`
2. **Validation** — Descriptor, DAG, plan validation in `validation.ts`
3. **State machine** — ProjectState transitions in `state-machine.ts`
4. **Task model** — Task contract and management in `tasks.ts`
5. **DAG validation** — Cycle detection, topological ordering in `dag.ts`
6. **Deterministic scheduler/readiness** — Task scheduling in `scheduler.ts`
7. **Checkpoints** — Creation, integrity, restore in `checkpoints.ts`
8. **Artifact abstraction** — Management, integrity, versioning in `artifacts.ts`
9. **Artifact integrity** — Hash verification in `artifacts.ts`
10. **M6 capability integration** — Capability request/response in `permissions.ts`, `approvals.ts`
11. **Approval integration** — M6 approval workflow in `approvals.ts`
12. **M5 memory integration** — Memory facade binding in `memory-bindings.ts`
13. **Recovery/resume** — Checkpoint-based recovery in `recovery.ts`
14. **Audit** — M7 audit events in `audit.ts`
15. **Adversarial tests** — Edge case and security tests in `__tests__/adversarial.test.ts`
16. **Integration tests** — Full workflow tests in `__tests__/factory.test.ts`, `execution.test.ts`, `recovery.test.ts`

### 45.2 Independent Testability

Every stage must be independently testable:

- Types can be tested in isolation
- Validation can be tested without execution
- State machine can be tested without DAG
- DAG can be tested without tasks
- Checkpoints can be tested without artifacts
- etc.

---

## 46. Definition of Done

M7 DESIGN is complete only if the document provides:

✓ Project lifecycle
✓ State machine
✓ Project contract
✓ Task contract
✓ DAG
✓ Cycle detection
✓ Deterministic ordering
✓ Task readiness
✓ Checkpoints
✓ Checkpoint integrity
✓ Resumability
✓ Artifacts
✓ Artifact integrity
✓ Versioning
✓ Recovery
✓ M5 integration
✓ M6 integration
✓ Permissions
✓ Approvals
✓ Audit
✓ Failure handling
✓ Retries
✓ Cancellation
✓ Resource limits
✓ Mobile constraints
✓ Offline behavior
✓ Security model
✓ Deterministic rules
✓ Public API
✓ File tree
✓ Dependency graph
✓ Test strategy
✓ Adversarial tests
✓ Failure scenarios
✓ M8 boundary
✓ M9 boundary
✓ M10 boundary
✓ M11 boundary
✓ Implementation order
✓ Non-goals

---

## 47. Storage Design (Detailed)

### 47.1 Existing Storage Inspection

The existing `InMemoryStore` at `src/lib/store.ts` provides:

```typescript
class InMemoryStore {
  private projects: Map<string, Project> = new Map();
  private agents: Map<string, Agent> = new Map();
  private tasks: Map<string, Task> = new Map();
  private auditEvents: Map<string, AuditEvent> = new Map();
  private securityPolicy: SecurityPolicy = defaultSecurityPolicy;

  getAllProjects(): Project[];
  getProject(id: string): Project | undefined;
  createProject(data): Project;
  updateProject(id, data): Project | undefined;
  deleteProject(id): boolean;
  getAllAgents(): Agent[];
  getAgent(id: string): Agent | undefined;
  createAgent(data): Agent;
  getAllTasks(): Task[];
  getTask(id: string): Task | undefined;
  getTasksByProject(projectId: string): Task[];
  getAllAuditEvents(): AuditEvent[];
  addAuditEvent(event): AuditEvent;
  getSecurityPolicy(): SecurityPolicy;
  updateSecurityPolicy(data): SecurityPolicy;
  getStats(): object;
}
```

### 47.2 M7 Storage Approach

M7 will use `InMemoryStore` for:

- **Project records**: Stored as `Project` objects
- **Task state**: Stored as `Task` objects within projects
- **Audit events**: Stored via `addAuditEvent()`
- **Checkpoints**: Stored as serialized checkpoint data (bounded)
- **Artifacts**: Stored as artifact references (not raw content)

### 47.3 Storage Contract Pattern

Following the `MemoryStore` contract pattern from `src/lib/memory/store/store.ts`:

```typescript
export interface ProjectStore {
  create(record: ProjectRecord): void;
  get(projectId: string): ProjectRecord | undefined;
  getAll(): ProjectRecord[];
  update(projectId: string, update: Partial<ProjectRecord>): void;
  delete(projectId: string): void;
  has(projectId: string): boolean;
  getFileManifest(projectId: string): ProjectFileEntry[];
  addFile(projectId: string, entry: ProjectFileEntry): void;
  createSnapshot(projectId: string): ProjectSnapshot;
  restoreSnapshot(snapshot: ProjectSnapshot): void;
  getAllSnapshots(): ProjectSnapshot[];
}
```

### 47.4 No Cloud Database, Redis, or Upstash

No external database is introduced. The `InMemoryStore` pattern is sufficient. Android durability is handled through checkpoint-based recovery.

---

## 48. Validation

### 48.1 Post-Creation Validation

After creating `docs/m7-project-factory-design.md`:

```bash
git diff --check
git status --short
```

Confirm:
- `src/lib/projects/` does NOT exist (it will be created during M7 implementation)
- No existing M5/M6 files were modified
- Only `docs/m7-project-factory-design.md` is added

### 48.2 Git Safety

```
DO NOT run:
git reset
git clean
git checkout -- .
git commit
git push
```

Do not remove or overwrite uncommitted M5.10/M6 work.

---

*End of M7 Project Factory Design Document. This document is design-only — no M7 source code implementation is required.*
