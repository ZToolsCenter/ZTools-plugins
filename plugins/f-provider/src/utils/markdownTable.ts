/**
 * Markdown 表格解析与导出工具。
 *
 * 服务于 AI 表格识别与 OCR 表格聚类：
 *   - parseMarkdownTable  把源码解析为表头 / 数据行 / 对齐方式（表格预览渲染用）；
 *   - markdownTableToTsv  转为 TSV（制表符分隔），可直接粘贴进 Excel / WPS；
 *   - markdownTableToHtml 转为 HTML <table>（富文本粘贴 / 网页用）；
 *   - buildMarkdownTable  把行列结构（OCR 表格聚类的恢复结果）直接序列化为
 *     Markdown 源码，无需经过源码解析。
 *
 * 解析容错：兼容首尾有无 `|` 包裹的写法、单元格内的 `\|` 转义、
 * 分隔行单/多连字符与 `:---:` 对齐标记；无法解析时返回 null，由调用方兜底。
 */

/** 忽略空白、不可见格式控制符及模型常用的 HTML 空白占位，保留数字和标点。 */
export function hasCellContent(text: string): boolean {
  return /[^\s\p{Cf}]/u.test(text.replace(/&(?:nbsp|#160|#xa0);|<br\s*\/?>/gi, ''))
}

/** 按原顺序返回表头或任一数据行有内容的列号。允许行长不齐，分隔行不参与统计。 */
export function occupiedColumns(grid: string[][]): number[] {
  const used: boolean[] = []
  for (const row of grid) {
    row.forEach((cell, i) => {
      if (hasCellContent(cell)) used[i] = true
    })
  }
  return used.flatMap((present, i) => present ? [i] : [])
}

/** 解析后的 Markdown 表格结构。 */
export interface ParsedMarkdownTable {
  /** 表头单元格。 */
  headers: string[]
  /** 数据行，缺失的单元格按整张表的最大列数补空。 */
  rows: string[][]
  /** 各列对齐方式（来自分隔行的 :---: 标记，未标注为 null）。 */
  aligns: ('left' | 'center' | 'right' | null)[]
}

/**
 * 把一行表格源码切分为单元格。
 * 兼容首尾有无 `|` 包裹两种写法；`\|` 视为字面竖线不切分。
 */
function splitRow(line: string): string[] {
  let s = line.trim()
  if (s.startsWith('|')) s = s.slice(1)
  if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1)
  const cells: string[] = []
  let cur = ''
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]
    if (ch === '\\' && s[i + 1] === '|') {
      cur += '|'
      i++
    } else if (ch === '|') {
      cells.push(cur.trim())
      cur = ''
    } else {
      cur += ch
    }
  }
  cells.push(cur.trim())
  return cells
}

/** 判断一行单元格是否为表头下的分隔行（形如 --- / :---: / ---:）。 */
function isSeparatorCells(cells: string[]): boolean {
  return cells.length > 0 && cells.every((c) => /^:?-+:?$/.test(c.replace(/\s/g, '')))
}

/** 把分隔行单元格解析为对齐方式（未标注为 null）。 */
function parseAlign(cell: string): 'left' | 'center' | 'right' | null {
  const t = cell.trim()
  const left = t.startsWith(':')
  const right = t.endsWith(':')
  if (left && right) return 'center'
  if (right) return 'right'
  if (left) return 'left'
  return null
}

/**
 * 仅在接收 AI 识别结果时逐表移除全空列，避免影响用户之后手动编辑的空列。
 * 表头、对齐标记和数据按同一组列号投影，短行补空，无法确认格式的内容原样保留。
 * @returns 清理后的 Markdown；整表没有可见内容时返回空串。
 */
export function normalizeRecognizedTables(md: string): string {
  const lines = (md || '').split(/\r?\n/)
  const result: string[] = []
  for (let i = 0; i < lines.length;) {
    if (!lines[i].includes('|') || !lines[i + 1]?.includes('|') || !isSeparatorCells(splitRow(lines[i + 1]))) {
      result.push(lines[i++])
      continue
    }
    const start = i
    const headers = splitRow(lines[i++])
    const separators = splitRow(lines[i++])
    const grid = [headers]
    while (i < lines.length && lines[i].includes('|')) grid.push(splitRow(lines[i++]))
    const columns = occupiedColumns(grid)
    if (!columns.length) continue
    if (columns.length === separators.length && grid.every(row => row.length === columns.length)) {
      result.push(...lines.slice(start, i))
      continue
    }
    const [head, ...rows] = grid.map(row => columns.map(col => row[col] ?? ''))
    result.push(buildMarkdownTable(head, rows, columns.map(col => separators[col] ?? '---')))
  }
  return result.join('\n').trim()
}

/** 记录表格在源码中的行区间 [start, end)，编辑时仅替换这段内容。 */
interface TableBlock extends ParsedMarkdownTable {
  start: number
  end: number
  separators: string[]
}

/** 按连续的表格行分块。保留用户清空的数据行和超出表头的内容，确保预览与复制坐标一致。 */
export function parseMarkdownTables(md: string): TableBlock[] {
  const lines = (md || '').split('\n')
  const tables: TableBlock[] = []
  for (let i = 0; i < lines.length - 1; i++) {
    if (!lines[i].includes('|') || !lines[i + 1].includes('|')) continue
    const separators = splitRow(lines[i + 1])
    if (!isSeparatorCells(separators)) continue
    const start = i
    const headers = splitRow(lines[i])
    const rows: string[][] = []
    let width = headers.length
    i += 2
    while (i < lines.length && lines[i].includes('|')) {
      const row = splitRow(lines[i++])
      width = Math.max(width, row.length)
      rows.push(row)
    }
    for (const row of [headers, ...rows]) {
      while (row.length < width) row.push('')
    }
    const aligns = headers.map((_, col) => parseAlign(separators[col] ?? ''))
    tables.push({ start, end: i, headers, rows, aligns, separators })
  }
  return tables
}

