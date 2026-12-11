/**
 * 富文本正文内核（纯函数，无 Vue / DOM 依赖，Vitest 覆盖）。
 *
 * 存储模型：备忘的富文本正文是一段「规范 HTML」（白名单标签/属性、无格式化空白），存在 Memo.html；
 * Memo.content 始终是它的纯文本投影——列表转 `- ` / `1. `、引用加 `> `、代码块原文、
 * 图片仍是 {img:<slotId>} 标记、行内代码还原反引号。检索、回车粘贴、查重、导入导出等既有链路
 * 只认 content，不需要理解富文本。
 *
 * 处理管线：原始树（parseRichHtml 解析字符串 / richDom.ts 遍历 DOM 产出，标签任意）
 *   → normalizeRich 归一为规范 AST（白名单、结构合法、行内与块级各归其位）
 *   → richToHtml 存储 / richToPlain 纯文本投影 / 渲染层转 VNode 或 DOM。
 *
 * 规范形态约定：
 * - 顶层只有块级：p / h1~h4 / ul / ol / blockquote / pre（代码块）/ table / hr；裸行内内容包成 p；
 * - 段内换行用 <br>；空段落是 <p><br></p>——纯文本投影里「一个可见行 = 一行文本」，
 *   所以没有用到任何富文本格式时，投影与原文逐字节一致（保存时回退为纯文本，老数据零迁移）；
 * - 图片一律行内 <img data-slot>；代码块 <pre class="code-block" data-lang><code>原文</code></pre>；
 * - 行内格式 strong / em / u / s / sub / sup / code / a[href] / span.tc-*（文字色）/ span.hl-*（底色）
 *   / span.sm-secret（敏感标记：列表里遮罩显示，复制输出明文）。
 */

import { parseCodeSpans } from './codespan'
import { splitByImageTokens } from './inlineImage'
import { cleanCodeText, langHintFromClass, normalizeCodeLang } from './codeBlock'

// ---------- 类型 ----------

export type RichTag =
  | 'p'
  | 'h1'
  | 'h2'
  | 'h3'
  | 'h4'
  | 'ul'
  | 'ol'
  | 'blockquote'
  | 'pre'
  | 'table'
  | 'hr'
  | 'thead'
  | 'tbody'
  | 'tr'
  | 'th'
  | 'td'
  | 'li'
  | 'strong'
  | 'em'
  | 'u'
  | 's'
  | 'sub'
  | 'sup'
  | 'code'
  | 'a'
  | 'span'
  | 'img'
  | 'br'

export interface RichText {
  t: 'text'
  v: string
}

export interface RichEl {
  t: 'el'
  tag: RichTag
  attrs?: Record<string, string>
  children: RichNode[]
}

/** 规范 AST 节点。 */
export type RichNode = RichText | RichEl

/** 归一前的原始节点（标签名任意，由字符串解析或 DOM 遍历产出）。 */
export interface RawText {
  t: 'text'
  v: string
}

export interface RawEl {
  t: 'el'
  tag: string
  attrs: Record<string, string>
  children: RawNode[]
}

export type RawNode = RawText | RawEl

export interface NormalizeOptions {
  /** 粘贴的网页 HTML：折叠文本里的空白序列并去掉行首行尾空白（源码里的缩进与换行不是内容）。 */
  collapseWs?: boolean
  /** 粘贴场景：<pre> 内容开头紧随标签的那一个换行按 HTML 惯例丢弃。 */
  paste?: boolean
}

// ---------- 标签集合 ----------

const BLOCK_TAGS = new Set<string>([
  'p',
  'h1',
  'h2',
  'h3',
  'h4',
  'ul',
  'ol',
  'blockquote',
  'pre',
  'table',
  'hr'
])
const INLINE_TAGS = new Set<string>([
  'strong',
  'em',
  'u',
  's',
  'sub',
  'sup',
  'code',
  'a',
  'span',
  'img',
  'br'
])
const VOID_TAGS = new Set<string>(['br', 'hr', 'img'])
/**
 * 容器标签：内部有块级内容时拆壳（子节点在当前上下文继续归一），只有行内内容时它自己就是一段
 * （与浏览器的排版一致：`<strong>a<div>b</div>c</strong>` 渲染成三块）。
 */
const CONTAINER_TAGS = new Set<string>([
  'div',
  'section',
  'article',
  'aside',
  'nav',
  'header',
  'footer',
  'main',
  'figure',
  'details',
  'center',
  'dl',
  'body',
  'html'
])
/** 透明标签：自身不留痕，子节点在所在上下文里继续归一（脱离表格的表格部件）。 */
const TRANSPARENT_TAGS = new Set<string>([
  ...CONTAINER_TAGS,
  'caption',
  'thead',
  'tbody',
  'tfoot',
  'tr',
  'td',
  'th'
])
/** 连同内容整体丢弃（不可编辑/有副作用/非正文）。 */
const DROP_TAGS = new Set<string>([
  'script',
  'style',
  'iframe',
  'object',
  'embed',
  'form',
  'input',
  'textarea',
  'button',
  'select',
  'option',
  'optgroup',
  'svg',
  'math',
  'link',
  'meta',
  'base',
  'noscript',
  'template',
  'video',
  'audio',
  'canvas',
  'source',
  'track',
  'param',
  'head',
  'title',
  'xmp',
  'plaintext',
  'frame',
  'frameset',
  'applet',
  'dialog',
  'map',
  'area',
  'datalist',
  'output',
  'progress',
  'meter',
  'slot'
])
/** 行内标签别名归一。 */
const INLINE_ALIAS: Record<string, string> = { b: 'strong', i: 'em', strike: 's', del: 's', ins: 'u' }
/** 段落级标签（按段落规则归一：段内只留行内内容）。 */
const PARA_TAGS = new Set<string>([
  'p',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'dt',
  'dd',
  'li',
  'figcaption',
  'summary',
  'address',
  'fieldset'
])
/** 解析时用于判断「未闭合同级」的块级标签。 */
const BLOCKISH_TAGS = new Set<string>([
  ...BLOCK_TAGS,
  ...TRANSPARENT_TAGS,
  'li',
  'dt',
  'dd',
  'h5',
  'h6',
  'section',
  'article',
  'figure'
])

/** 文字色类名（span.tc-*），顺序即调色板顺序；颜色值见 styles/rich.css。 */
export const RICH_TEXT_COLORS = [
  'tc-red',
  'tc-orange',
  'tc-green',
  'tc-blue',
  'tc-purple',
  'tc-gray'
] as const
/** 底色高亮类名（span.hl-*）。 */
export const RICH_HIGHLIGHTS = [
  'hl-yellow',
  'hl-green',
  'hl-blue',
  'hl-pink',
  'hl-orange',
  'hl-purple',
  'hl-gray'
] as const
/**
 * 敏感标记类名（span.sm-secret）：正文里任意一段被选中的文字可以标记为敏感，
 * 列表与预览中以遮罩形式展示（不宣称加密），复制/粘贴输出仍是明文。
 * 与文字色/底色一样是行内格式，随规范 HTML 一起存进 Memo.html。
 */
