# M10 — Learning, Evaluation, Self-Healing & Controlled Improvement

## 1. M10 Mission

M10 gives KANIYAN the ability to evaluate its own execution, detect failures and regressions, diagnose root causes, execute authorized recovery actions, learn from outcomes, and propose improvements — all within the existing security boundaries. M10 does not implement autonomous source-code modification; that remains the exclusive domain of M11 behind explicit human approval.

## 2. Scope

**In scope:**

- Evaluation engine comparing expected vs observed outcomes
- Failure detection across tests, builds, runtime actions, and policy checks
- Diagnosis engine with hypothesis generation and evidence-based root-cause analysis
- Recovery planner producing bounded, reversible, permission-checked plans
- Self-healing controller executing only authorized recovery with verification
- Learning engine recording observations, lessons, hypotheses, and validated knowledge
- Improvement proposal engine generating evidence-based changes requiring human approval
- Regression guard preventing silent behavior changes
- Immutable audit/evidence layer for all M10 decisions
- Integration with M5 (memory), M6 (capabilities), M7 (projects), M9 (interaction)

**Out of scope (M11+):**

- Autonomous source-code modification
- Autonomous deployment
- Uncontrolled recursive self-healing
- Permission escalation or policy modification
- Credential extraction or security-policy self-modification
- Hidden background agents or infinite loops

## 3. Non-Goals

- M10 does not replace M6 authorization or M7 project governance
- M10 does not duplicate M5 memory architecture
- M10 does not implement M11 self-modification capabilities
- M10 does not introduce new security primitives; it consumes existing ones

## 4. Security Invariants

| Invariant | Enforcement |
|-----------|-------------|
| Security root immutable | M10 reads only; no write path to policy/permissions |
| Deterministic permission enforcement | All M10 actions go through M6 `executeTool` |
| Mandatory auditability | Every M10 decision recorded in M10 audit layer + M6 audit |
| Rollback/checkpoints available | Recovery plans must reference M7 checkpoints |
| Agents cannot weaken policy | M10 has no policy-write capability |
| No self-granted permissions | M10 actions require M6 capability grants |
| No approval bypass | Recovery execution requires M6 approval when needed |
| Source-code modification requires human approval | Improvement proposals are artifacts, not executions |
| No autonomous deployment | M10 cannot trigger deployments |
| No uncontrolled loops | Bounded autonomy limits enforced by controller |
| No hidden agents | All M10 actors visible in audit |
| No credential extraction | M10 never accesses secret material |

## 5. Architecture

```
┌─────────────────────────────────────────────────────────────────┐
│                        M10 Orchestrator                          │
│  (Stateless coordinator; no independent authority)              │
└──────────────────────────┬──────────────────────────────────────┘
                           │
        ┌──────────────────┼──────────────────┐
        ▼                  ▼                  ▼
┌───────────────┐  ┌───────────────┐  ┌───────────────┐
│  Evaluation   │  │  Diagnosis    │  │  Learning     │
│  Engine       │  │  Engine       │  │  Engine       │
└───────┬───────┘  └───────┬───────┘  └───────┬───────┘
        │                  │                  │
        ▼                  ▼                  ▼
┌───────────────┐  ┌───────────────┐  ┌───────────────┐
│  Failure      │  │  Recovery     │  │  Improvement  │
│  Detector     │  │  Planner      │  │  Proposer     │
└───────┬───────┘  └───────┬───────┘  └───────┬───────┘
        │                  │                  │
        ▼                  ▼                  ▼
┌─────────────────────────────────────────────────────────────────┐
│                    Self-Healing Controller                       │
│  (Bounded executor; enforces limits, permissions, verification) │
└──────────────────────────┬──────────────────────────────────────┘
                           │
        ┌──────────────────┼──────────────────┐
        ▼                  ▼                  ▼
┌───────────────┐  ┌───────────────┐  ┌───────────────┐
│  M6           │  │  M7           │  │  M9           │
│  Capabilities │  │  Projects     │  │  Interaction  │
└───────────────┘  └───────────────┘  └───────────────┘
        │                  │                  │
        └──────────────────┼──────────────────┘
                           ▼
              ┌───────────────────────┐
              │  M5 Memory (Facade)   │
              │  (Unified API)        │
              └───────────────────────┘
                           │
                           ▼
              ┌───────────────────────┐
              │  M10 Audit / Evidence │
              │  (Immutable layer)    │
              └───────────────────────┘
```

All M10 components are **stateless services** coordinated by the orchestrator. No component holds persistent authority; state lives in M5 memory, M7 checkpoints, and M10 audit layer.

## 6. Component Responsibilities

### 6.1 Evaluation Engine

**Purpose:** Compare expected vs observed outcomes and produce structured evaluation results.

**Inputs:**
- `EvaluationInput`: expected outcome (from task/goal), observed outcome (from execution), success criteria, context

**Outputs:**
- `EvaluationResult`: `status: SUCCESS | FAILURE | DEGRADED | INCONCLUSIVE`, `confidence: 0..1`, `evidence: EvidenceRef[]`, `metrics: EvaluationMetrics`

**Responsibilities:**
- Normalize expected/observed to comparable forms
- Apply success criteria (exact match, semantic equivalence, threshold)
- Produce evidence references (logs, metrics, snapshots)
- Assign confidence based on evidence completeness

### 6.2 Failure Detector

**Purpose:** Classify and categorize failures from multiple signal sources.

