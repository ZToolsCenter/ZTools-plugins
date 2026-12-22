import { randomBytes as nodeRandomBytes } from "node:crypto";

import {
  base64ToBytes,
  canonicalVaultMetadata,
  createVaultMetadata,
  parseVaultMetadata,
} from "@pasteboard-pro/sync-protocol";
import {
  bytesToHex,
  decryptEnvelope,
  deriveVaultKey,
  hexToBytes,
} from "@pasteboard-pro/sync-protocol/node-crypto";
import { parseVaultEnvelope, parseVaultIndex } from "@pasteboard-pro/sync-protocol";

import {
  createVersionedCredentialAccount,
  type KeychainSecretStore,
} from "./keychain";
import {
  createWebDavVaultClient,
  MAX_VAULT_INDEX_BYTES,
  type WebDavCredentials,
  type WebDavVaultClient,
} from "./sync";
import {
  DEFAULT_SYNC_INTERVAL_MINUTES,
  normalizeSyncBaseUrl,
  VAULT_KEY_ACCOUNT,
  WEBDAV_CREDENTIAL_ACCOUNT,
  type SyncSettings,
  type ZToolsSyncStore,
} from "./sync-store";

export type SaveSyncConfigurationInput = Readonly<{
  enabled: boolean;
  baseUrl: string;
  username: string;
  intervalMinutes?: number;
  webdavPassword?: string;
  syncPassword?: string;
}>;

export type SaveSyncConfigurationOptions = Readonly<{
  randomBytes?: (size: number) => Uint8Array;
  clientFactory?: (
    baseUrl: string,
    credentials: WebDavCredentials,
    store: ZToolsSyncStore,
  ) => WebDavVaultClient;
}>;

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder("utf-8", { fatal: true });

function parseVaultMetadataBody(
  body: Uint8Array,
): ReturnType<typeof parseVaultMetadata> {
  if (body.byteLength > 64 * 1_024) {
    throw new RangeError("vault.json cannot exceed 64 KiB");
  }
  return parseVaultMetadata(JSON.parse(textDecoder.decode(body)) as unknown);
}

async function verifyCandidateVaultKey(
  client: WebDavVaultClient,
  key: Uint8Array,
): Promise<void> {
  const remoteIndex = await client.readFile("index.enc");
  if (remoteIndex === undefined) return;
  if (remoteIndex.body.byteLength > MAX_VAULT_INDEX_BYTES) {
    throw new RangeError("远端同步索引异常过大");
  }
  try {
    const envelope = parseVaultEnvelope(
      JSON.parse(textDecoder.decode(remoteIndex.body)) as unknown,
    );
    if (envelope.objectType !== "index" || envelope.objectId !== "main") {
      throw new TypeError("远端同步索引描述符无效");
    }
    parseVaultIndex(await decryptEnvelope(key, envelope));
  } catch (error) {
    throw new TypeError("剪贴板同步密码不正确，原有本地密钥未被替换", {
      cause: error,
    });
  }
}

export async function ensureVaultMetadata(
  client: WebDavVaultClient,
  randomBytes: (size: number) => Uint8Array = nodeRandomBytes,
): Promise<ReturnType<typeof parseVaultMetadata>> {
  const existing = await client.readFile("vault.json");
  if (existing !== undefined) return parseVaultMetadataBody(existing.body);

  const candidate = createVaultMetadata(randomBytes(16));
  const result = await client.putFileIfAbsent(
    "vault.json",
    textEncoder.encode(canonicalVaultMetadata(candidate)),
    "application/json",
  );
  if (result === "created") return candidate;
  const raced = await client.readFile("vault.json");
  if (raced === undefined) {
    throw new Error("WebDAV vault creation raced but vault.json is still missing");
  }
  return parseVaultMetadataBody(raced.body);
}

async function deleteCredentialsBestEffort(
  keychain: KeychainSecretStore,
  accounts: readonly string[],
): Promise<void> {
  for (const account of new Set(accounts)) {
    try {
      await keychain.delete(account);
    } catch {
      // Best-effort cleanup must not mask commit or rollback errors.
    }
  }
}