/** 取首张表的内容与对齐方式；没有合法表头和分隔行时返回 null。 */
export function parseMarkdownTable(md: string): ParsedMarkdownTable | null {
  const first = parseMarkdownTables(md)[0]
  if (!first) return null
  const { headers, rows, aligns } = first
  return { headers, rows, aligns }
}

export type TableEdit =
  | { type: 'cell'; row: number; col: number; value: string }
  | { type: 'row'; row: number }
  | { type: 'column'; col: number }
  | { type: 'insert-row'; row: number; side: 'above' | 'below' }
  | { type: 'insert-column'; col: number; side: 'left' | 'right' }

/**
 * 按预览坐标修改指定表格（表头为第 0 行）。
 * 删表头后首行接替；在表头上侧插入时新行成为表头。
 * 越界、删掉最后一行/列时不改源码；插入的新行/列为空，新列沿用默认左对齐。
 */
export function editMarkdownTable(md: string, index: number, edit: TableEdit): string {
  const table = parseMarkdownTables(md)[index]
  if (!table) return md
  const { start, end, headers, rows, separators } = table
  const grid = [headers, ...rows]
  if ('row' in edit && !grid[edit.row]) return md
  if ('col' in edit && headers[edit.col] === undefined) return md
  if (edit.type === 'cell') {
    if (grid[edit.row][edit.col] === edit.value) return md
    grid[edit.row][edit.col] = edit.value
  } else if (edit.type === 'row') {
    if (grid.length === 1) return md
    grid.splice(edit.row, 1)
  } else if (edit.type === 'column') {
    if (headers.length === 1) return md
    for (const row of grid) row.splice(edit.col, 1)
    separators.splice(edit.col, 1)
  } else if (edit.type === 'insert-row') {
    grid.splice(edit.side === 'above' ? edit.row : edit.row + 1, 0, Array<string>(headers.length).fill(''))
  } else {
    const at = edit.side === 'left' ? edit.col : edit.col + 1
    for (const row of grid) row.splice(at, 0, '')
    separators.splice(at, 0, '---')
  }
  const lines = md.split('\n')
  const cr = lines[start].endsWith('\r') ? '\r' : ''
  const replacement = buildMarkdownTable(grid[0], grid.slice(1), separators).replace(/\n/g, cr + '\n')
  lines.splice(start, end - start, replacement + (lines[end - 1].endsWith('\r') ? '\r' : ''))
  return lines.join('\n')
}

/**
 * Markdown 表格逐张转 TSV，多张表用空行分隔，可直接粘贴进 Excel / WPS。
 * 单元格内的制表符 / 换行替换为空格，避免破坏行列结构；
 * 无法解析为表格时原样返回源码（保留兜底复制能力）。
 */
export function markdownTableToTsv(md: string): string {
  const tables = parseMarkdownTables(md)
  if (!tables.length) return String(md || '')
  // 多张表之间留一空行，避免将下一张表的分隔标记复制为数据。
  return tables.map(t => [t.headers, ...t.rows]
    .map(row => row.map(cell => cell.replace(/[\t\r\n]/g, ' ')).join('\t'))
    .join('\n')).join('\n\n')
}

/**
 * 把行列结构序列化为 Markdown 表格源码（与 parseMarkdownTable 互逆：
 * 首行表头 + `---` 分隔行 + 数据行）。服务于 OCR 几何聚类恢复出的表格导出。
 * 单元格内的 `|` 转义为 `\|`，制表符 / 换行替换为空格，避免破坏表格结构。
 *
 * @param headers 表头单元格（决定列数：数据行多余列截断、缺失列补空）。
 * @param rows 数据行。
 * @param separators 可选的已校验分隔符，清理 AI 表格后保留原列的对齐标记。
 * @returns Markdown 表格源码。
 */
export function buildMarkdownTable(headers: string[], rows: string[][], separators?: string[]): string {
  const esc = (c: unknown) =>
    String(c ?? '')
      .replace(/\|/g, '\\|')
      .replace(/\t/g, ' ')
      .replace(/\r?\n/g, ' ')
      .trim()
  const lines = [
    `| ${headers.map(esc).join(' | ')} |`,
    `| ${headers.map((_, i) => separators?.[i] ?? '---').join(' | ')} |`,
    ...rows.map((r) => `| ${headers.map((_, i) => esc(r[i] ?? '')).join(' | ')} |`),
  ]
  return lines.join('\n')
}

/** HTML 转义（表格 HTML 导出用）。 */
function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

/**
 * 逐表导出独立的 HTML 表格，无法解析时返回空串。
 */
export function markdownTableToHtml(md: string): string {
  return parseMarkdownTables(md).map(tableToHtml).join('\n')
}

/** 对单张表的内容做 HTML 转义，并保留各列对齐方式。 */
function tableToHtml(t: ParsedMarkdownTable): string {
  const alignStyle = (a: 'left' | 'center' | 'right' | null) =>
    a ? ` style="text-align:${a}"` : ''
  const th = t.headers
    .map((h, i) => `<th${alignStyle(t.aligns[i])}>${escapeHtml(h)}</th>`)
    .join('')
  const trs = t.rows
    .map((r) => {
      const tds = t.headers
        .map((_, i) => `<td${alignStyle(t.aligns[i])}>${escapeHtml(r[i] ?? '')}</td>`)
        .join('')
      return `<tr>${tds}</tr>`
    })
    .join('')
  return `<table><thead><tr>${th}</tr></thead><tbody>${trs}</tbody></table>`
}
