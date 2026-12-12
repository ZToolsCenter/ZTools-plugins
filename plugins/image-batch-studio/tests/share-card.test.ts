import { afterEach, describe, expect, it } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { createGif, processImages } from "../src/preload/processor";
import { renderShareCard } from "../src/preload/share-card";
import { buildModuleJobSettings } from "../src/shared/module-jobs";
import { defaultShareSettings, normalizeShareSettings, shareSizes } from "../src/shared/share-card";
import { mergeImageJobSettings } from "../src/ui/settings";

const temporary: string[] = [];
async function fixture() {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "ztools-share-card-"));
  temporary.push(directory);
  const input = path.join(directory, "capture.png");
  await sharp({
    create: { width: 600, height: 300, channels: 3, background: "#eb6549" }
  }).png().toFile(input);
  const output = { directory, namingPattern: "{name}.{ext}", overwrite: true };
  return { input, output };
}

afterEach(async () => {
  await Promise.all(temporary.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })));
});

describe("share card settings", () => {
  it("drops injected SVG and invalid options, clamps numeric preferences", () => {
    expect(normalizeShareSettings({
      size: "constructor", frame: "__proto__", color: '#ff00ff" onload="bad()', background: "url(#bad)",
      padding: 100, radius: -200, shadow: Number.NaN
    })).toEqual({ ...defaultShareSettings(), padding: 32, radius: 0 });
  });

  it("restores old settings and keeps this module separate from transforms and compression", () => {
    const output = { directory: "/out", namingPattern: "{name}.{ext}", overwrite: true };
    const defaults = { output, share: defaultShareSettings(), compression: { quality: 65 } };
    const restored = mergeImageJobSettings(defaults, { share: { frame: "device" } });
    expect(mergeImageJobSettings(defaults, {}).share).toEqual(defaults.share);
    expect(buildModuleJobSettings("share", restored)).toEqual({
      output: { ...output, overwrite: false },
      share: { ...defaults.share, frame: "device" }
    });
    expect(buildModuleJobSettings("compress", restored)).toEqual({ output, compression: { quality: 65 } });
  });
});

describe("local screenshot rendering", () => {
  it("exports the same PNG as the preview without overwriting originals or prior outputs", async () => {
    const { input, output } = await fixture();
    const share = defaultShareSettings();
    const original = await fs.readFile(input);
    const preview = await renderShareCard(input, share);
    const results = await processImages([input, input], { share, output });
    expect(results.map((item) => path.basename(item.outputPath))).toEqual(["capture-1.png", "capture-2.png"]);
    expect(await fs.readFile(input)).toEqual(original);
    for (const result of results) {
      expect(result).toMatchObject({ ok: true, width: 1600, height: 900 });
      expect((await fs.readFile(result.outputPath)).equals(preview.png)).toBe(true);
    }
    const { data, info } = await sharp(preview.png).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    const rgb = (x: number, y: number) => [...data.subarray((y * info.width + x) * 3, (y * info.width + x) * 3 + 3)];
    expect(rgb(0, 0)).not.toEqual(rgb(1599, 899));
    expect(rgb(800, 450)).toEqual([235, 101, 73]);
    expect(rgb(154, 115)).toEqual([255, 98, 88]); // first window control
  }, 30000);

  it("retains the entire oriented image and strips source metadata", async () => {
    const { output } = await fixture();
    const portrait = path.join(output.directory, "rotated.jpg");
    await sharp({ create: { width: 300, height: 150, channels: 3, background: "red" } })
      .withMetadata({ orientation: 6 }).jpeg().toFile(portrait);
    const result = await renderShareCard(portrait, {
      ...defaultShareSettings(), frame: "none", radius: 0, size: "square", background: "solid",
      color: "#123456", shadow: 0, padding: 10
    });
    const metadata = await sharp(result.png).metadata();
    expect(metadata).toMatchObject({ format: "png", width: 1080, height: 1080 });
    expect(metadata.exif).toBeUndefined();
    const pixel = (left: number, top: number) => sharp(result.png)
      .extract({ left, top, width: 1, height: 1 }).removeAlpha().raw().toBuffer();
    expect([...(await pixel(200, 540))]).toEqual([18, 52, 86]);
    expect((await pixel(540, 110))[0]).toBeGreaterThan(240);
    expect((await pixel(540, 969))[0]).toBeGreaterThan(240);
    expect([...(await pixel(540, 972))]).toEqual([18, 52, 86]);
  }, 15000);

  it("supports device bezels and narrow sources in both portrait formats", async () => {
    const { input } = await fixture();
    await sharp({ create: { width: 1, height: 150, channels: 4, background: "lime" } }).png().toFile(input);
    for (const size of ["portrait", "story"] as const) {
      const card = await renderShareCard(input, { ...defaultShareSettings(), frame: "device", size, shadow: 0 });
      expect(card.width).toBe(shareSizes[size].width);
      expect(card.height).toBe(shareSizes[size].height);
      const row = await sharp(card.png).extract({ left: 540, top: card.height / 2, width: 12, height: 1 })
        .removeAlpha().raw().toBuffer();
      expect([...row.slice(0, 3)]).toEqual([0, 255, 0]);
      expect([...row.slice(-3)]).toEqual([17, 21, 29]);
    }
  }, 15000);

  it("refuses to flatten animated inputs", async () => {
    const { input, output } = await fixture();
    const second = path.join(output.directory, "other.png");
    await sharp({ create: { width: 12, height: 16, channels: 3, background: "blue" } }).png().toFile(second);
    const gif = path.join(output.directory, "animated.gif");
    await createGif([input, second], gif, { width: 16, height: 16, delayMs: 120, loop: 0 });
    await expect(renderShareCard(gif, defaultShareSettings())).rejects.toThrow("仅支持静态图片");
  });

  it("rejects non-images and continues after a failed source", async () => {
    const { input, output } = await fixture();
    const share = { ...defaultShareSettings(), shadow: 0 };
    await expect(renderShareCard("not-an-image.txt", share)).rejects.toThrow("仅支持图片");
    const results = await processImages([path.join(output.directory, "missing.png"), input], { share, output });
    expect(results.map((result) => result.ok)).toEqual([false, true]);
  }, 15000);
});
