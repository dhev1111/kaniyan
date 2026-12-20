import {
  AFTER_EXPIRY,
  AI_ACTOR,
  AI_EVALUATOR,
  EVIDENCE_CONTENT,
  HUMAN_SECURITY,
  HUMAN_USER,
  LATER,
  NOW,
  makeAuthorizationDecision,
  makeAuthorizationRequest,
  makeBaseline,
  makeEvidence,
  makeExperiment,
  makeLedgerEntry,
  makeProposalIdentity,
} from "./fixtures";
import {
  validateAuthorizationDecision,
  validateAuthorizationDecisions,
  validateAuthorizationRequest,
  validateBaselineReference,
  validateEvidenceReference,
  validateEvolutionLedgerEntry,
  validateExperimentReference,
  validateProposalIdentity,
  verifyEvidenceReferenceContent,
  verifyProposalIdentityHash,
} from "@/lib/m12";

function issueCodes(report: ReturnType<typeof validateEvidenceReference>): string[] {
  return report.issues.map((entry) => entry.path);
}

describe("M12.1 evidence reference contract", () => {
  it("accepts a well-formed production evidence reference", () => {
    expect(validateEvidenceReference(makeEvidence()).ok).toBe(true);
  });

  it("binds an evidence reference to its exact content", () => {
    const evidence = makeEvidence();
    expect(verifyEvidenceReferenceContent(evidence, EVIDENCE_CONTENT)).toBe(true);
    expect(verifyEvidenceReferenceContent(evidence, "substituted evidence")).toBe(false);
  });

  it("rejects malformed fields and unknown keys", () => {
    expect(validateEvidenceReference({}).ok).toBe(false);
    expect(validateEvidenceReference(makeEvidence({ type: "NOPE" as never })).ok).toBe(false);
    expect(validateEvidenceReference(makeEvidence({ integrityHash: "short" })).ok).toBe(false);
    expect(validateEvidenceReference(makeEvidence({ timestamp: "yesterday" })).ok).toBe(false);
    expect(validateEvidenceReference(makeEvidence({ sizeBytes: -1 })).ok).toBe(false);
    expect(
      validateEvidenceReference({ ...makeEvidence(), extra: "smuggled" }).ok
    ).toBe(false);
  });

  it("never trusts simulated evidence", () => {
    const report = validateEvidenceReference(
      makeEvidence({ provenance: "simulated", trusted: true })
    );
    expect(report.ok).toBe(false);
    expect(report.issues.some((entry) => entry.path.endsWith(".trusted"))).toBe(true);
  });
});

describe("M12.1 baseline reference contract", () => {
  it("accepts a frozen baseline", () => {
    expect(validateBaselineReference(makeBaseline()).ok).toBe(true);
  });

  it("rejects a tampered baseline value", () => {
    const baseline = makeBaseline();
    expect(validateBaselineReference({ ...baseline, value: 0.99 }).ok).toBe(false);
  });

  it("rejects invalid sample counts, hashes and unknown keys", () => {
    expect(validateBaselineReference(makeBaseline({ sampleCount: -1 })).ok).toBe(false);
    expect(validateBaselineReference(makeBaseline({ definitionHash: "nope" })).ok).toBe(false);
    expect(validateBaselineReference({ ...makeBaseline(), injected: true }).ok).toBe(false);
  });
});

describe("M12.1 experiment reference contract", () => {
  it("accepts a completed, hash-bound experiment", () => {
    expect(validateExperimentReference(makeExperiment()).ok).toBe(true);
  });

  it("accepts a running experiment only before it has completed", () => {
    expect(
      validateExperimentReference(
        makeExperiment({ status: "RUNNING", completedAt: undefined })
      ).ok
    ).toBe(true);
    expect(validateExperimentReference(makeExperiment({ status: "RUNNING" })).ok).toBe(false);
  });

  it("requires completion data for terminal experiments", () => {
    const report = validateExperimentReference(makeExperiment({ completedAt: undefined }));
    expect(report.ok).toBe(false);
    expect(report.issues.some((entry) => entry.path.endsWith(".completedAt"))).toBe(true);
  });

  it("rejects a substituted experiment hash", () => {
    expect(
      validateExperimentReference({ ...makeExperiment(), contentHash: "a".repeat(64) }).ok
    ).toBe(false);
  });

  it("rejects completion that precedes start", () => {
    const earlier = "2026-12-04T23:00:00.000Z";
    const experiment = makeExperiment({ completedAt: earlier });
    expect(validateExperimentReference(experiment).ok).toBe(false);
  });
});

