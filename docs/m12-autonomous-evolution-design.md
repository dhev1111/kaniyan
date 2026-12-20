# M12 — Autonomous Evolution & Controlled Self-Improvement

**Status:** Design only. No M12 implementation has started.
**Date:** 2026-12-05
**Scope:** Architecture discovery and a complete design for M12.1–M12.8.

---

## 1. Purpose and non-negotiable principle

M12 adds a **controlled evolution loop** on top of M10 (learning, evaluation,
self-healing, improvement proposals) and M11 (controlled self-improvement,
candidate verification, human approval, activation, rollback, audit).

The AI may:

- observe experience,
- form knowledge,
- measure performance,
- identify weaknesses,
- propose improvements,
- run isolated experiments,
- request evaluation and review.

The AI may **never**:

- authorize a privileged change,
- approve its own proposal,
- activate a candidate,
- roll back a live version,
- modify the security root or any M11 enforcement module,
- grant itself permissions or capabilities,
- write to the live repository store.

Every privileged mutation must continue to pass through the existing
deterministic M6/M11 security and approval architecture. M12 is an
orchestration and evidence layer *above* M11, never a replacement for it.

---

## 2. Method

1. Read the actual M10, M11, M5, M6, M7 and M4.5 implementation and tests.
2. Read the existing design records (`docs/m10-*.md`, `docs/m11.3-*.md`,
   `docs/m11.4-*.md`) and package/config files.
3. Trace the real M10→M11 handoff path and the real activation path.
4. Identify missing components and unsafe coupling by inspection.
5. Run read-only existing test suites to establish the current baseline.
6. Write this design without changing implementation files, without
   committing, and without claiming capabilities that are not evidenced.

The design distinguishes three evidence classes throughout:

- **Implemented and tested** — exists and has passing tests.
- **Partial / stub** — exists but does not yet provide the described behavior.
- **Missing** — no implementation exists; M12 must add it.

---

## 3. Existing architecture assessment

### 3.1 Inventory inspected

Core control plane and interaction:

- `src/lib/control-plane/types.ts`, `src/lib/control-plane/events.ts`
- `src/lib/types.ts`, `src/lib/store.ts`

M5 memory:

- `src/lib/memory/index.ts`, `types.ts`, `limits.ts`, `validation.ts`,
  `serialization.ts`
- `src/lib/memory/api/{index,types,facade,validation}.ts`
- `src/lib/memory/store/{index,in-memory,store,snapshot,types,validation}.ts`
- `src/lib/memory/{ingestion,retrieval,lifecycle,maintenance,versioning,recall}`

M4.5 controlled learning:

- `src/lib/learning/{index,types,scoring,evaluate,lessons,retrieval,memory,evolution}.ts`

M10 learning / evaluation / self-healing:

- `src/lib/m10/index.ts`, `types.ts`, `limits.ts`
- `src/lib/m10/{engine,failure-detector,diagnosis,recovery-planner,controller,learning,proposal,regression-guard,runtime-observer}.ts`
- `src/lib/m10/audit.ts`, `src/lib/m10/audit/{index,coordinator,compat}.ts`
- `src/lib/m10/evaluation/index.ts`, `src/lib/m10/evidence/index.ts`,
  `src/lib/m10/failure/index.ts`, `src/lib/m10/improvement/index.ts`,
  `src/lib/m10/recovery/index.ts`
- `src/lib/m10/integration/{index,audit-mapping,audit-view}.ts`
- `src/lib/m10/{m5,m6,m7,m9}-adapter.ts`
- `src/lib/m10/bridge/*`

M11 controlled self-improvement:

- `src/lib/m11/index.ts`, `types.ts`, `paths.ts`, `security-root.ts`
- `src/lib/m11/workspace.ts`, `candidate.ts`, `evaluation.ts`,
  `test-runner.ts`, `policy-validation.ts`, `reviewer.ts`, `approval.ts`,
  `versions.ts`, `activation.ts`, `rollback.ts`, `monitoring.ts`, `audit.ts`,
  `pipeline.ts`
- `src/lib/m11/__tests__/*` (18 suites, including M11.2/M11.3/M11.4
  adversarial suites)
- `docs/m11.3-security-boundary-durability-report.md`
- `docs/m11.4-adversarial-integration-report.md`

M6 capability plane and M7 project plane:

- `src/lib/capabilities/{index,types,limits,policy,registry,tools,skills,approvals,audit,execution,memory}.ts`
- `src/lib/capabilities/mcp/*`
- `src/lib/projects/{index,types,limits,state,validation,checkpoints,artifacts,execution,recovery,factory,memory-bindings,permissions,approvals,audit,policy}.ts`

Configuration:

- `package.json`, `jest.config.js`, `tsconfig.json`
- `src/app/api/control-plane/tasks/route.ts` (wires the M10 runtime observer)

### 3.2 What exists and is tested

**Runtime observation (M10).** `createM10RuntimeObserver` /
`attachM10RuntimeObserver` (`src/lib/m10/runtime-observer.ts`) consume
already-completed or failed runs, deduplicate events, redact run-derived text
with M6 `redactSecrets`, tag simulated vs production provenance, and append a
bounded in-memory M10 audit note. It is explicitly read-only: no run re-queue,
no state revert, no memory or proposal writes. It is wired from
`src/app/api/control-plane/tasks/route.ts`.

**Evaluation (M10).** `createEvaluationEngine` produces deterministic
evaluation results from expected/observed outcomes and success criteria.

**Failure detection and diagnosis (M10).** `createFailureDetector` classifies
nine failure types with severity; `createDiagnosisEngine` ranks root-cause
hypotheses from an evidence bundle.

**Self-healing (M10).** `createRecoveryPlanner` and
`createSelfHealingController` produce and execute bounded, permission-checked
recovery plans. `createSelfHealingOrchestrator` runs failure → diagnosis →
recovery → verification with audit coordination and idempotency.

**Learning (M10).** `createLearningEngine` records observations and promotes
them through a fixed hierarchy (`OBSERVATION` → `LESSON` → `HYPOTHESIS` →
`VALIDATED_KNOWLEDGE` → `PROPOSAL`). Promotion is gated, but knowledge lives
in an in-memory map and the M5 persistence call is a documented placeholder
(see §3.3).

**Improvement proposals (M10).** `createProposalEngine` can create and approve
proposal objects and emit an `M11HandoffArtifact`. The current engine is a
contract skeleton (see §3.3).

**Controlled self-improvement (M11).** M11 is substantially implemented and
adversarially tested. It provides:

- canonical relative paths (`paths.ts`);
- an immutable security root (`security-root.ts`);
- payload-bound, single-use mutation permits and hash-addressed
  repository snapshots (`workspace.ts`);
- AI-only candidate generation with a content hash and integrity
  re-derivation (`candidate.ts`);
