import fs from "node:fs/promises";
import path from "node:path";
import type { OverlayOptions, Sharp } from "sharp";
import { PDFDocument } from "pdf-lib";
import { GIFEncoder, applyPalette, quantize } from "gifenc";
import type {
  GifOptions,
  ImageFormat,
  ImageJobSettings,
  MergeImagesOptions,
  ProcessResult,
  WatermarkPosition
} from "../shared/types";
import { buildOutputPath } from "./paths";
import { assertSafeProcessPlan, resolveProcessCropBox } from "./process-plan";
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
import { decideCompressionFallback, hasPrivateMetadata } from "./compression-fallback";
import { extensionWithoutDot, isDngExtension, isSupportedImageExtension } from "../shared/formats";

function isSupportedImage(filePath: string): boolean {
  return isSupportedImageExtension(filePath);
}

async function ensureDirectory(directory: string) {
  await fs.mkdir(directory, { recursive: true });
}

function isErrorWithCode(error: unknown, code: string): boolean {
  return error instanceof Error && "code" in error && (error as NodeJS.ErrnoException).code === code;
}

async function writeOutputFile(filePath: string, outputBuffer: Buffer, overwrite?: boolean) {
  try {
    await fs.writeFile(filePath, outputBuffer, { flag: overwrite ? "w" : "wx" });
  } catch (error) {
    if (isErrorWithCode(error, "EEXIST")) {
      throw new Error(`输出文件已存在：${filePath}`);
    }
    throw error;
  }
}

function clampInteger(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, Math.round(value)));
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

function escapeXml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function safeSvgColor(value: string | undefined, fallback = "#ffffff"): string {
  const color = value?.trim() ?? "";
  if (/^#[0-9a-fA-F]{3}(?:[0-9a-fA-F]{3})?(?:[0-9a-fA-F]{2})?$/.test(color)) {
    return color;
  }
  return fallback;
}

function formatFromPath(filePath: string): ImageFormat {
  const ext = extensionWithoutDot(filePath);
  if (ext === "jpg" || ext === "dng") return "jpeg";
  if (ext === "tif") return "tiff";
  if (ext === "heic") return "heif";
  if (ext === "jpeg" || ext === "png" || ext === "webp" || ext === "avif" || ext === "heif" || ext === "tiff" || ext === "gif") {
    return ext;
  }
  return "png";
}

function outputFormat(settings: ImageJobSettings, inputPath: string): ImageFormat {
  return settings.format?.type ?? formatFromPath(inputPath);
}

function isCompressionFallbackEligible(
  settings: ImageJobSettings,
  inputPath: string,
  format: ImageFormat
): boolean {
  // 纯压缩、同格式、无尺寸/裁剪/水印/旋转等几何或内容变换时，才有资格回退原图防止“越压越大”；
  // 是否真正回退还要经过 decideCompressionFallback 的元数据隐私判定。
  const hasContentTransform = Boolean(
    settings.resize?.width ||
      settings.resize?.height ||
      settings.crop ||
      settings.cropRelative ||
      settings.rotate !== undefined ||
      settings.flip ||
      settings.border?.enabled ||
      settings.rounded?.enabled ||
      settings.watermark?.enabled
  );

  const isNativeSharpInput = !isDngExtension(inputPath);
  const inputExtFormat = formatFromPath(inputPath);
  const isSameFormat = isNativeSharpInput && format === inputExtFormat;

  return Boolean(settings.compression && !hasContentTransform && isSameFormat);
}

function applyResize(image: Sharp, settings: ImageJobSettings, width?: number, height?: number): Sharp {
  const resize = settings.resize;
  if (!resize) return image;
  if (!resize.width && !resize.height) return image;

  const withoutEnlargement = resize.withoutEnlargement ?? true;
  if (resize.mode === "exact") {
    return image.resize({
      width: resize.width,
      height: resize.height,
      fit: "fill",
      withoutEnlargement
    });
  }

  if (resize.mode === "long-edge" || resize.mode === "short-edge") {
    const target = resize.width ?? resize.height;
    if (!target || !width || !height) return image;
    const isLandscape = width >= height;
    const useWidth =
      resize.mode === "long-edge" ? isLandscape : !isLandscape;
    return image.resize({
      width: useWidth ? target : undefined,
      height: useWidth ? undefined : target,
      fit: "inside",
      withoutEnlargement
    });
  }

  return image.resize({
    width: resize.width,
    height: resize.height,
    fit: resize.mode === "fit" ? "inside" : resize.mode,
    background: resize.background ?? { r: 0, g: 0, b: 0, alpha: 0 },
    withoutEnlargement
  });
}