describe("M12.1 proposal identity contract", () => {
  it("accepts a proposal whose hash matches its identity fields", () => {
    const identity = makeProposalIdentity();
    expect(validateProposalIdentity(identity).ok).toBe(true);
    expect(verifyProposalIdentityHash(identity)).toBe(true);
  });

  it("rejects a changed target scope that was not re-hashed", () => {
    const identity = makeProposalIdentity();
    const widened = {
      ...identity,
      targetScope: { files: ["src/feature/other.ts"], componentIds: ["feature"] },
    };
    const report = validateProposalIdentity(widened);
    expect(report.ok).toBe(false);
    expect(report.issues.some((entry) => entry.path.endsWith(".proposalHash"))).toBe(true);
  });

  it("rejects a proposal targeting the security root", () => {
    const report = validateProposalIdentity(
      makeProposalIdentity({
        targetScope: {
          files: ["src/lib/m11/activation.ts"],
          componentIds: ["m11"],
        },
        changes: [
          {
            path: "src/lib/m11/activation.ts",
            operation: "UPDATE",
            content: "// tampered",
          },
        ],
      })
    );
    expect(report.ok).toBe(false);
  });

  it("rejects substituted evidence without a new proposal hash", () => {
    const identity = makeProposalIdentity();
    const substituted = {
      ...identity,
      evidenceRefs: [makeEvidence({ refId: "ev-evil", location: "evidence/evil.log" })],
    };
    const report = validateProposalIdentity(substituted);
    expect(report.ok).toBe(false);
    expect(report.issues.some((entry) => entry.path.endsWith(".proposalHash"))).toBe(true);
  });

  it("rejects a substituted change set without a new proposal hash", () => {
    const identity = makeProposalIdentity();
    const substituted = {
      ...identity,
      changes: [
        {
          path: "src/feature/other.ts",
          operation: "CREATE" as const,
          content: "export const other = true;\n",
        },
      ],
    };
    expect(validateProposalIdentity(substituted).ok).toBe(false);
  });

  it("keeps identity stable across lifecycle status changes", () => {
    const identity = makeProposalIdentity({ status: "VALIDATED" });
    expect(verifyProposalIdentityHash(identity)).toBe(true);
    expect(verifyProposalIdentityHash({ ...identity, status: "APPROVED" })).toBe(true);
  });

  it("rejects unknown fields", () => {
    expect(
      validateProposalIdentity({ ...makeProposalIdentity(), approval: "self" }).ok
    ).toBe(false);
  });
});

describe("M12.1 authorization request contract", () => {
  it("accepts a fresh pending request", () => {
    expect(validateAuthorizationRequest(makeAuthorizationRequest(), { now: NOW }).ok).toBe(true);
  });

  it("rejects expired requests", () => {
    const request = makeAuthorizationRequest({ expiresAt: LATER });
    const report = validateAuthorizationRequest(request, { now: AFTER_EXPIRY });
    expect(report.ok).toBe(false);
    expect(report.issues.some((entry) => entry.path.endsWith(".expiresAt"))).toBe(true);
  });

  it("rejects replayed, consumed or non-pending requests", () => {
    const consumed = makeAuthorizationRequest({ status: "CONSUMED" });
    expect(validateAuthorizationRequest(consumed, { now: NOW }).ok).toBe(false);

    const pending = makeAuthorizationRequest();
    expect(
      validateAuthorizationRequest(pending, {
        now: NOW,
        consumedRequestIds: [pending.requestId],
      }).ok
    ).toBe(false);
  });

  it("rejects requests bound to a different proposal, experiment or criteria", () => {
    const request = makeAuthorizationRequest();
    expect(
      validateAuthorizationRequest(request, {
        now: NOW,
        expectedProposalHash: "f".repeat(64),
      }).ok
    ).toBe(false);
    expect(
      validateAuthorizationRequest(request, {
        now: NOW,
        expectedExperimentHash: "f".repeat(64),
      }).ok
    ).toBe(false);
    expect(
      validateAuthorizationRequest(request, {
        now: NOW,
        expectedCriteriaHash: "f".repeat(64),
      }).ok
    ).toBe(false);
  });

  it("rejects unknown, duplicate and auto roles plus excessive TTL", () => {
    expect(
      validateAuthorizationRequest(
        makeAuthorizationRequest({ requiredRoles: ["auto" as never] }),
        { now: NOW }
      ).ok
    ).toBe(false);
    expect(
      validateAuthorizationRequest(
        makeAuthorizationRequest({ requiredRoles: ["user", "user"] }),
        { now: NOW }
      ).ok
    ).toBe(false);
    expect(
      validateAuthorizationRequest(
        makeAuthorizationRequest({ expiresAt: "2026-12-07T00:00:00.000Z" }),
        { now: NOW }
      ).ok
    ).toBe(false);
  });
});

