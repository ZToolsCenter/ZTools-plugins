import fs from "node:fs/promises";
import path from "node:path";
import type { SourceFile } from "../shared/types";
import {
  isBrowserRenderableImageExtension,
  isDngExtension,
  isPdfExtension,
  isSupportedImageExtension
} from "../shared/formats";
import { sharp } from "./sharp-runtime";
import { prepareCompatibleImageInput } from "./image-compat-bridge";

const excludedDirectories = new Set([".git", "node_modules", ".DS_Store"]);
const defaultMaxFiles = 1000;
const defaultMaxDepth = 12;
const defaultMaxVisitedEntries = 5000;

export interface DiscoveryLimits {
  maxFiles?: number;
  maxDepth?: number;
  maxVisitedEntries?: number;
}

export type DiscoveredFiles = SourceFile[] & {
  truncated?: boolean;
  skippedCount?: number;
};

interface DiscoveryState {
  discovered: DiscoveredFiles;
  seen: Set<string>;
  visitedDirectories: Set<string>;
  maxFiles: number;
  maxDepth: number;
  maxVisitedEntries: number;
  visitedEntries: number;
  truncated: boolean;
  skippedCount: number;
}

export function isImagePath(filePath: string): boolean {
  return isSupportedImageExtension(filePath);
}

export function isBrowserRenderableImage(filePath: string): boolean {
  return isBrowserRenderableImageExtension(filePath);
}

export function isPdfPath(filePath: string): boolean {
  return isPdfExtension(filePath);
}

export async function discoverFiles(paths: string[], limits: DiscoveryLimits = {}): Promise<DiscoveredFiles> {
  const state: DiscoveryState = {
    discovered: [] as DiscoveredFiles,
    seen: new Set<string>(),
    visitedDirectories: new Set<string>(),
    maxFiles: Math.max(1, Math.round(limits.maxFiles ?? defaultMaxFiles)),
    maxDepth: Math.max(0, Math.round(limits.maxDepth ?? defaultMaxDepth)),
    maxVisitedEntries: Math.max(1, Math.round(limits.maxVisitedEntries ?? defaultMaxVisitedEntries)),
    visitedEntries: 0,
    truncated: false,
    skippedCount: 0
  };

  for (const itemPath of paths) {
    if (state.discovered.length >= state.maxFiles || state.visitedEntries >= state.maxVisitedEntries) {
      state.truncated = true;
      break;
    }
    const resolved = path.resolve(itemPath);
    await walk(resolved, state, 0);
  }

  if (state.truncated) {
    Object.defineProperty(state.discovered, "truncated", {
      value: true,
      enumerable: false
    });
  }
  if (state.skippedCount > 0) {
    Object.defineProperty(state.discovered, "skippedCount", {
      value: state.skippedCount,
      enumerable: false
    });
  }
  return state.discovered;
}

async function walk(targetPath: string, state: DiscoveryState, depth: number): Promise<void> {
  if (state.discovered.length >= state.maxFiles || state.visitedEntries >= state.maxVisitedEntries) {
    state.truncated = true;
    return;
  }
  state.visitedEntries += 1;
  const linkStat = await fs.lstat(targetPath).catch(() => null);
  if (!linkStat) {
    if (depth === 0) state.skippedCount += 1;
    return;
  }

  const realPath = await fs.realpath(targetPath).catch(() => targetPath);
  const stat = linkStat.isSymbolicLink() ? await fs.stat(realPath).catch(() => null) : linkStat;
  if (!stat) {
    if (depth === 0) state.skippedCount += 1;
    return;
  }

  if (stat.isDirectory()) {
    if (depth > state.maxDepth) {
      state.truncated = true;
      return;
    }
    if (state.visitedDirectories.has(realPath)) return;
    if (excludedDirectories.has(path.basename(targetPath))) return;
    state.visitedDirectories.add(realPath);
    const children = await fs.readdir(targetPath).catch(() => [] as string[]);
    for (const child of children) {
      if (state.discovered.length >= state.maxFiles || state.visitedEntries >= state.maxVisitedEntries) {
        state.truncated = true;
        break;
      }
      await walk(path.join(targetPath, child), state, depth + 1);
    }
    return;
  }

  if (!stat.isFile()) return;
  if (!isImagePath(targetPath) && !isPdfPath(targetPath)) {
    if (depth === 0) state.skippedCount += 1;
    return;
  }
  if (state.seen.has(realPath)) return;
  try {
    const file = await inspectFile(targetPath);
    state.seen.add(realPath);
    state.discovered.push(file);
    if (state.discovered.length >= state.maxFiles) {
      state.truncated = true;
    }
  } catch (err) {
    state.skippedCount += 1;
    console.warn(`跳过无法解析的文件 ${targetPath}:`, err);
    return;
  }
}

export async function inspectFile(filePath: string): Promise<SourceFile> {
  const stat = await fs.stat(filePath);
  const base = {
    path: filePath,
    name: path.basename(filePath),
    size: stat.size
  };

  if (isPdfPath(filePath)) {
    return { ...base, type: "pdf" };
  }

  if (isImagePath(filePath)) {
    let metadata: any = null;
    try {
      const { effectivePath } = await prepareCompatibleImageInput(filePath, { animated: true });
      metadata = await sharp(effectivePath, { animated: true }).metadata().catch(() => null);
    } catch (err) {
      if (isDngExtension(filePath)) {
        throw err;
      }
      metadata = await sharp(filePath, { animated: true }).metadata().catch(() => null);
    }
    const animated = (metadata?.pages ?? 1) > 1;
    const width = animated ? metadata?.width : metadata?.autoOrient?.width ?? metadata?.width;
    const height = animated
      ? metadata?.pageHeight ?? metadata?.height
      : metadata?.autoOrient?.height ?? metadata?.height;
    return {
      ...base,
      type: "image",
      width,
      height,
      format: metadata?.format
    };
  }

  return { ...base, type: "unknown" };
}
