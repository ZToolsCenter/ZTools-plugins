import {
  MemorySyncQueue,
  uniqueSyncObjects,
  type EncryptedSyncObject,
  type PendingEncryptedSyncObject,
  type ScopedPendingObjectsResult,
  type SyncQueue,
} from "./sync-queue-store";
import { createWebDavCollectionEnsurer } from "./webdav-collections";
import {
  defaultWebDavTransport,
  parseWebDavBaseUrl,
  readLimitedResponseBody,
  validateWebDavRelativePath,
} from "./webdav-http";

export {
  MemorySyncQueue,
  readLimitedResponseBody,
  type EncryptedSyncObject,
  type PendingEncryptedSyncObject,
  type ScopedPendingObjectsResult,
  type SyncQueue,
};

export const MAX_VAULT_INDEX_BYTES = 16 * 1_024 * 1_024;

export type WebDavCredentials = Readonly<{
  username: string;
  password: string;
}>;

export type WebDavRequest = Readonly<{
  method: "GET" | "PUT" | "MKCOL";
  url: string;
  headers: Readonly<Record<string, string>>;
  body?: Uint8Array;
}>;

export type WebDavResponse = Readonly<{
  status: number;
  headers: Headers;
  body: Uint8Array;
}>;

export type WebDavTransport = (
  request: WebDavRequest,
) => Promise<WebDavResponse>;

export type WebDavSyncResult = Readonly<{
  state:
    | "success"
    | "offline"
    | "auth_required"
    | "partial"
    | "conflict"
    | "wrong_password"
    | "corrupted"
    | "schema_too_new";
  uploadedObjects: number;
  pendingObjects: number;
  retries: number;
  failedObjectIds: string[];
}>;

/**
 * Incremental vault sync plan returned by `buildIndex`.
 * When `index` is undefined, the remote index already matches local state and
 * no `index.enc` PUT is issued.
 */
export type SyncEncryptedVaultPlan = Readonly<{
  objects?: readonly EncryptedSyncObject[];
  index: Uint8Array | undefined;
}>;

/** Runtime cancellation context passed into `buildIndex` callbacks. */
export type SyncEncryptedVaultBuildContext = Readonly<{
  shouldContinue: () => Promise<boolean>;
}>;

export type SyncEncryptedVaultInput = Readonly<{
  objects?: readonly EncryptedSyncObject[];
  shouldContinue?: () => Promise<boolean>;
  buildIndex(
    remote: Uint8Array | undefined,
    context?: SyncEncryptedVaultBuildContext,
  ):
    | Promise<Uint8Array | SyncEncryptedVaultPlan>
    | Uint8Array
    | SyncEncryptedVaultPlan;
}>;

export interface WebDavVaultClient {
  readFile(path: string): Promise<Readonly<{ body: Uint8Array; etag?: string }> | undefined>;
  putFileIfAbsent(
    path: string,
    body: Uint8Array,
    contentType?: string,
  ): Promise<"created" | "exists">;
  syncEncryptedVault(input: SyncEncryptedVaultInput): Promise<WebDavSyncResult>;
}

export type WebDavVaultClientOptions = Readonly<{
  baseUrl: string;
  credentials(): Promise<WebDavCredentials | undefined>;
  transport?: WebDavTransport;
  queue: SyncQueue;
  shouldContinue?: () => Promise<boolean>;
}>;

/** Sentinel error raised when an in-flight sync run is aborted due to config change. */
export class SyncAbortedError extends Error {
  constructor() {
    super("Sync run aborted because configuration changed");
    this.name = "SyncAbortedError";
  }
}

export class WebDavStatusError extends Error {
  constructor(readonly status: number, operation: string) {
    super(`WebDAV ${operation} failed with status ${status}`);
  }
}

export class VaultSyncError extends Error {
  constructor(
    readonly state: "wrong_password" | "corrupted" | "schema_too_new",
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
  }
}

function normalizeVaultPlan(
  result: Uint8Array | SyncEncryptedVaultPlan,
): SyncEncryptedVaultPlan {
  return result instanceof Uint8Array ? { index: result } : result;
}

function staleSyncAbort(uploadedObjects: number, retries: number): WebDavSyncResult {
  return { state: "partial", uploadedObjects, pendingObjects: 0, retries, failedObjectIds: [] };
}

function stateForError(error: unknown): WebDavSyncResult["state"] {
  if (error instanceof VaultSyncError) return error.state;
  if (error instanceof WebDavStatusError) {
    if (error.status === 401 || error.status === 403) return "auth_required";
    return "partial";
  }
  return "offline";
}