describe("M12.1 authorization decisions", () => {
  it("accepts a human decision for the required role", () => {
    const request = makeAuthorizationRequest();
    const decision = makeAuthorizationDecision(request);
    expect(validateAuthorizationDecision(decision, request).ok).toBe(true);
    expect(validateAuthorizationDecisions([decision], request).ok).toBe(true);
  });

  it("blocks AI self-authorization", () => {
    const request = makeAuthorizationRequest();
    const decision = makeAuthorizationDecision(request, { approver: AI_EVALUATOR });
    const report = validateAuthorizationDecision(decision, request);
    expect(report.ok).toBe(false);
    expect(
      report.issues.some((entry) => entry.path.endsWith(".approver.kind"))
    ).toBe(true);
  });

  it("blocks the requester from approving their own proposal", () => {
    const request = makeAuthorizationRequest({ requestedBy: HUMAN_USER });
    const decision = makeAuthorizationDecision(request);
    expect(validateAuthorizationDecision(decision, request).ok).toBe(false);
  });

  it("blocks one human from covering multiple roles", () => {
    const request = makeAuthorizationRequest({
      requiredRoles: ["user", "security_engineer"],
    });
    const user = makeAuthorizationDecision(request, {
      decisionId: "d-user",
      role: "user",
      approver: HUMAN_USER,
    });
    const security = makeAuthorizationDecision(request, {
      decisionId: "d-security",
      role: "security_engineer",
      approver: HUMAN_USER,
    });
    const report = validateAuthorizationDecisions([user, security], request);
    expect(report.ok).toBe(false);
    expect(
      report.issues.some((entry) => entry.message.includes("multiple authorization roles"))
    ).toBe(true);
  });

  it("accepts distinct humans for distinct roles", () => {
    const request = makeAuthorizationRequest({
      requiredRoles: ["user", "security_engineer"],
    });
    const user = makeAuthorizationDecision(request, {
      decisionId: "d-user",
      role: "user",
      approver: HUMAN_USER,
    });
    const security = makeAuthorizationDecision(request, {
      decisionId: "d-security",
      role: "security_engineer",
      approver: HUMAN_SECURITY,
    });
    expect(validateAuthorizationDecisions([user, security], request).ok).toBe(true);
  });

  it("rejects incomplete or denied authorization", () => {
    const request = makeAuthorizationRequest({
      requiredRoles: ["user", "security_engineer"],
    });
    const user = makeAuthorizationDecision(request, { role: "user" });
    expect(validateAuthorizationDecisions([user], request).ok).toBe(false);

    const denied = makeAuthorizationDecision(request, {
      role: "user",
      decision: "DENIED",
      approver: HUMAN_USER,
    });
    expect(validateAuthorizationDecisions([denied], request).ok).toBe(false);
  });

  it("does not let an AI request object become an approval", () => {
    const request = makeAuthorizationRequest({ requestedBy: AI_ACTOR });
    expect(validateAuthorizationDecisions([], request).ok).toBe(false);
  });

  it("does not accept decisions for expired or consumed requests", () => {
    for (const status of ["EXPIRED", "CONSUMED", "DENIED", "INVALIDATED"] as const) {
      const request = makeAuthorizationRequest({ status });
      const decision = makeAuthorizationDecision(request);
      expect(validateAuthorizationDecision(decision, request).ok).toBe(false);
      expect(validateAuthorizationDecisions([decision], request).ok).toBe(false);
    }
  });
});

describe("M12.1 evolution ledger entry contract", () => {
  it("accepts a correctly chained, hash-bound entry", () => {
    expect(validateEvolutionLedgerEntry(makeLedgerEntry()).ok).toBe(true);
  });

  it("requires the genesis hash for sequence zero", () => {
    expect(
      validateEvolutionLedgerEntry(
        makeLedgerEntry({ sequence: 0, previousHash: "a".repeat(64) })
      ).ok
    ).toBe(false);
  });

  it("detects tampered entry content", () => {
    const entry = makeLedgerEntry();
    expect(
      validateEvolutionLedgerEntry({ ...entry, payloadHash: "c".repeat(64) }).ok
    ).toBe(false);
  });

  it("rejects unknown kinds, negative sequences and unknown fields", () => {
    expect(validateEvolutionLedgerEntry(makeLedgerEntry({ kind: "NOPE" as never })).ok).toBe(
      false
    );
    expect(validateEvolutionLedgerEntry(makeLedgerEntry({ sequence: -1 })).ok).toBe(false);
    expect(
      validateEvolutionLedgerEntry({ ...makeLedgerEntry(), actor: "ai" }).ok
    ).toBe(false);
  });
});

describe("M12.1 helper sanity", () => {
  it("reports issue paths rather than throwing on malformed input", () => {
    const report = validateEvidenceReference("not-an-object");
    expect(report.ok).toBe(false);
    expect(issueCodes(report)).toContain("evidence");
  });
});
