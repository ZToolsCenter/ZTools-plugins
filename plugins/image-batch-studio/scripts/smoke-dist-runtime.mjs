import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const processorPath = path.join(root, "dist", "preload", "processor.js");
const requireDist = createRequire(processorPath);
const directory = await fs.mkdtemp(path.join(os.tmpdir(), "image-batch-dist-smoke-"));
process.env.IMAGE_BATCH_RUNTIME_ROOT = path.join(directory, "runtime");
const runtime = requireDist("./sharp-runtime.js");
const runtimeStatus = await runtime.installSharpRuntime();
if (runtimeStatus.state !== "ready") throw new Error(runtimeStatus.error || "Dynamic Sharp runtime installation failed");
const processor = requireDist(processorPath);
const sharp = runtime.getSharp();

try {
  const inputPath = path.join(directory, "input.png");
  const outputDirectory = path.join(directory, "out");
  await sharp({
    create: {
      width: 24,
      height: 16,
      channels: 4,
      background: "#26756d"
    }
  })
    .png()
    .toFile(inputPath);

  const [result] = await processor.processImages([inputPath], {
    output: { directory: outputDirectory, namingPattern: "{name}.{ext}", overwrite: false },
    format: { type: "webp", quality: 80 }
  });
  if (!result.ok) throw new Error(result.error);

  const metadata = await sharp(result.outputPath).metadata();
  if (metadata.format !== "webp" || metadata.width !== 24 || metadata.height !== 16) {
    throw new Error(`Unexpected dist output metadata: ${JSON.stringify(metadata)}`);
  }

  const { renderShareCard } = requireDist("./share-card.js");
  const { defaultShareSettings } = requireDist("../shared/share-card.js");
  const share = defaultShareSettings();
  const preview = await renderShareCard(inputPath, share);
  const [card] = await processor.processImages([inputPath], {
    output: { directory: outputDirectory, namingPattern: "{name}-card.{ext}", overwrite: false },
    share
  });
  if (!card.ok) throw new Error(card.error);
  const png = await fs.readFile(card.outputPath);
  if (!png.equals(preview.png) || card.width !== 1600 || card.height !== 900) {
    throw new Error("Screenshot preview and exported PNG differ");
  }

  console.log(
    JSON.stringify(
      { ok: true, platform: process.platform, arch: process.arch, runtime: runtimeStatus.version, sharePng: png.byteLength },
      null,
      2
    )
  );
} finally {
  sharp.cache(false);
  await fs.rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
