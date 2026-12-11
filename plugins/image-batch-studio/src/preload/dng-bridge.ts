import fs from "node:fs/promises";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { Worker } from "node:worker_threads";
import { isDngExtension } from "../shared/formats";
import {
  buildFileCacheKey,
  dedupeInFlight,
  ensurePrivateDir,
  fileExistsNonEmpty,
  getCompatCacheRoot,
  writeAtomicFile
} from "./compat-cache";
import {
  extractEmbeddedJpegsFromDng,
  scanFallbackJpegs
} from "./dng-jpeg-extractor";
import { maxProcessSourcePixels } from "./processing-limits";
import { sharp } from "./sharp-runtime";

const execFileAsync = promisify(execFile);

export const MAX_DNG_FILE_BYTES = 250 * 1024 * 1024;
export const SIPS_TIMEOUT_MS = 30_000;
export const WASM_DECODE_TIMEOUT_MS = 60_000;

export { extractEmbeddedJpegFromDng } from "./dng-jpeg-extractor";

export class DngWorkerDisposedError extends Error {
  constructor(message = "DNG WASM 解码工作线程已关闭") {
    super(message);
    this.name = "DngWorkerDisposedError";
  }
}

export function isDngPath(filePath: string): boolean {
  return isDngExtension(filePath);
}

interface WorkerDecodeResponse {
  id: number;
  ok: boolean;
  width?: number;
  height?: number;
  channels?: number;
  bits?: number;
  buffer?: ArrayBuffer;
  error?: string;
}

interface PendingWorkerRequest {
  resolve: (value: WorkerDecodeResponse) => void;
  reject: (reason: Error) => void;
  timer: NodeJS.Timeout;
}

let activeWorker: Worker | null = null;
let workerQueueTail: Promise<void> = Promise.resolve();
let disposeGeneration = 0;
let nextRequestId = 1;
const pendingRequests = new Map<number, PendingWorkerRequest>();

function rejectAllPending(error: Error): void {
  for (const [, pending] of pendingRequests) {
    clearTimeout(pending.timer);
    pending.reject(error);
  }
  pendingRequests.clear();
}

async function terminateWorkerInstance(worker: Worker | null): Promise<void> {
  if (!worker) return;
  if (activeWorker === worker) {
    activeWorker = null;
  }
  await worker.terminate().catch(() => undefined);
}

/**
 * 永久关闭当前代次的 Worker：递增代次号以取消所有已在队列中等待的任务，
 * 避免排队任务在插件退出后重新拉起新的 256MB WASM Worker。
 */
export async function disposeDngWorker(): Promise<void> {
  disposeGeneration += 1;
  const worker = activeWorker;
  activeWorker = null;
  rejectAllPending(new DngWorkerDisposedError());
  await terminateWorkerInstance(worker);
}

function getOrCreateWorker(): Worker {
  if (activeWorker) return activeWorker;

  const pkgDir = path.dirname(require.resolve("libraw-wasm/package.json"));
  const workerPath = path.join(__dirname, "libraw-worker.mjs");
  const worker = new Worker(workerPath, {
    workerData: { pkgDir }
  });
  worker.unref();

  worker.on("message", (msg: WorkerDecodeResponse) => {
    const pending = pendingRequests.get(msg.id);
    if (!pending) return;
    pendingRequests.delete(msg.id);
    clearTimeout(pending.timer);
    pending.resolve(msg);
  });

  worker.on("error", (err) => {
    if (activeWorker === worker) activeWorker = null;
    rejectAllPending(err instanceof Error ? err : new Error(String(err)));
  });

  worker.on("exit", (code) => {
    if (activeWorker === worker) activeWorker = null;
    if (pendingRequests.size > 0) {
      rejectAllPending(new Error(`DNG WASM 解码工作线程异常退出 (code=${code})`));
    }
  });

  activeWorker = worker;
  return worker;
}

function toTransferableBytes(rawBytes: Uint8Array): Uint8Array<ArrayBuffer> {
  if (
    rawBytes.byteOffset === 0 &&
    rawBytes.byteLength === rawBytes.buffer.byteLength &&
    rawBytes.buffer instanceof ArrayBuffer
  ) {
    return new Uint8Array(rawBytes.buffer);
  }
  const copy = new Uint8Array(new ArrayBuffer(rawBytes.byteLength));
  copy.set(rawBytes);
  return copy;
}