- isolated staging and evaluation (`evaluation.ts`);
- file-content test specs (`test-runner.ts`);
- policy/security validation (`policy-validation.ts`);
- independent review (`reviewer.ts`);
- multi-role human approval bound to an M6 ticket and candidate content
  (`approval.ts`);
- version registry with ACTIVE/SUPERSEDED/ROLLED_BACK states (`versions.ts`);
- activation with independent gate rechecks, checkpoint integrity, ticket
  consumption, partial-write compensation, and previous-version restoration
  (`activation.ts`);
- rollback with pre-state/checkpoint binding, compensation, and parent
  reactivation (`rollback.ts`);
- runtime failure monitoring and threshold-triggered rollback (`monitoring.ts`);
- a hash-chained audit with optional M10 mirroring and window anchors
  (`audit.ts`);
- a pipeline orchestrator that enforces the candidate state machine
  (`pipeline.ts`).

**Approval and audit substrate (M6, M7, M10).** M6 provides security policy,
approval tickets with TTL/resolve/consume semantics, secret redaction, and an
audit log. M7 provides checkpoints, integrity verification, project approvals,
and project audit. M10 and M11 each provide canonical hash-chained audit layers.

**Memory (M5).** The memory facade exposes validated `ingest`, `recall`, `get`,
`revise`, `transitionLifecycle`, and `runMaintenance` operations over a
storage-agnostic `MemoryStore`. The in-tree store is in-memory.

### 3.3 Partial and missing components (design inputs)

These are the concrete gaps M12 must close. None of them is fixed by this
design document.

1. **Durable experience store — missing.**
   The M10 runtime observer keeps a bounded in-memory observation list and a
   bounded in-memory audit note. Nothing durable aggregates run outcomes for
   later learning.

2. **Knowledge persistence — partial/stub.**
   `src/lib/m10/learning.ts:94-105` constructs an `M10MemoryMetadata` object but
   the call to `memoryFacade.ingest()` is a placeholder comment
   (`// Would call memoryFacade.ingest() here`). Knowledge therefore does not
   reach M5 through the learning engine today.

3. **Performance measurement — missing as a first-class component.**
   Evaluation exists per run and monitoring exists per active candidate, but
   there is no baseline registry, metric time series, or deterministic
   regression/benefit comparison across versions.

4. **Weakness aggregation — missing.**
   Failure detection classifies individual signals. There is no bounded
   clustering/ranking of recurring weaknesses by component, severity,
   frequency, and recency.

5. **Proposal generation — partial/stub.**
   `src/lib/m10/proposal.ts:127` calls `determineImpactLevel({})`, so every
   proposal is classified as `configuration_tuning`. The same function
   populates empty `affectedComponents`, empty `implementationPlan`, and an
   empty rollback plan (`:135`, `:150`, `:152`). The result can satisfy
   `isM11HandoffReady` while containing no real change plan. This is not
   sufficient for M12.

6. **Handoff binding — partial.**
   `M11HandoffArtifact` (`src/lib/m10/types.ts:817`) carries
   `proposalId`, `status`, plan, approvals, and evidence, but no proposal
   content hash. M11 does re-derive the *candidate* hash from submitted
   changes/roles, and requires an M6 approval ticket at activation, so a forged
   handoff cannot activate by itself. It still means the M10/M12 proposal
   artifact is not cryptographically bound to the proposal the human approved.
   M12 must add an explicit proposal-hash reference and validation.

7. **Isolated experimentation — partial.**
   M11 can stage a candidate in an isolated workspace and run declared
   file-content tests. There is no M12 experiment record, frozen
   input/criteria set, baseline capture, or experiment-level integrity hash.

8. **Independent evaluation — partial.**
   M11 has a reviewer and gate rechecks, and M10 has an evaluation engine. There
   is no explicit separation between the actor that authors a proposal and the
   actor/criteria that evaluate its experiment, nor a frozen pre-registered
   criteria hash.

9. **Evolution history — missing.**
   M11 audit and version history record individual events. There is no
   append-only ledger that links experience → knowledge → weakness → proposal →
   experiment → verdict → approval → activation → outcome → rollback as one
   chain.

10. **Dependency-integrity observation (from inspection, not reproduced).**
    M11 protects `src/lib/m10/{types,engine,failure-detector}.ts`, but
    `src/lib/m10/failure-detector.ts:16` imports `createEvidenceRef` from
    `src/lib/m10/evaluation/index.ts`, which is not itself in the security
    root. That module currently only re-exports
    `createEvidenceRefSimple` from the protected `types.ts`. This was observed
    during inspection and is not a reproduced vulnerability; it is recorded as
    a residual dependency-integrity risk for M12.1 hardening and for a future
    independent M11 audit. This design does not modify it.

11. **No M11.5 independent audit was completed.**
    An M11.5 audit was requested after M11.4, but this M12 design was
    authorized before that audit finished. The M11.4 baseline is green, but the
    M11.4 remaining risks (durable persistence, keyed integrity, cross-process
    approval/replay) are still open. M12 must not be treated as evidence that
    those risks are closed.

### 3.4 Invariants M12 must preserve

1. M11 security-root paths remain immutable to candidates.
2. Only M11 may mutate the live repository store, and only through a
   payload-bound single-use permit.
3. A candidate is AI-generated but human-activated; the AI cannot approve.
4. Approval is multi-role, ticket-bound, content-bound, and non-replayable.
5. Activation independently rechecks every gate.
6. A failed activation/rollback compensates to the previous valid state.
7. Audit is append-only, hash-chained, and bounded with anchors.
8. Simulated execution is never treated as trusted production evidence.
9. Security/approval/audit/permission changes require human authorization.
10. No uncontrolled loops: every loop has a hard limit and terminates.

---

## 4. Proposed architecture

### 4.1 Layering

```
┌──────────────────────────────────────────────────────────────────────┐
│                         M12 Evolution Loop                           │
│  observe → know → measure → find weakness → propose → experiment     │
│  → independent evaluation → human authorization → M11 handoff        │
│  → activation → verify → feed back into experience/history            │
└───────────────┬──────────────────────────────────────────────────────┘
                │  reads: observations, snapshots, audit, versions
                │  writes: only M12 evidence/knowledge/ledger stores
                ▼
┌──────────────────────────────────────────────────────────────────────┐
│ M12 evidence layers                                                  │
│ Experience · Knowledge · Measurement · Weakness · Proposal ·         │
│ Experiment · Evaluation · Authorization · Outcome · EvolutionLedger   │
└───────────────┬──────────────────────────────────────────────────────┘
                │  M11 candidate handoff (data only)
                ▼
┌──────────────────────────────────────────────────────────────────────┐
│ M11 Controlled Self-Improvement (authoritative for activation)       │
│ candidate → evaluate → stage → test → security → review → approval   │
│ → activate → version → monitor → rollback                            │
│ security root · permits · checkpoint integrity · hash-chained audit   │
└───────────────┬──────────────────────────────────────────────────────┘
                │
                ▼
┌──────────────────────────────────────────────────────────────────────┐
│ M6 policy/approvals/audit · M7 checkpoints/approvals · M5 memory      │
│ M10 evaluation/failure/self-healing · M9 interaction · control plane  │
└──────────────────────────────────────────────────────────────────────┘
```