export const SECRET_CLASS = 'sm-secret'
const QUICK_COPY_CLASS = 'sm-quick-copy'
const SPAN_CLASSES = new Set<string>([...RICH_TEXT_COLORS, ...RICH_HIGHLIGHTS, SECRET_CLASS, QUICK_COPY_CLASS])

/** 图片槽 ID（与 core/inlineImage 的标记字符集一致）。 */
const SLOT_RE = /^[A-Za-z0-9_-]{4,64}$/
const SLOT_ATTR_RE = /data-slot="([A-Za-z0-9_-]{4,64})"/g
const IMG_TAG_RE = /<img\b[^>]*>/g

// ---------- 小工具 ----------

const text = (v: string): RichNode => ({ t: 'text', v })
const el = (tag: RichTag, children: RichNode[], attrs?: Record<string, string>): RichEl => ({
  t: 'el',
  tag,
  attrs,
  children
})
const isVoid = (tag: RichTag): boolean => VOID_TAGS.has(tag)
const isInlineTag = (tag: RichTag): boolean => INLINE_TAGS.has(tag)

function sameAttrs(a: Record<string, string> | undefined, b: Record<string, string> | undefined): boolean {
  if (!a || !b) return !a && !b
  const ka = Object.keys(a)
  const kb = Object.keys(b)
  return ka.length === kb.length && ka.every((k) => a[k] === b[k])
}

/** 追加节点：相邻文本合并，相邻同标签同属性的行内元素合并（void 元素不合并——两个 <br> 是两处换行）。 */
function pushMerged(list: RichNode[], node: RichNode): void {
  const last = list[list.length - 1]
  if (last && node.t === 'text' && last.t === 'text') {
    last.v += node.v
    return
  }
  if (
    last &&
    node.t === 'el' &&
    last.t === 'el' &&
    last.tag === node.tag &&
    !isVoid(node.tag) &&
    sameAttrs(last.attrs, node.attrs)
  ) {
    for (const c of node.children) pushMerged(last.children, c)
    return
  }
  list.push(node)
}

function isBlockishRaw(tag: string): boolean {
  return (
    BLOCK_TAGS.has(tag) ||
    TRANSPARENT_TAGS.has(tag) ||
    tag === 'li' ||
    tag === 'dt' ||
    tag === 'dd' ||
    tag === 'h5' ||
    tag === 'h6'
  )
}

function hasBlockDescendant(raw: RawEl): boolean {
  for (const c of raw.children) {
    if (c.t === 'el' && (isBlockishRaw(c.tag) || (!DROP_TAGS.has(c.tag) && hasBlockDescendant(c))))
      return true
  }
  return false
}

/** 文本清洗：剥掉零宽锚点字符；折叠模式下把空白序列压成单个空格。 */
function cleanText(v: string, opts: NormalizeOptions): string {
  const stripped = v.replace(/\u200B/g, '')
  return opts.collapseWs ? stripped.replace(/[ \t\n\r\f]+/g, ' ') : stripped
}

/** 折叠模式：去掉行内序列首尾的空白（块级边界处的空白来自源码排版）。 */
function trimRun(list: RichNode[]): void {
  const first = list[0]
  if (first?.t === 'text') first.v = first.v.replace(/^\s+/, '')
  const last = list[list.length - 1]
  if (last?.t === 'text') last.v = last.v.replace(/\s+$/, '')
  while (list.length > 0 && list[0]!.t === 'text' && list[0]!.v === '') list.shift()
  while (list.length > 0) {
    const edge = list[list.length - 1]!
    if (edge.t !== 'text' || edge.v !== '') break
    list.pop()
  }
}

function isWhitespaceOnly(list: RichNode[]): boolean {
  return list.length > 0 && list.every((n) => n.t === 'text' && n.v.trim() === '')
}

// ---------- 链接与类名 ----------

/**
 * 外部 HTML 里的链接地址白名单：只放行 http(s) / mailto / tel，其余（javascript:、data:、相对路径）返回 null。
 */
export function sanitizeRichUrl(raw: string | undefined): string | null {
  const v = (raw ?? '').trim()
  // 首尾已 trim，中间再出现空白或控制字符（可被用来拼接 javascript: 之类）一律拒绝
  // eslint-disable-next-line no-control-regex -- 这里就是要匹配控制字符本身
  if (!v || /[\s\u0000-\u001f\u007f]/.test(v)) return null
  return /^(https?:\/\/|mailto:|tel:)/i.test(v) ? v : null
}

/** 行内 span 的类名过滤：只保留调色板里的文字色/底色类。 */
function filterSpanClasses(raw: string | undefined): string {
  return (raw ?? '')
    .split(/\s+/)
    .filter((c) => SPAN_CLASSES.has(c))
    .join(' ')
}

/** 图片节点：槽 ID 必须合法，否则丢弃（远程图片、丢失 data-slot 的图都走这里）。 */
function imageNode(raw: RawEl): RichEl | null {
  const slot = raw.attrs['data-slot']
  return slot && SLOT_RE.test(slot) ? el('img', [], { 'data-slot': slot }) : null
}

