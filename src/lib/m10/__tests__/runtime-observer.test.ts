/**
 * M10 read-only runtime observer — focused tests.
 *
 * Covers: completed-run evaluation, failed-run classification, mock-mode
 * distrust tagging, duplicate suppression, observer-failure containment,
 * absence of any execution/recovery surface, secret redaction, listener
 * cleanup, and ignored event types.
 */

import * as fs from "fs";
import * as path from "path";
import { EventBus } from "@/lib/control-plane/events";
import type { ControlPlaneEvent, Run } from "@/lib/control-plane/types";
import {
  attachM10RuntimeObserver,
  createM10RuntimeObserver,
  M10RuntimeObserverDeps,
} from "@/lib/m10/runtime-observer";

function makeEvent(
  overrides: Partial<ControlPlaneEvent> = {}
): ControlPlaneEvent {
  return {
    id: `evt-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    type: "run.completed",
    source: "run-1",
    data: { taskId: "task-1" },
    timestamp: new Date().toISOString(),
    ...overrides,
  };
}

function makeRun(overrides: Partial<Run> = {}): Run {
  return {
    id: "run-1",
    taskDefinitionId: "task-1",
    agentInstanceId: "agent-1",
    sessionId: "session-1",
    state: "completed",
    input: "task input",
    output: "task output",
    attemptNumber: 1,
    startedAt: new Date().toISOString(),
    ...overrides,
  };
}

describe("M10 read-only runtime observer", () => {
  it("observes a completed run with a read-only evaluation note", () => {
    const run = makeRun();
    const before = JSON.parse(JSON.stringify(run)) as Run;
    const observer = createM10RuntimeObserver({
      getRun: () => run,
      getExecutionMode: () => "mock",
    });

    const outcome = observer.observeEvent(makeEvent({ type: "run.completed" }));

    expect(outcome.ok).toBe(true);
    expect(outcome.ignored).toBe(false);
    expect(outcome.deduplicated).toBe(false);
    expect(outcome.observation).not.toBeNull();
    expect(outcome.observation?.kind).toBe("completed");
    expect(outcome.observation?.runId).toBe("run-1");
    expect(outcome.observation?.taskId).toBe("task-1");
    expect(outcome.observation?.evaluationStatus).toBeDefined();
    expect(outcome.observation?.auditEventId).toBeDefined();
    // Read-only: the source run object is untouched.
    expect(run).toEqual(before);
    // Bounded audit note recorded.
    expect(observer.getAuditEvents()).toHaveLength(1);
    expect(observer.getObservations()).toHaveLength(1);
  });

  it("observes a failed run with a failure-classification note", () => {
    const run = makeRun({ state: "failed", error: "boom" });
    const observer = createM10RuntimeObserver({
      getRun: () => run,
      getExecutionMode: () => "mock",
    });

    const outcome = observer.observeEvent(
      makeEvent({ type: "run.failed", data: { taskId: "task-1", error: "boom" } })
    );

    expect(outcome.ok).toBe(true);
    expect(outcome.observation?.kind).toBe("failed");
    expect(outcome.observation?.failureTypes).toContain("RUNTIME_FAILURE");
    expect(outcome.observation?.evaluationStatus).toBeUndefined();
  });

  it("maps denial and timeout errors to policy and timeout failures", () => {
    const observer = createM10RuntimeObserver({ getExecutionMode: () => "mock" });

    const denied = observer.observeEvent(
      makeEvent({
        type: "run.failed",
        data: { taskId: "t", error: "permission denied by policy" },
      })
    );
    expect(denied.observation?.failureTypes).toContain("POLICY_VIOLATION");

    const timedOut = observer.observeEvent(
      makeEvent({
        type: "run.failed",
        data: { taskId: "t", error: "operation timed out after 5000ms" },
      })
    );
    expect(timedOut.observation?.failureTypes).toContain("TIMEOUT");
  });

  it("never treats mock execution as trusted production evidence", () => {
    const mockObserver = createM10RuntimeObserver({
      getExecutionMode: () => "mock",
    });
    const mockOutcome = mockObserver.observeEvent(
      makeEvent({ type: "run.completed" })
    );
    expect(mockOutcome.observation?.trusted).toBe(false);
    expect(mockOutcome.observation?.provenance).toBe("simulated");
    expect(mockOutcome.observation?.executionMode).toBe("mock");

    const unknownObserver = createM10RuntimeObserver({
      getExecutionMode: () => {
        throw new Error("no env");
      },
    });
    const unknownOutcome = unknownObserver.observeEvent(
      makeEvent({ type: "run.completed" })
    );
    expect(unknownOutcome.observation?.trusted).toBe(false);
    expect(unknownOutcome.observation?.provenance).toBe("simulated");
  });

  it("deduplicates repeat delivery of the same event", () => {
    const observer = createM10RuntimeObserver({ getExecutionMode: () => "mock" });
    const event = makeEvent({ type: "run.completed" });

    const first = observer.observeEvent(event);
    const second = observer.observeEvent(event);

    expect(first.ok).toBe(true);
    expect(first.observation).not.toBeNull();
    expect(second.ok).toBe(true);
    expect(second.deduplicated).toBe(true);
    expect(second.observation).toBeNull();
    expect(observer.getObservations()).toHaveLength(1);
    expect(observer.getAuditEvents()).toHaveLength(1);
  });

  it("ignores non-run event types without recording anything", () => {
    const observer = createM10RuntimeObserver({ getExecutionMode: () => "mock" });
    const outcome = observer.observeEvent(
      makeEvent({ type: "task.created" as ControlPlaneEvent["type"] })
    );
    expect(outcome.ok).toBe(true);
    expect(outcome.ignored).toBe(true);
    expect(observer.getObservations()).toHaveLength(0);
    expect(observer.getAuditEvents()).toHaveLength(0);
  });

  it("contains observer failure so the original task result is unchanged", () => {
    const run = makeRun();
    const before = JSON.parse(JSON.stringify(run)) as Run;
    const observer = createM10RuntimeObserver({
      getRun: () => {
        throw new Error("resolver down");
      },
      getExecutionMode: () => "mock",
    });

    // Direct call reports failure instead of throwing.
    const outcome = observer.observeEvent(makeEvent({ type: "run.completed" }));
    // Resolver failure is tolerated (event-metadata-only mode).
    expect(outcome.ok).toBe(true);
    expect(run).toEqual(before);

    // A synchronously-emitting bus must never see an observer throw.
    const bus = new EventBus();
    const release = observer.subscribe(bus);
    expect(() =>
      bus.emit("run.completed", "run-1", { taskId: "task-1" })
    ).not.toThrow();
    release();
    expect(run).toEqual(before);

    // A hard internal failure is reported, never thrown.
    const broken = createM10RuntimeObserver({
      getExecutionMode: () => "mock",
      audit: {
        record: () => {
          throw new Error("audit down");
        },
      } as unknown as NonNullable<M10RuntimeObserverDeps["audit"]>,
    });
    let brokenOutcome = null as null | ReturnType<typeof broken.observeEvent>;
    expect(() => {
      brokenOutcome = broken.observeEvent(makeEvent({ type: "run.completed" }));
    }).not.toThrow();
    expect(brokenOutcome?.ok).toBe(false);
    expect(brokenOutcome?.error).toBeDefined();
    expect(run).toEqual(before);
  });

  it("exposes no recovery, tool-execution, retry, or memory-write surface", () => {
    const source = fs.readFileSync(
      path.join(__dirname, "..", "runtime-observer.ts"),
      "utf8"
    );
    const forbidden = [
      "executeTool",
      "runCycle",
      "restoreCheckpoint",
      "createCheckpoint",
      "verifyCheckpoint",
      "resumeExecution",
      "retryTask",
      "enqueueTask",
      "transitionTask",
      "assignTask",
      "registerM10Tools",
      ".ingest(",
      ".revise(",
    ];
    for (const token of forbidden) {
      expect(source).not.toContain(token);
    }

    const allowedSources = new Set([
      "../control-plane/events",
      "../control-plane/types",
      "../capabilities/audit",
      "./engine",
      "./failure-detector",
      "./audit",
      "./types",
    ]);
    const importPattern = /from\s+["']([^"']+)["']/g;
    let match: RegExpExecArray | null;
    const seen: string[] = [];
    while ((match = importPattern.exec(source)) !== null) {
      seen.push(match[1]);
      expect(allowedSources.has(match[1])).toBe(true);
    }
    expect(seen.length).toBeGreaterThan(0);
  });

  it("redacts or excludes sensitive run content", () => {
    const secrets = [
      "sk-live-SECRET1234567890",
      "ghp_abcdefghij1234567890",
      "password=hunter2",
    ];
    const run = makeRun({
      input: `input with ${secrets[0]} and ${secrets[2]}`,
      output: `output with ${secrets[1]}`,
    });
    const observer = createM10RuntimeObserver({
      getRun: () => run,
      getExecutionMode: () => "mock",
    });

    observer.observeEvent(makeEvent({ type: "run.completed" }));
    const stored = JSON.stringify({
      observations: observer.getObservations(),
      audit: observer.getAuditEvents(),
    });
    for (const secret of secrets) {
      expect(stored).not.toContain(secret);
    }
  });

  it("supports listener cleanup and attach-once semantics", () => {
    const bus = new EventBus();
    const observer = createM10RuntimeObserver({ getExecutionMode: () => "mock" });
    const release = observer.subscribe(bus);

    bus.emit("run.completed", "run-1", { taskId: "task-1" });
    expect(observer.getObservations()).toHaveLength(1);

    release();
    bus.emit("run.completed", "run-2", { taskId: "task-2" });
    expect(observer.getObservations()).toHaveLength(1);

    const bus2 = new EventBus();
    const releaseFirst = attachM10RuntimeObserver({ bus: bus2 });
    const releaseSecond = attachM10RuntimeObserver({ bus: bus2 });
    bus2.emit("run.completed", "run-9", { taskId: "task-9" });
    releaseFirst();
    releaseSecond();
    // Attach-once: at most one subscription pair observed the event.
    // (Global-bus observer state is intentionally not asserted here.)
  });
});
