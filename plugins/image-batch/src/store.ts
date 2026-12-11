/* Shared state + all behaviour for 图片批量处理.
 * Ported from the vanilla src/app.js: same defaults, same bridge calls,
 * same run/merge/replace flows. Panels and App.vue bind to this store;
 * nothing here touches the DOM except the hidden file-input fallback
 * and the document-level drag & drop registration (App.vue owns both).
 */
import { reactive } from 'vue'
import { ElMessage } from 'element-plus'

export type ToolId =
  | 'compress' | 'format' | 'resize' | 'watermark' | 'corners' | 'padding'
  | 'crop' | 'rotate' | 'merge-image' | 'merge-pdf' | 'merge-gif'

export interface QueueItem {
  id: string
  path: string
  name: string
  basename?: string
  ext: string
  size: number
  width: number
  height: number
  animated?: boolean
  status: '' | 'running' | 'done' | 'error'
  error: string
  outputPath: string
  outSize: number | null
  thumb: string
}

export interface RunResult {
  item: QueueItem
  outputPath?: string
  size?: number
  error?: string
}

export interface LastRun {
  kind: string
  results: RunResult[]
  outputDir: string
  outputPath: string
}

export interface SizePreset { name: string; width: string; height: string }
export interface WatermarkPreset {
  name: string; kind: 'text' | 'image'; text: string; fontSize: number
  fontColor: string; opacity: number; angle: number; padding: number; border: number
  tile: boolean; margin: number; position: string; imagePath: string
}
export interface MergePreset {
  name: string; direction: string; width: number; height: number
  paddingTop: number; paddingLeft: number; margin: number; bgColor: string
}

export interface Params {
  compress: { quality: number; maxSize: number | null; mode: 'quality' | 'target' }
  format: { format: string; icoKind: string; icoSizes: number[] }
  resize: { width: string; height: string; fit: string; autoRatio: boolean }
  watermark: {
    kind: 'text' | 'image'; text: string; fontSize: number; fontColor: string
    opacity: number; angle: number; border: number; tile: boolean; margin: number
    position: string; imagePath: string; imageName: string
  }
  corners: { radius: string }
  padding: {
    mode: 'pad' | 'border'; top: number; bottom: number; left: number; right: number
    color: string; opacity: number; borderWidth: number; borderColor: string; borderOpacity: number
  }
  crop: {
    mode: 'ratio' | 'rect'; ratio: string; customW: number; customH: number
    x: number; y: number; w: number; h: number
  }
  rotate: { angle: number; flipH: boolean; flipV: boolean }
  mergeImage: {
    direction: 'vertical' | 'horizontal'; width: number; height: number
    bgColor: string; paddingTop: number; paddingLeft: number; margin: number
  }
  mergePdf: { pageSize: string; padding: number }
  mergeGif: { width: number; height: number; delay: number; bgColor: string }
}

export const TOOLS: { id: ToolId; label: string; divider?: boolean }[] = [
  { id: 'compress', label: '图片压缩' },
  { id: 'format', label: '格式转换' },
  { id: 'resize', label: '修改尺寸' },
  { id: 'watermark', label: '添加水印' },
  { id: 'corners', label: '添加圆角' },
  { id: 'padding', label: '补边留白' },
  { id: 'crop', label: '裁剪' },
  { id: 'rotate', label: '旋转及翻转' },
  { id: 'merge-image', label: '合并为图片', divider: true },
  { id: 'merge-pdf', label: '合并为 PDF' },
  { id: 'merge-gif', label: '合并为 GIF' },
]

const SINGLE_OPS: Partial<Record<ToolId, string>> = {
  compress: 'compress', format: 'convert', resize: 'resize', watermark: 'watermark',
  corners: 'corner', padding: 'pad', crop: 'crop', rotate: 'rotate',
}

export function bridge(): any {
  const w = window as any
  if (w.imgbatch) return w.imgbatch
  throw new Error('图片处理引擎未就绪：请在 ZTools 客户端内打开本插件')
}

export function toast(msg: string) {
  ElMessage({ message: msg, duration: 3200 })
}

export const fmtSize = (n: number | null | undefined): string => {
  if (n == null) return ''
  if (n < 1024) return n + ' B'
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB'
  return (n / 1024 / 1024).toFixed(2) + ' MB'
}
export const fmtDims = (it: QueueItem) =>
  it.width && it.height ? `${it.width} × ${it.height}` : ''

