import { spawn as nodeSpawn } from "node:child_process";
import { stat as nodeStat, writeFile as nodeWriteFile } from "node:fs/promises";
import path from "node:path";

import type { OcrProcess, OcrSpawn } from "./ocr";
import type { NativeImageApi } from "./thumbnail";

export type ImageRotationInput = Readonly<{
  sourcePath: string;
  destinationPath: string;
  quarterTurns: -1 | 1;
}>;

export type ImageRotationOptions = Readonly<{
  platform?: NodeJS.Platform;
  spawn?: OcrSpawn;
  stat?: (path: string) => Promise<Readonly<{ isFile(): boolean; size?: number }>>;
  writeFile?: (path: string, data: Uint8Array) => Promise<void>;
  nativeImage?: NativeImageApi;
  timeoutMs?: number;
}>;

const DEFAULT_TIMEOUT_MS = 15_000;
const MAX_PROCESS_OUTPUT_BYTES = 64 * 1_024;

function defaultSpawn(...args: Parameters<OcrSpawn>): OcrProcess {
  return nodeSpawn(args[0], [...args[1]], {
    shell: false,
    stdio: ["pipe", "pipe", "pipe"],
  }) as OcrProcess;
}

/**
 * Rotate a tightly packed 4-byte-per-pixel bitmap buffer by +90° (1) or -90° (-1).
 */
export function rotateBitmapPixels(
  bitmap: Uint8Array,
  width: number,
  height: number,
  quarterTurns: -1 | 1,
): Readonly<{ buffer: Buffer; width: number; height: number }> {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
    throw new RangeError("Image bitmap dimensions must be positive integers");
  }
  const pixelCount = width * height;
  const expectedBytes = pixelCount * 4;
  if (bitmap.byteLength < expectedBytes) {
    throw new RangeError("Image bitmap buffer is smaller than its dimensions");
  }
  const output = Buffer.allocUnsafe(expectedBytes);
  const alignedSource =
    bitmap.byteOffset % 4 === 0
      ? new Uint32Array(bitmap.buffer, bitmap.byteOffset, pixelCount)
      : new Uint32Array(Uint8Array.from(bitmap.subarray(0, expectedBytes)).buffer);
  const dst = new Uint32Array(output.buffer, output.byteOffset, pixelCount);
  const nextWidth = height;
  const nextHeight = width;

  if (quarterTurns === 1) {
    for (let y = 0; y < height; y += 1) {
      const rowOffset = y * width;
      const dstCol = height - 1 - y;
      for (let x = 0; x < width; x += 1) {
        dst[x * nextWidth + dstCol] = alignedSource[rowOffset + x]!;
      }
    }
  } else {
    for (let y = 0; y < height; y += 1) {
      const rowOffset = y * width;
      for (let x = 0; x < width; x += 1) {
        dst[(width - 1 - x) * nextWidth + y] = alignedSource[rowOffset + x]!;
      }
    }
  }
  return { buffer: output, width: nextWidth, height: nextHeight };
}

async function tryRotateWithNativeImage(
  input: ImageRotationInput,
  nativeImage: NativeImageApi | undefined,
  writeFile: (path: string, data: Uint8Array) => Promise<void>,
): Promise<boolean> {
  if (nativeImage === undefined || typeof nativeImage.createFromBitmap !== "function") {
    return false;
  }
  const image = nativeImage.createFromPath(input.sourcePath);
  if (image.isEmpty() || typeof image.toBitmap !== "function" || typeof image.getSize !== "function") {
    return false;
  }
  const { width, height } = image.getSize();
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
    return false;
  }
  const bitmap = image.toBitmap();
  if (bitmap.byteLength < width * height * 4) {
    return false;
  }
  const rotated = rotateBitmapPixels(bitmap, width, height, input.quarterTurns);
  const nextImage = nativeImage.createFromBitmap(rotated.buffer, {
    width: rotated.width,
    height: rotated.height,
  });
  if (nextImage.isEmpty() || typeof nextImage.toPNG !== "function") {
    return false;
  }
  const png = nextImage.toPNG();
  if (png.byteLength === 0) return false;
  await writeFile(input.destinationPath, png);
  return true;
}

function isMissingCommandError(error: unknown): boolean {
  return (
    error !== null &&
    typeof error === "object" &&
    "code" in error &&
    (error as { code?: unknown }).code === "ENOENT"
  );
}

