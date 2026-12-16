/**
 * 存储仓库：把领域对象映射到平台 db 文档（宿主 ztools.db / 浏览器 localStorage）。
 * 文档划分见 docs/PLAN.md 第 3 节；读取全部走容错迁移，写入带 schemaVersion。
 * 图片像素走**内容寻址文件存储**（platform.imageFiles：宿主 pluginData 下按 SHA-256 命名），
 * 数据库里只留 images[] 元数据（sha256 指向文件）；正文用 {img:<slotId>} 标记引用（图文混排）。
 * 文件存储不可用（老宿主 / 缺 preload）或图片尚未迁移时，回退旧的槽存储：
 * 每张图一个仅挂附件的桩文档 sm/att/<slotId>（宿主）或 kv 键 sm/img/<slotId>（浏览器开发态）。
 * v1 单图结构（附件挂在 memo 文档上）读取时回退兼容，并在 loadAll 里物理迁移到桩文档。
 * 旧图 → 文件存储的搬迁、孤儿文件回收与旧副本的宽限期清理由 store 编排（本模块只提供原语）。
 */
import type { PlatformApi } from '../platform'
import {
  CONTENT_MAX_BYTES,
  DOC_PREFIX,
  KV_KEY,
  RICH_HTML_MAX_BYTES,
  type Group,
  type Memo,
  type MemoImage,
  type Settings
} from '../core/types'
import { allImageSlots } from '../core/inlineImage'
import { base64ToBytes, bytesToBase64, normalizeImageMime, parseDataUrl } from '../core/image'
import { CURRENT_SCHEMA_VERSION, migrateGroups, migrateMemo, migrateSettings } from '../core/migration'

/** 快照最多保留的条目数（单文档体积保护，超出部分截断并标记 truncated，恢复时 UI 提示）。 */
export const BACKUP_MAX_MEMOS = 500

/** 图片在 kv 中的键前缀（仅浏览器开发态使用）。 */
const IMG_KV_PREFIX = 'sm/img/'

/** 文件存储只收位图：SVG 等矢量格式不落图片目录（其字节不满足「图片文件」的形状约定）。 */
const RASTER_MIMES = new Set(['image/png', 'image/jpeg', 'image/jpg', 'image/gif', 'image/webp', 'image/bmp'])

/** 写入文件存储后的图片元数据：sha256 是文件名主体，mime 按文件头字节校正过。 */
export interface StoredImage {
  sha256: string
  mime: string
  bytes: number
}

export interface RepositoryData {
  memos: Memo[]
  groups: Group[]
  settings: Settings
}

export interface BackupData {
  savedAt: number
  groups: Group[]
  memos: Memo[]
  truncated: boolean
}

