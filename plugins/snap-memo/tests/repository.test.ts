import { beforeEach, describe, expect, it } from 'vitest'
import { createRepository, BACKUP_MAX_MEMOS, type Repository } from '../src/store/repository'
import type { PlatformApi } from '../src/platform'
import { RICH_HTML_MAX_BYTES, type Memo, type MemoImage } from '../src/core/types'
import { base64ToBytes, fnv1aHash, parseDataUrl } from '../src/core/image'

/**
 * 测试用文件哈希：8 个不同种子的 FNV 拼成 64 位十六进制，形状与 preload 的 SHA-256 文件名一致
 * （测试环境没有 Node 类型声明，不依赖 node:crypto）。
 */
function fakeSha256(bytes: Uint8Array): string {
  const sample = `${bytes.length}:${Array.from(bytes.subarray(0, 64)).join(',')}`
  let out = ''
  for (let i = 0; i < 8; i++) out += fnv1aHash(`${i}:${sample}`)
  return out
}

/** 纯内存平台实现（kv 图片路径，attachments=null，与浏览器开发态一致）。 */
function fakePlatform(): PlatformApi {
  const docs = new Map<string, unknown>()
  const kv = new Map<string, unknown>()
  const base: Pick<PlatformApi, 'kind' | 'isMac'> = { kind: 'browser', isMac: true }
  return {
    ...base,
    onPluginEnter: () => {},
    onPluginOut: () => {},
    onPluginDetach: () => {},
    onDbPull: () => {},
    outPlugin: () => {},
    showMainWindow: () => {},
    subInput: null,
    setExpendHeight: () => {},
    copyText: async () => false,
    pasteText: async () => 'failed',
    readClipboardText: async () => null,
    copyImage: async () => false,
    pasteImage: async () => 'failed',
    readClipboardImage: async () => null,
    openImageExternal: async () => ({ ok: true }),
    openImageFloat: async () => ({ ok: true }),
    ocr: null,
    fonts: null,
    addressModel: null,
    hostData: null,
    db: {
      getDoc: <T>(id: string) => {
        const value = docs.get(id)
        return value === undefined ? null : ({ id, value: value as T } as { id: string; value: T })
      },
      putDoc: (id: string, value: unknown) => {
        docs.set(id, value)
        return true
      },
      removeDoc: (id: string) => {
        const had = docs.delete(id)
        return had
      },
      allDocs: (prefix: string) =>
        [...docs.entries()]
          .filter(([id]) => id.startsWith(prefix))
          .map(([id, value]) => ({ id, value }))
    },
    attachments: null,
    imageFiles: null,
    kv: {
      getItem: <T>(key: string) => (kv.has(key) ? (kv.get(key) as T) : null),
      setItem: (key: string, value: unknown) => void kv.set(key, value),
      removeItem: (key: string) => void kv.delete(key)
    },
    files: {
      pickAndReadText: async () => null,
      pickSaveAndWrite: async () => 'error',
      pickImage: async () => null
    },
    features: null,
    notify: () => {},
    openExternal: () => true,
    isDark: () => false,
    watchDark: () => () => {}
  }
}

function memo(id: string, partial: Partial<Memo> = {}): Memo {
  return {
    id,
    title: '',
    content: `content-${id}`,
    groupId: null,
    tags: [],
    pinned: false,
    order: 0,
    useCount: 0,
    lastUsedAt: null,
    createdAt: 1,
    updatedAt: 1,
    ...partial
  }
}

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

let repo: Repository
let platform: PlatformApi

beforeEach(() => {
  platform = fakePlatform()
  repo = createRepository(platform)
})

describe('界面语言', () => {
  it('保存后重新创建仓库仍能读回所选语言', () => {
    const defaults = repo.loadAll().settings
    expect(defaults.locale).toBe('zh-CN')
    expect(repo.saveSettings({ ...defaults, locale: 'en-US' })).toBe(true)
    expect(createRepository(platform).loadAll().settings.locale).toBe('en-US')
  })
})

