/**
 * OCR 表格聚类（识别页「表格」模式的本机引擎渠道）：把带坐标的识别行按几何
 * 特征切分为「普通文本区域」与「表格区域」，普通文本区域交给段落聚合
 * （ocrText.aggregateOcrParagraphs，表格模式下仅用于完整表达版面、展示时忽略），
 * 表格区域恢复 table / row / cell 结构，经 markdownTable.buildMarkdownTable
 * 序列化为 Markdown 后复用 AI 渠道的表格预览 / 编辑 / 复制链路。
 *
 * 为什么需要：表格截图经 OCR 后被打散成一行行单元格文本，直接做段落聚合会把
 * 不同列的单元格横向拼乱。表格的几何特征非常稳定——单元格之间的竖向空白在
 * 多个行间位置对齐，形成贯穿表格高度的「列分隔走廊」；普通文本（段落正文）
 * 换行位置参差，不具备这种多行对齐的空白。据此把表格区域从版面中分离出来。
 *
 * 聚类流程：
 *   OCR 行结果
 *     ↓
 *   基础几何归一化（过滤无效行 / 排序 / 统计中位行高作为长度基准）
 *     ↓
 *   识别页面中的文本区域：行聚成视觉行带 → 行带内提取列间空白 →
 *   聚合位置对齐的空白成候选「列分隔走廊」→ 不跨越走廊的连续行带组成
 *   候选表格区块 → 区块内按 x 投票复核出精确列分隔并恢复结构
 *     ↓
 *   ┌───────────────────┬───────────────────┐
 *   │   普通文本区域      │     表格区域       │
 *   │   → 段落聚合       │   → 表格结构恢复    │
 *   └───────────────────┴───────────────────┘
 *                          ↓
 *                   table / row / cell
 *
 * 已知局限（命中时回退段落聚合或拆成多表，不影响普通文本的既有行为）：
 *   - 横跨全表宽的行（合并单元格 / 表内小节标题）会切断表格区块；
 *   - OCR 把同一行相邻单元格合并成一行（列间隔太窄）时该列分隔不可恢复；
 *   - 两列需要至少两行在同一列分隔两侧都有内容，严格对齐的双栏正文仍可能被识别成表格。
 *
 * 纯函数模块：无 Vue 依赖。未检出表格时 splitOcrRegions 返回 null，
 * 调用方回退纯段落聚合，保证纯文本页行为与旧版完全一致。
 */

import { aggregateOcrParagraphs, joinInline, median } from './ocrText'
import { hasCellContent, occupiedColumns } from './markdownTable'

// ── 几何阈值（均以中位行高 lineHeight 为基准的相对量）────────────────────

/** 视觉行带合并：两行垂直重叠 ≥ 该比例 × 较矮行高 → 同一行带（表格同一行的多个单元格）。 */
const BAND_OVERLAP_RATIO = 0.5

/** 列间空白：行带内相邻两行的水平空隙 ≥ 该倍数中位行高才视为列间隔（普通词间距不构成）。 */
const GUTTER_MIN_GAP = 0.4

/** 走廊聚合：两条列间空白水平重叠 ≥ 该比例 × 较窄者 → 同一条列分隔走廊。 */
const CORRIDOR_OVERLAP_RATIO = 0.5

/** 走廊成立门槛：至少该数量的行带在同位 x 提供空白（单行偶然的大间隔不构成走廊）。 */
const CORRIDOR_MIN_SUPPORT = 2

/** 区块内走廊支持率：区块行带中该 x 处为空白的比例需 ≥ 此值（与最小支持数取大者）。 */
const RUN_SUPPORT_RATIO = 0.5

/** 空白并入走廊的宽度上限：空白宽超过当前走廊核的该倍数更可能是「整段缺列」的
 * 稀疏行空白（会桥接相邻两条走廊），拒绝并入，避免列数塌缩。 */
const GUTTER_JOIN_WIDTH_RATIO = 2.5

/** 跨越判定容差：行端点伸入走廊不超过该倍数中位行高不算跨越（OCR 包围盒常有出格松弛）。 */
const CROSS_TOL_RATIO = 0.25

/** 表格至少包含表头和一行数据。 */
const MIN_TABLE_ROWS = 2

