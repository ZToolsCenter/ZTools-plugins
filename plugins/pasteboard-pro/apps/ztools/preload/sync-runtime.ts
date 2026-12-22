import {
  canonicalVaultIndex,
  compareClock,
  mergeEntity,
  type VaultIndexEntry,
  type VaultObjectDescriptor,
} from "@pasteboard-pro/sync-protocol";

import {
  SyncAbortedError,
  VaultSyncError,
  type EncryptedSyncObject,
  type WebDavSyncResult,
  type WebDavVaultClient,
} from "./sync";
import {
  MAX_PRE_DOWNLOAD_BLOB_MEMORY_BYTES,
  SyncBlobStagingPool,
} from "./sync-blob-staging";
import {
  downloadRemoteBlob,
  downloadRemoteEntities,
  encryptSyncBlob,
  encryptSyncEntity,
  encryptVaultIndex,
  entityDescriptor,
  indexEntryFromDescriptor,
  isWindowPreferencesEntity,
  parseRemoteIndexEntries,
  referencedBlobMedia,
  syncBlobDescriptor,
  syncEntityIdentity,
  vaultIndexEntryKey,
  type SyncBlob,
  type SyncEntity,
} from "./sync-vault-objects";

export type { SyncBlob, SyncEntity };

export interface SyncEntityRepository {
  listEntities(): Promise<SyncEntity[]>;
  applyEntities(entities: readonly SyncEntity[]): Promise<readonly SyncEntity[] | void>;
  readBlob(blobId: string): Promise<SyncBlob | undefined>;
  writeBlob(blob: SyncBlob): Promise<void>;
  hasUnboundBlobReferences?(blobId: string): Promise<boolean>;
  getLocalWriteVersion?(): number;
  runCommit?<T>(action: () => Promise<T>): Promise<T>;
}

export type ZToolsVaultRuntimeOptions = Readonly<{
  client: WebDavVaultClient;
  key: Uint8Array;
  repository: SyncEntityRepository;
  shouldContinue?: () => Promise<boolean>;
  maxPreDownloadBlobMemoryBytes?: number;
  blobStagingParentDir?: string;
}>;

export { MAX_PRE_DOWNLOAD_BLOB_MEMORY_BYTES };

type IndexedSyncEntity = Readonly<{
  entity: SyncEntity;
  descriptor: VaultObjectDescriptor;
  entry: VaultIndexEntry;
}>;

function mergeEntities(
  local: readonly SyncEntity[],
  remote: readonly SyncEntity[],
): SyncEntity[] {
  const merged = new Map<string, SyncEntity>();
  for (const entity of local) {
    merged.set(syncEntityIdentity(entity), structuredClone(entity));
  }
  for (const entity of remote) {
    const identity = syncEntityIdentity(entity);
    const current = merged.get(identity);
    if (current === undefined) {
      merged.set(identity, structuredClone(entity));
      continue;
    }
    if (isWindowPreferencesEntity(current) || isWindowPreferencesEntity(entity)) {
      if (!isWindowPreferencesEntity(current) || !isWindowPreferencesEntity(entity)) {
        throw new RangeError("Sync entity identity contains incompatible entity types");
      }
      merged.set(
        identity,
        structuredClone(compareClock(current.clock, entity.clock) >= 0 ? current : entity),
      );
      continue;
    }
    merged.set(identity, mergeEntity(current, entity) as SyncEntity);
  }
  return [...merged.values()];
}

function indexLocalEntities(
  local: readonly SyncEntity[],
  key: Uint8Array,
): Readonly<{
  byIndexKey: Map<string, IndexedSyncEntity>;
  byEntityKey: Map<string, IndexedSyncEntity>;
}> {
  const byIndexKey = new Map<string, IndexedSyncEntity>();
  const byEntityKey = new Map<string, IndexedSyncEntity>();
  for (const entity of local) {
    const objectDescriptor = entityDescriptor(entity, key);
    const entry = indexEntryFromDescriptor(objectDescriptor);
    const record: IndexedSyncEntity = { entity, descriptor: objectDescriptor, entry };
    byIndexKey.set(vaultIndexEntryKey(entry.objectType, entry.objectId), record);
    byEntityKey.set(syncEntityIdentity(entity), record);
  }
  return { byIndexKey, byEntityKey };
}

