import { AsyncLocalStorage } from "node:async_hooks";

type DatabaseCommitToken = {
  active: boolean;
};

const commitQueues = new WeakMap<object, Promise<void>>();
const writeGenerations = new WeakMap<object, number>();
const heldDatabases = new AsyncLocalStorage<ReadonlyMap<object, DatabaseCommitToken>>();

/**
 * Return the monotonic local write generation observed for `database`.
 *
 * @example
 * const version = getDatabaseWriteGeneration(database);
 */
export function getDatabaseWriteGeneration(database: object | undefined): number {
  if (database === undefined) return 0;
  return writeGenerations.get(database) ?? 0;
}

/**
 * Increment the monotonic local write generation for `database`.
 *
 * @example
 * bumpDatabaseWriteGeneration(database);
 */
export function bumpDatabaseWriteGeneration(database: object | undefined): void {
  if (database === undefined) return;
  writeGenerations.set(database, (writeGenerations.get(database) ?? 0) + 1);
}

/**
 * Serialize local commit operations targeting the same ZTools database instance.
 * Re-entrant only while the originating lock token remains active, so detached
 * or leaked background async chains can never bypass the lock after commit exit.
 *
 * @example
 * await runDatabaseCommit(database, async () => {
 *   await store.put(record);
 * });
 */
export async function runDatabaseCommit<T>(
  database: object | undefined,
  action: () => Promise<T>,
): Promise<T> {
  if (database === undefined) {
    return await action();
  }
  const activeTokens = heldDatabases.getStore();
  if (activeTokens?.get(database)?.active === true) {
    try {
      return await action();
    } finally {
      bumpDatabaseWriteGeneration(database);
    }
  }

  const previous = commitQueues.get(database) ?? Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>((resolve) => {
    release = resolve;
  });
  const tail = previous.then(() => current);
  commitQueues.set(database, tail);

  await previous;
  const nextHeld = new Map<object, DatabaseCommitToken>();
  if (activeTokens !== undefined) {
    for (const [heldDatabase, heldToken] of activeTokens) {
      if (heldToken.active) {
        nextHeld.set(heldDatabase, heldToken);
      }
    }
  }
  const token: DatabaseCommitToken = { active: true };
  nextHeld.set(database, token);
  try {
    return await heldDatabases.run(nextHeld, action);
  } finally {
    token.active = false;
    bumpDatabaseWriteGeneration(database);
    release();
    if (commitQueues.get(database) === tail) {
      commitQueues.delete(database);
    }
  }
}

/**
 * Run a detached side effect (such as scheduling an asynchronous background
 * sync pass or metadata fetch) outside any currently held database commit lock
 * so it acquires its own lock when its commit phase executes.
 *
 * @example
 * detachDatabaseCommitLock(() => {
 *   void scheduleVaultSync();
 * });
 */
export function detachDatabaseCommitLock<T>(action: () => T): T {
  return heldDatabases.exit(action);
}
