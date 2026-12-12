import fs from "node:fs/promises";
import path from "node:path";
import type { OverlayOptions } from "sharp";
import type { GifOptions, MergeImagesOptions } from "../shared/types";
import { PDFDocument } from "pdf-lib";
import { GIFEncoder, applyPalette, quantize } from "gifenc";
import {
  assertSafeGifRequest,
  assertSafePdfBatch,
  estimateRgbaBytes,
  maxMergeDimension,
  maxMergeGap,
  maxMergePixels,
  maxMergePreparedBytes,
  maxMergeSourcePixels,
  maxProcessSourcePixels
} from "./processing-limits";
import { sharp } from "./sharp-runtime";
import { prepareCompatibleImageInput } from "./image-compat-bridge";

async function ensureDirectory(directory: string) {
  await fs.mkdir(directory, { recursive: true });
}

function safeMergeGap(value: number): number {
  const gap = Number.isFinite(value) ? Math.max(0, Math.round(value)) : 0;
  if (gap > maxMergeGap) {
    throw new Error(`拼图间距不能超过 ${maxMergeGap}px`);
  }
  return gap;
}

function safeMergeColumns(value: number | undefined, itemCount: number): number {
  const fallback = Math.ceil(Math.sqrt(itemCount));
  const columns = Number.isFinite(value) ? Math.max(1, Math.round(value as number)) : fallback;
  return Math.min(columns, itemCount);
}

function assertSafeMergeCanvas(width: number, height: number) {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width < 1 || height < 1) {
    throw new Error("拼图画布尺寸无效");
  }

  if (width > maxMergeDimension || height > maxMergeDimension || width * height > maxMergePixels) {
    throw new Error(
      `拼图画布过大：${Math.round(width)}×${Math.round(height)}，请减少图片数量、缩小尺寸或改用宫格布局`
    );
  }
}

export async function mergePdfs(inputPaths: string[], outputPath: string): Promise<string> {
  if (inputPaths.length === 0) throw new Error("No PDF files selected");
  const inputStats = await Promise.all(inputPaths.map((inputPath) => fs.stat(inputPath)));
  assertSafePdfBatch(inputStats.map((stat) => stat.size));
  await ensureDirectory(path.dirname(outputPath));
  const merged = await PDFDocument.create();
  for (const inputPath of inputPaths) {
    const doc = await PDFDocument.load(await fs.readFile(inputPath));
    const copiedPages = await merged.copyPages(doc, doc.getPageIndices());
    for (const page of copiedPages) {
      merged.addPage(page);
    }
  }
  await fs.writeFile(outputPath, await merged.save());
  return outputPath;
}