export const state = reactive({
  items: [] as QueueItem[],
  selectedId: null as string | null,
  tool: 'compress' as ToolId,
  running: false,
  runId: null as string | null,
  outputDir: '',
  outputRootKind: 'downloads',
  performanceMode: 'balanced',
  params: {
    compress: { quality: 80, maxSize: null as number | null, mode: 'quality' as const },
    format: { format: 'jpeg', icoKind: 'favicon', icoSizes: [16, 24, 32, 48, 64, 128, 256] },
    resize: { width: '', height: '', fit: 'cover', autoRatio: true },
    watermark: {
      kind: 'text' as const, text: '', fontSize: 24, fontColor: '#FFFFFF',
      opacity: 50, angle: 0, border: 0, tile: false, margin: 50,
      position: 'center', imagePath: '', imageName: '',
    },
    corners: { radius: '10%' },
    padding: {
      mode: 'pad' as const, top: 10, bottom: 10, left: 10, right: 10,
      color: '#FFFFFF', opacity: 100, borderWidth: 10, borderColor: '#FFFFFF', borderOpacity: 100,
    },
    crop: {
      mode: 'ratio' as const, ratio: '1', customW: 16, customH: 9,
      x: 0, y: 0, w: 100, h: 100,
    },
    rotate: { angle: 0, flipH: false, flipV: false },
    mergeImage: {
      direction: 'vertical' as const, width: 1000, height: 600,
      bgColor: '#ffffff', paddingTop: 20, paddingLeft: 20, margin: 20,
    },
    mergePdf: { pageSize: 'A4', padding: 0 },
    mergeGif: { width: 500, height: 500, delay: 1, bgColor: '#ffffff' },
  } as Params,
  presets: {
    commonSizes: [] as SizePreset[],
    commonWatermarks: [] as WatermarkPreset[],
    commonMergeSpecs: [] as MergePreset[],
  },
  lastRun: null as LastRun | null,
  viewer: { open: false, item: null as QueueItem | null, imgUrl: '', name: '' },
  effectViewer: { open: false, imgUrl: '', label: '', error: '' },
  effectLoadingIds: new Set<string>(),
  progress: { open: false, pct: 0, remark: '' },
  readProgress: { open: false, text: '' },
  endDialog: { open: false },
  replaceDialog: { open: false },
  settingsDialog: { open: false },
})

let idSeq = 0

// ---------- nav / queue ----------
export function isMergeTool() {
  return state.tool === 'merge-image' || state.tool === 'merge-pdf' || state.tool === 'merge-gif'
}

export function selectTool(id: ToolId) {
  state.tool = id
}

export function selectItem(id: string) {
  state.selectedId = id
}

export function selectedItem(): QueueItem | null {
  return state.items.find((i) => i.id === state.selectedId) || null
}

export function removeItem(id: string) {
  state.items = state.items.filter((i) => i.id !== id)
  if (state.selectedId === id) state.selectedId = state.items.length ? state.items[0].id : null
}

export function clearItems() {
  state.items = []
  state.selectedId = null
}

// ---------- queue dedupe ----------
// Queue identity is the file path, but the same file can arrive spelled
// differently: Windows paths are case-insensitive, and pickers / drag-drop
// / super-panel entries mix `\` and `/` (and `D:` vs `d:`). The old check
// was an exact string match on path, so `D:\Pics\a.png` and `d:/pics/a.png`
// queued twice. Normalize slashes, case and trailing slashes for
// comparison only — the stored path keeps its original spelling.
// pendingAddKeys reserves keys for calls still awaiting inspectFiles, so
// two overlapping addPaths calls (e.g. two super-panel entries fired at
// once) cannot both pass the check before either pushes.
export function normalizeQueuePath(p: string): string {
  let s = String(p || '').replace(/\\/g, '/')
  const unc = s.startsWith('//')
  s = s.replace(/\/{2,}/g, '/')
  if (unc) s = '/' + s
  if (s.length > 1) s = s.replace(/\/$/, '')
  return s.toLowerCase()
}
const pendingAddKeys = new Set<string>()

// ---------- queue order ----------
// The queue is kept in natural filename order (1, 2, 3 … 10, 11), not
// lexicographic (1, 10, 11, 2 …). Files arrive in readdir / picker order,
// which is lexicographic on Windows, so sort after every add.
// localeCompare with numeric:true compares embedded numbers by value.
// Name first (what the list shows), full path as a tiebreaker so two
// same-named files from different folders stay in a stable order.
export function compareNatural(a: { name?: string; path: string }, b: { name?: string; path: string }): number {
  const an = a.name || a.path.split(/[\\/]/).pop() || a.path
  const bn = b.name || b.path.split(/[\\/]/).pop() || b.path
  const c = an.localeCompare(bn, undefined, { numeric: true, sensitivity: 'base' })
  if (c !== 0) return c
  return a.path.localeCompare(b.path, undefined, { numeric: true, sensitivity: 'base' })
}

export function sortQueueNatural() {
  state.items.sort(compareNatural)
}