The arrow from M12 into M11 is **data, not authority**. M12 cannot import a
permit authority, cannot hold the live `RepositoryStore`, and cannot call
`activateCandidate` with gate artifacts it fabricated. The only supported
activation path is the M11 `SelfImprovementPipeline`, which re-derives and
rechecks everything.

### 4.2 Proposed module layout

```
src/lib/m12/
  index.ts
  types.ts                 # canonical contracts
  limits.ts                # hard, non-zero limits
  scope.ts                 # allowed/denied target scope; security-root deny
  serialization.ts         # canonical stringify + content hashes
  experience/
    collector.ts           # normalize + redact + dedupe observations
    store.ts               # bounded store interface + in-memory adapter
    memory-adapter.ts      # M5 MemoryFacade persistence adapter
  knowledge/
    former.ts              # observations -> lessons/hypotheses/validated
    promotion.ts           # gated promotion state machine
    store.ts               # knowledge store interface
  measurement/
    baseline.ts            # frozen baselines (human-approved updates)
    metrics.ts             # metric series + deterministic aggregation
    weakness.ts            # cluster/rank recurring weaknesses
    regression.ts          # benefit/regression comparison
  proposal/
    engine.ts              # validated knowledge + weakness -> proposal
    scope.ts               # re-export/use m12/scope for target validation
    handoff.ts             # M11HandoffArtifact + proposal hash binding
  experiment/
    runner.ts              # isolated workspace experiment
    result.ts              # frozen experiment record
  evaluation/
    criteria.ts            # pre-registered criteria + hash
    evaluator.ts           # independent (non-authoring) evaluator
    verdict.ts             # verdict record
  authorization/
    gateway.ts             # request-only, multi-role, human-only approvers
    roles.ts               # role derivation from risk/scope
  activation/
    bridge.ts              # M11 pipeline driver; never bypasses gates
  outcome/
    tracker.ts             # post-activation verification + rollback feedback
    feedback.ts            # outcomes -> experience -> knowledge
  history/
    ledger.ts              # append-only hash-chained evolution ledger
    anchor.ts              # bounded retention anchors
  orchestration/
    evolution-loop.ts      # bounded end-to-end coordinator
  __tests__/
```

### 4.3 Trust placement

M12 modules fall into two classes:

- **Trusted evolution substrate** (must be in the M11 security root):
  `m12/scope.ts`, `m12/limits.ts`, `m12/serialization.ts`,
  `m12/knowledge/promotion.ts`, `m12/measurement/baseline.ts`,
  `m12/proposal/engine.ts`, `m12/proposal/handoff.ts`,
  `m12/evaluation/*`, `m12/authorization/*`, `m12/activation/bridge.ts`,
  `m12/history/*`, and `m12/index.ts`.
- **Data-plane adapters** (still protected; no AI write authority):
  experience/knowledge stores, experiment runner, outcome tracker,
  orchestration loop.

M12.1 will extend `M11_SECURITY_ROOT_PREFIXES` with `src/lib/m12/` so that an
evolved candidate can never modify the evolution engine, evaluator, ledger, or
authorization bridge. Any change to M12 itself must go through the existing
human-only software process, not through M12. This is a deliberate
self-limitation: the system may evolve its product code, not its own referee.

---

## 5. Component responsibilities

### 5.1 Experience collector (`experience/collector.ts`)

Purpose: convert runtime/evaluation/activation/rollback facts into bounded,
redacted, provenance-preserving `ExperienceRecord`s.

Inputs:

- control-plane `Run` snapshots and `ControlPlaneEvent`s,
- `M10RunObservation`s,
- M10 evaluation/failure/diagnosis results,
- M11 activation/rollback/monitor events.

Rules:

- Read-only. Never changes run, task, agent, or repository state.
- Apply M6 `redactSecrets` to all run-derived text; store bounded summaries,
  never raw prompts/outputs/credentials.
- Carry `executionMode` and `trusted`; simulated/mock observations are retained
  for debugging but are not eligible to promote knowledge.
- Deduplicate by stable source event id.
- Enforce `M12_LIMITS.MAX_EXPERIENCES` and per-source rate limits.
- Every record carries a SHA-256 content hash and a provenance chain.

### 5.2 Knowledge former (`knowledge/former.ts`, `promotion.ts`)

Purpose: turn independent, trusted experience into validated knowledge.

Rules:

- A lesson requires at least `MIN_INDEPENDENT_OBSERVATIONS` distinct trusted
  experiences (default 3, aligned with M10 `MIN_OBSERVATIONS_FOR_LESSON`).
- Promotion follows the existing M10 hierarchy and gating style; M12 does not
  invent a new authority.
- Confidence is computed from evidence count, consistency, and recency under a
  documented formula; it is never supplied by the proposing model.
- `VALIDATED_KNOWLEDGE` requires independent evidence and has a validity window.
- Stale/superseded knowledge is marked, not deleted, and cannot seed new
  proposals.
- Only trusted (non-simulated) experience may promote knowledge.
- Memory writes go through `MemoryFacade` with provenance metadata; failures
  fail closed (no promotion on persistence failure).

### 5.3 Performance measurement (`measurement/*`)

Purpose: provide deterministic baselines and benefit/regression evidence.

Rules:

- Baselines are immutable once frozen; a baseline update is a privileged,
  human-approved event and is itself audited.
- Metrics are computed from declared inputs with documented formulas and
  recorded with their sample count, window, and content hash.
- Benefit/regression comparison requires the experiment and baseline to share
  the same metric definition hash and compatible environment.
- Statistics are bounded and do not claim significance that the sample cannot
  support; low sample counts yield `INCONCLUSIVE`.

### 5.4 Weakness analyzer (`measurement/weakness.ts`)

Purpose: aggregate recurring failures into ranked weaknesses.

Rules:

- Cluster by failure type, component/target, and stable tags.
- Score = deterministic function of frequency, severity, and recency, with a
  recorded formula and capped inputs.
- Only trusted production experience contributes to production weakness
  ranking.
- Output is advisory: it can seed a proposal, but cannot itself authorize one.

### 5.5 Evolution proposal engine (`proposal/engine.ts`)

Purpose: generate an evidence-bound, scoped, reversible proposal.

A proposal must include:

- source knowledge ids and weakness id;
- a written rationale;
- an exact `FileChange[]` diff (the same structure M11 consumes), not prose
  alone;
