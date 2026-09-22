/**
 * M5.10 – Unified memory facade barrel.
 * Single typed entry point over M5 recall, ingestion, lifecycle,
 * maintenance and versioning. No storage, no network, no autonomy.
 */

export type {
  MemoryApiOperation,
  MemoryApiErrorCode,
  MemoryApiError,
  MemoryOperationContext,
  ResolvedMemoryOperationContext,
  MemoryAuditMetadata,
  MemoryApiResult,
  FacadeRecallRequest,
  FacadeRecallResult,
  FacadeIngestResult,
  ReviseOperationInput,
  FacadeRevisionResult,
  LifecycleTransitionInput,
  FacadeMaintenanceOptions,
  FacadeMaintenanceResult,
  FacadeGetResult,
  MemoryFacade,
} from "./types";

export {
  validateOperationContext,
  validateRecallRequest,
  validateIngestRequest,
  validateMemoryId,
  validateReviseInput,
  validateLifecycleInput,
  validateMaintenanceOptions,
} from "./validation";

export type { ContextValidation, RequestValidation } from "./validation";

export { createMemoryFacade } from "./facade";
