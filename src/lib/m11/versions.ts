/**
 * M11 — Version management.
 *
 * Tracks candidate versions and the single stable ACTIVE version. Failed
 * candidates never become active. When a version is activated the previous
 * ACTIVE version becomes SUPERSEDED and recoverable; rollback marks the
 * version ROLLED_BACK and can reactivate the superseded parent.
 */

import {
  M11Result,
  VersionRecord,
  m11Fail,
  m11Ok,
} from "./types";

export interface VersionRegistry {
  activate(candidateId: string, contentHash: string): M11Result<VersionRecord>;
  markRolledBack(versionId: string): M11Result<VersionRecord>;
  reactivate(versionId: string): M11Result<VersionRecord>;
  restoreActive(versionId: string): M11Result<VersionRecord>;
  getActive(): VersionRecord | undefined;
  get(versionId: string): VersionRecord | undefined;
  getByCandidate(candidateId: string): VersionRecord | undefined;
  getHistory(): readonly VersionRecord[];
}

function copy(record: VersionRecord): VersionRecord {
  return { ...record };
}

export function createVersionRegistry(): VersionRegistry {
  const versions = new Map<string, VersionRecord>();
  let activeVersionId: string | undefined;
  let counter = 0;

  function setState(versionId: string, state: VersionRecord["state"], extra: Partial<VersionRecord>): void {
    const existing = versions.get(versionId);
    if (existing === undefined) return;
    versions.set(versionId, { ...existing, state, ...extra });
  }

  return {
    activate(candidateId: string, contentHash: string): M11Result<VersionRecord> {
      if (typeof candidateId !== "string" || candidateId.trim() === "") {
        return m11Fail("VALIDATION_FAILED", "candidateId is required");
      }
      if (typeof contentHash !== "string" || contentHash.trim() === "") {
        return m11Fail("VALIDATION_FAILED", "contentHash is required");
      }
      if (activeVersionId !== undefined) {
        const active = versions.get(activeVersionId);
        if (active?.candidateId === candidateId) {
          return m11Fail("CONFLICT", `candidate ${candidateId} is already active`);
        }
      }

      const now = new Date().toISOString();
      const parentVersionId = activeVersionId;
      if (parentVersionId !== undefined) {
        setState(parentVersionId, "SUPERSEDED", { supersededAt: now });
      }

      counter += 1;
      const record: VersionRecord = {
        versionId: `ver-${counter}`,
        candidateId,
        contentHash,
        state: "ACTIVE",
        activatedAt: now,
        parentVersionId,
      };
      versions.set(record.versionId, record);
      activeVersionId = record.versionId;
      return m11Ok(copy(record));
    },

    markRolledBack(versionId: string): M11Result<VersionRecord> {
      const record = versions.get(versionId);
      if (record === undefined) {
        return m11Fail("NOT_FOUND", `unknown version ${versionId}`);
      }
      if (record.state !== "ACTIVE") {
        return m11Fail("INVALID_STATE", `version ${versionId} is ${record.state}, not ACTIVE`);
      }
      const now = new Date().toISOString();
      const updated: VersionRecord = { ...record, state: "ROLLED_BACK", rolledBackAt: now };
      versions.set(versionId, updated);
      if (activeVersionId === versionId) activeVersionId = undefined;
      return m11Ok(copy(updated));
    },

    reactivate(versionId: string): M11Result<VersionRecord> {
      const record = versions.get(versionId);
      if (record === undefined) {
        return m11Fail("NOT_FOUND", `unknown version ${versionId}`);
      }
      if (record.state !== "SUPERSEDED") {
        return m11Fail("INVALID_STATE", `version ${versionId} is ${record.state}, not SUPERSEDED`);
      }
      const now = new Date().toISOString();
      if (activeVersionId !== undefined) {
        setState(activeVersionId, "SUPERSEDED", { supersededAt: now });
      }
      versions.set(versionId, { ...record, state: "ACTIVE", supersededAt: undefined });
      activeVersionId = versionId;
      return m11Ok(copy(versions.get(versionId) as VersionRecord));
    },

    /**
     * Compensation primitive: make an existing version ACTIVE again, whatever
     * its previous state, demoting the current active version. Used to restore
     * consistency when a rollback fails after it already mutated the registry.
     */
    restoreActive(versionId: string): M11Result<VersionRecord> {
      const record = versions.get(versionId);
      if (record === undefined) {
        return m11Fail("NOT_FOUND", `unknown version ${versionId}`);
      }
      const now = new Date().toISOString();
      if (activeVersionId !== undefined && activeVersionId !== versionId) {
        setState(activeVersionId, "SUPERSEDED", { supersededAt: now });
      }
      const updated: VersionRecord = {
        ...record,
        state: "ACTIVE",
        rolledBackAt: undefined,
        supersededAt: undefined,
      };
      versions.set(versionId, updated);
      activeVersionId = versionId;
      return m11Ok(copy(updated));
    },

    getActive(): VersionRecord | undefined {
      if (activeVersionId === undefined) return undefined;
      const record = versions.get(activeVersionId);
      return record === undefined ? undefined : copy(record);
    },

    get(versionId: string): VersionRecord | undefined {
      const record = versions.get(versionId);
      return record === undefined ? undefined : copy(record);
    },

    getByCandidate(candidateId: string): VersionRecord | undefined {
      let found: VersionRecord | undefined;
      for (const record of versions.values()) {
        if (record.candidateId === candidateId) found = record;
      }
      return found === undefined ? undefined : copy(found);
    },

    getHistory(): readonly VersionRecord[] {
      return [...versions.values()].map(copy);
    },
  };
}
