/**
 * M10.1 — Hard safety limits for bounded autonomy.
 * These values are non-configurable to zero by design.
 */

export const M10_LIMITS = {
  /** Maximum recovery attempts before escalation. */
  MAX_RECOVERY_ATTEMPTS: 3,

  /** Maximum evaluation iterations per cycle. */
  MAX_EVALUATION_ITERATIONS: 5,

  /** Maximum recovery duration in milliseconds. */
  MAX_RECOVERY_DURATION_MS: 300_000,

  /** Maximum diagnostic depth for hypothesis chains. */
  MAX_DIAGNOSTIC_DEPTH: 10,

  /** Maximum retry count for transient operations. */
  MAX_RETRY_COUNT: 3,

  /** Maximum CPU milliseconds per recovery cycle. */
  MAX_CPU_MS_PER_RECOVERY: 60_000,

  /** Maximum memory bytes per recovery cycle. */
  MAX_MEMORY_BYTES: 500_000_000,

  /** Maximum network calls per recovery cycle. */
  MAX_NETWORK_CALLS: 50,

  /** Maximum learning hierarchy depth. */
  MAX_LEARNING_DEPTH: 5,

  /** Maximum proposals per session. */
  MAX_PROPOSALS_PER_SESSION: 10,

  /** Minimum confidence for primary hypothesis. */
  MIN_PRIMARY_HYPOTHESIS_CONFIDENCE: 0.6,

  /** Minimum confidence for success evaluation. */
  MIN_SUCCESS_CONFIDENCE: 0.8,

  /** Degraded confidence threshold. */
  DEGRADED_CONFIDENCE_THRESHOLD: 0.5,
} as const;

export type M10Limits = typeof M10_LIMITS;