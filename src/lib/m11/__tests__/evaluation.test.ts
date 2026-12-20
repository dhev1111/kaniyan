import { computeWorkspaceHash, evaluateCandidate, generateCandidate } from "@/lib/m11";
import { AI_ACTOR, DEFAULT_CHANGES, makeCandidate, makeHandoff } from "./fixtures";

describe("M11 evaluation — confidence and coverage", () => {
  it("returns SUCCESS at confidence 0.8 with full coverage", () => {
    const candidate = makeCandidate();
    const result = evaluateCandidate(candidate, {});
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.data.report.status).toBe("SUCCESS");
    expect(result.data.report.confidence).toBeGreaterThanOrEqual(0.8);
    expect(result.data.report.coverage).toBeGreaterThanOrEqual(0.8);
    expect(result.data.report.criteriaResults).toHaveLength(1);
    expect(result.data.report.criteriaResults[0].met).toBe(true);
    expect(result.data.report.evidenceRefs.length).toBeGreaterThanOrEqual(2);
  });

  it("computes the deterministic post-state hash", () => {
    const candidate = makeCandidate();
    const result = evaluateCandidate(candidate, {});
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.expectedPostHash).toBe(
      computeWorkspaceHash({ "src/feature/hello.ts": "export const hello = 'world';\n" })
    );
  });

  it("reports a structural failure when changes cannot be applied", () => {
    const generated = generateCandidate({
      handoff: makeHandoff(),
      changes: [{ path: "missing.ts", operation: "UPDATE", content: "x" }],
      createdBy: AI_ACTOR,
      correlationId: "corr-1",
    });
    expect(generated.ok).toBe(true);
    if (!generated.ok) return;
    const result = evaluateCandidate(generated.data, {});
    expect(result.ok).toBe(false);
  });

  it("evaluates against a non-empty base repository", () => {
    const candidate = makeCandidate();
    const result = evaluateCandidate(candidate, { "existing.ts": "keep me" });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.report.status).toBe("SUCCESS");
    expect(result.data.expectedPostHash).toBe(
      computeWorkspaceHash({
        "existing.ts": "keep me",
        "src/feature/hello.ts": "export const hello = 'world';\n",
      })
    );
  });

  it("keeps DEFAULT_CHANGES aligned with the fixture candidate", () => {
    expect(DEFAULT_CHANGES[0].path).toBe("src/feature/hello.ts");
  });
});
