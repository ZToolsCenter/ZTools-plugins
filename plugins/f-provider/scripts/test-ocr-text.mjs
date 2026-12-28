// 从项目根目录执行 node --test scripts/test-ocr-text.mjs，无需启动宿主或网络服务。
import assert from 'node:assert/strict'
import test from 'node:test'
import { runnerImport } from 'vite'

const { module: { aggregateOcrParagraphs, assembleOcrText, joinInline } } =
  await runnerImport('./src/utils/ocrText.ts', { configFile: false })

/** 构造一个 OCR 文本框。 */
function box(text, left, top, right, bottom) {
  return { text, rate: 1, left, top, right, bottom, boxPoints: [] }
}

test('同一视觉行被拆成多个碎片框时按行拼回并保持段落完整', () => {
  // 复现：行内代码 / 字体变化导致 OCR 把一行拆成多个框，且各框 top/bottom 略有差异。
  // 旧算法按 top 排序会把 textarea 排到下一行碎片之后，并按行高错位切段。
  const lines = [
    box('翻译页的原文输入框也已接入该功能：在 Translate.vue', 55, 36, 420, 75),
    box('的原文', 422, 34, 480, 72),
    box('textarea', 482, 40, 560, 73),
    box('上绑定了', 562, 38, 640, 76),
    box('@wheel="onEditorFontWheel"。现在在翻译原文框、译文框以及识别结果输入框内，按住 Ctrl 滚动滚轮都能以', 60, 84, 700, 127),
    box('1px 为步进调节字号，并即时保存。README 已同步更新，', 58, 136, 500, 176),
    box('npm run build', 502, 138, 600, 176),
    box('通过。', 602, 137, 650, 176),
  ]
  const paragraphs = aggregateOcrParagraphs(lines)
  assert.deepEqual(paragraphs, [
    '翻译页的原文输入框也已接入该功能：在 Translate.vue 的原文 textarea 上绑定了 @wheel="onEditorFontWheel"。现在在翻译原文框、译文框以及识别结果输入框内，按住 Ctrl 滚动滚轮都能以 1px 为步进调节字号，并即时保存。README 已同步更新，npm run build 通过。',
  ])
  assert.equal(assembleOcrText(lines, true), paragraphs[0])
})

test('列表项符号未被识别时，句末未占满行仍能把各项分成独立段落', () => {
  // 复现：无序列表的项目符号未被 OCR 识别，各项正文左缘几乎一致、行距也接近，
  // 旧算法用中位行宽作短行基准被多项短尾行拉低，导致所有列表项并成一段。
  const lines = [
    box('修复内容', 30, 119, 98, 144),
    box('新增buildLogicalLines：先按垂直中心把同一视觉行的碎片框聚回逻辑行，再按left排序并用', 52, 151, 698, 169),
    box('joinInline拼接；水平间隙超过1倍行高时，才按多栏切分。', 56, 178, 459, 197),
    box('行高、行距基准和中位行宽改为基于逻辑行重新计算，避免碎片框干扰短行与行距判断。', 52, 207, 612, 226),
    box('修正强连接行距阈值 TIGHT GAP REF (0.6 → 1.25)，并让弱连接容差至少保留 0.15 倍行高的波动，避免正常', 53, 237, 754, 254),
    box('行距的小差异被误判为分段。', 53, 262, 237, 281),
    box('支持首行缩进段落的续行回退到正文边距（OUTDENT_RATIO = 2.5）。', 51, 291, 504, 311),
    box('€ joinInline在拼接全角标点两侧时不再补空格(如更新，npm run build)。', 35, 319, 570, 345),
  ]
  assert.deepEqual(aggregateOcrParagraphs(lines), [
    '修复内容',
    '新增buildLogicalLines：先按垂直中心把同一视觉行的碎片框聚回逻辑行，再按left排序并用 joinInline拼接；水平间隙超过1倍行高时，才按多栏切分。',
    '行高、行距基准和中位行宽改为基于逻辑行重新计算，避免碎片框干扰短行与行距判断。',
    '修正强连接行距阈值 TIGHT GAP REF (0.6 → 1.25)，并让弱连接容差至少保留 0.15 倍行高的波动，避免正常行距的小差异被误判为分段。',
    '支持首行缩进段落的续行回退到正文边距（OUTDENT_RATIO = 2.5）。',
    '€ joinInline在拼接全角标点两侧时不再补空格(如更新，npm run build)。',
  ])
  // 原图列表项之间没有空行，整段输出保持紧凑的单换行
  assert.equal(assembleOcrText(lines, true), aggregateOcrParagraphs(lines).join('\n'))
})