function runProcess(
  spawn: OcrSpawn,
  command: string,
  args: readonly string[],
  timeoutMs: number,
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    let child: OcrProcess;
    try {
      child = spawn(command, args, { shell: false, stdio: ["pipe", "pipe", "pipe"] });
    } catch (error) {
      reject(error);
      return;
    }
    let settled = false;
    let outputBytes = 0;
    const stderr: Buffer[] = [];
    const finish = (callback: () => void): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      callback();
    };
    const timer = setTimeout(() => {
      child.kill();
      finish(() => reject(new Error(`Image rotation timed out after ${timeoutMs} ms`)));
    }, timeoutMs);
    const collect = (chunk: unknown, target?: Buffer[]): void => {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
      outputBytes += buffer.length;
      if (outputBytes > MAX_PROCESS_OUTPUT_BYTES) {
        child.kill();
        finish(() => reject(new RangeError("Image rotation process output exceeds 64 KiB")));
        return;
      }
      target?.push(buffer);
    };
    child.stdout.on("data", (chunk) => collect(chunk));
    child.stderr.on("data", (chunk) => collect(chunk, stderr));
    child.on("error", (error) => finish(() => reject(error)));
    child.on("close", (code) => {
      finish(() => {
        if (code === 0) {
          resolve();
          return;
        }
        const message = Buffer.concat(stderr).toString("utf8").trim();
        reject(new Error(message || `Image rotation exited with code ${code}`));
      });
    });
    child.stdin.end();
  });
}

function buildWindowsPowerShellRotateArgs(input: ImageRotationInput): readonly string[] {
  const rotateMode = input.quarterTurns > 0 ? "Rotate90FlipNone" : "Rotate270FlipNone";
  const escapedSource = input.sourcePath.replace(/'/gu, "''");
  const escapedDest = input.destinationPath.replace(/'/gu, "''");
  const script =
    `Add-Type -AssemblyName System.Drawing; ` +
    `$img = [System.Drawing.Image]::FromFile('${escapedSource}'); ` +
    `try { $img.RotateFlip([System.Drawing.RotateFlipType]::${rotateMode}); ` +
    `$img.Save('${escapedDest}', [System.Drawing.Imaging.ImageFormat]::Png) } ` +
    `finally { $img.Dispose() }`;
  return ["-NoProfile", "-NonInteractive", "-Command", script];
}

export async function rotateImageFile(
  input: ImageRotationInput,
  options: ImageRotationOptions = {},
): Promise<void> {
  if (!path.isAbsolute(input.sourcePath) || !path.isAbsolute(input.destinationPath)) {
    throw new TypeError("Image rotation paths must be absolute");
  }
  if (input.sourcePath === input.destinationPath) {
    throw new TypeError("Image rotation must write to a separate destination");
  }
  if (input.quarterTurns !== -1 && input.quarterTurns !== 1) {
    throw new RangeError("Image rotation must be -1 or 1 quarter turn");
  }
  if (path.extname(input.destinationPath).toLowerCase() !== ".png") {
    throw new TypeError("Image rotation destination must use PNG");
  }
  const stat = options.stat ?? nodeStat;
  const source = await stat(input.sourcePath);
  if (!source.isFile()) {
    throw new TypeError("Image rotation source must be a file");
  }
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new RangeError("Image rotation timeout must be finite and positive");
  }

  const writeFile = options.writeFile ?? ((filePath: string, data: Uint8Array) => nodeWriteFile(filePath, data));
  if (await tryRotateWithNativeImage(input, options.nativeImage, writeFile)) {
    const destination = await stat(input.destinationPath);
    if (!destination.isFile()) {
      throw new TypeError("Image rotation did not create an output file");
    }
    return;
  }

  const spawn = options.spawn ?? defaultSpawn;
  const degrees = input.quarterTurns > 0 ? "90" : "-90";
  const platform = options.platform ?? process.platform;
  const command =
    platform === "darwin"
      ? "/usr/bin/sips"
      : platform === "win32"
        ? "magick.exe"
        : platform === "linux"
          ? "magick"
          : undefined;
  if (command === undefined) {
    throw new Error("当前平台不支持图片旋转");
  }
  const args =
    platform === "darwin"
      ? [
          "--rotate",
          degrees,
          "--setProperty",
          "format",
          "png",
          input.sourcePath,
          "--out",
          input.destinationPath,
        ]
      : [
          input.sourcePath,
          "-rotate",
          degrees,
          `png:${input.destinationPath}`,
        ];

  try {
    await runProcess(spawn, command, args, timeoutMs);
  } catch (error) {
    if (platform === "win32" && isMissingCommandError(error)) {
      await runProcess(spawn, "powershell.exe", buildWindowsPowerShellRotateArgs(input), timeoutMs);
    } else {
      throw error;
    }
  }

  const destination = await stat(input.destinationPath);
  if (!destination.isFile()) {
    throw new TypeError("Image rotation did not create an output file");
  }
}
