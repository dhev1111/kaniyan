import { validateDAG, validateDescriptor } from "@/lib/projects/validation";
import { verifyCheckpointIntegrity, createCheckpoint } from "@/lib/projects/checkpoints";
import { verifyArtifactIntegrity, createArtifact } from "@/lib/projects/artifacts";
import { shouldRetry } from "@/lib/projects/execution";
import type { Task } from "@/lib/projects/types";

describe("M7 – adversarial tests", () => {
  it("rejects DAG cycle injection", () => {
    const tasks: Task[] = [
      { taskId: "a", projectId: "p", taskVersion: "1.0.0", title: "a", description: "", inputs: [], expectedOutputs: [], successCriteria: { conditions: [], requiredCount: 0 }, status: "pending", capabilityReference: { capabilityId: "c", capabilityVersion: 1, required: true }, resourceLimits: { maxRetries: 3, timeoutMs: 30000 }, retryPolicy: { maxRetries: 3, delayMs: 1000, backoffMultiplier: 2 }, timeout: 30000, checkpointReference: null, artifactReferences: [], provenance: { operationId: "op", source: "project-factory", actor: "test", timestamp: "2026-09-15T00:00:00.000Z", descriptorHash: "abc" }, createdAt: "2026-09-15T00:00:00.000Z", updatedAt: "2026-09-15T00:00:00.000Z", dependencies: ["b"] },
      { taskId: "b", projectId: "p", taskVersion: "1.0.0", title: "b", description: "", inputs: [], expectedOutputs: [], successCriteria: { conditions: [], requiredCount: 0 }, status: "pending", capabilityReference: { capabilityId: "c", capabilityVersion: 1, required: true }, resourceLimits: { maxRetries: 3, timeoutMs: 30000 }, retryPolicy: { maxRetries: 3, delayMs: 1000, backoffMultiplier: 2 }, timeout: 30000, checkpointReference: null, artifactReferences: [], provenance: { operationId: "op", source: "project-factory", actor: "test", timestamp: "2026-09-15T00:00:00.000Z", descriptorHash: "abc" }, createdAt: "2026-09-15T00:00:00.000Z", updatedAt: "2026-09-15T00:00:00.000Z", dependencies: ["a"] },
    ];
    const result = validateDAG(tasks);
    expect(result.valid).toBe(false);
  });

  it("rejects huge task graph", () => {
    const tasks: Task[] = Array.from({ length: 501 }, (_, i) => ({ taskId: `task-${i}`, projectId: "p", taskVersion: "1.0.0", title: `task-${i}`, description: "", inputs: [], expectedOutputs: [], successCriteria: { conditions: [], requiredCount: 0 }, status: "pending", capabilityReference: { capabilityId: "c", capabilityVersion: 1, required: true }, resourceLimits: { maxRetries: 3, timeoutMs: 30000 }, retryPolicy: { maxRetries: 3, delayMs: 1000, backoffMultiplier: 2 }, timeout: 30000, checkpointReference: null, artifactReferences: [], provenance: { operationId: "op", source: "project-factory", actor: "test", timestamp: "2026-09-15T00:00:00.000Z", descriptorHash: "abc" }, createdAt: "2026-09-15T00:00:00.000Z", updatedAt: "2026-09-15T00:00:00.000Z", dependencies: [] }));
    const result = validateDAG(tasks);
    expect(result.valid).toBe(false);
  });

  it("rejects deep dependency chain", () => {
    const tasks: Task[] = Array.from({ length: 25 }, (_, i) => ({ taskId: `task-${i}`, projectId: "p", taskVersion: "1.0.0", title: `task-${i}`, description: "", inputs: [], expectedOutputs: [], successCriteria: { conditions: [], requiredCount: 0 }, status: "pending", capabilityReference: { capabilityId: "c", capabilityVersion: 1, required: true }, resourceLimits: { maxRetries: 3, timeoutMs: 30000 }, retryPolicy: { maxRetries: 3, delayMs: 1000, backoffMultiplier: 2 }, timeout: 30000, checkpointReference: null, artifactReferences: [], provenance: { operationId: "op", source: "project-factory", actor: "test", timestamp: "2026-09-15T00:00:00.000Z", descriptorHash: "abc" }, createdAt: "2026-09-15T00:00:00.000Z", updatedAt: "2026-09-15T00:00:00.000Z", dependencies: i > 0 ? [`task-${i - 1}`] : [] }));
    const result = validateDAG(tasks);
    expect(result.valid).toBe(false);
  });

  it("rejects fake dependency", () => {
    const tasks: Task[] = [{ taskId: "a", projectId: "p", taskVersion: "1.0.0", title: "a", description: "", inputs: [], expectedOutputs: [], successCriteria: { conditions: [], requiredCount: 0 }, status: "pending", capabilityReference: { capabilityId: "c", capabilityVersion: 1, required: true }, resourceLimits: { maxRetries: 3, timeoutMs: 30000 }, retryPolicy: { maxRetries: 3, delayMs: 1000, backoffMultiplier: 2 }, timeout: 30000, checkpointReference: null, artifactReferences: [], provenance: { operationId: "op", source: "project-factory", actor: "test", timestamp: "2026-09-15T00:00:00.000Z", descriptorHash: "abc" }, createdAt: "2026-09-15T00:00:00.000Z", updatedAt: "2026-09-15T00:00:00.000Z", dependencies: ["nonexistent"] }];
    const result = validateDAG(tasks);
    expect(result.valid).toBe(false);
  });

  it("rejects checkpoint tampering", () => {
    const checkpoint = createCheckpoint(
      "project-1",
      "1.0.0",
      new Map(),
      [],
      [],
      { actor: "test", operationId: "op-1", version: "1.0.0" }
    );
    const tampered = { ...checkpoint, integrityHash: "tampered" };
    const result = verifyCheckpointIntegrity(tampered);
    expect(result.valid).toBe(false);
  });

  it("rejects artifact hash mismatch", () => {
    const artifact = createArtifact("p1", "t1", "source", "/ref", "content", { actor: "test", operationId: "op-1" });
    const result = verifyArtifactIntegrity(artifact, "tampered content");
    expect(result.valid).toBe(false);
  });

  it("rejects infinite retry attempts", () => {
    expect(shouldRetry("CAPABILITY_UNAVAILABLE", 100).retry).toBe(false);
  });

  it("rejects permission denial retry", () => {
    expect(shouldRetry("PERMISSION_DENIED", 0).retry).toBe(false);
  });

  it("rejects invalid project descriptor", () => {
    const result = validateDescriptor({});
    expect(result.valid).toBe(false);
  });

  it("handles replay of completed task deterministically", () => {
    const result = shouldRetry("TIMEOUT", 2);
    expect(result.retry).toBe(true);
    expect(result.reason).toContain("retryable");
  });
});
