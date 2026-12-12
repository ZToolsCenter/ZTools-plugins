import { isSupportedImageExtension } from "../shared/formats";
import {
  normalizeShareSettings, shareBackgrounds, shareSizes, type ShareSettings
} from "../shared/share-card";
import { prepareCompatibleImageInput } from "./image-compat-bridge";
import { assertSafeProcessOutput, assertSafeProcessSource, maxProcessSourcePixels } from "./processing-limits";
import { sharp } from "./sharp-runtime";

function layout(settings: ShareSettings, sourceWidth: number, sourceHeight: number) {
  const { width, height } = shareSizes[settings.size];
  assertSafeProcessOutput(width, height);
  const padding = Math.round(Math.min(width, height) * settings.padding / 100);
  const bezel = settings.frame === "device" ? 16 : 0;
  const bar = settings.frame === "browser" ? 50 : 0;
  const scale = Math.min(
    (width - 2 * (padding + bezel)) / sourceWidth,
    (height - 2 * (padding + bezel) - bar) / sourceHeight
  );
  const imageWidth = Math.max(1, Math.round(sourceWidth * scale));
  const imageHeight = Math.max(1, Math.round(sourceHeight * scale));
  const boxWidth = imageWidth + 2 * bezel;
  const boxHeight = imageHeight + 2 * bezel + bar;
  const x = Math.floor((width - boxWidth) / 2);
  const y = Math.floor((height - boxHeight) / 2);
  const radius = Math.min(settings.radius, imageWidth / 2, imageHeight / 2, bar || Infinity);
  return {
    width, height, imageWidth, imageHeight, boxWidth, boxHeight,
    x, y, left: x + bezel, top: y + bezel + bar, radius, outerRadius: radius + bezel
  };
}

type Layout = ReturnType<typeof layout>;

function backgroundSvg(settings: ShareSettings) {
  if (settings.background === "solid") return `<rect width="100%" height="100%" fill="${settings.color}"/>`;
  const [start, middle, end] = shareBackgrounds[settings.background].colors;
  return `<defs>
    <linearGradient id="paper" x1="0" y1="0" x2="1" y2="1">
      <stop stop-color="${start}"/><stop offset=".53" stop-color="${middle}"/><stop offset="1" stop-color="${end}"/>
    </linearGradient>
  </defs><rect width="100%" height="100%" fill="url(#paper)"/>`;
}

function chromeSvg(config: ShareSettings, box: Layout) {
  const { boxWidth: w, boxHeight: h, outerRadius: r } = box;
  const rect = `width="${w}" height="${h}" rx="${r}"`;
  if (config.frame === "browser") {
    const dots = w < 110 ? "" : ["#ff6258", "#ffc247", "#28c840"]
      .map((fill, index) => `<circle cx="${24 + 21 * index}" cy="25" r="6.5" fill="${fill}"/>`).join("");
    const urlBar = w < 240 ? "" : `<rect x="100" y="12" width="${w - 130}" height="26" rx="8" fill="#e5e9ef"/>`;
    return `<rect ${rect} fill="#f8fafc"/>${dots}${urlBar}`;
  }
  if (config.frame === "device") {
    const lens = w > 80 ? `<circle cx="${w / 2}" cy="8" r="4" fill="#374255"/>
      <circle cx="${w / 2}" cy="8" r="2" fill="#101828"/>` : "";
    return `<rect ${rect} fill="#11151d" stroke="#444b57" stroke-width="4"/>
      <rect ${rect} fill="none" stroke="#d4d9df" stroke-width="1.5"/>${lens}`;
  }
  return "";
}

function backdrop(settings: ShareSettings, box: Layout) {
  const { width, height, x, y, boxWidth, boxHeight, outerRadius } = box;
  const shadow = settings.shadow === 0 ? "" : `
    <defs><filter id="shadow" filterUnits="userSpaceOnUse"
      x="-120" y="-120" width="${boxWidth + 240}" height="${boxHeight + 240}">
      <feGaussianBlur stdDeviation="24"/>
    </filter></defs>
    <rect y="22" width="${boxWidth}" height="${boxHeight}" rx="${outerRadius}"
      fill="#10162c" opacity="${settings.shadow / 125}" filter="url(#shadow)"/>`;
  return Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
    ${backgroundSvg(settings)}
    <g transform="translate(${x} ${y})">${shadow}${chromeSvg(settings, box)}</g>
  </svg>`);
}

function cornerMask(box: Layout, frame: ShareSettings["frame"]) {
  const { imageWidth: w, imageHeight: h, radius: r } = box;
  // Browser screenshots meet the title bar at a straight edge.
  const top = frame === "browser" ? -r : 0;
  return Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}">
    <rect y="${top}" width="${w}" height="${h - top}" rx="${r}" fill="white"/>
  </svg>`);
}

/** Produce the exact same PNG for preview and export. Never write a preview to disk. */
export async function renderShareCard(inputPath: string, value: ShareSettings) {
  if (!isSupportedImageExtension(inputPath)) throw new Error("截图美化仅支持图片");
  const settings = normalizeShareSettings(value);
  const inputOptions = { animated: false, limitInputPixels: maxProcessSourcePixels };
  const { effectivePath } = await prepareCompatibleImageInput(inputPath, inputOptions);
  const input = sharp(effectivePath, inputOptions);
  const metadata = await input.metadata();
  if ((metadata.pages ?? 1) > 1) throw new Error("截图美化仅支持静态图片，请先拆分动画");
  const width = metadata.autoOrient?.width ?? metadata.width;
  const height = metadata.autoOrient?.height ?? metadata.height;
  if (!width || !height) throw new Error("无法读取图片尺寸");
  assertSafeProcessSource(width, height);
  const box = layout(settings, width, height);
  const resized = input.rotate().resize(box.imageWidth, box.imageHeight, { fit: "fill" })
    .toColorspace("srgb").ensureAlpha();
  if (box.radius > 0) resized.composite([{ input: cornerMask(box, settings.frame), blend: "dest-in" }]);
  const data = await resized.raw().toBuffer();
  const png = await sharp(backdrop(settings, box))
    .composite([{
      input: data,
      raw: { width: box.imageWidth, height: box.imageHeight, channels: 4 },
      left: box.left,
      top: box.top
    }])
    .png({ compressionLevel: 4 })
    .toBuffer();
  return { png, width: box.width, height: box.height };
}