/** 正常行间隔估计：取区块内相邻视觉带垂直空隙的该分位数（避开被续行拉低的中位数）。 */
const ROW_GAP_QUANTILE = 0.75

/** 续行并入上限：与上一视觉带的垂直空隙 ≤ 正常行间隔的该比例，视为单元格内换行。 */
const WRAP_GAP_RATIO = 0.65

/** 表头边界续行上限：表头行高 / 内边距可能与数据行不同，表头到第一行数据的空隙
 * 会小于正常数据行间隔（例如紧凑表头 + 高数据行），不能直接按普通续行判据合并。 */
const HEADER_WRAP_GAP_RATIO = 0.5

/** 表头满行保护：下一行带在表头所有有内容的列上都有文字时，通常是第一行数据，
 * 即使空隙偏小也不并入表头；仅当空隙紧贴单元格内行距时仍视为多行表头的续行。 */
const HEADER_FULL_ROW_WRAP_RATIO = 0.35

/** URL 起始特征：单元格内 URL 折行后直接拼接，不补空格。 */
const URL_START = /^(?:[a-z][a-z0-9+.-]*:\/\/|www\.)/i

/** 接续标点：折行后出现在行首时不前置空格（如域名后缀 .com、路径 /xxx）。 */
const LEADING_JOIN_PUNCT = /^[.,;:%)\]}!?/]/

// ── 结构定义 ─────────────────────────────────────────────────────────────

/** 恢复出的一张表格：首个有效行带作表头，其余为数据行。 */
export interface OcrRecoveredTable {
  /** 表头（表格首个行带按列拆分的文本）。 */
  headers: string[]
  /** 数据行（每行单元格数与列数一致，空白单元格为空串）。 */
  rows: string[][]
  /** 列数。 */
  colCount: number
  /** 表格区域包围盒（像素坐标，图上定位用）。 */
  bounds: { left: number; top: number; right: number; bottom: number }
}

/** 版面区域条目：普通文本区域（已聚合段落）或表格区域，按阅读顺序自上而下。 */
export type OcrRegionItem =
  | { kind: 'text'; top: number; paragraphs: string[] }
  | { kind: 'table'; top: number; table: OcrRecoveredTable }

/** 区域切分结果：items 为自上而下的混合版面，tables 为其中表格的集合。 */
export interface OcrRegionSplit {
  /** 版面区域（文本 / 表格混合，自上而下）。 */
  items: OcrRegionItem[]
  /** 检出的表格（= items 中表格条目的集合，便于调用方快速判断）。 */
  tables: OcrRecoveredTable[]
}

/** 视觉行带：垂直方向重叠的一组行（表格同一行的多个单元格 / 普通文本的一行）。 */
interface Band {
  /** 行带内各行（按 left 升序）。 */
  lines: OcrLine[]
  /** 行带包围盒上下缘。 */
  top: number
  bottom: number
}

/** 列间空白：某行带内相邻两行之间的水平空白区间。 */
interface Gutter {
  x0: number
  x1: number
  /** 所在行带下标（用于统计走廊的行带支持数）。 */
  band: number
}

/** 列分隔走廊：跨行带位置对齐的列间空白聚合，即表格的一列分隔。 */
interface Corridor {
  left: number
  right: number
}

// ── 几何基础 ─────────────────────────────────────────────────────────────

/** 两行的垂直重叠占较矮行高的比例（0 ~ 1）。 */
function vOverlapRatio(a: OcrLine, b: OcrLine): number {
  const h = Math.min(a.bottom - a.top, b.bottom - b.top)
  if (h <= 0) return 0
  const ov = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top)
  return ov > 0 ? ov / h : 0
}

/**
 * 把识别行聚成视觉行带：垂直重叠达标的行归为同一带（表格同一行的多个单元格），
 * 不同行带的行上下堆叠。输入需已按 top 升序，利用序关系剪枝避免全量两两比较。
 *
 * @returns 行带数组（按 top 升序；带内行按 left 升序）。
 */
