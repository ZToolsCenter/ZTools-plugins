/**
 * 富文本的 DOM 适配（浏览器环境；Vitest 跑在 node 环境，本模块靠内置浏览器实测）：
 * 纯函数内核（richContent.ts）不认识 DOM，这里负责两头的翻译——
 * - 读：编辑区 / 粘贴内容的 DOM → 原始树，交给 normalizeRich 归一；
 * - 写：规范 AST → 编辑区 DOM（代码块是不可编辑的部件；图片后跟零宽锚点，敏感标记内部可输入且右侧可切出）；
 * - 光标：选区的读取 / 恢复、按光标定位所在的块，以及作用在选区上的行内格式操作。
 * 不依赖 Vue；事件接线与界面状态在 components/RichEditor.vue。
 */
import { CODE_LANGS } from './codeBlock'
import { normalizeRich, type RawNode, type RichEl, type RichNode } from './richContent'

/** 零宽空格：不可编辑节点（图片、代码块）前后的落点锚点；归一时剥除，不进内容。 */
export const ZWSP = '\u200B'

/** 粘贴 HTML 的字符上限：超长内容（整页网页源码之类）解析归一太慢，调用方回退为纯文本粘贴。 */
const PASTE_HTML_MAX_CHARS = 1_000_000

/** 编辑区里按块处理的元素：工具栏的块级操作、段落拆分都以它为单位。 */
const BLOCK_SELECTOR = 'p, h1, h2, h3, h4, li, td, th'
/** 落不了光标的块：不可编辑部件与空元素（内容以它们结尾时要补续写落点）。 */
const OPAQUE_SELECTOR = '.code-block, table, hr'

// ---------- 读：DOM → 原始树 / 规范 AST ----------

/** 容器的子节点 → 原始树（注释等非文本/元素节点跳过；标签与属性原样保留，白名单交给归一）。 */
export function domToRaw(node: Node): RawNode[] {
  const out: RawNode[] = []
  for (let i = 0; i < node.childNodes.length; i++) {
    const raw = nodeToRaw(node.childNodes[i]!)
    if (raw) out.push(raw)
  }
  return out
}

function nodeToRaw(node: Node): RawNode | null {
  // 3 = TEXT_NODE，1 = ELEMENT_NODE（不引用全局 Node，避免非浏览器环境在模块加载时出错）
  if (node.nodeType === 3) return { t: 'text', v: node.nodeValue ?? '' }
  if (node.nodeType !== 1) return null
  const el = node as Element
  const attrs: Record<string, string> = {}
  for (let i = 0; i < el.attributes.length; i++) {
    const attr = el.attributes[i]!
    attrs[attr.name] = attr.value
  }
  return { t: 'el', tag: el.localName.toLowerCase(), attrs, children: domToRaw(el) }
}

/** 编辑区当前内容 → 规范 AST（存储、投影、块级操作都以它为准）。 */
export function readEditor(root: HTMLElement): RichNode[] {
  return normalizeRich(domToRaw(root))
}

/**
 * 粘贴的网页 HTML → 规范 AST：白名单清洗、折叠排版空白（源码缩进不是内容）；
 * 内嵌的 data: 图片经 stageImage 换成图片槽，远程图片一律丢弃（不联网抓图）。
 * HTML 超长时返回 null，调用方回退为纯文本粘贴。
 */
export function parsePastedHtml(
  html: string,
  stageImage?: (dataUrl: string) => string | null
): RichNode[] | null {
  if (html.length > PASTE_HTML_MAX_CHARS) return null
  const doc = new DOMParser().parseFromString(html, 'text/html')
  const raw = domToRaw(doc.body)
  if (stageImage) adoptDataImages(raw, stageImage)
  return normalizeRich(raw, { collapseWs: true, paste: true })
}

/** 把原始树里的 data: 图片换成图片槽（src 换成 data-slot）；其余图片去掉 src，归一时因无槽被丢弃。 */
function adoptDataImages(raw: RawNode[], stageImage: (dataUrl: string) => string | null): void {
  for (const n of raw) {
    if (n.t !== 'el') continue
    if (n.tag === 'img') {
      const src = n.attrs.src ?? ''
      const slot = /^data:image\//i.test(src) ? stageImage(src) : null
      if (slot) n.attrs = { 'data-slot': slot }
      else delete n.attrs.src
      continue
    }
    adoptDataImages(n.children, stageImage)
  }
}

// ---------- 写：规范 AST → 编辑区 DOM ----------

/** 部件上的文案（组件从 i18n 取，本模块不认识文案表）。 */
export interface RichDomLabels {
  copy: string
  edit: string
  done: string
  delete: string
  language: string
  plain: string
  imageHint: string
}

export interface RichDomOptions {
  /** 图片槽 → 展示 src；空串渲染为「像素缺失」占位框。 */
  imgSrc: (slot: string) => string
  labels: RichDomLabels
}

