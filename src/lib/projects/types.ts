export type ProjectState =
  | "draft"
  | "planned"
  | "ready"
  | "running"
  | "paused"
  | "waiting_approval"
  | "blocked"
  | "failed"
  | "completed"
  | "cancelled"
  | "archived";

export type TaskStatus =
  | "pending"
  | "queued"
  | "assigned"
  | "running"
  | "paused"
  | "waiting_approval"
  | "blocked"
  | "failed"
  | "completed"
  | "cancelled"
  | "retrying";

export type ProjectVersion = string;
export type TaskVersion = string;
export type ArtifactVersion = string;
export type CheckpointVersion = string;

export type ArtifactType =
  | "source"
  | "report"
  | "test-result"
  | "documentation"
  | "structured-output"
  | "configuration-draft";

export type DependencyType = "hard" | "soft" | "conditional";
export type FailureClass =
  | "VALIDATION_FAILURE"
  | "DEPENDENCY_FAILURE"
  | "CAPABILITY_UNAVAILABLE"
  | "PERMISSION_DENIED"
  | "APPROVAL_REQUIRED"
  | "APPROVAL_EXPIRED"
  | "TIMEOUT"
  | "RESOURCE_LIMIT"
  | "ARTIFACT_INTEGRITY_FAILURE"
  | "CHECKPOINT_CORRUPTION"
  | "NETWORK_UNAVAILABLE"
  | "OFFLINE_ONLY_FAILURE"
  | "INTERNAL_ERROR";
export type ActionResponse = "retry" | "pause" | "block" | "skip" | "fail" | "cancel";
export type ApprovalStatus = "pending" | "approved" | "denied" | "expired" | "consumed";
export type IntegrityStatus = "valid" | "invalid" | "unknown";

export interface ProjectProvenance {
  readonly descriptorHash: string;
  readonly fragmentNames: string[];
  readonly createdBy: string;
  readonly operationId: string;
  readonly source: "project-factory";
  readonly timestamp: string;
}

export interface ProjectConfig {
  readonly outputDir: string;
  readonly debug?: boolean;
  readonly env?: Record<string, string>;
  readonly dependencies?: Record<string, string>;
  readonly requiredCapabilities?: string[];
  readonly forbiddenCapabilities?: string[];
}

export interface ProjectConstraints {
  readonly maxFiles?: number;
  readonly maxFileSizeBytes?: number;
  readonly requiredCapabilities?: string[];
  readonly forbiddenCapabilities?: string[];
}

export interface Project {
  readonly projectId: string;
  readonly projectVersion: string;
  readonly name: string;
  readonly goal: string;
  readonly description: string;
  readonly status: ProjectState;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly provenance: ProjectProvenance;
  readonly plan?: ProjectPlan;
  readonly fragments: string[];
  readonly constraints: ProjectConstraints;
  readonly config: ProjectConfig;
}

export interface ProjectPlan {
  readonly projectId: string;
  readonly taskDefinitions: Task[];
  readonly topologicalOrder: string[];
  readonly wiringMap: WiringMap;
  readonly createdAt: string;
}

export interface WiringMap {
  readonly imports: Map<string, string[]>;
  readonly events: Map<string, string[]>;
  readonly callbacks: Map<string, string[]>;
}

export interface TaskInput {
  readonly name: string;
  readonly type: string;
  readonly required: boolean;
  readonly maxChars?: number;
}

export interface TaskOutput {
  readonly name: string;
  readonly type: string;
  readonly required: boolean;
  readonly maxChars?: number;
}

export interface SuccessCriteria {
  readonly conditions: string[];
  readonly requiredCount: number;
}

export interface CapabilityReference {
  readonly capabilityId: string;
  readonly capabilityVersion: number;
  readonly required: boolean;
}

export interface TaskResourceLimits {
  readonly maxRetries: number;
  readonly timeoutMs: number;
  readonly maxResultChars?: number;
  readonly memoryLimitBytes?: number;
}

export interface RetryPolicy {
  readonly maxRetries: number;
  readonly delayMs: number;
  readonly backoffMultiplier: number;
}