export async function mergeImages(
  inputPaths: string[],
  outputPath: string,
  options: MergeImagesOptions
): Promise<string> {
  if (inputPaths.length === 0) throw new Error("No images selected");
  await ensureDirectory(path.dirname(outputPath));

  const prepared: Array<{ inputPath: string; buffer: Buffer; width: number; height: number; channels: 1 | 2 | 3 | 4 }> = [];
  let preparedBytes = 0;
  for (const inputPath of inputPaths) {
    const { effectivePath } = await prepareCompatibleImageInput(inputPath, {
      animated: false,
      limitInputPixels: maxMergeSourcePixels
    });
    const metadata = await sharp(effectivePath, {
      animated: false,
      limitInputPixels: maxMergeSourcePixels
    }).metadata();
    const estimatedBytes = estimateRgbaBytes(metadata.width, metadata.height);
    if (preparedBytes + estimatedBytes > maxMergePreparedBytes) {
      throw new Error("拼图输入图片过大，请减少图片数量、先压缩图片或改用更小尺寸");
    }

    const image = await sharp(effectivePath, {
      animated: false,
      limitInputPixels: maxMergeSourcePixels
    })
      .rotate()
      .toColorspace("srgb")
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    preparedBytes += estimatedBytes || image.data.byteLength;
    if (preparedBytes > maxMergePreparedBytes) {
      throw new Error("拼图输入图片过大，请减少图片数量、先压缩图片或改用更小尺寸");
    }
    prepared.push({
      inputPath,
      buffer: image.data,
      width: image.info.width,
      height: image.info.height,
      channels: image.info.channels as 1 | 2 | 3 | 4
    });
  }

  const gap = safeMergeGap(options.gap);
  let width = 1;
  let height = 1;
  const composites: OverlayOptions[] = [];

  if (options.layout === "horizontal") {
    width = prepared.reduce((sum, item) => sum + item.width, 0) + gap * (prepared.length - 1);
    height = Math.max(...prepared.map((item) => item.height));
    let left = 0;
    for (const item of prepared) {
      composites.push({
        input: item.buffer,
        raw: { width: item.width, height: item.height, channels: item.channels },
        left,
        top: Math.round((height - item.height) / 2)
      });
      left += item.width + gap;
    }
  } else if (options.layout === "grid") {
    const columns = safeMergeColumns(options.columns, prepared.length);
    const cellWidth = Math.max(...prepared.map((item) => item.width));
    const cellHeight = Math.max(...prepared.map((item) => item.height));
    const rows = Math.ceil(prepared.length / columns);
    width = columns * cellWidth + gap * (columns - 1);
    height = rows * cellHeight + gap * (rows - 1);
    for (const [index, item] of prepared.entries()) {
      const col = index % columns;
      const row = Math.floor(index / columns);
      composites.push({
        input: item.buffer,
        raw: { width: item.width, height: item.height, channels: item.channels },
        left: col * (cellWidth + gap) + Math.round((cellWidth - item.width) / 2),
        top: row * (cellHeight + gap) + Math.round((cellHeight - item.height) / 2)
      });
    }
  } else {
    width = Math.max(...prepared.map((item) => item.width));
    height = prepared.reduce((sum, item) => sum + item.height, 0) + gap * (prepared.length - 1);
    let top = 0;
    for (const item of prepared) {
      composites.push({
        input: item.buffer,
        raw: { width: item.width, height: item.height, channels: item.channels },
        left: Math.round((width - item.width) / 2),
        top
      });
      top += item.height + gap;
    }
  }

  assertSafeMergeCanvas(width, height);

  await sharp({
    create: {
      width,
      height,
      channels: 4,
      background: options.background || "#ffffff"
    }
  })
    .composite(composites)
    .png()
    .toFile(outputPath);

  return outputPath;
}

export async function createGif(
  inputPaths: string[],
  outputPath: string,
  options: GifOptions
): Promise<string> {
  if (inputPaths.length === 0) throw new Error("No GIF frames selected");
  const width = Math.max(1, Math.round(options.width));
  const height = Math.max(1, Math.round(options.height));
  assertSafeGifRequest(inputPaths.length, width, height);
  await ensureDirectory(path.dirname(outputPath));
  const encoder = GIFEncoder();

  for (const [index, inputPath] of inputPaths.entries()) {
    const { effectivePath } = await prepareCompatibleImageInput(inputPath, {
      animated: false,
      limitInputPixels: maxProcessSourcePixels
    });
    const rgba = await sharp(effectivePath, {
      animated: false,
      limitInputPixels: maxProcessSourcePixels
    })
      .rotate()
      .resize({
        width,
        height,
        fit: "contain",
        background: options.background ?? { r: 0, g: 0, b: 0, alpha: 0 }
      })
      .ensureAlpha()
      .raw()
      .toBuffer();
    const pixels = new Uint8Array(rgba.buffer, rgba.byteOffset, rgba.byteLength);
    const palette = quantize(pixels, 256, { format: "rgba4444", oneBitAlpha: 127 });
    const indexed = applyPalette(pixels, palette, "rgba4444");
    const transparentIndex = palette.findIndex((color) => color[3] <= 127);
    const hasTransparency = transparentIndex >= 0;
    encoder.writeFrame(indexed, width, height, {
      palette,
      delay: options.delayMs,
      repeat: index === 0 ? options.loop : -1,
      transparent: hasTransparency,
      transparentIndex,
      dispose: hasTransparency ? 2 : 0
    });
  }

  encoder.finish();
  await fs.writeFile(outputPath, Buffer.from(encoder.bytes()));
  return outputPath;
}
