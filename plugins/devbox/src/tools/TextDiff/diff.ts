export interface Seg {
  text: string
  kind: 'same' | 'del' | 'add'
}

export type RowKind = 'eq' | 'del' | 'ins' | 'mod'

export interface Cell {
  no: number
  text: string
  segs: Seg[] | null
}

export interface Row {
  kind: RowKind
  left: Cell | null
  right: Cell | null
}

export interface URow {
  kind: 'eq' | 'del' | 'ins'
  no: number
  text: string
  segs: Seg[] | null
}

export interface DiffOptions {
  ignoreCase: boolean
  ignoreWhitespace: boolean
  ignoreBlank: boolean
}

export interface DiffStats {
  insLines: number
  delLines: number
  modLines: number
  addChars: number
  delChars: number
}

export interface DiffResult {
  rows: Row[]
  unified: URow[]
  stats: DiffStats
  tooLarge: boolean
  equal: boolean
}

// 行级 LCS 上限：DP 矩阵单元格数（约 2000x2000 行），超过则不计算
export const LINE_CELLS_CAP = 4_000_000
// 字符级 LCS 上限：单对行内 DP 矩阵单元格数，超过则该对不显示行内差异
export const CHAR_CELLS_CAP = 1_000_000

export function splitLines(text: string): string[] {
  if (text === '') return []
  const lines = text.split(/\r\n|\n|\r/)
  if (lines.length && lines[lines.length - 1] === '') lines.pop()
  return lines
}

export function lineKey(line: string, opts: DiffOptions): string {
  let k = line
  if (opts.ignoreWhitespace) k = k.replace(/\s+/g, '')
  if (opts.ignoreCase) k = k.toLowerCase()
  return k
}

interface Op {
  type: 'eq' | 'del' | 'ins'
  a: number
  b: number
}

/** LCS 差异，先裁剪公共前后缀再 DP；超上限返回 null */
function lcsOps(a: string[], b: string[], cellsCap: number): Op[] | null {
  const n = a.length
  const m = b.length
  let start = 0
  while (start < n && start < m && a[start] === b[start]) start++
  let endA = n
  let endB = m
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--
    endB--
  }
  const ops: Op[] = []
  for (let i = 0; i < start; i++) ops.push({ type: 'eq', a: i, b: i })
  const an = endA - start
  const bn = endB - start
  if ((an + 1) * (bn + 1) > cellsCap) return null
  if (an === 0) {
    for (let j = 0; j < bn; j++) ops.push({ type: 'ins', a: -1, b: start + j })
  } else if (bn === 0) {
    for (let i = 0; i < an; i++) ops.push({ type: 'del', a: start + i, b: -1 })
  } else {
    const w = bn + 1
    const dp = new Uint32Array((an + 1) * w)
    for (let i = an - 1; i >= 0; i--) {
      const ai = a[start + i]
      const row = i * w
      const next = (i + 1) * w
      for (let j = bn - 1; j >= 0; j--) {
        dp[row + j] =
          ai === b[start + j]
            ? dp[next + j + 1] + 1
            : Math.max(dp[next + j], dp[row + j + 1])
      }
    }
    let i = 0
    let j = 0
    while (i < an && j < bn) {
      if (a[start + i] === b[start + j]) {
        ops.push({ type: 'eq', a: start + i, b: start + j })
        i++
        j++
      } else if (dp[(i + 1) * w + j] >= dp[i * w + j + 1]) {
        ops.push({ type: 'del', a: start + i, b: -1 })
        i++
      } else {
        ops.push({ type: 'ins', a: -1, b: start + j })
        j++
      }
    }
    while (i < an) {
      ops.push({ type: 'del', a: start + i, b: -1 })
      i++
    }
    while (j < bn) {
      ops.push({ type: 'ins', a: -1, b: start + j })
      j++
    }
  }
  for (let i = endA; i < n; i++) ops.push({ type: 'eq', a: i, b: endB + (i - endA) })
  return ops
}

/** 按选项归一后的字符序列，srcIdx 记录每个归一字符在原文码点中的位置 */
interface CharMap {
  chars: string[]
  srcIdx: number[]
}

function mapChars(line: string, opts: DiffOptions): CharMap {
  const chars: string[] = []
  const srcIdx: number[] = []
  const cps = Array.from(line)
  for (let i = 0; i < cps.length; i++) {
    if (opts.ignoreWhitespace && /\s/.test(cps[i])) continue
    const mapped = opts.ignoreCase ? cps[i].toLowerCase() : cps[i]
    for (const c of Array.from(mapped)) {
      chars.push(c)
      srcIdx.push(i)
    }
  }
  return { chars, srcIdx }
}

/** 把 ops 的判定映射回原文码点：被忽略的字符一律按 unchanged 展示，不计入差异 */
function buildSegs(rawCps: string[], cm: CharMap, ops: Op[], side: 'a' | 'b'): Seg[] {
  const kindByRaw: Array<Seg['kind'] | null> = new Array(rawCps.length).fill(null)
  for (const op of ops) {
    if (side === 'a') {
      if (op.type === 'ins') continue
      kindByRaw[cm.srcIdx[op.a]] = op.type === 'eq' ? 'same' : 'del'
    } else {
      if (op.type === 'del') continue
      kindByRaw[cm.srcIdx[op.b]] = op.type === 'eq' ? 'same' : 'add'
    }
  }
  const segs: Seg[] = []
  for (let i = 0; i < rawCps.length; i++) {
    const kind = kindByRaw[i] ?? 'same'
    const last = segs[segs.length - 1]
    if (last && last.kind === kind) last.text += rawCps[i]
    else segs.push({ text: rawCps[i], kind })
  }
  return segs
}