export async function addPaths(paths: string[]) {
  if (!paths || !paths.length) return
  // Reserve the keys synchronously, before the first await: two calls
  // that overlap in inspectFiles must not both admit the same file.
  // Only paths not already queued (or already reserved) are inspected.
  const queuedKeys = new Set(state.items.map((x) => normalizeQueuePath(x.path)))
  const freshKeys = new Set<string>()
  const freshPaths: string[] = []
  for (const p of paths) {
    const k = normalizeQueuePath(p)
    if (queuedKeys.has(k) || pendingAddKeys.has(k) || freshKeys.has(k)) continue
    freshKeys.add(k)
    pendingAddKeys.add(k)
    freshPaths.push(p)
  }
  if (!freshKeys.size) return
  showReadProgress(true, '读取图片中...')
  try {
    const { items, errors } = await bridge().inspectFiles(freshPaths)
    // Re-check against the live queue: another call may have pushed the
    // same file while this one was inspecting (its key was reserved, so
    // this is only a safety net for paths inspectFiles returns spelled
    // differently from what was passed in).
    const seen = new Set<string>(state.items.map((x) => normalizeQueuePath(x.path)))
    for (const it of items) {
      const k = normalizeQueuePath(it.path)
      if (seen.has(k)) continue
      seen.add(k)
      it.id = 'f' + (++idSeq)
      it.status = ''
      state.items.push(it)
      // Assign through the reactive row, not the raw object: `it` is the
      // plain object inspectFiles returned, and setting thumb on it
      // bypasses Vue's reactive proxy, so v-if="item.thumb" in the merge
      // rows never re-renders (thumbnails stayed invisible until an
      // unrelated re-render). Finding the row in state.items returns the
      // proxy, so the assignment notifies the template. The row may be
      // gone by the time the thumbnail resolves (user removed it) — skip.
      bridge().thumbnail(it.path, 128).then((t: string) => {
        const row = state.items.find((x) => normalizeQueuePath(x.path) === k)
        if (row) row.thumb = t
      }).catch(() => {})
    }
    // Keep the queue in natural filename order (1, 2, 3 … 10, 11):
    // readdir / picker order is lexicographic (1, 10, 11, 2 …).
    sortQueueNatural()
    if (errors && errors.length) toast(`有 ${errors.length} 个文件无法读取，已跳过`)
    if (!state.selectedId && state.items.length) state.selectedId = state.items[0].id
  } catch (e: any) {
    toast('读取图片失败：' + e.message)
  } finally {
    showReadProgress(false)
    for (const k of freshKeys) pendingAddKeys.delete(k)
  }
}

// ---------- params ----------
export function collectParams(): Record<string, any> {
  const p = state.params
  switch (state.tool) {
    case 'compress':
      // Quality and target size are mutually exclusive (panel toggle):
      // only the active mode's value is sent, so a leftover target size
      // can never silently take over a quality run (or vice versa).
      // Target mode without a number falls back to quality.
      if (p.compress.mode === 'target' && p.compress.maxSize) {
        return { maxSize: p.compress.maxSize }
      }
      return { quality: p.compress.quality }
    case 'format': {
      const out: Record<string, any> = { format: p.format.format }
      if (out.format === 'ico') {
        out.icoKind = p.format.icoKind
        out.icoSizes = [...p.format.icoSizes]
      }
      return out
    }
    case 'resize':
      return { width: p.resize.width, height: p.resize.height, fit: p.resize.fit }
    case 'watermark': {
      const w = p.watermark
      return {
        kind: w.kind, text: w.text, fontSize: w.fontSize, fontColor: w.fontColor || '#FFFFFF',
        opacity: w.opacity, angle: w.angle, padding: w.border, border: w.border,
        tile: w.tile, margin: w.margin, position: w.position || 'center', imagePath: w.imagePath || '',
      }
    }
    case 'corners':
      return { radius: p.corners.radius || '10%' }
    case 'padding': {
      const d = p.padding
      if (d.mode === 'border') {
        return { width: d.borderWidth, color: d.borderColor || '#FFFFFF', opacity: d.borderOpacity }
      }
      return {
        top: d.top, bottom: d.bottom, left: d.left, right: d.right,
        color: d.color || '#FFFFFF', opacity: d.opacity,
      }
    }
    case 'crop': {
      const c = p.crop
      if (c.mode === 'ratio') {
        let r = parseFloat(c.ratio)
        if (c.ratio === 'custom') {
          r = c.customW && c.customH ? c.customW / c.customH : 16 / 9
        }
        return { ratio: r || 1 }
      }
      return { left: c.x, top: c.y, width: c.w, height: c.h }
    }
    case 'rotate':
      return { angle: p.rotate.angle, flipH: p.rotate.flipH, flipV: p.rotate.flipV }
    case 'merge-image': {
      const m = p.mergeImage
      return {
        direction: m.direction, width: m.width, height: m.height,
        paddingTop: m.paddingTop, paddingLeft: m.paddingLeft, margin: m.margin,
        bgColor: m.bgColor || '#ffffff',
      }
    }
    case 'merge-pdf':
      return { pageSize: p.mergePdf.pageSize, padding: p.mergePdf.padding }
    case 'merge-gif': {
      const g = p.mergeGif
      return { width: g.width, height: g.height, delay: g.delay || 1, bgColor: g.bgColor || '#ffffff' }
    }
    default:
      return {}
  }
}