function clusterBands(sorted: OcrLine[]): Band[] {
  const n = sorted.length
  const parent = Array.from({ length: n }, (_, i) => i)
  const find = (x: number): number => (parent[x] === x ? x : (parent[x] = find(parent[x])))
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      // top 升序：一旦后续行的 top 越过当前行 bottom，更靠后的行不可能与之重叠
      if (sorted[j].top >= sorted[i].bottom) break
      if (vOverlapRatio(sorted[i], sorted[j]) >= BAND_OVERLAP_RATIO) {
        const ri = find(i)
        const rj = find(j)
        if (ri !== rj) parent[ri] = rj
      }
    }
  }
  const groups = new Map<number, OcrLine[]>()
  sorted.forEach((line, i) => {
    const root = find(i)
    const g = groups.get(root)
    if (g) g.push(line)
    else groups.set(root, [line])
  })
  return [...groups.values()]
    .map((lines) => {
      lines.sort((a, b) => a.left - b.left)
      return {
        lines,
        top: Math.min(...lines.map((l) => l.top)),
        bottom: Math.max(...lines.map((l) => l.bottom)),
      }
    })
    .sort((a, b) => a.top - b.top)
}

/** 贪心聚类中的候选走廊簇：成员空白的并集范围（随并入扩张）+ 支持行带。 */
interface GutterCluster {
  x0: number
  x1: number
  bands: Set<number>
}

/**
 * 从至少两行成对的文本框中取间隙交集，避免长表头与短数值的间隙宽度差异或分箱舍入影响定列。
 * 单框行可能是标题或缺值行，不参与投票。遇到多列或缺乏共同间隙时返回 null，交给通用聚类。
 */
function commonColumnGap(bands: Band[], lineHeight: number): Corridor | null {
  let left = -Infinity
  let right = Infinity
  let pairs = 0
  for (const band of bands) {
    if (band.lines.length === 1) continue
    if (band.lines.length > 2) return null
    pairs++
    left = Math.max(left, band.lines[0].right)
    right = Math.min(right, band.lines[1].left)
    if (right - left < GUTTER_MIN_GAP * lineHeight) return null
  }
  return pairs >= CORRIDOR_MIN_SUPPORT ? { left, right } : null
}

/**
 * 候选走廊检测（第一相位，粗定位用）：优先复用两列共同间隙，否则逐行带提取相邻单元格间的空白
 * （宽度达标才计入），按「宽度升序」贪心聚合位置对齐的空白成走廊簇。
 * 宽度升序保证窄空白先成核；空白若过分宽于簇核（整段缺列的稀疏行空白，
 * 会横跨两条真实走廊）拒绝并入，防止把相邻走廊桥接成一条导致列数塌缩。
 *
 * 结果只用于判定行带是否跨越走廊、圈出候选表格区块；列边界的精确值
 * 由区块内的 refineRunCorridors 投票给出。
 *
 * @param bands      行带数组（clusterBands 的输出，下标与空白统计对应）。
 * @param lineHeight 中位行高（空白宽度阈值的归一化基准）。
 * @returns 候选走廊数组（按 left 升序）；支持行带数不足时为空数组。
 */
function detectGutterCorridors(bands: Band[], lineHeight: number): Corridor[] {
  const gap = commonColumnGap(bands, lineHeight)
  if (gap) return [gap]
  const gutters: Gutter[] = []
  bands.forEach((band, bi) => {
    for (let k = 1; k < band.lines.length; k++) {
      const a = band.lines[k - 1]
      const b = band.lines[k]
      if (b.left - a.right >= GUTTER_MIN_GAP * lineHeight) {
        gutters.push({ x0: a.right, x1: b.left, band: bi })
      }
    }
  })
  if (gutters.length < CORRIDOR_MIN_SUPPORT) return []

  gutters.sort((a, b) => a.x1 - a.x0 - (b.x1 - b.x0))
  const clusters: GutterCluster[] = []
  for (const g of gutters) {
    const gw = g.x1 - g.x0
    const host = clusters.find((c) => {
      const ov = Math.min(g.x1, c.x1) - Math.max(g.x0, c.x0)
      if (ov <= 0) return false
      const narrow = Math.min(gw, c.x1 - c.x0)
      return (
        ov / narrow >= CORRIDOR_OVERLAP_RATIO && gw <= (c.x1 - c.x0) * GUTTER_JOIN_WIDTH_RATIO
      )
    })
    if (host) {
      host.x0 = Math.min(host.x0, g.x0)
      host.x1 = Math.max(host.x1, g.x1)
      host.bands.add(g.band)
    } else {
      clusters.push({ x0: g.x0, x1: g.x1, bands: new Set([g.band]) })
    }
  }
  return clusters
    .filter((c) => c.bands.size >= CORRIDOR_MIN_SUPPORT && c.x1 > c.x0)
    .map((c) => ({ left: c.x0, right: c.x1 }))
    .sort((a, b) => a.left - b.left)
}