export interface Repository {
  loadAll(): RepositoryData
  saveMemo(memo: Memo): boolean
  removeMemo(id: string): boolean
  /** 图片文件存储（内容寻址，pluginData）是否可用；不可用时新图片回退旧槽存储。 */
  hasImageFiles(): boolean
  /** 图片目录的绝对路径（数据页展示用）；文件存储不可用返回 null。 */
  imageStoreDir(): string | null
  /**
   * 把图片字节写入文件存储，返回元数据（内容哈希 / 按字节校正的 MIME / 字节数）。
   * 文件存储不可用、非位图或写入失败返回 null（调用方改走 saveImage）。
   */
  storeImageBytes(bytes: Uint8Array, mime: string): StoredImage | null
  /** 文件存储里的全部图片（内容哈希列表，孤儿回收用）；不可用返回空数组。 */
  listImageFiles(): string[]
  /** 删除文件存储里的一个图片文件（没有任何条目引用时由回收调用）；返回是否确实删除了文件。 */
  removeImageFile(sha256: string): boolean
  /** 读取按 SHA-256 聚合的图片文件引用计数；缺失或损坏时返回空索引。 */
  getImageRefCounts(): Record<string, number>
  /** 持久化按 SHA-256 聚合的图片文件引用计数。 */
  saveImageRefCounts(counts: Record<string, number>): void
  /** 保存一张图片的像素（dataURL）到旧槽存储；调用方需先保存 memo 文档本身。 */
  saveImage(slotId: string, dataUrl: string): boolean
  /**
   * 按图片元数据读取原始字节与 MIME（展示/缩略图路径用，避免 base64 编解码往返）：
   * 文件存储按 sha256 取，缺失时回退旧槽存储（含旧结构 memo 文档附件）。
   * 传字符串槽 ID 时只走旧槽存储（旧数据迁移用）。不存在返回 null。
   */
  loadImageBytes(target: MemoImage | string): { bytes: Uint8Array; mime: string } | null
  /** 同 loadImageBytes，返回 dataURL；不存在返回 null。 */
  loadImage(target: MemoImage | string): string | null
  /** 清理旧槽存储里某个槽的像素与桩文档（条目删除时调用）；文件存储的图片不在此删除。 */
  removeImageSlot(slotId: string): boolean
  /** 旧图片副本的清理时间戳（见 store 的 LEGACY_IMAGE_GRACE_MS）；未安排返回 null。 */
  getLegacyPurgeAt(): number | null
  setLegacyPurgeAt(at: number): void
  /**
   * 清理旧槽存储：删除 keepSlots 之外的全部桩文档，返回删除数量。
   * 只有宿主的桩文档可枚举；浏览器开发态的图片在 kv 里（无枚举能力），不清理。
   */
  purgeLegacyImages(keepSlots: Set<string>): number
  saveGroups(groups: Group[]): boolean
  saveSettings(settings: Settings): boolean
  /** 智能复制「忽略这条」名单（存内容的 FNV 哈希数组，不含原文）。 */
  loadSmartIgnores(): string[]
  saveSmartIgnores(hashes: string[]): boolean
  saveBackup(memos: Memo[], groups: Group[]): boolean
  loadBackup(): BackupData | null
  getDraft<T = unknown>(): T | null
  saveDraft(draft: unknown): void
  clearDraft(): void
  /** 查询用户是否手动关闭了当前草稿的顶部提示。 */
  isDraftNoticeDismissed(): boolean
  /** 持久化用户手动关闭草稿提示的选择。 */
  dismissDraftNotice(): void
  /** 新草稿开始时清除旧草稿对应的关闭状态。 */
  clearDraftNoticeDismissed(): void
  isSeeded(): boolean
  markSeeded(): void
  /** 新手引导是否已看过（看完或跳过都算）：只看一次，重播走引导入口。 */
  isTourDone(): boolean
  markTourDone(): void
}

/** UTF-8 字节数（与编辑器侧 new Blob().size 同口径，中文内容不会绕过上限）。 */
function textBytes(text: string): number {
  return new TextEncoder().encode(text).length
}

