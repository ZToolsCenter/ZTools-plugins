import { describe, expect, it } from "vitest";
import fs from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import { PDFDocument } from "pdf-lib";
import {
  createGif,
  mergeImages,
  mergePdfs,
  processImages
} from "../src/preload/processor";
import { makeHeif, makeImage, makePdf, makeTempDir, makeTwoColorImage } from "./processor-fixtures";

describe("combined output processing", () => {
  it("merges PDFs in input order", async () => {
    const dir = await makeTempDir();
    const first = path.join(dir, "a.pdf");
    const second = path.join(dir, "b.pdf");
    const output = path.join(dir, "merged.pdf");
    await makePdf(first, "A");
    await makePdf(second, "B");

    await mergePdfs([first, second], output);

    const merged = await PDFDocument.load(await fs.readFile(output));
    expect(merged.getPageCount()).toBe(2);
  });

  it("merges images vertically with stable dimensions", async () => {
    const dir = await makeTempDir();
    const first = path.join(dir, "one.png");
    const second = path.join(dir, "two.heif");
    const output = path.join(dir, "joined.png");
    await makeImage(first, 40, 20, "#b4483f");
    await makeHeif(second, 40, 30, "#1f6f68");

    await mergeImages([first, second], output, {
      layout: "vertical",
      gap: 6,
      background: "#f6f0df"
    });

    const metadata = await sharp(output).metadata();
    expect(metadata.width).toBe(40);
    expect(metadata.height).toBe(56);
  });

  it("merges images horizontally and in a grid with stable dimensions", async () => {
    const dir = await makeTempDir();
    const first = path.join(dir, "one.png");
    const second = path.join(dir, "two.heic");
    const third = path.join(dir, "three.png");
    const horizontal = path.join(dir, "horizontal.png");
    const grid = path.join(dir, "grid.png");
    await makeImage(first, 40, 20, "#b4483f");
    await makeImage(second, 30, 30, "#1f6f68");
    await makeImage(third, 20, 10, "#d49b3d");

    await mergeImages([first, second], horizontal, {
      layout: "horizontal",
      gap: 6,
      background: "#ffffff"
    });
    await mergeImages([first, second, third], grid, {
      layout: "grid",
      columns: 2,
      gap: 5,
      background: "#ffffff"
    });

    const horizontalMeta = await sharp(horizontal).metadata();
    expect(horizontalMeta.width).toBe(76);
    expect(horizontalMeta.height).toBe(30);
    const gridMeta = await sharp(grid).metadata();
    expect(gridMeta.width).toBe(85);
    expect(gridMeta.height).toBe(65);
  });

  it("rejects unsafe merge gaps before creating a huge canvas", async () => {
    const dir = await makeTempDir();
    const first = path.join(dir, "one.png");
    const second = path.join(dir, "two.png");
    const output = path.join(dir, "unsafe-gap.png");
    await makeImage(first, 40, 20, "#b4483f");
    await makeImage(second, 40, 30, "#1f6f68");

    await expect(
      mergeImages([first, second], output, {
        layout: "vertical",
        gap: 5000,
        background: "#ffffff"
      })
    ).rejects.toThrow("拼图间距不能超过");
    await expect(fs.stat(output)).rejects.toThrow();
  });

  it("creates an animated GIF from local images", async () => {
    const dir = await makeTempDir();
    const first = path.join(dir, "one.png");
    const second = path.join(dir, "two.png");
    const output = path.join(dir, "motion.gif");
    await makeImage(first, 32, 24, "#d49b3d");
    await makeHeif(second, 32, 24, "#1f6f68");

    await createGif([first, second], output, {
      width: 32,
      height: 24,
      delayMs: 120,
      loop: 0
    });

    const metadata = await sharp(output, { animated: true }).metadata();
    expect(metadata.format).toBe("gif");
    expect(metadata.pages).toBe(2);
  });

  it("rejects animated GIF input instead of silently dropping frames", async () => {
    const dir = await makeTempDir();
    const first = path.join(dir, "frame-one.png");
    const second = path.join(dir, "frame-two.png");
    const input = path.join(dir, "animated.gif");
    await makeImage(first, 32, 24, "#d49b3d");
    await makeImage(second, 32, 24, "#1f6f68");
    await createGif([first, second], input, { width: 32, height: 24, delayMs: 120, loop: 0 });

    const [result] = await processImages([input], {
      output: { directory: path.join(dir, "out"), namingPattern: "{name}.{ext}", overwrite: false },
      format: { type: "png" }
    });

    expect(result.ok).toBe(false);
    expect(result.error).toContain("暂不支持直接处理多帧 GIF");
  });

  it("preserves GIF frame colors when quantizing raw RGBA pixels", async () => {
    const dir = await makeTempDir();
    const first = path.join(dir, "colors.png");
    const second = path.join(dir, "colors2.png");
    const output = path.join(dir, "colors.gif");
    await makeTwoColorImage(first);
    await makeTwoColorImage(second);

    await createGif([first, second], output, {
      width: 2,
      height: 1,
      delayMs: 120,
      loop: 0
    });

    const pixels = await sharp(output, { animated: true })
      .extract({ left: 0, top: 0, width: 2, height: 1 })
      .removeAlpha()
      .raw()
      .toBuffer();

    expect([...pixels.slice(0, 3)]).toEqual([255, 0, 0]);
    expect([...pixels.slice(3, 6)]).toEqual([0, 255, 0]);
  });
});
