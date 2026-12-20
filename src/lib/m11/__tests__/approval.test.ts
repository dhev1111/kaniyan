import { createApprovalStore } from "@/lib/capabilities/approvals";
import { createActor, createApprovalGateway } from "@/lib/m11";
import {
  AI_ACTOR,
  HUMAN_SECURITY,
  HUMAN_USER,
  makeCandidate,
  makeHandoff,
} from "./fixtures";

function setup() {
  const store = createApprovalStore();
  const gateway = createApprovalGateway(store);
  const candidate = makeCandidate();
  return { store, gateway, candidate };
}

function multiRoleSetup() {
  const store = createApprovalStore();
  const gateway = createApprovalGateway(store);
  const candidate = makeCandidate({
    handoff: makeHandoff({
      requiredApprovals: [
        { role: "security_engineer", required: true, reason: "security" },
        { role: "user", required: true, reason: "user" },
      ],
    }),
  });
  return { store, gateway, candidate };
}

describe("M11 approval — request rules", () => {
  it("issues an M6 ticket for an AI requester", () => {
    const { gateway, candidate } = setup();
    const result = gateway.request({ candidate, requester: candidate.createdBy });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.data.status).toBe("pending");
      expect(result.data.ticketId).toMatch(/^appr-/);
      expect(result.data.requiredRoles).toContain("user");
    }
  });

  it("rejects a human requester", () => {
    const { gateway, candidate } = setup();
    const result = gateway.request({ candidate, requester: HUMAN_USER });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("FORBIDDEN");
  });

  it("rejects a requester other than the candidate creator", () => {
    const { gateway, candidate } = setup();
    const result = gateway.request({ candidate, requester: createActor("other-ai", "ai") });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("FORBIDDEN");
  });

  it("rejects duplicate requests", () => {
    const { gateway, candidate } = setup();
    expect(gateway.request({ candidate, requester: candidate.createdBy }).ok).toBe(true);
    const second = gateway.request({ candidate, requester: candidate.createdBy });
    expect(second.ok).toBe(false);
    if (!second.ok) expect(second.error.code).toBe("CONFLICT");
  });

  it("enforces M6 TTL bounds", () => {
    const { gateway, candidate } = setup();
    expect(
      gateway.request({ candidate, requester: candidate.createdBy, ttlMs: 500 }).ok
    ).toBe(false);
    expect(
      gateway.request({ candidate, requester: candidate.createdBy, ttlMs: 4_000_000 }).ok
    ).toBe(false);
  });
});

describe("M11 approval — approver rules", () => {
  it("rejects an AI approver (cannot impersonate a human)", () => {
    const { gateway, candidate } = setup();
    gateway.request({ candidate, requester: candidate.createdBy });
    const result = gateway.approve(candidate.candidateId, "user", AI_ACTOR);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("FORBIDDEN");
  });

  it("rejects the requester approving its own request", () => {
    const { gateway, candidate } = setup();
    gateway.request({ candidate, requester: candidate.createdBy });
    const result = gateway.approve(candidate.candidateId, "user", candidate.createdBy);
    expect(result.ok).toBe(false);
  });

  it("rejects a role that is not required", () => {
    const { gateway, candidate } = setup();
    gateway.request({ candidate, requester: candidate.createdBy });
    const result = gateway.approve(candidate.candidateId, "admin", HUMAN_USER);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("VALIDATION_FAILED");
  });

  it("rejects unknown candidates", () => {
    const { gateway } = setup();
    const result = gateway.approve("missing", "user", HUMAN_USER);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("NOT_FOUND");
  });
});

describe("M11 approval — role coverage", () => {
  it("requires distinct humans for distinct roles and resolves the M6 ticket", () => {
    const { store, gateway, candidate } = multiRoleSetup();
    const requested = gateway.request({ candidate, requester: candidate.createdBy });
    expect(requested.ok).toBe(true);
    if (!requested.ok) return;

    const first = gateway.approve(candidate.candidateId, "security_engineer", HUMAN_SECURITY);
    expect(first.ok).toBe(true);
    if (first.ok) expect(first.data.status).toBe("pending");

    const second = gateway.approve(candidate.candidateId, "user", HUMAN_USER);
    expect(second.ok).toBe(true);
    if (second.ok) expect(second.data.status).toBe("approved");

    const ticket = store.get(requested.data.ticketId);
    expect(ticket?.status).toBe("approved");
  });

  it("forbids one human covering multiple roles", () => {
    const { gateway, candidate } = multiRoleSetup();
    gateway.request({ candidate, requester: candidate.createdBy });
    expect(gateway.approve(candidate.candidateId, "security_engineer", HUMAN_USER).ok).toBe(true);
    const second = gateway.approve(candidate.candidateId, "user", HUMAN_USER);
    expect(second.ok).toBe(false);
    if (!second.ok) expect(second.error.code).toBe("FORBIDDEN");
  });

  it("denial prevents approval and resolves the M6 ticket as denied", () => {
    const { store, gateway, candidate } = setup();
    const requested = gateway.request({ candidate, requester: candidate.createdBy });
    expect(requested.ok).toBe(true);
    if (!requested.ok) return;

    const denied = gateway.deny(candidate.candidateId, HUMAN_USER, "not acceptable");
    expect(denied.ok).toBe(true);
    if (denied.ok) expect(denied.data.status).toBe("denied");

    const ticket = store.get(requested.data.ticketId);
    expect(ticket?.status).toBe("denied");

    const lateApproval = gateway.approve(candidate.candidateId, "user", HUMAN_SECURITY);
    expect(lateApproval.ok).toBe(false);
    if (!lateApproval.ok) expect(lateApproval.error.code).toBe("INVALID_STATE");
  });
});