function runWorkerDecode(
  rawBytes: Uint8Array,
  maxPixels: number,
  timeoutMs: number
): Promise<WorkerDecodeResponse> {
  const enqueuedGeneration = disposeGeneration;

  const task = () =>
    new Promise<WorkerDecodeResponse>((resolve, reject) => {
      if (enqueuedGeneration !== disposeGeneration) {
        reject(new DngWorkerDisposedError());
        return;
      }

      let worker: Worker;
      try {
        worker = getOrCreateWorker();
      } catch (err) {
        reject(err instanceof Error ? err : new Error(String(err)));
        return;
      }

      const id = nextRequestId++;
      const timer = setTimeout(() => {
        pendingRequests.delete(id);
        // 超时重置：等待卡死 Worker 终止后再释放队列，防止新旧 256MB WASM 内存叠加
        void terminateWorkerInstance(worker).finally(() => {
          reject(new Error(`LibRaw WASM 解码超时 (${timeoutMs}ms)`));
        });
      }, timeoutMs);
      timer.unref?.();

      pendingRequests.set(id, { resolve, reject, timer });

      const transferable = toTransferableBytes(rawBytes);
      worker.postMessage(
        {
          id,
          rawBuffer: transferable,
          maxPixels
        },
        [transferable.buffer]
      );
    });

  const chained = workerQueueTail.then(task, task);
  workerQueueTail = chained.then(
    () => undefined,
    () => undefined
  );
  return chained;
}

export async function decodeDngWithWasm(
  sourcePath: string,
  targetTiffPath: string,
  timeoutMs: number = WASM_DECODE_TIMEOUT_MS
): Promise<string> {
  const stat = await fs.stat(sourcePath);
  if (stat.size > MAX_DNG_FILE_BYTES) {
    throw new Error(`DNG 文件体积超过上限 (${Math.round(MAX_DNG_FILE_BYTES / 1024 / 1024)}MB)`);
  }

  const rawBytes = await fs.readFile(sourcePath);
  const response = await runWorkerDecode(rawBytes, maxProcessSourcePixels, timeoutMs);

  if (!response.ok || !response.buffer || !response.width || !response.height) {
    throw new Error(response.error || "LibRaw WASM 未返回有效的图像像素数据");
  }

  const rawChannels = Number(response.channels);
  if (!Number.isInteger(rawChannels) || rawChannels < 1 || rawChannels > 4) {
    throw new Error(`LibRaw WASM 返回了无效通道数：${response.channels}`);
  }
  const channels = rawChannels as 1 | 2 | 3 | 4;
  const pixelInput =
    response.bits === 16
      ? new Uint16Array(response.buffer)
      : new Uint8Array(response.buffer);

  await sharp(pixelInput, {
    raw: {
      width: response.width,
      height: response.height,
      channels
    }
  })
    .tiff({ compression: "lzw" })
    .toFile(targetTiffPath);

  return targetTiffPath;
}

export interface ConvertDngOptions {
  platform?: NodeJS.Platform;
  tempRoot?: string;
  maxFileBytes?: number;
  runSips?: (sourcePath: string, targetPath: string) => Promise<void>;
  decodeWasm?: (sourcePath: string, targetPath: string) => Promise<string>;
  validateJpeg?: (jpegBuffer: Buffer) => Promise<boolean>;
}

async function defaultRunSips(sourcePath: string, targetPath: string): Promise<void> {
  await execFileAsync(
    "/usr/bin/sips",
    ["-s", "format", "tiff", sourcePath, "--out", targetPath],
    { timeout: SIPS_TIMEOUT_MS }
  );
}

async function defaultValidateJpeg(jpegBuffer: Buffer): Promise<boolean> {
  try {
    const metadata = await sharp(jpegBuffer, {
      animated: false,
      limitInputPixels: maxProcessSourcePixels
    }).metadata();
    return Boolean(metadata.width && metadata.height);
  } catch {
    return false;
  }
}

