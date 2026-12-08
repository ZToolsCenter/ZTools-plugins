/**
 * 生成插件 logo（256×256 PNG），沿用原顶部的蓝紫渐变二维码图标。
 * 用法：npm run logo
 */
import { writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import pngjs from "pngjs";

const { PNG } = pngjs;
const output = fileURLToPath(new URL("../logo.png", import.meta.url));
const size = 256;
const png = new PNG({ width: size, height: size });

function roundedRectDistance(x, y, left, top, width, height, radius) {
  const dx = Math.abs(x - left - width / 2) - width / 2 + radius;
  const dy = Math.abs(y - top - height / 2) - height / 2 + radius;
  return Math.hypot(Math.max(dx, 0), Math.max(dy, 0)) + Math.min(Math.max(dx, dy), 0) - radius;
}

function segmentDistance(x, y, ax, ay, bx, by) {
  const dx = bx - ax;
  const dy = by - ay;
  const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(x - ax - t * dx, y - ay - t * dy);
}

function isQrStroke(x, y) {
  for (const [left, top] of [[3.5, 3.5], [14.5, 3.5], [3.5, 14.5]]) {
    if (Math.abs(roundedRectDistance(x, y, left, top, 6, 6, 1)) <= 1) return true;
  }
  const segments = [
    [14.5, 14.5, 17, 14.5], [17, 14.5, 17, 17],
    [17, 17, 14.5, 17], [14.5, 17, 14.5, 14.5],
    [19.5, 14.5, 19.5, 16.5], [14.5, 20, 17, 20],
    [19.5, 20, 20.5, 20],
  ];
  return segments.some(([ax, ay, bx, by]) => segmentDistance(x, y, ax, ay, bx, by) <= 1);
}

// 超采样使圆角与白色线条在小尺寸显示时仍保持平滑。
const samples = 4;
for (let py = 0; py < size; py++) {
  for (let px = 0; px < size; px++) {
    const channels = [0, 0, 0];
    let covered = 0;
    for (let sy = 0; sy < samples; sy++) {
      for (let sx = 0; sx < samples; sx++) {
        const x = (px + (sx + 0.5) / samples) * 30 / size;
        const y = (py + (sy + 0.5) / samples) * 30 / size;
        if (roundedRectDistance(x, y, 0, 0, 30, 30, 8) > 0) continue;
        const white = isQrStroke((x - 6.5) * 24 / 17, (y - 6.5) * 24 / 17);
        const t = (x + y) / 60;
        const color = white ? [255, 255, 255] : [47 + (123 - 47) * t, 124 + (92 - 124) * t, 246 + (255 - 246) * t];
        color.forEach((value, channel) => { channels[channel] += value; });
        covered++;
      }
    }
    const offset = (py * size + px) * 4;
    channels.forEach((value, channel) => { png.data[offset + channel] = covered ? Math.round(value / covered) : 0; });
    png.data[offset + 3] = Math.round(covered / (samples * samples) * 255);
  }
}

await writeFile(output, PNG.sync.write(png));
console.log(`logo 已生成：${output}`);
