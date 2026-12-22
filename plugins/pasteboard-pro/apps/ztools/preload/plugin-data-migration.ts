import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { cp, lstat, mkdir, open, readFile, readdir, rename, unlink } from "node:fs/promises";
import path from "node:path";

import type { PasteboardProDataPaths } from "./plugin-data";

type MigrationDatabase = Readonly<{
  allDocs?: (options: Readonly<Record<string, unknown>>) => Promise<unknown>;
  put: (document: Record<string, unknown>) => Promise<unknown>;
}>;

const MIGRATION_MARKER_FILENAME = ".pasteboard-pro-plugin-data-migration-v1.json";
const MAX_MARKER_BYTES = 64 * 1_024;

function inside(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate);
  return relative.length > 0 && relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

async function assertSafeTree(root: string): Promise<void> {
  const rootStatus = await inspectPathWithoutSymlinks(root, false);
  if (!rootStatus?.isDirectory()) throw new TypeError("PasteboardPro 数据迁移只允许普通文件和目录");
  await assertSafeTreeContents(root);
}

async function assertSafeTreeContents(root: string): Promise<void> {
  for (const entry of await readdir(root, { withFileTypes: true })) {
    const candidate = path.join(root, entry.name);
    const status = await lstat(candidate);
    if (status.isSymbolicLink()) throw new TypeError("PasteboardPro 数据迁移不允许符号链接");
    if (status.isDirectory()) await assertSafeTreeContents(candidate);
    else if (!status.isFile()) throw new TypeError("PasteboardPro 数据迁移只允许普通文件和目录");
  }
}

