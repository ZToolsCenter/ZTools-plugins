import type { WebDavRequest, WebDavResponse } from "./sync";

const MAX_HTTP_RESPONSE_BYTES = 141 * 1_024 * 1_024;
const HTTP_TIMEOUT_MS = 30_000;

/**
 * Reads an HTTP response body while enforcing a hard byte ceiling before
 * buffering the entire payload in memory.
 */
export async function readLimitedResponseBody(
  response: Response,
  maximumBytes = MAX_HTTP_RESPONSE_BYTES,
): Promise<Uint8Array> {
  const declaredLength = Number(response.headers.get("content-length"));
  if (Number.isFinite(declaredLength) && declaredLength > maximumBytes) {
    await response.body?.cancel();
    throw new RangeError("WebDAV response exceeds the 141 MiB safety limit");
  }
  if (response.body === null) return new Uint8Array();

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maximumBytes) {
        await reader.cancel();
        throw new RangeError("WebDAV response exceeds the 141 MiB safety limit");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const body = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return body;
}

/**
 * Default fetch-backed WebDAV transport with redirect suppression, timeout,
 * and bounded response reading.
 */
export async function defaultWebDavTransport(
  request: WebDavRequest,
): Promise<WebDavResponse> {
  const response = await fetch(request.url, {
    method: request.method,
    headers: request.headers,
    ...(request.body === undefined ? {} : { body: Buffer.from(request.body) }),
    redirect: "manual",
    signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
  });
  const body = await readLimitedResponseBody(response);
  return {
    status: response.status,
    headers: response.headers,
    body,
  };
}

/**
 * Validates and normalizes a WebDAV vault base URL (HTTPS, no credentials,
 * no query/fragment, trailing slash).
 */
export function parseWebDavBaseUrl(value: string): URL {
  const url = new URL(value);
  if (url.protocol !== "https:") {
    throw new TypeError("PasteboardPro WebDAV sync requires HTTPS");
  }
  if (url.username.length > 0 || url.password.length > 0) {
    throw new TypeError("WebDAV URL cannot contain embedded credentials");
  }
  if (url.search.length > 0 || url.hash.length > 0) {
    throw new TypeError("WebDAV base URL cannot contain a query or fragment");
  }
  url.pathname = url.pathname.endsWith("/") ? url.pathname : `${url.pathname}/`;
  return url;
}

/** Validates that a relative WebDAV path stays strictly within the vault. */
export function validateWebDavRelativePath(path: string): void {
  if (
    path.length === 0 ||
    path.startsWith("/") ||
    path.includes("\\") ||
    path.includes("?") ||
    path.includes("#") ||
    path.split("/").some((segment) => segment === "." || segment === "..")
  ) {
    throw new TypeError("WebDAV object path must stay inside the configured vault");
  }
}
