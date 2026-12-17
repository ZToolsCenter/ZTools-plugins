/**
 * Markdown 扩展语法 ↔ 节点树的字符串层转换
 *
 * 背景：`==高亮==`、`^上标^`、`~下标~` 都不是 CommonMark/GFM 语法，
 * remark 不认，从文件读进来只是普通文本；而 Plate 的序列化器遇到自己不认识的
 * mark 会把标记丢掉，保存一次就永久降级。
 *
 * 这里不碰 remark，只在两边各做一次转换：
 *   读：文本 ==x== → 节点 { text:'x', highlight:true }
 *   写：先换成 Unicode 私用区占位符（避免序列化器转义），序列化后再换回真实标记
 *
 * 私用区字符 U+E000..U+E005 在 markdown 里不会出现，也不会被转义。
 */

import { KEYS } from 'platejs'
import { flattenAutolinks } from './autolink'

type AnyNode = {
  text?: string
  type?: string
  children?: AnyNode[]
  [k: string]: unknown
}

// 字段名必须和 Plate 插件的 key 一致，否则渲染器认不出这个 mark，只会当普通文本
const F_HL = String(KEYS.highlight)
const F_SUP = String(KEYS.sup)
const F_SUB = String(KEYS.sub)
const F_UL = String(KEYS.underline)

const PH: Record<string, [string, string]> = {
  [F_HL]: ['\uE000', '\uE001'],
  [F_SUP]: ['\uE002', '\uE003'],
  [F_SUB]: ['\uE004', '\uE005'],
  // 下划线在 markdown 里没有语法，Plate 序列化时会抛
  // "Cannot handle unknown node mdxJsxTextElement"，异常被吞掉后整篇笔记就再也不保存了。
  // 用占位符绕过，写成 <u>…</u>（HTML 是合法的 markdown 内联）。
  [F_UL]: ['\uE006', '\uE007'],
}

type MarkKey = string

/** 代码块里的内容原样保留，不能被当成 markdown 解析 */
const RAW_BLOCKS = new Set(['code_block', 'code_line'])

/**
 * `~` 顺序在删除线之后匹配：`~~x~~` 是删除线（GFM），只有单个 `~` 才是下标。
 * 用前后断言排掉紧邻的 `~`。
 */
/**
 * 为什么要在字符串层先换占位符，而不是直接拆节点：
 * GitHub 风味的删除线支持单个波浪线 `~x~`，remark-gfm 会把 `H~2~O` 里的 `~2~`
 * 直接解析成 strikethrough。等到节点树阶段再处理就晚了 —— 那时已经没有
 * 「这是下标还是删除线」的信息。所以必须抢在解析之前把它保护起来。
 */
/** [TOC] 的占位符：remark 会把裸 [TOC] 当引用标签转义成 \[TOC\] */
/** <br/> 的占位符（不在 stripPlaceholders 的清理区间内） */
const PH_BR = '\uE009'
const PH_TOC = '\uE00A'
/** [[双链]] 的左右界 */
const PH_WIKI_O = '\uE00B'
const PH_WIKI_C = '\uE00C'
/**
 * <img ...> 的占位符。
 * 必须抢在 remark 之前把它摘出来：@platejs/markdown 内置 remark-mdx，
 * 碰到不带自闭合斜杠的 HTML 标签会直接抛 "Expected a closing tag"，
 * 结果是整篇笔记打不开（不是丢格式，是打不开）。
 * U+E010/E011 在 placeholderToMd 的清理区间（E000..E007）之外，绕行也安全。
 */
const PH_IMG_O = '\uE010'
const PH_IMG_C = '\uE011'
const PH_IMG_RE = new RegExp(PH_IMG_O + '([^' + PH_IMG_C + ']*)' + PH_IMG_C, 'g')


type HtmlImgInfo = { url: string; alt: string; width?: number; widthPct?: string }