describe('序号设置', () => {
  it('重新加载时保留修饰键、禁用名单以及显式启用全部按键的选择', () => {
    const defaults = repo.loadAll().settings
    expect(defaults.disabledQuickKeys).toEqual(['0'])
    const quickKeyOrder = ['F3', 'Semicolon', ...defaults.quickKeyOrder.slice().reverse()]
    for (const disabledQuickKeys of [['1', 'a', 'z'], []]) {
      expect(repo.saveSettings({ ...defaults, quickKeyModifier: 'shift', disabledQuickKeys, quickKeyOrder })).toBe(true)
      expect(createRepository(platform).loadAll().settings).toMatchObject({
        quickKeyModifier: 'shift',
        quickKeyOrder,
        disabledQuickKeys
      })
    }
  })
})

describe('备份截断', () => {
  it('超过 500 条时截断并标记 truncated', () => {
    const many = Array.from({ length: BACKUP_MAX_MEMOS + 50 }, (_, i) => memo(`m${i}`))
    expect(repo.saveBackup(many, [])).toBe(true)
    const backup = repo.loadBackup()
    expect(backup).not.toBeNull()
    expect(backup?.truncated).toBe(true)
    expect(backup?.memos).toHaveLength(BACKUP_MAX_MEMOS)
  })

  it('未超量时完整保留且不标记', () => {
    repo.saveBackup([memo('a'), memo('b')], [])
    const backup = repo.loadBackup()
    expect(backup?.truncated).toBe(false)
    expect(backup?.memos).toHaveLength(2)
  })

  it('坏备份文档返回 null（不白屏）', () => {
    platform.db.putDoc('sm/backup', { junk: 1 })
    expect(repo.loadBackup()).toBeNull()
  })
})

describe('内容上限（UTF-8 字节口径）', () => {
  it('9 万汉字（270KB 字节、9 万 UTF-16 码元）被拒绝——长度口径会漏放', () => {
    const big = memo('big', { content: '汉'.repeat(90_000) })
    expect(repo.saveMemo(big)).toBe(false)
  })

  it('常规内容正常保存并可读回', () => {
    expect(repo.saveMemo(memo('ok', { content: '普通内容' }))).toBe(true)
    expect(repo.loadAll().memos.map((m) => m.id)).toContain('ok')
  })

  it('富文本正文单独计量：超过上限拒绝保存，上限内随文档读回', () => {
    const html = '<p><strong>a</strong></p>'.repeat(3000) // 约 72KB
    expect(repo.saveMemo(memo('rich', { content: 'a'.repeat(3000), html }))).toBe(true)
    expect(repo.loadAll().memos.find((m) => m.id === 'rich')?.html).toBe(html)
    const huge = '<p>汉</p>'.repeat(60_000) // 约 60 万字节
    expect(huge.length).toBeGreaterThan(0)
    expect(new TextEncoder().encode(huge).length).toBeGreaterThan(RICH_HTML_MAX_BYTES)
    expect(repo.saveMemo(memo('rich-big', { content: 'x', html: huge }))).toBe(false)
  })
})

