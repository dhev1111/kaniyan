import { createCheckpoint, verifyCheckpointIntegrity } from "@/lib/projects/checkpoints";
import type { TaskStatus } from "@/lib/projects/types";

describe("M7 – checkpoints", () => {
  const makeStates = (entries: [string, string][]) => new Map<string, TaskStatus>(entries as [string, TaskStatus][]);

  it("creates a valid checkpoint", () => {
    const taskStates = makeStates([["task-1", "completed"]]);
    const checkpoint = createCheckpoint(
      "project-1",
      "1.0.0",
      taskStates,
      ["task-1"],
      [],
      { actor: "test", operationId: "op-1", version: "1.0.0" }
    );
    expect(checkpoint.projectId).toBe("project-1");
    expect(checkpoint.integrityHash).toBeDefined();
    expect(checkpoint.integrityHash.length).toBe(64);
  });

  it("verifies integrity of a valid checkpoint", () => {
    const taskStates = makeStates([["task-1", "completed"]]);
    const checkpoint = createCheckpoint(
      "project-1",
      "1.0.0",
      taskStates,
      ["task-1"],
      [],
      { actor: "test", operationId: "op-1", version: "1.0.0" }
    );
    const result = verifyCheckpointIntegrity(checkpoint);
    expect(result.valid).toBe(true);
  });

  it("rejects corrupted checkpoint", () => {
    const taskStates = makeStates([["task-1", "completed"]]);
    const checkpoint = createCheckpoint(
      "project-1",
      "1.0.0",
      taskStates,
      ["task-1"],
      [],
      { actor: "test", operationId: "op-1", version: "1.0.0" }
    );
    const corrupted = { ...checkpoint, integrityHash: "invalid-hash" };
    const result = verifyCheckpointIntegrity(corrupted);
    expect(result.valid).toBe(false);
  });

  it("rejects checkpoint exceeding max size", () => {
    const largeState = makeStates([["task-1", "completed"]]);
    const checkpoint = createCheckpoint(
      "project-1",
      "1.0.0",
      largeState,
      ["task-1"],
      [],
      { actor: "test", operationId: "op-1", version: "1.0.0", recoverableExecutionState: "a".repeat(10 * 1024 * 1024) }
    );
    const result = verifyCheckpointIntegrity(checkpoint);
    expect(result.valid).toBe(false);
  });
});
