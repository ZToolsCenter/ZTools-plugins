import fs from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type {
  GifOptions,
  ImageJobSettings,
  MergeImagesOptions,
  SharpRuntimeProgress,
  SourceFile
} from "../shared/types";
import { renderShareCard } from "./share-card";
import type { ShareSettings } from "../shared/share-card";
import { imageDataUrlToBuffer } from "./data-url";
import { createGif, mergeImages, mergePdfs, processImages } from "./processor";
import { discoverFiles, type DiscoveredFiles, isBrowserRenderableImage, isImagePath } from "./file-discovery";
import { hostCompatibility } from "../shared/host-compatibility";
import { requestZToolsScreenCapture } from "../shared/ztools-screen-capture";
import { SUPPORTED_IMPORT_EXTENSIONS, WATERMARK_IMAGE_EXTENSIONS } from "../shared/formats";
import { createFileDragGrantStore } from "./file-drag-grants";
import {
  buildFileCacheKey,
  dedupeInFlight,
  ensurePrivateDir,
  fileExistsNonEmpty,
  setCompatCacheRoot,
  writeAtomicFile
} from "./compat-cache";
import { disposeDngWorker } from "./dng-bridge";
import { prepareCompatibleImageInput } from "./image-compat-bridge";
import {
  installSharpRuntime,
  sharp,
  sharpRuntimeStatus
} from "./sharp-runtime";

declare global {
  interface Window {
    ztools: any;
    services: typeof services;
  }
}

const electron = require("electron");
const { shell, webUtils } = electron;

const initialHostCompatibility = hostCompatibility(window.ztools);
const tempRoot = initialHostCompatibility.supported
  ? path.join(getZToolsPath("temp"), "image-batch-studio")
  : "";
if (tempRoot) {
  setCompatCacheRoot(tempRoot);
}
const dragGrants = createFileDragGrantStore();

function getZToolsPath(name: string): string {
  if (typeof window !== "undefined" && window.ztools?.getPath) {
    return window.ztools.getPath(name);
  }
  const os = require("node:os");
  if (name === "temp") return os.tmpdir();
  if (name === "desktop") return path.join(os.homedir(), "Desktop");
  return os.homedir();
}

function payloadPaths(payload: unknown): string[] {
  if (!Array.isArray(payload)) return [];
  return payload
    .map((item: any) => item?.path || item?.filePath || item)
    .filter((item): item is string => typeof item === "string" && item.length > 0);
}

async function imagePayloadToFile(payload: unknown): Promise<string[]> {
  if (typeof payload !== "string" || !payload.startsWith("data:image/")) return [];
  await fs.mkdir(tempRoot, { recursive: true });
  const image = imageDataUrlToBuffer(payload);
  const filePath = path.join(tempRoot, `pasted-${Date.now()}.${image.ext}`);
  await fs.writeFile(filePath, image.buffer);
  return [filePath];
}

async function captureScreenToFile(): Promise<{ paths: string[]; bounds?: unknown }> {
  const capture = await requestZToolsScreenCapture(window.ztools);
  return { paths: await imagePayloadToFile(capture.image), bounds: capture.bounds };
}

async function resolveLaunchFiles(action: any): Promise<DiscoveredFiles> {
  const directPaths = payloadPaths(action?.payload);
  const imagePaths = action?.type === "img" ? await imagePayloadToFile(action?.payload) : [];
  if (directPaths.length > 0 || imagePaths.length > 0) await ensureSharpRuntime();
  const files = await discoverFiles([...directPaths, ...imagePaths]);
  return attachPreviewUrls(files);
}

const previewSources = new Set<string>();
let shareEntry = false;
const previewCache = new Map<string, string>();