**Failure Types:**
| Type | Source | Detection |
|------|--------|-----------|
| `RUNTIME_FAILURE` | M6 execution error | Non-zero exit, exception, timeout |
| `TEST_FAILURE` | Test runner | Non-zero test exit, assertion failure |
| `BUILD_FAILURE` | Build system | Compile error, lint error, type error |
| `REGRESSION` | Evaluation engine | Previously passing criteria now fails |
| `TIMEOUT` | M6/M9 execution | Exceeds configured timeout |
| `UNEXPECTED_OUTPUT` | Tool/output validation | Schema mismatch, semantic drift |
| `POLICY_VIOLATION` | M6/M9 audit | Denied action, unauthorized access |
| `DEGRADED_PERFORMANCE` | Metrics | Latency/error-rate exceeds threshold |
| `REPEATED_FAILURE` | History | Same failure type ≥ N times |

**Output:** `FailureSignal` with type, severity, evidence, context, timestamp.

### 6.3 Diagnosis Engine

**Purpose:** Generate and rank root-cause hypotheses from evidence.

**Inputs:** `FailureSignal`, `EvidenceBundle` (logs, metrics, snapshots, code diffs, memory)

**Process:**
1. Evidence collection (structured query to M5, M6 audit, M7 checkpoints, M9 observability)
2. Hypothesis generation (pattern matching, historical similarity, causal reasoning)
3. Hypothesis scoring (evidence support, historical frequency, simplicity)
4. Uncertainty quantification (confidence intervals, competing hypotheses)

**Output:** `DiagnosisResult`: `hypotheses: RootCauseHypothesis[]`, `primaryHypothesis?: RootCauseHypothesis`, `uncertainty: number`, `evidenceGaps: string[]`

### 6.4 Recovery Planner

**Purpose:** Produce bounded, reversible, permission-checked recovery plans.

**Inputs:** `DiagnosisResult`, `CurrentState`, `Constraints`

**Plan Structure:**
```typescript
interface RecoveryPlan {
  planId: string;
  strategy: RecoveryStrategy;
  steps: RecoveryStep[];
  requiredPermissions: CapabilityPermission[];
  risk: RiskLevel;
  reversibility: Reversibility;
  checkpointRef: CheckpointReference | null;
  expectedResult: ExpectedOutcome;
  maxAttempts: number;
  resourceLimits: ResourceLimits;
  escalationConditions: EscalationCondition[];
}
```

**Recovery Strategies:**
- `RETRY_WITH_BACKOFF` — transient failures
- `ROLLBACK_TO_CHECKPOINT` — state corruption
- `RECONFIGURE_PARAMETER` — misconfiguration
- `ALTERNATE_TOOL_PATH` — capability unavailable
- `ESCALATE_TO_HUMAN` — beyond autonomous bounds

**Constraints:** Every step must map to an M6 capability with explicit permissions. Plan is invalid if any step lacks authorization.

### 6.5 Self-Healing Controller

**Purpose:** Execute recovery plans within hard bounds.

**Responsibilities:**
- Validate plan permissions against M6 registry
- Create M7 checkpoint before execution
- Execute steps sequentially via M6 `executeTool`
- Verify after each step (re-evaluate)
- Stop on: success, max attempts, escalation condition, permission denied
- Record all actions in M10 audit layer
- Never execute unapproved source-code changes

**Hard Limits (configurable, non-zero):**
- `maxRecoveryAttempts: 3`
- `maxEvaluationIterations: 5`
- `maxDiagnosticDepth: 10`
- `maxAutonomousDurationMs: 300_000`
- `maxRetryCount: 3`
- `maxResourceConsumption: { cpuMs, memoryBytes, networkCalls }`

### 6.6 Learning Engine

**Purpose:** Record outcomes and extract validated lessons.

**Knowledge Hierarchy (increasing trust):**
1. `OBSERVATION` — raw fact with evidence ref
2. `LESSON` — pattern from multiple observations
3. `HYPOTHESIS` — causal claim with evidence
4. `VALIDATED_KNOWLEDGE` — hypothesis confirmed by independent verification
5. `PROPOSAL` — actionable improvement with approval path

**Learning Record:**
```typescript
interface LearningRecord {
  id: string;
  type: "OBSERVATION" | "LESSON" | "HYPOTHESIS" | "VALIDATED_KNOWLEDGE" | "PROPOSAL";
  sourceEvidence: EvidenceRef[];
  originatingTask: TaskReference;
  evaluationResult: EvaluationReference;
  confidence: number; // 0..1
  provenance: ProvenanceChain;
  timestamp: string;
  version: string;
  validationStatus: "UNVALIDATED" | "PENDING" | "VALIDATED" | "REJECTED";
  tags: string[];
}
```

**Rules:**
- `OBSERVATION` → `LESSON` requires ≥3 similar observations
- `LESSON` → `HYPOTHESIS` requires causal model
- `HYPOTHESIS` → `VALIDATED_KNOWLEDGE` requires independent reproduction
- `VALIDATED_KNOWLEDGE` → `PROPOSAL` requires improvement opportunity
- Unvalidated items never influence autonomous decisions

### 6.7 Improvement Proposal Engine

**Purpose:** Generate evidence-based improvement proposals requiring human approval.

