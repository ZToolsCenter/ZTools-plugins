import type { WebDavCredentials, WebDavResponse } from "./sync";

const MKCOL_OK_STATUSES = new Set([200, 201, 204, 405]);

/**
 * Extracts ordered parent collection paths relative to the vault root.
 * Root-level files (e.g. `index.enc`, `vault.json`) return an empty array.
 */
export function parentCollectionPaths(relativePath: string): string[] {
  const segments = relativePath
    .split("/")
    .slice(0, -1)
    .filter((segment) => segment.length > 0);
  const directories: string[] = [];
  let prefix = "";
  for (const segment of segments) {
    prefix += `${segment}/`;
    directories.push(prefix);
  }
  return directories;
}

export type WebDavCollectionEnsurerOptions = Readonly<{
  sendMkcol(
    relativeDirectory: string,
    credentials: WebDavCredentials,
  ): Promise<WebDavResponse>;
  createStatusError(status: number, operation: string): Error;
}>;

export type WebDavCollectionEnsurer = Readonly<{
  ensureParentsFor(
    relativePath: string,
    credentials: WebDavCredentials,
  ): Promise<void>;
  recoverMissingParentFor(
    relativePath: string,
    credentials: WebDavCredentials,
  ): Promise<void>;
}>;

/**
 * Ensures recursive WebDAV parent collections exist using MKCOL with an
 * in-memory confirmed cache and in-flight deduplication for concurrent calls.
 */
export function createWebDavCollectionEnsurer(
  options: WebDavCollectionEnsurerOptions,
): WebDavCollectionEnsurer {
  const confirmed = new Set<string>();
  const inFlight = new Map<string, Promise<void>>();

  const ensureSingle = async (
    directory: string,
    credentials: WebDavCredentials,
  ): Promise<void> => {
    if (confirmed.has(directory)) return;
    const existing = inFlight.get(directory);
    if (existing !== undefined) {
      await existing;
      return;
    }

    const pending = (async () => {
      const response = await options.sendMkcol(directory, credentials);
      if (MKCOL_OK_STATUSES.has(response.status)) {
        confirmed.add(directory);
        return;
      }
      if (directory !== "" && (response.status === 409 || response.status === 404)) {
        confirmed.delete("");
        await ensureSingle("", credentials);
        const retry = await options.sendMkcol(directory, credentials);
        if (MKCOL_OK_STATUSES.has(retry.status)) {
          confirmed.add(directory);
          return;
        }
        throw options.createStatusError(
          retry.status,
          `collection creation ${directory}`,
        );
      }
      throw options.createStatusError(
        response.status,
        `collection creation ${directory || "/"}`,
      );
    })();

    inFlight.set(directory, pending);
    try {
      await pending;
    } finally {
      if (inFlight.get(directory) === pending) {
        inFlight.delete(directory);
      }
    }
  };

  return {
    async ensureParentsFor(relativePath, credentials) {
      for (const directory of parentCollectionPaths(relativePath)) {
        await ensureSingle(directory, credentials);
      }
    },
    async recoverMissingParentFor(relativePath, credentials) {
      confirmed.delete("");
      const directories = parentCollectionPaths(relativePath);
      for (const directory of directories) {
        confirmed.delete(directory);
      }
      await ensureSingle("", credentials);
      for (const directory of directories) {
        await ensureSingle(directory, credentials);
      }
    },
  };
}
