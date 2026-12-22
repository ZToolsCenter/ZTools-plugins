import { mkdir, mkdtemp, readFile, rm, symlink, utimes, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { migratePasteboardProPluginData } from "../preload/plugin-data-migration";
import { ThumbnailService } from "../preload/thumbnail";
import { normalizeHostClipboardItem } from "../preload/clipboard-store";
import { UrlMetadataScheduler } from "../preload/url-metadata-scheduler";
import * as urlService from "../preload/url-metadata-service";
import { defaultWindowPreferences } from "../preload/window-preferences";
import { consumeRecordChange, markRecordChanged, takeRecordChanges } from "../preload/record-index";

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const baseDir = process.platform === "darwin" ? "/private/tmp" : os.tmpdir();
  const dir = await mkdtemp(path.join(baseDir, "pasteboard-media-mig-"));
  tempDirs.push(dir);
  return dir;
}

function buildExifJpeg(
  rawWidth: number,
  rawHeight: number,
  orientation: number,
  littleEndian: boolean,
  options?: { prependByteStuffed?: boolean },
): Buffer {
  const tiff = Buffer.alloc(26);
  tiff.write(littleEndian ? "II" : "MM", 0, "ascii");
  if (littleEndian) {
    tiff.writeUInt16LE(42, 2);
    tiff.writeUInt32LE(8, 4);
    tiff.writeUInt16LE(1, 8);
    tiff.writeUInt16LE(0x0112, 10);
    tiff.writeUInt16LE(3, 12);
    tiff.writeUInt32LE(1, 14);
    tiff.writeUInt16LE(orientation, 18);
  } else {
    tiff.writeUInt16BE(42, 2);
    tiff.writeUInt32BE(8, 4);
    tiff.writeUInt16BE(1, 8);
    tiff.writeUInt16BE(0x0112, 10);
    tiff.writeUInt16BE(3, 12);
    tiff.writeUInt32BE(1, 14);
    tiff.writeUInt16BE(orientation, 18);
  }
  const app1Payload = Buffer.concat([Buffer.from("Exif\0\0", "ascii"), tiff]);
  const app1Header = Buffer.alloc(4);
  app1Header[0] = 0xff;
  app1Header[1] = 0xe1;
  app1Header.writeUInt16BE(app1Payload.length + 2, 2);

  const sof0 = Buffer.alloc(11);
  sof0[0] = 0xff;
  sof0[1] = 0xc0;
  sof0.writeUInt16BE(9, 2);
  sof0[4] = 8;
  sof0.writeUInt16BE(rawHeight, 5);
  sof0.writeUInt16BE(rawWidth, 7);
  sof0[9] = 3;

  const stuffed = options?.prependByteStuffed ? Buffer.from([0xff, 0x00]) : Buffer.alloc(0);
  return Buffer.concat([Buffer.from([0xff, 0xd8]), stuffed, app1Header, app1Payload, sof0, Buffer.from([0xff, 0xd9])]);
}

function buildSmallVp8lWebp(width: number, height: number): Buffer {
  const buf = Buffer.alloc(25);
  buf.write("RIFF", 0, "ascii");
  buf.writeUInt32LE(17, 4);
  buf.write("WEBP", 8, "ascii");
  buf.write("VP8L", 12, "ascii");
  buf.writeUInt32LE(5, 16);
  buf[20] = 0x2f;
  const bits = ((width - 1) & 0x3fff) | (((height - 1) & 0x3fff) << 14);
  buf.writeUInt32LE(bits >>> 0, 21);
  return buf;
}

afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  while (tempDirs.length > 0) {
    await rm(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("ThumbnailService EXIF rotation, WebP VP8L, and >64KB fallback", () => {
  it("reads EXIF portrait JPEG (LE & BE, byte-stuffed 0xFF 0x00) and small 25-byte VP8L WebP without createFromPath", async () => {
    const dir = await makeTempDir();
    const lePortraitPath = path.join(dir, "portrait-le.jpg");
    const bePortraitPath = path.join(dir, "portrait-be.jpg");
    const webpPath = path.join(dir, "tiny.webp");
    await writeFile(lePortraitPath, buildExifJpeg(4000, 3000, 6, true, { prependByteStuffed: true }));
    await writeFile(bePortraitPath, buildExifJpeg(4000, 3000, 8, false));
    await writeFile(webpPath, buildSmallVp8lWebp(320, 640));

    const r1 = normalizeHostClipboardItem({ id: "jpg-le", type: "image", timestamp: 1, imagePath: lePortraitPath }, "t")!;
    const r2 = normalizeHostClipboardItem({ id: "jpg-be", type: "image", timestamp: 2, imagePath: bePortraitPath }, "t")!;
    const r3 = normalizeHostClipboardItem({ id: "webp-l", type: "image", timestamp: 3, imagePath: webpPath }, "t")!;

    const createFromPath = vi.fn(() => { throw new Error("unexpected sync decode"); });
    const createThumbnailFromPath = vi.fn(async (_p: string, size: { width: number; height: number }) => ({
      isEmpty: () => false,
      getSize: () => size,
      resize: () => ({ isEmpty: () => false, resize: () => ({} as never), toJPEG: () => new Uint8Array([1, 2, 3]) }),
      toJPEG: () => new Uint8Array([1, 2, 3]),
    }));

    const service = new ThumbnailService(
      { listRecords: async () => [r1, r2, r3] },
      { createFromPath, createThumbnailFromPath },
    );
    const results = await service.get([r1.item.id, r2.item.id, r3.item.id]);
    expect(createFromPath).not.toHaveBeenCalled();
    expect(createThumbnailFromPath).toHaveBeenCalledWith(lePortraitPath, { width: 480, height: 640 });
    expect(createThumbnailFromPath).toHaveBeenCalledWith(bePortraitPath, { width: 480, height: 640 });
    expect(createThumbnailFromPath).toHaveBeenCalledWith(webpPath, { width: 320, height: 640 });
    expect(results.map((item) => [item.originalWidth, item.originalHeight])).toEqual([
      [3000, 4000],
      [3000, 4000],
      [320, 640],
    ]);
  });

  it("preserves aspect ratio via image.getSize() on >64KB headers and orientation disagreement", async () => {
    const dir = await makeTempDir();
    // JPEG with >64KB APP1 filler before SOF -> header probe returns undefined.
    const bigHeaderPath = path.join(dir, "big-header.jpg");
    const app2 = Buffer.alloc(65_530);
    app2[0] = 0xff;
    app2[1] = 0xe2;
    app2.writeUInt16BE(65_528, 2);
    await writeFile(bigHeaderPath, Buffer.concat([Buffer.from([0xff, 0xd8]), app2, buildExifJpeg(1200, 1600, 1, true).subarray(2)]));

    // PNG header says landscape 1600x900, but OS returns rotated portrait thumbnail 135x240.
    const mismatchPath = path.join(dir, "mismatch.png");
    const pngHeader = Buffer.alloc(24);
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(pngHeader, 0);
    pngHeader.writeUInt32BE(13, 8);
    pngHeader.write("IHDR", 12, "ascii");
    pngHeader.writeUInt32BE(1600, 16);
    pngHeader.writeUInt32BE(900, 20);
    await writeFile(mismatchPath, pngHeader);

    // JPEG with corrupt/short SOF (segmentLength = 5 < 7) must not crash or return bogus dimensions.
    const shortSofPath = path.join(dir, "short-sof.jpg");
    await writeFile(shortSofPath, Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x05, 0x08, 0x01, 0x00, 0xff, 0xd9]));

    const r1 = normalizeHostClipboardItem({ id: "big-1", type: "image", timestamp: 1, imagePath: bigHeaderPath }, "t")!;
    const r2 = normalizeHostClipboardItem({ id: "mis-1", type: "image", timestamp: 2, imagePath: mismatchPath }, "t")!;
    const r3 = normalizeHostClipboardItem({ id: "bad-sof", type: "image", timestamp: 3, imagePath: shortSofPath }, "t")!;
    const resizeByPath = new Map<string, { width?: number | undefined; height?: number | undefined }>();

    const service = new ThumbnailService(
      { listRecords: async () => [r1, r2, r3] },
      {
        createFromPath: () => { throw new Error("unexpected sync decode"); },
        createThumbnailFromPath: async (imgPath) => {
          const thumbSize =
            imgPath === bigHeaderPath
              ? { width: 180, height: 240 }
              : imgPath === mismatchPath
                ? { width: 135, height: 240 }
                : { width: 200, height: 200 };
          return {
            isEmpty: () => false,
            getSize: () => thumbSize,
            resize: (opts) => {
              resizeByPath.set(imgPath, { width: opts.width, height: opts.height });
              return { isEmpty: () => false, resize: () => ({} as never), toJPEG: () => new Uint8Array([4, 5, 6]) };
            },
            toJPEG: () => new Uint8Array([4, 5, 6]),
          };
        },
      },
    );

    const [first, second, third] = await service.get([r1.item.id, r2.item.id, r3.item.id]);
    expect(resizeByPath.get(bigHeaderPath)).toEqual({ width: 180, height: 240 });
    expect(resizeByPath.get(mismatchPath)).toEqual({ width: 135, height: 240 });
    expect(resizeByPath.get(shortSofPath)).toEqual({ width: 200, height: 200 });
    expect(first?.originalWidth).toBeUndefined();
    expect(second).toMatchObject({ originalWidth: 900, originalHeight: 1600 });
    expect(third?.originalWidth).toBeUndefined();
  });
});

