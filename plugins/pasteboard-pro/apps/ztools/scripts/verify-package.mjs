import assert from "node:assert/strict";
import { constants } from "node:fs";
import { access, readFile, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const DEFAULT_APP_ROOT = new URL("../", import.meta.url);

function toDirectoryUrl(input) {
  if (input instanceof URL) {
    return input.href.endsWith("/") ? input : new URL(`${input.href}/`);
  }
  const resolved = path.resolve(input);
  return pathToFileURL(
    resolved.endsWith(path.sep) ? resolved : `${resolved}${path.sep}`,
  );
}

/** Verify that paste-stack-key-monitor.py exists, is a readable regular file, and is non-empty.
 * @example await verifyKeyMonitorScript("/path/to/dist/ztools/paste-stack-key-monitor.py")
 */
export async function verifyKeyMonitorScript(filePath) {
  const target = filePath instanceof URL ? fileURLToPath(filePath) : filePath;
  await access(target, constants.R_OK);
  const info = await stat(target);
  assert.equal(info.isFile(), true, `Expected key monitor script to be a file: ${target}`);
  assert.ok(info.size > 0, `Expected key monitor script to be non-empty: ${target}`);
  const content = await readFile(target, "utf8");
  assert.ok(
    content.trim().length > 0,
    `Expected key monitor script to contain readable source: ${target}`,
  );
}

/** Verify the ZTools package manifest, source contract, and macOS key monitor output.
 * @example await verifyPackageContract()
 */
export async function verifyPackageContract(options = {}) {
  const root = toDirectoryUrl(options.root ?? DEFAULT_APP_ROOT);
  const platform = options.platform ?? process.platform;
  const packageOutputRoot = toDirectoryUrl(
    options.packageOutputRoot ?? new URL("../../dist/ztools/", root),
  );

  const readJson = async (relativePath) =>
    JSON.parse(await readFile(new URL(relativePath, root), "utf8"));

  const manifest = await readJson("public/plugin.json");
  const packageJson = await readJson("package.json");
  const preloadPackage = await readJson("public/package.json");

  assert.equal(packageJson.name, "@pasteboard-pro/ztools");
  assert.equal(packageJson.private, true);
  assert.equal(packageJson.type, "module");
  assert.equal(
    packageJson.scripts.build,
    "pnpm run build:renderer && pnpm run build:preload && pnpm run assemble",
  );
  assert.equal(packageJson.scripts.verify, "node scripts/verify-package.mjs");
  assert.equal(packageJson.scripts.typecheck, "vue-tsc --noEmit -p tsconfig.vue.json");

  assert.equal(manifest.name, "pasteboard-pro");
  assert.equal(manifest.title, "Paste剪切板");
  assert.equal(manifest.main, "index.html");
  assert.equal(manifest.preload, "preload.js");
  assert.equal(
    manifest.unpack,
    "@(pasteboard-vision|paste-stack-key-monitor.py)",
  );
  assert.equal(manifest.logo, "logo.png");
  assert.deepEqual(manifest.pluginSetting, { backgroundRunning: true });
  assert.deepEqual(manifest.platform, ["darwin", "win32", "linux"]);
  assert.equal(manifest.platform.includes(platform), true);
  assert.deepEqual(manifest.categories, ["productivity"]);
  assert.equal("development" in manifest, false);

  const entryFeature = manifest.features.find(
    (feature) => feature.code === "pasteboard-pro",
  );
  assert.ok(entryFeature);
  assert.ok(entryFeature.cmds.includes("Paste剪切板"));
  const aliasCommand = entryFeature.cmds.find(
    (command) => typeof command === "object" && command.type === "regex",
  );
  assert.deepEqual(aliasCommand, {
    type: "regex",
    label: "Paste剪切板",
    match: "^(?:剪贴板|Pasteboard\\s*Pro|pasteboardpro|paste|clipboard)$",
  });
  assert.equal(entryFeature.cmds.includes("PasteboardPro"), false);

  const searchTool = manifest.tools.search_history;
  assert.equal(searchTool.inputSchema.additionalProperties, false);
  assert.deepEqual(searchTool.inputSchema.required, []);
  assert.deepEqual(searchTool.outputSchema.required, ["items", "total"]);
  assert.equal(searchTool.inputSchema.properties.limit.maximum, 100);

  assert.deepEqual(preloadPackage, { type: "commonjs" });

  for (const relativePath of [
    "index.html",
    "public/logo.png",
    "public/HTML_PARSER_NOTICES.txt",
    "public/paste-stack-key-monitor.py",
    "preload/auto-start.ts",
    "preload/index.ts",
    "preload/ocr.ts",
    "preload/content-scanner-v2.ts",
    "preload/content-scanner-v2-contracts.ts",
    "preload/content-scanner-worker-session.ts",
    "preload/content-scan-worker.ts",
    "preload/content-scan-rules.ts",
    "preload/native-capture-wire.ts",
    "preload/native-capture-wire-schema.ts",
    "preload/native-capture-codec.ts",
    "preload/native-format-evidence.ts",
    "preload/native-capture-adapter.ts",
    "preload/native-format-registry.ts",
    "preload/content-html-projector.ts",
    "preload/content-cf-html-projector.ts",
    "preload/content-rtf-projector.ts",
    "preload/content-rtf-tokenizer.ts",
    "preload/content-rtf-charset.ts",
    "preload/content-rtf-projections.ts",
    "preload/content-rtf-controls.ts",
    "preload/content-css-projector.ts",
    "preload/paste-item.ts",
    "preload/pinboard-store.ts",
    "preload/privacy.ts",
    "preload/quick-look.ts",
    "preload/retention.ts",
    "preload/tools.ts",
    "preload/thumbnail.ts",
    "preload/window.ts",
    "preload/window-preferences.ts",
    "native/vision-helper/main.swift",
    "native/vision-helper/build.sh",
    "scripts/assemble-dist.mjs",
    "scripts/attest-vision-helper.mjs",
    "scripts/attest-vision-helper.d.mts",
    "src/main.ts",
    "src/App.vue",
    "src/batch-paste.ts",
    "src/blob-budget.ts",
    "src/state.ts",
    "src/thumbnail-loader.ts",
    "src/components/Shelf.vue",
    "src/components/Toolbar.vue",
    "src/components/Timeline.vue",
    "src/components/PasteCard.vue",
    "src/components/SearchBar.vue",
    "src/components/PinboardStrip.vue",
    "src/components/Preview.vue",
    "src/components/SettingsPanel.vue",
    "src/components/PasteStack.vue",
    "src/components/TextEditor.vue",
    "src/env.d.ts",
    "src/styles/tokens.css",
    "src/styles/glass.css",
    "src/styles/layout.css",
    "vite.config.ts",
    "vite.preload.config.ts",
  ]) {
    await access(new URL(relativePath, root));
  }

  await verifyKeyMonitorScript(new URL("public/paste-stack-key-monitor.py", root));
  if (platform === "darwin") {
    await verifyKeyMonitorScript(
      new URL("paste-stack-key-monitor.py", packageOutputRoot),
    );
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  await verifyPackageContract();
  console.log("PasteboardPro ZTools package contract verified");
}
