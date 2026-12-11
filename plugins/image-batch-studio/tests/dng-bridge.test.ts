import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import {
  convertDngToCompatibleImage,
  decodeDngWithWasm,
  disposeDngWorker,
  DngWorkerDisposedError,
  extractEmbeddedJpegFromDng,
  isDngPath
} from "../src/preload/dng-bridge";
import {
  extractValidJpegSlice,
  findJpegEndOffset
} from "../src/preload/dng-jpeg-extractor";
import { setCompatCacheRoot } from "../src/preload/compat-cache";
import { discoverFiles, isBrowserRenderableImage, isImagePath } from "../src/preload/file-discovery";
import { processImages } from "../src/preload/processor";
import { sharp } from "../src/preload/sharp-runtime";
import { SUPPORTED_IMPORT_EXTENSIONS } from "../src/shared/formats";

function makeFakeJpeg(size: number, fillByte = 0x42): Buffer {
  const buf = Buffer.alloc(size, fillByte);
  buf[0] = 0xff;
  buf[1] = 0xd8;
  buf[2] = 0xff;
  buf[3] = 0xe0;
  buf[size - 2] = 0xff;
  buf[size - 1] = 0xd9;
  return buf;
}

/**
 * 构造一个符合 JPEG 段结构、且在 APP1 (EXIF) 内嵌了一张缩略图 (含 FF D8 ... FF D9)、
 * 并在 SOS 熵编码段中含 FF 00 字节填充的合成 JPEG。
 */
function makeStructuredJpegWithNestedExifThumb(scanPayloadLength = 1200): Buffer {
  const nestedThumb = makeFakeJpeg(64, 0x77);
  // APP1 segment: FF E1 <len:2> "Exif\0\0" + nestedThumb
  const exifHeader = Buffer.from("Exif\0\0", "ascii");
  const app1Payload = Buffer.concat([exifHeader, nestedThumb]);
  const app1Header = Buffer.alloc(4);
  app1Header[0] = 0xff;
  app1Header[1] = 0xe1;
  app1Header.writeUInt16BE(app1Payload.length + 2, 2);

  // SOS segment: FF DA <len:2> <dummy header 6 bytes> + entropy bytes (with FF 00 stuffed)
  const sosHeader = Buffer.from([0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00]);
  const entropy = Buffer.alloc(scanPayloadLength, 0x55);
  entropy[10] = 0xff;
  entropy[11] = 0x00; // byte stuffing
  entropy[20] = 0xff;
  entropy[21] = 0xd0; // RST0 restart marker

  return Buffer.concat([
    Buffer.from([0xff, 0xd8]),
    app1Header,
    app1Payload,
    sosHeader,
    entropy,
    Buffer.from([0xff, 0xd9])
  ]);
}

function makeSyntheticTiffWithJpegs(
  smallJpeg: Buffer,
  largeJpeg: Buffer,
  largeTrailingZeros = 0
): Buffer {
  const ifd0Offset = 8;
  const ifd0Size = 2 + 3 * 12 + 4; // 42 -> ends at 50
  const subIfdOffset = ifd0Offset + ifd0Size; // 50
  const subIfdSize = 2 + 2 * 12 + 4; // 30 -> ends at 80
  const smallOffset = subIfdOffset + subIfdSize; // 80
  const largeOffset = smallOffset + smallJpeg.length;
  const largeDeclaredLen = largeJpeg.length + largeTrailingZeros;

  const buf = Buffer.alloc(largeOffset + largeDeclaredLen);
  buf.write("II", 0, "ascii");
  buf.writeUInt16LE(42, 2);
  buf.writeUInt32LE(ifd0Offset, 4);

  buf.writeUInt16LE(3, ifd0Offset);
  let p = ifd0Offset + 2;
  buf.writeUInt16LE(0x014a, p);
  buf.writeUInt16LE(4, p + 2);
  buf.writeUInt32LE(1, p + 4);
  buf.writeUInt32LE(subIfdOffset, p + 8);
  p += 12;

  buf.writeUInt16LE(0x0201, p);
  buf.writeUInt16LE(4, p + 2);
  buf.writeUInt32LE(1, p + 4);
  buf.writeUInt32LE(smallOffset, p + 8);
  p += 12;

  buf.writeUInt16LE(0x0202, p);
  buf.writeUInt16LE(4, p + 2);
  buf.writeUInt32LE(1, p + 4);
  buf.writeUInt32LE(smallJpeg.length, p + 8);
  p += 12;
  buf.writeUInt32LE(0, p);

  buf.writeUInt16LE(2, subIfdOffset);
  p = subIfdOffset + 2;
  buf.writeUInt16LE(0x0201, p);
  buf.writeUInt16LE(4, p + 2);
  buf.writeUInt32LE(1, p + 4);
  buf.writeUInt32LE(largeOffset, p + 8);
  p += 12;

  buf.writeUInt16LE(0x0202, p);
  buf.writeUInt16LE(4, p + 2);
  buf.writeUInt32LE(1, p + 4);
  buf.writeUInt32LE(largeDeclaredLen, p + 8);
  p += 12;
  buf.writeUInt32LE(0, p);

  smallJpeg.copy(buf, smallOffset);
  largeJpeg.copy(buf, largeOffset);
  return buf;
}

