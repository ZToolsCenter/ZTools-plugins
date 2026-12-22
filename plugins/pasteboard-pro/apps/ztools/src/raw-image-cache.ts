import type { ImageEditState } from "./theme-image-edit";

/** Raw theme background image cached alongside the saved background fingerprint it produced. */
export type CachedThemeImage = Readonly<{
  rawImageDataUrl: string;
  editState?: ImageEditState | undefined;
  backgroundFingerprint: string;
  savedAt: number;
}>;

const DB_NAME = "pasteboard-pro-local-cache";
const STORE_NAME = "theme-assets";
const LEGACY_RAW_KEY = "raw-background-image";
const FINGERPRINT_KEY_PREFIX = "raw-background-image:";
const MAX_CACHED_RAW_IMAGES = 3;

/**
 * Compute a deterministic fingerprint for a saved background image data URL.
 *
 * @example
 * backgroundImageFingerprint("data:image/png;base64,AAA")
 */
export function backgroundImageFingerprint(imageDataUrl: string): string {
  let primary = 0xcbf29ce484222325n;
  let secondary = 0x84222325cbf29ce4n;
  for (let index = 0; index < imageDataUrl.length; index += 1) {
    const code = BigInt(imageDataUrl.charCodeAt(index));
    primary = BigInt.asUintN(64, (primary ^ code) * 0x100000001b3n);
    secondary = BigInt.asUintN(
      64,
      (secondary ^ (code + BigInt(index & 0xff))) * 0x100000001b3n,
    );
  }
  return `bg:${imageDataUrl.length}:${primary.toString(16).padStart(16, "0")}${secondary.toString(16).padStart(16, "0")}`;
}

function entryKey(fingerprint: string): string {
  return `${FINGERPRINT_KEY_PREFIX}${fingerprint}`;
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") {
      reject(new Error("IndexedDB not available"));
      return;
    }
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(STORE_NAME)) {
        request.result.createObjectStore(STORE_NAME);
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function awaitRequest<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function awaitTransaction(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error ?? new Error("IndexedDB transaction aborted"));
  });
}

function isCachedThemeImage(value: unknown): value is CachedThemeImage {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.rawImageDataUrl === "string" &&
    candidate.rawImageDataUrl.length > 0 &&
    typeof candidate.backgroundFingerprint === "string" &&
    candidate.backgroundFingerprint.length > 0
  );
}

async function pruneOldEntries(store: IDBObjectStore): Promise<void> {
  if (typeof store.getAllKeys !== "function") {
    return;
  }
  const keys = await awaitRequest(store.getAllKeys());
  const entries: Array<Readonly<{ key: IDBValidKey; savedAt: number }>> = [];
  for (const key of keys) {
    if (typeof key !== "string" || !key.startsWith(FINGERPRINT_KEY_PREFIX)) {
      continue;
    }
    const record = await awaitRequest(store.get(key));
    const savedAt = isCachedThemeImage(record) && Number.isFinite(record.savedAt)
      ? record.savedAt
      : 0;
    entries.push({ key, savedAt });
  }
  if (entries.length <= MAX_CACHED_RAW_IMAGES) {
    return;
  }
  entries.sort((left, right) => right.savedAt - left.savedAt);
  for (const stale of entries.slice(MAX_CACHED_RAW_IMAGES)) {
    store.delete(stale.key);
  }
}

/**
 * Cache a raw background image bound to the fingerprint of the saved background data URL.
 *
 * @example
 * await saveRawBackgroundImage(rawDataUrl, editState, croppedDataUrl);
 */
export async function saveRawBackgroundImage(
  rawImageDataUrl: string,
  editState: ImageEditState | undefined,
  savedBackgroundDataUrl: string,
): Promise<void> {
  if (rawImageDataUrl.length === 0 || savedBackgroundDataUrl.length === 0) {
    return;
  }
  let db: IDBDatabase | undefined;
  try {
    const fingerprint = backgroundImageFingerprint(savedBackgroundDataUrl);
    db = await openDb();
    const tx = db.transaction(STORE_NAME, "readwrite");
    const store = tx.objectStore(STORE_NAME);
    const done = awaitTransaction(tx);
    const record: CachedThemeImage = {
      rawImageDataUrl,
      editState,
      backgroundFingerprint: fingerprint,
      savedAt: Date.now(),
    };
    store.delete(LEGACY_RAW_KEY);
    store.put(record, entryKey(fingerprint));
    await pruneOldEntries(store);
    await done;
  } catch (err) {
    console.warn("Could not cache raw background image", err);
  } finally {
    db?.close();
  }
}

/**
 * Look up the cached raw background image matching `expectedBackgroundDataUrl`'s fingerprint.
 *
 * @example
 * const cached = await getRawBackgroundImage(currentBackgroundDataUrl);
 */
export async function getRawBackgroundImage(
  expectedBackgroundDataUrl: string,
): Promise<CachedThemeImage | undefined> {
  if (expectedBackgroundDataUrl.length === 0) {
    return undefined;
  }
  let db: IDBDatabase | undefined;
  try {
    const expectedFingerprint = backgroundImageFingerprint(expectedBackgroundDataUrl);
    db = await openDb();
    const tx = db.transaction(STORE_NAME, "readonly");
    const val = await awaitRequest(tx.objectStore(STORE_NAME).get(entryKey(expectedFingerprint)));
    if (!isCachedThemeImage(val) || val.backgroundFingerprint !== expectedFingerprint) {
      return undefined;
    }
    return val;
  } catch {
    return undefined;
  } finally {
    db?.close();
  }
}

/**
 * Remove cached raw background image entry (for one background or all cached entries).
 *
 * @example
 * await clearRawBackgroundImage(removedBackgroundDataUrl);
 */
export async function clearRawBackgroundImage(
  expectedBackgroundDataUrl?: string | undefined,
): Promise<void> {
  let db: IDBDatabase | undefined;
  try {
    db = await openDb();
    const tx = db.transaction(STORE_NAME, "readwrite");
    const store = tx.objectStore(STORE_NAME);
    const done = awaitTransaction(tx);
    if (expectedBackgroundDataUrl !== undefined && expectedBackgroundDataUrl.length > 0) {
      store.delete(entryKey(backgroundImageFingerprint(expectedBackgroundDataUrl)));
      store.delete(LEGACY_RAW_KEY);
    } else if (typeof store.clear === "function") {
      store.clear();
    } else {
      store.delete(LEGACY_RAW_KEY);
    }
    await done;
  } catch {
    // Cache cleanup is best-effort.
  } finally {
    db?.close();
  }
}