export interface TaskProvenance {
  readonly operationId: string;
  readonly source: "project-factory";
  readonly actor: string;
  readonly timestamp: string;
  readonly descriptorHash: string;
}

export interface Task {
  readonly taskId: string;
  readonly projectId: string;
  readonly taskVersion: string;
  readonly title: string;
  readonly description: string;
  readonly inputs: TaskInput[];
  readonly expectedOutputs: TaskOutput[];
  readonly dependencies: string[];
  readonly successCriteria: SuccessCriteria;
  readonly status: TaskStatus;
  readonly capabilityReference: CapabilityReference;
  readonly resourceLimits: TaskResourceLimits;
  readonly retryPolicy: RetryPolicy;
  readonly timeout: number;
  readonly checkpointReference: string | null;
  readonly artifactReferences: string[];
  readonly provenance: TaskProvenance;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface TaskAgentExtension {
  readonly agentId?: string;
  readonly assignedAt?: string;
}

export interface CheckpointProvenance {
  readonly operationId: string;
  readonly source: "project-factory";
  readonly actor: string;
  readonly timestamp: string;
  readonly projectId: string;
  readonly projectVersion: string;
}

export interface Checkpoint {
  readonly checkpointId: string;
  readonly projectId: string;
  readonly projectVersion: string;
  readonly taskStates: Map<string, TaskStatus>;
  readonly completedTasks: string[];
  readonly pendingTasks: string[];
  readonly recoverableExecutionState: string | null;
  readonly artifactReferences: string[];
  readonly approvalReferences: string[];
  readonly capabilityVersions: Map<string, number>;
  readonly memoryReferences: string[];
  readonly timestamp: string;
  readonly provenance: CheckpointProvenance;
  readonly integrityHash: string;
  readonly previousCheckpointId: string | null;
  readonly version: CheckpointVersion;
}

export interface ArtifactProvenance {
  readonly operationId: string;
  readonly source: "project-factory";
  readonly actor: string;
  readonly timestamp: string;
  readonly projectId: string;
  readonly taskId: string;
}

export interface Artifact {
  readonly artifactId: string;
  readonly projectId: string;
  readonly taskId: string;
  readonly artifactVersion: string;
  readonly type: ArtifactType;
  readonly reference: string;
  readonly size: number;
  readonly contentHash: string;
  readonly createdAt: string;
  readonly provenance: ArtifactProvenance;
  readonly integrityStatus: IntegrityStatus;
  readonly parentArtifactId: string | null;
}

export interface ArtifactVersionChain {
  readonly rootArtifactId: string;
  readonly versionChain: string[];
  readonly knownGood: string;
}

export interface ProjectApproval {
  readonly approvalId: string;
  readonly projectId: string;
  readonly taskId: string;
  readonly capabilityId: string;
  readonly toolId: string;
  readonly inputFingerprint: string;
  readonly requester: string;
  readonly status: ApprovalStatus;
  readonly createdAt: string;
  readonly expiresAt: string;
  readonly approvalRecord?: ApprovalRecord;
}

export interface ApprovalRecord {
  readonly ticketId: string;
  readonly decision: "approved" | "denied";
  readonly approver: string;
  readonly reason: string;
  readonly decidedAt: string;
}

export interface DAGValidationResult {
  readonly valid: boolean;
  readonly errors: string[];
  readonly topologicalOrder: string[];
}

export interface ValidationIssue {
  readonly path: string;
  readonly message: string;
}

export interface ValidationResult {
  readonly valid: boolean;
  readonly errors: string[];
}

export interface ResumeResult {
  readonly projectId: string;
  readonly checkpointId: string;
  readonly incompleteTasks: string[];
  readonly resumed: boolean;
  readonly errors: string[];
}

export interface CancelResult {
  readonly projectId: string;
  readonly cancelledTasks: number;
  readonly blockedTasks: number;
  readonly checkpointCreated: boolean;
}

export interface ExecutionResult {
  readonly projectId: string;
  readonly tasksCompleted: number;
  readonly tasksFailed: number;
  readonly artifactsCreated: number;
  readonly durationMs: number;
}

export interface ProjectStateTransition {
  readonly from: ProjectState;
  readonly to: ProjectState;
}
