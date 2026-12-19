// 从项目根目录执行 node --test scripts/test-ocr-table.mjs，无需启动宿主或网络服务。
import assert from 'node:assert/strict'
import test from 'node:test'
import { runnerImport } from 'vite'

const { module: { splitOcrRegions } } = await runnerImport('./src/utils/ocrTable.ts', { configFile: false })
const { module: { buildMarkdownTable, editMarkdownTable, normalizeRecognizedTables, parseMarkdownTable, parseMarkdownTables, markdownTableToHtml, markdownTableToTsv } } =
  await runnerImport('./src/utils/markdownTable.ts', { configFile: false })

/** 将逐行的 [左边界, 右边界, 文字] 样例转换成固定行高的 OCR 坐标。 */
function toLines(bands) {
  return bands.flatMap((cells, i) => cells.map(([left, right, text]) => ({
    left, right, text, top: 20 * i, bottom: 20 * i + 12, rate: 1, boxPoints: [],
  })))
}

/** 要求样例只恢复出一张表，且每行列数与表头一致。 */
function recover(bands) {
  const tables = splitOcrRegions(toLines(bands))?.tables
  assert.equal(tables?.length, 1)
  const [table] = tables
  assert.ok([table.headers, ...table.rows].every(row => row.length === table.colCount))
  return table
}

test('两列表格只有表头和一行数据也能识别，列间距可宽可窄', () => {
  for (const gap of [5, 15, 90]) {
    const table = recover([
      [[0, 24, '项目'], [24 + gap, 48 + gap, '数量']],
      [[0, 24, '苹果'], [24 + gap, 48 + gap, '0']],
    ])
    assert.deepEqual(table.headers, ['项目', '数量'])
    assert.deepEqual(table.rows, [['苹果', '0']])
  }
})

test('两列表格在不同缩放、行数与间距下保持预览和复制结果一致', () => {
  for (const count of [2, 3, 5, 20]) {
    const data = Array.from({ length: count }, (_, i) => i ? [`商品|${i}`, String(i - 1)] : ['项目', '数量'])
    for (const gap of [5, 15, 90, 240]) {
      const lines = toLines(data.map(([name, value], i) => [
        [0, i ? 80 : 24, name], [gap + (i ? 92 : 80), gap + 104, value],
      ])).reverse()
      for (const scale of [0.75, 1, 1.25, 1.5, 2]) {
        const scaled = lines.map(line => ({
          ...line, left: line.left * scale, right: line.right * scale,
          top: line.top * scale, bottom: line.bottom * scale,
        }))
        const tables = splitOcrRegions(scaled)?.tables
        assert.equal(tables?.length, 1, `行数 ${count}，间距 ${gap}，缩放 ${scale}`)
        const [table] = tables
        assert.equal(table.colCount, 2)
        const md = buildMarkdownTable(table.headers, table.rows)
        const view = parseMarkdownTable(md)
        assert.deepEqual([view.headers, ...view.rows], data)
        assert.equal(markdownTableToTsv(md), data.map(row => row.join('\t')).join('\n'))
        assert.equal(markdownTableToHtml(md).match(/<td\b/g).length, 2 * (count - 1))
      }
    }
  }
})

test('两行的列间距相差数倍时保留右对齐数值', () => {
  const table = recover([
    [[0, 88, '产品规格名称'], [100, 124, '数量']],
    [[0, 12, '甲'], [118, 124, '1']],
  ])
  assert.deepEqual(table.headers, ['产品规格名称', '数量'])
  assert.deepEqual(table.rows, [['甲', '1']])
})

test('跨列标题不影响两行小表，末行缺值仍保留对齐的单元格', () => {
  const title = [[0, 135, '标题']]
  const header = [[0, 88, '产品规格名称'], [100, 124, '数量']]
  const item = [[0, 12, '甲'], [118, 124, '1']]
  assert.deepEqual(recover([title, header, item]).headers, ['产品规格名称', '数量'])
  for (const missing of [[[0, 12, '乙']], [[118, 124, '2']]]) {
    const expected = missing[0][0] === 0 ? ['乙', ''] : ['', '2']
    assert.deepEqual(recover([header, item, missing]).rows, [['甲', '1'], expected])
    assert.deepEqual(recover([header, missing, item]).rows, [expected, ['甲', '1']])
  }
})

