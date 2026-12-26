import { open } from "node:fs/promises";
import type { CanonicalClipboardRecord } from "./clipboard-store";

export type ItemThumbnail = Readonly<{
  itemId: string;
  mediaType: "image/jpeg";
  dataBase64: string;
  originalWidth?: number | undefined;
  originalHeight?: number | undefined;
}>;

export type NativeImageLike = Readonly<{
  isEmpty(): boolean;
  getSize?(): { width: number; height: number };
  resize(options: Readonly<{ width?: number; height?: number; quality?: "good" | "better" | "best" }>): NativeImageLike;
  toJPEG(quality: number): Uint8Array;
  toBitmap?(): Uint8Array;
  toPNG?(): Uint8Array;
}>;

export type NativeImageApi = Readonly<{
  createThumbnailFromPath?(
    imagePath: string,
    size: Readonly<{ width: number; height: number }>,
  ): Promise<NativeImageLike>;
  createFromPath(imagePath: string): NativeImageLike;
  createFromBitmap?(
    buffer: Uint8Array,
    options: Readonly<{ width: number; height: number }>,
  ): NativeImageLike;
}>;

export type ThumbnailRecordStore = Readonly<{
  listRecords(): Promise<CanonicalClipboardRecord[]>;
  findRecordByItemId?(itemId: string): Promise<CanonicalClipboardRecord | undefined>;
}>;

const THUMBNAIL_WIDTH = 480;
const THUMBNAIL_HEIGHT = 240;
// 限制缩略图的最大单边像素（防止 20000px 极端全景长图在主进程/渲染进程耗尽显存）
const MAX_SCALED_DIMENSION = 1920;
const THUMBNAIL_QUALITY = 72;
const MAX_BATCH_SIZE = 24;
const MAX_CACHE_ENTRIES = 64;
const MAX_THUMBNAIL_BYTES = 1_024 * 1_024;
const GENERATION_CONCURRENCY = 2;
const MAX_HEADER_PROBE_BYTES = 64 * 1_024;
const MAX_IMAGE_DIMENSION = 100_000;
const ASPECT_DISAGREEMENT_TOLERANCE = 0.1;

type ImageDimensions = Readonly<{ width: number; height: number }>;

function validDimensions(width: number, height: number): ImageDimensions | undefined {
  if (
    Number.isInteger(width) &&
    Number.isInteger(height) &&
    width > 0 &&
    height > 0 &&
    width <= MAX_IMAGE_DIMENSION &&
    height <= MAX_IMAGE_DIMENSION
  ) {
    return { width, height };
  }
  return undefined;
}

function parsePngDimensions(buf: Buffer, len: number): ImageDimensions | undefined {
  if (
    len < 24 ||
    buf[0] !== 0x89 || buf[1] !== 0x50 || buf[2] !== 0x4e || buf[3] !== 0x47 ||
    buf[12] !== 0x49 || buf[13] !== 0x48 || buf[14] !== 0x44 || buf[15] !== 0x52
  ) return undefined;
  return validDimensions(buf.readUInt32BE(16), buf.readUInt32BE(20));
}

function parseWebpDimensions(buf: Buffer, len: number): ImageDimensions | undefined {
  if (
    len < 20 ||
    buf.toString("ascii", 0, 4) !== "RIFF" ||
    buf.toString("ascii", 8, 12) !== "WEBP"
  ) return undefined;
  const chunk = buf.toString("ascii", 12, 16);
  if (chunk === "VP8X") {
    if (len < 30) return undefined;
    const width = 1 + (buf[24]! | (buf[25]! << 8) | (buf[26]! << 16));
    const height = 1 + (buf[27]! | (buf[28]! << 8) | (buf[29]! << 16));
    return validDimensions(width, height);
  }
  if (chunk === "VP8 ") {
    if (len < 30 || buf[23] !== 0x9d || buf[24] !== 0x01 || buf[25] !== 0x2a) return undefined;
    return validDimensions(buf.readUInt16LE(26) & 0x3fff, buf.readUInt16LE(28) & 0x3fff);
  }
  if (chunk === "VP8L") {
    if (len < 25 || buf[20] !== 0x2f) return undefined;
    const bits = buf.readUInt32LE(21);
    return validDimensions((bits & 0x3fff) + 1, ((bits >> 14) & 0x3fff) + 1);
  }
  return undefined;
}