/** 规范 AST → DOM 片段（结构与 richToHtml 一一对应，外加编辑器需要的落点与部件外壳）。 */
export function richToDom(nodes: RichNode[], opts: RichDomOptions): DocumentFragment {
  const frag = document.createDocumentFragment()
  for (const n of nodes) {
    frag.append(buildNode(n, opts))
    if (n.t === 'el' && n.tag === 'span' && (n.attrs?.class ?? '').split(/\s+/).includes('sm-secret')) {
      // 敏感片段右侧的零宽落点不属于存储内容：每次从模型重建 DOM 时补回，确保可用方向键切出。
      frag.append(document.createTextNode(ZWSP))
    }
  }
  return frag
}

function buildNode(n: RichNode, opts: RichDomOptions): Node {
  if (n.t === 'text') return document.createTextNode(n.v)
  switch (n.tag) {
    case 'br':
      return document.createElement('br')
    case 'hr': {
      const hr = document.createElement('hr')
      hr.setAttribute('contenteditable', 'false')
      return hr
    }
    case 'img': {
      const frag = document.createDocumentFragment()
      const slot = n.attrs?.['data-slot'] ?? ''
      frag.append(imageAtom(slot, opts.imgSrc(slot), opts.labels.imageHint), document.createTextNode(ZWSP))
      return frag
    }
    case 'pre': {
      // 规范结构是 pre > code > 文字：代码在 code 元素里面（不是 pre 的直接文字）
      const codeEl = n.children[0]
      const codeNode =
        codeEl && codeEl.t === 'el' && codeEl.tag === 'code'
          ? codeEl.children.find((c) => c.t === 'text')
          : codeEl
      return codeWidget(
        n.attrs?.['data-lang'],
        codeNode && codeNode.t === 'text' ? codeNode.v : '',
        opts.labels
      )
    }
    case 'table':
      return tableNode(n, opts)
    default: {
      const el = document.createElement(n.tag)
      if (n.attrs) for (const [k, v] of Object.entries(n.attrs)) el.setAttribute(k, v)
      if (n.tag === 'a') {
        // 编辑器拦截点击不导航；万一导航发生也不要 opener 与同页打开
        el.setAttribute('target', '_blank')
        el.setAttribute('rel', 'noopener noreferrer')
      }
      for (const c of n.children) {
        el.append(buildNode(c, opts))
        if (c.t === 'el' && c.tag === 'span' && (c.attrs?.class ?? '').split(/\s+/).includes('sm-secret')) {
          // 重建行内子树时也补上标记右侧落点，避免选区包裹后的标记无法用方向键切出。
          el.append(document.createTextNode(ZWSP))
        }
      }
      return el
    }
  }
}

/**
 * 行内图片原子节点：限高等比、整体选中/删除，不进入图片内部的光标模型。
 * 调用方需在其后补零宽锚点（Chromium 在 contenteditable=false 的行内元素后无法直接落光标）。
 */
export function imageAtom(slot: string, src: string, hint: string): HTMLImageElement {
  const img = document.createElement('img')
  img.className = src ? 'rich-img' : 'rich-img missing'
  img.dataset.slot = slot
  if (src) img.src = src
  img.alt = ''
  img.title = hint
  img.draggable = false
  img.setAttribute('contenteditable', 'false')
  return img
}

/**
 * 代码块部件：按 labels 本地化工具栏和纯文本选项，语言存储值保持不变。
 * 整体不可编辑；点「编辑」后只有正文 pre 变为可编辑（见 setCodeEditing）。
 * 事件由组件在根上委托处理（按 data-code-* 区分按钮）。
 */
export function codeWidget(lang: string | undefined, code: string, labels: RichDomLabels): HTMLElement {
  const wrap = document.createElement('div')
  wrap.className = 'code-block'
  wrap.setAttribute('contenteditable', 'false')
  wrap.setAttribute('data-lang', lang ?? 'plain')

  const bar = document.createElement('div')
  bar.className = 'code-block__bar'
  const select = document.createElement('select')
  select.className = 'code-block__lang'
  select.title = labels.language
  for (const [key, name] of Object.entries(CODE_LANGS)) {
    const option = document.createElement('option')
    option.value = key
    option.textContent = key === 'plain' ? labels.plain : name
    option.selected = key === lang
    select.append(option)
  }
  const spacer = document.createElement('span')
  spacer.className = 'code-block__spacer'
  bar.append(
    select,
    spacer,
    widgetButton('edit', labels.edit),
    widgetButton('copy', labels.copy),
    widgetButton('delete', labels.delete)
  )

  // 空代码块放一个换行：pre 里没有字符时 Chromium 落不了光标（保存时块尾换行会被剥掉）
  const pre = document.createElement('pre')
  pre.className = 'code-block__pre'
  const codeEl = document.createElement('code')
  codeEl.textContent = code || '\n'
  pre.append(codeEl)

  wrap.append(bar, pre)
  return wrap
}

function widgetButton(action: 'edit' | 'copy' | 'delete', text: string): HTMLButtonElement {
  const btn = document.createElement('button')
  btn.type = 'button'
  btn.className = 'code-block__btn'
  btn.dataset.codeAction = action
  btn.textContent = text
  return btn
}

