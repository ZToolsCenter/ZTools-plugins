import { describe, expect, it } from "vitest";
import QRCode from "qrcode";
import { PNG } from "pngjs";
import { decodeMultipleFromImageData } from "../src/core/decoder";
import { parseQrContent } from "../src/core/parser";

/**
 * 将多个二维码按网格排版绘制到同一张白底 RGBA 画布中，用于真实模拟单图多码场景
 */
async function createCompositeQrCanvas(
  texts: string[],
  columns = 2,
  qrSize = 180,
  gap = 40
): Promise<{ data: Uint8ClampedArray; width: number; height: number }> {
  const rows = Math.ceil(texts.length / columns);
  const width = columns * qrSize + (columns + 1) * gap;
  const height = rows * qrSize + (rows + 1) * gap;

  const canvas = new Uint8ClampedArray(width * height * 4);
  canvas.fill(255); // 纯白背景

  for (let i = 0; i < texts.length; i++) {
    const pngBuffer = await QRCode.toBuffer(texts[i], {
      type: "png",
      width: qrSize,
      margin: 2,
      errorCorrectionLevel: "M"
    });
    const qrPng = PNG.sync.read(pngBuffer);
    const col = i % columns;
    const row = Math.floor(i / columns);
    const offsetX = gap + col * (qrSize + gap);
    const offsetY = gap + row * (qrSize + gap);

    for (let y = 0; y < qrPng.height; y++) {
      for (let x = 0; x < qrPng.width; x++) {
        const srcIdx = (y * qrPng.width + x) * 4;
        const dstIdx = ((offsetY + y) * width + (offsetX + x)) * 4;
        canvas[dstIdx] = qrPng.data[srcIdx];
        canvas[dstIdx + 1] = qrPng.data[srcIdx + 1];
        canvas[dstIdx + 2] = qrPng.data[srcIdx + 2];
        canvas[dstIdx + 3] = qrPng.data[srcIdx + 3];
      }
    }
  }

  return { data: canvas, width, height };
}

describe("parseQrContent 内容解析与协议安全校验", () => {
  it("应正确识别 https 链接并允许打开", () => {
    const res = parseQrContent("https://docs.z-tools.top/first-plugin.html");
    expect(res.kind).toBe("url");
    expect(res.isOpenableUrl).toBe(true);
    expect(res.host).toBe("docs.z-tools.top");
  });

  it("应拦截 javascript 协议，禁止直接打开", () => {
    const res = parseQrContent("javascript:alert(1)");
    expect(res.kind).toBe("text");
    expect(res.isOpenableUrl).toBe(false);
  });

  it("应识别 Wi-Fi 与普通文本", () => {
    expect(parseQrContent("WIFI:T:WPA;S:MyNet;P:123456;;").kind).toBe("wifi");
    expect(parseQrContent("普通文本内容").kind).toBe("text");
  });
});

