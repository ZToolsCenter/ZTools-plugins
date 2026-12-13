import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { PDFDocument } from "pdf-lib";

export async function makeTempDir() {
  return fs.mkdtemp(path.join(os.tmpdir(), "image-batch-studio-"));
}

export async function makeImage(filePath: string, width: number, height: number, color: string) {
  await sharp({
    create: {
      width,
      height,
      channels: 4,
      background: color
    }
  })
    .png()
    .toFile(filePath);
}

export async function makeOrientedJpeg(filePath: string, width: number, height: number, orientation: number) {
  await sharp({
    create: {
      width,
      height,
      channels: 3,
      background: "#446a9d"
    }
  })
    .jpeg()
    .withMetadata({ orientation })
    .toFile(filePath);
}

export async function makeTwoColorImage(filePath: string) {
  await sharp({
    create: {
      width: 2,
      height: 1,
      channels: 4,
      background: "#00000000"
    }
  })
    .composite([
      {
        input: Buffer.from(
          '<svg width="2" height="1" xmlns="http://www.w3.org/2000/svg"><rect width="1" height="1" fill="#ff0000"/><rect x="1" width="1" height="1" fill="#00ff00"/></svg>'
        )
      }
    ])
    .png()
    .toFile(filePath);
}

export async function makeTinyOptimizedPng(filePath: string) {
  await sharp({
    create: {
      width: 1,
      height: 1,
      channels: 4,
      background: "#ffffff"
    }
  })
    .png({ compressionLevel: 9, palette: true })
    .toFile(filePath);
}

export async function makeHeif(filePath: string, width: number, height: number, color: string) {
  await sharp({
    create: {
      width,
      height,
      channels: 4,
      background: color
    }
  })
    .heif({ quality: 80, compression: "av1" })
    .toFile(filePath);
}

export async function makePdf(filePath: string, text: string) {
  const doc = await PDFDocument.create();
  const page = doc.addPage([240, 120]);
  page.drawText(text, { x: 24, y: 64, size: 18 });
  await fs.writeFile(filePath, await doc.save());
}