describe("plugin-data-migration marker symlink, corrupt, and partial-state guards", () => {
  it("rejects symlinked marker and dataRoot before reading or writing", async () => {
    const root = await makeTempDir();
    const legacy = path.join(root, "legacy", "blobs");
    const pluginData = path.join(root, "pluginData");
    const blobRoot = path.join(pluginData, "sync", "blobs");
    const external = path.join(root, "external-target.json");
    await mkdir(path.join(legacy, "aa"), { recursive: true });
    await writeFile(path.join(legacy, "aa", "b.png"), "bytes");
    await mkdir(pluginData, { recursive: true });
    await writeFile(external, "untouched");
    await symlink(external, path.join(pluginData, ".pasteboard-pro-plugin-data-migration-v1.json"));

    await expect(
      migratePasteboardProPluginData(
        { allDocs: async () => [], put: async () => ({ ok: true }) },
        { dataRoot: pluginData, blobRoot, legacyBlobRoots: [legacy], usesPluginData: true },
      ),
    ).rejects.toThrow("不允许符号链接");
    expect(await readFile(external, "utf8")).toBe("untouched");

    // Symlinked dataRoot itself is also rejected before reading/writing.
    const symlinkedDataRoot = path.join(root, "linked-data-root");
    const externalDir = path.join(root, "external-dir");
    await mkdir(externalDir, { recursive: true });
    await symlink(externalDir, symlinkedDataRoot, process.platform === "win32" ? "junction" : "dir");
    await expect(
      migratePasteboardProPluginData(
        { allDocs: async () => [], put: async () => ({ ok: true }) },
        {
          dataRoot: symlinkedDataRoot,
          blobRoot: path.join(symlinkedDataRoot, "sync", "blobs"),
          legacyBlobRoots: [legacy],
          usesPluginData: true,
        },
      ),
    ).rejects.toThrow("不允许符号链接");
  });

  it("re-runs migration when marker JSON is corrupt, blobRoot is missing, or legacy root gets new files", async () => {
    const root = await makeTempDir();
    const legacy = path.join(root, "legacy", "blobs");
    const pluginData = path.join(root, "pluginData");
    const blobRoot = path.join(pluginData, "sync", "blobs");
    const markerPath = path.join(pluginData, ".pasteboard-pro-plugin-data-migration-v1.json");
    await mkdir(path.join(legacy, "aa"), { recursive: true });
    await writeFile(path.join(legacy, "aa", "b.png"), "bytes");

    const allDocs = vi.fn(async () => []);
    const paths = { dataRoot: pluginData, blobRoot, legacyBlobRoots: [legacy], usesPluginData: true };

    await migratePasteboardProPluginData({ allDocs, put: async () => ({ ok: true }) }, paths);
    expect(allDocs).toHaveBeenCalledTimes(1);

    // Repeat run short-circuits with 0 allDocs calls.
    await migratePasteboardProPluginData({ allDocs, put: async () => ({ ok: true }) }, paths);
    expect(allDocs).toHaveBeenCalledTimes(1);

    // A malformed marker within the size limit is recoverable.
    await writeFile(markerPath, "{".padEnd(64 * 1024));
    await migratePasteboardProPluginData({ allDocs, put: async () => ({ ok: true }) }, paths);
    expect(allDocs).toHaveBeenCalledTimes(2);

    // Deleting blobRoot invalidates short-circuit and re-copies blobs.
    await rm(blobRoot, { recursive: true, force: true });
    await migratePasteboardProPluginData({ allDocs, put: async () => ({ ok: true }) }, paths);
    expect(allDocs).toHaveBeenCalledTimes(3);

    // New unmigrated file in legacy root invalidates short-circuit and migrates it.
    await writeFile(path.join(legacy, "aa", "c.png"), "new-bytes");
    await migratePasteboardProPluginData({ allDocs, put: async () => ({ ok: true }) }, paths);
    expect(allDocs).toHaveBeenCalledTimes(4);

    // Newer mtime on existing legacy file invalidates short-circuit.
    const future = new Date(Date.now() + 60_000);
    await utimes(path.join(legacy, "aa", "c.png"), future, future);
    await migratePasteboardProPluginData({ allDocs, put: async () => ({ ok: true }) }, paths);
    expect(allDocs).toHaveBeenCalledTimes(5);
  });
});

