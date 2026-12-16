/**
 * 脏数据容错：从 db 读出的文档逐字段归一化。
 * 目标：任何一条坏数据最多自身被丢弃（返回 null），绝不让整个列表白屏。
 * 长度硬上限：content/html/ocrText/keyword 超限时截断保留，防止恶意或损坏的导入文件拖垮内存与检索。
 */
import {
  CONTENT_SANITIZE_MAX_BYTES,
  DEFAULT_SETTINGS,
  MAX_TAG_LEN,
  MAX_TAGS,
  QUICK_KEY_MODIFIERS,
  QUICK_KEY_ORDER,
  SKINS,
  type Group,
  type Memo,
  type MemoImage,
  type Settings,
  type SmartCopySettings
} from './types'
import { MAX_MEMO_IMAGES, isImageOnlyContent, parseImageTokens } from './inlineImage'
import { SMART_COPY_TYPES } from './smartCopy/types'
import { ASSIGNABLE_KEYS } from './keyboardLayout'
import { hasSecretMark, parseRich, plainToRich, richToHtml, secretizeText } from './richContent'

/** UTF-8 字节数（与编辑器侧 new Blob().size 口径一致，避免中文内容绕过上限）。 */
function utf8Bytes(text: string): number {
  return new TextEncoder().encode(text).length
}

/** 截断到不超过 maxBytes（按 UTF-8 计），从尾部往前回退完整字符。 */
function clampBytes(text: string, maxBytes: number): string {
  if (utf8Bytes(text) <= maxBytes) return text
  // 按字符粒度二分收缩：超限内容本来就是异常数据，不追求精确边界
  let lo = 0
  let hi = text.length
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2)
    if (utf8Bytes(text.slice(0, mid)) <= maxBytes) lo = mid
    else hi = mid - 1
  }
  return text.slice(0, Math.max(0, lo))
}

function asString(v: unknown, fallback = ''): string {
  return typeof v === 'string' ? v : fallback
}

function asBool(v: unknown, fallback = false): boolean {
  return typeof v === 'boolean' ? v : fallback
}

function asInt(v: unknown, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? Math.trunc(v) : fallback
}

/** 基准字体大小的合法区间（与设置页滑杆范围一致）。 */
export const BASE_FONT_MIN = 12
export const BASE_FONT_MAX = 20

/** 动画速度倍率区间（每 0.1 档可调，与设置页滑杆一致）。 */
export const ANIMATION_SPEED_MIN = 0
export const ANIMATION_SPEED_MAX = 3

/** 基准字体大小归一化：非法值回退默认，越界值收敛到最近边界。 */
function clampFontSize(v: unknown, fallback: number): number {
  const n = asInt(v, fallback)
  return Math.min(BASE_FONT_MAX, Math.max(BASE_FONT_MIN, n))
}

/** 动画速度倍率归一化：非法值回退默认，并限制在 0~3、精确到 0.1。 */
function clampAnimationSpeed(v: unknown, fallback: number): number {
  const n = typeof v === 'number' && Number.isFinite(v) ? v : fallback
  return Math.round(Math.min(ANIMATION_SPEED_MAX, Math.max(ANIMATION_SPEED_MIN, n)) * 10) / 10
}

function asTimestamp(v: unknown, fallback: number | null): number | null {
  if (typeof v === 'number' && Number.isFinite(v) && v >= 0) return Math.trunc(v)
  return fallback
}

/** 归一化 MIME：仅接受 image/* 并小写；非法值回退 image/png。 */
function normalizeMime(raw: unknown): string {
  const value = asString(raw).trim()
  return /^image\/[a-z0-9.+-]+$/i.test(value) ? value.toLowerCase() : 'image/png'
}

/** 归一化图片文件哈希：只接受 64 位小写十六进制（文件名主体），其余视为旧图（无文件）。 */
function normalizeSha256(raw: unknown): string | undefined {
  const value = asString(raw).trim()
  return /^[0-9a-f]{64}$/.test(value) ? value : undefined
}

/** 归一化一张内嵌图片；id 缺失返回 null（该图被丢弃）。 */
function sanitizeMemoImage(raw: unknown): MemoImage | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const id = asString(r.id).trim()
  if (!id) return null
  return {
    id: id.slice(0, 64),
    mime: normalizeMime(r.mime),
    hash: asString(r.hash).trim().slice(0, 32),
    sha256: normalizeSha256(r.sha256),
    width: Math.max(0, asInt(r.width, 0)),
    height: Math.max(0, asInt(r.height, 0)),
    bytes: Math.max(0, asInt(r.bytes, 0)),
    ocrText: clampBytes(asString(r.ocrText).trim(), 32 * 1024) || undefined
  }
}

/**
 * 归一化一条备忘；id 缺失或类型根本不对时返回 null（该条被隔离）。
 * 旧版软删除（deletedAt）字段直接忽略——回收站已移除，遗留软删文档由存储层物理清理。
 * 图片：v1 单图结构（imageHash 等）就地升级为 images[0]（槽 ID 复用 memoId），
 * kind 依「正文除图片标记外无文字」推导为纯图（'image'）或文字/混排（'text'）。
 */
