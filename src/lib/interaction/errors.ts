/**
 * M9 — Deterministic error taxonomy.
 */

import type { InteractionError, InteractionErrorCode } from "./types";

const ERROR_TABLE: Record<InteractionErrorCode, { retryable: boolean; approvalRequired: boolean; securityCritical: boolean }> = {
  INVALID_INPUT:                   { retryable: false, approvalRequired: false, securityCritical: false },
  UNSUPPORTED_MEDIA:               { retryable: false, approvalRequired: false, securityCritical: false },
  STALE_STATE:                     { retryable: true,  approvalRequired: false, securityCritical: false },
  AUTHORIZATION_REQUIRED:          { retryable: false, approvalRequired: true,  securityCritical: false },
  AUTHORIZATION_DENIED:            { retryable: false, approvalRequired: false, securityCritical: true  },
  CAPABILITY_NOT_ALLOWED:          { retryable: false, approvalRequired: false, securityCritical: true  },
  DOMAIN_NOT_ALLOWED:              { retryable: false, approvalRequired: false, securityCritical: true  },
  FILE_NOT_ALLOWED:                { retryable: false, approvalRequired: false, securityCritical: true  },
  SECRET_EXPOSURE_BLOCKED:         { retryable: false, approvalRequired: false, securityCritical: true  },
  PROMPT_INJECTION_DETECTED:       { retryable: false, approvalRequired: false, securityCritical: true  },
  RESOURCE_LIMIT_EXCEEDED:         { retryable: false, approvalRequired: false, securityCritical: false },
  OFFLINE_REQUIRED:                { retryable: true,  approvalRequired: false, securityCritical: false },
  TIMEOUT:                         { retryable: true,  approvalRequired: false, securityCritical: false },
  ENVIRONMENT_CHANGED:             { retryable: true,  approvalRequired: false, securityCritical: false },
  INTEGRITY_FAILURE:               { retryable: false, approvalRequired: false, securityCritical: true  },
  HOST_CAPABILITY_UNAVAILABLE:     { retryable: true,  approvalRequired: false, securityCritical: false },
  CHECKPOINT_OVERFLOW:             { retryable: false, approvalRequired: false, securityCritical: false },
  RISK_MISMATCH:                   { retryable: false, approvalRequired: false, securityCritical: true  },
};

export function createInteractionError(
  code: InteractionErrorCode,
  message: string,
): InteractionError {
  const props = ERROR_TABLE[code];
  return {
    code,
    message,
    retryable: props.retryable,
    approvalRequired: props.approvalRequired,
    securityCritical: props.securityCritical,
  };
}