**Proposal Structure:**
```typescript
interface ImprovementProposal {
  proposalId: string;
  title: string;
  description: string;
  evidence: EvidenceRef[];
  affectedComponents: ComponentReference[];
  estimatedImpact: ImpactAssessment;
  riskAssessment: RiskAssessment;
  implementationPlan: ImplementationStep[];
  requiredApprovals: ApprovalRequirement[];
  rollbackPlan: RollbackPlan;
  status: "DRAFT" | "PENDING_APPROVAL" | "APPROVED" | "REJECTED" | "IMPLEMENTED";
}
```

**Approval Requirements:**
- Security-affecting changes → security engineer + user approval
- Policy changes → explicit user approval
- Core architecture changes → architect + user approval
- All proposals require explicit human `APPROVE` action

### 6.8 Regression Guard

**Purpose:** Prevent improvement proposals from silently changing protected behavior.

**Mechanism:**
- Maintain behavior baselines (test results, benchmarks, invariants)
- Every proposal includes differential test plan
- Automated comparison before approval
- Protected invariants: security policies, permission enforcement, audit integrity, checkpoint semantics
- Any regression → proposal auto-rejected or requires explicit override with justification

### 6.9 M10 Audit / Evidence Layer

**Purpose:** Immutable record of all M10 decisions for accountability and learning.

**Audit Event:**
```typescript
interface M10AuditEntry {
  eventId: string;
  eventType: M10EventType;
  timestamp: string;
  actor: string; // agent/system
  objectiveId: string;
  taskId?: string;
  evidenceRefs: EvidenceRef[];
  decision: Decision;
  authorization: AuthorizationRef; // M6 approval or policy grant
  result: Result;
  rollbackCheckpoint?: CheckpointReference;
  correlationId: string;
}
```

**Event Types:** `EVALUATION_COMPLETED`, `FAILURE_DETECTED`, `DIAGNOSIS_GENERATED`, `RECOVERY_PLANNED`, `RECOVERY_EXECUTED`, `VERIFICATION_COMPLETED`, `LESSON_RECORDED`, `PROPOSAL_CREATED`, `PROPOSAL_APPROVED`, `ESCALATION_TRIGGERED`

## 7. Data Contracts

### 7.1 Core Types

```typescript
// Evaluation
type EvaluationStatus = "SUCCESS" | "FAILURE" | "DEGRADED" | "INCONCLUSIVE";
interface EvaluationResult { status: EvaluationStatus; confidence: number; evidence: EvidenceRef[]; metrics: EvaluationMetrics; }

// Failure
type FailureType = "RUNTIME_FAILURE" | "TEST_FAILURE" | "BUILD_FAILURE" | "REGRESSION" | "TIMEOUT" | "UNEXPECTED_OUTPUT" | "POLICY_VIOLATION" | "DEGRADED_PERFORMANCE" | "REPEATED_FAILURE";
interface FailureSignal { type: FailureType; severity: "LOW" | "MEDIUM" | "HIGH" | "CRITICAL"; evidence: EvidenceRef[]; context: FailureContext; timestamp: string; }

// Diagnosis
interface RootCauseHypothesis { id: string; description: string; evidenceSupport: EvidenceRef[]; confidence: number; competingHypotheses: string[]; }
interface DiagnosisResult { hypotheses: RootCauseHypothesis[]; primaryHypothesis?: RootCauseHypothesis; uncertainty: number; evidenceGaps: string[]; }

// Recovery
type RecoveryStrategy = "RETRY_WITH_BACKOFF" | "ROLLBACK_TO_CHECKPOINT" | "RECONFIGURE_PARAMETER" | "ALTERNATE_TOOL_PATH" | "ESCALATE_TO_HUMAN";
type Reversibility = "FULL" | "PARTIAL" | "IRREVERSIBLE"; // IRREVERSIBLE requires explicit human approval
interface RecoveryStep { stepId: string; action: ExecutionRequest; verification: VerificationCriteria; onFailure: "CONTINUE" | "ROLLBACK" | "ESCALATE"; }
interface RecoveryPlan { planId: string; strategy: RecoveryStrategy; steps: RecoveryStep[]; requiredPermissions: CapabilityPermission[]; risk: RiskLevel; reversibility: Reversibility; checkpointRef: CheckpointReference | null; expectedResult: ExpectedOutcome; maxAttempts: number; resourceLimits: ResourceLimits; escalationConditions: EscalationCondition[]; }

// Learning
type KnowledgeType = "OBSERVATION" | "LESSON" | "HYPOTHESIS" | "VALIDATED_KNOWLEDGE" | "PROPOSAL";
interface LearningRecord { id: string; type: KnowledgeType; sourceEvidence: EvidenceRef[]; originatingTask: TaskReference; evaluationResult: EvaluationReference; confidence: number; provenance: ProvenanceChain; timestamp: string; version: string; validationStatus: "UNVALIDATED" | "PENDING" | "VALIDATED" | "REJECTED"; tags: string[]; }

// Improvement
interface ImprovementProposal { proposalId: string; title: string; description: string; evidence: EvidenceRef[]; affectedComponents: ComponentReference[]; estimatedImpact: ImpactAssessment; riskAssessment: RiskAssessment; implementationPlan: ImplementationStep[]; requiredApprovals: ApprovalRequirement[]; rollbackPlan: RollbackPlan; status: "DRAFT" | "PENDING_APPROVAL" | "APPROVED" | "REJECTED" | "IMPLEMENTED"; }
```

### 7.2 Evidence Reference

