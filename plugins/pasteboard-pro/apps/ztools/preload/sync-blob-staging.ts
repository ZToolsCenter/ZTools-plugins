import { randomUUID } from "node:crypto";
import { chmod, mkdtemp, open, readFile, realpath, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import type { SyncBlob } from "./sync-vault-objects";

/** Maximum total pre-downloaded blob bytes retained in RAM per sync pass. */
export const MAX_PRE_DOWNLOAD_BLOB_MEMORY_BYTES = 64 * 1024 * 1024;

/** Configuration options for bounded sync blob staging. */
export type SyncBlobStagingOptions = Readonly<{
  maxMemoryBytes?: number;
  stagingParentDir?: string;
}>;

type StagedBlobEntry =
  | Readonly<{
      kind: "memory";
      blob: SyncBlob;
    }>
  | Readonly<{
      kind: "file";
      id: string;
      mediaType: string;
      filePath: string;
      byteLength: number;
    }>;

/**
 * Bounded staging pool for pre-downloaded sync blobs. Keeps blobs in memory
 * up to `maxMemoryBytes` (default 64 MiB) and spills overflow blobs into a
 * private temporary directory cleaned up unconditionally by `dispose()`.
 */
export class SyncBlobStagingPool {
  private readonly maxMemoryBytes: number;
  private readonly stagingParentDir: string | undefined;
  private readonly entries = new Map<string, StagedBlobEntry>();
  private inMemoryByteCount = 0;
  private spilledFileTotal = 0;
  private tempDir: string | undefined;

  constructor(options: SyncBlobStagingOptions = {}) {
    const budget = options.maxMemoryBytes ?? MAX_PRE_DOWNLOAD_BLOB_MEMORY_BYTES;
    if (!Number.isSafeInteger(budget) || budget < 0) {
      throw new RangeError("Sync blob memory budget must be a non-negative integer");
    }
    this.maxMemoryBytes = budget;
    this.stagingParentDir = options.stagingParentDir;
  }

  get size(): number {
    return this.entries.size;
  }

  get inMemoryBytes(): number {
    return this.inMemoryByteCount;
  }

  get stagedFileCount(): number {
    return this.spilledFileTotal;
  }

  has(blobId: string): boolean {
    return this.entries.has(blobId);
  }

  private async ensureTempDir(): Promise<string> {
    if (this.tempDir !== undefined) {
      return this.tempDir;
    }
    const parent =
      this.stagingParentDir !== undefined
        ? path.resolve(this.stagingParentDir)
        : await realpath(os.tmpdir());
    const created = await mkdtemp(path.join(parent, "pasteboard-pro-sync-blobs-"));
    try {
      await chmod(created, 0o700);
    } catch {
      // Best-effort permission tightening on platforms that ignore POSIX modes.
    }
    this.tempDir = created;
    return created;
  }

  private async evictExisting(blobId: string): Promise<void> {
    const existing = this.entries.get(blobId);
    if (existing === undefined) {
      return;
    }
    this.entries.delete(blobId);
    if (existing.kind === "memory") {
      this.inMemoryByteCount = Math.max(0, this.inMemoryByteCount - existing.blob.bytes.byteLength);
      return;
    }
    await rm(existing.filePath, { force: true }).catch(() => undefined);
  }

  async stage(blob: SyncBlob): Promise<void> {
    await this.evictExisting(blob.id);
    const byteLength = blob.bytes.byteLength;
    if (this.inMemoryByteCount + byteLength <= this.maxMemoryBytes) {
      this.entries.set(blob.id, { kind: "memory", blob });
      this.inMemoryByteCount += byteLength;
      return;
    }

    const dir = await this.ensureTempDir();
    const filePath = path.join(dir, `${randomUUID()}.blob`);
    const handle = await open(filePath, "wx", 0o600);
    try {
      await handle.writeFile(blob.bytes);
    } catch (error) {
      await handle.close().catch(() => undefined);
      await rm(filePath, { force: true }).catch(() => undefined);
      throw error;
    }
    await handle.close();
    this.spilledFileTotal += 1;
    this.entries.set(blob.id, {
      kind: "file",
      id: blob.id,
      mediaType: blob.mediaType,
      filePath,
      byteLength,
    });
  }

  async take(blobId: string): Promise<SyncBlob | undefined> {
    const entry = this.entries.get(blobId);
    if (entry === undefined) {
      return undefined;
    }
    this.entries.delete(blobId);
    if (entry.kind === "memory") {
      this.inMemoryByteCount = Math.max(0, this.inMemoryByteCount - entry.blob.bytes.byteLength);
      return entry.blob;
    }

    try {
      const content = await readFile(entry.filePath);
      if (content.byteLength !== entry.byteLength) {
        throw new Error(`Staged blob ${entry.id} byte length changed before commit`);
      }
      return {
        id: entry.id,
        mediaType: entry.mediaType,
        bytes: new Uint8Array(content),
      };
    } finally {
      await rm(entry.filePath, { force: true }).catch(() => undefined);
    }
  }

  async dispose(): Promise<void> {
    this.entries.clear();
    this.inMemoryByteCount = 0;
    const dir = this.tempDir;
    this.tempDir = undefined;
    if (dir !== undefined) {
      await rm(dir, { recursive: true, force: true }).catch(() => undefined);
    }
  }
}