/**
 * 代码块部件进入 / 退出「编辑代码」：正文 pre 切换可编辑并把光标放进去（at 指定落点，缺省放末尾）；
 * 按钮文案随之切换。
 * contenteditable 生效要等样式重算：刚改完属性就落光标会落不进 pre，随后的 selectionchange 会让部件
 * 立刻退出编辑——所以先读一次布局强制刷新，再把焦点和光标放进去。
 */
export function setCodeEditing(
  widget: HTMLElement,
  editing: boolean,
  labels: RichDomLabels,
  at?: Range | null
): void {
  const pre = widget.querySelector<HTMLElement>('pre')
  const btn = widget.querySelector<HTMLButtonElement>('[data-code-action="edit"]')
  if (!pre || !btn) return
  pre.setAttribute('contenteditable', editing ? 'true' : 'false')
  widget.classList.toggle('editing', editing)
  btn.textContent = editing ? labels.done : labels.edit
  if (!editing) return
  void pre.offsetWidth
  pre.focus({ preventScroll: true })
  if (at && pre.contains(at.startContainer)) {
    selectRange(at)
    return
  }
  // 光标放进正文末尾：落在 <code> 里的文字之后，而不是 pre 的末尾（pre 末尾在 <code> 外面）
  const range = document.createRange()
  range.selectNodeContents(pre.lastChild ?? pre)
  range.collapse(false)
  selectRange(range)
}

function tableNode(n: RichEl, opts: RichDomOptions): HTMLElement {
  const table = document.createElement('table')
  for (const section of n.children as RichEl[]) {
    const sec = document.createElement(section.tag)
    for (const row of section.children as RichEl[]) {
      const tr = document.createElement('tr')
      for (const cell of row.children as RichEl[]) {
        const td: HTMLElement = document.createElement(cell.tag)
        for (const [k, v] of Object.entries(cell.attrs ?? {})) td.setAttribute(k, v)
        if (cell.children.length === 0) td.append(document.createElement('br'))
        else for (const c of cell.children) td.append(buildNode(c, opts))
        tr.append(td)
      }
      sec.append(tr)
    }
    table.append(sec)
  }
  return table
}

/** 新建 rows×cols 的空表格（首行为表头）；每个单元格放一个 <br> 占位以便落光标。 */
export function newTable(rows: number, cols: number): HTMLElement {
  const cell = (tag: 'td' | 'th'): HTMLTableCellElement => {
    const td = document.createElement(tag)
    td.append(document.createElement('br'))
    return td
  }
  const row = (tag: 'td' | 'th'): HTMLTableRowElement => {
    const tr = document.createElement('tr')
    for (let i = 0; i < cols; i++) tr.append(cell(tag))
    return tr
  }
  const table = document.createElement('table')
  const thead = document.createElement('thead')
  thead.append(row('th'))
  const tbody = document.createElement('tbody')
  for (let i = 1; i < rows; i++) tbody.append(row('td'))
  table.append(thead, tbody)
  return table
}

/** 续写落点：只含零宽锚点的空段落——归一时不算内容，只为了让光标有地方待。 */
export function caretSlot(): HTMLParagraphElement {
  const p = document.createElement('p')
  p.append(document.createTextNode(ZWSP))
  return p
}

/** 内容以代码块 / 表格 / 分割线结尾时补一个续写落点，否则没法在末尾接着写。 */
export function ensureTrailingSlot(root: HTMLElement): void {
  const last = root.lastElementChild
  if (last && last.matches(OPAQUE_SELECTOR)) root.append(caretSlot())
}

// ---------- 结构维护 ----------

/** 编辑区里的「行内内容」：文本与行内元素（代码块部件虽是 div，也按块处理）。 */
export function isInlineDom(node: Node): boolean {
  if (node.nodeType === 3) return true
  if (node.nodeType !== 1) return false
  const el = node as Element
  return !el.matches(`${BLOCK_SELECTOR}, ${OPAQUE_SELECTOR}, ul, ol, blockquote, div`)
}

/** settleRoot 的开关。 */
export interface SettleOptions {
  /**
   * 整理后把选区接回去（默认开）。焦点正在离开编辑区时（blur、卸载）必须关掉：
   * Chromium 在可编辑区上重设选区会把焦点拉回编辑区，弹层输入框、标题、工具栏按钮就都拿不到焦点了。
   * 焦点在部件的按钮 / 语言下拉上时也不接（同样会把焦点从控件上夺走）。
   */
  restoreSelection?: boolean
}

/**
 * 整理编辑区结构（输入后、块级操作前调用）：
 * - 根上直接挂着的行内内容包进段落（代码块后的零宽落点、浏览器偶发吐在根上的文字）；
 * - 浏览器偶发造出的裸 div：只含行内内容的转成段落，含块级的拆壳；
 * - 全选删除的残留：空表壳移除；正文只剩一个空列表项时换回空段落（光标跟着过去），接着输入不该还是列表。
 * 只移动节点、不重建，光标所在的文本节点对象不变，选区得以保留。
 */