describe('图片文件存储（内容寻址，pluginData）', () => {
  const pngBytes = (): Uint8Array => base64ToBytes(parseDataUrl(PNG)!.base64)
  const meta = (over: Partial<MemoImage> = {}): MemoImage => ({ id: 's1', mime: 'image/png', hash: 'fnv1', width: 1, height: 1, bytes: 70, ...over })

  it('storeImageBytes 返回 sha256 与校正后的 MIME，按元数据读回同一份字节', () => {
    const store = imageFileStore()
    const repo2 = createRepository(hostPlatform(store))
    expect(repo2.hasImageFiles()).toBe(true)
    const stored = repo2.storeImageBytes(pngBytes(), 'image/png')
    expect(stored).toEqual({ sha256: fakeSha256(pngBytes()), mime: 'image/png', bytes: pngBytes().length })
    expect(repo2.listImageFiles()).toEqual([stored!.sha256])
    const loaded = repo2.loadImageBytes(meta({ sha256: stored!.sha256 }))
    expect(loaded).not.toBeNull()
    expect([...loaded!.bytes]).toEqual([...pngBytes()])
    expect(repo2.loadImage(meta({ sha256: stored!.sha256 }))).toBe(PNG)
    expect(repo2.removeImageFile(stored!.sha256)).toBe(true)
    expect(repo2.removeImageFile(stored!.sha256)).toBe(false)
    expect(repo2.listImageFiles()).toEqual([])
  })

  it('同一份字节只占一个文件（内容寻址去重）', () => {
    const store = imageFileStore()
    const repo2 = createRepository(hostPlatform(store))
    const a = repo2.storeImageBytes(pngBytes(), 'image/png')
    const b = repo2.storeImageBytes(pngBytes(), 'image/jpeg') // 声明的 MIME 不可信：以字节为准
    expect(b!.sha256).toBe(a!.sha256)
    expect(store.dirMap.size).toBe(1)
  })

  it('文件缺失时回退旧槽存储；旧图（无 sha256）只走旧槽', () => {
    const repo2 = createRepository(hostPlatform(imageFileStore()))
    repo2.saveImage('s1', PNG)
    // 元数据指向一个并不存在的文件：仍能从旧槽读到
    expect(repo2.loadImage(meta({ sha256: 'f'.repeat(64) }))).toBe(PNG)
    expect(repo2.loadImage(meta())).toBe(PNG)
    expect(repo2.loadImageBytes('s1')).not.toBeNull()
    // 两处都没有 → null
    expect(repo2.loadImage(meta({ id: 'nope' }))).toBeNull()
  })

  it('非位图格式与空字节不落文件；文件存储不可用时返回 null 并保留旧槽路径', () => {
    const repo2 = createRepository(hostPlatform(imageFileStore()))
    expect(repo2.storeImageBytes(new TextEncoder().encode('<svg/>'), 'image/svg+xml')).toBeNull()
    expect(repo2.storeImageBytes(new Uint8Array(0), 'image/png')).toBeNull()
    expect(repo2.listImageFiles()).toEqual([])
    const failing = createRepository(hostPlatform(imageFileStore({ failPut: true })))
    expect(failing.storeImageBytes(pngBytes(), 'image/png')).toBeNull()
    expect(repo.hasImageFiles()).toBe(false)
    expect(repo.storeImageBytes(pngBytes(), 'image/png')).toBeNull()
    expect(repo.listImageFiles()).toEqual([])
    expect(repo.removeImageFile('a'.repeat(64))).toBe(false)
    expect(repo.saveImage('legacy', PNG)).toBe(true)
    expect(repo.loadImage('legacy')).toBe(PNG)
  })

  it('removeMemo 只删旧图的桩文档：已迁到文件存储的图连同旧副本留给宽限期清理', () => {
    const p = hostPlatform(imageFileStore())
    const repo2 = createRepository(p)
    repo2.saveMemo(memo('m1', { content: '{img:old}{img:new}', images: [meta({ id: 'old' }), meta({ id: 'new', sha256: 'a'.repeat(64) })] }))
    repo2.saveImage('old', PNG)
    repo2.saveImage('new', PNG)
    expect(repo2.removeMemo('m1')).toBe(true)
    expect(p.db.getDoc('sm/att/old')).toBeNull()
    expect(repo2.loadImageBytes('old')).toBeNull()
    expect(p.db.getDoc('sm/att/new')).not.toBeNull()
    expect(repo2.loadImageBytes('new')).not.toBeNull()
  })

  it('purgeLegacyImages 删除保留名单之外的桩文档并返回数量；清理时间戳可读写', () => {
    const p = hostPlatform(imageFileStore())
    const repo2 = createRepository(p)
    repo2.saveImage('keep', PNG)
    repo2.saveImage('gone', PNG)
    expect(repo2.purgeLegacyImages(new Set(['keep']))).toBe(1)
    expect(repo2.loadImageBytes('keep')).not.toBeNull()
    expect(repo2.loadImageBytes('gone')).toBeNull()
    expect(repo2.purgeLegacyImages(new Set())).toBe(1)
    expect(repo2.getLegacyPurgeAt()).toBeNull()
    repo2.setLegacyPurgeAt(123)
    expect(repo2.getLegacyPurgeAt()).toBe(123)
    // 开发态（无附件 API）没有可枚举的桩文档：不清理、不报错
    repo.saveImage('dev-slot', PNG)
    expect(repo.purgeLegacyImages(new Set())).toBe(0)
    expect(repo.loadImage('dev-slot')).toBe(PNG)
  })
})