export async function saveSyncConfiguration(
  store: ZToolsSyncStore,
  keychain: KeychainSecretStore,
  input: SaveSyncConfigurationInput,
  options: SaveSyncConfigurationOptions = {},
): Promise<SyncSettings> {
  const snapshot = await store.getSettingsSnapshot();
  const { configVersion, settings: current, webdavCredentialTarget } = snapshot;
  const baseUrl = input.baseUrl.trim();
  const username = input.username.trim();
  const webdavPassword = input.webdavPassword;
  const syncPassword = input.syncPassword;
  const randomBytes = options.randomBytes ?? nodeRandomBytes;

  const normalizedBaseUrl = normalizeSyncBaseUrl(baseUrl);
  if (normalizedBaseUrl === undefined) {
    throw new TypeError("WebDAV 地址必须是有效的 HTTPS URL，且不能包含内嵌凭据、查询参数或片段");
  }
  if (input.enabled && (normalizedBaseUrl.length === 0 || username.length === 0)) {
    throw new TypeError("启用同步前需要填写 WebDAV 地址和用户名");
  }
  if (username.includes(":") || username.includes("\0")) {
    throw new TypeError("WebDAV 用户名不能包含冒号或 NUL 字符");
  }

  const normalizedCurrentBaseUrl = normalizeSyncBaseUrl(current.baseUrl) ?? "";
  const hasBoundCredential = webdavCredentialTarget !== undefined;
  const targetMatchesBoundCredential =
    hasBoundCredential &&
    normalizedBaseUrl.length > 0 &&
    username.length > 0 &&
    webdavCredentialTarget.baseUrl === normalizedBaseUrl &&
    webdavCredentialTarget.username === username;
  const targetChangedFromPersisted =
    (hasBoundCredential || normalizedCurrentBaseUrl.length > 0 || current.username.length > 0) &&
    !targetMatchesBoundCredential;

  const suppliedWebDavPassword =
    webdavPassword !== undefined && webdavPassword.length > 0
      ? webdavPassword
      : undefined;
  let candidateWebDavPassword = suppliedWebDavPassword;
  if (input.enabled && candidateWebDavPassword === undefined) {
    if (!targetMatchesBoundCredential) {
      throw new TypeError(
        hasBoundCredential
          ? "WebDAV 地址或用户名已变更，请重新输入 WebDAV 密码"
          : "启用同步前需要保存 WebDAV 密码",
      );
    }
    candidateWebDavPassword = await keychain.load(current.webdavCredentialAccount);
  }
  let vaultSaltHex = targetChangedFromPersisted ? undefined : current.vaultSaltHex;
  let candidateEncodedKey: string | undefined;
  if (input.enabled) {
    if (candidateWebDavPassword === undefined) {
      throw new TypeError("启用同步前需要保存 WebDAV 密码");
    }
    const credentials = { username, password: candidateWebDavPassword };
    const client =
      options.clientFactory?.(baseUrl, credentials, store) ??
      createWebDavVaultClient({
        baseUrl,
        credentials: async () => credentials,
        queue: store,
      });
    const hasCandidateSyncPassword =
      syncPassword !== undefined && syncPassword.length > 0;
    const metadata = hasCandidateSyncPassword
      ? await ensureVaultMetadata(client, randomBytes)
      : await (async () => {
          const existing = await client.readFile("vault.json");
          if (existing === undefined) {
            throw new TypeError("远端尚未创建 vault，请输入剪贴板同步密码");
          }
          return parseVaultMetadataBody(existing.body);
        })();
    vaultSaltHex = bytesToHex(base64ToBytes(metadata.kdf.salt));
    let key: Uint8Array;
    if (hasCandidateSyncPassword) {
      key = await deriveVaultKey(syncPassword, hexToBytes(vaultSaltHex));
      candidateEncodedKey = Buffer.from(key).toString("base64");
    } else {
      if (
        current.vaultSaltHex !== undefined &&
        current.vaultSaltHex !== vaultSaltHex
      ) {
        throw new TypeError("远端 vault 已更换，请重新输入剪贴板同步密码");
      }
      const existingEncodedKey = await keychain.load(current.vaultKeyAccount);
      if (existingEncodedKey === undefined) {
        throw new TypeError("启用同步前需要设置剪贴板同步密码");
      }
      key = new Uint8Array(Buffer.from(existingEncodedKey, "base64"));
      if (key.byteLength !== 32) {
        throw new TypeError("钥匙串中的剪贴板同步密钥无效");
      }
    }
    await verifyCandidateVaultKey(client, key);
  }

  const intervalMinutes =
    typeof input.intervalMinutes === "number" &&
    Number.isSafeInteger(input.intervalMinutes) &&
    input.intervalMinutes >= 1
      ? input.intervalMinutes
      : (current.intervalMinutes ?? DEFAULT_SYNC_INTERVAL_MINUTES);

  const unbindingWebDavCredential =
    !input.enabled &&
    suppliedWebDavPassword === undefined &&
    hasBoundCredential &&
    !targetMatchesBoundCredential;
  const unbindingVaultKey =
    !input.enabled &&
    candidateEncodedKey === undefined &&
    (hasBoundCredential || current.vaultSaltHex !== undefined) &&
    !targetMatchesBoundCredential;

  const nextWebDavAccount =
    suppliedWebDavPassword !== undefined || unbindingWebDavCredential
      ? createVersionedCredentialAccount(
          WEBDAV_CREDENTIAL_ACCOUNT,
          current.webdavCredentialAccount,
          configVersion,
        )
      : current.webdavCredentialAccount;
  const nextVaultKeyAccount =
    candidateEncodedKey !== undefined || unbindingVaultKey
      ? createVersionedCredentialAccount(
          VAULT_KEY_ACCOUNT,
          current.vaultKeyAccount,
          configVersion,
        )
      : current.vaultKeyAccount;

  const switchingVault =
    normalizedCurrentBaseUrl.length > 0 &&
    (normalizedCurrentBaseUrl !== normalizedBaseUrl ||
      current.username !== username ||
      (current.vaultSaltHex !== undefined &&
        vaultSaltHex !== undefined &&
        current.vaultSaltHex !== vaultSaltHex));

  const nextWebDavCredentialBound =
    suppliedWebDavPassword !== undefined
      ? normalizedBaseUrl.length > 0 && username.length > 0
      : targetMatchesBoundCredential;

  const { vaultSaltHex: _previousSalt, ...currentWithoutSalt } = current;
  const settings: SyncSettings = {
    ...currentWithoutSalt,
    enabled: input.enabled,
    baseUrl,
    username,
    intervalMinutes,
    webdavCredentialAccount: nextWebDavAccount,
    vaultKeyAccount: nextVaultKeyAccount,
    ...(vaultSaltHex === undefined ? {} : { vaultSaltHex }),
    status: {
      state: input.enabled ? "idle" : "disabled",
      pendingObjects: switchingVault
        ? 0
        : (await store.listObjects(configVersion)).length,
      ...(!switchingVault && current.status.lastSyncedAt !== undefined
        ? { lastSyncedAt: current.status.lastSyncedAt }
        : {}),
    },
  };

  const stagedAccounts: string[] = [];
  try {
    if (suppliedWebDavPassword !== undefined) {
      await keychain.save(nextWebDavAccount, suppliedWebDavPassword);
      stagedAccounts.push(nextWebDavAccount);
    }
    if (candidateEncodedKey !== undefined) {
      await keychain.save(nextVaultKeyAccount, candidateEncodedKey);
      stagedAccounts.push(nextVaultKeyAccount);
    }
    await store.putSettings(settings, configVersion, {
      webdavCredentialBound: nextWebDavCredentialBound,
    });
  } catch (error) {
    await deleteCredentialsBestEffort(keychain, stagedAccounts);
    throw error;
  }

  const obsoleteAccounts: string[] = [];
  if (
    (suppliedWebDavPassword !== undefined || unbindingWebDavCredential) &&
    current.webdavCredentialAccount !== nextWebDavAccount
  ) {
    obsoleteAccounts.push(current.webdavCredentialAccount);
  }
  if (
    (candidateEncodedKey !== undefined || unbindingVaultKey) &&
    current.vaultKeyAccount !== nextVaultKeyAccount
  ) {
    obsoleteAccounts.push(current.vaultKeyAccount);
  }
  await deleteCredentialsBestEffort(keychain, obsoleteAccounts);

  return settings;
}