/** 从一段 <img ...> 里取 src / alt / width（width 支持 320 与 50% 两种写法） */
function parseImgTag(tag: string): HtmlImgInfo | null {
  const attr = (name: string): string => {
    const re = new RegExp('\\s' + name + '\\s*=\\s*(?:"([^"]*)"|\'([^\']*)\'|([^\\s>]+))', 'i')
    const m = re.exec(tag)
    if (!m) return ''
    if (m[1] !== undefined) return m[1]
    if (m[2] !== undefined) return m[2]
    return m[3] || ''
  }
  const url = attr('src').trim()
  if (!url) return null
  const out: HtmlImgInfo = { url: url, alt: attr('alt') }
  const w = attr('width').trim()
  if (/^\d+(\.\d+)?$/.test(w)) out.width = Math.round(Number(w))
  else if (/^\d+(\.\d+)?%$/.test(w)) out.widthPct = w
  return out
}
const PH_RULES: Array<{ re: RegExp; field: MarkKey }> = [
  {
    re: new RegExp(PH[F_HL][0] + '([^' + PH[F_HL][1] + ']*)' + PH[F_HL][1], 'g'),
    field: F_HL,
  },
  {
    re: new RegExp(PH[F_SUP][0] + '([^' + PH[F_SUP][1] + ']*)' + PH[F_SUP][1], 'g'),
    field: F_SUP,
  },
  {
    re: new RegExp(PH[F_SUB][0] + '([^' + PH[F_SUB][1] + ']*)' + PH[F_SUB][1], 'g'),
    field: F_SUB,
  },
  {
    re: new RegExp(PH[F_UL][0] + '([^' + PH[F_UL][1] + ']*)' + PH[F_UL][1], 'g'),
    field: F_UL,
  },
]

/** 把一个 leaf 按规则切成若干带 mark 的 leaf */
function splitLeaf(leaf: AnyNode): AnyNode[] {
  let parts: AnyNode[] = [{ ...leaf }]

  for (const { re, field } of PH_RULES) {
    const next: AnyNode[] = []
    for (const p of parts) {
      const txt = typeof p.text === 'string' ? p.text : ''
      if (!txt || p[field]) {
        next.push(p)
        continue
      }
      re.lastIndex = 0
      let last = 0
      let m: RegExpExecArray | null
      let hit = false
      while ((m = re.exec(txt))) {
        hit = true
        if (m.index > last) next.push({ ...p, text: txt.slice(last, m.index) })
        next.push({ ...p, text: m[1], [field]: true })
        last = m.index + m[0].length
      }
      if (!hit) {
        next.push(p)
      } else if (last < txt.length) {
        next.push({ ...p, text: txt.slice(last) })
      }
    }
    parts = next
  }

  return parts.filter((p) => typeof p.text === 'string' && p.text.length > 0)
}

function walkIn(node: AnyNode): AnyNode[] {
  if (typeof node.text === 'string') return splitLeaf(node)
  if (node.type && RAW_BLOCKS.has(node.type)) return [node]
  if (Array.isArray(node.children)) {
    const out: AnyNode[] = []
    for (const c of node.children) {
      for (const n of walkIn(c)) out.push(n)
    }
    return [{ ...node, children: out }]
  }
  return [node]
}

/**
 * 反序列化之前调用：先把扩展语法换成占位符，避免被 remark-gfm 抢先解释
 * （`~x~` 会被当成删除线）。代码块和行内代码里的内容原样跳过。
 */