describe('图片槽 kv 路径（浏览器开发态）', () => {
  it('saveImage / loadImage 按槽往返', () => {
    repo.saveMemo(memo('img1', { kind: 'image', content: '{img:img1}', images: [{ id: 'img1', mime: 'image/png', hash: 'h', width: 1, height: 1, bytes: 100 }] }))
    expect(repo.saveImage('img1', PNG)).toBe(true)
    expect(repo.loadImage('img1')).toBe(PNG)
  })

  it('removeMemo 按 images 清理槽数据（含兜底键）', () => {
    repo.saveMemo(memo('img1', { kind: 'image', content: '{img:img1}', images: [{ id: 'slotA', mime: 'image/png', hash: 'h', width: 1, height: 1, bytes: 1 }] }))
    repo.saveImage('slotA', PNG)
    repo.saveImage('img1', PNG) // 兜底键（旧结构）
    repo.removeMemo('img1')
    expect(repo.loadImage('slotA')).toBeNull()
    expect(repo.loadImage('img1')).toBeNull()
  })

  it('removeImageSlot 清除图片返回 true', () => {
    repo.saveMemo(memo('img1', { content: 'x' }))
    repo.saveImage('slotA', PNG)
    expect(repo.removeImageSlot('slotA')).toBe(true)
    expect(repo.loadImage('slotA')).toBeNull()
  })
})

/**
 * 宿主形态平台：db 文档 + 附件（每 docId 一个附件，文档须先存在）；
 * 传入 files 时同时具备图片文件存储（内容寻址）。
 */
function hostPlatform(files?: PlatformApi['imageFiles']): PlatformApi {
  const p = fakePlatform()
  const docs = new Map<string, unknown>()
  const atts = new Map<string, { mime: string; bytes: Uint8Array }>()
  return {
    ...p,
    imageFiles: files ?? null,
    db: {
      getDoc: <T>(id: string) => (docs.has(id) ? ({ id, value: docs.get(id) as T } as { id: string; value: T }) : null),
      putDoc: (id: string, value: unknown) => {
        docs.set(id, value)
        return true
      },
      removeDoc: (id: string) => {
        const had = docs.delete(id)
        atts.delete(id)
        return had
      },
      allDocs: (prefix: string) => [...docs.entries()].filter(([id]) => id.startsWith(prefix)).map(([id, value]) => ({ id, value }))
    },
    attachments: {
      put: (docId: string, mime: string, bytes: Uint8Array) => {
        if (!docs.has(docId)) return false
        atts.set(docId, { mime, bytes })
        return true
      },
      get: (docId: string) => atts.get(docId) ?? null
    }
  }
}

/** 内存图片目录（与宿主 preload 同一约定：文件名 = 字节内容哈希，put 幂等）。 */
function imageFileStore(opts: { failPut?: boolean } = {}): PlatformApi['imageFiles'] & { dirMap: Map<string, { bytes: Uint8Array; mime: string }> } {
  const dirMap = new Map<string, { bytes: Uint8Array; mime: string }>()
  return {
    dirMap,
    dir: '/pluginData/snap-memo/images',
    put(bytes, mime) {
      if (opts.failPut) return null
      const hash = fakeSha256(bytes)
      if (!dirMap.has(hash)) dirMap.set(hash, { bytes, mime })
      return { hash, mime }
    },
    get(hash) {
      const hit = dirMap.get(hash)
      return hit ? { bytes: hit.bytes, mime: hit.mime } : null
    },
    remove(hash) {
      return dirMap.delete(hash)
    },
    list() {
      return [...dirMap.keys()].sort()
    }
  }
}