export function sanitizeMemo(raw: unknown): Memo | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const id = asString(r.id).trim()
  if (!id) return null
  const now = Date.now()
  const updatedAt = asTimestamp(r.updatedAt, null)
  // createdAt 缺失时优先借用 updatedAt（保持 created 排序稳定），都缺才用当前时间
  const createdAt = asTimestamp(r.createdAt, updatedAt ?? now) ?? now
  const tags = Array.isArray(r.tags)
    ? r.tags
        .filter((t): t is string => typeof t === 'string')
        .map((t) => t.trim().slice(0, MAX_TAG_LEN))
        .filter((t) => t.length > 0)
        .slice(0, MAX_TAGS)
    : []
  const keywordRaw = asString(r.keyword).trim().slice(0, 60)
  const legacyOcr = clampBytes(asString(r.ocrText).trim(), 32 * 1024)

  // 图片数组归一化；v1 旧结构（无 images 但有 imageHash）合成为 images[0]
  let images: MemoImage[] = Array.isArray(r.images)
    ? r.images.map(sanitizeMemoImage).filter((img): img is MemoImage => img !== null)
    : []
  if (images.length === 0 && asString(r.imageHash).trim()) {
    images = [
      {
        id,
        mime: normalizeMime(r.mime),
        hash: asString(r.imageHash).trim(),
        width: Math.max(0, asInt(r.imageWidth, 0)),
        height: Math.max(0, asInt(r.imageHeight, 0)),
        bytes: Math.max(0, asInt(r.imageBytes, 0)),
        ocrText: legacyOcr || undefined
      }
    ]
  }
  if (images.length > MAX_MEMO_IMAGES) images = images.slice(0, MAX_MEMO_IMAGES)
  let content = clampBytes(asString(r.content), CONTENT_SANITIZE_MAX_BYTES)
  // 兜底保证图片可见：携带图片的正文必须至少引用一张（否则图存在却无处渲染、
  // 编辑保存时会被当作未引用图片丢弃）；旧结构升级在这里补写首个标记
  if (images.length > 0 && parseImageTokens(content).length === 0) {
    content = `{img:${images[0]!.id}}` + (content ? `\n${content}` : '')
  }
  // 富文本正文只做长度兜底：标签/属性白名单在展示与编辑入口统一归一（core/richContent.ts），
  // 读取时不逐条解析 HTML，避免拖慢启动
  let html = clampBytes(asString(r.html).trim(), CONTENT_SANITIZE_MAX_BYTES) || undefined
  // 旧「整条敏感」结构迁移：早期版本把敏感记在条目上（sensitive: true，整条遮罩），
  // 现在敏感是行内标记（span.sm-secret）。读到这种旧条目时把正文的全部文字就地包进标记——
  // 隐藏效果不变，用户之后可以在编辑器里缩小/拆分范围；代码块内的文字不参与（标记在那存不住）。
  if (asBool(r.sensitive) && !hasSecretMark(html)) {
    html = richToHtml(secretizeText(html ? parseRich(html) : plainToRich(content)))
  }

  return {
    id,
    title: clampBytes(asString(r.title).trim(), 8 * 1024),
    content,
    html,
    kind: images.length > 0 && isImageOnlyContent(content) ? 'image' : 'text',
    images: images.length > 0 ? images : undefined,
    // 全部图片识别文字的合并视图（检索/导出/展示共用；逐图明细在 images[].ocrText）
    ocrText: images.map((img) => img.ocrText ?? '').filter(Boolean).join('\n') || undefined,
    groupId: typeof r.groupId === 'string' && r.groupId ? r.groupId : null,
    tags,
    keyword: keywordRaw || undefined,
    pinned: asBool(r.pinned),
    order: asInt(r.order, Number.MAX_SAFE_INTEGER / 2),
    useCount: Math.max(0, asInt(r.useCount, 0)),
    lastUsedAt: asTimestamp(r.lastUsedAt, null),
    createdAt,
    updatedAt: updatedAt ?? createdAt
  }
}

/** 归一化一个分组；id/name 缺失返回 null。 */
export function sanitizeGroup(raw: unknown): Group | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const id = asString(r.id).trim()
  const name = asString(r.name).trim()
  if (!id || !name) return null
  const color = asString(r.color).trim()
  return {
    id,
    name: name.slice(0, 30),
    color: /^#[0-9a-fA-F]{3,8}$/.test(color) ? color : undefined,
    order: asInt(r.order, Number.MAX_SAFE_INTEGER / 2)
  }
}

/** 只保留合法的单个数字或字母，统一小写并去重。空数组表示用户主动启用所有键。 */
function sanitizeDisabledQuickKeys(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [...DEFAULT_SETTINGS.disabledQuickKeys]
  const disabled = new Set<string>()
  for (const value of raw) {
    if (typeof value === 'string' && /^[0-9a-z]$/i.test(value)) disabled.add(value.toLowerCase())
  }
  return [...QUICK_KEY_ORDER].filter((key) => disabled.has(key))
}

