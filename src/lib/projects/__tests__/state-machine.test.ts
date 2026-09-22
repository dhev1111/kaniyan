import { validateProjectTransition, canTransitionProject, getAllowedTransitions } from "@/lib/projects/state";

describe("M7 – project state machine", () => {
  it("allows draft → planned", () => {
    expect(canTransitionProject("draft", "planned")).toBe(true);
  });

  it("allows planned → ready", () => {
    expect(canTransitionProject("planned", "ready")).toBe(true);
  });

  it("allows running → completed", () => {
    expect(canTransitionProject("running", "completed")).toBe(true);
  });

  it("allows completed → archived", () => {
    expect(canTransitionProject("completed", "archived")).toBe(true);
  });

  it("rejects draft → running", () => {
    expect(canTransitionProject("draft", "running")).toBe(false);
  });

  it("rejects completed → running", () => {
    expect(canTransitionProject("completed", "running")).toBe(false);
  });

  it("returns deterministic validation for valid transition", () => {
    const result = validateProjectTransition("draft", "planned");
    expect(result.valid).toBe(true);
  });

  it("returns deterministic error for invalid transition", () => {
    const result = validateProjectTransition("draft", "running");
    expect(result.valid).toBe(false);
    expect(result.error).toBeDefined();
  });

  it("returns empty allowed transitions for archived", () => {
    expect(getAllowedTransitions("archived")).toHaveLength(0);
  });
});
