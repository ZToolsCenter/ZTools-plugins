/**
 * 双击智能选中（引号感知）：双击落在同一行的一对引号中间的文字时，选中整段引号内容
 * （不含引号本身）；其余情况不做处理，保留浏览器默认的双击选词。
 *
 * 纯文本内核：调用方负责把所在块（编辑器的段落 / 列表条目的可视行）折成带换行的
 * 线性文本与「文本节点 → 偏移区间」映射，本模块只做引号配对与区间定位。
 * 配对支持成对的全半角引号（" ' “ ” ‘ ’ 「 」 『 』 « »），嵌套时取包含光标的最短一对。
 */

/** 成对引号表：开引号 → 闭引号。 */
const QUOTE_PAIRS: ReadonlyArray<readonly [string, string]> = [
  ['"', '"'],
  ["'", "'"],
  ['“', '”'],
  ['‘', '’'],
  ['「', '」'],
  ['『', '』'],
  ['«', '»']
]

/** 一个文本节点折进线性文本后占的偏移区间。 */
export interface TextPart {
  node: Text
  /** 在线性文本里的起点偏移。 */
  start: number
  /** 在线性文本里的终点偏移（不含）。 */
  end: number
}

/**
 * 把一个块级元素的全部文字折成线性文本：<br> 折成换行，其余元素只下钻不产出字符。
 * 返回线性文本与各文本节点的偏移区间表——引号定位在线性文本上做，
 * 命中后再映射回具体文本节点，选区才能跨越行内格式节点（加粗、链接…）。
 */
export function flattenBlockText(block: Element): { text: string; parts: TextPart[] } {
  const parts: TextPart[] = []
  let text = ''
  const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT)
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.nodeType === Node.TEXT_NODE) {
      const value = node.nodeValue ?? ''
      parts.push({ node: node as Text, start: text.length, end: text.length + value.length })
      text += value
    } else if ((node as Element).tagName === 'BR') {
      text += '\n'
    }
  }
  return { text, parts }
}

/**
 * 光标（线性偏移）落在同一行的哪一对引号里：返回引号内容区间（不含引号），没落在任何
 * 引号里返回 null。同行有多对引号时取「包含光标且最短」的一对——嵌套引号按最内层理解。
 */
export function quoteRangeAt(text: string, caret: number): { start: number; end: number } | null {
  const lineStart = text.lastIndexOf('\n', Math.max(0, caret - 1)) + 1
  const lineEndAt = text.indexOf('\n', caret)
  const lineEnd = lineEndAt < 0 ? text.length : lineEndAt
  let selected: { start: number; end: number } | null = null
  for (const [open, close] of QUOTE_PAIRS) {
    let from = lineStart
    while (from < lineEnd) {
      const left = text.indexOf(open, from)
      if (left < 0 || left >= caret) break
      const right = text.indexOf(close, left + open.length)
      if (right < 0 || right >= lineEnd) break
      if (caret >= left && caret <= right + close.length) {
        const candidate = { start: left + open.length, end: right }
        if (!selected || candidate.end - candidate.start < selected.end - selected.start) selected = candidate
      }
      from = left + open.length
    }
  }
  return selected && selected.start < selected.end ? selected : null
}

/**
 * 把线性区间映射回文本节点区间（返回起点文本节点/偏移与终点文本节点/偏移）。
 * 空区间或映射不到节点（区间夹在元素边界上）时返回 null。
 */
export function resolveParts(
  parts: TextPart[],
  start: number,
  end: number
): { start: [Text, number]; end: [Text, number] } | null {
  const startHit = parts.find((item) => start >= item.start && start < item.end)
  const endHit = parts.find((item) => end > item.start && end <= item.end)
  if (!startHit || !endHit) return null
  return {
    start: [startHit.node, Math.max(0, Math.min(startHit.node.length, start - startHit.start))],
    end: [endHit.node, Math.max(0, Math.min(endHit.node.length, end - endHit.start))]
  }
}