async function inspectPathWithoutSymlinks(
  target: string,
  allowMissing: boolean,
): Promise<Awaited<ReturnType<typeof lstat>> | undefined> {
  const absolute = path.resolve(target);
  const parsed = path.parse(absolute);
  const components = absolute.slice(parsed.root.length).split(path.sep).filter(Boolean);
  let current = parsed.root;
  let currentStatus: Awaited<ReturnType<typeof lstat>> | undefined;

  if (components.length === 0) {
    currentStatus = await lstat(current);
    if (currentStatus.isSymbolicLink()) throw new TypeError("PasteboardPro 数据迁移不允许符号链接");
    return currentStatus;
  }

  for (let index = 0; index < components.length; index += 1) {
    current = path.join(current, components[index]!);
    try {
      currentStatus = await lstat(current);
    } catch (error) {
      if (allowMissing && (error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw error;
    }
    if (currentStatus.isSymbolicLink()) throw new TypeError("PasteboardPro 数据迁移不允许符号链接");
    if (index < components.length - 1 && !currentStatus.isDirectory()) {
      throw new TypeError("PasteboardPro 数据迁移路径祖先必须是普通目录");
    }
  }

  return currentStatus;
}

async function fileDigest(filePath: string): Promise<string> {
  return createHash("sha256").update(await readFile(filePath)).digest("hex");
}

async function copyAndVerify(source: string, destination: string): Promise<boolean> {
  await mkdir(destination, { recursive: true });
  for (const entry of await readdir(source, { withFileTypes: true })) {
    const from = path.join(source, entry.name);
    const to = path.join(destination, entry.name);
    try {
      if ((await lstat(to)).isSymbolicLink()) throw new TypeError("PasteboardPro 数据迁移不允许符号链接");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      await cp(from, to, { recursive: true, force: false, errorOnExist: true });
    }
    const [sourceStatus, destinationStatus] = await Promise.all([lstat(from), lstat(to)]);
    if (destinationStatus.isSymbolicLink()) throw new TypeError("PasteboardPro 数据迁移不允许符号链接");
    if (sourceStatus.isDirectory() !== destinationStatus.isDirectory()) return false;
    if (sourceStatus.isDirectory()) {
      if (!(await copyAndVerify(from, to))) return false;
    } else if (!sourceStatus.isFile() || !destinationStatus.isFile()
      || sourceStatus.size !== destinationStatus.size
      || (await fileDigest(from)) !== (await fileDigest(to))) return false;
  }
  return true;
}

function documents(result: unknown): Record<string, any>[] {
  if (Array.isArray(result)) return result.filter((value): value is Record<string, any> => value !== null && typeof value === "object");
  if (!result || typeof result !== "object") return [];
  const rows = (result as { rows?: unknown }).rows;
  return Array.isArray(rows)
    ? rows.flatMap((row) => row && typeof row === "object" && (row as any).doc ? [(row as any).doc] : [])
    : [];
}

function failedResult(result: unknown): boolean {
  if (!result || typeof result !== "object") return false;
  const value = result as Record<string, unknown>;
  return value.error === true || typeof value.error === "string" || value.ok === false
    || (Number.isFinite(Number(value.status)) && Number(value.status) >= 400);
}

function migratedPath(filePath: unknown, legacyRoot: string, blobRoot: string): unknown {
  if (typeof filePath !== "string") return filePath;
  const absolute = path.resolve(filePath);
  return inside(legacyRoot, absolute) ? path.join(blobRoot, path.relative(legacyRoot, absolute)) : filePath;
}

async function rewriteDatabasePaths(database: MigrationDatabase, legacyRoots: readonly string[], blobRoot: string): Promise<number> {
  if (database.allDocs === undefined) throw new TypeError("ZTools database does not expose allDocs for pluginData migration");
  const result = await database.allDocs({ include_docs: true, startkey: "pasteboard-pro:record:", endkey: "pasteboard-pro:record:\uffff" });
  if (failedResult(result)) throw new Error("PasteboardPro 迁移读取数据库失败");
  let rewritten = 0;
  for (const document of documents(result)) {
    const record = document.record;
    const origin = record?.origin;
    if (!origin || typeof origin !== "object") continue;
    let imagePath = origin.imagePath;
    for (const legacyRoot of legacyRoots) imagePath = migratedPath(imagePath, legacyRoot, blobRoot);
    if (imagePath === origin.imagePath) continue;
    const putResult = await database.put({ ...document, record: { ...record, origin: { ...origin, imagePath } } });
    if (failedResult(putResult)) throw new Error("PasteboardPro 迁移更新附件路径失败");
    rewritten += 1;
  }
  return rewritten;
}

type PluginDataMigrationMarker = Readonly<{
  version: 1;
  stages: Readonly<{
    copy: Readonly<{
      status: "verified";
      verifiedAt: string;
      roots: number;
      legacyRoots: readonly string[];
      blobRoot: string;
    }>;
    knownRecordRewrite:
      | Readonly<{ status: "pending" }>
      | Readonly<{
          status: "verified-for-returned-documents";
          verifiedAt: string;
          updatedRecords: number;
        }>;
  }>;
  legacyRetained: true;
  hostEnumerationCompleteness: "unverified";
}>;

/**
 * Check marker ancestors separately from the final directory entry.
 * @example await assertSafeDataRoot(dataRoot, false);
 */
async function assertSafeDataRoot(dataRoot: string, allowMissing: boolean): Promise<void> {
  const status = await inspectPathWithoutSymlinks(dataRoot, allowMissing);

  if (status !== undefined && !status.isDirectory()) {
    throw new TypeError("PasteboardPro 数据迁移只允许普通文件和目录");
  }
}

/**
 * Validate and read the same handle, bounding growth even after stat.
 * @example const text = await readMigrationMarker(paths.dataRoot);
 */
async function readMigrationMarker(dataRoot: string): Promise<string | undefined> {
  await assertSafeDataRoot(dataRoot, true);
  const markerPath = path.join(dataRoot, MIGRATION_MARKER_FILENAME);
  const noFollow = constants.O_NOFOLLOW ?? 0;
  const flags = constants.O_RDONLY | noFollow | (constants.O_NONBLOCK ?? 0);
  let handle: Awaited<ReturnType<typeof open>> | undefined;

  try {
    // Where O_NOFOLLOW is unavailable, compare the inspected entry to the opened handle.
    const entry = noFollow === 0 ? await lstat(markerPath) : undefined;

    if (entry?.isSymbolicLink()) {
      throw Object.assign(new Error("Symlink"), { code: "ELOOP" });
    }

    handle = await open(markerPath, flags);
    const status = await handle.stat();

    if (!status.isFile() || (entry && (entry.dev !== status.dev || entry.ino !== status.ino))) {
      throw new TypeError("PasteboardPro 数据迁移标记必须是普通文件");
    }

    if (status.size > MAX_MARKER_BYTES) {
      throw new RangeError("PasteboardPro 数据迁移标记超过 64 KiB");
    }

    const buffer = Buffer.allocUnsafe(MAX_MARKER_BYTES + 1);
    let total = 0;

    while (total < buffer.length) {
      const { bytesRead } = await handle.read(buffer, total, buffer.length - total, total);

      if (bytesRead === 0) {
        return buffer.toString("utf8", 0, total);
      }

      total += bytesRead;
    }

    throw new RangeError("PasteboardPro 数据迁移标记超过 64 KiB");
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;

    if (code === "ENOENT" && !handle) {
      return undefined;
    }

    if (code === "ELOOP") {
      throw Object.assign(new TypeError("PasteboardPro 数据迁移不允许符号链接", { cause: error }), { code });
    }

    throw error;
  } finally {
    await handle?.close();
  }
}

async function legacyTreeCoveredByBlobRoot(
  legacyRoot: string,
  blobRoot: string,
  verifiedAtMs: number,
): Promise<boolean> {
  for (const entry of await readdir(legacyRoot, { withFileTypes: true })) {
    const sourcePath = path.join(legacyRoot, entry.name);
    const destinationPath = path.join(blobRoot, entry.name);
    const sourceStatus = await lstat(sourcePath);
    if (sourceStatus.isSymbolicLink()) throw new TypeError("PasteboardPro 数据迁移不允许符号链接");
    let destinationStatus: Awaited<ReturnType<typeof lstat>>;
    try {
      destinationStatus = await lstat(destinationPath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
      throw error;
    }
    if (destinationStatus.isSymbolicLink()) throw new TypeError("PasteboardPro 数据迁移不允许符号链接");
    if (sourceStatus.isDirectory()) {
      if (!destinationStatus.isDirectory()) return false;
      if (!(await legacyTreeCoveredByBlobRoot(sourcePath, destinationPath, verifiedAtMs))) {
        return false;
      }
      continue;
    }
    if (!sourceStatus.isFile()) throw new TypeError("PasteboardPro 数据迁移只允许普通文件和目录");
    if (!destinationStatus.isFile()) return false;
    if (sourceStatus.size !== destinationStatus.size) return false;
    if (sourceStatus.mtimeMs > destinationStatus.mtimeMs) return false;
    if (Number.isFinite(verifiedAtMs) && Math.floor(sourceStatus.mtimeMs) > verifiedAtMs + 1) {
      return false;
    }
  }
  return true;
}

function sameSortedStrings(left: readonly string[], right: readonly string[]): boolean {
  if (left.length !== right.length) return false;
  const a = [...left].sort();
  const b = [...right].sort();
  return a.every((value, index) => value === b[index]);
}

/**
 * Ignore incomplete or malformed JSON, but propagate unsafe marker errors.
 * @example if (await hasVerifiedMigrationMarker(paths)) return;
 */
async function hasVerifiedMigrationMarker(paths: PasteboardProDataPaths): Promise<boolean> {
  const text = await readMigrationMarker(paths.dataRoot);

  if (text === undefined) {
    return false;
  }

  const blobRootStatus = await inspectPathWithoutSymlinks(paths.blobRoot, true);
  if (!blobRootStatus?.isDirectory()) return false;

  const presentLegacyRoots: string[] = [];
  for (const legacyRoot of paths.legacyBlobRoots) {
    const sourceStatus = await inspectPathWithoutSymlinks(legacyRoot, true);
    if (sourceStatus?.isDirectory()) {
      presentLegacyRoots.push(path.resolve(legacyRoot));
    }
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(text) as unknown;
  } catch {
    return false;
  }

  if (!parsed || typeof parsed !== "object") return false;
  const record = parsed as Record<string, unknown>;
  if (record.version !== 1) return false;
  const stages = record.stages as Record<string, unknown> | undefined;
  const copy = stages?.copy as Record<string, unknown> | undefined;
  const rewrite = stages?.knownRecordRewrite as Record<string, unknown> | undefined;
  if (
    copy?.status !== "verified" ||
    rewrite?.status !== "verified-for-returned-documents" ||
    typeof copy.roots !== "number" ||
    !Number.isInteger(copy.roots) ||
    copy.roots !== presentLegacyRoots.length
  ) {
    return false;
  }
  if (
    typeof copy.blobRoot === "string" &&
    path.resolve(copy.blobRoot) !== path.resolve(paths.blobRoot)
  ) {
    return false;
  }
  if (copy.legacyRoots !== undefined) {
    if (
      !Array.isArray(copy.legacyRoots) ||
      !copy.legacyRoots.every((entry): entry is string => typeof entry === "string")
    ) {
      return false;
    }
    const recordedRoots = copy.legacyRoots.map((entry) => path.resolve(entry));
    if (!sameSortedStrings(recordedRoots, presentLegacyRoots)) return false;
  }

  const verifiedAtMs = typeof copy.verifiedAt === "string" ? Date.parse(copy.verifiedAt) : Number.NaN;
  for (const legacyRoot of presentLegacyRoots) {
    if (!(await legacyTreeCoveredByBlobRoot(legacyRoot, paths.blobRoot, verifiedAtMs))) {
      return false;
    }
  }
  return true;
}

/**
 * Publish a complete private marker by replacing the directory entry, never its target.
 * @example await writeMigrationMarker(paths.dataRoot, marker);
 */
async function writeMigrationMarker(
  dataRoot: string,
  marker: PluginDataMigrationMarker,
): Promise<void> {
  await assertSafeDataRoot(dataRoot, true);
  await mkdir(dataRoot, { recursive: true });
  await assertSafeDataRoot(dataRoot, false);

  const markerPath = path.join(dataRoot, MIGRATION_MARKER_FILENAME);
  const tempPath = path.join(dataRoot, `.migration-marker.${process.pid}.${randomUUID()}.tmp`);
  const flags = constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0);
  const handle = await open(tempPath, flags, 0o600);

  try {
    try {
      await handle.writeFile(JSON.stringify(marker));
      await handle.sync();
    } finally {
      await handle.close();
    }

    await assertSafeDataRoot(dataRoot, false);
    await rename(tempPath, markerPath);
  } catch (error) {
    await unlink(tempPath).catch(() => undefined);
    throw error;
  }
}

/**
 * Resume verified migration stages, rejecting unsafe markers before copying data.
 * @example await migratePasteboardProPluginData(database, paths);
 */
export async function migratePasteboardProPluginData(database: MigrationDatabase, paths: PasteboardProDataPaths): Promise<void> {
  if (!paths.usesPluginData || paths.legacyBlobRoots.length === 0) return;
  if (await hasVerifiedMigrationMarker(paths)) return;
  const existingRoots: string[] = [];
  for (const legacyRoot of paths.legacyBlobRoots) {
    try {
      const sourceStatus = await inspectPathWithoutSymlinks(legacyRoot, true);
      if (!sourceStatus) continue;
      if (!sourceStatus.isDirectory()) continue;
      await assertSafeTree(legacyRoot);
      const destinationStatus = await inspectPathWithoutSymlinks(paths.blobRoot, true);
      if (destinationStatus) {
        if (!destinationStatus.isDirectory()) {
          throw new TypeError("PasteboardPro 数据迁移目标必须是普通目录");
        }
        await assertSafeTree(paths.blobRoot);
      }
      if (!(await copyAndVerify(legacyRoot, paths.blobRoot))) throw new Error("PasteboardPro 旧附件校验失败");
      existingRoots.push(path.resolve(legacyRoot));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  if (existingRoots.length === 0) return;
  const sortedLegacyRoots = [...existingRoots].sort();
  const resolvedBlobRoot = path.resolve(paths.blobRoot);
  const copyVerifiedAt = new Date().toISOString();
  await writeMigrationMarker(paths.dataRoot, {
    version: 1,
    stages: {
      copy: {
        status: "verified",
        verifiedAt: copyVerifiedAt,
        roots: existingRoots.length,
        legacyRoots: sortedLegacyRoots,
        blobRoot: resolvedBlobRoot,
      },
      knownRecordRewrite: { status: "pending" },
    },
    legacyRetained: true,
    hostEnumerationCompleteness: "unverified",
  });

  const updatedRecords = await rewriteDatabasePaths(database, existingRoots, paths.blobRoot);
  await writeMigrationMarker(paths.dataRoot, {
    version: 1,
    stages: {
      copy: {
        status: "verified",
        verifiedAt: copyVerifiedAt,
        roots: existingRoots.length,
        legacyRoots: sortedLegacyRoots,
        blobRoot: resolvedBlobRoot,
      },
      knownRecordRewrite: {
        status: "verified-for-returned-documents",
        verifiedAt: new Date().toISOString(),
        updatedRecords,
      },
    },
    legacyRetained: true,
    hostEnumerationCompleteness: "unverified",
  });
}
