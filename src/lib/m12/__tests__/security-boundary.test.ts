/**
 * M12.1 — Referee protection, M11 authority and circular-trust checks.
 */

import fs from "fs";
import path from "path";
import * as m12 from "@/lib/m12";
import {
  M11_LIMITS,
  M11_SECURITY_ROOT_PREFIXES,
  isSecurityRootPath,
  validateSecurity,
} from "@/lib/m11";
import type { ImprovementCandidate } from "@/lib/m11";
import { M10_SECURITY_INVARIANTS } from "@/lib/m10";
import {
  M12_LIMITS,
  isAllowedTargetPath,
  isDeniedPermissionAtom,
  tryCanonicalStringify,
  validateAuthorizationDecision,
  validateEvidenceReference,
  validateProposalTargetScope,
} from "@/lib/m12";
import {
  AI_EVALUATOR,
  NOW,
  makeAuthorizationDecision,
  makeAuthorizationRequest,
  makeEvidence,
} from "./fixtures";

const REPO_ROOT = process.cwd();

function listSourceFiles(directory: string): string[] {
  const output: string[] = [];
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    if (entry.name === "__tests__") continue;
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      output.push(...listSourceFiles(full));
    } else if (entry.isFile() && entry.name.endsWith(".ts")) {
      output.push(full);
    }
  }
  return output;
}

function toRepoPath(file: string): string {
  return path.relative(REPO_ROOT, file).split(path.sep).join("/");
}

function makeCandidate(changes: ImprovementCandidate["changes"]): ImprovementCandidate {
  return {
    candidateId: "candidate-m12",
    proposalId: "prop-m12",
    title: "M12 test candidate",
    description: "candidate used to verify referee protection",
    createdBy: { id: "ai-proposer", kind: "ai" },
    correlationId: "corr-m12",
    changes,
    requiredApprovals: ["user"],
    evidence: [],
    contentHash: "a".repeat(64),
    state: "DRAFT",
    createdAt: NOW,
    updatedAt: NOW,
    history: [],
  };
}

const m12Files = listSourceFiles(path.join(REPO_ROOT, "src", "lib", "m12")).map(toRepoPath);

describe("M12.1 referee protection — M11 security root", () => {
  it("discovers the M12 source modules", () => {
    expect(m12Files.length).toBeGreaterThanOrEqual(6);
    expect(m12Files).toEqual(
      expect.arrayContaining([
        "src/lib/m12/index.ts",
        "src/lib/m12/types.ts",
        "src/lib/m12/limits.ts",
        "src/lib/m12/serialization.ts",
        "src/lib/m12/scope.ts",
        "src/lib/m12/validation.ts",
      ])
    );
  });

  it("adds the entire M12 referee subtree to the M11 security root", () => {
    expect(M11_SECURITY_ROOT_PREFIXES).toContain("src/lib/m12/");
    for (const file of m12Files) {
      expect(isSecurityRootPath(file)).toBe(true);
    }
    expect(isSecurityRootPath("src/lib/m12/future-module.ts")).toBe(true);
  });

  it("makes M11 security validation reject every M12 module", () => {
    for (const file of m12Files) {
      const report = validateSecurity({
        candidate: makeCandidate([
          { path: file, operation: "UPDATE", content: "// self-evolution of referee" },
        ]),
      });
      expect(report.valid).toBe(false);
      expect(
        report.findings.some((finding) => finding.code === "SECURITY_ROOT_MODIFICATION")
      ).toBe(true);
    }
  });

  it("still protects the original M11/M6/M10/M7 dependencies", () => {
    expect(isSecurityRootPath("src/lib/m11/activation.ts")).toBe(true);
    expect(isSecurityRootPath("src/lib/m11/security-root.ts")).toBe(true);
    expect(isSecurityRootPath("src/lib/m10/types.ts")).toBe(true);
    expect(isSecurityRootPath("src/lib/capabilities/policy.ts")).toBe(true);
    expect(isSecurityRootPath("src/lib/projects/checkpoints.ts")).toBe(true);
  });
});