afterAll(async () => {
  setCompatCacheRoot(null);
  await disposeDngWorker();
});

describe("DNG bridge & format support", () => {
  it("keeps plugin.json extensions aligned with shared SUPPORTED_IMPORT_EXTENSIONS", async () => {
    const pluginJsonPath = path.resolve(__dirname, "..", "plugin.json");
    const pluginJson = JSON.parse(await fs.readFile(pluginJsonPath, "utf8"));
    const fileCmd = pluginJson.features[0].cmds.find(
      (cmd: any) => typeof cmd === "object" && cmd.type === "files" && cmd.fileType === "file"
    );
    expect([...fileCmd.extensions].sort()).toEqual([...SUPPORTED_IMPORT_EXTENSIONS].sort());
  });

  it("identifies dng as image but not browser renderable", () => {
    expect(isDngPath("/photos/raw.dng")).toBe(true);
    expect(isDngPath("/photos/RAW.DNG")).toBe(true);
    expect(isDngPath("/photos/photo.jpg")).toBe(false);
    expect(isImagePath("/photos/raw.dng")).toBe(true);
    expect(isBrowserRenderableImage("/photos/raw.dng")).toBe(false);
  });

  it("extracts the largest embedded JPEG preview and trims TIFF trailing zero padding", () => {
    const thumb = makeFakeJpeg(512, 0x11);
    const preview = makeFakeJpeg(2049, 0x22); // odd length padded by 1 zero byte per TIFF 6.0
    const tiff = makeSyntheticTiffWithJpegs(thumb, preview, 1);

    const extracted = extractEmbeddedJpegFromDng(tiff);
    expect(extracted).not.toBeNull();
    expect(extracted!.length).toBe(2049);
    expect(extracted!.equals(preview)).toBe(true);

    // Direct slice check with 2 trailing NUL padding bytes
    const padded = Buffer.concat([preview, Buffer.from([0x00, 0x00])]);
    const trimmed = extractValidJpegSlice(padded, 0, padded.length);
    expect(trimmed?.equals(preview)).toBe(true);
  });

  it("does not truncate fallback JPEG scan at nested EXIF thumbnail EOI", () => {
    const fullJpeg = makeStructuredJpegWithNestedExifThumb(1500);
    const container = Buffer.concat([
      Buffer.from("NON-TIFF-CONTAINER-HEADER", "ascii"),
      fullJpeg,
      Buffer.from("TRAILING-DATA", "ascii")
    ]);

    expect(findJpegEndOffset(container, 25)).toBe(25 + fullJpeg.length);
    const extracted = extractEmbeddedJpegFromDng(container);
    expect(extracted).not.toBeNull();
    expect(extracted!.equals(fullJpeg)).toBe(true);
  });

  it("returns null when buffer has no valid embedded JPEG", () => {
    expect(extractEmbeddedJpegFromDng(Buffer.from("not-a-dng-file"))).toBeNull();
  });

  it("prefers sips on macOS without invoking WASM and deduplicates concurrent conversions", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "dng-mac-"));
    try {
      const sourcePath = path.join(tmpDir, "sample.dng");
      await fs.writeFile(sourcePath, Buffer.from("fake-dng"));
      const runSips = vi.fn(async (_src: string, dst: string) => {
        await new Promise((r) => setTimeout(r, 40));
        await fs.writeFile(dst, Buffer.from("tiff-bytes"));
      });
      const decodeWasm = vi.fn();

      const [out1, out2] = await Promise.all([
        convertDngToCompatibleImage(sourcePath, {
          platform: "darwin",
          tempRoot: tmpDir,
          runSips,
          decodeWasm
        }),
        convertDngToCompatibleImage(sourcePath, {
          platform: "darwin",
          tempRoot: tmpDir,
          runSips,
          decodeWasm
        })
      ]);

      expect(out1).toBe(out2);
      expect(out1.endsWith(".tiff")).toBe(true);
      expect(runSips).toHaveBeenCalledTimes(1);
      expect(decodeWasm).not.toHaveBeenCalled();
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("cleans up partial temp files on failed conversion and falls back cleanly without poisoning cache", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "dng-atomic-"));
    try {
      const realJpeg = await sharp({
        create: { width: 32, height: 24, channels: 3, background: { r: 20, g: 120, b: 200 } }
      })
        .jpeg({ quality: 90 })
        .toBuffer();
      const thumb = makeFakeJpeg(512, 0x11);
      const dngWithRealPreview = makeSyntheticTiffWithJpegs(thumb, realJpeg);

      const sourcePath = path.join(tmpDir, "partial-fail.dng");
      await fs.writeFile(sourcePath, dngWithRealPreview);

      // Simulate WASM writing partial corrupt bytes to tmpPath before throwing
      const decodeWasmPartialFail = vi.fn(async (_src: string, tmpDst: string) => {
        await fs.writeFile(tmpDst, Buffer.from("corrupt-partial-tiff"));
        throw new Error("wasm crashed mid-write");
      });

      const out = await convertDngToCompatibleImage(sourcePath, {
        platform: "win32",
        tempRoot: tmpDir,
        decodeWasm: decodeWasmPartialFail
      });

      expect(out.endsWith(".jpg")).toBe(true);
      const cacheFiles = await fs.readdir(path.join(tmpDir, "dng_compat"));
      // No leftover .tmp* files and no poisoned .tiff file
      expect(cacheFiles.some((f) => f.includes(".tmp"))).toBe(false);
      expect(cacheFiles.some((f) => f.endsWith(".tiff"))).toBe(false);
      const meta = await sharp(out).metadata();
      expect(meta.width).toBe(32);
      expect(meta.height).toBe(24);
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("rejects corrupt embedded JPEG fallback when sharp metadata validation fails", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "dng-bad-jpg-"));
    try {
      const fakeThumb = makeFakeJpeg(512, 0x11);
      const fakePreview = makeFakeJpeg(2048, 0x33); // not actually decodable by libjpeg
      const dng = makeSyntheticTiffWithJpegs(fakeThumb, fakePreview);

      const sourcePath = path.join(tmpDir, "fake-jpeg.dng");
      await fs.writeFile(sourcePath, dng);

      await expect(
        convertDngToCompatibleImage(sourcePath, {
          platform: "win32",
          tempRoot: tmpDir,
          decodeWasm: async () => {
            throw new Error("wasm decode error");
          }
        })
      ).rejects.toThrow(/无法解码 DNG 图像/);
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("enforces maxFileBytes ceiling before reading oversized DNG into memory", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "dng-limit-"));
    try {
      const sourcePath = path.join(tmpDir, "oversized.dng");
      await fs.writeFile(sourcePath, Buffer.alloc(1024));
      await expect(
        convertDngToCompatibleImage(sourcePath, {
          platform: "win32",
          tempRoot: tmpDir,
          maxFileBytes: 512
        })
      ).rejects.toThrow(/体积超过上限/);
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("runs real libraw-wasm worker cleanly and formats C++ exceptions without leaking", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "dng-worker-"));
    try {
      const invalidPath = path.join(tmpDir, "invalid.dng");
      await fs.writeFile(invalidPath, Buffer.from("not-a-valid-raw-file"));
      await expect(
        decodeDngWithWasm(invalidPath, path.join(tmpDir, "out.tiff"), 15_000)
      ).rejects.toThrow(/LibRaw WASM/);
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("skips unreadable DNG in discoverFiles with skippedCount instead of inserting phantom entry", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "dng-discover-"));
    setCompatCacheRoot(tmpDir);
    try {
      const validPng = path.join(tmpDir, "ok.png");
      await sharp({
        create: { width: 16, height: 16, channels: 3, background: { r: 255, g: 0, b: 0 } }
      })
        .png()
        .toFile(validPng);

      const brokenDng = path.join(tmpDir, "broken.dng");
      await fs.writeFile(brokenDng, Buffer.from("corrupt-dng-data"));

      const discovered = await discoverFiles([validPng, brokenDng, path.join(tmpDir, "missing.dng")]);
      expect(discovered).toHaveLength(1);
      expect(discovered[0].path).toBe(validPng);
      expect(discovered.skippedCount).toBe(2);
    } finally {
      setCompatCacheRoot(null);
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("supplements tiny IFD thumbnails with fallback scan and recovers when large IFD candidate is undecodable", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "dng-scan-supplement-"));
    try {
      const pixels = Buffer.alloc(120 * 90 * 3);
      for (let i = 0; i < pixels.length; i += 1) {
        pixels[i] = (i * 37 + (i >> 3) * 19) & 0xff;
      }
      const realFullPreview = await sharp(pixels, {
        raw: { width: 120, height: 90, channels: 3 }
      })
        .jpeg({ quality: 92 })
        .toBuffer();
      expect(realFullPreview.length).toBeGreaterThan(2048);

      // Case 1: IFD only points to tiny 1KB fake thumbnail; full preview sits outside IFD
      const tinyThumb = makeFakeJpeg(1024, 0x11);
      const tiffWithTinyIfd = makeSyntheticTiffWithJpegs(tinyThumb, makeFakeJpeg(1024, 0x12));
      const dngTinyPath = path.join(tmpDir, "tiny-ifd.dng");
      await fs.writeFile(dngTinyPath, Buffer.concat([tiffWithTinyIfd, realFullPreview]));

      const outTiny = await convertDngToCompatibleImage(dngTinyPath, {
        platform: "win32",
        tempRoot: tmpDir,
        decodeWasm: async () => {
          throw new Error("wasm unsupported");
        }
      });
      expect(outTiny.endsWith(".jpg")).toBe(true);
      const tinyMeta = await sharp(outTiny).metadata();
      expect(tinyMeta.width).toBe(120);
      expect(tinyMeta.height).toBe(90);

      // Case 2: IFD points to a >128KB undecodable Lossless-JPEG-like slice; valid preview sits outside IFD
      const fakeLosslessRaw = makeFakeJpeg(140 * 1024, 0x99);
      const tiffWithLargeInvalid = makeSyntheticTiffWithJpegs(makeFakeJpeg(512, 0x11), fakeLosslessRaw);
      const dngLosslessPath = path.join(tmpDir, "lossless-ifd.dng");
      await fs.writeFile(dngLosslessPath, Buffer.concat([tiffWithLargeInvalid, realFullPreview]));

      const outLossless = await convertDngToCompatibleImage(dngLosslessPath, {
        platform: "win32",
        tempRoot: tmpDir,
        decodeWasm: async () => {
          throw new Error("wasm unsupported");
        }
      });
      expect(outLossless.endsWith(".jpg")).toBe(true);
      const losslessMeta = await sharp(outLossless).metadata();
      expect(losslessMeta.width).toBe(120);
      expect(losslessMeta.height).toBe(90);
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("rejects bare SOI inside JPEG stream and aborts conversion immediately on worker disposal", async () => {
    const bareSoiStream = Buffer.from([0xff, 0xd8, 0xff, 0xd8, 0xff, 0xd9]);
    expect(findJpegEndOffset(bareSoiStream, 0)).toBe(-1);

    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "dng-dispose-"));
    try {
      const realJpeg = await sharp({
        create: { width: 32, height: 24, channels: 3, background: { r: 10, g: 20, b: 30 } }
      })
        .jpeg({ quality: 90 })
        .toBuffer();
      const sourcePath = path.join(tmpDir, "closing.dng");
      await fs.writeFile(sourcePath, makeSyntheticTiffWithJpegs(makeFakeJpeg(512), realJpeg));

      const validateJpeg = vi.fn();
      await expect(
        convertDngToCompatibleImage(sourcePath, {
          platform: "win32",
          tempRoot: tmpDir,
          decodeWasm: async () => {
            throw new DngWorkerDisposedError();
          },
          validateJpeg
        })
      ).rejects.toBeInstanceOf(DngWorkerDisposedError);

      // Must NOT fall through to embedded JPEG fallback during shutdown
      expect(validateJpeg).not.toHaveBeenCalled();
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("defaults DNG compression output format to JPEG instead of giant PNG", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "dng-process-"));
    setCompatCacheRoot(tmpDir);
    try {
      const realJpeg = await sharp({
        create: { width: 40, height: 30, channels: 3, background: { r: 50, g: 160, b: 90 } }
      })
        .jpeg({ quality: 92 })
        .toBuffer();
      const thumb = makeFakeJpeg(512, 0x11);
      const dngPath = path.join(tmpDir, "camera.dng");
      await fs.writeFile(dngPath, makeSyntheticTiffWithJpegs(thumb, realJpeg));

      const outDir = path.join(tmpDir, "out");
      const [result] = await processImages([dngPath], {
        output: { directory: outDir, namingPattern: "{name}.{ext}", overwrite: false },
        compression: { quality: 80, keepMetadata: false }
      });

      expect(result.ok).toBe(true);
      expect(result.outputPath.endsWith(".jpg")).toBe(true);
      const outMeta = await sharp(result.outputPath).metadata();
      expect(outMeta.format).toBe("jpeg");
      expect(outMeta.width).toBe(40);
      expect(outMeta.height).toBe(30);
    } finally {
      setCompatCacheRoot(null);
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });
});