async function getPreviewUrl(filePath: string): Promise<string> {
  if (isBrowserRenderableImage(filePath)) {
    return pathToFileURL(filePath).toString();
  }

  try {
    const stat = await fs.stat(filePath);
    const cacheKey = buildFileCacheKey(filePath, stat);
    const cached = previewCache.get(cacheKey);
    if (cached) return cached;

    const previewDir = path.join(tempRoot, "previews");
    const previewFilePath = path.join(previewDir, `${cacheKey}.jpg`);

    const resolvedPath = await dedupeInFlight(`preview:${previewFilePath}`, async () => {
      await ensurePrivateDir(previewDir);
      if (await fileExistsNonEmpty(previewFilePath)) {
        return previewFilePath;
      }
      const { effectivePath } = await prepareCompatibleImageInput(filePath);
      return writeAtomicFile(previewFilePath, async (tmpPath) => {
        await sharp(effectivePath)
          .rotate()
          .resize({
            width: 1600,
            height: 1600,
            fit: "inside",
            withoutEnlargement: true
          })
          .jpeg({ quality: 80 })
          .toFile(tmpPath);
      });
    });

    const url = pathToFileURL(resolvedPath).toString();
    previewCache.set(cacheKey, url);
    return url;
  } catch (error) {
    console.error("生成预览图失败:", error);
    return pathToFileURL(filePath).toString();
  }
}

async function attachPreviewUrls(files: DiscoveredFiles): Promise<DiscoveredFiles> {
  const withPreviews = (await Promise.all(
    files.map(async (file) => {
      if (file.type === "image") {
        previewSources.add(file.path);
        return {
          ...file,
          previewUrl: await getPreviewUrl(file.path)
        };
      }
      return file;
    })
  )) as DiscoveredFiles;
  if (files.truncated) {
    Object.defineProperty(withPreviews, "truncated", { value: true, enumerable: false });
  }
  if (files.skippedCount && files.skippedCount > 0) {
    Object.defineProperty(withPreviews, "skippedCount", {
      value: files.skippedCount,
      enumerable: false
    });
  }
  return withPreviews;
}

function dispatchRuntimeProgress(progress: SharpRuntimeProgress) {
  window.dispatchEvent(new CustomEvent("image-batch-runtime-progress", { detail: progress }));
}

async function ensureSharpRuntime() {
  const current = await sharpRuntimeStatus();
  if (current.state === "ready") return current;
  if (current.state === "unsupported") {
    throw new Error(`当前平台暂不支持图像运行组件：${current.target}`);
  }
  const installed = await installSharpRuntime(dispatchRuntimeProgress);
  window.dispatchEvent(new CustomEvent("image-batch-runtime-status", { detail: installed }));
  if (installed.state !== "ready") {
    throw new Error(installed.error || "图像运行组件安装失败");
  }
  return installed;
}

async function notifyEnter(action: any) {
  const enteringShare = action?.code === "share-card";
  shareEntry = enteringShare;
  const files = await resolveLaunchFiles(action);
  if (enteringShare || files.length > 0 || (files.skippedCount ?? 0) > 0) {
    window.dispatchEvent(new CustomEvent("image-batch-enter", { detail: { files, action } }));
  }
}