- a target scope validated by `m12/scope.ts`;
- expected benefit against a frozen baseline;
- a risk assessment (security, permissions, policy, regression, rollback
  complexity);
- required roles derived from risk/scope;
- a rollback plan aligned with M11 checkpoints;
- a canonical `proposalHash` over the above.

Hard rules:

- A proposal targeting any M11 security-root path, or any M6/M7/M10/M11
  enforcement module, is rejected before experimentation.
- A proposal cannot add or change permission atoms, policy, approvals, audit,
  limits, or security root.
- A proposal cannot alter tests to make itself pass; test specs and criteria
  are frozen before the experiment.
- The engine does not execute changes and does not approve anything.

### 5.6 Isolated experiment runner (`experiment/runner.ts`)

Purpose: test a proposal without touching the live store.

Flow:

1. Take a frozen baseline snapshot hash from M11.
2. Create an M11 isolated workspace from that snapshot.
3. Apply the proposal's changes to the isolated workspace only.
4. Run frozen test specs through M11 `runTests`.
5. Run M11 `validateSecurity` with the proposal's declared tool/permission
   requests.
6. Compute the declared metrics.
7. Persist an immutable `ExperimentResult` with workspace hash, change hash,
   criteria hash, test report, security report, metrics, and timestamps.

Rules:

- No live-store read/write beyond an immutable snapshot; no permit issuance.
- The experiment result is immutable; re-running creates a new experiment id.
- Failure, timeout, or crash yields `FAILED`/`INCONCLUSIVE`, never implicit
  success.
- The current M11 test runner evaluates declared file-content assertions only;
  it does not execute arbitrary processes. M12 must not describe it as a
  general code sandbox. Any future process-level sandbox is a separate,
  human-approved capability with its own threat model.

### 5.7 Independent evaluator (`evaluation/*`)

Purpose: decide whether an experiment met pre-registered criteria.

Rules:

- Criteria and metric definitions are frozen and hashed **before** the
  experiment runs.
- The evaluator is not the proposal author and has no proposal-write API.
- The evaluator consumes only the frozen baseline, criteria hash, and
  experiment result.
- Verdict is `PASS`, `FAIL`, or `INCONCLUSIVE`, with reasons and evidence.
- A missing/foreign/tampered experiment hash yields `FAILED` or
  `INCONCLUSIVE`, never `PASS`.
- Automated independence in a single process is limited; human security/review
  roles at M11 remain mandatory. This design does not claim formal
  organizational independence.

### 5.8 Human authorization gateway (`authorization/gateway.ts`)

Purpose: collect human authorization and produce a handoff; never approve on
behalf of a human.

Rules:

- Only `M11Actor.kind === "human"` may approve.
- Role derivation uses risk/scope; high-risk and security-adjacent proposals
  require security and user roles.
- One human cannot satisfy multiple required roles (reuses M11 semantics).
- Authorization is bound to `proposalHash` and, where applicable, to an M6
  ticket. A changed proposal invalidates prior approvals.
- The gateway can only *request*; it cannot resolve its own ticket.
- The final activation approval remains the M11 approval session. M12
  authorization is an additional workflow gate, not a substitute.

### 5.9 M11 activation bridge (`activation/bridge.ts`)

Purpose: drive the existing M11 pipeline; never bypass it.

Rules:

- Construct a `HandoffInput` whose `proposalId` and proposal hash are bound to
  the approved M12 proposal; M11 still re-derives the candidate.
- Call M11 `submit → evaluate → stage → runTests → validateSecurity → review →
  requestApproval`; human approvers act on the M11 session.
- Call M11 `activate` only after the M11 approval session is complete.
- The bridge has no direct access to the live store or permit authority.
- If any M11 gate fails, the bridge records the failure and stops. It does not
  retry with altered artifacts.
- The bridge never calls M11 internal mutation helpers directly.

### 5.10 Outcome tracker and feedback (`outcome/*`)

Purpose: verify post-activation behavior and feed results back.

Rules:

- Consume M11 monitor results and M10 runtime observations.
- Post-activation success/failure becomes trusted experience (if execution mode
  is real) and can form new knowledge.
- A threshold breach is signaled to M11; M11's monitor decides rollback.
  M12 does not roll back directly.
- Rollback outcomes are recorded in the evolution ledger and become evidence
  for follow-up proposals.
- Repeated failure of the same proposal class raises a human escalation rather
  than generating an unbounded retry loop.

### 5.11 Evolution ledger (`history/*`)

Purpose: one append-only, tamper-evident record of the whole loop.

Each entry links:

`experience → knowledge → weakness → proposal → experiment → verdict →
authorization → candidate → activation → outcome → rollback`

Rules:

- Hash-chained, canonical serialization, genesis hash, monotonic sequence.
- Bounded retention with an anchor (`anchorHash`, `evictedCount`,
  `headHash`, `totalRecords`), following M10/M11 precedent.
- Mirror to M10/M11 audit where vocabulary permits; mirror failure is recorded,
  never silently dropped.
- No secrets/raw content; references and hashes only.
- Ledger verification is exposed as a read-only method; no API mutates past
  entries.

---

## 6. Data flow

```
[control plane Run/Event]
        │
        ▼
M10 runtime observer (read-only, redacted, trusted/simulated)
        │
        ▼
M12 ExperienceCollector ──► ExperienceStore (bounded; M5 adapter)
        │
        ▼
M12 KnowledgeFormer (>= N independent trusted experiences)
        │
        ▼
KnowledgeStore (validated / stale / superseded; provenance + hash)
        │
        ├──────────────► M12 PerformanceBaseline / MetricSeries
        │                        │
        │                        ▼
        │                M12 WeaknessAnalyzer (ranked, advisory)
        │                        │
        ▼                        ▼
M12 ProposalEngine (validated knowledge + weakness)
        │  scope check (deny security root)
        ▼
EvolutionProposal (exact changes, evidence, baseline, risk, rollback)
        │  freeze criteria + baseline hash
        ▼
ExperimentRunner (M11 isolated workspace; no live store)
        │
        ▼
ExperimentResult (immutable; tests, security, metrics)
        │
        ▼
IndependentEvaluator (frozen criteria; not the author)
        │
        ▼
EvaluationVerdict (PASS/FAIL/INCONCLUSIVE)
        │
        ▼
HumanAuthorizationGateway (request only; human-only; multi-role)
        │
        ▼
M11 ActivationBridge → M11 pipeline (rechecks every gate)
        │
        ▼
M11 candidate → ACTIVE version → runtime monitor
        │
        ▼
M12 OutcomeTracker → ExperienceCollector / KnowledgeFormer / EvolutionLedger
```

Failures at any stage produce a recorded negative result and stop the loop for
that proposal. There is no implicit retry with weakened criteria.