test('原图段落间的空行在整段输出中保留为空行', () => {
  const lines = [
    box('The following is only part of the repository organized by RapidAI. If you find it helpful, feel free to follow us and stay updated. You can', 7, 48, 733, 63),
    box('also scan the QR code below with WeChat to follow our official WeChat account RapidAI:', 7, 66, 490, 81),
    box('Notice: We do not take any responsibility for any illegal use of the code repositories. Please refer to the relevant local laws such as the', 6, 98, 733, 114),
    box('DMCA (Digital Millennium Copyright Act) and others. RapidAI is registered in the United States/Europe (Estonia) and is subject only to', 6, 117, 732, 133),
    box('the applicable laws of the United States or the EU, and is not subject to the jurisdiction of any country or region in Greater China or any', 6, 135, 739, 151),
    box('other country.', 7, 155, 86, 169),
    box('We accept no liability for any loss caused by the use of any code from this organization. Otherwise, please stop using it immediately!!!', 7, 187, 731, 202),
  ]
  const paragraphs = aggregateOcrParagraphs(lines)
  assert.equal(paragraphs.length, 3)
  assert.equal(assembleOcrText(lines, true), paragraphs.join('\n\n'))
  // 逐行校对模式仍保留每个原始视觉行
  assert.equal(assembleOcrText(lines, false).split('\n').length, 7)
})

test('同一视觉行的碎片不影响分栏，多栏各自聚合', () => {
  const lines = [
    box('左栏第一行', 0, 0, 90, 20),
    box('继续', 92, 0, 140, 20),
    box('左栏第二行', 0, 24, 140, 44),
    box('右栏第一行', 260, 0, 350, 20),
    box('继续', 352, 1, 400, 20),
    box('右栏第二行', 260, 24, 400, 44),
  ]
  assert.deepEqual(aggregateOcrParagraphs(lines), [
    '左栏第一行继续左栏第二行',
    '右栏第一行继续右栏第二行',
  ])
})

test('段间距、首行缩进、列表项、句末短行与标题都会分段', () => {
  const lines = [
    // 第一段：首行缩进，续行回到正文左边距
    box('第一段第一行', 32, 0, 300, 20),
    box('第一段第二行。', 0, 24, 300, 44),
    // 空行 / 大段间距
    box('第二段第一行', 0, 80, 300, 100),
    box('第二段第二行', 0, 104, 300, 124),
    // 列表项
    box('• 列表项一', 0, 128, 300, 148),
    box('• 列表项二', 0, 152, 300, 172),
    // 列表结束后的段间距
    // 句末标点 + 短行
    box('一句完整的话。', 0, 200, 120, 220),
    box('下一段开始', 0, 224, 300, 244),
    // 大字号标题
    box('标题', 0, 264, 300, 304),
    box('正文第一行', 0, 328, 300, 348),
  ]
  assert.deepEqual(aggregateOcrParagraphs(lines), [
    '第一段第一行第一段第二行。',
    '第二段第一行第二段第二行',
    '• 列表项一',
    '• 列表项二',
    '一句完整的话。',
    '下一段开始',
    '标题',
    '正文第一行',
  ])
})

test('无坐标伪行原样逐行返回，空输入返回空数组', () => {
  const pseudo = [
    box('第一行', 0, 0, 0, 0),
    box('第二行', 0, 0, 0, 0),
  ]
  assert.deepEqual(aggregateOcrParagraphs(pseudo), ['第一行', '第二行'])
  assert.deepEqual(aggregateOcrParagraphs([]), [])
  assert.equal(assembleOcrText(pseudo, false), '第一行\n第二行')
})

test('行内拼接保持中英文之间的空格', () => {
  assert.equal(joinInline('在 Translate.vue', '的原文'), '在 Translate.vue 的原文')
  assert.equal(joinInline('的原文', 'textarea'), '的原文 textarea')
  assert.equal(joinInline('npm run build', '通过。'), 'npm run build 通过。')
  assert.equal(joinInline('README 已同步更新，', 'npm run build'), 'README 已同步更新，npm run build')
})
