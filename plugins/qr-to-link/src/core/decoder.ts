import { prepareZXingModule, readBarcodes, type ReaderOptions } from "zxing-wasm/reader";
import zxingWasmBase64 from "virtual:zxing-wasm-base64";
import { parseQrContent, type ParsedContent } from "./parser";

export interface QrPoint {
  x: number;
  y: number;
}

export interface QrBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface DecodedQrItem {
  /** 序号（从 1 开始，按从上到下、从左到右排列） */
  index: number;
  /** 解析后的内容信息 */
  parsed: ParsedContent;
  /** 外接矩形边界（基于原图像素坐标） */
  bounds: QrBounds;
  /** 四个角点坐标 */
  corners: [QrPoint, QrPoint, QrPoint, QrPoint];
}

export interface DecodeResult {
  items: DecodedQrItem[];
  imageWidth: number;
  imageHeight: number;
}

export interface RawImageData {
  data: Uint8ClampedArray;
  width: number;
  height: number;
}

let zxingPrepared = false;

/**
 * 将内联 Base64 解码为 ArrayBuffer（兼容浏览器与 Node 测试环境）
 */
function base64ToArrayBuffer(base64: string): ArrayBuffer {
  if (typeof atob === "function") {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes.buffer;
  }
  const buf = Buffer.from(base64, "base64");
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
}

/**
 * 初始化本地离线 ZXing WASM 模块（零 CDN 依赖，免疫 Electron file:// 限制）
 */
function ensureZxingReady(): void {
  if (zxingPrepared) return;
  const wasmBinary = base64ToArrayBuffer(zxingWasmBase64);
  prepareZXingModule({
    overrides: {
      wasmBinary
    }
  });
  zxingPrepared = true;
}

/**
 * 使用 ZXing-C++ WASM 原生单图多码能力解析 RGBA 像素数据
 * 支持任意排版（横向长条、纵向长条、散落多码、大小不一、反色与轻度倾斜）
 */
export async function decodeMultipleFromImageData(
  imageData: RawImageData,
  maxCount = 8
): Promise<DecodeResult> {
  ensureZxingReady();

  const { width, height, data } = imageData;
  const options: ReaderOptions = {
    formats: ["QRCode", "MicroQRCode", "RMQRCode"],
    tryHarder: true,
    tryRotate: true,
    tryInvert: true,
    tryDownscale: true,
    maxNumberOfSymbols: maxCount
  };

  // Node 测试环境下没有全局 ImageData 构造器，按 Duck Typing 传入标准结构即可
  const input = {
    data,
    width,
    height,
    colorSpace: "srgb"
  } as ImageData;

  const rawResults = await readBarcodes(input, options);

  const found: Omit<DecodedQrItem, "index">[] = [];
  for (const res of rawResults) {
    if (!res.isValid || !res.text) continue;
    const pos = res.position;
    const corners: [QrPoint, QrPoint, QrPoint, QrPoint] = [
      pos.topLeft,
      pos.topRight,
      pos.bottomRight,
      pos.bottomLeft
    ];
    const xs = corners.map((p) => p.x);
    const ys = corners.map((p) => p.y);
    const minX = Math.max(0, Math.min(...xs));
    const maxX = Math.min(width, Math.max(...xs));
    const minY = Math.max(0, Math.min(...ys));
    const maxY = Math.min(height, Math.max(...ys));

    found.push({
      parsed: parseQrContent(res.text),
      bounds: {
        x: minX,
        y: minY,
        width: Math.max(1, maxX - minX),
        height: Math.max(1, maxY - minY)
      },
      corners
    });
  }

  // 按视觉阅读顺序排序（同一行内按 X 排序，行高容差取平均高度的 40%）
  const avgHeight =
    found.length > 0
      ? found.reduce((sum, item) => sum + item.bounds.height, 0) / found.length
      : 40;
  const rowTolerance = avgHeight * 0.4;

  found.sort((a, b) => {
    if (Math.abs(a.bounds.y - b.bounds.y) > rowTolerance) {
      return a.bounds.y - b.bounds.y;
    }
    return a.bounds.x - b.bounds.x;
  });

  return {
    items: found.map((item, idx) => ({
      ...item,
      index: idx + 1
    })),
    imageWidth: width,
    imageHeight: height
  };
}

/**
 * 加载图片 Data URL 为 HTMLImageElement
 */
function loadImage(dataUrl: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("图片加载失败，请确认图片格式有效"));
    img.src = dataUrl;
  });
}

/**
 * 从图片 Data URL 解码一个或多个二维码
 */
export async function decodeQrFromDataUrl(
  dataUrl: string,
  maxCount = 8
): Promise<DecodeResult> {
  const img = await loadImage(dataUrl);
  const origWidth = img.naturalWidth || img.width;
  const origHeight = img.naturalHeight || img.height;

  // 对超大图片做适度缩放，平衡高分屏截图速度与清晰度
  const maxDimension = 2200;
  const scale =
    Math.max(origWidth, origHeight) > maxDimension
      ? maxDimension / Math.max(origWidth, origHeight)
      : 1;

  const canvas = document.createElement("canvas");
  const targetW = Math.max(1, Math.round(origWidth * scale));
  const targetH = Math.max(1, Math.round(origHeight * scale));
  canvas.width = targetW;
  canvas.height = targetH;

  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) {
    throw new Error("无法创建 Canvas 2D 上下文");
  }
  // 白色铺底，兼容透明背景 PNG 二维码
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, targetW, targetH);
  ctx.drawImage(img, 0, 0, targetW, targetH);

  const imageData = ctx.getImageData(0, 0, targetW, targetH);
  const decoded = await decodeMultipleFromImageData(imageData, maxCount);

  // 将坐标映射回原图尺寸，便于预览图精确叠框
  return {
    imageWidth: origWidth,
    imageHeight: origHeight,
    items: decoded.items.map((item) => ({
      ...item,
      bounds: {
        x: item.bounds.x / scale,
        y: item.bounds.y / scale,
        width: item.bounds.width / scale,
        height: item.bounds.height / scale
      },
      corners: item.corners.map((p) => ({
        x: p.x / scale,
        y: p.y / scale
      })) as [QrPoint, QrPoint, QrPoint, QrPoint]
    }))
  };
}