/** 基于平台 db 构建仓库实例。 */
export function createRepository(platformApi: PlatformApi): Repository {
  const db = platformApi.db
  const kv = platformApi.kv
  const att = platformApi.attachments

  function saveMemoDoc(memo: Memo): boolean {
    if (textBytes(memo.content) > CONTENT_MAX_BYTES) return false
    if (memo.html && textBytes(memo.html) > RICH_HTML_MAX_BYTES) return false
    return db.putDoc(DOC_PREFIX.memo + memo.id, { ...memo, schemaVersion: CURRENT_SCHEMA_VERSION })
  }

  // ---- 图片像素数据 ----
  // 首选内容寻址文件存储（宿主 pluginData，像素不进数据库）；
  // 不可用时回退旧槽存储：宿主桩文档 sm/att/<slotId> 只挂附件（postAttachment 要求文档已存在），
  // 浏览器开发态（attachments=null）dataURL 直接放 kv。
  const files = platformApi.imageFiles ?? null

  function storeImageBytes(bytes: Uint8Array, mime: string): StoredImage | null {
    if (!files || bytes.length === 0 || !RASTER_MIMES.has(mime.trim().toLowerCase())) return null
    const stored = files.put(bytes, mime)
    return stored ? { sha256: stored.hash, mime: stored.mime, bytes: bytes.length } : null
  }

  function listImageFiles(): string[] {
    return files ? files.list() : []
  }

  function removeImageFile(sha256: string): boolean {
    return files ? files.remove(sha256) : false
  }

  /** 读取图片引用计数索引；过滤非法哈希和非正整数，避免损坏数据影响垃圾回收。 */
  function getImageRefCounts(): Record<string, number> {
    const raw = kv.getItem<unknown>(KV_KEY.imageRefCounts)
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
    const counts: Record<string, number> = {}
    for (const [hash, count] of Object.entries(raw)) {
      if (/^[a-f0-9]{64}$/.test(hash) && typeof count === 'number' && Number.isSafeInteger(count) && count > 0) counts[hash] = count
    }
    return counts
  }

  /** 持久化当前图片引用计数；空计数时移除键以保持存储精简。 */
  function saveImageRefCounts(counts: Record<string, number>): void {
    const valid = Object.fromEntries(Object.entries(counts).filter(([hash, count]) => /^[a-f0-9]{64}$/.test(hash) && Number.isSafeInteger(count) && count > 0))
    if (Object.keys(valid).length === 0) kv.removeItem(KV_KEY.imageRefCounts)
    else kv.setItem(KV_KEY.imageRefCounts, valid)
  }

  /** 图片目录绝对路径;文件存储不可用时为 null（数据页据此改用「存数据库附件」的说明）。 */
  function imageStoreDir(): string | null {
    return files ? files.dir : null
  }

  /** 旧槽存储读取：宿主读桩文档附件（旧结构唯一图片挂在 memo 文档上，槽 ID 约定等于 memoId），开发态读 kv。 */
  function loadLegacyBytes(slotId: string): { bytes: Uint8Array; mime: string } | null {
    if (att) {
      return att.get(DOC_PREFIX.image + slotId) ?? att.get(DOC_PREFIX.memo + slotId)
    }
    const dataUrl = kv.getItem<string>(IMG_KV_PREFIX + slotId)
    if (!dataUrl) return null
    const parsed = parseDataUrl(dataUrl)
    return parsed ? { bytes: base64ToBytes(parsed.base64), mime: parsed.mime } : null
  }

  function loadImageBytes(target: MemoImage | string): { bytes: Uint8Array; mime: string } | null {
    if (files && typeof target !== 'string' && target.sha256) {
      const stored = files.get(target.sha256)
      if (stored) return stored
    }
    return loadLegacyBytes(typeof target === 'string' ? target : target.id)
  }

  function loadImage(target: MemoImage | string): string | null {
    const data = loadImageBytes(target)
    if (!data) return null
    // mime 归一：宿主 getAttachmentType 返回值实现不一（可能缺 image/ 前缀），
    // 非 image/* 形式按字节魔数重新嗅探，保证拼出的 dataURL 过得了宿主白名单
    return `data:${normalizeImageMime(data.mime, data.bytes)};base64,${bytesToBase64(data.bytes)}`
  }

  function removeImageSlot(slotId: string): boolean {
    if (att) return db.removeDoc(DOC_PREFIX.image + slotId)
    kv.removeItem(IMG_KV_PREFIX + slotId)
    return true
  }

  function purgeLegacyImages(keepSlots: Set<string>): number {
    if (!att) return 0
    let removed = 0
    for (const doc of db.allDocs(DOC_PREFIX.image)) {
      if (keepSlots.has(doc.id.slice(DOC_PREFIX.image.length))) continue
      if (db.removeDoc(doc.id)) removed += 1
    }
    return removed
  }

  /** 旧槽存储写入（文件存储不可用时的回退）：宿主建桩文档挂附件，开发态 dataURL 放 kv。 */
  function saveImage(slotId: string, dataUrl: string): boolean {
    const parsed = parseDataUrl(dataUrl)
    if (!parsed) return false
    if (!att) {
      kv.setItem(IMG_KV_PREFIX + slotId, dataUrl)
      return true
    }
    const docId = DOC_PREFIX.image + slotId
    // 宿主附件不可覆盖：先删桩文档再重建，保证换图（同槽重写）不返回 conflict
    db.removeDoc(docId)
    if (!db.putDoc(docId, { stub: true, schemaVersion: CURRENT_SCHEMA_VERSION })) return false
    return att.put(docId, parsed.mime, base64ToBytes(parsed.base64))
  }

  /**
   * 旧结构物理迁移：把挂在 memo 文档附件上的唯一图片搬到槽桩文档，
   * 再重写 memo 文档剥掉附件（避免字节双份、缩小同步正文）。幂等：
   * 桩文档已有附件则只做剥离；无旧附件则整体跳过。
   */
  function migrateLegacyAttachment(memo: Memo): void {
    if (!att) return
    // 旧结构的槽 ID 等于 memoId；新结构槽是独立 ID，不存在此形态
    if (!memo.images?.some((img) => img.id === memo.id)) return
    const stubDocId = DOC_PREFIX.image + memo.id
    const memoDocId = DOC_PREFIX.memo + memo.id
    if (!att.get(stubDocId)) {
      const legacy = att.get(memoDocId)
      if (!legacy) return
      if (!db.putDoc(stubDocId, { stub: true, schemaVersion: CURRENT_SCHEMA_VERSION })) return
      if (!att.put(stubDocId, legacy.mime, legacy.bytes)) return
    }
    // 剥离 memo 文档附件：删文档后按原字段重建（putDoc 的冲突重试逻辑照常兜底）
    const doc = db.getDoc<Record<string, unknown>>(memoDocId)
    if (!doc || !doc.value._attachments) return
    const { _attachments, ...rest } = doc.value
    void _attachments
    if (db.removeDoc(memoDocId)) db.putDoc(memoDocId, rest)
  }

  /** 清掉遗留的软删除文档（回收站已移除；升级用户首启时物理清理）与 dev 态图片 kv。 */
  function purgeLegacyTrash(): void {
    for (const doc of db.allDocs(DOC_PREFIX.memo)) {
      const legacyDeleted = (doc.value as { deletedAt?: unknown } | null)?.deletedAt
      if (legacyDeleted) {
        db.removeDoc(doc.id)
        kv.removeItem(IMG_KV_PREFIX + doc.id.slice(DOC_PREFIX.memo.length))
      }
    }
  }

  return {
    loadAll() {
      purgeLegacyTrash()
      const memoDocs = db.allDocs(DOC_PREFIX.memo)
      const memos: Memo[] = []
      for (const doc of memoDocs) {
        const memo = migrateMemo(doc.value)
        if (memo) memos.push(memo)
      }
      // 旧附件物理迁移（宿主；失败不影响加载，读取路径仍有 memo 文档回退）
      for (const memo of memos) migrateLegacyAttachment(memo)
      const groupsDoc = db.getDoc<{ groups?: unknown; schemaVersion?: number }>(DOC_PREFIX.groups)
      const groups = groupsDoc ? migrateGroups(groupsDoc.value?.groups) : []
      const settingsDoc = db.getDoc<unknown>(DOC_PREFIX.settings)
      const settings = settingsDoc ? migrateSettings(settingsDoc.value) : migrateSettings(null)
      return { memos, groups, settings }
    },
    saveMemo(memo) {
      return saveMemoDoc(memo)
    },
    removeMemo(id) {
      // 宿主：删文档连带清附件；旧图的桩文档一并删除（像素随条目走）。
      // 已迁到文件存储的图只删条目文档：图片文件按内容寻址、可能被多条备忘共用，由启动时的孤儿回收清理；
      // 它留在旧槽里的副本也不在这里删——宽限期内其他设备还要靠它迁出各自的本地文件（见 store 的清理编排）
      const memoDoc = db.getDoc<Memo>(DOC_PREFIX.memo + id)
      const images = memoDoc?.value.images
      const legacySlots = images?.length ? images.filter((img) => !img.sha256).map((img) => img.id) : allImageSlots(memoDoc?.value ?? { id, images: [] })
      for (const slot of legacySlots) {
        if (att) db.removeDoc(DOC_PREFIX.image + slot)
        kv.removeItem(IMG_KV_PREFIX + slot)
      }
      // 浏览器开发态：再清 kv 里的旧结构图片数据（槽 ID == memoId 时同键，幂等）
      kv.removeItem(IMG_KV_PREFIX + id)
      return db.removeDoc(DOC_PREFIX.memo + id)
    },
    hasImageFiles: () => files !== null,
    imageStoreDir,
    storeImageBytes,
    listImageFiles,
    removeImageFile,
    getImageRefCounts,
    saveImageRefCounts,
    saveImage,
    loadImage,
    loadImageBytes,
    removeImageSlot,
    getLegacyPurgeAt() {
      const at = kv.getItem<unknown>(KV_KEY.legacyImagePurgeAt)
      return typeof at === 'number' && Number.isFinite(at) ? at : null
    },
    setLegacyPurgeAt(at) {
      kv.setItem(KV_KEY.legacyImagePurgeAt, at)
    },
    purgeLegacyImages,
    saveGroups(groups) {
      return db.putDoc(DOC_PREFIX.groups, { groups, schemaVersion: CURRENT_SCHEMA_VERSION })
    },
    saveSettings(settings) {
      return db.putDoc(DOC_PREFIX.settings, { ...settings, schemaVersion: CURRENT_SCHEMA_VERSION })
    },
    loadSmartIgnores() {
      const doc = db.getDoc<{ hashes?: unknown }>(DOC_PREFIX.smartIgnores)
      const hashes = doc?.value?.hashes
      if (!Array.isArray(hashes)) return []
      return hashes.filter((h): h is string => typeof h === 'string')
    },
    saveSmartIgnores(hashes) {
      return db.putDoc(DOC_PREFIX.smartIgnores, { hashes, schemaVersion: CURRENT_SCHEMA_VERSION })
    },
    saveBackup(memos, groups) {
      const truncated = memos.length > BACKUP_MAX_MEMOS
      const payload: BackupData = {
        savedAt: Date.now(),
        groups,
        memos: memos.slice(0, BACKUP_MAX_MEMOS),
        truncated
      }
      return db.putDoc(DOC_PREFIX.backup, { ...payload, schemaVersion: CURRENT_SCHEMA_VERSION })
    },
    loadBackup() {
      const doc = db.getDoc<BackupData>(DOC_PREFIX.backup)
      if (!doc || !doc.value || !Array.isArray(doc.value.memos)) return null
      const value = doc.value
      return {
        savedAt: value.savedAt ?? 0,
        truncated: Boolean(value.truncated),
        groups: migrateGroups(value.groups),
        memos: value.memos.map(migrateMemo).filter((m): m is Memo => m !== null)
      }
    },
    getDraft<T>() {
      return kv.getItem<T>(KV_KEY.draft)
    },
    saveDraft(draft) {
      kv.setItem(KV_KEY.draft, draft)
    },
    clearDraft() {
      kv.removeItem(KV_KEY.draft)
    },
    isDraftNoticeDismissed() {
      return kv.getItem<boolean>(KV_KEY.draftNoticeDismissed) === true
    },
    dismissDraftNotice() {
      kv.setItem(KV_KEY.draftNoticeDismissed, true)
    },
    clearDraftNoticeDismissed() {
      kv.removeItem(KV_KEY.draftNoticeDismissed)
    },
    isSeeded() {
      return kv.getItem<boolean>(KV_KEY.seeded) === true
    },
    markSeeded() {
      kv.setItem(KV_KEY.seeded, true)
    },
    isTourDone() {
      return kv.getItem<boolean>(KV_KEY.tourDone) === true
    },
    markTourDone() {
      kv.setItem(KV_KEY.tourDone, true)
    }
  }
}