describe("decodeMultipleFromImageData 原生 WASM 单图多码识别", () => {
  it("应正确识别单张图片中的 1 个二维码", async () => {
    const img = await createCompositeQrCanvas(["https://example.com/single"], 1);
    const res = await decodeMultipleFromImageData(img);

    expect(res.items).toHaveLength(1);
    expect(res.items[0].index).toBe(1);
    expect(res.items[0].parsed.raw).toBe("https://example.com/single");
    expect(res.items[0].parsed.isOpenableUrl).toBe(true);
  });

  it("应完整识别单张图片中的 5 个二维码并按阅读顺序编号", async () => {
    const expected = [
      "https://example.com/qr-1",
      "https://example.com/qr-2",
      "https://example.com/qr-3",
      "https://example.com/qr-4",
      "纯文本二维码-5"
    ];
    const img = await createCompositeQrCanvas(expected, 3);
    const res = await decodeMultipleFromImageData(img, 8);

    expect(res.items).toHaveLength(5);
    expect(res.items.map((item) => item.index)).toEqual([1, 2, 3, 4, 5]);
    expect(res.items.map((item) => item.parsed.raw)).toEqual(expected);
    expect(res.items[4].parsed.isOpenableUrl).toBe(false);
  });

  it("应完整识别横向紧贴边缘的 1 行 3 列深色背景长条截图", async () => {
    const expected = [
      "https://pan.baidu.com/s/test1",
      "https://pan.quark.cn/s/test2",
      "https://pan.xunlei.com/s/test3"
    ];
    const qrSize = 140;
    const padY = 10;
    const gapX = 90;
    const width = expected.length * qrSize + (expected.length + 1) * gapX;
    const height = qrSize + padY * 2;
    const canvas = new Uint8ClampedArray(width * height * 4);
    for (let i = 0; i < canvas.length; i += 4) {
      canvas[i] = 18;
      canvas[i + 1] = 18;
      canvas[i + 2] = 20;
      canvas[i + 3] = 255;
    }

    for (let i = 0; i < expected.length; i++) {
      const pngBuffer = await QRCode.toBuffer(expected[i], {
        type: "png",
        width: qrSize,
        margin: 2
      });
      const qrPng = PNG.sync.read(pngBuffer);
      const offsetX = gapX + i * (qrSize + gapX);
      for (let y = 0; y < qrPng.height; y++) {
        for (let x = 0; x < qrPng.width; x++) {
          const srcIdx = (y * qrPng.width + x) * 4;
          const dstIdx = ((padY + y) * width + (offsetX + x)) * 4;
          canvas[dstIdx] = qrPng.data[srcIdx];
          canvas[dstIdx + 1] = qrPng.data[srcIdx + 1];
          canvas[dstIdx + 2] = qrPng.data[srcIdx + 2];
          canvas[dstIdx + 3] = qrPng.data[srcIdx + 3];
        }
      }
    }

    const res = await decodeMultipleFromImageData({ data: canvas, width, height }, 8);
    expect(res.items).toHaveLength(3);
    expect(res.items.map((item) => item.parsed.raw)).toEqual(expected);
  });

  it("应完整识别大小不一、不规则散落排版的 4 个二维码", async () => {
    const specs = [
      { text: "https://example.com/big", size: 220, x: 30, y: 20 },
      { text: "https://example.com/small-top", size: 110, x: 300, y: 40 },
      { text: "https://example.com/mid", size: 160, x: 460, y: 120 },
      { text: "https://example.com/small-bottom", size: 120, x: 260, y: 230 }
    ];
    const width = 660;
    const height = 380;
    const canvas = new Uint8ClampedArray(width * height * 4).fill(255);

    for (const s of specs) {
      const pngBuffer = await QRCode.toBuffer(s.text, {
        type: "png",
        width: s.size,
        margin: 2
      });
      const qrPng = PNG.sync.read(pngBuffer);
      for (let y = 0; y < qrPng.height; y++) {
        for (let x = 0; x < qrPng.width; x++) {
          const srcIdx = (y * qrPng.width + x) * 4;
          const dstIdx = ((s.y + y) * width + (s.x + x)) * 4;
          canvas[dstIdx] = qrPng.data[srcIdx];
          canvas[dstIdx + 1] = qrPng.data[srcIdx + 1];
          canvas[dstIdx + 2] = qrPng.data[srcIdx + 2];
          canvas[dstIdx + 3] = qrPng.data[srcIdx + 3];
        }
      }
    }

    const res = await decodeMultipleFromImageData({ data: canvas, width, height }, 8);
    expect(res.items).toHaveLength(4);
    expect(res.items.map((item) => item.parsed.raw).sort()).toEqual(
      specs.map((s) => s.text).sort()
    );
  });

  it("空白图片应返回空数组且不报错", async () => {
    const blank = new Uint8ClampedArray(200 * 200 * 4).fill(255);
    const res = await decodeMultipleFromImageData({ data: blank, width: 200, height: 200 });
    expect(res.items).toEqual([]);
  });
});