// ---------- viewer / effect preview ----------
export function openViewer(it: QueueItem | null) {
  if (!it) return
  state.viewer.item = it
  state.viewer.imgUrl = ''
  state.viewer.name = `${it.name} · ${fmtDims(it)} · ${fmtSize(it.size)}`
  state.viewer.open = true
  bridge().imageDataUrl(it.path).then((u: string) => { state.viewer.imgUrl = u }).catch(() => { toast('图片不存在') })
}

export function closeViewer() {
  state.viewer.open = false
}

export async function previewEffect(it: QueueItem | null) {
  if (!it) { toast('请先添加并选中一张图片'); return }
  if (isMergeTool()) { toast('该功能没有单张预览，请直接开始处理'); return }
  if (state.effectLoadingIds.has(it.id)) return
  const op = state.tool === 'padding' && state.params.padding.mode === 'border'
    ? 'border' : SINGLE_OPS[state.tool]
  if (!op) { toast('该功能没有单张预览，请直接开始处理'); return }
  state.effectLoadingIds.add(it.id)
  try {
    const res = await bridge().previewOperation(op, it, collectParams())
    state.effectViewer.imgUrl = res.dataUrl
    state.effectViewer.label = `处理后效果预览 · ${res.width} × ${res.height} · ${fmtSize(res.size)}（未写入文件）`
    state.effectViewer.error = ''
    state.effectViewer.open = true
  } catch (e: any) {
    // Show the failure where the user is looking, like the batch run's
    // end dialog does — a 3-second toast alone is too easy to miss.
    state.effectViewer.imgUrl = ''
    state.effectViewer.label = `效果预览失败 · ${it.name}`
    state.effectViewer.error = e.message || '未知错误'
    state.effectViewer.open = true
    toast('效果预览出错 — ' + (e.message || '未知错误'))
  } finally {
    state.effectLoadingIds.delete(it.id)
  }
}

// ---------- progress ----------
export function showProgress(show: boolean, done = 0, total = 0, remark = '') {
  state.progress.open = show
  if (!show) return
  state.progress.pct = total > 0 ? Math.round((done / total) * 100) : 0
  state.progress.remark = remark || (total ? `已处理 ${done} 张` : '图片正在处理中...')
}

export function showReadProgress(show: boolean, text = '') {
  state.readProgress.open = show
  if (text) state.readProgress.text = text
}

// ---------- run ----------
export function runButtonLabel(): string {
  const n = state.items.length
  if (state.running) return '处理中…'
  if (isMergeTool()) return `开始合并（${n}）`
  return `开始处理（${n}）`
}

export function runButtonDisabled(): boolean {
  const n = state.items.length
  return state.running || !n || (isMergeTool() && n < 2)
}

/**
 * Hint shown next to the run button when it is disabled because merging
 * needs at least 2 images. A greyed-out button alone does not tell the user
 * why nothing happens (user report 2026-12-09), so say it in words.
 * Empty string means no hint (button enabled, or disabled for another
 * reason the empty state already explains).
 */
export function runHint(): string {
  if (state.running || !isMergeTool()) return ''
  const n = state.items.length
  if (n === 0) return '合并至少需要 2 张图片，请先添加图片'
  if (n === 1) return '合并至少需要 2 张图片，再添加 1 张即可开始'
  return ''
}