const services = {
  isShareEntry() {
    return shareEntry;
  },

  async previewShareCard(filePath: string, settings: ShareSettings) {
    if (!previewSources.has(filePath)) throw new Error("请先导入要预览的图片");
    const { png } = await renderShareCard(filePath, settings);
    return `data:image/png;base64,${png.toString("base64")}`;
  },

  async handlePluginEnter(action: any) {
    if (!initialHostCompatibility.supported) return;
    await notifyEnter(action);
  },

  async resolveFiles(paths: string[]) {
    if (paths.length > 0) await ensureSharpRuntime();
    const files = await discoverFiles(paths);
    return attachPreviewUrls(files);
  },

  runtimeStatus() {
    return sharpRuntimeStatus();
  },

  async installRuntime() {
    const status = await installSharpRuntime(dispatchRuntimeProgress);
    window.dispatchEvent(new CustomEvent("image-batch-runtime-status", { detail: status }));
    return status;
  },

  async processImages(paths: string[], settings: ImageJobSettings) {
    await ensureSharpRuntime();
    const results = await processImages(paths, settings, (completed, total, result) => {
      window.dispatchEvent(
        new CustomEvent("image-batch-progress", {
          detail: { completed, total, result }
        })
      );
    });
    await dragGrants.grantMany(results.filter(result => result.ok && result.outputPath).map(result => result.outputPath));
    return results;
  },

  async mergePdfs(paths: string[], outputPath: string) {
    const output = await mergePdfs(paths, outputPath);
    await dragGrants.grant(output);
    return output;
  },

  async mergeImages(paths: string[], outputPath: string, options: MergeImagesOptions) {
    await ensureSharpRuntime();
    const output = await mergeImages(paths, outputPath, options);
    await dragGrants.grant(output);
    return output;
  },

  async createGif(paths: string[], outputPath: string, options: GifOptions) {
    await ensureSharpRuntime();
    const output = await createGif(paths, outputPath, options);
    await dragGrants.grant(output);
    return output;
  },

  async chooseFiles() {
    const paths = window.ztools.showOpenDialog({
      properties: ["openFile", "multiSelections"],
      filters: [
        { name: "Images and PDFs", extensions: [...SUPPORTED_IMPORT_EXTENSIONS] }
      ]
    });
    if (!paths?.length) return [];
    await ensureSharpRuntime();
    const files = await discoverFiles(paths);
    return attachPreviewUrls(files);
  },

  async captureScreen() {
    const capture = await captureScreenToFile();
    if (!capture.paths.length) return [];
    await ensureSharpRuntime();
    const files = await discoverFiles(capture.paths);
    const filesWithPreview = await attachPreviewUrls(files);
    window.dispatchEvent(new CustomEvent("image-batch-screen-capture", { detail: { bounds: capture.bounds, files: filesWithPreview } }));
    return filesWithPreview;
  },

  canCaptureScreen() {
    return typeof window.ztools?.screenCapture === "function";
  },

  async chooseDirectory() {
    const paths = window.ztools.showOpenDialog({
      properties: ["openDirectory", "createDirectory"]
    });
    return paths?.[0];
  },

  async chooseWatermarkImage() {
    const paths = window.ztools.showOpenDialog({
      properties: ["openFile"],
      filters: [{ name: "Images", extensions: [...WATERMARK_IMAGE_EXTENSIONS] }]
    });
    const imagePath = paths?.[0];
    if (!imagePath) return undefined;
    await ensureSharpRuntime();
    const previewUrl = await getPreviewUrl(imagePath);
    return { imagePath, previewUrl };
  },

  async getPreviewUrl(filePath: string) {
    await ensureSharpRuntime();
    return getPreviewUrl(filePath);
  },

  async savePath(defaultPath: string, extensions: string[]) {
    return window.ztools.showSaveDialog({
      defaultPath,
      filters: [{ name: extensions.join(", ").toUpperCase(), extensions }]
    });
  },

  getDefaultOutputDirectory() {
    return path.join(getZToolsPath("desktop"), "ZTools 图片批处理");
  },

  fileUrl(filePath: string) {
    return pathToFileURL(filePath).toString();
  },

  getPathForFile(file: File) {
    if (window.ztools?.getPathForFile) return window.ztools.getPathForFile(file);
    return webUtils.getPathForFile(file);
  },

  reveal(filePath: string) {
    shell.showItemInFolder(filePath);
  },

  hostCompatibility() {
    return initialHostCompatibility;
  },

  canStartDrag() {
    return typeof window.ztools?.startDrag === "function";
  },

  async startDrag(paths: string[] | string) {
    if (typeof window.ztools?.startDrag !== "function") throw new Error("请升级到 ZTools 3.2.0 以拖出文件。");
    const values = await dragGrants.consume(paths);
    await Promise.resolve(window.ztools.startDrag(values.length === 1 ? values[0] : values));
  }
};

window.services = services;

if (initialHostCompatibility.supported && window.ztools?.onPluginEnter) {
  window.ztools.onPluginEnter((action: any) => {
    services.handlePluginEnter(action).catch((error: unknown) => {
      window.ztools.showNotification?.(error instanceof Error ? error.message : String(error));
    });
  });
}

if (initialHostCompatibility.supported && window.ztools?.onPluginOut) {
  window.ztools.onPluginOut(async (isKill: boolean) => {
    if (!isKill) return;
    dragGrants.clear();
    previewCache.clear();
    previewSources.clear();
    await disposeDngWorker();
    await fs.rm(tempRoot, { recursive: true, force: true }).catch(() => undefined);
  });
}
