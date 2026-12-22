import {
  syncCredentialTargetFor,
  type SyncCredentialTarget,
} from "./credential-account";
import type { KeychainSecretStore } from "./keychain";
import {
  createWebDavVaultClient,
  type SyncQueue,
  type WebDavVaultClient,
} from "./sync";
import { syncZToolsVault, type SyncEntityRepository } from "./sync-runtime";
import {
  type SyncSettings,
  type SyncStatus,
  ZToolsSyncStore,
} from "./sync-store";

export type SyncControllerOptions = Readonly<{
  store: ZToolsSyncStore;
  keychain: KeychainSecretStore;
  repository: SyncEntityRepository;
  clientFactory?: (
    settings: SyncSettings,
    password: string,
  ) => WebDavVaultClient;
  now?: () => number;
}>;

function credentialTargetMatches(
  bound: SyncCredentialTarget | undefined,
  expected: SyncCredentialTarget | undefined,
): boolean {
  return (
    bound !== undefined &&
    expected !== undefined &&
    bound.baseUrl === expected.baseUrl &&
    bound.username === expected.username
  );
}

function createScopedSyncQueue(
  store: ZToolsSyncStore,
  configVersion: number,
  isCurrent: () => Promise<boolean>,
): SyncQueue {
  return {
    enqueueObjects: (objects) => store.enqueueObjects(objects, configVersion),
    listObjects: () => store.listObjects(configVersion),
    getPendingObjects: () => store.getPendingObjects(configVersion),
    isCurrent,
    removeObjects: (paths) => store.removeObjects(paths, configVersion),
    setRetryRequired: (required) => store.setRetryRequired(required, configVersion),
    isRetryRequired: () => store.isRetryRequired(configVersion),
  };
}

export async function runConfiguredVaultSync(
  options: SyncControllerOptions,
): Promise<SyncSettings> {
  const snapshot = await options.store.getSettingsSnapshot();
  const settings = snapshot.settings;
  if (!settings.enabled) return settings;

  const commitStatus = async (status: SyncStatus) =>
    await options.store.updateRuntimeStatus(
      snapshot.configVersion,
      settings,
      status,
    );

  const expectedTarget = syncCredentialTargetFor(
    settings.baseUrl,
    settings.username,
  );
  if (!credentialTargetMatches(snapshot.webdavCredentialTarget, expectedTarget)) {
    return (
      await commitStatus({
        state: "auth_required",
        pendingObjects: (await options.store.listObjects(snapshot.configVersion)).length,
        ...(settings.status.lastSyncedAt === undefined
          ? {}
          : { lastSyncedAt: settings.status.lastSyncedAt }),
      })
    ).settings;
  }

  const started = await commitStatus({
    state: "syncing",
    pendingObjects: (await options.store.listObjects(snapshot.configVersion)).length,
    ...(settings.status.lastSyncedAt === undefined
      ? {}
      : { lastSyncedAt: settings.status.lastSyncedAt }),
  });
  if (!started.applied) return started.settings;

  const syncingStatus = started.settings.status;
  const shouldContinue = (): Promise<boolean> =>
    options.store.isConfigVersionCurrent(snapshot.configVersion);

  try {
    const [webdavPassword, encodedKey] = await Promise.all([
      options.keychain.load(settings.webdavCredentialAccount),
      options.keychain.load(settings.vaultKeyAccount),
    ]);
    if (webdavPassword === undefined || encodedKey === undefined) {
      return (
        await commitStatus({ ...syncingStatus, state: "auth_required" })
      ).settings;
    }
    const key = new Uint8Array(Buffer.from(encodedKey, "base64"));
    if (key.byteLength !== 32) {
      return (
        await commitStatus({ ...syncingStatus, state: "wrong_password" })
      ).settings;
    }
    if (!(await shouldContinue())) {
      return await options.store.getSettings();
    }
    const client =
      options.clientFactory?.(settings, webdavPassword) ??
      createWebDavVaultClient({
        baseUrl: settings.baseUrl,
        credentials: async () => ({
          username: settings.username,
          password: webdavPassword,
        }),
        queue: createScopedSyncQueue(
          options.store,
          snapshot.configVersion,
          shouldContinue,
        ),
      });
    const result = await syncZToolsVault({
      client,
      key,
      repository: options.repository,
      shouldContinue,
    });
    const now = options.now ?? Date.now;
    const completedStatus: SyncStatus = {
      state: result.state,
      pendingObjects: result.pendingObjects,
      ...(result.state === "success"
        ? { lastSyncedAt: new Date(now()).toISOString() }
        : settings.status.lastSyncedAt === undefined
          ? {}
          : { lastSyncedAt: settings.status.lastSyncedAt }),
    };
    return (await commitStatus(completedStatus)).settings;
  } catch {
    const failedStatus: SyncStatus = {
      state: "partial",
      pendingObjects: (await options.store.listObjects(snapshot.configVersion)).length,
      ...(settings.status.lastSyncedAt === undefined
        ? {}
        : { lastSyncedAt: settings.status.lastSyncedAt }),
    };
    return (await commitStatus(failedStatus)).settings;
  }
}
