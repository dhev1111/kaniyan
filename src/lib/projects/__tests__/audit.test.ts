import { ProjectAuditLog, createProjectAuditEntry } from "@/lib/projects/audit";
import { M6_LIMITS } from "@/lib/capabilities/limits";

describe("M7 – audit", () => {
  it("records audit entries", () => {
    const log = new ProjectAuditLog();
    const entry = log.append({
      operationId: "op-1",
      actor: "test",
      capabilityType: "tool",
      capabilityId: "project-1",
      capabilityVersion: 1,
      action: "project.create",
      status: "success",
      detail: "Project created",
    });
    expect(entry.seq).toBe(1);
    expect(log.count()).toBe(1);
  });

  it("returns audit events", () => {
    const log = new ProjectAuditLog();
    log.append({
      operationId: "op-1",
      actor: "test",
      capabilityType: "tool",
      capabilityId: "project-1",
      capabilityVersion: 1,
      action: "project.create",
      status: "success",
      detail: "Project created",
    });
    expect(log.list()).toHaveLength(1);
  });

  it("creates project audit entry", () => {
    const entry = createProjectAuditEntry("project.create", "proj-1", "test", "Project created");
    expect(entry.action).toBe("project.create");
    expect(entry.actor).toBe("test");
  });

  it("is bounded by M6 limit", () => {
    const log = new ProjectAuditLog();
    for (let i = 0; i < M6_LIMITS.MAX_AUDIT_RECORDS + 10; i++) {
      log.append({
        operationId: `op-${i}`,
        actor: "test",
        capabilityType: "tool",
        capabilityId: "project-1",
        capabilityVersion: 1,
        action: "project.create",
        status: "success",
        detail: "Test",
      });
    }
    expect(log.count()).toBe(M6_LIMITS.MAX_AUDIT_RECORDS);
  });
});
