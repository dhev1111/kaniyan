import { createArtifact, verifyArtifactIntegrity, computeContentHash } from "@/lib/projects/artifacts";

describe("M7 – artifacts", () => {
  it("creates a valid artifact", () => {
    const artifact = createArtifact(
      "project-1",
      "task-1",
      "source",
      "/ref/to/source",
      "content",
      { actor: "test", operationId: "op-1" }
    );
    expect(artifact.artifactId).toBeDefined();
    expect(artifact.contentHash).toBe(computeContentHash("content"));
    expect(artifact.size).toBe(Buffer.byteLength("content"));
    expect(artifact.integrityStatus).toBe("valid");
  });

  it("verifies integrity of valid artifact", () => {
    const artifact = createArtifact(
      "project-1",
      "task-1",
      "source",
      "/ref/to/source",
      "content",
      { actor: "test", operationId: "op-1" }
    );
    const result = verifyArtifactIntegrity(artifact, "content");
    expect(result.valid).toBe(true);
  });

  it("rejects hash mismatch", () => {
    const artifact = createArtifact(
      "project-1",
      "task-1",
      "source",
      "/ref/to/source",
      "content",
      { actor: "test", operationId: "op-1" }
    );
    const result = verifyArtifactIntegrity(artifact, "different content");
    expect(result.valid).toBe(false);
  });

  it("rejects oversized artifact", () => {
    expect(() => {
      createArtifact(
        "project-1",
        "task-1",
        "source",
        "/ref",
        "a".repeat(11 * 1024 * 1024),
        { actor: "test", operationId: "op-1" }
      );
    }).toThrow(/exceeds/);
  });
});