export function createWebDavVaultClient(
  options: WebDavVaultClientOptions,
): WebDavVaultClient {
  const baseUrl = parseWebDavBaseUrl(options.baseUrl);
  const transport = options.transport ?? defaultWebDavTransport;
  const activeRunGuards = new Set<() => Promise<boolean>>();

  const assertRequestAllowed = async (): Promise<void> => {
    if (activeRunGuards.size > 0) {
      for (const guard of activeRunGuards) {
        if (!(await guard())) throw new SyncAbortedError();
      }
      return;
    }
    if (options.shouldContinue !== undefined && !(await options.shouldContinue())) {
      throw new SyncAbortedError();
    }
  };

  const requiredCredentials = async (): Promise<WebDavCredentials> => {
    const credentials = await options.credentials();
    if (
      credentials === undefined ||
      credentials.username.length === 0 ||
      credentials.password.length === 0
    ) {
      throw new WebDavStatusError(401, "credential lookup");
    }
    return credentials;
  };

  const request = async (
    method: WebDavRequest["method"],
    path: string,
    credentials: WebDavCredentials,
    extraHeaders: Readonly<Record<string, string>> = {},
    body?: Uint8Array,
    allowRoot = false,
  ): Promise<WebDavResponse> => {
    if (!(allowRoot && path === "")) {
      validateWebDavRelativePath(path);
    }
    const url = path === "" ? new URL(baseUrl.toString()) : new URL(path, baseUrl);
    if (url.origin !== baseUrl.origin || !url.pathname.startsWith(baseUrl.pathname)) {
      throw new TypeError("WebDAV request escaped the configured origin or vault path");
    }
    await assertRequestAllowed();
    return await transport({
      method,
      url: url.toString(),
      headers: {
        ...extraHeaders,
        authorization: `Basic ${Buffer.from(`${credentials.username}:${credentials.password}`, "utf8").toString("base64")}`,
      },
      ...(body === undefined ? {} : { body }),
    });
  };

  const collections = createWebDavCollectionEnsurer({
    sendMkcol: async (relativeDirectory, credentials) =>
      await request("MKCOL", relativeDirectory, credentials, {}, undefined, true),
    createStatusError: (status, operation) => new WebDavStatusError(status, operation),
  });

  const putWithCollections = async (
    path: string,
    credentials: WebDavCredentials,
    headers: Readonly<Record<string, string>>,
    body: Uint8Array,
  ): Promise<WebDavResponse> => {
    await collections.ensureParentsFor(path, credentials);
    const response = await request("PUT", path, credentials, headers, body);
    if (response.status === 409 || response.status === 404) {
      await assertRequestAllowed();
      await collections.recoverMissingParentFor(path, credentials);
      return await request("PUT", path, credentials, headers, body);
    }
    return response;
  };

  const uploadImmutable = async (
    object: EncryptedSyncObject,
    credentials: WebDavCredentials,
  ): Promise<void> => {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      await assertRequestAllowed();
      const response = await putWithCollections(
        object.path,
        credentials,
        {
          "content-type": "application/octet-stream",
          "if-none-match": "*",
        },
        object.body,
      );
      if ([200, 201, 204, 412].includes(response.status)) return;
      if (response.status < 500 || attempt === 2) {
        throw new WebDavStatusError(response.status, "immutable object upload");
      }
    }
  };

  return {
    async readFile(path) {
      const response = await request("GET", path, await requiredCredentials());
      if (response.status === 404) return undefined;
      if (response.status !== 200) {
        throw new WebDavStatusError(response.status, `read ${path}`);
      }
      const etag = response.headers.get("etag") ?? undefined;
      return {
        body: response.body,
        ...(etag === undefined ? {} : { etag }),
      };
    },
    async putFileIfAbsent(path, body, contentType = "application/octet-stream") {
      const response = await putWithCollections(
        path,
        await requiredCredentials(),
        { "content-type": contentType, "if-none-match": "*" },
        body,
      );
      if ([200, 201, 204].includes(response.status)) return "created";
      if (response.status === 412) return "exists";
      throw new WebDavStatusError(response.status, `create ${path}`);
    },
    async syncEncryptedVault(input) {
      const checkExternalGuards = async (): Promise<boolean> => {
        if (
          input.shouldContinue !== undefined &&
          input.shouldContinue !== options.queue.isCurrent &&
          input.shouldContinue !== options.shouldContinue &&
          !(await input.shouldContinue())
        ) {
          return false;
        }
        return (
          options.shouldContinue === undefined || (await options.shouldContinue())
        );
      };
      const checkShouldContinue = async (): Promise<boolean> => {
        if (!(await checkExternalGuards())) return false;
        if (options.queue.isCurrent !== undefined) {
          return await options.queue.isCurrent();
        }
        if (options.queue.getPendingObjects !== undefined) {
          return (await options.queue.getPendingObjects()).current;
        }
        return true;
      };
      const readPendingObjects = async (): Promise<ScopedPendingObjectsResult> =>
        options.queue.getPendingObjects !== undefined
          ? await options.queue.getPendingObjects()
          : { current: true, objects: await options.queue.listObjects() };

      if (!(await checkExternalGuards())) return staleSyncAbort(0, 0);
      const initialPending = await readPendingObjects();
      if (!initialPending.current) return staleSyncAbort(0, 0);

      const credentials = await options.credentials();
      if (
        credentials === undefined ||
        credentials.username.length === 0 ||
        credentials.password.length === 0
      ) {
        return {
          state: "auth_required",
          uploadedObjects: 0,
          pendingObjects: initialPending.objects.length,
          retries: 0,
          failedObjectIds: [],
        };
      }

      const initialQueued = initialPending.objects;
      const queuedPaths = new Set(initialQueued.map((object) => object.path));
      const inputObjects = input.objects ?? [];
      let activeObjects = uniqueSyncObjects(initialQueued, inputObjects);
      let uploadedObjects = 0;
      const uploadedPaths = new Set<string>();
      let retries = 0;

      const finishSuccess = async (): Promise<WebDavSyncResult> => {
        if (!(await checkShouldContinue())) return staleSyncAbort(uploadedObjects, retries);
        await options.queue.setRetryRequired(false);
        return {
          state: "success",
          uploadedObjects,
          pendingObjects: (await options.queue.listObjects()).length,
          retries,
          failedObjectIds: [],
        };
      };
      const finishFailure = async (
        error: unknown,
        acknowledgedQueuedPaths: readonly string[] = [],
      ): Promise<WebDavSyncResult> => {
        if (error instanceof SyncAbortedError || !(await checkShouldContinue())) {
          return staleSyncAbort(uploadedObjects, retries);
        }
        if (acknowledgedQueuedPaths.length > 0) {
          await options.queue.removeObjects(acknowledgedQueuedPaths);
        }
        const remaining = activeObjects.filter(
          (object) => !uploadedPaths.has(object.path),
        );
        if (remaining.length > 0) {
          await options.queue.enqueueObjects(remaining);
        }
        await options.queue.setRetryRequired(true);
        return {
          state: stateForError(error),
          uploadedObjects,
          pendingObjects: (await options.queue.listObjects()).length,
          retries,
          failedObjectIds: remaining.map((object) => object.id),
        };
      };

      activeRunGuards.add(checkShouldContinue);
      try {
        for (let attempt = 0; attempt <= 3; attempt += 1) {
          try {
            const remote = await request("GET", "index.enc", credentials);
            let remoteBody: Uint8Array | undefined;
            let etag: string | undefined;
            if (remote.status === 200) {
              remoteBody = remote.body;
              etag = remote.headers.get("etag") ?? undefined;
              if (etag === undefined) {
                throw new WebDavStatusError(502, "index read without ETag");
              }
            } else if (remote.status !== 404) {
              throw new WebDavStatusError(remote.status, "index read");
            }

            if (!(await checkShouldContinue())) {
              return staleSyncAbort(uploadedObjects, retries);
            }
            const plan = normalizeVaultPlan(
              await input.buildIndex(remoteBody, { shouldContinue: checkShouldContinue }),
            );
            if (plan.index !== undefined && plan.index.byteLength > MAX_VAULT_INDEX_BYTES) {
              throw new VaultSyncError("corrupted", "Encrypted vault index exceeds 16 MiB");
            }
            const pendingQueued = initialQueued.filter(
              (object) => !uploadedPaths.has(object.path),
            );
            activeObjects = uniqueSyncObjects(pendingQueued, [
              ...inputObjects,
              ...(plan.objects ?? []),
            ]);

            const acknowledgedQueuedPaths: string[] = [];
            for (const object of activeObjects) {
              if (uploadedPaths.has(object.path)) continue;
              try {
                await uploadImmutable(object, credentials);
                uploadedPaths.add(object.path);
                uploadedObjects += 1;
                if (queuedPaths.has(object.path)) {
                  acknowledgedQueuedPaths.push(object.path);
                  queuedPaths.delete(object.path);
                }
              } catch (error) {
                return await finishFailure(error, acknowledgedQueuedPaths);
              }
            }
            if (acknowledgedQueuedPaths.length > 0) {
              if (!(await checkShouldContinue())) {
                return staleSyncAbort(uploadedObjects, retries);
              }
              await options.queue.removeObjects(acknowledgedQueuedPaths);
            }

            if (plan.index === undefined) return await finishSuccess();

            const updated = await putWithCollections(
              "index.enc",
              credentials,
              {
                "content-type": "application/octet-stream",
                ...(etag === undefined
                  ? { "if-none-match": "*" }
                  : { "if-match": etag }),
              },
              plan.index,
            );
            if ([200, 201, 204].includes(updated.status)) return await finishSuccess();
            if (updated.status === 412) {
              if (!(await checkShouldContinue())) {
                return staleSyncAbort(uploadedObjects, retries);
              }
              if (attempt === 3) {
                await options.queue.setRetryRequired(true);
                return {
                  state: "conflict",
                  uploadedObjects,
                  pendingObjects: (await options.queue.listObjects()).length,
                  retries: 3,
                  failedObjectIds: [],
                };
              }
              retries += 1;
              continue;
            }
            throw new WebDavStatusError(updated.status, "conditional index update");
          } catch (error) {
            return await finishFailure(error);
          }
        }
      } finally {
        activeRunGuards.delete(checkShouldContinue);
      }

      throw new Error("Unreachable WebDAV sync state");
    },
  };
}