function parseExifOrientation(buf: Buffer, start: number, end: number): number | undefined {
  if (end - start < 14) return undefined;
  if (
    buf[start] !== 0x45 || buf[start + 1] !== 0x78 || buf[start + 2] !== 0x69 ||
    buf[start + 3] !== 0x66 || buf[start + 4] !== 0x00 || buf[start + 5] !== 0x00
  ) {
    return undefined;
  }
  const tiffStart = start + 6;
  const b0 = buf[tiffStart];
  const b1 = buf[tiffStart + 1];
  const littleEndian = b0 === 0x49 && b1 === 0x49;
  if (!littleEndian && !(b0 === 0x4d && b1 === 0x4d)) return undefined;
  const readU16 = (off: number) => (littleEndian ? buf.readUInt16LE(off) : buf.readUInt16BE(off));
  const readU32 = (off: number) => (littleEndian ? buf.readUInt32LE(off) : buf.readUInt32BE(off));
  if (readU16(tiffStart + 2) !== 42) return undefined;
  const ifdOffset = readU32(tiffStart + 4);
  if (ifdOffset < 8) return undefined;
  const ifdStart = tiffStart + ifdOffset;
  if (ifdStart + 2 > end) return undefined;
  const entryCount = readU16(ifdStart);
  for (let index = 0; index < entryCount; index += 1) {
    const entryOffset = ifdStart + 2 + index * 12;
    if (entryOffset + 12 > end) break;
    if (readU16(entryOffset) === 0x0112) {
      const type = readU16(entryOffset + 2);
      const count = readU32(entryOffset + 4);
      if (type !== 3 || count !== 1) return undefined;
      const orientation = readU16(entryOffset + 8);
      return orientation >= 1 && orientation <= 8 ? orientation : undefined;
    }
  }
  return undefined;
}

function parseJpegDimensions(buf: Buffer, len: number): ImageDimensions | undefined {
  if (len < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) return undefined;
  let offset = 2;
  let exifOrientation: number | undefined;
  while (offset < len) {
    while (offset < len && buf[offset] !== 0xff) offset += 1;
    while (offset < len && buf[offset] === 0xff) offset += 1;
    if (offset >= len) break;
    const marker = buf[offset]!;
    offset += 1;
    if (marker === 0x00) continue;
    if (marker === 0xd9 || marker === 0xda) break;
    if ((marker >= 0xd0 && marker <= 0xd8) || marker === 0x01) continue;
    if (offset + 2 > len) break;
    const segmentLength = buf.readUInt16BE(offset);
    if (segmentLength < 2) break;
    if (marker === 0xe1 && exifOrientation === undefined) {
      exifOrientation = parseExifOrientation(
        buf,
        offset + 2,
        Math.min(len, offset + segmentLength),
      );
    }
    const isSof =
      (marker >= 0xc0 && marker <= 0xc3) ||
      (marker >= 0xc5 && marker <= 0xc7) ||
      (marker >= 0xc9 && marker <= 0xcb) ||
      (marker >= 0xcd && marker <= 0xcf);
    if (isSof) {
      if (segmentLength < 7 || offset + 7 > len) return undefined;
      const rawHeight = buf.readUInt16BE(offset + 3);
      const rawWidth = buf.readUInt16BE(offset + 5);
      const swapsAxes = exifOrientation !== undefined && exifOrientation >= 5 && exifOrientation <= 8;
      return swapsAxes
        ? validDimensions(rawHeight, rawWidth)
        : validDimensions(rawWidth, rawHeight);
    }
    offset += segmentLength;
  }
  return undefined;
}

function aspectDiffers(left: ImageDimensions, right: ImageDimensions): boolean {
  const leftOrientation = Math.sign(left.width - left.height);
  const rightOrientation = Math.sign(right.width - right.height);
  if (leftOrientation !== rightOrientation) return true;
  const leftAspect = left.width / left.height;
  const rightAspect = right.width / right.height;
  return (
    Math.abs(leftAspect - rightAspect) / Math.max(leftAspect, rightAspect) >
    ASPECT_DISAGREEMENT_TOLERANCE
  );
}

