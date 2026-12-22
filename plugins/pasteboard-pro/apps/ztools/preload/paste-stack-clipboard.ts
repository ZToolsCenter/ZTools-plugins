import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

import type { CanonicalClipboardRecord } from "./clipboard-store";
import { toPasteStackError } from "./paste-stack-monitor-protocol";
import type { NativeImageApi, NativeImageLike } from "./thumbnail";

/** Minimal Electron clipboard write surface required by PasteStackRuntime. */
export type ClipboardWriter = Readonly<{
  write(data: Readonly<{ text?: string; html?: string }>): void;
  writeText(text: string): void;
  writeImage(image: NativeImageLike): void;
  writeBuffer(format: string, buffer: Uint8Array): void;
}>;

/** Pre-encoded native file clipboard payload cached outside the key-tap callback. */
export type CachedFileClipboardPayload = Readonly<{
  format: string;
  buffer: Uint8Array;
  platform: NodeJS.Platform;
}>;

/** Normalized clipboard payload prepared for a queued PasteStack item. */
export type PreparedStackItem =
  | Readonly<{ type: "text"; text: string }>
  | Readonly<{ type: "html"; text: string; html: string }>
  | Readonly<{ type: "image"; imagePath: string; cachedImage?: NativeImageLike }>
  | Readonly<{
      type: "files";
      filePaths: string[];
      cachedBuffer?: CachedFileClipboardPayload;
    }>;

/** Queued item paired with a content-identity key that changes on edits or image rotation. */
export type PreparedStackEntry = Readonly<{
  item: PreparedStackItem;
  contentKey: string;
}>;

/** Result of checking whether the current head item can be written to the clipboard. */
export type HeadWritabilityResult =
  | Readonly<{ writable: true }>
  | Readonly<{ writable: false; error: Error }>;

type NativeImageWithBuffer = NativeImageApi & Readonly<{
  createFromBuffer?(buffer: Buffer): NativeImageLike;
}>;

type CachedHeadEntry =
  | Readonly<{
      contentKey: string;
      status: "ready";
      image?: NativeImageLike;
      fileBuffer?: CachedFileClipboardPayload;
    }>
  | Readonly<{
      contentKey: string;
      status: "unwritable";
      error: Error;
    }>;

const UNWRITABLE_IMAGE_MESSAGE = "队列中的图片文件不存在或无法解码，已跳过队列拦截";
const UNWRITABLE_FILES_MESSAGE = "队列中的文件项在当前平台无法写入剪贴板";