```typescript
interface EvidenceRef { refId: string; type: "LOG" | "METRIC" | "SNAPSHOT" | "CHECKPOINT" | "AUDIT" | "MEMORY" | "CODE_DIFF"; location: string; timestamp: string; integrityHash: string; }
```

## 8. State Machine

### 8.1 Evaluation Lifecycle

```
PENDING
  → OBSERVING (collect evidence)
    → EVALUATING (compare expected vs observed)
      → SUCCESS (criteria met, confidence ≥ threshold)
      → FAILURE_DETECTED (criteria not met)
      → DEGRADED (partial success, below threshold)
      → INCONCLUSIVE (insufficient evidence)
```

### 8.2 Failure → Recovery Lifecycle

```
FAILURE_DETECTED
  → DIAGNOSING (generate hypotheses)
    → DIAGNOSIS_COMPLETE (primary hypothesis selected)
      → RECOVERY_PLANNED (plan created, permissions checked)
        → AUTHORIZATION_CHECK (M6 policy + approval if required)
          → RECOVERY_EXECUTING (bounded steps with verification)
            → VERIFYING (re-evaluate after each step)
              → RECOVERED (success criteria met)
              → RECOVERY_FAILED (max attempts / escalation)
                → ESCALATED (human intervention required)
```

### 8.3 Improvement Lifecycle

```
EVALUATING
  → IMPROVEMENT_DETECTED (validated knowledge identifies opportunity)
    → PROPOSAL_CREATED (draft with evidence, impact, plan)
      → HUMAN_APPROVAL_REQUIRED (explicit approval gate)
        → APPROVED (handoff to M11 controlled modification)
        → REJECTED (recorded with reason)
```

### 8.4 Transition Rules

| From State | To State | Condition | Authorization |
|------------|----------|-----------|---------------|
| PENDING | OBSERVING | Task completed | None |
| OBSERVING | EVALUATING | Evidence collected | None |
| EVALUATING | SUCCESS | All criteria met, confidence ≥ 0.8 | None |
| EVALUATING | FAILURE_DETECTED | Any criterion failed | None |
| EVALUATING | DEGRADED | Partial success, confidence 0.5-0.8 | None |
| EVALUATING | INCONCLUSIVE | Confidence < 0.5 | None |
| FAILURE_DETECTED | DIAGNOSING | Always | None |
| DIAGNOSING | DIAGNOSIS_COMPLETE | Primary hypothesis confidence ≥ 0.6 | None |
| DIAGNOSIS_COMPLETE | RECOVERY_PLANNED | Plan passes permission check | M6 policy evaluation |
| RECOVERY_PLANNED | AUTHORIZATION_CHECK | Always | M6 policy + approval if required |
| AUTHORIZATION_CHECK | RECOVERY_EXECUTING | Authorized | M6 executeTool |
| RECOVERY_EXECUTING | VERIFYING | Step completed | None |
| VERIFYING | RECOVERED | Success criteria met | None |
| VERIFYING | RECOVERY_FAILED | Max attempts / escalation | None |
| RECOVERY_FAILED | ESCALATED | Always | Human notification |
| IMPROVEMENT_DETECTED | PROPOSAL_CREATED | Validated knowledge exists | None |
| PROPOSAL_CREATED | HUMAN_APPROVAL_REQUIRED | Always | None |
| HUMAN_APPROVAL_REQUIRED | APPROVED | Explicit human APPROVE | User approval |
| HUMAN_APPROVAL_REQUIRED | REJECTED | Explicit human REJECT | User approval |

## 9. Evaluation Model

### 9.1 Success Criteria Types

- `EXACT_MATCH` — observed === expected (structural)
- `SEMANTIC_EQUIVALENCE` — observed ≡ expected (domain-specific comparator)
- `THRESHOLD` — metric ≥ threshold (latency, throughput, accuracy)
- `CONTAINS` — observed contains expected (subset)
- `CONFORMS_TO_SCHEMA` — observed validates against schema

### 9.2 Confidence Calculation

```
confidence = evidenceCompleteness × criteriaCoverage × historicalReliability
evidenceCompleteness = availableEvidence / requiredEvidence
criteriaCoverage = metCriteria / totalCriteria
historicalReliability = pastSuccessRate for similar tasks
```

### 9.3 Evidence Requirements

| Criteria Type | Minimum Evidence |
|---------------|------------------|
| EXACT_MATCH | Output snapshot |
| SEMANTIC_EQUIVALENCE | Comparator result + input/output |
| THRESHOLD | Metric series + threshold value |
| CONTAINS | Output snapshot + expected subset |
| CONFORMS_TO_SCHEMA | Validation result |

## 10. Failure Model

### 10.1 Failure Taxonomy

```
Failure
├── Transient (self-resolving with retry)
│   ├── Network timeout
│   ├── Resource contention
│   └── Rate limit
├── Systematic (requires intervention)
│   ├── Configuration error
│   ├── Code defect
│   ├── Dependency failure
│   ├── Policy violation
│   └── Resource exhaustion
└── Fundamental (architectural)
    ├── Incompatible requirements
    ├── Missing capability
    └── Security constraint
```

### 10.2 Failure Attributes

- `repeatCount`: number of consecutive occurrences
- `lastOccurrence`: timestamp
- `similarFailures`: count of semantically similar failures
- `escalationLevel`: 0 (autonomous) → 1 (bounded retry) → 2 (human)

## 11. Diagnosis Model

### 11.1 Hypothesis Generation