function applyOutputFormat(image: Sharp, format: ImageFormat, settings: ImageJobSettings): Sharp {
  const quality = settings.compression?.quality ?? settings.format?.quality;
  const effort = settings.format?.effort;
  const lossless = settings.format?.lossless;

  switch (format) {
    case "jpeg":
      return image.flatten({ background: settings.resize?.background ?? "#ffffff" }).jpeg({
        quality: quality ?? 82,
        mozjpeg: true
      });
    case "png":
      return image.png({
        compressionLevel: 9,
        palette: Boolean(quality && quality < 100),
        quality: quality ?? 92
      });
    case "webp":
      return image.webp({ quality: quality ?? 82, effort: effort ?? 5, lossless });
    case "avif":
      return image.avif({ quality: quality ?? 58, effort: effort ?? 4, lossless });
    case "heif":
      return image.heif({ quality: quality ?? 72, effort: effort ?? 4, lossless, compression: "av1" });
    case "tiff":
      return image.tiff({ quality: quality ?? 90 });
    case "gif":
      return image.gif({ colours: 256, effort: 7 });
    default:
      return image.png();
  }
}

async function materializeRgba(image: Sharp): Promise<{ image: Sharp; width: number; height: number }> {
  // Sharp metadata reports input dimensions for pending resize/crop pipelines, so use raw output dimensions without PNG encode/decode.
  const { data, info } = await image
    .toColorspace("srgb")
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  return {
    image: sharp(data, {
      raw: {
        width: info.width,
        height: info.height,
        channels: info.channels as 4
      }
    }),
    width: info.width,
    height: info.height
  };
}

async function applyRounded(image: Sharp, radius: number, background?: string): Promise<Sharp> {
  const base = await materializeRgba(image);
  const { width, height } = base;
  const safeRadius = clampInteger(radius, 0, Math.min(width, height) / 2);
  const mask = Buffer.from(
    `<svg width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><rect x="0" y="0" width="${width}" height="${height}" rx="${safeRadius}" ry="${safeRadius}" fill="#fff"/></svg>`
  );

  let rounded = base.image.composite([{ input: mask, blend: "dest-in" }]);
  if (background) {
    rounded = rounded.flatten({ background });
  }
  return rounded;
}