/**
 * 区块内精确定列（第二相位）：以 1/4 中位行高分箱。只有同一行左右都有文字的
 * 内部间隙才能投票，行首缩进和行尾留白不作为列分隔。若多行缺值使相邻间隙
 * 连成一片，利用完全没有文本覆盖的子区间区分它们，保留稀疏列。
 *
 * @param runBands   候选区块内的行带（连续、均不跨越候选走廊，按 top 升序）。
 * @param lineHeight 中位行高。
 * @returns 走廊数组（按 left 升序，宽度不足 0.4 倍行高的丢弃）。
 */
function refineRunCorridors(runBands: Band[], lineHeight: number): Corridor[] {
  const binW = Math.max(lineHeight / 4, 1)
  const x0 = Math.min(...runBands.map((b) => Math.min(...b.lines.map((l) => l.left))))
  const x1 = Math.max(...runBands.map((b) => Math.max(...b.lines.map((l) => l.right))))
  const binCount = Math.max(1, Math.ceil((x1 - x0) / binW))
  const votes = new Uint32Array(binCount)
  const covered = new Uint8Array(binCount)
  for (const band of runBands) {
    let end = 0
    for (const [index, line] of band.lines.entries()) {
      const start = Math.ceil((line.left - x0) / binW - 0.5)
      const next = Math.floor((line.right - x0) / binW - 0.5) + 1
      if (index > 0) for (let b = end; b < start; b++) votes[b]++
      covered.fill(1, start, next)
      // 包围盒重叠时以最右端为准，防止同一行重复计票。
      end = Math.max(end, next)
    }
  }
  const minSup = Math.max(CORRIDOR_MIN_SUPPORT, Math.ceil(runBands.length * RUN_SUPPORT_RATIO))
  const minWidth = GUTTER_MIN_GAP * lineHeight
  const corridors: Corridor[] = []
  // 首尾列可能只有表头。贯穿整个区块的空隙只需一行左右均有文字，局部空隙仍需多行支持。
  for (let b = 0; b < binCount;) {
    if (!votes[b] || (covered[b] && votes[b] < minSup)) {
      b++
      continue
    }
    const start = b
    const gaps: Corridor[] = []
    while (b < binCount && votes[b] > 0 && (!covered[b] || votes[b] >= minSup)) {
      if (covered[b]) {
        b++
        continue
      }
      const gap = b
      while (b < binCount && votes[b] > 0 && !covered[b]) b++
      if ((b - gap) * binW >= minWidth) gaps.push({ left: x0 + gap * binW, right: x0 + b * binW })
    }
    // 优先使用贯穿全表的间隙；包围盒有偏移时仍允许按多数行的投票定列。
    if (gaps.length) corridors.push(...gaps)
    else if ((b - start) * binW >= minWidth) corridors.push({ left: x0 + start * binW, right: x0 + b * binW })
  }
  return corridors
}

/** 行是否「跨越」走廊：行两端均超出走廊边界一定容差（表格单元格不会横跨列分隔）。 */
function crossesCorridor(line: OcrLine, c: Corridor, tol: number): boolean {
  return line.left < c.left - tol && line.right > c.right + tol
}

// ── 表格结构恢复 ─────────────────────────────────────────────────────────