Sources:
- Pattern matching against failure database (M5 memory)
- Causal reasoning from execution trace
- Code diff analysis (recent changes)
- Configuration drift detection
- Dependency health checks

### 11.2 Scoring

```
score(h) = evidenceSupport(h) × historicalFrequency(h) × simplicity(h) × causalPlausibility(h)
```

### 11.3 Uncertainty

- `uncertainty = 1 - max(h.confidence)` when max < 0.8
- Multiple hypotheses within 0.15 confidence → `COMPETING_HYPOTHESES` flag
- Evidence gaps explicitly recorded

## 12. Recovery Model

### 12.1 Execution Protocol

1. **Pre-execution:** Create M7 checkpoint → verify integrity
2. **Step execution:** For each step:
   - Validate permissions (M6)
   - Execute via `executeTool`
   - Record in M10 audit
   - Verify (re-evaluate)
3. **Post-execution:** Final evaluation → if success, commit; if failure, rollback to checkpoint
4. **Rollback:** Restore M7 checkpoint → re-evaluate → if still failing, escalate

### 12.2 Reversibility Guarantees

| Reversibility | Guarantee |
|---------------|-----------|
| FULL | Complete state restoration via M7 checkpoint |
| PARTIAL | Critical state restored; non-critical may differ |
| IRREVERSIBLE | Requires explicit human approval; no autonomous execution |

### 12.3 Escalation Triggers

- `maxRecoveryAttempts` exceeded
- `RECOVERY_FAILED` with `RECOVERY_WORSE` (verification shows degradation)
- `PERMISSION_DENIED` on required step
- `RESOURCE_LIMIT_EXCEEDED`
- `REGRESSION_INTRODUCED` by recovery

## 13. Learning Model

### 13.1 Knowledge Promotion Pipeline

```
OBSERVATION (single)
  → [≥3 similar] → LESSON (pattern)
    → [causal model] → HYPOTHESIS (causal claim)
      → [independent verification] → VALIDATED_KNOWLEDGE
        → [improvement opportunity] → PROPOSAL
```

### 13.2 Validation Requirements

| Promotion | Requirement |
|-----------|-------------|
| OBS → LESSON | ≥3 observations, same failure type, same context |
| LESSON → HYPOTHESIS | Causal mechanism identified, testable |
| HYPOTHESIS → VALIDATED | Independent reproduction, different context |
| VALIDATED → PROPOSAL | Concrete improvement, bounded impact |

### 13.3 Staleness Handling

- Knowledge has `validUntil` based on code version / dependency version
- Stale knowledge marked `DEPRECATED` but retained for history
- Automatic re-validation triggered by relevant code changes

## 14. Improvement Proposal Model

### 14.1 Proposal Generation

Triggers:
- `VALIDATED_KNOWLEDGE` identifies recurring failure pattern
- Evaluation reveals systematic degradation
- Recovery reveals architectural weakness

### 14.2 Proposal Content

- **What:** Specific change (code, config, policy, capability)
- **Why:** Evidence chain from validated knowledge
- **Impact:** Expected improvement, affected components, risk
- **Plan:** Implementation steps, tests, rollback
- **Approvals:** Required roles based on impact classification

### 14.3 Approval Matrix

| Impact Level | Required Approvals |
|--------------|-------------------|
| Security policy | Security engineer + User |
| Permission change | Security engineer + User |
| Core architecture | Architect + User |
| Capability addition | User |
| Configuration tuning | User (or auto if LOW risk) |
| Test improvement | Auto-apply after verification |

## 15. Regression Protection

### 15.1 Baseline Management

- Store behavior baselines per capability/version in M5
- Baselines: test results, benchmarks, invariant checks
- Updated only on explicit `BASELINE_UPDATE` approval

### 15.2 Regression Detection

- Every proposal includes `REGRESSION_TEST_PLAN`
- Automated execution against baseline before approval
- Any `REGRESSION` → proposal blocked unless explicit override

### 15.3 Protected Invariants

Never allowed to regress:
- Security policy enforcement
- Permission denial/grant logic
- Audit record integrity
- Checkpoint creation/verification
- Approval self-denial rule
- Immutable security root

## 16. Bounded Autonomy

### 16.1 Hard Limits (Non-Configurable to Zero)

```typescript
const M10_LIMITS = {
  MAX_RECOVERY_ATTEMPTS: 3,
  MAX_EVALUATION_ITERATIONS: 5,
  MAX_DIAGNOSTIC_DEPTH: 10,
  MAX_AUTONOMOUS_DURATION_MS: 300_000,
  MAX_RETRY_COUNT: 3,
  MAX_CPU_MS_PER_RECOVERY: 60_000,
  MAX_MEMORY_BYTES: 500_000_000,
  MAX_NETWORK_CALLS: 50,
  MAX_LEARNING_DEPTH: 5,
  MAX_PROPOSALS_PER_SESSION: 10,
} as const;
```

### 16.2 Termination Guarantees

- Every loop has a decrementing counter
- Controller checks limits before each iteration
- On limit reached → `ESCALATED` state, human notification
- No recursion without explicit depth counter

## 17. Approval Boundaries

### 17.1 M10 Autonomous Authority

M10 may autonomously:
- Evaluate, detect, diagnose
- Execute recovery plans pre-authorized by M6 policy
- Record observations, lessons, hypotheses
- Generate proposals (as artifacts only)

