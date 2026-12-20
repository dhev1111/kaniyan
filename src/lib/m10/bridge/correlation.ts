/**
 * M10 bridge — stable correlation-ID convention (pure helpers only).
 *
 * Convention: `m10:{runId}`. The bridge, and only the bridge caller, mints
 * the string once per run and reuses it verbatim as:
 * - the M6 `ExecutionRequest.context.operationId` (and `correlationId`
 *   field where accepted), and
 * - the M10 audit `correlationId`.
 *
 * Honest limitation (do NOT misread this module): the M6 audit record type
 * (`AuditEntryInput` in `capabilities/audit.ts`) has NO `correlationId`
 * field, so an M6 audit entry stores the value only under `operationId`.
 * M6 `operationId` and M10 `correlationId` can be correlated if and only if
 * the caller deliberately uses the same string in both places. These
 * helpers construct, validate, and compare that string; they change no
 * storage and perform no I/O.
 */

export type BridgeCorrelation = `m10:${string}`;

export const BRIDGE_CORRELATION_PREFIX = "m10" as const;

const RUN_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;

export type CorrelationError = "INVALID_RUN_ID" | "INVALID_CORRELATION";

export type CorrelationBuild =
  | { readonly ok: true; readonly correlation: BridgeCorrelation }
  | { readonly ok: false; readonly error: CorrelationError; readonly detail: string };

function isValidRunId(runId: unknown): runId is string {
  return typeof runId === "string" && RUN_ID_PATTERN.test(runId);
}

/**
 * Mint the canonical correlation string for a run. Rejects malformed run
 * IDs instead of embedding arbitrary strings.
 */
export function buildBridgeCorrelation(runId: string): CorrelationBuild {
  if (!isValidRunId(runId)) {
    return {
      ok: false,
      error: "INVALID_RUN_ID",
      detail:
        "Run ID must be 1..128 characters of letters, digits, underscore, or hyphen",
    };
  }
  return { ok: true, correlation: `m10:${runId}` };
}

/**
 * Type-guard for values claiming to follow the convention.
 */
export function isBridgeCorrelation(value: unknown): value is BridgeCorrelation {
  if (typeof value !== "string") return false;
  if (!value.startsWith(`${BRIDGE_CORRELATION_PREFIX}:`)) return false;
  return isValidRunId(value.slice(BRIDGE_CORRELATION_PREFIX.length + 1));
}

/**
 * Recover the run ID from a correlation string, or undefined when the
 * value does not follow the convention.
 */
export function extractRunId(correlation: string): string | undefined {
  if (!isBridgeCorrelation(correlation)) return undefined;
  return correlation.slice(BRIDGE_CORRELATION_PREFIX.length + 1);
}

/**
 * Strict-equality join between an M6 operationId and an M10 correlationId.
 * Both sides must be non-empty; no trimming, no case folding — correlation
 * holds only when the caller used byte-identical strings.
 */
export function correlationsMatch(
  m6OperationId: string,
  m10CorrelationId: string
): boolean {
  if (typeof m6OperationId !== "string" || m6OperationId === "") return false;
  if (typeof m10CorrelationId !== "string" || m10CorrelationId === "") return false;
  return m6OperationId === m10CorrelationId;
}
