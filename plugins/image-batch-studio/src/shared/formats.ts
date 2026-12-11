export const SUPPORTED_IMAGE_EXTENSIONS = [
  "jpg",
  "jpeg",
  "png",
  "webp",
  "avif",
  "heif",
  "heic",
  "tif",
  "tiff",
  "dng",
  "gif"
] as const;

export const WATERMARK_IMAGE_EXTENSIONS = [
  "jpg",
  "jpeg",
  "png",
  "webp",
  "avif",
  "heif",
  "heic",
  "tif",
  "tiff",
  "dng"
] as const;

export const SUPPORTED_IMPORT_EXTENSIONS = [...SUPPORTED_IMAGE_EXTENSIONS, "pdf"] as const;

export const BROWSER_RENDERABLE_EXTENSIONS = ["jpg", "jpeg", "png", "webp", "gif"] as const;

const supportedImageSet = new Set<string>(SUPPORTED_IMAGE_EXTENSIONS);
const browserRenderableSet = new Set<string>(BROWSER_RENDERABLE_EXTENSIONS);

export function extensionWithoutDot(filePath: string): string {
  const lastSlash = Math.max(filePath.lastIndexOf("/"), filePath.lastIndexOf("\\"));
  const fileName = lastSlash >= 0 ? filePath.slice(lastSlash + 1) : filePath;
  const dot = fileName.lastIndexOf(".");
  if (dot <= 0) return "";
  return fileName.slice(dot + 1).toLowerCase();
}

export function isSupportedImageExtension(filePath: string): boolean {
  return supportedImageSet.has(extensionWithoutDot(filePath));
}

export function isBrowserRenderableImageExtension(filePath: string): boolean {
  return browserRenderableSet.has(extensionWithoutDot(filePath));
}

export function isPdfExtension(filePath: string): boolean {
  return extensionWithoutDot(filePath) === "pdf";
}

export function isHeicExtension(filePath: string): boolean {
  const ext = extensionWithoutDot(filePath);
  return ext === "heic" || ext === "heif";
}

export function isDngExtension(filePath: string): boolean {
  return extensionWithoutDot(filePath) === "dng";
}
