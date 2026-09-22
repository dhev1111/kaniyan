import type { SecurityPolicy } from "@/lib/types";
import type { Task, TaskStatus } from "@/lib/projects/types";

export const STAMP = "2026-09-15T00:00:00.000Z";

export const defaultPolicy: SecurityPolicy = {
  id: "default",
  name: "Default Security Policy",
  description: "Default policy",
  permissions: [
    { resource: "filesystem", action: "read", effect: "allow" },
    { resource: "terminal", action: "execute", effect: "deny" },
  ],
  defaultEffect: "deny",
  selfModification: "deny",
  enabled: true,
  createdAt: STAMP,
  updatedAt: STAMP,
};

export function baseProject(overrides: Record<string, unknown> = {}) {
  return {
    projectId: "test-project-001",
    projectVersion: "1.0.0",
    name: "Test Project",
    goal: "Test goal",
    description: "Test description",
    status: "draft",
    fragments: [],
    constraints: { requiredCapabilities: [], forbiddenCapabilities: [] },
    config: { outputDir: "/tmp/test" },
    ...overrides,
  };
}

export function baseTask(overrides: Record<string, unknown> = {}) {
  return {
    taskId: "test-task-001",
    projectId: "test-project-001",
    taskVersion: "1.0.0",
    title: "Test Task",
    description: "Test task description",
    inputs: [],
    expectedOutputs: [],
    dependencies: [],
    successCriteria: { conditions: [], requiredCount: 0 },
    status: "pending" as TaskStatus,
    capabilityReference: { capabilityId: "test.cap", capabilityVersion: 1, required: true },
    resourceLimits: { maxRetries: 3, timeoutMs: 30000 },
    retryPolicy: { maxRetries: 3, delayMs: 1000, backoffMultiplier: 2 },
    timeout: 30000,
    checkpointReference: null,
    artifactReferences: [],
    provenance: { operationId: "op", source: "project-factory" as const, actor: "test", timestamp: STAMP, descriptorHash: "abc" },
    createdAt: STAMP,
    updatedAt: STAMP,
    ...overrides,
  };
}

export function makeTaskMap(tasks: Array<{ taskId: string; status: string }>): Map<string, Task> {
  return new Map(tasks.map((t) => [t.taskId, { ...baseTask(), ...t, status: t.status as TaskStatus }]));
}