export function settleRoot(root: HTMLElement, opts: SettleOptions = {}): void {
  const active = document.activeElement
  const onSurface =
    active === root ||
    (active !== null && root.contains(active) && active.closest('button, select, input, textarea') === null)
  const restore = opts.restoreSelection !== false && onSurface
  const saved = restore ? currentRange(root) : null
  for (const div of [...root.querySelectorAll('div')]) {
    if (div.classList.contains('code-block') || div.closest('.code-block')) continue
    const hasBlockChild = [...div.childNodes].some((c) => !isInlineDom(c))
    if (hasBlockChild) div.replaceWith(...div.childNodes)
    else {
      const p = document.createElement('p')
      div.replaceWith(p)
      p.append(...div.childNodes)
    }
  }
  let run: Node[] = []
  const flush = (): void => {
    if (run.length > 0) {
      const p = document.createElement('p')
      run[0]!.parentNode!.insertBefore(p, run[0]!)
      for (const n of run) p.append(n)
    }
    run = []
  }
  for (const node of [...root.childNodes]) {
    if (isInlineDom(node)) run.push(node)
    else flush()
  }
  flush()
  if (saved) selectRange(saved)
  // 全选删除会删光表格的行却留下空表壳：没有行的表直接移除
  for (const table of [...root.querySelectorAll('table')]) {
    if (!table.querySelector('tr')) table.remove()
  }
  const sole = root.firstElementChild
  if (root.childNodes.length === 1 && sole && (sole.tagName === 'UL' || sole.tagName === 'OL')) {
    const items = sole.querySelectorAll(':scope > li')
    const item = items[0] ?? null
    const empty =
      items.length === 1 &&
      item &&
      textLength(item) === 0 &&
      !item.querySelector('img, table, .code-block, ul, ol')
    if (item && empty) {
      const caretInside = restore && sole.contains(window.getSelection()?.anchorNode ?? null)
      const p = document.createElement('p')
      sole.replaceWith(p)
      p.append(...item.childNodes)
      if (caretInside) {
        const range = document.createRange()
        range.selectNodeContents(p)
        range.collapse(true)
        selectRange(range)
      }
    }
  }
}

// ---------- 光标与选区 ----------

/** 编辑区内当前的选区（不在编辑区内、或选区跨出编辑区时返回 null）。 */
export function currentRange(root: HTMLElement): Range | null {
  const sel = window.getSelection()
  if (!sel || sel.rangeCount === 0) return null
  const range = sel.getRangeAt(0)
  return root.contains(range.startContainer) && root.contains(range.endContainer) ? range : null
}

/** 把选区设为 range（重新落光标；保存过的 range 在 DOM 只做节点搬动后仍然有效）。 */
export function selectRange(range: Range): void {
  const sel = window.getSelection()
  if (!sel) return
  // 端点所在的节点已被移出文档（比如刚被整体替换）：无法落光标，交给调用方另行定位
  if (!range.startContainer.isConnected || !range.endContainer.isConnected) return
  sel.removeAllRanges()
  try {
    sel.addRange(range)
  } catch {
    /* 跨出编辑区的异常选区：忽略 */
  }
}

/** 把光标放到 node 的第 offset 个字符 / 子节点处。 */
export function caretTo(node: Node, offset: number): void {
  const range = document.createRange()
  range.setStart(node, offset)
  range.collapse(true)
  selectRange(range)
}

// ---------- 选区书签：跨「搬动节点」的改写保住光标 ----------
// 节点被移动或替换时，浏览器会把落在其中的选区端点归到父节点上（光标跳到块外），
// Range 副本同样会被改，所以不能靠克隆选区。可行的办法是记字符偏移：
// 块级改写只换结构、不增删文字，改写前后「端点前面有多少个字」不变。

/** 选区两端在 root 里的字符偏移书签（配合 restoreTextBookmark 跨 DOM 改写保住选区）。 */
export interface TextBookmark {
  /** 各自前面的全部文字长度之和（见 textOffsetOf）。 */
  start: number
  end: number
  /**
   * 端点原本落在某段文字或某个行内元素的开头（且它前面还有文字）：同一个偏移既可以读成「前一段的末尾」
   * 也可以读成「这一段的开头」，找回时要贴到后面那段上——否则光标会跳回上一个块 / 上一个行内格式的末尾，
   * 选区也会多盖住前面的文字。落在块的孩子之间（比如紧跟在行内元素后面）不算：那里就该是前一段的末尾。
   */
  startNext: boolean
  endNext: boolean
}

/** 端点 (node, offset) 在 root 里的字符偏移：offset 落在元素的孩子之间时，只算它前面兄弟子树里的文字。 */
export function textOffsetOf(node: Node, offset: number, root: HTMLElement): number {
  const before = precedingTextLength(node, root)
  if (node.nodeType === 3) return before + Math.min(offset, node.nodeValue?.length ?? 0)
  let total = before
  let child: Node | null = node.firstChild
  for (let i = 0; i < offset && child; i++) {
    total += textLength(child)
    child = child.nextSibling
  }
  return total
}

