import fs from "node:fs/promises";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { isHeicExtension } from "../shared/formats";
import {
  buildFileCacheKey,
  dedupeInFlight,
  ensurePrivateDir,
  fileExistsNonEmpty,
  getCompatCacheRoot,
  writeAtomicFile
} from "./compat-cache";

const execFileAsync = promisify(execFile);
const SIPS_TIMEOUT_MS = 30_000;

export function isHeicPath(filePath: string): boolean {
  return isHeicExtension(filePath);
}

export function isHeicSecurityLimitError(error: unknown): boolean {
  if (!error) return false;
  const msg = error instanceof Error ? error.message : String(error);
  return /security limit/i.test(msg) || (/heif/i.test(msg) && /corrupt header/i.test(msg));
}

/**
 * 转换有安全限制或异常的 HEIC 文件为临时无损 TIFF。
 * 在 macOS 上优先利用系统底层原生 `/usr/bin/sips`，无 16 引用数限制且极速无损。
 */
export async function convertHeicToCompatibleTiff(
  sourcePath: string,
  tempRoot: string = getCompatCacheRoot()
): Promise<string> {
  const stat = await fs.stat(sourcePath);
  const hash = buildFileCacheKey(sourcePath, stat);
  const tempDir = path.join(tempRoot, "heic_compat");
  const dedupeKey = `heic:${tempDir}:${hash}`;

  return dedupeInFlight(dedupeKey, async () => {
    await ensurePrivateDir(tempDir);
    const targetPath = path.join(tempDir, `${hash}.tiff`);

    if (await fileExistsNonEmpty(targetPath)) {
      return targetPath;
    }

    if (process.platform === "darwin") {
      try {
        return await writeAtomicFile(targetPath, async (tmpPath) => {
          await execFileAsync(
            "/usr/bin/sips",
            ["-s", "format", "tiff", sourcePath, "--out", tmpPath],
            { timeout: SIPS_TIMEOUT_MS }
          );
        });
      } catch (sipsErr) {
        console.warn("sips 转换 HEIC 失败，尝试其他降级方案:", sipsErr);
      }
    }

    throw new Error(`无法解码 HEIC 图像（受到底层 libheif 安全限制且未找到兼容转换器）：${sourcePath}`);
  });
}
