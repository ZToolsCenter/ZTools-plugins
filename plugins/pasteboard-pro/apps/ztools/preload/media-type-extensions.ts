import path from "node:path";

const MEDIA_TYPE_TO_EXTENSION: Readonly<Record<string, string>> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
  "image/heic": "heic",
  "image/heif": "heif",
  "image/tiff": "tiff",
  "image/bmp": "bmp",
  "application/pdf": "pdf",
  "text/rtf": "rtf",
  "text/rtfd": "rtfd",
};

const IMAGE_EXTENSION_TO_MEDIA_TYPE: Readonly<Record<string, string>> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".heic": "image/heic",
  ".heif": "image/heif",
  ".tif": "image/tiff",
  ".tiff": "image/tiff",
  ".bmp": "image/bmp",
};

/** Image file extensions accepted for host normalization and OCR. */
export const SUPPORTED_IMAGE_EXTENSIONS: ReadonlySet<string> = new Set(
  Object.keys(IMAGE_EXTENSION_TO_MEDIA_TYPE),
);

/** Content-addressed managed blob filename pattern (including legacy `.bin`). */
export const MANAGED_BLOB_FILE_PATTERN =
  /^([0-9a-f]{64})\.(png|jpg|jpeg|gif|webp|heic|heif|tif|tiff|bmp|pdf|rtf|rtfd|bin)$/u;

const LEGACY_MANAGED_BIN_PATTERN = /^([0-9a-f]{64})\.bin$/u;

/**
 * Map a MIME media type to its canonical managed blob file extension.
 *
 * @example
 * blobExtensionForMediaType("image/heic") // "heic"
 */
export function blobExtensionForMediaType(mediaType: string): string {
  const normalized = mediaType.split(";")[0]?.trim().toLowerCase() ?? "";
  return MEDIA_TYPE_TO_EXTENSION[normalized] ?? "bin";
}

/**
 * Infer a canonical image MIME type from a file path's extension.
 *
 * @example
 * inferImageMediaTypeFromPath("/tmp/photo.heif") // "image/heif"
 */
export function inferImageMediaTypeFromPath(filePath: string): string {
  const extension = path.extname(filePath).toLowerCase();
  return IMAGE_EXTENSION_TO_MEDIA_TYPE[extension] ?? "image/png";
}

/**
 * Check whether an absolute path matches the legacy content-addressed `<xx>/<sha256>.bin` layout.
 *
 * @example
 * isLegacyManagedBinBlobPath("/blobs/ab/" + "ab".repeat(32) + ".bin") // true
 */
export function isLegacyManagedBinBlobPath(filePath: string): boolean {
  const match = LEGACY_MANAGED_BIN_PATTERN.exec(path.basename(filePath));
  if (match === null) {
    return false;
  }
  const digest = match[1];
  return digest !== undefined && path.basename(path.dirname(filePath)) === digest.slice(0, 2);
}

/**
 * Check whether a file path is an allowed image extension or legacy managed `.bin` blob for OCR.
 *
 * @example
 * isSupportedOcrImagePath("/tmp/photo.gif") // true
 */
export function isSupportedOcrImagePath(filePath: string): boolean {
  return (
    SUPPORTED_IMAGE_EXTENSIONS.has(path.extname(filePath).toLowerCase()) ||
    isLegacyManagedBinBlobPath(filePath)
  );
}