export async function run() {
  if (state.running || !state.items.length) return
  state.running = true
  state.runId = 'run-' + Date.now()
  state.items.forEach((i) => { i.status = 'running'; i.error = '' })
  showProgress(true, 0, state.items.length, '图片正在处理中...')
  try {
    if (isMergeTool()) {
      const kind = state.tool
      const res = await bridge().runMerge(kind, state.items, collectParams(), { outputDir: state.outputDir || undefined })
      state.items.forEach((i) => { i.status = 'done'; i.outputPath = res.outputPath })
      state.lastRun = {
        kind,
        results: state.items.map((i) => ({ item: i, outputPath: res.outputPath, size: i.size })),
        outputDir: res.outputDir, outputPath: res.outputPath,
      }
      showProgress(false)
      state.endDialog.open = true
    } else {
      const op = state.tool === 'padding' && state.params.padding.mode === 'border'
        ? 'border' : SINGLE_OPS[state.tool]
      const res = await bridge().runOperation(op, state.items, collectParams(), {
        runId: state.runId, outputDir: state.outputDir || undefined,
        onProgress: (done: number, total: number, r: any) => {
          const it = r && r.item ? state.items.find((x) => x.path === r.item.path) : null
          if (it) {
            if (r.error) { it.status = 'error'; it.error = r.error }
            else { it.status = 'done'; it.outputPath = r.outputPath; it.outSize = r.size }
          }
          showProgress(true, done, total, done === total ? '处理完成' : `已处理 ${done} 张`)
        },
      })
      state.lastRun = { kind: state.tool, results: res.results, outputDir: res.outputDir, outputPath: '' }
      // Reconcile every row from the batch result (same as the merge branch):
      // a row must never stay "处理中…" after the result dialog opens just
      // because a progress callback was missed.
      const byPath = new Map((res.results || []).map((r: any) => [r?.item?.path, r]))
      state.items.forEach((it) => {
        const r: any = byPath.get(it.path)
        if (!r) return
        if (r.error) { it.status = 'error'; it.error = r.error }
        else { it.status = 'done'; it.outputPath = r.outputPath; it.outSize = r.size }
      })
      showProgress(false)
      state.endDialog.open = true
    }
  } catch (e: any) {
    showProgress(false)
    toast('处理失败：' + e.message)
  } finally {
    state.running = false
    state.runId = null
  }
}

export function cancelRun() {
  if (!state.running || !state.runId) return
  try { bridge().cancelRun(state.runId) } catch { /* ignore */ }
  toast('已请求停止，当前文件完成后停止')
}

// ---------- replace originals ----------
export async function replaceOriginals() {
  const run = state.lastRun
  if (!run) return
  // 合并类任务只有一个合并产物，不能逐张写回原图
  if (String(run.kind || '').startsWith('merge')) { toast('合并任务没有逐张原图可替换'); return }
  const pairs = run.results.filter((r) => !r.error && r.outputPath).map((r) => ({ item: r.item, outputPath: r.outputPath }))
  if (!pairs.length) { toast('没有可替换的成功结果'); return }
  try {
    const res = await bridge().replaceOriginals(pairs)
    const renamed = (res.results || []).filter((r: any) => r.ok && r.newPath && r.newPath !== r.inputPath).length
    const cleaned = res.cleanedDirs ? '输出文件夹已清理。' : ''
    if (res.failCount) toast(`已替换原图 ${res.okCount} 张，${res.failCount} 张失败：${(res.results.find((r: any) => !r.ok) || {}).error || ''}${cleaned}`)
    else toast(`已成功替换原图 ${res.okCount} 张！${renamed ? `其中 ${renamed} 张因格式变化已改名。` : ''}${cleaned}`)
    // A format change renames the file (photo.jpg -> photo.bmp): the queue
    // must follow the new path, and the refresh must inspect the new path
    // (the old path no longer exists).
    try {
      const replaced = (res.results || []).filter((r: any) => r.ok)
      for (const r of replaced) {
        const it = state.items.find((x) => x.path === r.inputPath)
        if (it && r.newPath && r.newPath !== r.inputPath) {
          it.path = r.newPath
          it.name = String(r.newPath).split(/[\\/]/).pop() || it.name
        }
      }
      const { items } = await bridge().inspectFiles(replaced.map((r: any) => r.newPath || r.inputPath))
      for (const fresh of items || []) {
        const it = state.items.find((x) => x.path === fresh.path)
        if (it) { it.size = fresh.size; it.width = fresh.width; it.height = fresh.height; it.name = fresh.name; it.basename = fresh.basename; it.ext = fresh.ext; it.status = ''; it.outputPath = '' }
      }
    } catch { /* ignore */ }
  } catch (e: any) {
    toast('替换原图出错：' + e.message)
  }
}

// ---------- manual crop (overlay registered by App.vue) ----------
export interface CropOpenOpts {
  items: QueueItem[]
  bridge: any
  outputDir?: string
  onAddFiles: () => Promise<void>
  // finished: the session ran to the end (last image cropped/skipped);
  // false means the user closed early (X / Esc / error dialog 关闭).
  onDone: (results: { itemPath: string; outputPath?: string; error?: string; size?: number }[], finished: boolean, outputDir: string) => void
}
let cropOpener: ((opts: CropOpenOpts) => void) | null = null
export function registerCropOpener(fn: (opts: CropOpenOpts) => void) {
  cropOpener = fn
}