async function findFirstValidEmbeddedJpeg(
  rawBuffer: Buffer,
  validateJpeg: (jpegBuffer: Buffer) => Promise<boolean>
): Promise<Buffer | null> {
  const checked = new Set<string>();
  const primaryCandidates = extractEmbeddedJpegsFromDng(rawBuffer);

  for (const candidate of primaryCandidates) {
    const key = `${candidate.byteOffset}:${candidate.byteLength}`;
    checked.add(key);
    if (candidate.length > 0 && (await validateJpeg(candidate))) {
      return candidate;
    }
  }

  // 若 IFD 大候选（如单条带 Lossless JPEG RAW）校验均未通过，二次补跑全文件段扫描
  for (const candidate of scanFallbackJpegs(rawBuffer)) {
    const key = `${candidate.byteOffset}:${candidate.byteLength}`;
    if (checked.has(key)) continue;
    checked.add(key);
    if (candidate.length > 0 && (await validateJpeg(candidate))) {
      return candidate;
    }
  }

  return null;
}

/**
 * 将 DNG 转换为 Sharp 可处理的兼容图像（缓存至插件临时目录，并发去重 + 原子写入）：
 * - macOS: 优先使用系统原生 /usr/bin/sips 转为无损 TIFF，失败后降级 WASM 与内嵌 JPEG
 * - Windows / 其他平台: 优先使用隔离 Worker 中的 LibRaw WASM 解码为无损 TIFF，失败后降级提取并校验内嵌 JPEG 预览图
 */
export async function convertDngToCompatibleImage(
  sourcePath: string,
  options: ConvertDngOptions = {}
): Promise<string> {
  const platform = options.platform ?? process.platform;
  const tempRoot = options.tempRoot ?? getCompatCacheRoot();
  const maxFileBytes = options.maxFileBytes ?? MAX_DNG_FILE_BYTES;
  const runSips = options.runSips ?? defaultRunSips;
  const decodeWasm = options.decodeWasm ?? decodeDngWithWasm;
  const validateJpeg = options.validateJpeg ?? defaultValidateJpeg;

  const stat = await fs.stat(sourcePath);
  if (stat.size > maxFileBytes) {
    throw new Error(`DNG 文件体积超过上限 (${Math.round(maxFileBytes / 1024 / 1024)}MB)：${sourcePath}`);
  }

  const hash = buildFileCacheKey(sourcePath, stat);
  const tempDir = path.join(tempRoot, "dng_compat");
  const dedupeKey = `dng:${tempDir}:${hash}`;

  return dedupeInFlight(dedupeKey, async () => {
    await ensurePrivateDir(tempDir);

    const targetTiffPath = path.join(tempDir, `${hash}.tiff`);
    const targetJpegPath = path.join(tempDir, `${hash}.jpg`);

    if (await fileExistsNonEmpty(targetTiffPath)) {
      return targetTiffPath;
    }
    if (await fileExistsNonEmpty(targetJpegPath)) {
      return targetJpegPath;
    }

    if (platform === "darwin") {
      try {
        return await writeAtomicFile(targetTiffPath, async (tmpPath) => {
          await runSips(sourcePath, tmpPath);
        });
      } catch (sipsErr) {
        console.warn("sips 转换 DNG 失败，尝试 WASM/内嵌预览降级:", sipsErr);
      }
    }

    // Windows 及其他平台（或 macOS sips 失败时）：优先隔离 Worker 的 LibRaw WASM 解码
    try {
      return await writeAtomicFile(targetTiffPath, async (tmpPath) => {
        await decodeWasm(sourcePath, tmpPath);
      });
    } catch (wasmErr) {
      if (wasmErr instanceof DngWorkerDisposedError) {
        throw wasmErr;
      }
      console.warn("LibRaw WASM 解码 DNG 失败，尝试提取内嵌 JPEG 预览图:", wasmErr);
    }

    // 兜底：按体积降序校验内嵌 JPEG 预览图（含全文件段扫描二次兜底），取最大有效候选并原子落盘
    const rawBuffer = await fs.readFile(sourcePath);
    const embeddedJpeg = await findFirstValidEmbeddedJpeg(rawBuffer, validateJpeg);
    if (embeddedJpeg) {
      return await writeAtomicFile(targetJpegPath, async (tmpPath) => {
        await fs.writeFile(tmpPath, embeddedJpeg);
      });
    }

    throw new Error(`无法解码 DNG 图像（WASM 解码失败且未找到有效的内嵌 JPEG 预览）：${sourcePath}`);
  });
}