async function applyWatermark(image: Sharp, settings: ImageJobSettings): Promise<Sharp> {
  const watermark = settings.watermark;
  if (!watermark?.enabled) return image;

  const base = await materializeRgba(image);
  const { width, height } = base;
  const opacity = Math.max(0, Math.min(1, watermark.opacity));
  const margin = Math.max(0, watermark.margin);

  if (watermark.kind === "image") {
    if (!watermark.imagePath) {
      throw new Error("图片水印模式需要先选择水印图片");
    }
    const { effectivePath: watermarkEffectivePath } = await prepareCompatibleImageInput(watermark.imagePath, {
      animated: false,
      limitInputPixels: maxProcessSourcePixels
    });
    const maxOverlayWidth = Math.max(1, Math.round(width * 0.35));
    const maxOverlayHeight = Math.max(1, Math.round(height * 0.35));
    const overlayBase = await sharp(watermarkEffectivePath, {
      animated: false,
      limitInputPixels: maxProcessSourcePixels
    })
      .rotate()
      .resize({
        width: maxOverlayWidth,
        height: maxOverlayHeight,
        fit: "inside",
        withoutEnlargement: true
      })
      .toColorspace("srgb")
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    const overlayPixels = Buffer.from(overlayBase.data);
    for (let index = 3; index < overlayPixels.length; index += 4) {
      overlayPixels[index] = Math.round(overlayPixels[index] * opacity);
    }
    let overlay = sharp(overlayPixels, {
      raw: {
        width: overlayBase.info.width,
        height: overlayBase.info.height,
        channels: overlayBase.info.channels
      }
    });
    if (watermark.rotation) {
      overlay = overlay.rotate(watermark.rotation, { background: { r: 0, g: 0, b: 0, alpha: 0 } });
    }
    const overlayOutput = await overlay.toColorspace("srgb").ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const placement = overlayPlacement(watermark.position, width, height, overlayOutput.info.width, overlayOutput.info.height, margin);
    return base.image.composite([
      {
        input: overlayOutput.data,
        raw: {
          width: overlayOutput.info.width,
          height: overlayOutput.info.height,
          channels: overlayOutput.info.channels as 4
        },
        left: placement.left,
        top: placement.top
      }
    ]);
  }

  const fontSize = Math.max(8, watermark.fontSize);
  const text = escapeXml(watermark.text || "Watermark");
  const x = positionX(watermark.position, width, margin);
  const y = positionY(watermark.position, height, margin);
  const overlay = Buffer.from(`
    <svg width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" xmlns="http://www.w3.org/2000/svg">
      <g opacity="${opacity}" transform="rotate(${watermark.rotation} ${x} ${y})">
        <text x="${x}" y="${y}"
          text-anchor="${textAnchor(watermark.position)}" dominant-baseline="${dominantBaseline(watermark.position)}"
          fill="${safeSvgColor(watermark.color)}" font-family="-apple-system, BlinkMacSystemFont, 'Helvetica Neue', sans-serif"
          font-size="${fontSize}" font-weight="700">${text}</text>
      </g>
    </svg>
  `);
  return base.image.composite([{ input: overlay, blend: "over" }]);
}

function textAnchor(position: WatermarkPosition): "start" | "middle" | "end" {
  if (position.endsWith("west") || position === "west") return "start";
  if (position.endsWith("east") || position === "east") return "end";
  return "middle";
}

function dominantBaseline(position: WatermarkPosition): "hanging" | "middle" | "auto" {
  if (position.startsWith("north") || position === "north") return "hanging";
  if (position.startsWith("south") || position === "south") return "auto";
  return "middle";
}

function positionX(position: WatermarkPosition, width: number, margin: number): number {
  if (position.endsWith("west") || position === "west") return margin;
  if (position.endsWith("east") || position === "east") return width - margin;
  return width / 2;
}

function positionY(position: WatermarkPosition, height: number, margin: number): number {
  if (position.startsWith("north") || position === "north") return margin;
  if (position.startsWith("south") || position === "south") return height - margin;
  return height / 2;
}

function overlayPlacement(
  position: WatermarkPosition,
  canvasWidth: number,
  canvasHeight: number,
  overlayWidth: number,
  overlayHeight: number,
  margin: number
) {
  const left =
    position.endsWith("west") || position === "west"
      ? margin
      : position.endsWith("east") || position === "east"
        ? canvasWidth - overlayWidth - margin
        : Math.round((canvasWidth - overlayWidth) / 2);
  const top =
    position.startsWith("north") || position === "north"
      ? margin
      : position.startsWith("south") || position === "south"
        ? canvasHeight - overlayHeight - margin
        : Math.round((canvasHeight - overlayHeight) / 2);
  return {
    left: clampInteger(left, 0, Math.max(0, canvasWidth - overlayWidth)),
    top: clampInteger(top, 0, Math.max(0, canvasHeight - overlayHeight))
  };
}

