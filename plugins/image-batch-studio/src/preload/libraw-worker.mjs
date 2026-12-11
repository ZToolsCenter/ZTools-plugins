import fs from "node:fs/promises";
import path from "node:path";
import { parentPort, workerData } from "node:worker_threads";
import { pathToFileURL } from "node:url";

const DEFAULT_MAX_PIXELS = 60_000_000;
let modulePromise = null;

function formatError(err) {
  if (err instanceof Error && err.message) return err.message;
  if (err && typeof err === "object" && "excPtr" in err) {
    return "LibRaw WASM 无法解码该 RAW 文件";
  }
  return String(err);
}

async function getLibRawModule() {
  if (!modulePromise) {
    modulePromise = (async () => {
      const pkgDir = workerData?.pkgDir;
      if (!pkgDir || typeof pkgDir !== "string") {
        throw new Error("缺少 libraw-wasm 模块路径");
      }
      const jsPath = path.join(pkgDir, "dist", "libraw.js");
      const wasmPath = path.join(pkgDir, "dist", "libraw.wasm");
      const wasmBinary = await fs.readFile(wasmPath);
      const { default: createLibRaw } = await import(pathToFileURL(jsPath).href);
      return createLibRaw({ wasmBinary });
    })().catch((err) => {
      modulePromise = null;
      throw err;
    });
  }
  return modulePromise;
}

if (parentPort) {
  parentPort.on("message", async (message) => {
    const { id, rawBuffer, maxPixels } = message ?? {};
    let decoder = null;
    try {
      const mod = await getLibRawModule();
      decoder = new mod.LibRaw();

      const bytes = rawBuffer instanceof Uint8Array ? rawBuffer : new Uint8Array(rawBuffer);
      await decoder.open(bytes, {
        useCameraWb: true,
        outputBps: 8,
        halfSize: false
      });

      const decoded = await decoder.imageData();
      if (!decoded || !decoded.data || !decoded.width || !decoded.height) {
        throw new Error("LibRaw WASM 未返回有效的图像像素数据");
      }

      const width = Number(decoded.width);
      const height = Number(decoded.height);
      const channels = Number(decoded.colors) || 3;
      const bits = Number(decoded.bits) || 8;

      if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1) {
        throw new Error(`LibRaw WASM 返回了无效尺寸：${width}×${height}`);
      }
      const effectiveMaxPixels =
        Number.isFinite(maxPixels) && maxPixels > 0 ? maxPixels : DEFAULT_MAX_PIXELS;
      if (width * height > effectiveMaxPixels) {
        throw new Error(`RAW 图像像素过大：${width}×${height}`);
      }
      if (channels < 1 || channels > 4) {
        throw new Error(`LibRaw WASM 返回了不支持的通道数：${channels}`);
      }
      if (bits !== 8 && bits !== 16) {
        throw new Error(`LibRaw WASM 返回了不支持的位深：${bits}`);
      }

      const bytesPerSample = bits === 16 ? 2 : 1;
      const expectedBytes = width * height * channels * bytesPerSample;
      const view = new Uint8Array(
        decoded.data.buffer,
        decoded.data.byteOffset,
        decoded.data.byteLength
      );
      if (view.byteLength < expectedBytes) {
        throw new Error("LibRaw WASM 返回的像素缓冲区长度不足");
      }

      // 在释放 Embind C++ 对象前拷贝为独立的非共享 ArrayBuffer，防止释放后悬空读取及 SharedArrayBuffer 传输报错
      const ownedPixels = new Uint8Array(expectedBytes);
      ownedPixels.set(view.subarray(0, expectedBytes));

      parentPort.postMessage(
        {
          id,
          ok: true,
          width,
          height,
          channels,
          bits,
          buffer: ownedPixels.buffer
        },
        [ownedPixels.buffer]
      );
    } catch (err) {
      parentPort.postMessage({
        id,
        ok: false,
        error: formatError(err)
      });
    } finally {
      if (decoder && typeof decoder.delete === "function") {
        try {
          decoder.delete();
        } catch {
          // ignore cleanup failure
        }
      }
    }
  });
}