/** 保留合法的自定义顺序并去重。旧版只补齐数字和字母，避免升级后自动启用功能键。 */
function sanitizeQuickKeyOrder(raw: unknown): string[] {
  const order = new Set<string>()
  if (Array.isArray(raw)) {
    for (const value of raw) {
      if (typeof value !== 'string') continue
      const key = /^[A-Z]$/.test(value) ? value.toLowerCase() : value
      if (ASSIGNABLE_KEYS.has(key)) order.add(key)
    }
  }
  return [...new Set([...order, ...QUICK_KEY_ORDER])]
}

/**
 * 归一化设置：缺失或非法的字段回退默认值（含旧版未保存的界面语言），永不返回 null。
 * 序号禁用名单缺失时保留原版编号，显式配置则只接受数字和字母。
 * smartCopy 为嵌套对象：整体缺失/坏形回退默认；逐类型补全缺省键（旧版本设置无此字段时自动落默认）。
 */
export function sanitizeSettings(raw: unknown): Settings {
  const base = { ...DEFAULT_SETTINGS }
  if (!raw || typeof raw !== 'object') return base
  const r = raw as Record<string, unknown>
  const sortBy = asString(r.sortBy)
  const density = asString(r.density)
  const enterAction = asString(r.enterAction)
  const listMode = asString(r.listMode)
  const themeMode = asString(r.themeMode)
  const skin = asString(r.skin)
  const quickKeyModifier = asString(r.quickKeyModifier)
  return {
    schemaVersion: asInt(r.schemaVersion, base.schemaVersion),
    enterAction: enterAction === 'copy' ? 'copy' : enterAction === 'paste' ? 'paste' : base.enterAction,
    sortBy: (['smart', 'manual', 'updated', 'created'] as const).includes(sortBy as never)
      ? (sortBy as Settings['sortBy'])
      : base.sortBy,
    density: density === 'compact' ? 'compact' : density === 'comfortable' ? 'comfortable' : base.density,
    listMode: listMode === 'full' ? 'full' : listMode === 'brief' ? 'brief' : base.listMode,
    // 老版本和不支持的语言统一沿用默认中文。
    locale: r.locale === 'en-US' || r.locale === 'zh-CN' ? r.locale : base.locale,
    themeMode:
      themeMode === 'light' || themeMode === 'dark' || themeMode === 'system' ? themeMode : base.themeMode,
    // 旧版设置没有皮肤字段：回退默认石墨；未知皮肤名（降级/手改数据）同样回退，不让界面无样式
    skin: (SKINS as readonly string[]).includes(skin) ? (skin as Settings['skin']) : base.skin,
    // 基准字体大小：合法区间 12~20px，越界/非法值收敛回最近边界或默认值
    baseFontSize: clampFontSize(r.baseFontSize, base.baseFontSize),
    // 动画速度倍率：限制在 0~3，按 0.1 档归一化；旧版设置缺失时默认 1
    animationSpeed: clampAnimationSpeed(r.animationSpeed, base.animationSpeed),
    // 旧版设置没有该字段时回退 Alt；非法值同样回退，避免记忆了一串无效修饰键
    quickKeyModifier: (QUICK_KEY_MODIFIERS as readonly string[]).includes(quickKeyModifier)
      ? (quickKeyModifier as Settings['quickKeyModifier'])
      : base.quickKeyModifier,
    disabledQuickKeys: sanitizeDisabledQuickKeys(r.disabledQuickKeys),
    quickKeyOrder: sanitizeQuickKeyOrder(r.quickKeyOrder),
    restoreClipboard: asBool(r.restoreClipboard, base.restoreClipboard),
    recordUsage: asBool(r.recordUsage, base.recordUsage),
    imageOcrEnabled: asBool(r.imageOcrEnabled, base.imageOcrEnabled),
    sensitiveCopyable: asBool(r.sensitiveCopyable, base.sensitiveCopyable),
    smartCopy: sanitizeSmartCopy(r.smartCopy)
  }
}

/**
 * 归一化智能复制子设置：非对象回退默认；布尔字段逐个容错；
 * 类型开关按白名单键收敛，缺省键补 true（默认开启）。
 */
function sanitizeSmartCopy(raw: unknown): SmartCopySettings {
  const base = DEFAULT_SETTINGS.smartCopy
  if (!raw || typeof raw !== 'object') return { ...base, types: { ...base.types } }
  const r = raw as Record<string, unknown>
  const types = { ...base.types }
  for (const key of SMART_COPY_TYPES) {
    const v = (r.types as Record<string, unknown> | undefined)?.[key]
    if (typeof v === 'boolean') types[key] = v
  }
  return {
    enabled: asBool(r.enabled, base.enabled),
    types
  }
}

/** 归一化分组集合文档（数组或坏形状都收敛为分组数组）。 */
export function sanitizeGroupList(raw: unknown): Group[] {
  if (!Array.isArray(raw)) return []
  return raw.map(sanitizeGroup).filter((g): g is Group => g !== null)
}