describe("UrlMetadataScheduler targeted consumption, disable retry, and destroy safety", () => {
  it("consumes only its own docId, allows retry after re-enabling, and cancels timers/updates on destroy()", async () => {
    const db = {};
    markRecordChanged(db, "pasteboard-pro:record:other-copy");
    markRecordChanged(db, "pasteboard-pro:record:fp-url-1");

    let fetchEnabled = false;
    const updateItemUrlMetadata = vi.fn(async (id: string) => ({
      item: { id, contentFingerprint: "fp-url-1" },
      origin: { host: "sync" },
    }));
    const fetchSpy = vi.spyOn(urlService, "fetchUrlMetadata").mockResolvedValue({
      title: "Example",
      hostname: "example.com",
    });

    const receivedDocIds: Array<string | undefined> = [];
    const scheduler = new UrlMetadataScheduler({
      store: { updateItemUrlMetadata } as never,
      windowPreferencesStore: { get: async () => ({ ...defaultWindowPreferences, fetchUrlMetadata: fetchEnabled }) } as never,
      fetchDelayMs: 5_000,
      onItemUpdated: (docId) => {
        receivedDocIds.push(docId);
        if (docId !== undefined) consumeRecordChange(db, docId);
      },
    });

    // Disabled first: must NOT mark item-1 as processed so re-enabling works.
    scheduler.enqueue("item-1", "https://example.com");
    await vi.waitFor(() => expect(fetchSpy).not.toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 15));

    fetchEnabled = true;
    scheduler.enqueue("item-1", "https://example.com");
    scheduler.enqueue("item-2", "https://example.com/second");
    await vi.waitFor(() => expect(receivedDocIds).toEqual(["pasteboard-pro:record:fp-url-1"]));

    // Other pending record changes must remain untouched for mirror/sync.
    expect(takeRecordChanges(db)).toEqual(["pasteboard-pro:record:other-copy"]);

    // Destroy cancels the 5000ms inter-fetch delay immediately and never fetches item-2.
    scheduler.destroy();
    await new Promise((r) => setTimeout(r, 20));
    expect(updateItemUrlMetadata).toHaveBeenCalledTimes(1);
    expect("runHistoricalMigration" in scheduler).toBe(false);
  });

  it("guards concurrent scanHistoricalItems and stops after await when destroyed mid-fetch", async () => {
    let resolveDocs!: (docs: unknown[]) => void;
    const readHistoryDocuments = vi.fn(
      () => new Promise<unknown[]>((resolve) => { resolveDocs = resolve; }),
    );
    let resolveFetch!: (meta: { title: string; hostname: string }) => void;
    vi.spyOn(urlService, "fetchUrlMetadata").mockImplementation(
      () => new Promise((resolve) => { resolveFetch = resolve; }),
    );
    const updateItemUrlMetadata = vi.fn();
    const onItemUpdated = vi.fn();

    const scheduler = new UrlMetadataScheduler({
      store: { readHistoryDocuments, updateItemUrlMetadata } as never,
      windowPreferencesStore: { get: async () => ({ ...defaultWindowPreferences, fetchUrlMetadata: true }) } as never,
      fetchDelayMs: 10,
      onItemUpdated,
    });

    const firstScan = scheduler.scanHistoricalItems();
    const secondScan = scheduler.scanHistoricalItems();
    await expect(secondScan).resolves.toBe(0);
    resolveDocs([]);
    await expect(firstScan).resolves.toBe(0);
    expect(readHistoryDocuments).toHaveBeenCalledTimes(1);

    // Destroy mid-fetch: store update and onItemUpdated must NOT fire when fetch settles.
    scheduler.enqueue("item-mid", "https://example.org");
    await vi.waitFor(() => expect(resolveFetch).toBeTypeOf("function"));
    scheduler.destroy();
    resolveFetch({ title: "Late", hostname: "example.org" });
    await new Promise((r) => setTimeout(r, 15));
    expect(updateItemUrlMetadata).not.toHaveBeenCalled();
    expect(onItemUpdated).not.toHaveBeenCalled();
  });
});