export function openManualCrop() {
  if (!cropOpener) { toast('手动裁剪模块未加载'); return }
  cropOpener({
    items: state.items,
    bridge: bridge(),
    outputDir: state.outputDir || undefined,
    onAddFiles: async () => {
      try {
        if (bridge().pickFiles) {
          const paths = await bridge().pickFiles()
          if (paths) await addPaths(paths)
        }
      } catch (e: any) { toast(e.message) }
    },
    onDone: (results, finished, sessionDir) => {
      for (const r of results) {
        const it = state.items.find((x) => x.path === r.itemPath)
        if (it && !r.error) { it.status = 'done'; it.outputPath = r.outputPath || '' }
        if (it && r.error) { it.status = 'error'; it.error = r.error }
      }
      if (!results.length) return
      // Closed early (X / Esc): keep the old toast, no dialog.
      if (!finished) { toast('手动裁剪完成'); return }
      // Finished the whole session: same result dialog as a normal batch
      // run — all crops share one output folder (sessionDir).
      const runResults: RunResult[] = results.map((r) => {
        const item = state.items.find((x) => x.path === r.itemPath)
        return {
          item: item || {
            id: '', path: r.itemPath, name: r.itemPath.split(/[\\/]/).pop() || r.itemPath,
            ext: '', size: 0, width: 0, height: 0, status: '' as const, error: '', outputPath: '', outSize: null, thumb: '',
          },
          outputPath: r.outputPath, size: r.size, error: r.error,
        }
      })
      let dir = sessionDir || ''
      if (!dir) {
        const first = runResults.find((r) => r.outputPath)
        if (first && first.outputPath) dir = first.outputPath.replace(/[^\\/]*$/, '').replace(/[\\/]$/, '')
      }
      state.lastRun = { kind: 'manual-crop', results: runResults, outputDir: dir, outputPath: '' }
      state.endDialog.open = true
    },
  })
}

// ---------- settings ----------
export function loadSettings() {
  try {
    const s = bridge().getSettings ? bridge().getSettings() : {}
    state.outputDir = s.outputDir || ''
    // The chosen root kind is stored separately: a real path alone cannot
    // tell Downloads / Pictures / Desktop apart from a custom folder.
    // Legacy settings without a stored kind fall back to empty = downloads.
    state.outputRootKind = s.outputRootKind || (!s.outputDir ? 'downloads' : 'custom')
    state.performanceMode = s.performanceMode || 'balanced'
    state.presets.commonSizes = Array.isArray(s.commonSizes) ? s.commonSizes : []
    state.presets.commonWatermarks = Array.isArray(s.commonWatermarks) ? s.commonWatermarks : []
    state.presets.commonMergeSpecs = Array.isArray(s.commonMergeSpecs) ? s.commonMergeSpecs : []
  } catch { /* ignore */ }
}

export function saveSettingsPatch(patch: Record<string, any>) {
  try { bridge().setSettings(patch) } catch { /* ignore */ }
}

export function savePresets() {
  saveSettingsPatch({
    commonSizes: state.presets.commonSizes,
    commonWatermarks: state.presets.commonWatermarks,
    commonMergeSpecs: state.presets.commonMergeSpecs,
  })
}

export function outputRootKind(): string {
  if (state.outputRootKind) return state.outputRootKind
  return !state.outputDir ? 'downloads' : 'custom'
}

export async function resolveOutputRoot(kind: string): Promise<string> {
  if (kind === 'downloads') {
    try { return await bridge().defaultOutputRoot() } catch { return '' }
  }
  if ((kind === 'pictures' || kind === 'desktop') && (window as any).ztools && typeof (window as any).ztools.getPath === 'function') {
    try { return (window as any).ztools.getPath(kind) || '' } catch { return '' }
  }
  if (kind === 'custom') {
    try {
      if (bridge().pickFolder) {
        const dir = await bridge().pickFolder()
        return dir || ''
      }
    } catch { /* ignore */ }
    return ''
  }
  return ''
}

export async function applyOutputRoot(kind: string) {
  // 'downloads' is the default: keep outputDir empty so the backend resolves
  // it at run time (host Downloads path, honouring a moved Downloads folder).
  // Storing the resolved path here used to make outputRootKind() read back
  // as 'custom', so the radio snapped back after every click.
  if (kind === 'downloads') {
    state.outputDir = ''
    state.outputRootKind = 'downloads'
    saveSettingsPatch({ outputDir: '', outputRootKind: 'downloads' })
    return
  }
  const root = await resolveOutputRoot(kind)
  if (root) {
    state.outputDir = root
    state.outputRootKind = kind
    saveSettingsPatch({ outputDir: root, outputRootKind: kind })
  } else if (kind === 'custom') {
    // Folder picker cancelled: keep the previous choice, no error toast.
  } else {
    toast('未能获取该目录，请用「选择其他位置」')
  }
}

