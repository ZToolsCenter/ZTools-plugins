/**
 * Node-free helpers for validating and matching versioned Keychain credential
 * account identifiers so browser renderer modules importing sync-store never
 * pull in Node built-ins.
 */

export const CREDENTIAL_VERSION_SUFFIX = /^:v([1-9]\d*)(?:-[0-9a-f]{8,16})?$/u;

/**
 * Trims and validates a credential account identifier against empty, overly
 * long, or NUL-containing values.
 * @example validateCredentialAccount("webdav:v1-a1b2c3d4")
 */
export function validateCredentialAccount(account: string): string {
  const normalized = account.trim();
  if (
    normalized.length === 0 ||
    normalized.length > 128 ||
    normalized.includes("\0")
  ) {
    throw new TypeError("Keychain account must be a non-empty safe identifier");
  }
  return normalized;
}

/**
 * Returns true if an account matches the logical base account or a versioned
 * descendant generated for atomic credential rotation.
 * @example isCredentialAccountForBase("webdav:v1-a1b2c3d4", "webdav")
 */
export function isCredentialAccountForBase(
  account: string,
  baseAccount: string,
): boolean {
  if (account === baseAccount) return true;
  if (!account.startsWith(`${baseAccount}:v`) || account.length > 128) {
    return false;
  }
  return CREDENTIAL_VERSION_SUFFIX.test(account.slice(baseAccount.length));
}

/**
 * Extracts the numeric version from a versioned credential account, returning
 * 0 for unversioned or non-matching identifiers.
 * @example parseCredentialAccountVersion("webdav:v3-a1b2c3d4", "webdav")
 */
export function parseCredentialAccountVersion(
  account: string | undefined,
  baseAccount: string,
): number {
  if (account === undefined || !account.startsWith(`${baseAccount}:v`)) {
    return 0;
  }
  const match = CREDENTIAL_VERSION_SUFFIX.exec(
    account.slice(baseAccount.length),
  );
  return match === null ? 0 : Number(match[1]);
}

/** Normalized WebDAV server and username target bound to a stored credential. */
export type SyncCredentialTarget = Readonly<{
  baseUrl: string;
  username: string;
}>;

/**
 * Normalizes a credential-free HTTPS WebDAV base URL for canonical equality
 * comparisons, returning `""` for empty strings and `undefined` for invalid URLs.
 * @example normalizeSyncBaseUrl("https://DAV.EXAMPLE.COM/v1")
 */
export function normalizeSyncBaseUrl(value: string): string | undefined {
  const trimmed = value.trim();
  if (trimmed.length === 0) return "";
  try {
    const url = new URL(trimmed);
    if (
      url.protocol !== "https:" ||
      url.username.length > 0 ||
      url.password.length > 0 ||
      url.search.length > 0 ||
      url.hash.length > 0
    ) {
      return undefined;
    }
    url.pathname = url.pathname.endsWith("/") ? url.pathname : `${url.pathname}/`;
    return url.toString();
  } catch {
    return undefined;
  }
}

/**
 * Validates a persisted or candidate WebDAV base URL consistently across read
 * and write paths regardless of whether sync is currently enabled.
 * @example isValidSyncBaseUrl("https://dav.example.com/v1/", false)
 */
export function isValidSyncBaseUrl(value: string, enabled: boolean): boolean {
  if (value.length === 0) return !enabled;
  if (value !== value.trim()) return false;
  return normalizeSyncBaseUrl(value) !== undefined;
}

/**
 * Builds a normalized credential target when both base URL and username are
 * non-empty and valid.
 * @example syncCredentialTargetFor("https://dav.example.com/v1", "alice")
 */
export function syncCredentialTargetFor(
  baseUrl: string,
  username: string,
): SyncCredentialTarget | undefined {
  const normalizedUrl = normalizeSyncBaseUrl(baseUrl);
  const trimmedUser = username.trim();
  if (
    normalizedUrl === undefined ||
    normalizedUrl.length === 0 ||
    trimmedUser.length === 0
  ) {
    return undefined;
  }
  return { baseUrl: normalizedUrl, username: trimmedUser };
}