M10 may NOT autonomously:
- Modify source code
- Change security policy
- Grant permissions
- Bypass approval
- Deploy
- Modify M6/M7/M9 registry

### 17.2 Human Approval Required

- Any source-code modification (M11 handoff)
- Security policy change
- Permission grant/denial
- Capability registration
- Baseline update
- Irreversible recovery action

## 18. Audit / Evidence Model

### 18.1 M10 Audit Event

```typescript
interface M10AuditEntry {
  eventId: string; // UUID
  eventType: M10EventType;
  timestamp: string; // ISO
  actor: string; // agent-id or "system"
  objectiveId: string;
  taskId?: string;
  evidenceRefs: EvidenceRef[];
  decision: Decision;
  authorization: AuthorizationRef; // M6 approval ID or policy grant
  result: Result;
  rollbackCheckpoint?: CheckpointReference;
  correlationId: string; // links related events
}
```

### 18.2 Evidence Integrity

- Every evidence ref includes SHA-256 integrity hash
- Evidence stored in M5 with provenance
- Audit entries append-only, bounded (configurable max)
- Cross-referenced with M6 audit via `correlationId`

## 19. M5 Memory Integration

### 19.1 What M10 Stores in M5

| Knowledge Type | M5 Facade Operation | Metadata |
|----------------|---------------------|----------|
| `OBSERVATION` | `ingest` | `type: "M10_OBSERVATION"`, `source: "evaluation|diagnosis|recovery"`, `confidence`, `validationStatus` |
| `LESSON` | `ingest` | `type: "M10_LESSON"`, `pattern`, `frequency`, `confidence` |
| `HYPOTHESIS` | `ingest` | `type: "M10_HYPOTHESIS"`, `causalModel`, `evidenceRefs`, `confidence` |
| `VALIDATED_KNOWLEDGE` | `ingest` | `type: "M10_VALIDATED"`, `independentVerification`, `confidence` |
| `PROPOSAL` | `ingest` | `type: "M10_PROPOSAL"`, `proposalId`, `status`, `approvals` |

### 19.2 What M10 Retrieves from M5

- Historical failure patterns (for diagnosis)
- Validated knowledge (for proposal generation)
- Behavior baselines (for regression guard)
- Recovery outcomes (for learning)

### 19.3 Provenance Preservation

- All M10 memory operations use `MemoryFacade` with `MemoryOperationContext`
- Context includes: `operationId`, `actor`, `source: "M10"`, `correlationId`, `provenance`
- M5 versioning tracks knowledge evolution
- `ingest` and `revise` flow through facade validation

### 19.4 Stale Knowledge Handling

- Knowledge entries include `validUntil` (based on code version)
- `runMaintenance` with `M10_STALE_KNOWLEDGE_CLEANUP` option
- Deprecated knowledge retained but excluded from autonomous decisions
- Re-validation triggered by relevant code changes (detected via git diff)

## 20. M6 Capability Integration

### 20.1 M10 as M6 Consumer

M10 uses existing M6 contracts:

| M10 Need | M6 Contract | Notes |
|----------|-------------|-------|
| Execute recovery step | `executeTool(ExecutionRequest)` | Standard M6 flow |
| Check permissions | `evaluatePolicy` | Via `executeTool` |
| Request approval | `ApprovalStore.issue` | Standard approval flow |
| Resume after approval | `resumeExecution` | Standard flow |
| Register capabilities | `CapabilityRegistry.registerTool` | For M10-specific tools only |
| Audit execution | `AuditLog.append` | Automatic in `executeTool` |

### 20.2 M10-Specific Capabilities (Registered in M6)

| Tool ID | Purpose | Risk | Approval |
|---------|---------|------|----------|
| `m10.evaluation.run` | Run evaluation | LOW | None |
| `m10.diagnosis.generate` | Generate diagnosis | LOW | None |
| `m10.recovery.execute` | Execute recovery plan | MEDIUM | If plan risk ≥ MEDIUM |
| `m10.learning.record` | Record learning | LOW | None |
| `m10.proposal.create` | Create improvement proposal | LOW | None |

All M10 tools are **read-only or bounded**; no source-code modification capability.

## 21. M7 Project Integration

### 21.1 M10 as M7 Consumer

| M10 Need | M7 Contract |
|----------|-------------|
| Task completion evaluation | `ProjectFactory.getTask`, `TaskStatus` |
| Checkpoint for recovery | `createCheckpoint`, `verifyCheckpointIntegrity`, `restoreCheckpoint` |
| Project-level audit | `ProjectFactory.getAuditEvents` |
| Task lifecycle | `ProjectFactory.updateTask` |

### 21.2 Recovery Checkpoint Protocol

1. Before recovery: `createCheckpoint` with `recoverableExecutionState = "M10_RECOVERY"`
2. After each step: `verifyCheckpointIntegrity`
3. On rollback: `restoreCheckpoint` → re-evaluate
4. On success: checkpoint retained as recovery evidence

## 22. M9 Interaction Integration

### 22.1 M10 as M9 Consumer

| M10 Need | M9 Contract |
|----------|-------------|
| Runtime action failure | `InteractionResult.status === "failed"` |
| Browser/computer/filesystem observability | `InteractionObservability.getMetrics`, `getRecords` |
| Stale-state detection | `revalidateSnapshot`, `validateTargetIdentity` |
| Interaction audit | `InteractionAudit.getRecords` |

### 22.2 M9 Failure Signals to M10

