/**
 * Shared M11 test fixtures.
 */

import type {
  ApprovalRequirement,
  ComponentReference,
  EvidenceRef,
  ImpactAssessment,
  ImplementationStep,
  ImprovementProposal as M10Proposal,
  M11HandoffArtifact,
  RiskAssessment,
  RollbackPlan,
  VerificationCriteria,
} from "../../m10/types";
import type { SecurityPolicy, ToolDefinition } from "../../capabilities";
import {
  ImprovementCandidate,
  M11Actor,
  createActor,
  generateCandidate,
} from "..";

export const AI_ACTOR: M11Actor = createActor("ai-agent", "ai");
export const HUMAN_USER: M11Actor = createActor("human-user", "human", "user");
export const HUMAN_SECURITY: M11Actor = createActor("human-security", "human", "security_engineer");
export const REVIEWER: M11Actor = createActor("reviewer-agent", "ai", "reviewer");

export function makeEvidence(overrides: Partial<EvidenceRef> = {}): EvidenceRef {
  return {
    refId: "ev-1",
    type: "LOG",
    location: "test.log",
    timestamp: new Date().toISOString(),
    integrityHash: "a".repeat(64),
    sizeBytes: 10,
    contentType: "text/plain",
    ...overrides,
  };
}

function makeComponent(componentId: string): ComponentReference {
  return { componentId, componentType: "code", version: "1.0" };
}

function makeVerification(): VerificationCriteria {
  return { criterionId: "verify-1", type: "EVALUATION", expected: true };
}

function makeStep(stepId: string, target: string): ImplementationStep {
  return {
    stepId,
    description: `Step ${stepId}`,
    actionType: "CODE_CHANGE",
    targetComponent: makeComponent(target),
    verification: makeVerification(),
  };
}

function makeRollbackPlan(): RollbackPlan {
  return {
    steps: [makeStep("rollback-1", "feature")],
    checkpointRef: null,
    maxRollbackDurationMs: 60_000,
  };
}

export function makeApprovalRequirement(
  role: ApprovalRequirement["role"],
  required = true
): ApprovalRequirement {
  return { role, required, reason: `${role} approval` };
}

export function makeHandoff(
  overrides: Partial<M11HandoffArtifact> = {}
): M11HandoffArtifact {
  return {
    proposalId: "prop-1",
    status: "APPROVED",
    implementationPlan: [makeStep("step-1", "feature")],
    rollbackPlan: makeRollbackPlan(),
    requiredApprovals: [makeApprovalRequirement("user")],
    evidence: [makeEvidence()],
    handedOffAt: new Date().toISOString(),
    handedOffBy: "m10",
    ...overrides,
  };
}

export const DEFAULT_CHANGES = [
  {
    path: "src/feature/hello.ts",
    operation: "CREATE" as const,
    content: "export const hello = 'world';\n",
  },
];

/** Builds the field-compatible `ImprovementProposal` from src/lib/m10/types.ts. */
export function makeM10Proposal(overrides: Partial<M10Proposal> = {}): M10Proposal {
  const now = new Date().toISOString();
  const impact: ImpactAssessment = {
    expectedImprovement: "Improve reliability",
    affectedComponents: [makeComponent("feature")],
    riskLevel: "LOW",
    estimatedEffort: "LOW",
    breakingChanges: false,
  };
  const risk: RiskAssessment = {
    securityImpact: "NONE",
    permissionChanges: false,
    policyChanges: false,
    rollbackComplexity: "SIMPLE",
    regressionRisk: 0.1,
  };
  return {
    proposalId: "prop-m10",
    title: "M10 proposal",
    description: "Field-compatible M10 proposal",
    evidence: [makeEvidence()],
    affectedComponents: [makeComponent("feature")],
    estimatedImpact: impact,
    riskAssessment: risk,
    implementationPlan: [makeStep("step-1", "feature")],
    requiredApprovals: [makeApprovalRequirement("user")],
    rollbackPlan: makeRollbackPlan(),
    status: "APPROVED",
    createdAt: now,
    createdBy: "m10",
    ...overrides,
  };
}

export function makeCandidate(
  overrides: Partial<Parameters<typeof generateCandidate>[0]> = {}
): ImprovementCandidate {
  const result = generateCandidate({
    handoff: makeHandoff(),
    changes: DEFAULT_CHANGES,
    createdBy: AI_ACTOR,
    correlationId: "corr-1",
    title: "Add hello feature",
    description: "Adds a hello feature",
    ...overrides,
  });
  if (!result.ok) {
    throw new Error(`fixture candidate generation failed: ${result.error.message}`);
  }
  return result.data;
}

export function makePolicy(overrides: Partial<SecurityPolicy> = {}): SecurityPolicy {
  const now = new Date().toISOString();
  return {
    id: "policy-1",
    name: "Test policy",
    description: "Test policy",
    permissions: [],
    defaultEffect: "deny",
    selfModification: "allow",
    enabled: true,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

export function makeTool(overrides: Partial<ToolDefinition> = {}): ToolDefinition {
  const now = new Date().toISOString();
  return {
    id: "tool.read",
    version: 1,
    name: "Read",
    description: "Read tool",
    inputSchema: { fields: [] },
    outputSchema: { fields: [] },
    permissions: ["data:read"],
    risk: "low",
    constraints: {
      timeoutMs: 1000,
      maxResultChars: 1000,
      allowNetwork: false,
      allowFilesystem: false,
      destructive: false,
    },
    enabled: true,
    provider: { kind: "builtin" },
    trust: "builtin",
    onlineRequired: false,
    metadata: {},
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}
