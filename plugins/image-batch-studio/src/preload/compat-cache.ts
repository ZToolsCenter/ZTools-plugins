import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

let configuredCompatCacheRoot: string | null = null;
const inFlightTasks = new Map<string, Promise<unknown>>();

export function setCompatCacheRoot(rootDir: string | null): void {
  configuredCompatCacheRoot = rootDir && rootDir.trim() ? path.resolve(rootDir) : null;
}

export function getCompatCacheRoot(): string {
  return configuredCompatCacheRoot ?? path.join(os.tmpdir(), "image-batch-studio-compat");
}

export function buildFileCacheKey(
  filePath: string,
  stat: { size: number; mtimeMs: number }
): string {
  return crypto
    .createHash("sha256")
    .update(`${path.resolve(filePath)}:${stat.size}:${stat.mtimeMs}`)
    .digest("hex")
    .slice(0, 32);
}

export async function ensurePrivateDir(dirPath: string): Promise<void> {
  await fs.mkdir(dirPath, { recursive: true, mode: 0o700 });
}

export async function fileExistsNonEmpty(filePath: string): Promise<boolean> {
  try {
    const stat = await fs.stat(filePath);
    return stat.isFile() && stat.size > 0;
  } catch {
    return false;
  }
}

/**
 * 写入同目录临时文件并在成功校验非空后原子重命名至目标路径，
 * 避免半成品文件污染缓存或被并发读到。
 */
export async function writeAtomicFile(
  targetPath: string,
  writer: (tempPath: string) => Promise<void>
): Promise<string> {
  const ext = path.extname(targetPath);
  const base = ext ? targetPath.slice(0, -ext.length) : targetPath;
  const tempPath = `${base}.${process.pid}.${crypto.randomUUID()}.tmp${ext}`;
  try {
    await writer(tempPath);
    if (!(await fileExistsNonEmpty(tempPath))) {
      throw new Error(`临时文件写入结果为空：${targetPath}`);
    }
    try {
      await fs.rename(tempPath, targetPath);
    } catch (renameErr) {
      // Windows 下目标已被并发写入且只读/占用时，如果目标已有效则复用并清理临时文件
      if (await fileExistsNonEmpty(targetPath)) {
        await fs.rm(tempPath, { force: true }).catch(() => undefined);
        return targetPath;
      }
      throw renameErr;
    }
    return targetPath;
  } catch (err) {
    await fs.rm(tempPath, { force: true }).catch(() => undefined);
    throw err;
  }
}

/**
 * 合并同一 key 的并发异步任务，避免重复解码和文件写入竞争。
 */
export function dedupeInFlight<T>(key: string, task: () => Promise<T>): Promise<T> {
  const existing = inFlightTasks.get(key) as Promise<T> | undefined;
  if (existing) return existing;

  const promise = Promise.resolve()
    .then(task)
    .finally(() => {
      if (inFlightTasks.get(key) === promise) {
        inFlightTasks.delete(key);
      }
    });
  inFlightTasks.set(key, promise);
  return promise;
}