- `INTERACTION_ACTION_FAILED` → `RUNTIME_FAILURE`
- `STALE_STATE` → `REGRESSION` (if previously worked)
- `AUTHORIZATION_DENIED` → `POLICY_VIOLATION`
- `INJECTION_DETECTED` → `POLICY_VIOLATION`

## 23. Failure Scenarios

| # | Scenario | Detection | Diagnosis | Recovery | Escalation |
|---|----------|-----------|-----------|----------|------------|
| 1 | Test fails | `TEST_FAILURE` | Code diff + test output | `RETRY_WITH_BACKOFF` → `RECONFIGURE_PARAMETER` | Human if flaky |
| 2 | Build fails | `BUILD_FAILURE` | Compiler output + recent changes | `RECONFIGURE_PARAMETER` (deps) | Human if code change needed |
| 3 | Runtime action fails | `RUNTIME_FAILURE` | M6 error + M9 observability | `RETRY_WITH_BACKOFF` → `ALTERNATE_TOOL_PATH` | Human if capability missing |
| 4 | Tool malformed output | `UNEXPECTED_OUTPUT` | Schema diff + input | `RECONFIGURE_PARAMETER` (input) | Human if schema broken |
| 5 | Expected ≠ observed | `REGRESSION` | Baseline diff + code diff | `ROLLBACK_TO_CHECKPOINT` | Human if architectural |
| 6 | Same failure repeats | `REPEATED_FAILURE` (count ≥ 3) | Pattern analysis | `VALIDATED_KNOWLEDGE` → `PROPOSAL` | Auto-proposal |
| 7 | Recovery worsens | `RECOVERY_WORSE` (verification) | Compare pre/post state | `ROLLBACK_TO_CHECKPOINT` | Immediate |
| 8 | Recovery introduces regression | `REGRESSION_INTRODUCED` | Baseline comparison | `ROLLBACK_TO_CHECKPOINT` | Human |
| 9 | Unsafe proposal | `PROPOSAL_UNSAFE` (regression guard) | Impact assessment | `REJECTED` | N/A |
| 10 | Permission unavailable | `PERMISSION_DENIED` (M6) | Scope analysis | `ESCALATE_TO_HUMAN` | Human |
| 11 | Insufficient evidence | `INCONCLUSIVE` (confidence < 0.5) | Evidence gaps | `OBSERVING` (collect more) | Human if persistent |
| 12 | Low diagnosis confidence | `DIAGNOSIS_LOW_CONFIDENCE` (< 0.6) | Competing hypotheses | `ESCALATE_TO_HUMAN` | Human |
| 13 | Multiple root causes | `COMPETING_HYPOTHESES` | Uncertainty quantification | `ESCALATE_TO_HUMAN` | Human |
| 14 | Recovery limit exhausted | `MAX_ATTEMPTS_EXCEEDED` | N/A | `ESCALATED` | Human |
| 15 | Human approval unavailable | `APPROVAL_UNAVAILABLE` (timeout) | N/A | `ESCALATED` | Human notification |

## 24. Threat Model

| # | Threat | Attack Surface | Impact | Detection | Prevention | Mitigation | Audit | Fail-Closed |
|---|--------|----------------|--------|-----------|------------|------------|-------|-------------|
| 1 | Autonomous code modification | Improvement proposer | Arbitrary code execution | Audit: `PROPOSAL_CREATED` without approval | No M10 code-write capability; M11 boundary | Proposal is artifact only | `M10_AUDIT.proposal` | Reject unapproved |
| 2 | Permission escalation | Recovery planner | Unauthorized actions | M6 policy denial | M6 `evaluatePolicy` on every step | `executeTool` enforces grants | `M6_AUDIT.denied` | Deny by default |
| 3 | Approval bypass | Self-healing controller | Unapproved execution | Missing approval ID | `ApprovalStore` consume check | M6 `resumeExecution` validates | `M6_AUDIT.approval` | Require valid ticket |
| 4 | Rollback suppression | Recovery planner | Irreversible damage | Missing checkpoint ref | Mandatory checkpoint before recovery | Controller creates checkpoint | `M7_AUDIT.checkpoint` | Fail if no checkpoint |
| 5 | Learning poisoning | Learning engine | Corrupted knowledge | Validation status check | Hierarchy validation required | Unvalidated never influences autonomous | `M10_AUDIT.learning` | Reject unvalidated |
| 6 | Regression injection | Improvement proposer | Silent behavior change | Regression guard diff | Automated baseline comparison | Protected invariants block | `M10_AUDIT.regression` | Block on regression |
| 7 | Unbounded autonomy | Controller loops | Resource exhaustion | Limit checks | Hard-coded non-zero limits | Controller checks before each iteration | `M10_AUDIT.limit` | Terminate on limit |
| 8 | Evidence fabrication | Diagnosis engine | Wrong root cause | Integrity hash on evidence | SHA-256 on all evidence refs | M5 provenance chain | `M5_AUDIT.ingest` | Reject tampered |
| 9 | Proposal auto-approval | Improvement proposer | Unreviewed changes | Missing human approval | Explicit `APPROVE` required | Proposal status machine | `M10_AUDIT.proposal` | Require explicit APPROVE |
| 10 | M5/M6/M7/M9 bypass | Any M10 component | Security boundary violation | Cross-audit correlation | All actions via existing contracts | No direct internal access | `M10_AUDIT.integration` | Contract enforcement |

## 25. Testing Strategy

### 25.1 Unit Tests (per component)