function hashContent(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

/** Build a stable content identity key for a queued item so edits/rotations bust head cache.
 * @example const key = preparedStackItemContentKey("img-1", item, record.item.payload.revision)
 */
export function preparedStackItemContentKey(
  itemId: string,
  item: PreparedStackItem,
  payloadRevision?: string,
): string {
  const revision = payloadRevision ?? "";
  if (item.type === "image") {
    return JSON.stringify(["image", itemId, revision, item.imagePath]);
  }
  if (item.type === "files") {
    return JSON.stringify(["files", itemId, revision, item.filePaths]);
  }
  if (item.type === "html") {
    return JSON.stringify([
      "html",
      itemId,
      revision,
      hashContent(item.text),
      hashContent(item.html),
    ]);
  }
  return JSON.stringify(["text", itemId, revision, hashContent(item.text)]);
}

/** Extract a writable PasteStack payload from a canonical clipboard record.
 * @example const prepared = prepareStackItem(record)
 */
export function prepareStackItem(
  record: CanonicalClipboardRecord,
): PreparedStackItem | null {
  const filePaths = record.item.payload.filePaths?.filter((value) => value.length > 0);
  if (filePaths !== undefined && filePaths.length > 0) {
    return { type: "files", filePaths: [...filePaths] };
  }
  const imagePath = record.origin.imagePath;
  if (record.item.kind === "image" && imagePath !== undefined) {
    return { type: "image", imagePath };
  }
  const text = record.item.payload.text ?? record.item.ocrText ?? "";
  const html = record.item.payload.html;
  if (html !== undefined) return { type: "html", text, html };
  if (text.length > 0) return { type: "text", text };
  return null;
}

/** Prepare a PasteStack payload together with its full content identity key.
 * @example const entry = prepareStackEntry(record)
 */
export function prepareStackEntry(
  record: CanonicalClipboardRecord,
): PreparedStackEntry | null {
  const item = prepareStackItem(record);
  if (item === null) return null;
  return {
    item,
    contentKey: preparedStackItemContentKey(record.item.id, item, record.item.payload.revision),
  };
}

function escapeXml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function fileListPropertyList(filePaths: readonly string[]): Uint8Array {
  const values = filePaths.map((filePath) => `<string>${escapeXml(filePath)}</string>`).join("");
  return Buffer.from(
    `<?xml version="1.0" encoding="UTF-8"?>` +
      `<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" ` +
      `"http://www.apple.com/DTDs/PropertyList-1.0.dtd">` +
      `<plist version="1.0"><array>${values}</array></plist>`,
    "utf8",
  );
}

function windowsFileDropBuffer(filePaths: readonly string[]): Uint8Array {
  const names = Buffer.from(`${filePaths.join("\0")}\0\0`, "utf16le");
  const header = Buffer.alloc(20);
  header.writeUInt32LE(20, 0);
  header.writeUInt32LE(1, 16);
  return Buffer.concat([header, names]);
}

function linuxFileUriList(filePaths: readonly string[]): Uint8Array {
  return Buffer.from(
    `${filePaths.map((filePath) => pathToFileURL(filePath).href).join("\r\n")}\r\n`,
    "utf8",
  );
}

/** Build the platform-specific clipboard buffer for a list of local file paths.
 * @example const data = buildFileClipboardData(["/tmp/a.txt"], "darwin")
 */
export function buildFileClipboardData(
  filePaths: readonly string[],
  platform: NodeJS.Platform,
): CachedFileClipboardPayload {
  if (platform === "darwin") {
    return {
      format: "NSFilenamesPboardType",
      buffer: fileListPropertyList(filePaths),
      platform,
    };
  }
  if (platform === "win32") {
    return {
      format: "FileNameW",
      buffer: windowsFileDropBuffer(filePaths),
      platform,
    };
  }
  if (platform === "linux") {
    return {
      format: "text/uri-list",
      buffer: linuxFileUriList(filePaths),
      platform,
    };
  }
  throw new Error("当前平台不支持文件粘贴");
}

/** Write a prepared PasteStack item to the system clipboard unless aborted before writing.
 * @example writePreparedStackItem(item, clipboard, nativeImage, "darwin", () => !expired)
 */
export function writePreparedStackItem(
  item: PreparedStackItem,
  clipboard: ClipboardWriter,
  nativeImage: NativeImageApi,
  platform: NodeJS.Platform = process.platform,
  shouldWrite?: () => boolean,
): boolean {
  if (item.type === "text") {
    if (shouldWrite?.() === false) return false;
    clipboard.writeText(item.text);
    return true;
  }
  if (item.type === "html") {
    if (shouldWrite?.() === false) return false;
    clipboard.write({ text: item.text, html: item.html });
    return true;
  }
  if (item.type === "files") {
    const data =
      item.cachedBuffer !== undefined && item.cachedBuffer.platform === platform
        ? item.cachedBuffer
        : buildFileClipboardData(item.filePaths, platform);
    if (shouldWrite?.() === false) return false;
    clipboard.writeBuffer(data.format, data.buffer);
    return true;
  }
  const image =
    item.cachedImage !== undefined && !item.cachedImage.isEmpty()
      ? item.cachedImage
      : nativeImage.createFromPath(item.imagePath);
  if (image === undefined || image.isEmpty()) return false;
  if (shouldWrite?.() === false) return false;
  clipboard.writeImage(image);
  return true;
}

/** Single-entry async prewarm & writability cache for heavy head payloads (images and file lists). */
export class PasteStackHeadCache {
  private readonly nativeImage: NativeImageApi;
  private readonly platform: NodeJS.Platform;
  private readonly readFileAsync: (filePath: string) => Promise<Buffer>;
  private cached: CachedHeadEntry | undefined;
  private inFlightKey: string | undefined;
  private token = 0;
  private disposed = false;

  constructor(options: Readonly<{
    nativeImage: NativeImageApi;
    platform: NodeJS.Platform;
    readFile?: (filePath: string) => Promise<Buffer>;
  }>) {
    this.nativeImage = options.nativeImage;
    this.platform = options.platform;
    this.readFileAsync = options.readFile ?? readFile;
  }

  /** Asynchronously decode or encode the current head item outside the key-tap callback.
   * @example cache.prewarm(contentKey, entry.item, () => runtime.headContentKey())
   */
  prewarm(
    contentKey: string | undefined,
    item: PreparedStackItem | undefined,
    currentHeadKey: () => string | undefined,
  ): void {
    if (contentKey === undefined || item === undefined) {
      this.clear();
      return;
    }
    if (this.cached?.contentKey === contentKey && this.cached.status === "ready") {
      return;
    }
    if (this.inFlightKey === contentKey) {
      return;
    }
    this.token += 1;
    this.cached = undefined;
    this.inFlightKey = undefined;
    if (item.type !== "image" && item.type !== "files") return;
    const myToken = this.token;
    this.inFlightKey = contentKey;
    void this.loadHead(contentKey, item, myToken, currentHeadKey);
  }

  /** Verify whether the head item is writable before swallowing Cmd+V.
   * @example const status = cache.checkWritability(entry.contentKey, entry.item)
   */
  checkWritability(contentKey: string, item: PreparedStackItem): HeadWritabilityResult {
    if (item.type === "text" || item.type === "html") {
      return { writable: true };
    }
    if (this.cached?.contentKey === contentKey) {
      return this.cached.status === "ready"
        ? { writable: true }
        : { writable: false, error: this.cached.error };
    }
    this.token += 1;
    this.inFlightKey = undefined;
    if (item.type === "files") {
      try {
        const fileBuffer = buildFileClipboardData(item.filePaths, this.platform);
        this.cached = { contentKey, status: "ready", fileBuffer };
        return { writable: true };
      } catch (error) {
        const unwritableError = toPasteStackError(error, UNWRITABLE_FILES_MESSAGE);
        this.cached = { contentKey, status: "unwritable", error: unwritableError };
        return { writable: false, error: unwritableError };
      }
    }
    try {
      const image = this.nativeImage.createFromPath(item.imagePath);
      if (image !== undefined && !image.isEmpty()) {
        this.cached = { contentKey, status: "ready", image };
        return { writable: true };
      }
      const unwritableError = new Error(UNWRITABLE_IMAGE_MESSAGE);
      this.cached = { contentKey, status: "unwritable", error: unwritableError };
      return { writable: false, error: unwritableError };
    } catch (error) {
      const unwritableError = toPasteStackError(error, UNWRITABLE_IMAGE_MESSAGE);
      this.cached = { contentKey, status: "unwritable", error: unwritableError };
      return { writable: false, error: unwritableError };
    }
  }

  /** Attach cached image or file buffer to `item` when the head entry matches `contentKey`.
   * @example const enriched = cache.attach(entry.contentKey, entry.item)
   */
  attach(contentKey: string, item: PreparedStackItem): PreparedStackItem {
    if (this.cached?.contentKey !== contentKey || this.cached.status !== "ready") {
      return item;
    }
    if (item.type === "image" && this.cached.image !== undefined) {
      return { ...item, cachedImage: this.cached.image };
    }
    if (item.type === "files" && this.cached.fileBuffer !== undefined) {
      return { ...item, cachedBuffer: this.cached.fileBuffer };
    }
    return item;
  }

  evict(contentKey: string): void {
    if (this.cached?.contentKey === contentKey) {
      this.cached = undefined;
    }
    if (this.inFlightKey === contentKey) {
      this.token += 1;
      this.inFlightKey = undefined;
    }
  }

  clear(): void {
    this.token += 1;
    this.cached = undefined;
    this.inFlightKey = undefined;
  }

  dispose(): void {
    this.disposed = true;
    this.clear();
  }

  private async loadHead(
    contentKey: string,
    item: Extract<PreparedStackItem, Readonly<{ type: "image" | "files" }>>,
    myToken: number,
    currentHeadKey: () => string | undefined,
  ): Promise<void> {
    await Promise.resolve();
    const isCurrent = () =>
      !this.disposed && myToken === this.token && currentHeadKey() === contentKey;
    if (!isCurrent()) return;

    try {
      if (item.type === "files") {
        try {
          const fileBuffer = buildFileClipboardData(item.filePaths, this.platform);
          if (isCurrent()) {
            this.cached = { contentKey, status: "ready", fileBuffer };
          }
        } catch (error) {
          if (isCurrent()) {
            this.cached = {
              contentKey,
              status: "unwritable",
              error: toPasteStackError(error, UNWRITABLE_FILES_MESSAGE),
            };
          }
        }
        return;
      }

      let image: NativeImageLike | undefined;
      let failureCause: unknown;
      const bufferApi = this.nativeImage as NativeImageWithBuffer;
      if (typeof bufferApi.createFromBuffer === "function") {
        try {
          const bytes = await this.readFileAsync(item.imagePath);
          if (!isCurrent()) return;
          image = bufferApi.createFromBuffer(bytes);
        } catch (error) {
          failureCause = error;
        }
      }
      if (image === undefined || image.isEmpty()) {
        if (!isCurrent()) return;
        try {
          image = this.nativeImage.createFromPath(item.imagePath);
        } catch (error) {
          failureCause = error;
          image = undefined;
        }
      }
      if (!isCurrent()) return;
      if (image !== undefined && !image.isEmpty()) {
        this.cached = { contentKey, status: "ready", image };
      } else {
        this.cached = {
          contentKey,
          status: "unwritable",
          error:
            failureCause instanceof Error
              ? new Error(`${UNWRITABLE_IMAGE_MESSAGE}：${failureCause.message}`, {
                  cause: failureCause,
                })
              : new Error(UNWRITABLE_IMAGE_MESSAGE),
        };
      }
    } finally {
      if (this.inFlightKey === contentKey && myToken === this.token) {
        this.inFlightKey = undefined;
      }
    }
  }
}