/** root 里排在 node 之前（文档序）的全部文字长度；node 自己和它里面的文字不算。 */
function precedingTextLength(node: Node, root: HTMLElement): number {
  let total = 0
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  let cur: Node | null
  while ((cur = walker.nextNode())) {
    // 4 = Node.DOCUMENT_POSITION_FOLLOWING：cur 排在 node 之后
    if (cur === node || (node.compareDocumentPosition(cur) & 4) !== 0) break
    total += cur.nodeValue?.length ?? 0
  }
  return total
}

/** node 内全部文字的长度。 */
function textLength(node: Node): number {
  if (node.nodeType === 3) return node.nodeValue?.length ?? 0
  let total = 0
  const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT)
  let cur: Node | null
  while ((cur = walker.nextNode())) total += cur.nodeValue?.length ?? 0
  return total
}

/** 记下当前选区的字符偏移书签。 */
export function textBookmark(range: Range, root: HTMLElement): TextBookmark {
  const edge = (node: Node, offset: number): { at: number; next: boolean } => {
    const at = textOffsetOf(node, offset, root)
    // 端点落在文字 / 元素的开头：它前面还有文字时，这个偏移同时是「前一段的末尾」——标明要贴到后面
    return { at, next: offset === 0 && at > 0 }
  }
  const from = edge(range.startContainer, range.startOffset)
  const to = edge(range.endContainer, range.endOffset)
  return { start: from.at, end: to.at, startNext: from.next, endNext: to.next }
}

/**
 * 按书签在 root 里建一个范围（不落到选区上）：默认停在「包含这个偏移的那段文字」里（偏移正好是它的末尾也算），
 * 标了贴后的端点落到下一段文字的开头；超出总长落到最后一处文字的末尾。root 里没有文字返回 null。
 */
export function rangeFromBookmark(mark: TextBookmark, root: HTMLElement): Range | null {
  const point = (offset: number, preferNext: boolean): { node: Node; index: number } | null => {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
    let rest = offset
    let cur: Node | null
    let last: Node | null = null
    while ((cur = walker.nextNode())) {
      const length = cur.nodeValue?.length ?? 0
      if (preferNext ? rest < length : rest <= length) return { node: cur, index: rest }
      rest -= length
      last = cur
    }
    return last ? { node: last, index: last.nodeValue?.length ?? 0 } : null
  }
  const from = point(mark.start, mark.startNext)
  const to = point(mark.end, mark.endNext)
  if (!from || !to) return null
  const range = document.createRange()
  range.setStart(from.node, from.index)
  range.setEnd(to.node, to.index)
  return sinkRangeEdges(range)
}

/** 按书签把选区放回 root（见 rangeFromBookmark）。 */
export function restoreTextBookmark(mark: TextBookmark, root: HTMLElement): void {
  const range = rangeFromBookmark(mark, root)
  if (range) selectRange(range)
}

/** 光标（或选区起点）所在的可编辑块：段落 / 标题 / 列表项 / 表格单元格；落在根上的行内内容时返回 null。 */
export function blockAt(node: Node | null, root: HTMLElement): HTMLElement | null {
  let el: Element | null = node instanceof Element ? node : (node?.parentElement ?? null)
  while (el && el !== root) {
    if (el.matches(BLOCK_SELECTOR)) return el as HTMLElement
    el = el.parentElement
  }
  return null
}

/** 光标所在的代码块部件（不在任何部件里返回 null）；部件内的按键与格式操作由部件自己处理。 */
export function widgetAt(node: Node | null, root: HTMLElement): HTMLElement | null {
  let el: Element | null = node instanceof Element ? node : (node?.parentElement ?? null)
  while (el && el !== root) {
    if (el.classList.contains('code-block')) return el as HTMLElement
    el = el.parentElement
  }
  return null
}

// ---------- 作用在选区上的行内格式 ----------

/**
 * 把选区内容包进一个行内元素（行内代码 / 文字色 / 底色 / 链接）。
 * 选区折叠时插入一个空壳并把光标放进去；敏感标记无论空壳插入还是包裹选区，都在右侧放续写落点，
 * 确保光标能从标记内切出。空壳一律收敛成「只留壳内锚点」的单锚点形态：零宽空格本身是换行机会点，
 * 壳外再放落点会让行尾插入的空壳被挤到下一行；壳外的切入/切出交给元素起止边界（Chromium 合法落点）
 * 与根节点点击的几何拦截。
 */
export function wrapRange(range: Range, tag: string, attrs: Record<string, string> = {}): HTMLElement {
  const wrapper = document.createElement(tag)
  for (const [k, v] of Object.entries(attrs)) wrapper.setAttribute(k, v)
  if (range.collapsed) {
    range.insertNode(wrapper)
    if (wrapper.classList.contains('sm-secret') || tag === 'code') {
      const anchor = document.createTextNode(ZWSP)
      wrapper.append(anchor)
      caretTo(anchor, anchor.length)
    } else {
      wrapper.after(document.createTextNode(ZWSP))
      range.selectNodeContents(wrapper)
      selectRange(range)
    }
    return wrapper
  }
  replaceSelected(range, (frag) => {
    wrapper.append(frag)
    frag.append(wrapper)
  })
  if (wrapper.classList.contains('sm-secret')) {
    // 与空壳插入行为保持一致：标记右侧的零宽落点供方向键切出，并作为后续输入位置。
    wrapper.after(document.createTextNode(ZWSP))
  }
  return wrapper
}