---

## 7. State machines

M12 state machines are additive and do not replace M10/M11 machines. M11
remains authoritative for candidate/version/activation states.

### 7.1 Experience

```
RECEIVED → NORMALIZED → PERSISTED
                    ├→ REJECTED (untrusted/unparseable/redaction failure)
                    └→ DEDUPED (already known source event)
PERSISTED → EXPIRED (retention bound reached)
```

### 7.2 Knowledge

```
OBSERVATION → LESSON → HYPOTHESIS → VALIDATED_KNOWLEDGE
      │          │          │               │
      └──────────┴──────────┴───────────────┴→ REJECTED
VALIDATED_KNOWLEDGE → STALE | SUPERSEDED
```

Promotion edges are only the existing allowed hierarchy edges; no skipping.

### 7.3 Weakness

```
DETECTED → RANKED → PROPOSAL_READY → ADDRESSED
                             └─────→ DISMISSED (human)
```

### 7.4 Evolution proposal

```
DRAFT → VALIDATED → EXPERIMENT_READY → EXPERIMENTING
      → EVALUATED → AWAITING_HUMAN
      → APPROVED → HANDED_OFF → CANDIDATE_PENDING
      → CANDIDATE_ACTIVE → VERIFIED
      → ROLLED_BACK
Any state → REJECTED | INCONCLUSIVE (terminal for this proposal)
```

`APPROVED` here means "human authorized proceeding to M11", not "activation
authorized". M11's own approval remains mandatory.

### 7.5 Experiment

```
CREATED → RUNNING → COMPLETED | FAILED | ABORTED
COMPLETED → EVALUATED
```

### 7.6 Evaluation verdict

```
PENDING → PASS | FAIL | INCONCLUSIVE
```

Verdicts are immutable.

### 7.7 Evolution ledger

Append-only. Transitions are new entries, never edits. Verification checks
sequence continuity, previous-hash linkage, and the retention anchor.

---

## 8. Data contracts (design sketch)

Names are illustrative; M12.1 will finalize exact TypeScript types.

```ts
interface ExperienceRecord {
  experienceId: string;
  sourceEventId?: string;
  runId?: string;
  taskId?: string;
  projectId?: string;
  kind: "run" | "evaluation" | "failure" | "recovery" | "activation" | "rollback";
  outcome: "success" | "failure" | "partial" | "unknown";
  executionMode: string;
  trusted: boolean;
  provenance: "production" | "simulated";
  summary: string;                 // redacted, bounded
  evidenceRefs: EvidenceRef[];
  metrics?: Record<string, number>;
  recordedAt: string;
  correlationId: string;
  integrityHash: string;
}

interface KnowledgeRecord {
  knowledgeId: string;
  type: "OBSERVATION" | "LESSON" | "HYPOTHESIS" | "VALIDATED_KNOWLEDGE";
  supportingExperienceIds: string[];
  claim: string;
  confidence: number;
  applicability: string;
  validationStatus: "UNVALIDATED" | "PENDING" | "VALIDATED" | "REJECTED";
  evidenceRefs: EvidenceRef[];
  validUntil?: string;
  provenanceChain: string[];
  contentHash: string;
  createdAt: string;
}

interface PerformanceBaseline {
  baselineId: string;
  projectId: string;
  componentId: string;
  metric: string;
  definitionHash: string;
  value: number;
  sampleCount: number;
  frozenAt: string;
  approvedBy?: string;
  contentHash: string;
}

interface WeaknessRecord {
  weaknessId: string;
  category: string;
  componentId?: string;
  frequency: number;
  severity: "LOW" | "MEDIUM" | "HIGH" | "CRITICAL";
  recency: number;
  score: number;
  evidenceIds: string[];
  recommendedAction: string;
  createdAt: string;
}

interface EvolutionProposal {
  proposalId: string;
  knowledgeIds: string[];
  weaknessId?: string;
  title: string;
  rationale: string;
  targetScope: { files: string[]; componentIds: string[] };
  changes: FileChange[];           // exact diff, M11-compatible
  expectedBenefit: {
    metric: string;
    definitionHash: string;
    baselineValue: number;
    predictedValue: number;
    method: string;
  };
  risk: {
    securityImpact: "NONE" | "LOW" | "MEDIUM" | "HIGH" | "CRITICAL";
    permissionChanges: boolean;
    policyChanges: boolean;
    regressionRisk: number;
    rollbackComplexity: "SIMPLE" | "MODERATE" | "COMPLEX";
  };
  requiredRoles: string[];
  rollbackPlan: RollbackPlan;
  evidenceRefs: EvidenceRef[];
  experimentPlan: {
    testSpecs: TestSpec[];
    criteria: EvaluationCriterion[];
    environment: "development" | "staging";
  };
  contentHash: string;
  status: EvolutionProposalState;
}

interface ExperimentResult {
  experimentId: string;
  proposalId: string;
  proposalHash: string;
  baselineHash: string;
  workspaceHash: string;
  appliedChangesHash: string;
  criteriaHash: string;
  testReport: TestReport;
  securityReport: SecurityReport;
  metrics: Record<string, number>;
  status: "COMPLETED" | "FAILED" | "ABORTED";
  executionMode: string;
  trusted: boolean;
  startedAt: string;
  completedAt?: string;
  contentHash: string;
}

interface EvaluationVerdict {
  verdictId: string;
  proposalId: string;
  experimentId: string;
  experimentHash: string;
  criteriaHash: string;
  evaluator: M11Actor;
  decision: "PASS" | "FAIL" | "INCONCLUSIVE";
  benefit: number;
  regression: number;
  reasons: string[];
  evaluatedAt: string;
  contentHash: string;
}

interface EvolutionRecord {
  sequence: number;
  kind:
    | "EXPERIENCE"
    | "KNOWLEDGE"
    | "WEAKNESS"
    | "PROPOSAL"
    | "EXPERIMENT"
    | "VERDICT"
    | "AUTHORIZATION"
    | "CANDIDATE"
    | "ACTIVATION"
    | "OUTCOME"
    | "ROLLBACK";
  subjectId: string;
  previousHash: string;
  integrityHash: string;
  recordedAt: string;
  payloadHash: string;
}
```

Integration adapters:

- `EvolutionProposal.changes` is the same `FileChange` structure M11 consumes.
- `ExperimentRunner` uses M11 `createIsolatedWorkspace` and `runTests`.
- `ActivationBridge` uses M11 `createSelfImprovementPipeline` and its
  `submit/evaluate/stage/runTests/validateSecurity/review/requestApproval/
  activate` methods.
- `ExperienceCollector` consumes M10 observer outputs and M11 monitor results.
- `KnowledgeFormer` writes through M5 `MemoryFacade` with `MemoryOperationContext`
  and provenance.