describe("M12.1 — no parallel activation or permission authority", () => {
  it("exports no activation, permit, live-store or approval authority", () => {
    const forbidden = [
      "activateCandidate",
      "rollbackCandidate",
      "createPermitAuthority",
      "createRepositoryStore",
      "createSelfImprovementPipeline",
      "createApprovalGateway",
      "grantPermission",
      "issuePermission",
    ];
    for (const name of forbidden) {
      expect((m12 as unknown as Record<string, unknown>)[name]).toBeUndefined();
    }
  });

  it("contains no imports of M11 mutation machinery", () => {
    const forbidden = [
      "activateCandidate",
      "rollbackCandidate",
      "createPermitAuthority",
      "createRepositoryStore",
      "createSelfImprovementPipeline",
      "../m11/activation",
      "../m11/workspace",
      "../m11/pipeline",
      "../m11/rollback",
      "../m11/approval",
      "../m11/versions",
    ];
    for (const file of m12Files) {
      const source = fs.readFileSync(file, "utf8");
      for (const needle of forbidden) {
        expect({ file, needle, found: source.includes(needle) }).toEqual({
          file,
          needle,
          found: false,
        });
      }
    }
  });

  it("blocks direct activation by target scope", () => {
    expect(isAllowedTargetPath("src/lib/m11/activation.ts")).toBe(false);
    expect(isAllowedTargetPath("src/lib/m11/pipeline.ts")).toBe(false);
    expect(isAllowedTargetPath("src/lib/m12/activation/bridge.ts")).toBe(false);
    expect(isDeniedPermissionAtom("m12:activate")).toBe(true);
    expect(isDeniedPermissionAtom("activation:run")).toBe(true);
  });
});

describe("M12.1 — self-authorization and human/AI separation", () => {
  it("rejects an AI actor as an approver", () => {
    const request = makeAuthorizationRequest();
    const decision = makeAuthorizationDecision(request, { approver: AI_EVALUATOR });
    const report = validateAuthorizationDecision(decision, request);
    expect(report.ok).toBe(false);
    expect(
      report.issues.some((entry) => entry.message.includes("only a human"))
    ).toBe(true);
  });

  it("never turns an M12 request into authorization", () => {
    const request = makeAuthorizationRequest();
    expect(request.status).toBe("PENDING");
    expect(request.requestedBy.kind).toBe("ai");
    // An AI request alone is not a decision; no decisions means no approval.
    expect(validateAuthorizationDecision(request, request).ok).toBe(false);
  });
});

describe("M12.1 — circular dependency / circular trust prevention", () => {
  it("does not let M11 source import M12", () => {
    const m11Root = path.join(REPO_ROOT, "src", "lib", "m11");
    const m11Files: string[] = [];
    const walk = (directory: string): void => {
      for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
        const full = path.join(directory, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (entry.isFile() && entry.name.endsWith(".ts")) m11Files.push(full);
      }
    };
    walk(m11Root);

    for (const file of m11Files) {
      const source = fs.readFileSync(file, "utf8");
      expect(source).not.toMatch(/from\s+["'][^"']*m12[^"']*["']/);
      expect(source).not.toMatch(/require\(\s*["'][^"']*m12[^"']*["']\s*\)/);
    }
  });

  it("keeps the M11 authority and M10 invariants intact", () => {
    expect(M11_LIMITS.MAX_CHANGES_PER_CANDIDATE).toBeGreaterThan(0);
    expect(M10_SECURITY_INVARIANTS).toContain("IMMUTABLE_SECURITY_ROOT");
    expect(M10_SECURITY_INVARIANTS).toContain("NO_APPROVAL_BYPASS");
  });
});

describe("M12.1 — bounded, malformed input handling", () => {
  it("rejects oversized target collections without iterating unboundedly", () => {
    const files = Array.from(
      { length: M12_LIMITS.MAX_TARGET_FILES + 1 },
      (_, index) => `src/generated/file-${index}.ts`
    );
    const report = validateProposalTargetScope({ files, componentIds: ["generated"] });
    expect(report.ok).toBe(false);
    expect(
      report.issues.some((entry) => entry.message.includes("target files"))
    ).toBe(true);
  });

  it("rejects oversized evidence locators", () => {
    const report = validateEvidenceReference(
      makeEvidence({ location: "x".repeat(M12_LIMITS.MAX_LOCATION_CHARS + 1) })
    );
    expect(report.ok).toBe(false);
  });

  it("fails closed on unbounded/deep canonical values", () => {
    let deep: Record<string, unknown> = { leaf: true };
    for (let index = 0; index < M12_LIMITS.MAX_FIELD_DEPTH + 2; index++) {
      deep = { nested: deep };
    }
    expect(tryCanonicalStringify(deep).ok).toBe(false);
  });

  it("rejects malformed authorization shapes without throwing", () => {
    expect(validateAuthorizationDecision(null, undefined).ok).toBe(false);
    expect(validateAuthorizationDecision({}, undefined).ok).toBe(false);
  });
});