/**
 * 折叠光标下插入的空壳还没有文字：移除紧随空壳的壳外零宽落点，只留壳内锚点，
 * 行尾 / 空段落插入时不再让空壳视觉上自成一行。空壳期间与输入后的方向键切出都由
 * span 自身的起止边界承担（Chromium 元素边界是合法光标落点），无需再维护壳外落点。
 */
export function collapsePendingSecretShell(wrapper: Element): void {
  const inner = wrapper.firstChild
  if (!inner || inner.nodeType !== 3 || inner.nodeValue !== ZWSP) return
  const next = wrapper.nextSibling
  if (next?.nodeType === 3 && next.nodeValue === ZWSP) next.remove()
}

/** 选区覆盖到的行内内容节点（非空白文字、图片、换行）。 */
function contentNodesIn(range: Range, root: HTMLElement): Node[] {
  const out: Node[] = []
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT)
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.nodeType === 3) {
      if (!(node as Text).nodeValue?.trim()) continue
    } else {
      const tag = (node as Element).tagName
      // 分割线是块级空元素，包进行内元素里没有意义
      if (tag !== 'BR' && tag !== 'IMG') continue
    }
    if (range.intersectsNode(node)) out.push(node)
  }
  return out
}

/**
 * 选区覆盖到的「块级单元」：最近块（嵌套列表项 / 单元格各自成块），块外的裸行内节点单独成单元。
 * 块内还有别的块单元时外层块跳过——外层块的子范围会把内层块整体包进外壳里。
 */
function collectUnits(range: Range, root: HTMLElement): (HTMLElement | Node)[] {
  const blocks: HTMLElement[] = []
  const loose: Node[] = []
  for (const node of contentNodesIn(range, root)) {
    const block = blockAt(node, root)
    if (!block) {
      if (!loose.includes(node)) loose.push(node)
    } else if (!blocks.includes(block)) blocks.push(block)
  }
  const nested = blocks.filter((b) => blocks.some((o) => o !== b && b.contains(o)))
  return [...blocks.filter((b) => !nested.includes(b)), ...loose]
}

/** 单元与选区的交集范围；空范围返回 null。 */
function unitRange(unit: HTMLElement | Node, range: Range): Range | null {
  const sub = document.createRange()
  if (unit.nodeType === 1 && (unit as HTMLElement).matches(BLOCK_SELECTOR)) {
    const block = unit as HTMLElement
    sub.selectNodeContents(block)
    if (block.contains(range.startContainer)) sub.setStart(range.startContainer, range.startOffset)
    if (block.contains(range.endContainer)) sub.setEnd(range.endContainer, range.endOffset)
  } else if (unit.nodeType === 3) {
    // 不在任何块里的文字：只取它自己与选区的交集
    const text = unit as Text
    const from = range.startContainer === text ? range.startOffset : 0
    const to = range.endContainer === text ? range.endOffset : text.length
    sub.setStart(text, Math.min(from, text.length))
    sub.setEnd(text, Math.min(to, text.length))
  } else {
    // 根上的裸行内元素（图片 / 换行）：整个元素算一个单元
    sub.selectNode(unit)
  }
  return sub.collapsed ? null : sub
}

/** 选区的逐块子范围。先全部算好再动手：改写会搬动节点，边算边改会让后面的范围端点失效。 */
function subRanges(range: Range, root: HTMLElement): Range[] {
  if (range.collapsed) return []
  const out: Range[] = []
  for (const unit of collectUnits(range, root)) {
    const sub = unitRange(unit, range)
    if (sub) out.push(sub)
  }
  return out
}

/**
 * 把选区内容按「块」拆开，每块各自包一层行内元素（跨段落 / 列表项 / 单元格的选择）。
 * 直接整段包会把块级元素塞进行内元素里——非法结构，浏览器会把外壳拆散、归一也会重排；
 * 按块拆开则块结构与选区外的格式都不受影响，每块内部仍是一层干净的包裹。
 * 返回实际包裹的块数；0 表示选区内没有可包裹的行内内容。
 */
export function wrapRangePerBlock(
  range: Range,
  root: HTMLElement,
  tag: string,
  attrs: Record<string, string> = {}
): number {
  const pending = subRanges(range, root)
  for (const sub of pending) wrapRange(sub, tag, attrs)
  return pending.length
}

/**
 * 拆掉选区范围内的行内外壳，同样按块拆（取消敏感标记 / 清除格式）。
 * 不能直接对跨块选区用「取出 → 加工 → 放回」：extractContents 会把部分选中的段落克隆进片段，
 * insertNode 又把块级元素插回段落内部，结构变形后正文里会凭空多出空行。
 * 返回实际拆掉的元素数（诊断与断言用）。
 */
