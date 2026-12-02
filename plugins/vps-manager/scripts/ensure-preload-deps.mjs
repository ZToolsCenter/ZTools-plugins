import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const preloadDir = path.join(root, "preload");
const requiredModules = [
  path.join(preloadDir, "node_modules", "ssh2", "package.json"),
  path.join(preloadDir, "node_modules", "js-yaml", "package.json")
];

const hasAllDeps = requiredModules.every((filePath) => fs.existsSync(filePath));
if (!hasAllDeps) {
  const npmCommand = process.platform === "win32" ? "npm.cmd" : "npm";
  const hasLockfile = fs.existsSync(path.join(preloadDir, "package-lock.json"));
  const args = hasLockfile
    ? ["ci", "--omit=dev", "--omit=optional", "--no-audit", "--no-fund"]
    : ["install", "--omit=dev", "--omit=optional", "--no-audit", "--no-fund"];
  console.log(`[ensure:preload] installing preload runtime dependencies via npm ${args[0]}...`);
  execFileSync(npmCommand, args, {
    cwd: preloadDir,
    stdio: "inherit",
    shell: process.platform === "win32"
  });
}
