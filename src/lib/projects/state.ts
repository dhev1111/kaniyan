import type { ProjectState } from "./types";

const PROJECT_TRANSITIONS: Record<ProjectState, ProjectState[]> = {
  draft: ["planned"],
  planned: ["ready", "cancelled"],
  ready: ["running"],
  running: ["paused", "blocked", "failed", "completed", "cancelled"],
  paused: ["running", "cancelled"],
  waiting_approval: ["ready", "cancelled"],
  blocked: ["ready", "cancelled", "failed"],
  failed: ["draft", "planned"],
  completed: ["archived"],
  cancelled: ["archived"],
  archived: [],
};

export function validateProjectTransition(
  current: ProjectState,
  next: ProjectState
): { valid: boolean; error?: string } {
  const allowed = PROJECT_TRANSITIONS[current] ?? [];
  if (allowed.includes(next)) {
    return { valid: true };
  }
  return {
    valid: false,
    error: `Invalid project transition: ${current} → ${next}. Allowed: ${allowed.join(", ")}`,
  };
}

export function canTransitionProject(from: ProjectState, to: ProjectState): boolean {
  return PROJECT_TRANSITIONS[from]?.includes(to) ?? false;
}

export function getAllowedTransitions(state: ProjectState): ProjectState[] {
  return PROJECT_TRANSITIONS[state] ?? [];
}
