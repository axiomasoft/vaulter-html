import type { AssetManifest, AssetManifestEntry } from './manifest.js';

export interface AssetBlobRecord {
  blobRef: string;
  workspaceId: string;
  digest: string;
  pinnedCount: number;
  attemptId?: string;
  temporary: boolean;
  expiresAtMs?: number;
}

export interface AssetStoreAdapter {
  putTemporaryBlob(record: Omit<AssetBlobRecord, 'pinnedCount' | 'temporary'> & { expiresAtMs: number }): void;
  getBlob(blobRef: string): AssetBlobRecord | undefined;
  deleteBlob(blobRef: string): boolean;
  listByAttempt(attemptId: string): AssetBlobRecord[];
  listAll(): AssetBlobRecord[];
  pinBlob(blobRef: string, idempotencyKey: string): boolean;
}

/**
 * Local in-memory adapter for standalone / non-CRM environments following the
 * same pinning and garbage-collection rules as the host store.
 */
export class InMemoryAssetStore implements AssetStoreAdapter {
  private readonly blobs = new Map<string, AssetBlobRecord>();
  private readonly appliedPinKeys = new Set<string>();

  putTemporaryBlob(
    record: Omit<AssetBlobRecord, 'pinnedCount' | 'temporary'> & { expiresAtMs: number },
  ): void {
    this.blobs.set(record.blobRef, {
      ...record,
      pinnedCount: 0,
      temporary: true,
    });
  }

  getBlob(blobRef: string): AssetBlobRecord | undefined {
    return this.blobs.get(blobRef);
  }

  deleteBlob(blobRef: string): boolean {
    return this.blobs.delete(blobRef);
  }

  listByAttempt(attemptId: string): AssetBlobRecord[] {
    return [...this.blobs.values()].filter((b) => b.attemptId === attemptId);
  }

  listAll(): AssetBlobRecord[] {
    return [...this.blobs.values()];
  }

  pinBlob(blobRef: string, idempotencyKey: string): boolean {
    const key = `${blobRef}::${idempotencyKey}`;
    if (this.appliedPinKeys.has(key)) {
      return false;
    }
    const existing = this.blobs.get(blobRef);
    if (!existing) {
      return false;
    }
    existing.temporary = false;
    existing.expiresAtMs = undefined;
    existing.pinnedCount += 1;
    this.appliedPinKeys.add(key);
    return true;
  }
}

export interface PreparedAsset {
  sourceEntry: AssetManifestEntry;
  copyBlobRef: string;
  attemptId: string;
}

export interface PrepareCopyOptions {
  attemptId: string;
  targetWorkspaceId: string;
  ttlMs?: number;
  nowMs?: number;
  failBeforeCommit?: boolean;
}

export interface PreparedCopyResult {
  attemptId: string;
  prepared: PreparedAsset[];
  manifest: AssetManifest;
  committed: boolean;
}

export interface RollbackResult {
  attemptId: string;
  removedBlobRefs: string[];
  keptPinnedBlobRefs: string[];
}

export interface ReconcileResult {
  retainedBlobRefs: string[];
  unpinnedTemporaryBlobRefs: string[];
  expiredBlobRefs: string[];
}

/**
 * Prepare temporary copies of manifest assets for Save-As without modifying
 * or deleting the original revision's resources.
 */
export function prepareAssetsForSaveAs(
  sourceManifest: AssetManifest,
  store: AssetStoreAdapter,
  options: PrepareCopyOptions,
): PreparedCopyResult {
  const nowMs = options.nowMs ?? Date.now();
  const ttlMs = options.ttlMs ?? 5 * 60 * 1000;
  const prepared: PreparedAsset[] = [];
  const nextEntries: AssetManifestEntry[] = [];

  for (const entry of sourceManifest.entries) {
    const copyBlobRef = `${entry.blobRef}:copy:${options.attemptId}:${entry.assetId}`;
    store.putTemporaryBlob({
      blobRef: copyBlobRef,
      workspaceId: options.targetWorkspaceId,
      digest: entry.digest,
      attemptId: options.attemptId,
      expiresAtMs: nowMs + ttlMs,
    });
    prepared.push({
      sourceEntry: entry,
      copyBlobRef,
      attemptId: options.attemptId,
    });
    nextEntries.push({
      ...entry,
      blobRef: copyBlobRef,
      workspaceId: options.targetWorkspaceId,
    });
  }

  if (options.failBeforeCommit) {
    throw new Error(`Simulated failure before manifest commit for attempt ${options.attemptId}`);
  }

  for (const item of prepared) {
    store.pinBlob(item.copyBlobRef, `${options.attemptId}:${item.sourceEntry.assetId}`);
  }

  return {
    attemptId: options.attemptId,
    prepared,
    manifest: {
      revision: sourceManifest.revision + 1,
      workspaceId: options.targetWorkspaceId,
      entries: nextEntries,
    },
    committed: true,
  };
}

/**
 * Roll back only unpinned temporary blobs belonging to the given attempt.
 */
export function rollbackPreparedSaveAsAssets(
  store: AssetStoreAdapter,
  attemptId: string,
): RollbackResult {
  const removedBlobRefs: string[] = [];
  const keptPinnedBlobRefs: string[] = [];

  for (const blob of store.listByAttempt(attemptId)) {
    if (blob.pinnedCount === 0 && blob.temporary) {
      if (store.deleteBlob(blob.blobRef)) {
        removedBlobRefs.push(blob.blobRef);
      }
    } else {
      keptPinnedBlobRefs.push(blob.blobRef);
    }
  }

  return {
    attemptId,
    removedBlobRefs,
    keptPinnedBlobRefs,
  };
}

/**
 * Reconcile owned assets against referenced manifest entries and identify
 * expired or unpinned temporary blobs eligible for cleanup.
 */
export function reconcileOwnedAssets(
  store: AssetStoreAdapter,
  activeManifests: AssetManifest[],
  nowMs: number = Date.now(),
): ReconcileResult {
  const activeRefs = new Set<string>();
  for (const manifest of activeManifests) {
    for (const entry of manifest.entries) {
      activeRefs.add(entry.blobRef);
    }
  }

  const retainedBlobRefs: string[] = [];
  const unpinnedTemporaryBlobRefs: string[] = [];
  const expiredBlobRefs: string[] = [];

  for (const blob of store.listAll()) {
    if (activeRefs.has(blob.blobRef) || blob.pinnedCount > 0) {
      retainedBlobRefs.push(blob.blobRef);
      continue;
    }
    if (blob.temporary) {
      unpinnedTemporaryBlobRefs.push(blob.blobRef);
      if (blob.expiresAtMs !== undefined && blob.expiresAtMs <= nowMs) {
        expiredBlobRefs.push(blob.blobRef);
      }
    }
  }

  return {
    retainedBlobRefs,
    unpinnedTemporaryBlobRefs,
    expiredBlobRefs,
  };
}