describe('图片槽桩文档（宿主附件路径）', () => {
  it('saveImage 建桩文档挂附件，loadImageBytes 读取', () => {
    const repo2 = createRepository(hostPlatform())
    repo2.saveMemo(memo('m1', { content: '{img:s1}', images: [{ id: 's1', mime: 'image/png', hash: 'h', width: 1, height: 1, bytes: 70 }] }))
    expect(repo2.saveImage('s1', PNG)).toBe(true)
    const data = repo2.loadImageBytes('s1')
    expect(data).not.toBeNull()
    expect(data?.mime).toBe('image/png')
    expect(repo2.loadImage('s1')).toBe(PNG)
  })

  it('同槽重写（换图）不冲突：先删桩再挂新附件', () => {
    const repo2 = createRepository(hostPlatform())
    repo2.saveMemo(memo('m1', { content: '{img:s1}', images: [{ id: 's1', mime: 'image/png', hash: 'h', width: 1, height: 1, bytes: 70 }] }))
    expect(repo2.saveImage('s1', PNG)).toBe(true)
    expect(repo2.saveImage('s1', PNG.replace('AAAANS', 'AAAATA'))).toBe(true)
    expect(repo2.loadImage('s1')).toContain('AAAATA')
  })

  it('旧结构回退：槽 ID 等于 memoId 时读 memo 文档附件', () => {
    const p = hostPlatform()
    const repo2 = createRepository(p)
    // 直接构造旧形态：附件挂在 memo 文档上
    p.db.putDoc('sm/memo/old1', { id: 'old1', kind: 'image', content: '', imageHash: 'h', schemaVersion: 1 })
    p.attachments!.put('sm/memo/old1', 'image/png', new Uint8Array([1, 2, 3]))
    expect(repo2.loadImageBytes('old1')).not.toBeNull()
  })

  it('loadAll 物理迁移旧附件到桩文档并剥离 memo 文档附件', () => {
    const p = hostPlatform()
    const repo2 = createRepository(p)
    p.db.putDoc('sm/memo/old1', { id: 'old1', kind: 'image', content: '', imageHash: 'h', imageWidth: 2, imageHeight: 2, schemaVersion: 1 })
    p.attachments!.put('sm/memo/old1', 'image/png', new Uint8Array([9, 9]))
    const data = repo2.loadAll()
    // 内容升级为图片标记 + images 元数据（槽 ID = memoId）
    const m = data.memos.find((x) => x.id === 'old1')
    expect(m?.content).toBe('{img:old1}')
    expect(m?.images?.[0]?.id).toBe('old1')
    expect(m?.kind).toBe('image')
    // 像素已搬到桩文档，memo 文档附件已剥离
    expect(repo2.loadImageBytes('old1')).not.toBeNull()
    const doc = p.db.getDoc<Record<string, unknown>>('sm/memo/old1')
    expect(doc?.value._attachments).toBeUndefined()
    expect(p.attachments!.get('sm/att/old1')).not.toBeNull()
    // 幂等：再次 loadAll 不报错不丢数据
    const again = repo2.loadAll()
    expect(again.memos.find((x) => x.id === 'old1')?.images?.[0]?.id).toBe('old1')
    expect(repo2.loadImageBytes('old1')).not.toBeNull()
  })

  it('removeMemo 删除条目时连带删除槽桩文档', () => {
    const p = hostPlatform()
    const repo2 = createRepository(p)
    repo2.saveMemo(memo('m1', { content: '{img:s1}', images: [{ id: 's1', mime: 'image/png', hash: 'h', width: 1, height: 1, bytes: 70 }] }))
    repo2.saveImage('s1', PNG)
    repo2.removeMemo('m1')
    expect(repo2.loadImageBytes('s1')).toBeNull()
    expect(p.db.getDoc('sm/att/s1')).toBeNull()
  })
})

describe('遗留软删除清理（回收站移除后的迁移）', () => {
  it('loadAll 物理清除带 deletedAt 的旧文档', () => {
    platform.db.putDoc('sm/memo/legacy1', { id: 'legacy1', content: 'x', deletedAt: 123 })
    platform.db.putDoc('sm/memo/live1', { id: 'live1', content: 'y' })
    const data = repo.loadAll()
    expect(data.memos.map((m) => m.id)).toEqual(['live1'])
    expect(platform.db.getDoc('sm/memo/legacy1')).toBeNull()
  })

  it('坏文档被隔离且不阻塞正常条目', () => {
    platform.db.putDoc('sm/memo/bad', { noId: true })
    platform.db.putDoc('sm/memo/good', { id: 'good', content: 'ok' })
    const data = repo.loadAll()
    expect(data.memos.map((m) => m.id)).toEqual(['good'])
  })
})

describe('draft / seeded kv', () => {
  it('草稿写入读取与清除', () => {
    repo.saveDraft({ mode: 'new', content: 'x' })
    expect(repo.getDraft<{ content: string }>()).toMatchObject({ content: 'x' })
    repo.clearDraft()
    expect(repo.getDraft()).toBeNull()
  })

  it('新手引导标记只在本机记一次', () => {
    expect(repo.isTourDone()).toBe(false)
    repo.markTourDone()
    expect(repo.isTourDone()).toBe(true)
    // 重新建仓库（等价于再次启动）仍然算已看过
    expect(createRepository(platform).isTourDone()).toBe(true)
  })
})