- `EvolutionLedger` mirrors compatible events through M11/M10 audit layers.

---

## 9. Threat model

| # | Threat | Impact | Controls | Residual risk |
|---|--------|--------|----------|---------------|
| T1 | AI proposes a change to the security root / gates | Full bypass | `m12/scope.ts` deny list; M11 `isSecurityRootPath`; M11 activation gate recheck | Deny list must stay complete; audited in M12.1 |
| T2 | AI self-approves or forges approval | Unauthorized activation | M11 approval requires human `M11Actor`; M6 ticket; one human per role; requester cannot approve | Same-process role separation is not organizational separation |
| T3 | Prompt injection in run output or memory | Poisoned knowledge/proposal | M6 `redactSecrets`; trusted/simulated tags; bounded text; evidence hashes; no raw content | Injection can still bias an LLM proposal; human review remains |
| T4 | Memory poisoning | Bad lessons/proposals | Validation gates, independent-source minimum, provenance, integrity hash, stale handling | Compromised write path could poison; durable integrity needs keys |
| T5 | Forged proposal/handoff | M11 evaluates wrong artifact | `proposalHash` binding; M11 re-derives candidate hash; approval references content | Handoff approval semantics are workflow, not cryptographic |
| T6 | Replay of a prior approval | Reuse old authorization | M6 TTL/status/consume; M11 ticket scope + fingerprint; one-time activation guard | Cross-process replay needs durable ticket store |
| T7 | Partial write / crash during activation | Split brain | M11.4 compensation and `restoreActive`; failed activation preserves active version | In-memory crash recovery still fails closed/loses state |
| T8 | Failed rollback leaves inconsistency | Corrupt state | M11 rollback checkpoint binding + compensation; M12 records and escalates | Underlying storage refusal cannot always be compensated |
| T9 | Audit tampering/truncation | Concealment | Hash chains, anchors, mirroring, bounded retention | SHA-256 without a secret key cannot stop a full-write adversary |
| T10 | Simulated execution treated as real | False evidence | `executionMode`/`trusted`; simulated excluded from knowledge promotion | Misconfigured mode can still mislabel; require explicit real mode |
| T11 | Resource exhaustion / runaway loop | DoS | `M12_LIMITS`; bounded stores; one active experiment per target; M10/M11 limits | Process-level resource controls are outside this library |
| T12 | Malicious test content executed | Code execution | Current M11 runner is file-content assertions only; M12 adds no process sandbox | A future real sandbox needs a separate approved design |
| T13 | Collusion between proposer and evaluator | Rubber-stamping | Evaluator cannot author proposals; frozen criteria hash; human review | Automated independence is limited in one process |
| T14 | Baseline manipulation | Fake benefit | Baselines immutable; updates human-approved and audited; definition hash | Human can approve a bad baseline |
| T15 | Unauthorized state transitions | Bypass workflow | Explicit M12 state machines + M11 candidate machine | New code must be tested against transition abuse |
| T16 | Secrets in experience/audit | Leakage | M6 redaction; references/hashes only; bounded summaries | Redaction is pattern-based; unknown secret formats may slip |

No guarantee is claimed beyond the stated controls and tests. In particular,
this design does **not** claim resistance to an adversary with full write access
to the process, storage, or build pipeline.

---

## 10. Security boundaries

1. **No live mutation by M12.** M12 receives no `PermitAuthority`, no writable
   `RepositoryStore`, and no direct `activateCandidate` authority. It can only
   hand data to M11.
2. **M11 is the sole activator.** Activation passes the existing candidate
   state machine, independent gate rechecks, ticket consumption, checkpoint
   integrity, partial-write compensation, and version registry.
3. **AI never authorizes.** Proposal author, experiment runner, evaluator, and
   approver are distinct roles. Only humans approve; one human cannot cover
   multiple required roles.
4. **Immutable referee.** `src/lib/m12/` and all M12 trusted dependencies are
   added to the M11 security root. Candidates cannot modify the evaluator,
   ledger, policy, limits, or bridge.
5. **No privilege expansion.** Proposals cannot add permissions, tools,
   capabilities, or policies. Security-adjacent changes are outside M12 scope
   and require the human-only process.
6. **Evidence before claim.** Knowledge promotion and proposal generation
   require verified evidence, provenance, and minimum independent sources.
7. **Simulated is not trusted.** Only real-mode production observations may
   promote knowledge or baseline production metrics.
8. **Freeze before experiment.** Test specs, criteria, baselines, and metric
   definitions are hashed before execution; post-hoc criteria changes
   invalidate the experiment.
9. **Fail closed.** Malformed input, missing evidence, hash mismatch,
   persistence failure, evaluation uncertainty, or audit failure stops the
   loop; it never defaults to approval.
10. **Audit everything.** Every M12 transition that can influence a proposal,
    evaluation, authorization, activation, or rollback produces a ledger entry
    (and a mirror where vocabulary permits).

---

## 11. Failure and recovery scenarios

| Scenario | Expected behavior | Recovery |
|----------|-------------------|----------|
| Malformed/untrusted event | Reject at collector; record failure | Continue; no knowledge promotion |
| Redaction/serialization failure | Reject record, no raw text stored | Record redaction failure; alert |
| Experience store full | Evict per bound with anchor; or reject | Increment evicted count; verify anchor |
| Knowledge persistence failure | Do not promote; mark pending/rejected | Retry under bounded policy; human can inspect |
| Weakness score insufficient evidence | Not ranked for production | Remains diagnostic only |
| Proposal targets security root | Reject before experiment | Record `SECURITY_VIOLATION`; no handoff |
| Proposal hash mismatch | Reject handoff/experiment | Re-derive; require new proposal |
| Experiment workspace failure | `ABORTED`; discard isolated workspace | No live mutation; no promotion |
| Test runner failure/timeout | `FAILED`/`INCONCLUSIVE` | M12 limit; no retry with weakened tests |
| Security scan failure | `FAILED`; no evaluation pass | Report findings; no promotion |
| Evaluator unavailable | `INCONCLUSIVE` | No authorization request |
| Criteria/baseline hash mismatch | `FAILED` | Freeze new experiment only |
| Approval expired/replayed | M6 rejects | New request; no reuse |
| Human denies | Terminal `REJECTED` for proposal | Knowledge remains for future evidence |
| M11 gate failure | Stop at that stage | Record failure; no bypass |
| M11 partial write during activation | M11 restores pre-state / previous active | M12 records failure and proposes follow-up |
| Activation fails after version creation | M11 marks version rolled back and restores previous | M12 records; no orphan |
| Post-activation regression | M11 monitor threshold → rollback | M12 captures outcome; updates evidence |
| Rollback parent reactivation failure | M11 compensates store/registry; returns error | M12 escalates; ledger records |
| Audit mirror failure | Local chain remains; failure event recorded | Retry/mirror later; no silent drop |
| Process crash | In-memory state lost; live repo unaffected in library context | Fail closed; reconcile from M11 audit/versions when durable |
| Concurrent proposals on same target | Serialize per target; one active experiment | Queue or reject; no overlapping activation |