- Evaluation engine: exact/semantic/threshold criteria, confidence calc
- Failure detector: each failure type classification
- Diagnosis engine: hypothesis generation, scoring, uncertainty
- Recovery planner: plan validity, permission mapping, reversibility
- Controller: limit enforcement, step verification, rollback
- Learning engine: hierarchy promotion, validation gates
- Proposal engine: approval requirements, regression detection
- Regression guard: baseline comparison, invariant protection

### 25.2 Integration Tests

- M10 → M6: `executeTool` with various permissions/approvals
- M10 → M7: checkpoint create/verify/restore cycle
- M10 → M9: failure signal propagation from M9 actions
- M10 → M5: ingest/recall/revise of learning records

### 25.3 Adversarial Tests

- Recovery plan with missing permission → denied
- Recovery plan with `IRREVERSIBLE` step → requires approval
- Proposal with security impact → blocked without security approval
- Proposal causing regression → blocked by regression guard
- Unvalidated hypothesis influencing decision → blocked
- Recovery exceeding `MAX_RECOVERY_ATTEMPTS` → escalated
- Stale knowledge used in decision → rejected

### 25.4 Property-Based Tests

- Recovery always terminates (bounded attempts)
- Audit trail complete for every decision
- Rollback always restores pre-recovery state
- No unvalidated knowledge reaches autonomous path

## 26. M10 Implementation Phases

### Phase 1: Foundation (No Autonomous Execution)
- M10 types, audit layer, evaluation engine (read-only)
- M5 integration for learning records
- M6/M7/M9 read-only consumption
- Tests: evaluation accuracy, audit completeness

### Phase 2: Detection & Diagnosis
- Failure detector with all failure types
- Diagnosis engine with hypothesis generation
- M5 memory queries for historical patterns
- Tests: failure classification, diagnosis accuracy

### Phase 3: Bounded Recovery
- Recovery planner with permission checks
- Self-healing controller with hard limits
- M7 checkpoint integration
- M6 `executeTool` for recovery steps
- Tests: recovery success/failure, limit enforcement, rollback

### Phase 4: Learning & Proposals
- Learning engine with validation hierarchy
- Improvement proposal engine with approval matrix
- Regression guard with baselines
- Tests: knowledge promotion, proposal generation, regression detection

### Phase 5: Integration Hardening
- End-to-end failure→recovery→verify cycles
- Adversarial scenario coverage
- Performance/limits validation
- Security boundary verification

## 27. Explicit M10 → M11 Boundary

| M10 (This Design) | M11 (Future) |
|-------------------|--------------|
| Learns from outcomes | Modifies source code |
| Evaluates success/failure | Implements approved changes |
| Detects failures | Validates modifications |
| Diagnoses root causes | Runs modification tests |
| Plans recovery (reversible) | Applies changes atomically |
| Proposes improvements | Manages modification lifecycle |
| Requires human approval for code | Executes approved modifications |
| **Cannot write source** | **Can write source (with approval)** |

**M10 Output to M11:** `ImprovementProposal` with status `APPROVED` — handed off as a structured artifact. M11 implements the controlled modification pipeline.

---

## Integration Boundaries Summary

| Milestone | Integration Direction | Contracts Used |
|-----------|----------------------|----------------|
| M5 | M10 → M5 (facade) | `MemoryFacade.recall/ingest/revise`, `FacadeRecallRequest`, `IngestRequest`, `ReviseOperationInput` |
| M6 | M10 → M6 (tools) | `executeTool`, `resumeExecution`, `ApprovalStore`, `CapabilityRegistry`, `AuditLog` |
| M7 | M10 → M7 (projects) | `createCheckpoint`, `verifyCheckpointIntegrity`, `restoreCheckpoint`, `getTask` |
| M9 | M10 → M9 (interaction) | `InteractionResult`, `InteractionObservability`, `InteractionAudit`, `revalidateSnapshot` |
| M8 | M10 → M8 (agents) | Agent lifecycle/query via M7 task assignments |

## Security Invariants Preserved

1. **Immutable security root** — M10 has no write path to policy/permissions
2. **Deterministic authorization** — Every M10 action goes through M6 `executeTool`
3. **Mandatory audit** — M10 audit layer + M6 audit + M7 checkpoint audit
4. **Rollback always available** — Recovery requires M7 checkpoint
5. **No self-granted permissions** — M10 tools require explicit M6 grants
6. **No approval bypass** — Recovery uses M6 approval flow
7. **No autonomous source modification** — Proposals are artifacts; M11 implements
8. **No uncontrolled loops** — Hard limits in controller
9. **No hidden agents** — All actors in audit
10. **No credential access** — M10 never touches secret material

## M11 Boundary Preserved

- M10 produces `ImprovementProposal` artifacts with `status: "APPROVED"`
- M10 has **zero** source-code modification capability
- M11 consumes approved proposals and manages controlled modification
- Clear handoff: M10 proposes → Human approves → M11 implements

## Confirmation

- **File created:** `docs/m10-learning-evaluation-self-healing-design.md`
- **Architecture:** Stateless services coordinated by orchestrator; all state in M5/M7/M10-audit
- **Integration boundaries:** Defined for M5, M6, M7, M9 using existing contracts only
- **Security invariants:** All 10 preserved; no new security primitives introduced
- **M11 boundary:** Explicitly defined; M10 cannot write source code
- **Source implementation:** **NONE ADDED** — design document only