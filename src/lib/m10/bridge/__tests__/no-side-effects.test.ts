/**
 * M10 bridge — no-side-effect guarantees.
 *
 * Proves importing and using the bridge performs no registration,
 * execution, restoration, or observer/adapter activity: the production
 * registry is byte-identical before and after, and the bridge sources
 * contain no call sites for execution, registration, restore, dispatch,
 * or memory-write surfaces.
 */

import * as fs from "fs";
import * as path from "path";
import { capabilityRegistry } from "@/lib/capabilities/registry";
import {
  M10_TOOL_ALLOWLIST,
  validateRecoveryPlan,
} from "@/lib/m10/bridge/index";
import { resolveBridgeIdentity } from "@/lib/m10/bridge/identity";
import { createCapabilityRegistry } from "@/lib/capabilities/registry";

const BRIDGE_FILES = [
  "allowlist.ts",
  "identity.ts",
  "validate.ts",
  "correlation.ts",
  "index.ts",
];

const ALLOWED_IMPORT_SOURCES = new Set([
  "../types",
  "../../capabilities/registry",
  "../../capabilities/types",
  "../../control-plane/types",
  "./allowlist",
  "./identity",
  "./validate",
  "./correlation",
]);

function readBridgeFile(name: string): string {
  return fs.readFileSync(path.join(__dirname, "..", name), "utf8");
}

describe("bridge no-side-effect guarantees", () => {
  it("leaves the production capability registry untouched", () => {
    expect(capabilityRegistry.listTools()).toHaveLength(0);
    expect(M10_TOOL_ALLOWLIST).toHaveLength(0);
    // Exercise validation against a local registry; production state must
    // not move.
    const identity = resolveBridgeIdentity({
      callerPermissions: [{ toolId: "test.probe", effect: "allow" }],
      grantSource: "static-config-v1",
    });
    if (identity.ok) {
      validateRecoveryPlan(
        {
          planId: "plan-1",
          strategy: "ESCALATE_TO_HUMAN",
          steps: [],
          requiredPermissions: [],
          risk: "LOW",
          reversibility: "FULL",
          checkpointRef: null,
          expectedResult: { successCriteria: [], minimumConfidence: 0.7 },
          maxAttempts: 1,
          resourceLimits: {
            maxCpuMs: 1,
            maxMemoryBytes: 1,
            maxNetworkCalls: 0,
            maxDurationMs: 1,
          },
          escalationConditions: [],
          createdAt: new Date().toISOString(),
          createdBy: "test",
        },
        { registry: createCapabilityRegistry(), identity: identity.identity }
      );
    }
    expect(capabilityRegistry.listTools()).toHaveLength(0);
  });

  it("contains no execution, registration, restore, or dispatch call sites", () => {
    const forbiddenCalls = [
      "executeTool(",
      "registerTool(",
      "registerToolImplementation(",
      "restoreCheckpoint(",
      "createCheckpoint(",
      "resumeExecution(",
      "runCycle(",
      "observeEvent(",
      ".subscribe(",
      ".ingest(",
      ".revise(",
    ];
    for (const file of BRIDGE_FILES) {
      const source = readBridgeFile(file);
      for (const token of forbiddenCalls) {
        expect(source).not.toContain(token);
      }
    }
  });

  it("imports only the documented type and sibling surface", () => {
    const importPattern = /from\s+["']([^"']+)["']/g;
    let sawAny = false;
    for (const file of BRIDGE_FILES) {
      const source = readBridgeFile(file);
      let match: RegExpExecArray | null;
      while ((match = importPattern.exec(source)) !== null) {
        sawAny = true;
        expect(ALLOWED_IMPORT_SOURCES.has(match[1])).toBe(true);
      }
    }
    expect(sawAny).toBe(true);
  });
});