export function unwrapRangePerBlock(
  range: Range,
  root: HTMLElement,
  match: (el: Element) => boolean
): number {
  const pending = subRanges(range, root)
  let unwrapped = 0
  for (const sub of pending) unwrapped += unwrapInRange(sub, match, root)
  return unwrapped
}

/**
 * 拆掉嵌套的同种行内外壳，只留最外层。新标记包住旧标记时（选中的文字里本来就有标记），
 * 内层是多余的：留着会让「标记里还有标记」，取消时也只能一层层拆。
 */
export function dropNestedWrappers(root: HTMLElement, match: (el: Element) => boolean): void {
  for (const el of [...root.querySelectorAll('*')].filter(match)) {
    if (!el.isConnected) continue
    let p: Element | null = el.parentElement
    while (p && p !== root) {
      if (match(p)) {
        el.replaceWith(...el.childNodes)
        break
      }
      p = p.parentElement
    }
  }
}

/**
 * 合并相邻的同种行内外壳（分段包裹 / 拆壳后留下的碎片），避免同一段文字显示成多个标记。
 * 只合并兄弟节点，不会跨块。
 */
export function mergeAdjacentWrappers(root: HTMLElement, match: (el: Element) => boolean): void {
  for (const el of [...root.querySelectorAll('*')].filter(match)) {
    if (!el.isConnected) continue
    for (let next = el.nextSibling; next; ) {
      let separator: Node | null = null
      let candidate = next
      if (
        el.classList.contains('sm-secret') &&
        next.nodeType === 3 &&
        next.nodeValue === ZWSP &&
        next.nextSibling
      ) {
        separator = next
        candidate = next.nextSibling
      }
      const after = candidate.nextSibling
      const isTwin =
        candidate.nodeType === 1 && match(candidate as Element) && (candidate as Element).className === el.className
      if (!isTwin) break
      separator?.parentNode?.removeChild(separator)
      el.append(...(candidate as Element).childNodes)
      candidate.remove()
      next = after
    }
  }
}

/**
 * 范围是否完整盖住元素的内容（用内容边界比较：元素自身的边界在文字边界之外，
 * 按 selectNode 比会永远判成「没盖住」）。
 */
function coversElement(range: Range, el: Element): boolean {
  const er = document.createRange()
  er.selectNodeContents(el)
  return (
    range.compareBoundaryPoints(Range.START_TO_START, er) <= 0 &&
    range.compareBoundaryPoints(Range.END_TO_END, er) >= 0
  )
}

/**
 * 拆掉选区范围内的行内元素（保留其中的文字、图片与换行）：match 判定要拆的元素。
 * 分三步：拆选区两端所在的祖先外壳 → 拆选区完整盖住的元素 → 剩下部分覆盖的走「取出 → 加工 → 放回」。
 * 中间那步不能省：端点在块级位置（整段被选中）时，外壳不在端点的祖先链上，而「取出 → 加工 → 放回」
 * 在起止点落进同一个文本节点时只取出一段文本克隆，外壳会原样留在原地——于是「取消标记」对整段不生效。
 * 拆元素会搬动节点、打乱 Range，中间按字符偏移书签重建选区。
 * 光标只是落在匹配元素里（没有选中）时，拆它所在的那一层。
 */
export function unwrapInRange(range: Range, match: (el: Element) => boolean, root: HTMLElement): number {
  const mark = textBookmark(range, root)
  // 覆盖判定要用传进来的原始范围（可能就是块级端点），且要在改写之前算好：
  // 拆祖先会搬动节点，之后的 Range 就不可信了
  const covered = [...root.querySelectorAll('*')].filter((el) => match(el) && coversElement(range, el))
  let unwrapped = 0
  for (const edge of [range.startContainer, range.endContainer]) {
    let el: Element | null = edge instanceof Element ? edge : edge.parentElement
    const shells: Element[] = []
    for (; el && el !== root; el = el.parentElement) if (match(el)) shells.push(el)
    // 由外向内拆：内层外壳被搬出外层之后再拆，父子关系才对得上
    for (const hit of shells.reverse()) {
      hit.replaceWith(...hit.childNodes)
      unwrapped++
    }
  }
  for (const el of covered) {
    if (!el.isConnected) continue
    el.replaceWith(...el.childNodes)
    unwrapped++
  }
  const inner = rangeFromBookmark(mark, root)
  if (!inner) return unwrapped
  if (inner.collapsed) {
    selectRange(inner)
    return unwrapped
  }
  replaceSelected(inner, (frag) => {
    // 先收集再替换：replaceWith 只改动父子关系，不影响其余待处理元素
    for (const el of [...frag.querySelectorAll('*')].filter(match)) {
      el.replaceWith(...el.childNodes)
      unwrapped++
    }
  })
  return unwrapped
}

/** 选区起点所在的、离它最近的匹配行内元素（判断「当前是否已在这种格式里」）。 */
export function enclosing(range: Range, root: HTMLElement, match: (el: Element) => boolean): Element | null {
  let el: Element | null =
    range.startContainer instanceof Element ? range.startContainer : range.startContainer.parentElement
  while (el && el !== root) {
    if (match(el)) return el
    el = el.parentElement
  }
  return null
}