async function processOne(
  inputPath: string,
  index: number,
  settings: ImageJobSettings,
  existingPaths: Set<string>
): Promise<ProcessResult> {
  try {
    if (!isSupportedImage(inputPath)) {
      throw new Error("Unsupported image type");
    }

    await ensureDirectory(settings.output.directory);
    const sharpInputOptions = { animated: false, limitInputPixels: maxProcessSourcePixels };
    const { effectivePath } = await prepareCompatibleImageInput(inputPath, sharpInputOptions);
    const initialMetadata = await sharp(effectivePath, sharpInputOptions).metadata();
    if (initialMetadata.format === "gif" && (initialMetadata.pages ?? 1) > 1) {
      throw new Error("暂不支持直接处理多帧 GIF，请先拆分为静态图片或使用 GIF 制作模块");
    }
    const sourceWidth = initialMetadata.autoOrient?.width ?? initialMetadata.width;
    const sourceHeight = initialMetadata.autoOrient?.height ?? initialMetadata.height;
    assertSafeProcessPlan(settings, sourceWidth, sourceHeight);
    let image = sharp(effectivePath, sharpInputOptions).rotate();

    if (settings.flip === "horizontal" || settings.flip === "both") image = image.flop();
    if (settings.flip === "vertical" || settings.flip === "both") image = image.flip();
    if (settings.rotate) {
      image = image.rotate(settings.rotate, {
        background: settings.resize?.background ?? { r: 0, g: 0, b: 0, alpha: 0 }
      });
    }

    image = applyResize(image, settings, sourceWidth, sourceHeight);

    const crop = resolveProcessCropBox(settings, sourceWidth, sourceHeight);
    if (crop) {
      image = image.extract(crop);
    }

    if (settings.border?.enabled && settings.border.width > 0) {
      if (crop) {
        image = (await materializeRgba(image)).image;
      }
      const borderWidth = Math.round(settings.border.width);
      image = image.extend({
        top: borderWidth,
        right: borderWidth,
        bottom: borderWidth,
        left: borderWidth,
        background: settings.border.color
      });
    }

    if (settings.rounded?.enabled && settings.rounded.radius > 0) {
      image = await applyRounded(image, settings.rounded.radius, settings.rounded.background);
    }

    image = await applyWatermark(image, settings);

    const keepMetadata = Boolean(settings.format?.keepMetadata || settings.compression?.keepMetadata);
    if (keepMetadata) {
      image = image.withMetadata();
    }

    const format = outputFormat(settings, inputPath);
    image = applyOutputFormat(image, format, settings);
    const inputStat = await fs.stat(inputPath);
    const { data: encodedBuffer, info: outMetadata } = await image.toBuffer({ resolveWithObject: true });
    const fallback = await decideCompressionFallback({
      eligible: isCompressionFallbackEligible(settings, inputPath, format),
      keepMetadata,
      inputBytes: inputStat.size,
      outputBytes: encodedBuffer.byteLength,
      // 回退写出的是原始文件本身，所以必须检查原始文件（而非 HEIC 兼容中间文件）的元数据。
      sourceHasPrivateMetadata: async () =>
        hasPrivateMetadata(await sharp(inputPath, sharpInputOptions).metadata())
    });
    const outputBuffer = fallback.useOriginal ? await fs.readFile(inputPath) : encodedBuffer;
    const outputPath = buildOutputPath({
      inputPath,
      outputDirectory: settings.output.directory,
      targetFormat: format,
      namingPattern: settings.output.namingPattern,
      index,
      width: outMetadata.width,
      height: outMetadata.height,
      existingPaths,
      overwrite: settings.output.overwrite
    });

    await writeOutputFile(outputPath, outputBuffer, settings.output.overwrite);
    const outputStat = await fs.stat(outputPath);
    return {
      inputPath,
      outputPath,
      ok: true,
      width: outMetadata.width,
      height: outMetadata.height,
      inputBytes: inputStat.size,
      outputBytes: outputStat.size,
      ...(fallback.outputLargerForPrivacy ? { metadataStrippedLarger: true } : {})
    };
  } catch (error) {
    return {
      inputPath,
      outputPath: "",
      ok: false,
      error: error instanceof Error ? error.message : String(error)
    };
  }
}

export async function processImages(
  inputPaths: string[],
  settings: ImageJobSettings,
  onProgress?: (completed: number, total: number, result: ProcessResult) => void
): Promise<ProcessResult[]> {
  const existingPaths = new Set<string>();
  const results: ProcessResult[] = [];
  for (const [index, inputPath] of inputPaths.entries()) {
    const result = await processOne(inputPath, index + 1, settings, existingPaths);
    results.push(result);
    onProgress?.(results.length, inputPaths.length, result);
  }
  return results;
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