test('两列表格不把偏离列位置的单框注记当作数据', () => {
  const header = [[0, 24, '名称'], [160, 184, '数量']]
  const item = [[0, 12, '甲'], [172, 184, '1']]
  const table = recover([header, item, [[70, 94, '注记']]])
  assert.deepEqual(table.rows, [['甲', '1']])
})

test('宽间距的两列表格允许中间行缺值', () => {
  const table = recover([
    [[0, 24, '名称'], [160, 184, '数量']],
    [[1, 13, '甲'], [171, 183, '1']],
    [[0, 12, '乙']],
    [[0, 12, '丙'], [161, 185, '12']],
  ])
  assert.equal(table.colCount, 2)
  assert.deepEqual(table.rows, [['甲', '1'], ['乙', ''], ['丙', '12']])
})

test('单行、单列和没有共同分隔位置的文本不生成表格', () => {
  const pair = [[0, 24, '甲'], [90, 114, '乙']]
  const single = [[0, 24, '段落']]
  for (const bands of [[pair], [single, single, single], [pair, single], [pair, [[0, 120, '丙'], [135, 159, '丁']]]]) {
    assert.equal(splitOcrRegions(toLines(bands)), null)
  }
})

test('较宽的表头和缩进的数据行不会产生首尾空列', () => {
  const row = [[20, 50, '甲'], [70, 100, '0'], [120, 150, '乙']]
  const table = recover([[[0, 50, '名称'], [70, 100, '数量'], [120, 170, '备注']], row, row, row])
  assert.equal(table.colCount, 3)
  assert.deepEqual(table.headers, ['名称', '数量', '备注'])
  assert.deepEqual(table.rows[0], ['甲', '0', '乙'])
})

test('中间列只有表头或只有一行数据时仍保留原位', () => {
  const short = [[0, 24, '甲'], [90, 114, '乙']]
  const full = [[0, 24, '甲'], [42, 72, '0'], [90, 114, '乙']]
  for (let i = 0; i < 4; i++) {
    const table = recover(Array.from({ length: 4 }, (_, j) => j === i ? full : short))
    assert.equal(table.colCount, 3)
    assert.deepEqual([table.headers, ...table.rows].map(row => row[1]), Array.from({ length: 4 }, (_, j) => j === i ? '0' : ''))
  }
})

test('首列或末列仅表头有文字时，数据行留空且不移位', () => {
  const header = [[0, 24, '名称'], [45, 69, '数量'], [90, 114, '备注']]
  for (const missing of [0, 2]) {
    const row = header.filter((_, i) => i !== missing)
    const table = recover([header, row, row, row])
    assert.deepEqual(table.headers, ['名称', '数量', '备注'])
    assert.deepEqual(table.rows[0], missing === 0 ? ['', '数量', '备注'] : ['名称', '数量', ''])
  }
})

test('修剪标题后剔除标题独占的空列，保留下方数据', () => {
  const row = [[0, 24, '甲'], [90, 114, '乙'], [135, 159, '丙']]
  const table = recover([[[42, 72, '标题']], row, row, row])
  assert.deepEqual(table.headers, ['甲', '乙', '丙'])
  assert.equal(table.colCount, 3)
})

test('AI 结果去掉首尾及中间全空列，保留对齐、转义竖线和空单元格', () => {
  const md = '| | 名称 | | | 备注 | |\n|---|:---|---|---:|:---:|---|\n| | A\\|B | \u200b | 0 | | |\n| | C | &nbsp; | | | <br> |'
  const cleaned = normalizeRecognizedTables(md)
  assert.deepEqual(parseMarkdownTable(cleaned), {
    headers: ['名称', '', '备注'], aligns: ['left', 'right', 'center'], rows: [['A|B', '0', ''], ['C', '', '']],
  })
  assert.equal(markdownTableToTsv(cleaned), '名称\t\t备注\nA|B\t0\t\nC\t\t')
  assert.equal(markdownTableToHtml(cleaned).match(/<td\b/g).length, 6)
  assert.equal(normalizeRecognizedTables(cleaned), cleaned)
})