// ---------- presets ----------
export function collectWatermarkPreset(): WatermarkPreset {
  const w = state.params.watermark
  return {
    name: w.text || '水印', kind: w.kind, text: w.text, fontSize: w.fontSize,
    fontColor: w.fontColor || '#FFFFFF', opacity: w.opacity, angle: w.angle,
    padding: w.border, border: w.border, tile: w.tile, margin: w.margin,
    position: w.position || 'center', imagePath: w.imagePath || '',
  }
}

export function applyWatermarkPreset(p: WatermarkPreset | null) {
  if (!p) return
  const w = state.params.watermark
  w.kind = p.kind || 'text'
  if (p.text != null) w.text = p.text
  if (p.fontSize != null) w.fontSize = p.fontSize
  if (p.fontColor) w.fontColor = p.fontColor
  if (p.opacity != null) w.opacity = p.opacity
  if (p.angle != null) w.angle = p.angle
  if (p.border != null) w.border = p.border
  if (p.tile != null) w.tile = !!p.tile
  if (p.margin != null) w.margin = p.margin
  if (p.position) w.position = p.position
  if (p.imagePath) { w.imagePath = p.imagePath; w.imageName = p.imagePath.split(/[\\/]/).pop() || '' }
}

export function saveCurrentSize() {
  const r = state.params.resize
  if (!r.width || !r.height) { toast('请先填写宽度和高度'); return }
  const name = `${r.width} × ${r.height}`
  if (state.presets.commonSizes.some((p) => p.width === r.width && p.height === r.height)) { toast('已存在相同常用尺寸'); return }
  state.presets.commonSizes.push({ name, width: r.width, height: r.height })
  savePresets()
  toast('已保存为常用尺寸')
}

export function applySizePreset(i: number) {
  const p = state.presets.commonSizes[i]
  if (!p) return
  state.params.resize.width = p.width
  state.params.resize.height = p.height
}

export function removeSizePreset(i: number) {
  if (!Number.isFinite(i) || !state.presets.commonSizes[i]) { toast('请先选择一个常用尺寸'); return }
  state.presets.commonSizes.splice(i, 1)
  savePresets()
  toast('已移除')
}

export function saveCurrentWatermark() {
  const p = collectWatermarkPreset()
  if (p.kind === 'text' && !p.text) { toast('请先填写水印文本'); return }
  if (state.presets.commonWatermarks.some((x) => x.text === p.text && x.kind === p.kind)) { toast('已存在相同常用水印'); return }
  state.presets.commonWatermarks.push(p)
  savePresets()
  toast('已保存为常用水印')
}

export function removeWatermarkPreset(i: number) {
  if (!Number.isFinite(i) || !state.presets.commonWatermarks[i]) { toast('请先选择一个常用水印'); return }
  if (!window.confirm('确定要删除该水印吗？')) return
  state.presets.commonWatermarks.splice(i, 1)
  savePresets()
  toast('已删除')
}

export function saveCurrentMergeSpec() {
  const p = collectParams() as any
  const name = `${p.direction === 'horizontal' ? '横向' : '竖向'} ${p.width}×${p.height}，上下边距：${p.paddingTop}、左右边距：${p.paddingLeft}、间距：${p.margin}`
  if (state.presets.commonMergeSpecs.some((x) => x.name === name)) { toast('已存在相同常用规则'); return }
  state.presets.commonMergeSpecs.push({ ...p, name })
  savePresets()
  toast('已保存为常用规格')
}

export function applyMergePreset(i: number) {
  const p = state.presets.commonMergeSpecs[i]
  if (!p) return
  const m = state.params.mergeImage
  m.direction = p.direction as 'vertical' | 'horizontal'
  m.width = p.width
  m.height = p.height
  m.paddingTop = p.paddingTop
  m.paddingLeft = p.paddingLeft
  m.margin = p.margin
  if (p.bgColor) m.bgColor = p.bgColor
}

export function removeMergePreset(i: number) {
  if (!Number.isFinite(i) || !state.presets.commonMergeSpecs[i]) { toast('请先选择一个常用规格'); return }
  state.presets.commonMergeSpecs.splice(i, 1)
  savePresets()
  toast('已移除')
}

// ---------- rotate angle dial ----------
export function setRotateAngle(v: number) {
  const angle = Math.max(-360, Math.min(360, Math.round(v) || 0))
  state.params.rotate.angle = angle
}

export function angleDialPoint(angle: number): { x: number; y: number; line: string } {
  const rad = (angle * Math.PI) / 180
  const x = 50 + 40 * Math.sin(rad)
  const y = 50 - 40 * Math.cos(rad)
  return { x, y, line: `50,50 ${x.toFixed(1)},${y.toFixed(1)}` }
}

// ---------- resize auto-ratio ----------
export function onResizeWidthInput() {
  if (!state.params.resize.autoRatio) return
  const it = selectedItem()
  if (!it || !it.width || !it.height) return
  const w = state.params.resize.width
  if (/%$/.test(w)) { state.params.resize.height = w; return }
  const wn = parseFloat(w)
  if (Number.isFinite(wn) && wn > 0) state.params.resize.height = String(Math.round((wn * it.height) / it.width))
}