function partitionRemoteIndex(
  remoteEntries: readonly VaultIndexEntry[],
  localByIndexKey: ReadonlyMap<string, IndexedSyncEntity>,
): Readonly<{
  remoteBlobs: Map<string, VaultIndexEntry>;
  remoteEntitiesByIndexKey: Map<string, VaultIndexEntry>;
  entriesToDownload: VaultIndexEntry[];
}> {
  const remoteBlobs = new Map<string, VaultIndexEntry>();
  const remoteEntitiesByIndexKey = new Map<string, VaultIndexEntry>();
  const entriesToDownload: VaultIndexEntry[] = [];

  for (const entry of remoteEntries) {
    if (entry.objectType === "blob") {
      remoteBlobs.set(entry.objectId, entry);
      continue;
    }
    const key = vaultIndexEntryKey(entry.objectType, entry.objectId);
    remoteEntitiesByIndexKey.set(key, entry);
    const localMatch = localByIndexKey.get(key);
    if (
      localMatch !== undefined &&
      localMatch.entry.revision === entry.revision &&
      localMatch.entry.path === entry.path
    ) {
      continue;
    }
    entriesToDownload.push(entry);
  }

  return { remoteBlobs, remoteEntitiesByIndexKey, entriesToDownload };
}

export async function syncZToolsVault(
  options: ZToolsVaultRuntimeOptions,
): Promise<WebDavSyncResult> {
  try {
    return await options.client.syncEncryptedVault({
      objects: [],
      ...(options.shouldContinue === undefined
        ? {}
        : { shouldContinue: options.shouldContinue }),
      async buildIndex(remoteBytes, context) {
        const shouldContinue = context?.shouldContinue ?? options.shouldContinue;
        const ensureCurrent = async (): Promise<void> => {
          if (shouldContinue !== undefined && !(await shouldContinue())) {
            throw new SyncAbortedError();
          }
        };

        // Phase 1: Network fetch phase (runs outside the local commit lock).
        await ensureCurrent();
        const { entries: remoteEntries, canonical: remoteCanonical } =
          await parseRemoteIndexEntries(remoteBytes, options.key);

        const initialLocalVersion = options.repository.getLocalWriteVersion?.();
        const initialLocal = await options.repository.listEntities();
        const { byIndexKey: initialByIndexKey } =
          indexLocalEntities(initialLocal, options.key);

        const { remoteBlobs, remoteEntitiesByIndexKey, entriesToDownload } =
          partitionRemoteIndex(remoteEntries, initialByIndexKey);

        const downloadedRemote: SyncEntity[] = [];
        for (const entry of entriesToDownload) {
          await ensureCurrent();
          const batch = await downloadRemoteEntities(
            options.client,
            options.key,
            [entry],
          );
          downloadedRemote.push(...batch);
        }

        const provisionalMerged =
          downloadedRemote.length === 0
            ? initialLocal
            : mergeEntities(initialLocal, downloadedRemote);
        const blobStaging = new SyncBlobStagingPool({
          ...(options.maxPreDownloadBlobMemoryBytes === undefined
            ? {}
            : { maxMemoryBytes: options.maxPreDownloadBlobMemoryBytes }),
          ...(options.blobStagingParentDir === undefined
            ? {}
            : { stagingParentDir: options.blobStagingParentDir }),
        });
        try {
          for (const [blobId, mediaType] of referencedBlobMedia(provisionalMerged)) {
            await ensureCurrent();
            const remoteEntry = remoteBlobs.get(blobId);
            if (remoteEntry === undefined) continue;
            const existingBlob = await options.repository.readBlob(blobId);
            if (existingBlob === undefined) {
              await ensureCurrent();
              const downloaded = await downloadRemoteBlob(
                options.client,
                options.key,
                remoteEntry,
                mediaType,
              );
              await blobStaging.stage(downloaded);
            }
          }
          await ensureCurrent();

          // Phase 2: Serialized local commit phase — re-read fresh local state
          // and re-merge right before committing so concurrent local edits or
          // history clears are never overwritten or resurrected.
          const runCommit = options.repository.runCommit
            ? <T>(action: () => Promise<T>): Promise<T> =>
                options.repository.runCommit!(action)
            : <T>(action: () => Promise<T>): Promise<T> => action();

          return await runCommit(async () => {
            await ensureCurrent();
            const currentLocalVersion = options.repository.getLocalWriteVersion?.();
            const unchangedLocal =
              initialLocalVersion !== undefined &&
              currentLocalVersion === initialLocalVersion;
            const hadNetworkFetch =
              downloadedRemote.length > 0 || blobStaging.size > 0;
            const local =
              unchangedLocal || (initialLocalVersion === undefined && !hadNetworkFetch)
                ? initialLocal
                : await options.repository.listEntities();
            const { byEntityKey: localByEntityKey } = indexLocalEntities(local, options.key);
            const merged =
              downloadedRemote.length === 0
                ? local
                : mergeEntities(local, downloadedRemote);

            let mergedRecords: IndexedSyncEntity[] = merged.map((entity) => {
              const prior = localByEntityKey.get(syncEntityIdentity(entity));
              if (downloadedRemote.length === 0 && prior !== undefined) {
                return prior;
              }
              const objectDescriptor = entityDescriptor(entity, options.key);
              return {
                entity,
                descriptor: objectDescriptor,
                entry: indexEntryFromDescriptor(objectDescriptor),
              };
            });

            if (downloadedRemote.length > 0) {
              const entitiesToApply = mergedRecords
                .filter((record) => {
                  const prior = localByEntityKey.get(syncEntityIdentity(record.entity));
                  return (
                    prior === undefined ||
                    prior.entry.objectType !== record.entry.objectType ||
                    prior.entry.revision !== record.entry.revision
                  );
                })
                .map((record) => record.entity);
              if (entitiesToApply.length > 0) {
                await ensureCurrent();
                const committedEntities = await options.repository.applyEntities(entitiesToApply);
                if (committedEntities !== undefined) {
                  const committedByIdentity = new Map<string, IndexedSyncEntity>();
                  for (const committed of committedEntities) {
                    const objectDescriptor = entityDescriptor(committed, options.key);
                    committedByIdentity.set(syncEntityIdentity(committed), {
                      entity: committed,
                      descriptor: objectDescriptor,
                      entry: indexEntryFromDescriptor(objectDescriptor),
                    });
                  }
                  mergedRecords = mergedRecords.map((record) => {
                    const key = syncEntityIdentity(record.entity);
                    const actual = committedByIdentity.get(key);
                    if (actual !== undefined) {
                      committedByIdentity.delete(key);
                      return actual;
                    }
                    return record;
                  });
                  for (const extra of committedByIdentity.values()) {
                    mergedRecords.push(extra);
                  }
                }
              }
            }

            const objectsToUpload: EncryptedSyncObject[] = [];
            for (const record of mergedRecords) {
              const remoteMatch = remoteEntitiesByIndexKey.get(
                vaultIndexEntryKey(record.entry.objectType, record.entry.objectId),
              );
              if (
                remoteMatch !== undefined &&
                remoteMatch.revision === record.entry.revision &&
                remoteMatch.path === record.entry.path
              ) {
                continue;
              }
              objectsToUpload.push(
                encryptSyncEntity(record.entity, options.key, record.descriptor),
              );
            }

            const blobEntries = new Map(remoteBlobs);
            const committedEntities = mergedRecords.map((record) => record.entity);
            for (const [blobId, mediaType] of referencedBlobMedia(committedEntities)) {
              await ensureCurrent();
              const remoteEntry = remoteBlobs.get(blobId);
              if (blobStaging.has(blobId)) {
                await ensureCurrent();
                const preDownloaded = await blobStaging.take(blobId);
                if (preDownloaded !== undefined) {
                  await ensureCurrent();
                  await options.repository.writeBlob(preDownloaded);
                  continue;
                }
              }
              let blob = await options.repository.readBlob(blobId);
              if (blob === undefined) {
                if (remoteEntry === undefined) {
                  throw new VaultSyncError(
                    "corrupted",
                    `Clipboard item references a missing blob: ${blobId}`,
                  );
                }
                await ensureCurrent();
                blob = await downloadRemoteBlob(
                  options.client,
                  options.key,
                  remoteEntry,
                  mediaType,
                );
                await ensureCurrent();
                await options.repository.writeBlob(blob);
                continue;
              }
              const objectDescriptor = syncBlobDescriptor(blob, options.key);
              if (remoteEntry !== undefined) {
                if (remoteEntry.revision !== objectDescriptor.revision) {
                  throw new VaultSyncError(
                    "corrupted",
                    `Blob ${blobId} has conflicting immutable revisions`,
                  );
                }
                if (await options.repository.hasUnboundBlobReferences?.(blobId)) {
                  await ensureCurrent();
                  await options.repository.writeBlob(blob);
                }
                continue;
              }
              if (await options.repository.hasUnboundBlobReferences?.(blobId)) {
                await ensureCurrent();
                await options.repository.writeBlob(blob);
              }
              objectsToUpload.push(encryptSyncBlob(blob, options.key, objectDescriptor));
              blobEntries.set(blobId, indexEntryFromDescriptor(objectDescriptor));
            }

            await ensureCurrent();
            const nextCanonical = canonicalVaultIndex({
              version: 1,
              objects: [
                ...mergedRecords.map((record) => record.entry),
                ...blobEntries.values(),
              ],
            });
            if (
              remoteCanonical !== undefined &&
              objectsToUpload.length === 0 &&
              nextCanonical === remoteCanonical
            ) {
              return { objects: [], index: undefined };
            }

            return {
              objects: objectsToUpload,
              index: encryptVaultIndex(nextCanonical, options.key),
            };
          });
        } finally {
          await blobStaging.dispose();
        }
      },
    });
  } catch (error) {
    if (error instanceof SyncAbortedError) {
      return {
        state: "partial",
        uploadedObjects: 0,
        pendingObjects: 0,
        retries: 0,
        failedObjectIds: [],
      };
    }
    throw error;
  }
}
