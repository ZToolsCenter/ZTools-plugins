import fs from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const MAX_DIST_BYTES = 5 * 1024 * 1024;
const require = createRequire(import.meta.url);
const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const dist = path.join(root, "dist");

const requiredFiles = [
  "plugin.json",
  "index.html",
  "logo.svg",
  "README.md",
  "CHANGELOG.md",
  "docs/MCP.md",
  "skills/vps-manager/SKILL.md",
  "skills/vps-manager/references/vps-ops.md",
  "skills/vps-manager/references/proxy-routing.md",
  "skills/vps-manager/references/safe-deploy.md",
  "skills/vps-manager/references/ip-diagnostics.md",
  "preload/services.cjs",
  "preload/http-client.cjs",
  "preload/ssh-client.cjs",
  "preload/deploy-templates.cjs",
  "preload/clash-api.cjs",
  "preload/config-store.cjs",
  "preload/system-proxy.cjs",
  "preload/ip-check.cjs",
  "preload/native-core.cjs",
  "preload/embedded-proxy.cjs",
  "preload/mcp-tools.cjs",
  "preload/node_modules/ssh2/package.json",
  "preload/node_modules/js-yaml/package.json"
];

for (const relPath of requiredFiles) {
  const fullPath = path.join(dist, relPath);
  try {
    await fs.access(fullPath);
  } catch {
    throw new Error(`Missing required dist artifact: ${relPath}`);
  }
}

async function getDirSize(dirPath) {
  let total = 0;
  const entries = await fs.readdir(dirPath, { withFileTypes: true });
  for (const entry of entries) {
    const full = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      total += await getDirSize(full);
    } else if (entry.isFile()) {
      const st = await fs.stat(full);
      total += st.size;
    }
  }
  return total;
}

const totalBytes = await getDirSize(dist);
const totalMb = (totalBytes / (1024 * 1024)).toFixed(2);
if (totalBytes > MAX_DIST_BYTES) {
  throw new Error(`dist size ${totalMb} MB exceeds 5.00 MB limit (${totalBytes} > ${MAX_DIST_BYTES})`);
}

const manifest = JSON.parse(await fs.readFile(path.join(dist, "plugin.json"), "utf8"));
if (manifest.development) {
  throw new Error("dist/plugin.json must not contain development field");
}
if (manifest.main !== "index.html") {
  throw new Error(`dist/plugin.json main must be "index.html", got "${manifest.main}"`);
}
if (!manifest.tools || typeof manifest.tools !== "object") {
  throw new Error("dist/plugin.json must declare tools");
}

const mcpTools = require(path.join(dist, "preload", "mcp-tools.cjs"));
const declaredTools = Object.keys(manifest.tools).sort();
const runtimeTools = Object.values(mcpTools.TOOL_NAMES).sort();
if (JSON.stringify(declaredTools) !== JSON.stringify(runtimeTools)) {
  throw new Error(`dist/plugin.json tools (${declaredTools.join(",")}) do not match TOOL_NAMES (${runtimeTools.join(",")})`);
}

const indexHtml = await fs.readFile(path.join(dist, "index.html"), "utf8");
if (indexHtml.includes('type="module"') || indexHtml.includes("crossorigin")) {
  throw new Error("dist/index.html must not contain type=\"module\" or crossorigin attributes for file:// compatibility");
}

console.log(`✓ dist artifacts verified: ${requiredFiles.length} checks passed, ${declaredTools.length} MCP tools matched, size ${totalMb} MB / 5.00 MB limit`);