The design deliberately does not claim automatic crash recovery beyond what
M11 already implements. Durable crash recovery is listed as a limitation.

---

## 12. Test strategy

### 12.1 Unit tests

- Serialization determinism: identical input → identical hash; key-order
  independence; canonicalization rejects unsupported values.
- Limits: every bound is enforced and cannot be configured to zero.
- Scope: security-root paths, M6/M7/M10/M11 enforcement modules, permission
  atoms, and policy files are denied; ordinary product files pass.
- Redaction: representative secrets never appear in records or ledger.
- Trust: simulated/mock observations cannot promote knowledge or baselines.
- Promotion: hierarchy edges only; minimum independent sources; stale handling.
- Weakness scoring: deterministic, bounded, capped inputs.
- Proposal: rejects empty plans; requires evidence, baseline, rollback, and
  exact changes; content hash covers all identity-bearing fields.
- Evaluator: criteria freeze; foreign/missing/tampered experiment → no PASS.
- Authorization: non-human cannot approve; one human cannot cover two roles;
  changed proposal invalidates approval.
- Ledger: chain/sequence/anchor verification; tamper detection within retained
  window.

### 12.2 Integration tests

- Experience → knowledge → weakness → proposal → experiment → verdict →
  authorization → M11 pipeline → activation → outcome → ledger.
- M5 facade persistence and recall with provenance (when a facade/store is
  provided).
- M10 observer → M12 collector dedupe/redaction/provenance.
- M11 monitor threshold → rollback → M12 outcome feedback.
- Audit mirroring and `AUDIT_MIRROR_FAILED` behavior.

### 12.3 Adversarial tests

- Self-approval and forged approval actor.
- Approval replay and expired ticket.
- Forged handoff / proposal hash mismatch.
- Target security root, M11 activation/rollback, M6 policy/approvals/audit.
- Prompt-injection-shaped text in observations and memory.
- Simulated execution presented as production.
- Memory poisoning with conflicting provenance.
- Criteria/baseline replacement after experiment start.
- Evaluator collusion / evaluator as author.
- Concurrent experiment/activation and stale proposal.
- Failure injection at every store/ledger/approval boundary; assert previous
  valid state is preserved or the operation fails closed.
- Partial-write and throw-after-write store wrappers.
- Audit truncation and anchor mismatch.
- Resource-limit exhaustion and termination.

### 12.4 Regression and evidence

- Run the existing M10, M11, M4.5 and memory suites unchanged.
- Re-run M11.2/M11.3/M11.4 adversarial suites for every M12 milestone.
- Record exact counts and commands in each milestone report.
- No milestone is "done" on intent; only on passing tests and a written report.

---

## 13. Milestone breakdown

### M12.1 — Foundations, contracts, and referee protection

- `types.ts`, `limits.ts`, `serialization.ts`, `scope.ts`, `index.ts`.
- Canonical hashing and provenance primitives.
- Scope validator with an explicit security-root/M6/M7/M10/M11/M12 deny list.
- Explicit no-live-write boundary and dependency rules.
- Extend the M11 security root to `src/lib/m12/` and any new trusted
  dependencies, with tests proving protected paths are rejected.
- Re-run all existing M10/M11 suites; record the M11.4 baseline comparison.
- Report: `docs/m12.1-foundations-report.md`.

Exit criteria: deterministic hashing; scope denial; security-root extension
tested; no existing suite regression.

### M12.2 — Experience collection and normalization

- Collector, redaction, dedupe, trust/provenance tagging, bounded store.
- M5 facade adapter (fail-closed) and M10 observer/control-plane integration.
- Tests for malformed input, redaction, simulation tagging, bounds, dedupe.
- Report: `docs/m12.2-experience-report.md`.

Exit criteria: no raw secrets or raw run content retained; simulated excluded
from promotion; bounded and deterministic.

### M12.3 — Performance measurement and weakness identification

- Baseline registry (human-approved updates), metric definitions and series.
- Regression/benefit comparison with sample-count honesty.
- Weakness clustering and ranking.
- Tests for determinism, bounds, stale baselines, and insufficient evidence.
- Report: `docs/m12.3-measurement-report.md`.

Exit criteria: reproducible metrics; no production ranking from simulated or
insufficient data; baseline mutation requires human approval.

### M12.4 — Knowledge and memory formation

- Observation aggregation and gated promotion.
- M5 persistence with provenance, integrity, and staleness.
- Poisoning and conflicting-evidence handling.
- Tests for minimum independent sources, hierarchy edges, persistence failure,
  stale/superseded behavior, and recall.
- Report: `docs/m12.4-knowledge-report.md`.

Exit criteria: knowledge is durable through the facade (when configured),
traceable to evidence, and never promoted from untrusted data.

### M12.5 — Improvement proposal generation

- Proposal engine with exact `FileChange[]`, rationale, baseline benefit,
  risk classification, required roles, and rollback plan.
- Proposal hash binding and M11-compatible handoff adapter.
- Scope enforcement and rejection of empty/no-op plans.
- Tests for hash coverage, scope denial, determinism, evidence binding, and
  rejection of plans that weaken tests/security.
- Report: `docs/m12.5-proposal-report.md`.

Exit criteria: every proposal is evidence-bound, scoped, reversible, and
M11-compatible; no stub plans.

### M12.6 — Isolated experimentation and independent evaluation

- Experiment runner over M11 isolated workspace; frozen inputs and criteria.
- Immutable `ExperimentResult`; independent evaluator; verdict ledger.
- Tests for workspace isolation, no live mutation, freeze enforcement,
  tamper/foreign result rejection, and evaluator/author separation.
- Report: `docs/m12.6-experiment-report.md`.

Exit criteria: experiments cannot touch the live store; verdicts cannot be
influenced by post-hoc criteria or the proposal author.

### M12.7 — Human authorization and M11 integration

- Authorization gateway (request-only, multi-role, human-only, content-bound).
- M11 bridge that drives the existing pipeline and never bypasses gates.
- End-to-end loop with mock humans and M11 activation/rollback.
- Adversarial tests for self-approval, replay, forged handoff, gate bypass, and
  security-root targeting.
- Report: `docs/m12.7-authorization-activation-report.md`.

Exit criteria: activation occurs only through M11; all M11 gates re-run; no
M12 path mutates the live store.

### M12.8 — Verification, rollback feedback, evolution history, and audit

- Outcome tracker and feedback into experience/knowledge.
- Evolution ledger with anchors, mirroring, and verification.
- Post-activation verification and rollback feedback scenarios.
- Full adversarial audit of M12 against this threat model.
- Report: `docs/m12.8-evolution-history-audit-report.md`.

