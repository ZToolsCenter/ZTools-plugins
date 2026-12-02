import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const dist = path.join(root, "dist");
const npmCommand = process.platform === "win32" ? "npm.cmd" : "npm";

// 1. Rewrite dist/index.html so file:// loads without ES module CORS failures in Electron WebContentsView
const indexHtmlPath = path.join(dist, "index.html");
let indexHtml = await fs.readFile(indexHtmlPath, "utf8");
indexHtml = indexHtml
  .replace(/<script\s+type="module"\s+crossorigin\s+src="([^"]+)"><\/script>/g, '<script defer src="$1"></script>')
  .replace(/<script\s+type="module"\s+src="([^"]+)"><\/script>/g, '<script defer src="$1"></script>')
  .replace(/<link\s+rel="stylesheet"\s+crossorigin\s+href="([^"]+)">/g, '<link rel="stylesheet" href="$1">')
  .replace(/\scrossorigin(?:="[^"]*")?/g, "");
await fs.writeFile(indexHtmlPath, indexHtml, "utf8");

// 2. Ensure dist/assets/*.js are IIFE-wrapped for classic <script defer> execution
const assetsDir = path.join(dist, "assets");
const assetEntries = await fs.readdir(assetsDir, { withFileTypes: true }).catch(() => []);
for (const entry of assetEntries) {
  if (entry.isFile() && entry.name.endsWith(".js")) {
    const jsPath = path.join(assetsDir, entry.name);
    const rawJs = await fs.readFile(jsPath, "utf8");
    const trimmed = rawJs.trimStart();
    if (!trimmed.startsWith("(function(") && !trimmed.startsWith("!function(")) {
      await fs.writeFile(jsPath, `(function(){"use strict";\n${rawJs}\n})();\n`, "utf8");
    }
  }
}

// 3. Write self-contained dist/plugin.json
const manifest = JSON.parse(await fs.readFile(path.join(root, "plugin.json"), "utf8"));
manifest.main = "index.html";
delete manifest.development;
await fs.writeFile(path.join(dist, "plugin.json"), `${JSON.stringify(manifest, null, 2)}\n`);

for (const file of ["logo.svg", "README.md", "CHANGELOG.md"]) {
  await fs.copyFile(path.join(root, file), path.join(dist, file));
}

for (const dirName of ["skills", "docs"]) {
  await fs.cp(path.join(root, dirName), path.join(dist, dirName), {
    recursive: true,
    force: true
  });
}

await fs.cp(path.join(root, "preload"), path.join(dist, "preload"), {
  recursive: true,
  force: true,
  filter: (source) => !source.includes(`${path.sep}node_modules${path.sep}`) && !source.endsWith(`${path.sep}node_modules`)
});

const hasLockfile = await fs
  .access(path.join(dist, "preload", "package-lock.json"))
  .then(() => true)
  .catch(() => false);

const installArgs = hasLockfile
  ? ["ci", "--omit=dev", "--omit=optional", "--no-audit", "--no-fund"]
  : ["install", "--omit=dev", "--omit=optional", "--no-audit", "--no-fund"];

execFileSync(npmCommand, installArgs, {
  cwd: path.join(dist, "preload"),
  stdio: "inherit"
});