export function preDeserialize(md: string): string {
  if (!md) return md
  // 按代码块 / 行内代码切分，偶数段是普通文本
  // 保护范围：围栏代码（``` 与 ~~~）、行内代码（含多反引号）、块级公式、行内公式。
  // 之前只挡了 ``` 和单反引号，导致 $x^2$ 里的 ^ 被当成上标吃掉，
  // 公式 tex 被破坏成 x2。
  const segs = String(md).split(
    /(```[\s\S]*?```|~~~[\s\S]*?~~~|\$\$[\s\S]*?\$\$|`+[^`]*`+|\$[^$\n]+\$)/g,
  )
  return segs
    .map((seg, i) => {
      if (i % 2 === 1) return seg
      // 内联 HTML 白名单：转成等价的 markdown / 已有 mark，否则 remark 会把它当纯文本
      // 打印出来，读起来就是一串尖括号。放在扩展语法替换之前，因为 sup/sub 会生成
      // ^ / ~，后面还要再走一次占位符保护。
      // 先把 <img ...> 摘成占位符（见 PH_IMG_O 的说明），后面才轮到内联 HTML 白名单
      let out = seg
        .replace(/<img\b[^>]*>/gi, (m) => PH_IMG_O + encodeURIComponent(m) + PH_IMG_C)
        .replace(/<kbd>([^<]*)<\/kbd>/gi, (_m, x) => '`' + x + '`')
        .replace(/<sup>([^<]*)<\/sup>/gi, (_m, x) => '^' + x + '^')
        .replace(/<sub>([^<]*)<\/sub>/gi, (_m, x) => '~' + x + '~')
        .replace(/<abbr[^>]*>([^<]*)<\/abbr>/gi, '$1')
        .replace(/<mark>([^<]*)<\/mark>/gi, (_m, x) => '==' + x + '==')
        .replace(/<u>([^<]*)<\/u>/gi, (_m, x) => PH[F_UL][0] + x + PH[F_UL][1])
        // @platejs/markdown 内置 remark-mdx，任何 HTML 标签都会被解析成 mdxJsxTextElement，
        // 而序列化器不认识这个节点 → 整篇笔记保存失败。
        // 所以进 remark 之前，把所有内联 HTML 都换成普通字符或占位符。
        // <br/> 换成占位符而不是换行：换成换行会被 markdown 当段落分隔吃掉，
        // 用户笔记里靠 <br/> 撑出来的空行就没了。占位符原样往返，序列化时还原。
        // 独立成行的 <br/> 是一个空行：换成占位符段落，编辑器里渲染成真空行，
        // 光标能进去、退格能删；写回时还原成 <br/>。
        // 统一口径：所有 <br/> 都换成占位符，交给 postDeserialize 拆成行内换行节点。
        // 独立成行的 <br/> 是「一个空行」，行内的 <br/> 是「段内换行」，
        // 两者在编辑器里都是同一个 { type:'br' } 节点，渲染成 <br>。
        .replace(/<br\s*\/?>/gi, PH_BR)
        // [TOC] 和 [[双链]] 不是标准 markdown，remark 会把方括号转义成 \[TOC\]，
        // 保存一次源文件就被污染。进 remark 前换成占位符，出来后原样还原。
        .replace(/\[TOC\]/gi, PH_TOC)
        .replace(/\[\[([^\[\]\n]+)\]\]/g, (_m, x) => PH_WIKI_O + x + PH_WIKI_C)
        .replace(/<mark>([^<]*)<\/mark>/gi, (_m, x) => PH[F_HL][0] + x + PH[F_HL][1])
        .replace(/<sup>([^<]*)<\/sup>/gi, (_m, x) => PH[F_SUP][0] + x + PH[F_SUP][1])
        .replace(/<sub>([^<]*)<\/sub>/gi, (_m, x) => PH[F_SUB][0] + x + PH[F_SUB][1])
        // kbd / small / ins / del 这些没有对应 mark，剥掉标签保留内容
        .replace(/<\/?(kbd|small|big|ins|del|font|span)(\s[^>]*)?>/gi, '')

      const marked = out
        .replace(/==([^=\n]+?)==/g, (_m, x) => PH[F_HL][0] + x + PH[F_HL][1])
        .replace(/\^([^^\n]+?)\^/g, (_m, x) => PH[F_SUP][0] + x + PH[F_SUP][1])
        .replace(/(?<!~)~([^~\n]+?)~(?!~)/g, (_m, x) => PH[F_SUB][0] + x + PH[F_SUB][1])
      // 独立行的 <br/> 已经换成占位符段落，这里不需要再做空行处理
      return marked
    })
    .join('')
}

/**
 * 兜底：把没被规则吃掉的占位符字符从正文里清掉。
 * 占位符是 U+E000..U+E007 的私用区字符，在编辑器里会显示成方块，
 * 漏一个用户就会看到「两个口把文字包起来」。宁可丢掉标记，也不能显示乱码。
 */
function stripPlaceholders(node: AnyNode): AnyNode {
  if (typeof node.text === 'string') {
    const cleaned = node.text.replace(/[\uE000-\uE007]/g, '')
    return cleaned === node.text ? node : { ...node, text: cleaned }
  }
  if (Array.isArray(node.children)) {
    return { ...node, children: node.children.map(stripPlaceholders) }
  }
  return node
}

/**
 * 兜底：把 remark-mdx 残留的 mdxJsx* 节点整棵展开成普通节点。
 * 正常走不到（preDeserialize 已把 HTML 清干净），但只要漏一种写法，
 * 序列化器就会抛 "Cannot handle unknown node mdxJsxTextElement" 让整篇笔记存不了。
 * 这里宁可丢格式，也不能让保存整个失败。
 */
function flattenMdx(nodes: AnyNode[]): AnyNode[] {
  const out: AnyNode[] = []
  for (const n of nodes) {
    if (!n || typeof n !== 'object') continue
    if (String(n.type || '').startsWith('mdx')) {
      const name = String(n.name || '').toLowerCase()
      if (name === 'br') out.push({ text: '\n' })
      else if (Array.isArray(n.children)) out.push(...flattenMdx(n.children))
      continue
    }
    if (Array.isArray(n.children)) out.push({ ...n, children: flattenMdx(n.children) })
    else out.push(n)
  }
  return out
}

/** 反序列化后把语法占位符还原成可见文本，编辑器里要看到 [TOC] / [[名字]] 本身 */
function restoreSyntaxText(n: AnyNode): AnyNode {
  if (typeof n.text === 'string') {
    if (!n.text.includes(PH_TOC) && !n.text.includes(PH_WIKI_O)) return n
    const t = n.text.split(PH_TOC).join('[TOC]').split(PH_WIKI_O).join('[[').split(PH_WIKI_C).join(']]')
    return { ...n, text: t }
  }
  if (Array.isArray(n.children)) return { ...n, children: n.children.map(restoreSyntaxText) }
  return n
}

/** 序列化前把可见的 [TOC] / [[名字]] 换回占位符，避免被 remark 转义 */
function protectSyntaxText(n: AnyNode): AnyNode {
  if (typeof n.text === 'string') {
    if (!/\[TOC\]|\[\[/i.test(n.text)) return n
    const t = n.text
      .replace(/\[TOC\]/gi, PH_TOC)
      .replace(/\[\[([^\[\]\n]+)\]\]/g, (_m, x) => PH_WIKI_O + x + PH_WIKI_C)
    return { ...n, text: t }
  }
  if (Array.isArray(n.children)) return { ...n, children: n.children.map(protectSyntaxText) }
  return n
}

/** 两个 leaf 的 mark 集合是否完全一致（text 之外的字段） */
function sameMarks(a: AnyNode, b: AnyNode): boolean {
  const keysA = Object.keys(a).filter((k) => k !== 'text').sort()
  const keysB = Object.keys(b).filter((k) => k !== 'text').sort()
  if (keysA.join(',') !== keysB.join(',')) return false
  for (const k of keysA) {
    if (k === 'children') continue
    if (a[k] !== b[k]) return false
  }
  return true
}

/**
 * 收尾整理：
 *   1) 合并相邻且 mark 完全相同的 leaf —— 叠加占位符拆出来的碎片会在这里合回去
 *   2) 丢掉空的纯文本叶子（嵌套占位符闭合失败时会留下 text:'' 的残片），
 *      但如果整段都空了要补一个，Slate 不允许 element 的 children 为空
 */
function mergeLeaves(leaves: AnyNode[]): AnyNode[] {
  const out: AnyNode[] = []
  for (const l of leaves) {
    // 防御：element（有 children 没 text）绝不能参与合并
    if (typeof l.text !== 'string') {
      out.push(l)
      continue
    }
    const txt = l.text
    if (txt === '' && Object.keys(l).every((k) => k === 'text')) continue
    const prev = out[out.length - 1]
    if (prev && sameMarks(prev, l)) {
      // 真要合并才新建，避免无谓地换掉对象身份
      out[out.length - 1] = { ...prev, text: String(prev.text || '') + txt }
      continue
    }
    out.push(l)
  }
  if (!out.length) return [{ text: '' }]
  return out
}

/** 反序列化之后调用：把占位符文本拆成带 mark 的 leaf */
/**
 * 只含 <br/> 占位符的段落 → 真空段落。
 *
 * 独立成行的 <br/> 在编辑器里就是一个空行：真空段落是 Slate 原生节点，
 * 光标能落进去、退格能删掉、输入能写字，写完序列化时又会变回 <br/>（walkOut 里处理）。
 */
function normalizeBrParagraphs(nodes: AnyNode[]): AnyNode[] {
  // 把占位符换成真正的行内换行节点：{ type:'br' }（inline void，渲染成 <br>）。
  //
  // 为什么不能再用「空段落」或「文本里的 \n」承载 <br/>：
  //   1. 空段落会被 Plate 的 normalizeNode 当成垃圾清掉——用户按一下回车，
  //      整篇的 <br/> 就没了（这就是之前丢换行、插表格删 <br/> 的根因）；
  //   2. 文本里的 \n 会被 Markdown 当软换行，紧跟链接时还会被并进链接。
  // 行内节点是真实数据，只有用户主动删它才会消失，其它行的编辑碰不到它。
  //
  // 关键：必须逐个文本叶子切片，不能用 join 后重建 —— join 会丢掉叶子上
  // 的 mark（粗体/斜体/高亮/上下标/行内代码），用户打开带格式的笔记就会
  // 看到格式消失，随后任意一次保存就把源文件里的标记永久删掉。
  // 也不能只处理「整段都是纯文本」的段落：段落里有链接/公式/图片时同样
  // 要把 <br/> 变成节点，否则占位符会残留在文本里（看不见、还可能被误删）。
  const splitLeaf = (leaf: AnyNode): AnyNode[] => {
    const txt = typeof leaf.text === 'string' ? leaf.text : ''
    if (txt.indexOf(PH_BR) < 0) return [leaf]
    const parts = txt.split(PH_BR)
    const out: AnyNode[] = []
    parts.forEach((p, i) => {
      if (p) out.push({ ...leaf, text: p })
      if (i < parts.length - 1) out.push({ type: 'br', children: [{ text: '' }] })
    })
    return out
  }
  const walk = (list: AnyNode[]): AnyNode[] =>
    list.flatMap((n) => {
      if (!n || typeof n !== 'object') return [n]
      if (typeof n.text === 'string') return splitLeaf(n)
      if (!Array.isArray(n.children)) return [n]
      // 代码块里的内容是源码，不做任何拆解
      if (RAW_BLOCKS.has(String(n.type || ''))) return [n]
      return [{ ...n, children: walk(n.children as AnyNode[]) }]
    })
  return walk(nodes)
}

export function postDeserialize<T>(nodes: T[]): T[] {
  if (!Array.isArray(nodes)) return nodes
  const out: AnyNode[] = []
  for (const n of nodes as unknown as AnyNode[]) {
    for (const x of walkIn(n)) out.push(x)
  }
  const cleaned = flattenMdx(out).map(stripPlaceholders)
  // 每个容器的 children 做一次合并/去空
  const tidy = (n: AnyNode): AnyNode => {
    // Plate 的 markdown 反序列化会把段内换行拆成 { type: 'break' } 节点，
    // 但编辑器没给这个类型注册渲染：界面上不换行、写回时也会丢。
    // 这里还原成文本里的换行（显示靠 pre-wrap，写回由 walkOut 变 <br/>）。
    if (n && n.type === 'break') return { text: '\n' }
    if (typeof n.text === 'string') return n
    if (!Array.isArray(n.children)) return n
    const kids = n.children.map(tidy)
    // 只对「纯文本 children」做合并。element children（code_line、table 的行等）
    // 一旦被 mergeLeaves 当成同 mark 的叶子合并，整块内容会被压成一行。
    const allText = kids.length > 0 && kids.every((k) => typeof k.text === 'string')
    const merged = allText ? mergeLeaves(kids) : kids
    // 一个都没变就返回原对象：Plate 用节点对象当 WeakMap key 缓存语法 token，
    // 无谓地换对象会让代码高亮整个失效
    if (merged.length === kids.length && merged.every((x, i) => x === kids[i])) return n
    return { ...n, children: merged }
  }
  const base = cleaned.map(tidy).map(restoreSyntaxText)
  // 裸 URL 就地降级成纯文本：remark-gfm 会把 www.xxx / https://xxx 解析成链接节点，
  // 编辑器里就变成可点击的超链接（用户写的是纯文本，不该被擅自改样式）。
  // 手写的 [文字](url) 因为文字与地址不同，不受影响。
  const flat = flattenAutolinks(base)
  const expanded = normalizeBrParagraphs(flat)
  // 兜底：任何元素的 children 不能为空（Slate 取值/定位时会崩）。
  // stripPlaceholders、mergeLeaves 都可能把空文本叶子滤掉，留下 children: []。
  const ensureKids = (n: AnyNode): AnyNode => {
    if (!n || typeof n !== 'object' || !Array.isArray(n.children)) return n
    const kids = (n.children as AnyNode[]).map(ensureKids)
    return { ...n, children: kids.length ? kids : [{ text: '' }] }
  }
  // 最后一步：把 <img ...> 占位符还原成真正的图片节点（否则编辑器里会显示一串乱码）
  return restoreHtmlImgs(expanded).map(ensureKids) as unknown as T[]
}

function markLeafToPlaceholder(leaf: AnyNode): AnyNode {
  const rawText = typeof leaf.text === 'string' ? leaf.text : ''
  // Plate 用 U+200B（零宽空格）撑开空段落，直接序列化会把零宽字符写进文件。
  // 视为空文本处理：剥掉 mark，并把 text 清成空串。
  const txt0 = rawText.replace(/\u200b/g, '')
  if (!txt0) {
    // 空文本叶子（回车新建的段落会继承前一段的 mark）也必须剥掉 mark。
    // 不剥的话序列化器会用 mdx 的 <mark> 来表示它，直接抛
    // "Cannot handle unknown node mdxJsxTextElement"，整篇笔记就存不了。
    // 空段落本来就没有内容，mark 不需要保留，也就无需生成占位符。
    const bare = { ...leaf }
    for (const key of Object.keys(PH) as MarkKey[]) {
      if (bare[key]) delete bare[key]
    }
    bare.text = ''
    return bare
  }
  let txt = txt0
  const keep = { ...leaf }
  let dirty = false

  for (const key of Object.keys(PH) as MarkKey[]) {
    if (!leaf[key]) continue
    const [open, close] = PH[key]
    txt = open + txt + close
    delete keep[key]
    dirty = true
  }

  // 段内换行不在这里处理：\n 是 Markdown 的软换行，原样写回（用户没编辑的行不能被改写）。
  // 真正的硬换行由 br 节点承载，walkOut 里已经把它转成 PH_BR → <br/>。
  if (!dirty) return leaf
  keep.text = txt
  return keep
}

/** 这些块容器里的段落是编辑器自动补的，里面的空段落不能写成 <br/>（会破坏结构） */
const BLOCK_CONTAINERS = new Set(['table', 'tr', 'td', 'th', 'li', 'blockquote', 'callout'])


function isParaNode(n: AnyNode): boolean {
  const t = String((n && n.type) || '')
  // Plate 的段落 type 是 'p'，ndb/旧数据里可能写作 'paragraph'
  return t === '' || t === 'p' || t === 'paragraph'
}

function isEmptyPara(n: AnyNode): boolean {
  if (!isParaNode(n) || !Array.isArray(n.children)) return false
  // children 为空数组也算空段落：mergeLeaves 会把空文本叶子滤掉
  if (n.children.length === 0) return true
  return (n.children as AnyNode[]).every(
    (k) => typeof k.text === 'string' && k.text.replace(/\u200b/g, '') === ''
  )
}

function walkOut(node: AnyNode, inBlock = false): AnyNode {
  // 换行节点（行内元素，渲染成 <br>）：写回成 <br/> 占位符。
  // 兜底：如果用户把文字输进了这个节点内部（Slate 的 inline 允许 caret 进去），
  // 文字必须跟在 <br/> 后面一起写出去，否则就是静默丢内容。
  if (node && (node.type === 'break' || node.type === 'br')) {
    const kids = (Array.isArray(node.children) ? node.children : []) as AnyNode[]
    const inner = kids.map((c) => (typeof c.text === 'string' ? c.text : '')).join('')
    return { text: inner ? PH_BR + inner : PH_BR }
  }
  if (typeof node.text === 'string') return markLeafToPlaceholder(node)
  // 必须返回新对象：传进来的是 Plate 的 live 文档（editor.children），
  // 就地改会让编辑器里的高亮/上下标真的变成占位符字符，界面上显示豆腐块。
  if (!Array.isArray(node.children)) return node
  const type = String(node.type || '')
  // 代码块原样返回：里面的空行和换行是内容，变成占位符会写坏源码
  if (RAW_BLOCKS.has(type)) return node
  const nextInBlock = inBlock || BLOCK_CONTAINERS.has(type)
  // 节点自身是空段落（文档顶层的空行走这条）→ 一行 <br/>。
  // 用户在编辑器里按出来的每一个空行都要留住，否则切到源码模式再切回来，
  // 多个空行会被 Markdown 合并成一个（空行本身不表达「空了几行」）。
  if (!inBlock && isParaNode(node) && isEmptyPara(node)) {
    return { ...node, children: [{ text: PH_BR }] }
  }
  const kids = node.children as AnyNode[]
  const out = kids.map((k) => {
    // 用 nextInBlock：blockquote / callout 的 children 直接就是段落，
    // 里面的空段落是编辑器补的噪音，不能写成 <br/>
    if (!nextInBlock && isParaNode(k) && isEmptyPara(k)) {
      return { ...k, children: [{ text: PH_BR }] }
    }
    return walkOut(k, nextInBlock)
  })
  return { ...node, children: out }
}

/** 序列化之前调用：把 mark 换成私用区占位符，序列化器不会动它们 */
export function protectSyntax<T>(nodes: T[]): T[] {
  return (nodes as unknown as AnyNode[]).map((n) => protectSyntaxText(n)) as unknown as T[]
}

export function markToPlaceholder<T>(nodes: T[]): T[] {
  if (!Array.isArray(nodes)) return nodes
  return (nodes as unknown as AnyNode[]).map((n) => walkOut(n)) as unknown as T[]
}

/** 序列化之后调用：把占位符换回真正的 markdown 标记 */
export function placeholderToMd(md: string): string {
  if (!md) return md
  let out = md
  for (const key of Object.keys(PH) as MarkKey[]) {
    const [open, close] = PH[key]
    const re = new RegExp(open + '([^' + close + ']*)' + close, 'g')
    if (key === F_UL) {
      out = out.replace(re, (_m, inner) => '<u>' + inner + '</u>')
      continue
    }
    const left = key === F_HL ? '==' : key === F_SUP ? '^' : '~'
    const right = left
    out = out.replace(re, (_m, inner) => left + inner + right)
  }
  // 兜底：万一有落单的占位符，直接清掉，不留在正文里
  // [TOC] / [[双链]] / <img> 的占位符还原
  // <br/> 占位符还原成 HTML（Obsidian / GitHub 都认）
  out = out.split(PH_BR).join('<br/>')
  out = out.split(PH_TOC).join('[TOC]')
  out = out.split(PH_WIKI_O).join('[[').split(PH_WIKI_C).join(']]')

  // 兜底：整行只有零宽字符时清成空行
  out = out.split('\n').map((l) => (/^[\u200b\s]*\u200b[\u200b\s]*$/.test(l) ? '' : l)).join('\n')

  // 零宽空格一律清掉：表格序列化会往空单元格里塞 U+200B（`| \u200b |`），
  // 只清「整行只有零宽」的规则匹配不到这种带竖线的行，脏字符就写进文件了
  out = out.split('\u200b').join('')

  // remark-stringify 会把行内代码后面的空格转义成 &#x20;（它担心空格连着反引号被误解析），
  // 但行内代码后跟空格本来就是安全的，还原成普通空格，别污染源文件
  out = out.replace(/&#x20;/g, ' ')

  // 末尾再兜一次：mark 占位符（E000-E007）与 <img> 占位符（E010/E011）都不能留在正文里。
  // 图片占位符正常会被 restoreHtmlImgs 消费掉，走到这里说明解析失败，宁可丢掉也不能写进文件。
  return out.replace(/[\uE000-\uE007]/g, '').replace(/[\uE010\uE011]/g, '')
}

/**
 * 把 preDeserialize 摘出来的 <img ...> 占位符还原成图片节点。
 *
 * 为什么不在 deserialize 阶段交给 @platejs/markdown 的 rules：
 * remark-mdx 会把 HTML 解析成 mdxJsxFlowElement，而 Plate 的序列化器不认这个节点，
 * 保存时会整篇失败；而且不带自闭合斜杠的 <img> 在解析阶段就直接抛错。
 * 所以先在字符串层摘掉，节点树成型后再补回来。
 *
 * 图片节点的形状要和 Plate 默认 img 规则产出一致（type=img、caption 存 alt、
 * children 里放一个空 text），否则渲染器和后续序列化都认不出它。
 */
function restoreHtmlImgs(nodes: AnyNode[]): AnyNode[] {
  if (!Array.isArray(nodes)) return nodes

  const toImgNode = (enc: string): AnyNode | null => {
    let tag = ''
    try {
      tag = decodeURIComponent(enc)
    } catch (e) {
      return null
    }
    const info = parseImgTag(tag)
    if (!info) return null
    const node: AnyNode = {
      type: String(KEYS.img),
      url: info.url,
      caption: [{ text: info.alt || '' }],
      children: [{ text: '' }],
    }
    if (info.width) node.width = info.width
    if (info.widthPct) node.widthPct = info.widthPct
    return node
  }

  const splitText = (leaf: AnyNode): AnyNode[] => {
    const txt = typeof leaf.text === 'string' ? leaf.text : ''
    if (!txt || txt.indexOf(PH_IMG_O) < 0) return [leaf]
    const out: AnyNode[] = []
    PH_IMG_RE.lastIndex = 0
    let last = 0
    let m: RegExpExecArray | null
    while ((m = PH_IMG_RE.exec(txt))) {
      if (m.index > last) out.push({ ...leaf, text: txt.slice(last, m.index) })
      const img = toImgNode(m[1])
      // 解析失败就保留原文，宁可显示难看的标签，也不能把内容吃掉
      out.push(img || { ...leaf, text: m[0] })
      last = m.index + m[0].length
    }
    if (last < txt.length) out.push({ ...leaf, text: txt.slice(last) })
    return out.filter((x) => !(typeof x.text === 'string' && x.text === ''))
  }

  const walk = (n: AnyNode): AnyNode[] => {
    if (typeof n.text === 'string') return splitText(n)
    if (!Array.isArray(n.children)) return [n]
    const kids: AnyNode[] = []
    for (const c of n.children) kids.push(...walk(c))
    return [{ ...n, children: kids }]
  }

  const out: AnyNode[] = []
  for (const n of nodes) {
    for (const x of walk(n)) {
      // 整个段落只有一张图 → 直接把段落换成图片节点，别留一个空段落
      if (x.type === String(KEYS.p) && Array.isArray(x.children)) {
        const real = x.children.filter((c) => !(typeof c.text === 'string' && !c.text.trim()))
        if (real.length === 1 && real[0] && real[0].type === String(KEYS.img)) {
          out.push(real[0])
          continue
        }
      }
      out.push(x)
    }
  }
  return out
}
