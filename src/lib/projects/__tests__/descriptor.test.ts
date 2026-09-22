import { validateDescriptor, validateProjectId, validateProjectVersion, validateGoal } from "@/lib/projects/validation";
import { baseProject } from "./fixtures";

describe("M7 – descriptor validation", () => {
  it("accepts a valid descriptor", () => {
    const result = validateDescriptor(baseProject());
    expect(result.valid).toBe(true);
    expect(result.errors).toHaveLength(0);
  });

  it("rejects non-object descriptors", () => {
    for (const bad of [null, undefined, 42, "project", []]) {
      const result = validateDescriptor(bad);
      expect(result.valid).toBe(false);
    }
  });

  it("rejects empty projectId", () => {
    const issues = validateProjectId("");
    expect(issues.length).toBeGreaterThan(0);
  });

  it("rejects projectId exceeding 128 chars", () => {
    const longId = "a".repeat(129);
    const issues = validateProjectId(longId);
    expect(issues.length).toBeGreaterThan(0);
  });

  it("rejects invalid projectId format", () => {
    const issues = validateProjectId("Invalid-Project!");
    expect(issues.length).toBeGreaterThan(0);
  });

  it("validates semver projectVersion", () => {
    const issues = validateProjectVersion("1.0.0");
    expect(issues).toHaveLength(0);
  });

  it("rejects non-semver projectVersion", () => {
    const issues = validateProjectVersion("v1.0");
    expect(issues.length).toBeGreaterThan(0);
  });

  it("rejects empty goal", () => {
    const issues = validateGoal("");
    expect(issues.length).toBeGreaterThan(0);
  });

  it("rejects goal exceeding 2048 chars", () => {
    const issues = validateGoal("a".repeat(2049));
    expect(issues.length).toBeGreaterThan(0);
  });
});