/** 行内字符级差异：在按选项归一后的序列上做 LCS，再映射回原文渲染；超上限返回 null */
export function charDiff(
  a: string,
  b: string,
  opts: DiffOptions
): { left: Seg[]; right: Seg[] } | null {
  if (a === b) return { left: [{ text: a, kind: 'same' }], right: [{ text: b, kind: 'same' }] }
  const ma = mapChars(a, opts)
  const mb = mapChars(b, opts)
  const ops = lcsOps(ma.chars, mb.chars, CHAR_CELLS_CAP)
  if (!ops) return null
  return {
    left: buildSegs(Array.from(a), ma, ops, 'a'),
    right: buildSegs(Array.from(b), mb, ops, 'b'),
  }
}

function segChars(segs: Seg[] | null, kind: Seg['kind']): number {
  if (!segs) return 0
  let n = 0
  for (const s of segs) if (s.kind === kind) n += Array.from(s.text).length
  return n
}

/** 主入口：按选项归一后做行级 LCS，相邻的删/插块两两配成「修改」行，并做行内字符级差异 */
export function diffText(leftText: string, rightText: string, opts: DiffOptions): DiffResult {
  const empty: DiffResult = {
    rows: [],
    unified: [],
    stats: { insLines: 0, delLines: 0, modLines: 0, addChars: 0, delChars: 0 },
    tooLarge: false,
    equal: true,
  }
  const lAll = splitLines(leftText)
  const rAll = splitLines(rightText)
  const lNo: number[] = []
  const rNo: number[] = []
  const lLines: string[] = []
  const rLines: string[] = []
  const lKeys: string[] = []
  const rKeys: string[] = []
  for (let i = 0; i < lAll.length; i++) {
    const t = lAll[i]
    if (opts.ignoreBlank && t.trim() === '') continue
    lNo.push(i + 1)
    lLines.push(t)
    lKeys.push(lineKey(t, opts))
  }
  for (let i = 0; i < rAll.length; i++) {
    const t = rAll[i]
    if (opts.ignoreBlank && t.trim() === '') continue
    rNo.push(i + 1)
    rLines.push(t)
    rKeys.push(lineKey(t, opts))
  }
  const ops = lcsOps(lKeys, rKeys, LINE_CELLS_CAP)
  if (!ops) return { ...empty, tooLarge: true, equal: false }

  const rows: Row[] = []
  const unified: URow[] = []
  let k = 0
  while (k < ops.length) {
    const op = ops[k]
    if (op.type === 'eq') {
      rows.push({
        kind: 'eq',
        left: { no: lNo[op.a], text: lLines[op.a], segs: null },
        right: { no: rNo[op.b], text: rLines[op.b], segs: null },
      })
      unified.push({ kind: 'eq', no: rNo[op.b], text: rLines[op.b], segs: null })
      k++
      continue
    }
    const dels: number[] = []
    const inss: number[] = []
    while (k < ops.length && ops[k].type !== 'eq') {
      if (ops[k].type === 'del') dels.push(ops[k].a)
      else inss.push(ops[k].b)
      k++
    }
    const pair = Math.min(dels.length, inss.length)
    let d = 0
    let s = 0
    for (; d < pair && s < pair; d++, s++) {
      const ai = dels[d]
      const bi = inss[s]
      const segs = charDiff(lLines[ai], rLines[bi], opts)
      rows.push({
        kind: 'mod',
        left: { no: lNo[ai], text: lLines[ai], segs: segs?.left ?? null },
        right: { no: rNo[bi], text: rLines[bi], segs: segs?.right ?? null },
      })
      unified.push({ kind: 'del', no: lNo[ai], text: lLines[ai], segs: segs?.left ?? null })
      unified.push({ kind: 'ins', no: rNo[bi], text: rLines[bi], segs: segs?.right ?? null })
    }
    for (; d < dels.length; d++) {
      rows.push({ kind: 'del', left: { no: lNo[dels[d]], text: lLines[dels[d]], segs: null }, right: null })
      unified.push({ kind: 'del', no: lNo[dels[d]], text: lLines[dels[d]], segs: null })
    }
    for (; s < inss.length; s++) {
      rows.push({ kind: 'ins', left: null, right: { no: rNo[inss[s]], text: rLines[inss[s]], segs: null } })
      unified.push({ kind: 'ins', no: rNo[inss[s]], text: rLines[inss[s]], segs: null })
    }
  }

  const stats: DiffStats = { insLines: 0, delLines: 0, modLines: 0, addChars: 0, delChars: 0 }
  for (const row of rows) {
    if (row.kind === 'ins') {
      stats.insLines++
      stats.addChars += Array.from(row.right!.text).length
    } else if (row.kind === 'del') {
      stats.delLines++
      stats.delChars += Array.from(row.left!.text).length
    } else if (row.kind === 'mod') {
      stats.modLines++
      if (row.right!.segs) stats.addChars += segChars(row.right!.segs, 'add')
      else stats.addChars += Array.from(row.right!.text).length
      if (row.left!.segs) stats.delChars += segChars(row.left!.segs, 'del')
      else stats.delChars += Array.from(row.left!.text).length
    }
  }
  return { rows, unified, stats, tooLarge: false, equal: stats.insLines + stats.delLines + stats.modLines === 0 }
}

/** 合并视图的纯文本（- / + / 空格 前缀），用于复制 */
export function unifiedText(result: DiffResult): string {
  return result.unified
    .map((r) => (r.kind === 'del' ? '-' : r.kind === 'ins' ? '+' : ' ') + r.text)
    .join('\n')
}