export function onResizeHeightInput() {
  if (!state.params.resize.autoRatio) return
  const it = selectedItem()
  if (!it || !it.width || !it.height) return
  const h = state.params.resize.height
  if (/%$/.test(h)) { state.params.resize.width = h; return }
  const hn = parseFloat(h)
  if (Number.isFinite(hn) && hn > 0) state.params.resize.width = String(Math.round((hn * it.width) / it.height))
}

// ---------- file entry ----------
function pickViaInput(inputId: string, cb: (paths: string[]) => Promise<void>) {
  const inputEl = document.getElementById(inputId) as HTMLInputElement | null
  if (!inputEl) return
  inputEl.value = ''
  inputEl.onchange = async () => {
    await cb(Array.from(inputEl.files || []).map((f: any) => f.path).filter(Boolean))
  }
  inputEl.click()
}

export async function addFilesFlow() {
  try {
    if (bridge().pickFiles) {
      const paths = await bridge().pickFiles()
      if (paths) { await addPaths(paths); return }
    }
  } catch { /* fall through */ }
  pickViaInput('fileInput', addPaths)
}

export async function addFolderFlow() {
  try {
    if (bridge().pickFolder) {
      const dir = await bridge().pickFolder()
      if (dir) {
        showReadProgress(true, '读取图片中...')
        try {
          const paths = await bridge().scanFolder(dir, () => {})
          await addPaths(paths)
          toast(`已扫描到 ${paths.length} 张图片`)
        } finally {
          showReadProgress(false)
        }
        return
      }
    }
  } catch { /* fall through */ }
  pickViaInput('folderInput', addPaths)
}

export async function pickWatermarkImage() {
  try {
    const paths = await bridge().pickFiles()
    if (paths && paths[0]) {
      state.params.watermark.imagePath = paths[0]
      state.params.watermark.imageName = paths[0].split(/[\\/]/).pop() || ''
    }
  } catch (e: any) {
    toast(e.message)
  }
}

// ---------- init ----------
// Apply a colour picked in the overlay to the field that started the
// pick (param path, e.g. 'padding.color'). Used when the pick finished
// via a redirect re-entry — the original promise is gone then, so the
// colour arrives through dbStorage instead of the awaited call.
export function applyPickerResult(hex: string, field: string) {
  if (!field || typeof hex !== 'string' || !hex) return
  const parts = field.split('.')
  let obj: any = state.params
  for (let i = 0; i < parts.length - 1; i++) {
    obj = obj?.[parts[i]]
    if (!obj || typeof obj !== 'object') return
  }
  obj[parts[parts.length - 1]] = hex.toUpperCase()
}

export function initStore() {
  loadSettings()
  try {
    // Live entries: files picked in the super panel (or anywhere else)
    // while the plugin is already open arrive via onPluginEnter, which
    // the preload rebroadcasts as a window event — pick them up here.
    // (addPaths dedupes by normalized path, so a double delivery is harmless.)
    window.addEventListener('imgbatch:enter', (e: any) => {
      const paths = (e as CustomEvent<string[]>).detail
      if (paths && paths.length) addPaths(paths)
    })
    // A colour picked in the overlay can arrive the same way (redirect
    // re-entry after the plugin was hidden). The preload broadcasts it
    // as imgbatch:pick-result; consume the pending record afterwards so
    // it is never applied twice.
    window.addEventListener('imgbatch:pick-result', (e: any) => {
      const d = (e as CustomEvent).detail
      if (d && typeof d.hex === 'string' && typeof d.field === 'string') {
        applyPickerResult(d.hex, d.field)
        try {
          const b: any = (window as any).imgbatch
          if (b && typeof b.takePendingPickerResult === 'function') b.takePendingPickerResult()
        } catch {}
      }
    })
    // Also check on init, in case the re-entry event fired before this
    // listener was attached (e.g. the page reloaded on re-enter).
    try {
      const b: any = (window as any).imgbatch
      const r = b?.takePendingPickerResult?.()
      if (r && typeof r.then === 'function') {
        r.then((v: any) => { if (v) applyPickerResult(v.hex, v.field) }).catch(() => {})
      } else if (r) {
        applyPickerResult(r.hex, r.field)
      }
    } catch {}
    if ((window as any).imgbatch && typeof (window as any).imgbatch.getLaunchFiles === 'function') {
      ;(window as any).imgbatch.getLaunchFiles()
        .then((paths: string[]) => { if (paths && paths.length) addPaths(paths) })
        .catch(() => {})
    }
  } catch { /* ignore */ }
}