/** 两列表格边缘只有一个文本框时，检查它与相邻完整行的左、右或中心对齐情况，保留缺值行。 */
function isAlignedPartialRow(edge: Band, neighbor: Band, gap: Corridor): boolean {
  if (edge.lines.length !== 1 || neighbor.lines.length !== 2) return false
  const [cell] = edge.lines
  const tolerance = (neighbor.bottom - neighbor.top) * 0.5
  const mid = (gap.left + gap.right) / 2
  if (cell.left < mid && cell.right > mid) return false
  const anchor = neighbor.lines[cell.right <= mid ? 0 : 1]
  return Math.abs(cell.left - anchor.left) <= tolerance ||
    Math.abs(cell.right - anchor.right) <= tolerance ||
    Math.abs((cell.left + cell.right - anchor.left - anchor.right) / 2) <= tolerance
}

/**
 * 单元格内跨视觉带拼接文本：URL 折行直接相连（保留原连字符），行首是接续标点时不补空格，
 * 其余沿用行内规则（中文之间直接相接，英文词之间补空格）。
 */
function joinCellWrap(a: string, b: string): string {
  if (!a) return b
  if (!b) return a
  if (URL_START.test(a) && !URL_START.test(b)) return a + b
  if (LEADING_JOIN_PUNCT.test(b)) return a + b
  return joinInline(a, b)
}

/** 一条逻辑行（由一条或多条视觉行带纵向合并而成）。 */
interface LogicalRow {
  cells: string[]
  lines: OcrLine[]
  firstBand: number
  lastBand: number
  top: number
  bottom: number
  left: number
  right: number
}

/**
 * 把单元格内换行产生的续行视觉带并入所属逻辑行。
 *
 * 续行紧贴上一视觉行（单元格内行距紧凑），而两条逻辑行之间隔着行内边距，
 * 垂直空隙明显更大。以相邻视觉带空隙的 75 分位数作为正常行间隔基准，
 * incoming 空隙不超过其 WRAP_GAP_RATIO 倍时并入上一条逻辑行；行距均匀的表格
 * 所有空隙都接近基准值，不会触发合并，普通缺值行因此保持独立。
 *
 * 表头是特殊边界：表头行高或内边距与数据行不同（常见于紧凑表头 / 高数据行），
 * 表头到第一行数据的空隙会小于正常数据行间隔，按普通续行判据会被误并入表头。
 * 因此表头边界使用更紧的空隙上限，并对「下一行带在表头所有有内容的列上都有文字」
 * 的满行形态（典型的第一行数据）直接按新逻辑行处理，避免表头吞掉第一行数据；
 * 仅当空隙紧贴单元格内行距时才保留多行表头续行合并。
 */
function mergeLogicalRows(grid: string[][], runBands: Band[], colCount: number): LogicalRow[] {
  const gaps: number[] = []
  for (let i = 1; i < runBands.length; i++) gaps.push(runBands[i].top - runBands[i - 1].bottom)
  gaps.sort((a, b) => a - b)
  const refGap = gaps.length ? gaps[Math.floor((gaps.length - 1) * ROW_GAP_QUANTILE)] : 0

  const rows: LogicalRow[] = []
  runBands.forEach((band, bi) => {
    const left = Math.min(...band.lines.map(l => l.left))
    const right = Math.max(...band.lines.map(l => l.right))
    const prev = rows[rows.length - 1]
    const gap = bi > 0 ? band.top - runBands[bi - 1].bottom : Infinity
    // 当前正在判断的是表头行与下一行带的边界（rows 只有表头一条）
    const isHeaderBoundary = rows.length === 1
    let merge = false
    if (prev && refGap > 0 && gap <= refGap * (isHeaderBoundary ? HEADER_WRAP_GAP_RATIO : WRAP_GAP_RATIO)) {
      if (!isHeaderBoundary) {
        merge = true
      } else {
        const headerCols = prev.cells
          .map((cell, ci) => (hasCellContent(cell) ? ci : -1))
          .filter((ci) => ci >= 0)
        // 下一行带覆盖表头全部有内容的列 → 典型第一行数据；仅紧贴行距时才视为表头续行
        const fullRow = headerCols.length >= 2 && headerCols.every((ci) => hasCellContent(grid[bi][ci]))
        merge = !fullRow || gap <= refGap * HEADER_FULL_ROW_WRAP_RATIO
      }
    }
    if (prev && merge) {
      for (let c = 0; c < colCount; c++) prev.cells[c] = joinCellWrap(prev.cells[c], grid[bi][c])
      prev.lines.push(...band.lines)
      prev.lastBand = bi
      prev.top = Math.min(prev.top, band.top)
      prev.bottom = Math.max(prev.bottom, band.bottom)
      prev.left = Math.min(prev.left, left)
      prev.right = Math.max(prev.right, right)
    } else {
      rows.push({
        cells: [...grid[bi]],
        lines: [...band.lines],
        firstBand: bi,
        lastBand: bi,
        top: band.top,
        bottom: band.bottom,
        left,
        right,
      })
    }
  })
  return rows
}