test('短行补空并保留超出表头的有效数据，多张表分别判断', () => {
  const md = '| A | |\n|---|---|\n| B | | 42 |\n| C |\n\n| | D |\n|---|---|\n| | E |'
  const [first, second] = normalizeRecognizedTables(md).split('\n\n').map(parseMarkdownTable)
  assert.deepEqual(first.headers, ['A', ''])
  assert.deepEqual(first.rows, [['B', '42'], ['C', '']])
  assert.deepEqual(second.headers, ['D'])
  assert.deepEqual(second.rows, [['E']])
})

test('全空结果返回空串，非表格及正常表格保持原样，手动创建的空列可预览', () => {
  assert.equal(normalizeRecognizedTables('| | |\n|---|---|\n|　|\u200b|'), '')
  for (const md of ['普通文本 | 原文', 'A|B\n---|---\n0|-']) assert.equal(normalizeRecognizedTables(md), md)
  assert.deepEqual(parseMarkdownTable('| A | |\n|---|---|\n| B | |').headers, ['A', ''])
})

test('预览可改表头和数据，特殊字符在 Markdown、表格与 HTML 中正确复制', () => {
  let md = '商品|数量\n:---|---:\n苹果|1'
  md = editMarkdownTable(md, 0, { type: 'cell', row: 0, col: 0, value: '品名' })
  md = editMarkdownTable(md, 0, { type: 'cell', row: 1, col: 0, value: '<甲>|乙' })
  assert.ok(md.includes('<甲>\\|乙'))
  assert.equal(markdownTableToTsv(md), '品名\t数量\n<甲>|乙\t1')
  assert.ok(markdownTableToHtml(md).includes('<td style="text-align:left">&lt;甲&gt;|乙</td>'))
})

test('删除中间列同步更新对齐，删除数据行与表头后坐标仍然一致', () => {
  let md = '|名称|备注|数量|\n|:---|:---:|---:|\n|甲|A|1|\n|乙|B|2|\n|丙|C|3|'
  md = editMarkdownTable(md, 0, { type: 'column', col: 1 })
  md = editMarkdownTable(md, 0, { type: 'row', row: 2 })
  assert.equal(markdownTableToTsv(md), '名称\t数量\n甲\t1\n丙\t3')
  md = editMarkdownTable(md, 0, { type: 'row', row: 0 })
  assert.deepEqual(parseMarkdownTable(md), { headers: ['甲', '1'], rows: [['丙', '3']], aligns: ['left', 'right'] })
})

test('清空整行不删除该行，短行可补填，超出表头的值不会丢失', () => {
  let md = '|名称|\n|---|\n|甲|\n|乙|0|'
  md = editMarkdownTable(md, 0, { type: 'cell', row: 1, col: 0, value: '' })
  assert.deepEqual(parseMarkdownTable(md).rows, [['', ''], ['乙', '0']])
  md = editMarkdownTable(md, 0, { type: 'cell', row: 1, col: 1, value: '42' })
  assert.equal(markdownTableToTsv(md), '名称\t\n\t42\n乙\t0')
})

test('只改选定的表，保留说明和换行，复制时分表导出', () => {
  const before = '说明\r\n|A|B|\r\n|---|---|\r\n|1|2|\r\n\r\n第二张\r\n'
  const md = before + '|甲|乙|\r\n|---|---|\r\n|3|4|\r\n尾注'
  const result = editMarkdownTable(md, 1, { type: 'column', col: 0 })
  assert.equal(result, before + '| 乙 |\r\n| --- |\r\n| 4 |\r\n尾注')
  assert.equal(parseMarkdownTables(result).length, 2)
  assert.equal(markdownTableToTsv(result), 'A\tB\n1\t2\n\n乙\n4')
  assert.equal(markdownTableToHtml(result).match(/<table>/g).length, 2)
})

test('只剩一个单元格时禁止再删，越界和取消编辑保持源码不变', () => {
  const md = '|甲|\n|:-:|'
  for (const edit of [{ type: 'row', row: 0 }, { type: 'column', col: 0 },
    { type: 'cell', row: 1, col: 0, value: '乙' }, { type: 'cell', row: 0, col: 0, value: '甲' }]) {
    assert.equal(editMarkdownTable(md, 0, edit), md)
  }
})