/**
 * 把选区端点从「元素外侧」下钻到相邻子元素内部的文字上（原地修改 range，返回它自己）。
 * 包完行内格式后选区盖住的是整个 <code> 这类元素，端点落在段落上：工具栏的格式判定按文字所在位置算，
 * 这种选区也更容易被浏览器在焦点切换时折叠掉。只想探测不想改动时传 cloneRange() 的副本。
 */
export function sinkRangeEdges(range: Range): Range {
  for (const which of ['start', 'end'] as const) {
    for (;;) {
      const node = which === 'start' ? range.startContainer : range.endContainer
      const offset = which === 'start' ? range.startOffset : range.endOffset
      if (node.nodeType !== 1) break
      const child = node.childNodes[which === 'start' ? offset : offset - 1]
      // 相邻位置是文字（或没有节点）：端点已经贴着文字，停
      if (!child || child.nodeType !== 1) break
      if (which === 'start') range.setStart(child, 0)
      else range.setEnd(child, child.childNodes.length)
    }
  }
  return range
}

/**
 * 用「取出 → 加工 → 放回」改写选区内容：取出的片段里带着被选中原型元素的克隆外壳，
 * 加工只影响被选中的部分，选区外的同一元素不受牵连（句中一个词取消加粗，其余仍加粗）。
 * 放回后选区重新盖住加工后的内容，端点落在文字上（见 sinkRangeEdges）。
 */
function replaceSelected(range: Range, mutate: (frag: DocumentFragment) => void): void {
  const frag = range.extractContents()
  mutate(frag)
  const first = frag.firstChild
  const last = frag.lastChild
  range.insertNode(frag)
  if (first && last) {
    range.setStartBefore(first)
    range.setEndAfter(last)
    selectRange(sinkRangeEdges(range))
  }
}

// ---------- 块级操作 ----------

/** 在 offset 处把节点一分为二：offset 之后的内容挪进同类型的新节点并紧跟其后，返回新节点；offset 在末尾返回 null。 */
function splitAt(node: Node, offset: number): Node | null {
  if (node.nodeType === 3) {
    const length = node.nodeValue?.length ?? 0
    return offset < length ? (node as Text).splitText(offset) : null
  }
  if (offset >= node.childNodes.length) return null
  const clone = node.cloneNode(false)
  while (node.childNodes[offset]) (clone as Element).append(node.childNodes[offset]!)
  ;(node as Element).after(clone)
  return clone
}

/**
 * 在光标处把块一分为二：光标之后的内容（连同它在行内元素里的格式外壳）放进同类型的新块，
 * 新块紧跟原块；返回新块。光标就在块内容末尾（没有后半）时返回 null。
 * 插入代码块 / 表格 / 多行内容、列表项转回段落都靠它把光标所在块让开位置。
 */
export function splitBlockAt(range: Range, block: HTMLElement): HTMLElement | null {
  let node: Node = range.startContainer
  let offset = range.startOffset
  // 自下而上逐层拆：每一层拆出的新节点紧跟原节点，所以上一层从「原节点下标 + 1」处拆
  while (node !== block) {
    const current: Node = node
    splitAt(current, offset)
    node = current.parentNode!
    if (!node) return null
    offset = Array.prototype.indexOf.call(node.childNodes, current) + 1
  }
  if (offset >= block.childNodes.length) return null
  const tail = block.cloneNode(false) as HTMLElement
  while (block.childNodes[offset]) tail.append(block.childNodes[offset])
  block.after(tail)
  return tail
}

/**
 * 把 element 之后的兄弟节点挪进一个父元素的同类型副本（插在父元素之后），返回副本；
 * 后面没有兄弟时返回 null。把列表中间的一项 / 引用中的一段挪出去时用它保住其余项的先后顺序。
 */
export function splitAfter(element: Element): Element | null {
  const parent = element.parentElement
  if (!parent || !element.nextSibling) return null
  const rest = parent.cloneNode(false) as Element
  while (element.nextSibling) rest.append(element.nextSibling)
  parent.after(rest)
  return rest
}

/**
 * 把光标所在的块挪出它的列表 / 引用，放进一个新元素（段落或标题）：
 * 行内内容搬进新元素；块里嵌套的子列表等块级内容原样留在原处（仍然有效）。
 * 新元素插在原列表 / 引用之后；原列表被搬空时移除。
 */
export function moveOutOfContainer(block: HTMLElement, tag: 'p' | 'h1' | 'h2' | 'h3'): HTMLElement {
  const target = document.createElement(tag)
  const parent = block.parentElement!
  const inline: Node[] = []
  for (const child of [...block.childNodes]) if (isInlineDom(child)) inline.push(child)
  const rest = splitAfter(block)
  parent.after(target)
  if (rest) target.after(rest)
  for (const child of inline) target.append(child)
  block.remove()
  if (!parent.querySelector('li') && parent.matches('ul, ol')) parent.remove()
  if (!parent.hasChildNodes() && parent.tagName === 'BLOCKQUOTE') parent.remove()
  return target
}
