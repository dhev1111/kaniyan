/**
 * M12.1 — Hard, bounded limits for the evolution/evidence layer.
 *
 * These bounds are deliberately non-zero and non-configurable to zero. They
 * exist so malformed or hostile inputs are rejected deterministically instead
 * of exhausting memory or creating unbounded loops. M12 is evidence and
 * orchestration only; these limits never grant mutation authority.
 */

export const M12_LIMITS = {
  /** Identifier bounds (proposal, evidence, baseline, experiment, ledger). */
  MAX_ID_CHARS: 160,

  /** Correlation identifier bound. */
  MAX_CORRELATION_ID_CHARS: 160,

  /** Bounded redacted summaries / rationale excerpts. */
  MAX_SUMMARY_CHARS: 2_000,
  MAX_RATIONALE_CHARS: 8_000,

  /** Experience normalization bounds. */
  MAX_EXPERIENCE_SUMMARY_CHARS: 2_000,
  MAX_EXPERIENCE_SOURCE_EVENT_CHARS: 200,
  MAX_EXPERIENCE_METRICS: 100,
  MAX_METRIC_KEY_CHARS: 128,
  DEFAULT_EXPERIENCE_STORE_CAPACITY: 1_000,
  DEFAULT_KNOWLEDGE_STORE_CAPACITY: 1_000,
  DEFAULT_CANDIDATE_STORE_CAPACITY: 1_000,
  DEFAULT_EVALUATION_STORE_CAPACITY: 1_000,
  DEFAULT_AUTHORIZATION_STORE_CAPACITY: 1_000,
  MAX_KNOWLEDGE_CLAIM_CHARS: 4_000,
  MAX_KNOWLEDGE_APPLICABILITY_CHARS: 2_000,
  MAX_KNOWLEDGE_EXPERIENCE_REFS: 50,
  MAX_KNOWLEDGE_PROVENANCE_CHAIN: 100,
  /** Default freshness bound for formed knowledge (90 days). */
  KNOWLEDGE_MAX_AGE_MS: 7_776_000_000,
  /** Maximum delay between experiment start and independent evaluation (7 days). */
  EVALUATION_MAX_AGE_MS: 604_800_000,

  /** Measurement bounds. */
  MAX_METRIC_DEFINITIONS: 1_000,
  MAX_METRIC_POINTS: 10_000,
  MAX_METRIC_NAME_CHARS: 128,
  MAX_METRIC_UNIT_CHARS: 64,
  MAX_WEAKNESS_OBSERVATIONS: 10_000,
  MAX_RANKED_WEAKNESSES: 1_000,
  MAX_WEAKNESS_CATEGORY_CHARS: 128,
  MAX_WEAKNESS_ACTION_CHARS: 2_000,
  MAX_WEAKNESS_EVIDENCE_IDS: 50,
  MAX_WEAKNESS_TAGS: 20,
  MIN_SAMPLES_FOR_COMPARISON: 30,
  METRIC_MIN_RELATIVE_CHANGE: 0.01,
  BASELINE_MAX_AGE_MS: 2_592_000_000,
  WEAKNESS_RECENCY_WINDOW_MS: 2_592_000_000,

  /** Evidence locator / content-type bounds. */
  MAX_LOCATION_CHARS: 1_024,
  MAX_CONTENT_TYPE_CHARS: 128,

  /** Largest evidence payload an integrity reference may claim. */
  MAX_EVIDENCE_BYTES: 50_000_000,

  /** Collections on a single record. */
  MAX_EVIDENCE_PER_RECORD: 50,
  MAX_KNOWLEDGE_IDS_PER_PROPOSAL: 50,
  MAX_CHANGES_PER_PROPOSAL: 50,
  MAX_CHANGE_BYTES: 200_000,
  MAX_TARGET_FILES: 100,
  MAX_TARGET_COMPONENTS: 50,
  MAX_TEST_SPECS: 100,
  MAX_CRITERIA: 50,
  MAX_REQUIRED_ROLES: 4,
  MAX_METRICS: 100,

  /** Bounded stores (used by later milestones; declared here for contracts). */
  MAX_EXPERIENCES: 10_000,
  MAX_KNOWLEDGE_RECORDS: 10_000,
  MAX_BASELINES: 1_000,
  MAX_LEDGER_ENTRIES: 10_000,
  MAX_CANDIDATE_VERSIONS: 1_000,
  MAX_CANDIDATE_HISTORY_PER_VERSION: 100,
  MAX_EVALUATION_CRITERIA: 1_000,
  MAX_EVALUATION_VERDICTS: 1_000,
  MAX_AUTHORIZATION_REQUESTS: 1_000,

  /** Proposal / experiment loop bounds. */
  MAX_PROPOSALS_PER_SESSION: 10,
  MAX_EXPERIMENTS_PER_PROPOSAL: 3,
  MAX_CONCURRENT_EXPERIMENTS_PER_TARGET: 1,

  /** Baseline sample bound (statistics must stay honest). */
  MAX_SAMPLE_COUNT: 1_000_000,

  /** Authorization request bounds. */
  MAX_AUTHORIZATION_TTL_MS: 3_600_000,
  MAX_AUTHORIZATION_DECISIONS: 16,

  /** Independent evidence required before a lesson is formed. */
  MIN_INDEPENDENT_OBSERVATIONS: 3,

  /** Canonical serialization bounds. */
  MAX_FIELD_DEPTH: 8,
  MAX_CANONICAL_BYTES: 1_000_000,

  /** Durable snapshot bounds. */
  MAX_STORAGE_BYTES: 10_000_000,
  MAX_STORAGE_RECORDS: 10_000,
  STORAGE_LOCK_TIMEOUT_MS: 2_000,
  STORAGE_LOCK_STALE_MS: 30_000,
} as const;

export type M12LimitKey = keyof typeof M12_LIMITS;

export const M12_LIMIT_KEYS = Object.keys(M12_LIMITS) as readonly M12LimitKey[];

/** Every M12 limit is a positive finite number by construction. */
export function isPositiveM12Limit(key: M12LimitKey): boolean {
  const value = M12_LIMITS[key];
  return Number.isFinite(value) && value > 0;
}

/** Fail-closed check that the frozen limit table has no zero/negative entry. */
export function areM12LimitsBounded(): boolean {
  return M12_LIMIT_KEYS.every((key) => isPositiveM12Limit(key));
}