/**
 * 在候选区块内恢复表格结构：每个行带的行按「列分隔走廊」落入列
 * （以行中点落在走廊哪一侧计列号），同行同列的多行合并为一个单元格；
 * 再把单元格内换行的续行带纵向并回逻辑行。修剪两端的标题和注记后，
 * 按表头及全部数据行共同确定有效列，少于两列时回退文本。
 *
 * @param runBands   候选区块内的行带（连续、均不跨越走廊，按 top 升序）。
 * @param corridors  区块内由共同间隙或分箱投票得到的列分隔，按横坐标升序排列。
 * @returns 表格及其行带范围（下标对应 runBands），标题和注记留给文本区域。
 *          有效行列不足，或两列表格缺少至少两行成对内容时返回 null。
 */
function buildTable(
  runBands: Band[],
  corridors: Corridor[]
): { table: OcrRecoveredTable; from: number; to: number } | null {
  const colCount = corridors.length + 1
  if (colCount < 2 || runBands.length < MIN_TABLE_ROWS) return null

  // 落格：行带 × 列区间 → 单元格文本（同一视觉行带同列多行拼接）
  const grid = runBands.map(() => Array<string>(colCount).fill(''))
  runBands.forEach((band, ri) => {
    const cellLines: string[][] = Array.from({ length: colCount }, () => [])
    for (const line of band.lines) {
      const mid = (line.left + line.right) / 2
      let col = 0
      for (const c of corridors) if ((c.left + c.right) / 2 < mid) col++
      cellLines[Math.min(col, colCount - 1)].push(String(line.text).trim())
    }
    cellLines.forEach((ts, ci) => {
      grid[ri][ci] = ts.reduce((acc, t) => joinInline(acc, t), '')
    })
  })

  const logical = mergeLogicalRows(grid, runBands, colCount)
  const nonEmpty = logical.map(row => row.cells.filter(hasCellContent).length)
  /** 单格边缘行可能是标题或注记，两列中与相邻行对齐的缺值行应保留。 */
  const shouldTrim = (edge: number, neighbor: number) =>
    nonEmpty[edge] <= 1 && nonEmpty[neighbor] >= 2 &&
    !(colCount === 2 && isAlignedPartialRow(
      { lines: logical[edge].lines, top: logical[edge].top, bottom: logical[edge].bottom },
      { lines: logical[neighbor].lines, top: logical[neighbor].top, bottom: logical[neighbor].bottom },
      corridors[0]
    ))
  let from = 0
  let to = logical.length - 1
  if (to - from + 1 > MIN_TABLE_ROWS && shouldTrim(from, from + 1)) from++
  if (to - from + 1 > MIN_TABLE_ROWS && shouldTrim(to, to - 1)) to--

  // 标题和注记可能是某列唯一的内容，必须在修剪后再按整列检查。
  const used = logical.slice(from, to + 1)
  const body = used.map(row => row.cells)
  const columns = occupiedColumns(body)
  if (columns.length < 2) return null
  // 至少两行左右都有内容才确认两列，避免将偶然断开的单行当成分列表格。
  if (columns.length === 2 && body.filter(row => columns.every(i => hasCellContent(row[i]))).length < MIN_TABLE_ROWS) return null
  const [headers, ...rows] = columns.length === colCount ? body : body.map(row => columns.map(i => row[i]))
  const bounds = {
    left: Math.min(...used.map((r) => r.left)),
    top: Math.min(...used.map((r) => r.top)),
    right: Math.max(...used.map((r) => r.right)),
    bottom: Math.max(...used.map((r) => r.bottom)),
  }
  return {
    table: { headers, rows, colCount: columns.length, bounds },
    from: used[0].firstBand,
    to: used[used.length - 1].lastBand,
  }
}