// ---------- 字符串解析：HTML → 原始树 ----------

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  // 网页源码里的 &nbsp; 多数是排版缩进：统一成普通空格（本插件自己写出的 HTML 从不产生该实体）
  nbsp: ' ',
  ensp: ' ',
  emsp: ' ',
  thinsp: ' ',
  hellip: '…',
  mdash: '—',
  ndash: '–',
  lsquo: '‘',
  rsquo: '’',
  ldquo: '“',
  rdquo: '”',
  copy: '©',
  reg: '®',
  trade: '™',
  middot: '·',
  times: '×',
  laquo: '«',
  raquo: '»',
  zwnj: '\u200c',
  zwj: '\u200d'
}
const ENTITY_RE = /&(?:#x([0-9a-f]+)|#(\d+)|([a-z][a-z0-9]+));/gi

/** 实体解码：命名的常用实体 + 十进制/十六进制数字实体；未知实体原样保留。 */
function decodeEntities(s: string): string {
  if (!s.includes('&')) return s
  return s.replace(
    ENTITY_RE,
    (whole, hex: string | undefined, dec: string | undefined, name: string | undefined) => {
      if (hex) return safeCodePoint(parseInt(hex, 16))
      if (dec) return safeCodePoint(parseInt(dec, 10))
      const mapped = name ? NAMED_ENTITIES[name.toLowerCase()] : undefined
      return mapped ?? whole
    }
  )
}

/** 码点转字符；越界或落在代理区返回替换符。 */
function safeCodePoint(cp: number): string {
  if (!Number.isFinite(cp) || cp <= 0 || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) return '\ufffd'
  try {
    return String.fromCodePoint(cp)
  } catch {
    return '\ufffd'
  }
}

const OPEN_TAG_RE = /<([a-zA-Z][a-zA-Z0-9-]*)/y
const CLOSE_TAG_RE = /<\/([a-zA-Z][a-zA-Z0-9-]*)[^>]*>/y
const ATTR_NAME_RE = /[^\s"'<>/=]+/y
const ATTR_VALUE_RE = /[^\s>]*/y
const WS_CHAR_RE = /\s/
/** 原始文本元素：内容到对应结束标签为止整体当文本（随后被整体丢弃）。 */
const RAW_TEXT_TAGS = new Set([
  'script',
  'style',
  'textarea',
  'title',
  'xmp',
  'iframe',
  'noscript',
  'plaintext'
])
/** 解析器与原始树允许的最大嵌套层数（防深层嵌套撑爆递归）。 */
const MAX_DEPTH = 64
const rawTextCloseRes = new Map<string, RegExp>()

interface ParsedTag {
  tag: string
  attrs: Record<string, string>
  selfClosing: boolean
  end: number
}

/**
 * 从 start（指向 `<`）读一个开标签；读到 `>` 为止。
 * 引号内的 `>` 不算结束；属性名/值按 HTML 惯例解析后统一转小写并解码实体。
 * 标签残缺（没有 `>`、引号未闭合）返回 null，由调用方按不可信内容丢弃。
 */
function readTag(html: string, start: number): ParsedTag | null {
  OPEN_TAG_RE.lastIndex = start
  const m = OPEN_TAG_RE.exec(html)
  if (!m) return null
  const tag = m[1]!.toLowerCase()
  const attrs: Record<string, string> = {}
  let i = OPEN_TAG_RE.lastIndex
  while (i < html.length) {
    const ch = html[i]!
    if (ch === '>') return { tag, attrs, selfClosing: false, end: i + 1 }
    if (ch === '/') {
      if (html[i + 1] === '>') return { tag, attrs, selfClosing: true, end: i + 2 }
      i += 1
      continue
    }
    if (WS_CHAR_RE.test(ch)) {
      i += 1
      continue
    }
    ATTR_NAME_RE.lastIndex = i
    const name = ATTR_NAME_RE.exec(html)
    // 属性名位置出现异常字符（引号等）：跳过一个字符继续，不让解析卡死
    if (!name) {
      i += 1
      continue
    }
    let next = ATTR_NAME_RE.lastIndex
    let value = ''
    let j = next
    while (j < html.length && WS_CHAR_RE.test(html[j]!)) j += 1
    if (html[j] === '=') {
      j += 1
      while (j < html.length && WS_CHAR_RE.test(html[j]!)) j += 1
      const quote = html[j]
      if (quote === '"' || quote === "'") {
        const close = html.indexOf(quote, j + 1)
        if (close === -1) return null
        value = html.slice(j + 1, close)
        next = close + 1
      } else {
        ATTR_VALUE_RE.lastIndex = j
        const vm = ATTR_VALUE_RE.exec(html)
        value = vm ? vm[0] : ''
        next = ATTR_VALUE_RE.lastIndex
      }
    }
    const key = name[0].toLowerCase()
    if (attrs[key] === undefined) attrs[key] = decodeEntities(value)
    i = next
  }
  return null
}

/**
 * 把 HTML 字符串解析成原始树（不做任何白名单与结构归一，那是 normalizeRich 的事）。
 * 容错口径与浏览器解析器对齐到「够用」：注释/doctype 跳过，`<li>`/`<td>`/`<p>` 等可省略结束标签的
 * 元素自动闭合，游离的结束标签忽略，残缺标签整体丢弃，script/style 等原始文本元素内容不解析。
 */
export function parseRichHtml(html: string): RawNode[] {
  const src = String(html ?? '')
  const root: RawEl = { t: 'el', tag: '#root', attrs: {}, children: [] }
  const open: RawEl[] = []
  const top = (): RawEl => open[open.length - 1] ?? root
  let i = 0
  const pushText = (s: string): void => {
    if (s) top().children.push({ t: 'text', v: decodeEntities(s) })
  }
  /** 隐式闭合：把栈里最近的「未闭合同级」（其上只压着行内元素）收掉，循环到没有为止。 */
  const implyEnd = (targets: string[]): void => {
    for (;;) {
      let idx = -1
      for (let k = open.length - 1; k >= 0; k--) {
        const t = open[k]!.tag
        if (targets.includes(t)) {
          idx = k
          break
        }
        // 上面压着块级元素说明不是同级（如嵌套列表里的 li），不再向上找
        if (BLOCKISH_TAGS.has(t)) break
      }
      if (idx === -1) return
      open.length = idx
    }
  }
  while (i < src.length) {
    const lt = src.indexOf('<', i)
    if (lt === -1) {
      pushText(src.slice(i))
      break
    }
    if (lt > i) pushText(src.slice(i, lt))
    const next = src[lt + 1]
    if (next === '/') {
      CLOSE_TAG_RE.lastIndex = lt
      const m = CLOSE_TAG_RE.exec(src)
      if (!m) {
        pushText('<')
        i = lt + 1
        continue
      }
      i = CLOSE_TAG_RE.lastIndex
      // 只闭合最近一层同名元素（连同其上未闭合的元素）；栈里没有则当作游离结束标签忽略
      const name = m[1]!.toLowerCase()
      for (let k = open.length - 1; k >= 0; k--) {
        if (open[k]!.tag === name) {
          open.length = k
          break
        }
      }
      continue
    }
    if (next === '!') {
      if (src.startsWith('<!--', lt)) {
        const end = src.indexOf('-->', lt + 4)
        i = end === -1 ? src.length : end + 3
      } else {
        const end = src.indexOf('>', lt + 2)
        i = end === -1 ? src.length : end + 1
      }
      continue
    }
    if (next === '?') {
      const end = src.indexOf('>', lt + 2)
      i = end === -1 ? src.length : end + 1
      continue
    }
    const parsed = readTag(src, lt)
    if (!parsed) {
      if (next !== undefined && /[a-zA-Z]/.test(next)) {
        // 残缺的开标签：余下内容不可信，整体丢弃
        i = src.length
      } else {
        pushText('<')
        i = lt + 1
      }
      continue
    }
    i = parsed.end
    const { tag, attrs } = parsed
    if (tag === 'li') implyEnd(['li'])
    else if (tag === 'dt' || tag === 'dd') implyEnd(['dt', 'dd'])
    else if (tag === 'td' || tag === 'th') implyEnd(['td', 'th'])
    else if (tag === 'tr') implyEnd(['tr', 'td', 'th'])
    else if (tag === 'thead' || tag === 'tbody' || tag === 'tfoot')
      implyEnd(['thead', 'tbody', 'tfoot', 'tr', 'td', 'th'])
    else if (BLOCKISH_TAGS.has(tag)) implyEnd(['p'])

    const node: RawEl = { t: 'el', tag, attrs, children: [] }
    top().children.push(node)
    if (RAW_TEXT_TAGS.has(tag)) {
      // 原始文本元素：内容到对应结束标签为止，整体作为文本子节点（自闭合的没有内容）
      let re = rawTextCloseRes.get(tag)
      if (!re) {
        re = new RegExp(`</${tag}(?=[\\s/>])`, 'gi')
        rawTextCloseRes.set(tag, re)
      }
      if (!parsed.selfClosing) {
        re.lastIndex = i
        const m = re.exec(src)
        const end = m ? m.index : src.length
        if (end > i) node.children.push({ t: 'text', v: src.slice(i, end) })
        if (!m) break
        const gt = src.indexOf('>', m.index)
        i = gt === -1 ? src.length : gt + 1
      }
      continue
    }
    // void 元素、显式自闭合、超深嵌套的元素都不再入栈（后者让原始树深度封顶）
    if (!parsed.selfClosing && !VOID_TAGS.has(tag) && open.length < MAX_DEPTH) {
      open.push(node)
    }
  }
  return root.children
}

// ---------- 归一：原始树 → 规范 AST ----------

/** 行内元素的外壳（只有标签与属性，children 待填）；应拆壳的返回 null。 */
function inlineShell(raw: RawEl): RichEl | null {
  const tag = INLINE_ALIAS[raw.tag] ?? raw.tag
  switch (tag) {
    case 'strong':
    case 'em':
    case 'u':
    case 's':
    case 'sub':
    case 'sup':
    case 'code':
      return el(tag as RichTag, [])
    case 'span': {
      const cls = filterSpanClasses(raw.attrs.class)
      return cls ? el('span', [], { class: cls }) : null
    }
    case 'a': {
      const href = sanitizeRichUrl(raw.attrs.href)
      return href ? el('a', [], { href }) : null
    }
    default:
      return null
  }
}

/** 把行内节点按包装栈从内到外包起来（应拆壳的包装层直接跳过）。 */
function wrap(node: RichNode, wrappers: RawEl[]): RichNode {
  let out = node
  for (let i = wrappers.length - 1; i >= 0; i--) {
    const shell = inlineShell(wrappers[i]!)
    if (!shell) continue
    shell.children = [out]
    out = shell
  }
  return out
}

/** 行内代码正文：取文本内容，换行与 <br> 折成空格（行内代码不跨行）。 */
function inlineCodeText(raw: RawEl): string {
  const walk = (nodes: RawNode[]): string =>
    nodes
      .map((n) =>
        n.t === 'text' ? n.v : n.tag === 'br' ? ' ' : DROP_TAGS.has(n.tag) ? '' : walk(n.children)
      )
      .join('')
  return walk(raw.children)
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\u200B/g, '')
}

/** 归一一个不含块级后代的行内元素；返回 0~n 个规范行内节点（拆壳时为其子节点）。 */
function normalizeInline(raw: RawEl, opts: NormalizeOptions): RichNode[] {
  if (raw.tag === 'code') {
    const t = inlineCodeText(raw)
    return t ? [el('code', [text(t)])] : []
  }
  const shell = inlineShell(raw)
  const kids = normalizeInlineList(raw.children, opts)
  if (!shell) return kids
  // 空敏感壳是编辑器的输入落点，必须保留才能先插入标记再输入内容。
  if (kids.length === 0 && !isSecretNode(shell)) return []
  shell.children = kids
  return [shell]
}

function normalizeInlineList(nodes: RawNode[], opts: NormalizeOptions): RichNode[] {
  const out: RichNode[] = []
  visitInline(
    nodes,
    [],
    opts,
    (n) => pushMerged(out, n),
    (block) => {
      // 行内上下文里混进块级（防御）：其段落内容按行内并入
      for (const n of normalizeBlock(block, opts)) {
        if (n.tag === 'p') for (const c of n.children) pushMerged(out, c)
      }
    }
  )
  return out
}

/**
 * 遍历一段内容里的行内节点交给 add；遇到块级节点交给 onBlock；透明容器就地展开。
 * 行内元素内部若含块级后代（如 `<a><div>…`），该元素转为「包装层」——块级内容照常上浮，
 * 其中的行内文本仍被它包住。
 */
function visitInline(
  raw: RawNode[],
  wrappers: RawEl[],
  opts: NormalizeOptions,
  add: (node: RichNode) => void,
  onBlock: (block: RawEl, wrappers: RawEl[]) => void
): void {
  for (const n of raw) {
    if (n.t === 'text') {
      const v = cleanText(n.v, opts)
      if (v) add(wrap(text(v), wrappers))
      continue
    }
    const tag = n.tag
    if (DROP_TAGS.has(tag)) continue
    if (tag === 'br') {
      add(wrap(el('br', []), wrappers))
      continue
    }
    if (tag === 'img') {
      const img = imageNode(n)
      if (img) add(wrap(img, wrappers))
      continue
    }
    // 编辑器部件形态的代码块（div.code-block，外壳里带工具栏与副本按钮）：按代码块处理，只取代码正文
    if (tag === 'div' && hasClass(n, 'code-block')) {
      onBlock({ ...n, tag: 'pre' }, [])
      continue
    }
    if (isBlockishRaw(tag)) {
      // 容器标签：内部有块级内容时拆壳，否则它自己就是一段（见 CONTAINER_TAGS），
      // 段内文本仍受外层行内元素包裹（`<strong>a<div>b</div>c</strong>` 的 b 保持加粗）
      if (CONTAINER_TAGS.has(tag)) {
        if (hasBlockDescendant(n)) visitInline(n.children, wrappers, opts, add, onBlock)
        else onBlock({ ...n, tag: 'p' }, wrappers)
        continue
      }
      // 真正的块级元素会把包着它的行内元素截开（与浏览器一致），不继承包装层
      if (TRANSPARENT_TAGS.has(tag)) visitInline(n.children, wrappers, opts, add, onBlock)
      else onBlock(n, [])
      continue
    }
    if (hasBlockDescendant(n)) visitInline(n.children, [...wrappers, n], opts, add, onBlock)
    else for (const node of normalizeInline(n, opts)) add(node)
  }
}

/** 流式上下文（顶层 / 引用 / 单元格）：行内内容聚成段落，块级原样归一。 */
function flow(raw: RawNode[], wrappers: RawEl[], opts: NormalizeOptions): RichEl[] {
  const out: RichEl[] = []
  let run: RichNode[] = []
  const flush = (): void => {
    if (opts.collapseWs) trimRun(run)
    // 块级之间残留的纯空白文本（源码排版）不成段
    if (run.length > 0 && !isWhitespaceOnly(run)) out.push(el('p', run))
    run = []
  }
  visitInline(
    raw,
    wrappers,
    opts,
    (n) => pushMerged(run, n),
    (block, wrap) => {
      flush()
      out.push(...normalizeBlock(block, opts, wrap))
    }
  )
  flush()
  return out
}

/**
 * 段落（p / 标题）：段内只留行内内容；混入的块级把段落从中间截开、块级上浮。
 * wrappers 是外层行内元素（仅容器标签转成的段落会带，见 visitInline），包住段内每个行内节点。
 */
function para(
  tag: 'p' | 'h1' | 'h2' | 'h3' | 'h4',
  raw: RawEl,
  opts: NormalizeOptions,
  wrappers: RawEl[] = []
): RichEl[] {
  const out: RichEl[] = []
  let cur: RichNode[] = []
  const close = (): void => {
    if (opts.collapseWs) trimRun(cur)
    if (cur.length > 0) out.push(el(tag, cur))
    cur = []
  }
  visitInline(
    raw.children,
    wrappers,
    opts,
    (n) => pushMerged(cur, n),
    (block) => {
      close()
      out.push(...normalizeBlock(block, opts))
    }
  )
  close()
  return out
}

/** 列表项 / 表格单元格的内容：首段的行内内容直接作为条目内容，其余块级跟在后面。 */
function innerContent(raw: RawEl, opts: NormalizeOptions): RichNode[] {
  const blocks = flow(raw.children, [], opts)
  const first = blocks[0]
  if (first && first.tag === 'p') return [...first.children, ...blocks.slice(1)]
  return blocks
}

function list(raw: RawEl, opts: NormalizeOptions): RichEl[] {
  const tag: RichTag = raw.tag === 'ol' ? 'ol' : 'ul'
  const start = tag === 'ol' ? parseInt(raw.attrs.start ?? '', 10) : 1
  const attrs =
    tag === 'ol' && Number.isFinite(start) && start !== 1 ? { start: String(Math.trunc(start)) } : undefined
  const out: RichEl[] = []
  let cur: RichEl | null = null
  let run: RichNode[] = []
  const openList = (): void => {
    if (!cur) {
      cur = el(tag, [], attrs)
      out.push(cur)
    }
  }
  const flushRun = (): void => {
    if (run.length > 0 && !isWhitespaceOnly(run)) {
      openList()
      cur!.children.push(el('li', run))
    }
    run = []
  }
  visitInline(
    raw.children,
    [],
    opts,
    (n) => pushMerged(run, n),
    (block) => {
      flushRun()
      openList()
      // 直接挂在列表下的块级（列表项、漏包的子列表、段落）都包成列表项；段落的首段直接作为条目内容
      const item =
        block.tag === 'li' || PARA_TAGS.has(block.tag)
          ? innerContent(block, opts)
          : normalizeBlock(block, opts)
      cur!.children.push(el('li', item))
    }
  )
  flushRun()
  return out
}

/** pre 的原始正文：文本原样、<br> 记换行；浏览器编辑可能在 pre 里塞 div/p 行，按行拼接。 */
function rawTextOf(n: RawNode): string {
  if (n.t === 'text') return n.v
  if (n.tag === 'br') return '\n'
  if (DROP_TAGS.has(n.tag)) return ''
  if (n.tag === 'div' || n.tag === 'p') return `\n${n.children.map(rawTextOf).join('')}\n`
  return n.children.map(rawTextOf).join('')
}

/** class 属性里是否含该类名。 */
function hasClass(raw: RawEl, name: string): boolean {
  return (raw.attrs.class ?? '').split(/\s+/).includes(name)
}

/** pre 内部是否夹着块级内容（编辑器部件的工具栏，或浏览器编辑时塞进来的 div 行）。 */
function hasBlockInside(raw: RawEl): boolean {
  return raw.children.some(
    (c) =>
      c.t === 'el' &&
      (c.tag === 'div' || c.tag === 'p' || c.tag === 'pre' || (!DROP_TAGS.has(c.tag) && hasBlockInside(c)))
  )
}

/** 代码块正文所在的元素：部件形态时是最里层的 code（没有 code 则是内层 pre），否则就是 pre 本身。 */
function codeBodyOf(raw: RawEl): RawEl {
  let found: RawEl | null = null
  const walk = (nodes: RawNode[]): void => {
    for (const c of nodes) {
      if (c.t !== 'el' || DROP_TAGS.has(c.tag)) continue
      if (c.tag === 'code') {
        found = c
        return
      }
      if (c.tag === 'pre') found = c
      else walk(c.children)
    }
  }
  walk(raw.children)
  return found ?? raw
}

function codeBlockEl(lang: string | undefined, code: string): RichEl {
  return el('pre', code ? [el('code', [text(code)])] : [], {
    class: 'code-block',
    'data-lang': normalizeCodeLang(lang)
  })
}

function codeBlock(raw: RawEl, opts: NormalizeOptions): RichEl[] {
  let code = rawTextOf(hasBlockInside(raw) ? codeBodyOf(raw) : raw)
  if (opts.paste) code = code.replace(/^\n/, '')
  // 语言：data-lang 优先；其次 pre / 内层 code 上的 language-xxx 类（网页与 Markdown 渲染出的代码块都这么标）
  const inner = raw.children.find((c): c is RawEl => c.t === 'el' && c.tag === 'code')
  const lang =
    raw.attrs['data-lang'] ??
    langHintFromClass(raw.attrs.class) ??
    (inner ? langHintFromClass(inner.attrs.class) : undefined)
  return [codeBlockEl(lang, cleanCodeText(code))]
}

/** 表格属性白名单：跨列/跨行数（2~50 才写，1 是默认值不写）。 */
function spanAttr(v: string | undefined): string | undefined {
  const n = parseInt(v ?? '', 10)
  return Number.isFinite(n) && n >= 2 && n <= 50 ? String(n) : undefined
}

function table(raw: RawEl, opts: NormalizeOptions): RichEl[] {
  const head: RawEl[] = []
  const body: RawEl[] = []
  const rowsOf = (nodes: RawNode[]): RawEl[] => {
    const rows: RawEl[] = []
    for (const n of nodes) {
      if (n.t !== 'el') continue
      if (n.tag === 'tr') rows.push(n)
      else if (TRANSPARENT_TAGS.has(n.tag)) rows.push(...rowsOf(n.children))
    }
    return rows
  }
  for (const n of raw.children) {
    if (n.t !== 'el') continue
    if (n.tag === 'tr') body.push(n)
    else if (n.tag === 'thead') head.push(...rowsOf(n.children))
    else if (n.tag === 'tbody' || n.tag === 'tfoot') body.push(...rowsOf(n.children))
    else if (TRANSPARENT_TAGS.has(n.tag)) body.push(...rowsOf(n.children))
  }
  const rowEl = (tr: RawEl): RichEl =>
    el(
      'tr',
      tr.children.flatMap((c): RichEl[] => {
        if (c.t !== 'el' || (c.tag !== 'td' && c.tag !== 'th')) return []
        const attrs: Record<string, string> = {}
        const colspan = spanAttr(c.attrs.colspan)
        const rowspan = spanAttr(c.attrs.rowspan)
        if (colspan) attrs.colspan = colspan
        if (rowspan) attrs.rowspan = rowspan
        // 空单元格照常保留（否则行会缺列）；编辑器为了能落光标会在空单元格里放一个 <br>，归一时去掉
        //（空单元格的规范形态是没有子节点）
        const kids = innerContent(c, opts)
        if (kids.length === 1 && kids[0]!.t === 'el' && kids[0]!.tag === 'br') kids.length = 0
        return [el(c.tag === 'th' ? 'th' : 'td', kids, Object.keys(attrs).length > 0 ? attrs : undefined)]
      })
    )
  const headRows = head.map(rowEl).filter((r) => r.children.length > 0)
  const bodyRows = body.map(rowEl).filter((r) => r.children.length > 0)
  if (headRows.length === 0 && bodyRows.length === 0) return []
  return [
    el('table', [
      ...(headRows.length > 0 ? [el('thead', headRows)] : []),
      ...(bodyRows.length > 0 ? [el('tbody', bodyRows)] : [])
    ])
  ]
}

/**
 * 归一个块级元素（透明容器已在调用处展开，不会到这里）。
 * wrappers 仅对容器标签转成的段落有意义（段内文本的外层行内包装），其余块级忽略。
 */
function normalizeBlock(raw: RawEl, opts: NormalizeOptions, wrappers: RawEl[] = []): RichEl[] {
  const tag = raw.tag
  if (tag === 'ul' || tag === 'ol') return list(raw, opts)
  if (tag === 'blockquote') {
    const blocks = flow(raw.children, [], opts)
    return blocks.length > 0 ? [el('blockquote', blocks)] : []
  }
  if (tag === 'pre') return codeBlock(raw, opts)
  if (tag === 'table') return table(raw, opts)
  if (tag === 'hr') return [el('hr', [])]
  if (tag === 'li') {
    const kids = innerContent(raw, opts)
    return kids.length > 0 ? [el('p', kids)] : []
  }
  if (PARA_TAGS.has(tag)) {
    const mapped = tag === 'dt' || tag === 'dd' ? 'p' : tag === 'h5' || tag === 'h6' ? 'h4' : tag
    return para(mapped as 'p' | 'h1' | 'h2' | 'h3' | 'h4', raw, opts, wrappers)
  }
  // 兜底：其余块级当透明容器
  return flow(raw.children, [], opts)
}

/** 把原始树归一为规范 AST（顶层只含块级）。 */
export function normalizeRich(root: RawNode[], opts: NormalizeOptions = {}): RichNode[] {
  return flow(root, [], opts)
}

/** 解析存储/导入的 HTML 并归一为规范 AST（字符串解析入口）。 */
export function parseRich(html: string): RichNode[] {
  return normalizeRich(parseRichHtml(html))
}

// ---------- 输出：规范 HTML ----------

export function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

function escapeAttr(s: string): string {
  return escapeHtml(s).replace(/"/g, '&quot;')
}

/** 规范 AST → 紧凑 HTML（标签间无格式化空白；文本与属性值转义）。 */
export function richToHtml(nodes: RichNode[]): string {
  let out = ''
  const walk = (list: RichNode[]): void => {
    for (const n of list) {
      if (n.t === 'text') {
        out += escapeHtml(n.v)
        continue
      }
      if (n.tag === 'br') {
        out += '<br>'
        continue
      }
      if (n.tag === 'hr') {
        out += '<hr>'
        continue
      }
      if (n.tag === 'img') {
        out += `<img data-slot="${escapeAttr(n.attrs?.['data-slot'] ?? '')}">`
        continue
      }
      out += `<${n.tag}`
      if (n.attrs) for (const [k, v] of Object.entries(n.attrs)) out += ` ${k}="${escapeAttr(v)}"`
      out += '>'
      walk(n.children)
      out += `</${n.tag}>`
    }
  }
  walk(nodes)
  return out
}

// ---------- 输出：纯文本投影 ----------

/** 行内代码还原为反引号标记：内容里有反引号时用更长的反引号串包裹（Markdown 行内代码规则）。 */
function wrapCode(code: string): string {
  let run = 0
  let max = 0
  for (const ch of code) {
    run = ch === '`' ? run + 1 : 0
    if (run > max) max = run
  }
  const ticks = '`'.repeat(Math.max(1, max + 1))
  const pad = code.startsWith('`') || code.endsWith('`') ? ' ' : ''
  return `${ticks}${pad}${code}${pad}${ticks}`
}

function codeText(n: RichEl): string {
  const walk = (list: RichNode[]): string =>
    list.map((c) => (c.t === 'text' ? c.v : c.tag === 'br' ? '\n' : walk(c.children))).join('')
  return walk(n.children)
}

/** 链接的文字：显示文字与地址相同（或没有显示文字）时只留一份，否则「文字 (地址)」。 */
function linkText(n: RichEl): string {
  const href = n.attrs?.href ?? ''
  const label = codeText(n).replace(/\n/g, ' ').trim()
  if (!label || label === href) return href || label
  return `${label} (${href})`
}

/** 行内节点 → 行列表（首个元素承接上文；<br> 另起一行）。 */
function inlineLines(nodes: RichNode[]): string[] {
  const lines: string[] = ['']
  for (const n of nodes) {
    const last = lines.length - 1
    if (n.t === 'text') {
      lines[last] += n.v
      continue
    }
    switch (n.tag) {
      case 'br':
        // 独占一个块的 <br> 是空段落占位，不另起一行（<p><br></p> 投影为一个空行）
        if (nodes.length === 1) break
        lines.push('')
        continue
      case 'img':
        lines[last] += `{img:${n.attrs?.['data-slot'] ?? ''}}`
        continue
      case 'a':
        lines[last] += linkText(n)
        continue
      case 'code':
        lines[last] += wrapCode(codeText(n))
        continue
      default: {
        const inner = inlineLines(n.children)
        lines[last] += inner[0] ?? ''
        for (let i = 1; i < inner.length; i++) lines.push(inner[i]!)
      }
    }
  }
  return lines
}

function blockLines(block: RichEl, indent: string): string[] {
  switch (block.tag) {
    case 'blockquote':
      return flowLines(block.children, '').map((l) => `${indent}> ${l}`)
    case 'ul':
    case 'ol': {
      const start = parseInt(block.attrs?.start ?? '1', 10)
      const base = Number.isFinite(start) ? start : 1
      return (block.children as RichEl[]).flatMap((item, i) => {
        const marker = block.tag === 'ul' ? '- ' : `${i + base}. `
        const ls = flowLines(item.children, `${indent}${' '.repeat(marker.length)}`)
        return ls.map((l, j) => (j === 0 ? `${indent}${marker}${l}` : l))
      })
    }
    case 'pre':
      return codeText(block)
        .split('\n')
        .map((l) => indent + l)
    case 'table':
      return (block.children as RichEl[]).flatMap((section) =>
        (section.children as RichEl[]).map((row) =>
          (row.children as RichEl[]).map((cell) => flowLines(cell.children, '').join(' ')).join('\t')
        )
      )
    case 'hr':
      return [`${indent}---`]
    case 'p':
    case 'h1':
    case 'h2':
    case 'h3':
    case 'h4':
    default:
      return inlineLines(block.children).map((l, i) => (i === 0 ? indent + l : l))
  }
}

/** 块级序列 → 行列表：连续行内内容聚成一段，块级各自行。 */
function flowLines(nodes: RichNode[], indent: string): string[] {
  const lines: string[] = []
  let run: RichNode[] = []
  const flush = (): void => {
    if (run.length > 0) lines.push(...inlineLines(run))
    run = []
  }
  for (const n of nodes) {
    if (n.t === 'text' || isInlineTag(n.tag)) run.push(n)
    else {
      flush()
      lines.push(...blockLines(n, indent))
    }
  }
  flush()
  return lines
}

/**
 * 规范 AST → 纯文本投影（Memo.content）：一个可见行对应一行文本。
 * 段落/标题取行内文本；无序列表 `- `、有序列表 `1. `（嵌套按标记宽度缩进）；引用 `> `；
 * 代码块原文；表格单元格以 Tab 分隔；分割线 `---`；图片 `{img:槽ID}`；行内代码还原反引号。
 */
export function richToPlain(nodes: RichNode[]): string {
  return flowLines(nodes, '').join('\n')
}

// ---------- 判定与转换 ----------

const RICH_ONLY_TAGS = new Set<string>([
  'h1',
  'h2',
  'h3',
  'h4',
  'ul',
  'ol',
  'blockquote',
  'pre',
  'table',
  'hr',
  'strong',
  'em',
  'u',
  's',
  'sub',
  'sup',
  'a',
  'span'
])

/**
 * 是否用到了富文本专属格式（决定保存为 html 还是回退纯文本）。
 * 段落、换行、图片，以及能无损还原成反引号标记的行内代码，都能无损还原成纯文本，不算格式化。
 */
export function isRichFormatted(nodes: RichNode[]): boolean {
  for (const n of nodes) {
    if (n.t === 'text') continue
    if (n.tag === 'code') {
      // 能原样还原成反引号标记的行内代码不算格式化（内容含换行、或反引号串长到无法包裹的才算）
      const t = codeText(n)
      if (t.includes('\n')) return true
      const round = parseCodeSpans(wrapCode(t))
      if (!(round.length === 1 && round[0]!.code && round[0]!.text === t)) return true
      continue
    }
    if (RICH_ONLY_TAGS.has(n.tag)) return true
    if (isRichFormatted(n.children)) return true
  }
  return false
}

/**
 * 纯文本正文 → 规范 AST（编辑旧备忘时载入富文本编辑器）：
 * 一行一个段落（空行为 <p><br></p>），反引号代码片还原为行内代码，图片标记还原为行内图片。
 * 与 richToPlain 互逆（换行统一为 \n）。
 */
export function plainToRich(content: string): RichNode[] {
  const source = String(content ?? '').replace(/\r\n?/g, '\n')
  // 空内容没有行（split 会得到一个空串）
  if (source.length === 0) return []
  return source.split('\n').map((line) => {
    const children: RichNode[] = []
    for (const seg of splitByImageTokens(line)) {
      if (seg.type === 'image') {
        children.push(el('img', [], { 'data-slot': seg.id }))
        continue
      }
      for (const cs of parseCodeSpans(seg.text)) {
        if (cs.code) {
          if (cs.text) children.push(el('code', [text(cs.text)]))
        } else if (cs.text) children.push(text(cs.text))
      }
    }
    return el('p', children.length > 0 ? children : [el('br', [])])
  })
}

// ---------- 敏感标记（span.sm-secret） ----------

/** 遮罩占位文字：摘要投影与遮罩片段里代替敏感原文。 */
export const SECRET_MASK = '••••••'

/** 节点是否是敏感标记（span.sm-secret）。 */
export function isSecretNode(n: RichNode): boolean {
  if (n.t !== 'el' || n.tag !== 'span') return false
  return (n.attrs?.class ?? '').split(/\s+/).includes(SECRET_CLASS)
}

/** 节点序列里是否含敏感标记（递归）。 */
export function hasSecretNode(nodes: RichNode[]): boolean {
  return nodes.some((n) => isSecretNode(n) || (n.t === 'el' && hasSecretNode(n.children)))
}

/** 规范 HTML 里是否含敏感标记（字符串粗判：列表据此决定是否走遮罩投影、菜单是否给显隐入口）。 */
export function hasSecretMark(html: string | undefined): boolean {
  return !!html && html.includes(SECRET_CLASS)
}

/**
 * 敏感标记内的文字换成遮罩占位（摘要投影用）：结构与其余格式不变，只把被标记的文字替换掉，
 * 用于「纯文本预览里也不能出现明文」的场景（列表摘要、标题回退、导出预览）。
 */
export function maskSecrets(nodes: RichNode[], mask: string = SECRET_MASK): RichNode[] {
  return nodes.map((n) => {
    if (isSecretNode(n)) return el('span', [text(mask)], (n as RichEl).attrs)
    if (n.t === 'text' || n.tag === 'br' || n.tag === 'img' || n.tag === 'hr') return n
    return el(n.tag, maskSecrets(n.children, mask), n.attrs)
  })
}

/**
 * 把每个文本节点包进敏感标记（旧「整条敏感」数据迁移用）。
 * 代码块与行内代码不参与：标记在那两处存不住（归一时代码正文按纯文本取），
 * 与其留下会在下次保存时悄悄消失的标记，不如保持原样。
 */
export function secretizeText(nodes: RichNode[]): RichNode[] {
  return nodes.map((n) => {
    if (n.t === 'text') return n.v.trim() ? el('span', [n], { class: SECRET_CLASS }) : n
    if (n.tag === 'br' || n.tag === 'img' || n.tag === 'hr' || n.tag === 'pre' || n.tag === 'code') return n
    if (isSecretNode(n)) return n
    return el(n.tag, secretizeText(n.children), n.attrs)
  })
}

/** 片段哨兵：控制字符不会出现在正文里，用来在投影结果里标出敏感片段的边界。 */
const PIECE_OPEN = '\u0001'
const PIECE_CLOSE = '\u0002'

/** 展示层文字片段：普通文字与敏感片段交替出现（摘要里两者的渲染方式不同）。 */
export interface PlainPiece {
  text: string
  /** 该片段来自敏感标记（渲染为遮罩片段 / 可复制项，而不是普通文字）。 */
  secret: boolean
}

/**
 * 规范 AST → 文字片段序列：换行与块前缀与 richToPlain 完全一致（同一套投影），
 * 只是把敏感标记里的文字单独切成 secret 片段——列表摘要据此在普通文字之间插入遮罩片段。
 */
export function richToPieces(nodes: RichNode[]): PlainPiece[] {
  const plain = richToPlain(markPieceSentinels(nodes))
  const out: PlainPiece[] = []
  let rest = plain
  for (;;) {
    const open = rest.indexOf(PIECE_OPEN)
    if (open === -1) {
      if (rest) out.push({ text: rest, secret: false })
      return mergeSecretPieces(out)
    }
    if (open > 0) out.push({ text: rest.slice(0, open), secret: false })
    const close = rest.indexOf(PIECE_CLOSE, open + 1)
    const end = close === -1 ? rest.length : close
    out.push({ text: rest.slice(open + 1, end), secret: true })
    if (close === -1) return mergeSecretPieces(out)
    rest = rest.slice(close + 1)
  }
}

/**
 * 合并「只被换行 / 空白隔开」的相邻敏感片段：跨段落标记出来的多行内容在摘要里应显示成一个遮罩，
 * 而不是每行一个；片段文字里保留原来的换行，复制出来仍是多行原文。
 * 中间夹着列表符号（`- `）这类块前缀时不合并——合并会把列表结构一起藏掉。
 */
function mergeSecretPieces(pieces: PlainPiece[]): PlainPiece[] {
  const out: PlainPiece[] = []
  for (const piece of pieces) {
    const prev = out[out.length - 1]
    if (piece.secret) {
      if (prev?.secret) {
        prev.text += piece.text
        continue
      }
      const gap = out[out.length - 2]
      if (prev && gap?.secret && /^[\s\u200B]*$/.test(prev.text)) {
        gap.text += prev.text + piece.text
        out.pop()
        continue
      }
    }
    out.push({ ...piece })
  }
  return out
}

/** richToPieces 的节点递归：把敏感标记换成带哨兵的文本节点，其余结构原样保留。 */
function markPieceSentinels(nodes: RichNode[]): RichNode[] {
  return nodes.map((n) => {
    if (n.t === 'text') return n
    if (isSecretNode(n)) {
      const inner = inlineLines((n as RichEl).children).join('\n')
      return text(`${PIECE_OPEN}${inner}${PIECE_CLOSE}`)
    }
    if (n.tag === 'br' || n.tag === 'img' || n.tag === 'hr') return n
    return el(n.tag, markPieceSentinels(n.children), n.attrs)
  })
}

// ---------- 展示层变换 ----------

function findBr(list: RichNode[]): number {
  return list.findIndex((n) => n.t === 'el' && n.tag === 'br')
}

/**
 * 丢掉第一行（供调用方按需跳过首行；列表展示正文时不再调用）。
 * 段落/标题丢到第一个换行为止（没有换行则整块去掉）；引用/列表/代码块丢各自的第一行；分割线去掉；表格不拆行。
 */
export function dropFirstLine(nodes: RichNode[]): RichNode[] {
  if (nodes.length === 0) return nodes
  const [first, ...rest] = nodes as RichEl[]
  const dropInline = (list: RichNode[]): RichNode[] | null => {
    const idx = findBr(list)
    return idx === -1 ? null : list.slice(idx + 1)
  }
  switch (first.tag) {
    case 'p':
    case 'h1':
    case 'h2':
    case 'h3':
    case 'h4': {
      const tail = dropInline(first.children)
      return tail === null ? rest : [el(first.tag, tail.length > 0 ? tail : [el('br', [])]), ...rest]
    }
    case 'blockquote': {
      const inner = dropFirstLine(first.children)
      return inner.length > 0 ? [el('blockquote', inner), ...rest] : rest
    }
    case 'ul':
    case 'ol': {
      const items = first.children as RichEl[]
      const head = items[0]
      if (!head) return rest
      const tail = dropInline(head.children)
      let next: RichNode[]
      if (tail === null) {
        // 首行占满该项的首段：该项剩余的块级内容（嵌套列表等）仍保留
        const blocks = (head.children as RichNode[]).filter((c) => c.t === 'el' && !isInlineTag(c.tag))
        next = blocks.length > 0 ? [el('li', blocks), ...items.slice(1)] : items.slice(1)
      } else {
        next = [el('li', tail.length > 0 ? tail : [el('br', [])]), ...items.slice(1)]
      }
      return next.length > 0 ? [el(first.tag, next, first.attrs), ...rest] : rest
    }
    case 'pre': {
      const next = codeText(first).split('\n').slice(1).join('\n')
      return next ? [codeBlockEl(first.attrs?.['data-lang'], next), ...rest] : rest
    }
    case 'hr':
      return rest
    default:
      // 表格不拆行：首行只是标题的重复，整表保留（表头行是读表的必要结构，不能当首行丢掉）
      return nodes
  }
}

/**
 * 丢掉节点序列里的行内图片（列表摘要用：图片由缩略图 / 平铺区承担，正文不再重复渲染）。
 * 只含图片的段落与剥空的容器一并丢弃，避免留下空段落与空框；br/hr 与文字原样保留。
 */
export function stripRichImages(nodes: RichNode[]): RichNode[] {
  const walk = (list: RichNode[]): RichNode[] => {
    const out: RichNode[] = []
    for (const n of list) {
      if (n.t === 'text') {
        out.push(n)
        continue
      }
      if (n.tag === 'img') continue
      // void 元素（br/hr）没有子节点，不是「剥空的容器」：原样保留
      if (isVoid(n.tag)) {
        out.push(n)
        continue
      }
      const kids = walk(n.children)
      // 剥空的段落 / 容器整个丢弃
      if (kids.length === 0) continue
      out.push(el(n.tag, kids, n.attrs))
    }
    return out
  }
  return walk(nodes)
}

export interface ClipResult {
  nodes: RichNode[]
  /** 是否发生了截断。 */
  clipped: boolean
}

/**
 * 按字符数截断正文（列表平铺区的渲染上限）：只计文本字符，从截断处丢掉后续内容，
 * 被截空的容器一并去掉；br/img/hr 不计字数、原样保留。
 */
export function clipRich(nodes: RichNode[], maxChars: number): ClipResult {
  let budget = maxChars
  let clipped = false
  const clipList = (list: RichNode[]): RichNode[] => {
    const out: RichNode[] = []
    for (const n of list) {
      if (clipped) break
      if (n.t === 'text') {
        if (n.v.length <= budget) {
          budget -= n.v.length
          out.push(n)
        } else {
          if (budget > 0) out.push(text(n.v.slice(0, budget)))
          budget = 0
          clipped = true
        }
        continue
      }
      if (isVoid(n.tag)) {
        out.push(n)
        continue
      }
      const kids = clipList(n.children)
      if (kids.length > 0) out.push(el(n.tag, kids, n.attrs))
    }
    return out
  }
  return { nodes: clipList(nodes), clipped }
}

// ---------- 图片槽改写（导入重分配 / 草稿剥离） ----------

/** 按映射表替换 html 里图片的槽 ID（与 inlineImage.replaceImageTokenIds 配套，供导入/副本使用）。 */
export function replaceRichImageSlots(html: string, mapping: Map<string, string>): string {
  if (mapping.size === 0 || !html.includes('data-slot=')) return html
  SLOT_ATTR_RE.lastIndex = 0
  return html.replace(SLOT_ATTR_RE, (_m, id: string) => {
    const next = mapping.get(id)
    return next ? `data-slot="${next}"` : _m
  })
}

/** 丢掉 html 里引用了未知槽的 <img>（与 store.pruneUnknownTokens 同口径：不残留坏图）。 */
export function pruneRichImageSlots(html: string, known: Set<string>): string {
  if (!html.includes('<img')) return html
  return html.replace(IMG_TAG_RE, (tag) => {
    const m = /data-slot="([A-Za-z0-9_-]{4,64})"/.exec(tag)
    return m && known.has(m[1]!) ? tag : ''
  })
}