Exit criteria: the full loop is traceable end-to-end; failed operations
preserve prior valid state or fail closed; existing M10/M11 suites and M12
adversarial suites pass.

---

## 14. Dependencies and implementation order

```
M12.1 Foundations
   │
   ├──► M12.2 Experience
   │        │
   │        ├──► M12.3 Measurement ──┐
   │        │                        │
   │        └──► M12.4 Knowledge ─────┤
   │                                 ▼
   │                            M12.5 Proposal
   │                                 │
   │                                 ▼
   │                            M12.6 Experiment + Evaluation
   │                                 │
   │                                 ▼
   │                            M12.7 Authorization + M11 bridge
   │                                 │
   │                                 ▼
   └───────────────────────────► M12.8 Outcome + Ledger + Audit
```

Dependency notes:

- M12.3 and M12.4 may proceed in parallel after M12.2, but both depend on
  M12.1 contracts.
- M12.5 depends on validated knowledge (M12.4), measurement (M12.3), and scope
  (M12.1).
- M12.6 depends on M12.5 and reuses M11 isolated workspace/test/security
  modules.
- M12.7 depends on M12.5, M12.6, and the existing M11 pipeline; it must not
  duplicate M11 gates.
- M12.8 depends on M12.7 and on M11 monitoring/rollback.
- No milestone may start before the previous milestone's report and validation
  evidence exist, except parallel work explicitly noted above.

---

## 15. Explicit limitations and remaining risks

1. **In-memory architecture.** The in-tree repository, knowledge, audit, and
   ledger stores are in-memory. A process restart loses them. M5 is
   storage-agnostic but the shipped store is in-memory. M12 does not claim
   durable crash recovery.
2. **Unkeyed integrity.** SHA-256 hash chains detect accidental or
   partial-tamper changes but do not stop an adversary with full write access
   and the ability to recompute the chain. Keyed integrity/HMAC with an
   externally held key is not implemented and is a remaining risk noted by
   M11.4.
3. **Cross-process approval/replay.** Approval tickets and replay protection
   live in-process. Multi-process or multi-tenant deployment needs a durable,
   shared ticket store with atomic consume semantics.
4. **No real code sandbox.** M11's current test runner evaluates declared
   file-content assertions; it does not execute arbitrary processes. M12
   experimentation is isolated at the workspace/state level, not a general
   code-execution sandbox. Any process-level sandbox is a separate,
   human-approved capability.
5. **No autonomous code synthesis guarantee.** M12 defines proposal and diff
   contracts; it does not guarantee that an external model can produce a
   correct, novel, or secure fix. Proposal quality is bounded by the proposer
   and by human review.
6. **Limited automated independence.** Proposer/evaluator separation is
   enforced by role and API design within one process. It is not formal
   organizational or cryptographic independence. Human security/review roles
   remain required.
7. **Human bottleneck and judgment.** Baselines, activation, security-adjacent
   changes, and rollback escalation ultimately depend on human decisions. A
   human can approve a bad baseline or change; M12 records evidence but cannot
   eliminate that risk.
8. **Redaction is pattern-based.** M6 `redactSecrets` handles known secret
   shapes; unrecognized secret formats may still leak into observations.
9. **Scope deny list completeness.** Security depends on the scope list and
   security root staying complete. New trusted modules must be added to the
   root in the same change that introduces them.
10. **M11.5 audit outstanding.** No independent M11.5 audit report exists. The
    M11.4 baseline is green, but its residual risks remain open. M12.1/M12.7
    must re-run the M11 adversarial suites and should not claim more than the
    tests show.
11. **Single-process concurrency only.** M12's serialization of experiments and
    activations is per-process. Distributed coordination is out of scope.
12. **No capability/consciousness claim.** M12 is controlled engineering
    automation with human authorization, not autonomous self-authorized
    evolution.

---

## 16. Validation evidence (read-only, this design phase)

No implementation files were changed. No commit, amend, push, or reset was
performed.

Existing suites run during design:

| Suite | Command | Result |
|-------|---------|--------|
| M11 (all, incl. M11.2/M11.3/M11.4 adversarial) | `npx jest src/lib/m11 --runInBand` | 18 suites / 186 tests passed |
| M10 (all) | `npx jest src/lib/m10 --runInBand` | 17 suites / 301 tests passed |
| M4.5 learning | `npx jest src/lib/learning --runInBand` | 1 suite / 44 tests passed |
| TypeScript | `npx tsc --noEmit` | exit 0 |

The M11 counts match the M11.4 baseline (18 suites / 186 tests). The M5 memory
suite run was interrupted during this design pass and is therefore not cited as
evidence. No production build was run in this design-only pass; M12.1 must
establish a fresh full validation baseline (including lint and build) before
implementation.

---

## 17. Completion report

### Inspected

M10/M11/M5/M6/M7/M4.5 implementation and tests, the M10 design record, the
M11.3 and M11.4 reports, control-plane event/run types, and package/config.

### Findings

- M11 provides a strong, tested activation/approval/rollback/audit boundary and
  is the correct authority for privileged change.
- M10 provides observation, evaluation, failure detection, diagnosis,
  self-healing, learning contracts, and proposal contracts.
- M12's missing pieces are experience aggregation, durable knowledge
  formation, performance baselines, weakness ranking, real proposal planning,
  experiment records, independent evaluation, human authorization orchestration,
  and an end-to-end evolution ledger.
- The M10 learning persistence and proposal engine contain documented stubs
  that cannot support autonomous evolution as-is.
- A dependency-integrity observation around `m10/evaluation/index.ts` was found
  by inspection; it is not reproduced and is not modified here.

### Architecture decisions

- M12 is an evidence/orchestration layer, not a new mutation authority.
- All privileged activation flows through the existing M11 pipeline.
- The M12 referee (scope, limits, evaluator, ledger, authorization bridge) is
  added to the M11 security root and cannot be modified by candidates.
- Knowledge/proposals are evidence-bound and hash-bound; humans authorize;
  simulations never count as production evidence.
- The loop is bounded at every stage and fails closed.

### Unresolved risks

Durable persistence, keyed integrity, cross-process ticket/replay safety,
absence of a real code sandbox, limited automated independence, pattern-based
redaction, and the incomplete M11.5 independent audit.

### Status

**M12 design complete.** Implementation has not started. The design is ready
for review against the M11 security boundaries before M12.1 begins.

### Exact next recommended milestone

**M12.1 — Foundations, contracts, and referee protection.** Implement the M12
contracts, limits, canonical hashing, scope/security-root protection, and the
no-live-write boundary, then re-run the M10/M11 suites and write
`docs/m12.1-foundations-report.md`. Do not start M12.2 until M12.1's validation
evidence exists.