// ── 区域切分主入口 ───────────────────────────────────────────────────────

/**
 * 按版面几何把识别行切分为文本区域与表格区域，并恢复表格的行列结构。
 *
 * 处理顺序：几何归一化 → 行带聚类 → 走廊检测 → 连续「表格行带」组成候选区块 →
 * 区块内复检走廊支持率并构建表格（校验失败整块回退文本）→ 剩余行带按连续段
 * 交给段落聚合。输出条目按版面自上而下排列。
 *
 * @param lines OCR 识别行（需带真实坐标；AI 渠道的伪行坐标全 0 会返回 null）。
 * @returns 切分结果；未检出表格（纯文本页 / 无有效几何）时返回 null，
 *          调用方回退纯段落聚合，保证既有行为不变。
 */
export function splitOcrRegions(lines: OcrLine[]): OcrRegionSplit | null {
  // 1) 基础几何归一化：过滤空行与无效包围盒，统计中位行高作为阈值基准
  const valid = (lines || []).filter(
    (l) => l && hasCellContent(String(l.text ?? '')) && l.right - l.left > 0 && l.bottom - l.top > 0
  )
  if (valid.length < 3) return null
  const sorted = [...valid].sort((a, b) => a.top - b.top || a.left - b.left)
  const lineHeight = median(sorted.map((l) => l.bottom - l.top).filter((h) => h > 0).sort((a, b) => a - b))
  if (!(lineHeight > 0)) return null

  // 2) 行带聚类 + 全页候选走廊（空白贪心聚类，仅用于行带分类与区块定位）
  const bands = clusterBands(sorted)
  const corridors = detectGutterCorridors(bands, lineHeight)
  if (!corridors.length) return null

  // 3) 行带分类：跨越任一走廊的行带不是表格行（全宽文本行 / 段落行）
  const tol = CROSS_TOL_RATIO * lineHeight
  const isGridRow = bands.map((band) =>
    !band.lines.some((line) => corridors.some((c) => crossesCorridor(line, c, tol)))
  )

  // 4) 连续表格行带组成候选区块：区块内按 x 投票精确复核列分隔，
  //    再恢复行列结构；复核 / 校验失败的区块整块回退为文本区域
  const bandTable: (OcrRecoveredTable | null)[] = bands.map(() => null)
  let i = 0
  while (i < bands.length) {
    if (!isGridRow[i]) {
      i++
      continue
    }
    let j = i
    while (j + 1 < bands.length && isGridRow[j + 1]) j++
    const runBands = bands.slice(i, j + 1)
    if (runBands.length >= MIN_TABLE_ROWS) {
      const gap = commonColumnGap(runBands, lineHeight)
      const runCorridors = gap ? [gap] : refineRunCorridors(runBands, lineHeight)
      if (runCorridors.length) {
        const built = buildTable(runBands, runCorridors)
        if (built) {
          // 仅实际归属表格的行带标记为表格，被修剪的标题 / 注记行带留给文本区域
          for (let k = i + built.from; k <= i + built.to; k++) bandTable[k] = built.table
        }
      }
    }
    i = j + 1
  }

  // 5) 装配输出：表格区块 → table 条目；其余连续行带 → 文本区域（段落聚合）
  const items: OcrRegionItem[] = []
  const tables: OcrRecoveredTable[] = []
  let k = 0
  while (k < bands.length) {
    const table = bandTable[k]
    if (table) {
      items.push({ kind: 'table', top: table.bounds.top, table })
      tables.push(table)
      do {
        k++
      } while (k < bands.length && bandTable[k] === table)
    } else {
      const regionLines: OcrLine[] = []
      const top = bands[k].top
      while (k < bands.length && !bandTable[k]) {
        regionLines.push(...bands[k].lines)
        k++
      }
      const paragraphs = aggregateOcrParagraphs(regionLines)
      if (paragraphs.length) items.push({ kind: 'text', top, paragraphs })
    }
  }
  // 未检出任何表格 → null，调用方回退（表格模式按「未识别到表格」处理）
  if (!tables.length) return null
  return { items, tables }
}