async function readImageDimensionsFromFile(imagePath: string): Promise<ImageDimensions | undefined> {
  let handle: Awaited<ReturnType<typeof open>> | undefined;
  try {
    handle = await open(imagePath, "r");
    const buffer = Buffer.allocUnsafe(MAX_HEADER_PROBE_BYTES);
    const { bytesRead } = await handle.read(buffer, 0, MAX_HEADER_PROBE_BYTES, 0);
    return (
      parsePngDimensions(buffer, bytesRead) ??
      parseWebpDimensions(buffer, bytesRead) ??
      parseJpegDimensions(buffer, bytesRead)
    );
  } catch {
    return undefined;
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

function scaledThumbnailTarget(size: ImageDimensions): ImageDimensions {
  if (size.width > size.height) {
    let targetHeight = Math.min(size.height, THUMBNAIL_HEIGHT);
    let targetWidth = Math.max(1, Math.round(targetHeight * (size.width / size.height)));
    if (targetWidth > MAX_SCALED_DIMENSION) {
      targetHeight = Math.max(1, Math.round(targetHeight * (MAX_SCALED_DIMENSION / targetWidth)));
      targetWidth = MAX_SCALED_DIMENSION;
    }
    return { width: targetWidth, height: targetHeight };
  }
  let targetWidth = Math.min(size.width, THUMBNAIL_WIDTH);
  let targetHeight = Math.max(1, Math.round(targetWidth * (size.height / size.width)));
  if (targetHeight > MAX_SCALED_DIMENSION) {
    targetWidth = Math.max(1, Math.round(targetWidth * (MAX_SCALED_DIMENSION / targetHeight)));
    targetHeight = MAX_SCALED_DIMENSION;
  }
  return { width: targetWidth, height: targetHeight };
}

function uniqueItemIds(itemIds: readonly string[]): string[] {
  if (itemIds.length > MAX_BATCH_SIZE) {
    throw new RangeError(`Thumbnail batches are limited to ${MAX_BATCH_SIZE} items`);
  }
  const values: string[] = [];
  const seen = new Set<string>();
  for (const itemId of itemIds) {
    if (typeof itemId !== "string" || itemId.length === 0) {
      throw new TypeError("Thumbnail item ids must be non-empty strings");
    }
    if (!seen.has(itemId)) {
      seen.add(itemId);
      values.push(itemId);
    }
  }
  return values;
}

async function concurrentMap<T, R>(
  values: readonly T[],
  concurrency: number,
  mapper: (value: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(values.length);
  let cursor = 0;
  await Promise.all(
    Array.from({ length: Math.min(concurrency, values.length) }, async () => {
      while (cursor < values.length) {
        const index = cursor;
        cursor += 1;
        results[index] = await mapper(values[index]!);
      }
    }),
  );
  return results;
}

export class ThumbnailService {
  private readonly cache = new Map<string, Promise<ItemThumbnail | null>>();
  private recordIndex: Promise<ReadonlyMap<string, CanonicalClipboardRecord>> | undefined;

  constructor(
    private readonly store: ThumbnailRecordStore,
    private readonly nativeImage: NativeImageApi,
  ) {}

  async get(itemIds: readonly string[]): Promise<ItemThumbnail[]> {
    const requestedIds = uniqueItemIds(itemIds);
    if (requestedIds.length === 0) return [];

    const byId = this.store.findRecordByItemId === undefined ? await this.recordsById() : undefined;

    const values = await concurrentMap(
      requestedIds,
      GENERATION_CONCURRENCY,
      async (itemId) => {
        const record = byId === undefined ? await this.store.findRecordByItemId!(itemId) : byId.get(itemId);
        return record === undefined ? null : await this.cachedThumbnail(record);
      },
    );
    return values.flatMap((value) => (value === null ? [] : [value]));
  }

  invalidateRecordIndex(): void {
    this.recordIndex = undefined;
  }

  private recordsById(): Promise<ReadonlyMap<string, CanonicalClipboardRecord>> {
    this.recordIndex ??= this.store.listRecords()
      .then((records) => new Map(
        records.flatMap((record) =>
          record.item.kind === "image"
            ? [[record.item.id, record] as const]
            : [],
        ),
      ))
      .catch((error: unknown) => {
        this.recordIndex = undefined;
        throw error;
      });
    return this.recordIndex;
  }

  private cachedThumbnail(
    record: CanonicalClipboardRecord,
  ): Promise<ItemThumbnail | null> {
    const imagePath = record.origin.imagePath;
    if (imagePath === undefined) return Promise.resolve(null);
    const key = `${imagePath}\u0000${record.item.payload.revision}`;
    const cached = this.cache.get(key);
    if (cached !== undefined) {
      this.cache.delete(key);
      this.cache.set(key, cached);
      return cached;
    }

    const generated = this.generate(record).catch(() => null);
    this.cache.set(key, generated);
    while (this.cache.size > MAX_CACHE_ENTRIES) {
      const oldest = this.cache.keys().next().value as string | undefined;
      if (oldest === undefined) break;
      this.cache.delete(oldest);
    }
    return generated;
  }

  private async generate(
    record: CanonicalClipboardRecord,
  ): Promise<ItemThumbnail | null> {
    const imagePath = record.origin.imagePath;
    if (imagePath === undefined) return null;

    let image: NativeImageLike | undefined;
    let targetWidth = THUMBNAIL_WIDTH;
    let targetHeight = THUMBNAIL_HEIGHT;
    let originalWidth: number | undefined;
    let originalHeight: number | undefined;

    if (this.nativeImage.createThumbnailFromPath !== undefined) {
      const headerSize = await readImageDimensionsFromFile(imagePath);
      if (headerSize !== undefined) {
        originalWidth = headerSize.width;
        originalHeight = headerSize.height;
        const target = scaledThumbnailTarget(headerSize);
        targetWidth = target.width;
        targetHeight = target.height;
      }
      try {
        image = await this.nativeImage.createThumbnailFromPath(imagePath, {
          width: targetWidth,
          height: targetHeight,
        });
      } catch {
        image = undefined;
      }
      if (image !== undefined && !image.isEmpty() && typeof image.getSize === "function") {
        const thumbSize = image.getSize();
        const validThumb = validDimensions(thumbSize.width, thumbSize.height);
        if (
          validThumb !== undefined &&
          (headerSize === undefined || aspectDiffers(headerSize, validThumb))
        ) {
          const target = scaledThumbnailTarget(validThumb);
          targetWidth = target.width;
          targetHeight = target.height;
          if (
            headerSize !== undefined &&
            !aspectDiffers({ width: headerSize.height, height: headerSize.width }, validThumb)
          ) {
            originalWidth = headerSize.height;
            originalHeight = headerSize.width;
          }
        }
      }
    }

    if (image === undefined || image.isEmpty()) {
      const directImage = this.nativeImage.createFromPath(imagePath);
      if (directImage.isEmpty()) return null;
      if (typeof directImage.getSize === "function") {
        const size = directImage.getSize();
        const valid = validDimensions(size.width, size.height);
        if (valid !== undefined) {
          originalWidth = valid.width;
          originalHeight = valid.height;
          const target = scaledThumbnailTarget(valid);
          targetWidth = target.width;
          targetHeight = target.height;
        }
      }
      image = directImage;
    }
    if (image.isEmpty()) return null;

    image = image.resize({
      width: targetWidth,
      height: targetHeight,
      quality: "good",
    });
    if (image.isEmpty()) return null;

    const bytes = image.toJPEG(THUMBNAIL_QUALITY);
    if (bytes.byteLength === 0 || bytes.byteLength > MAX_THUMBNAIL_BYTES) {
      return null;
    }
    return {
      itemId: record.item.id,
      mediaType: "image/jpeg",
      dataBase64: Buffer.from(bytes).toString("base64"),
      originalWidth,
      originalHeight,
    };
  }
}
