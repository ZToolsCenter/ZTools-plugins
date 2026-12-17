<script lang="ts">
/**
 * 富文本正文的列表展示（Memo.html）：规范 HTML → 归一 → VNode（不用 v-html：标签与属性在归一时
 * 已过白名单，这里只按规范 AST 的结构建节点）。
 * 展示层变换（按字符数截断）由调用方先做完再传入。
 * 与纯文本展示（RichText.vue）共用同一套切片与交互，逐个文本节点套用：
 * - 占位符按解析后的效果显示；搜索命中高亮；普通文字再做智能快捷复制识别；
 * - 行内代码（CodeChip）与图片（MemoImage）点击即复制，快贴修饰键+点击直接粘贴；
 * - 链接：单击复制地址，Mod+单击用系统浏览器打开（插件窗口内不导航）；
 * - 代码块：轻量语法着色 + 工具栏上的复制按钮（同样是可快贴片段）。
 */
import { computed, defineComponent, h, type PropType, type VNode } from 'vue'
import { platform } from '../platform'
import type { AppStore } from '../store/appStore'
import { isSecretNode, parseRich, type RichEl, type RichNode } from '../core/richContent'
import { CODE_LANGS, highlightCode } from '../core/codeBlock'
import { resolveTemplate } from '../core/placeholders'
import { SMART_COPY_TYPES } from '../core/smartCopy/types'
import type { SmartCopyType } from '../core/smartCopy/types'
import { isQuickModifierHeld, type ModifierState } from '../core/quickKeys'
import CodeChip from './CodeChip.vue'
import MemoImage from './MemoImage.vue'
import SecretSpan from './SecretSpan.vue'
import SmartCopySpan from './SmartCopySpan.vue'
import { copyOrPasteSnippet } from './snippetCopy'
import { createSmartSplitter, highlightPieces, type SmartContext, type TextSegment } from './textSegments'
import { t } from '../i18n'

/** 规范 AST 里的行内标签（其余按块级处理）。 */
const INLINE_TAGS = new Set(['strong', 'em', 'u', 's', 'sub', 'sup', 'code', 'a', 'span', 'img', 'br'])

export default defineComponent({
  name: 'RichHtml',
  props: {
    store: { type: Object as PropType<AppStore>, required: true },
    /** 规范 HTML（Memo.html）。 */
    html: { type: String, required: true },
    query: { type: String, default: '' },
    /** 所属条目 ID（敏感片段的临时展开状态按条目记录）。 */
    memoId: { type: String, default: '' },
    /** 行内图片形态：inline 全尺寸行内图（展开区 / 完整模式，默认）/ chip 摘要徽标。 */
    imageMode: { type: String as PropType<'chip' | 'inline'>, default: 'inline' }
  },
  setup(props) {
    const ast = computed(() => parseRich(props.html))

    /** 智能识别的运行条件（随设置 / 忽略名单 / 地址模型缓存变化）。 */
    const smartCtx = computed<SmartContext>(() => {
      const sc = props.store.state.settings.smartCopy
      const set = new Set<SmartCopyType>()
      for (const type of SMART_COPY_TYPES) if (sc.types[type]) set.add(type)
      return {
        enabled: sc.enabled && set.size > 0 ? set : null,
        // 地址模型层：类型启用 + 模型已就绪才跑（未下载时不请求，避免每次渲染都探测）
        addressEnabled: set.has('address') && props.store.state.addrModel.ready,
        ignored: props.store.state.smartIgnores,
        requestAddress: (text: string) => props.store.actions.requestSmartAddress(text),
        addressCache: props.store.state.smartAddr
      }
    })

    // ---- 渲染：规范 AST → VNode ----

    type Split = (text: string) => TextSegment[]
    /** 子节点序列：文字直接用字符串（h 的 children 接受裸字符串，自动转成文本节点）。 */
    type Child = VNode | string

    /** 元素的全部文字（行内代码 / 链接的显示文字用；换行折成空格）。 */
    function textOf(nodes: RichNode[]): string {
      return nodes.map((n) => (n.t === 'text' ? n.v : n.tag === 'br' ? ' ' : textOf(n.children))).join('')
    }

    /** 一个文本节点：占位符解析 → 智能识别切片 → 命中高亮；链接文字只做高亮（链接本身就是取用单位）。 */
    function renderText(text: string, split: Split, plain: boolean): Child[] {
      const resolved = resolveTemplate(text, {}).text
      const segments: TextSegment[] = plain ? [{ text: resolved }] : split(resolved)
      const out: Child[] = []
      segments.forEach((seg, i) => {
        if (seg.smart) {
          out.push(
            h(SmartCopySpan, { key: `s${i}`, store: props.store, match: seg.smart, query: props.query })
          )
          return
        }
        highlightPieces(seg.text, props.query).forEach((p, j) => {
          out.push(p.hit ? h('span', { key: `h${i}-${j}`, class: 'hl' }, p.text) : p.text)
        })
      })
      return out
    }

    function renderInline(nodes: RichNode[], split: Split, inLink = false): Child[] {
      const out: Child[] = []
      nodes.forEach((n, i) => {
        if (n.t === 'text') {
          out.push(...renderText(n.v, split, inLink))
          return
        }
        switch (n.tag) {
          case 'br':
            out.push(h('br'))
            break
          case 'img':
            out.push(
              h(MemoImage, {
                key: `i${i}`,
                store: props.store,
                id: n.attrs?.['data-slot'] ?? '',
                mode: props.imageMode
              })
            )
            break
          case 'code': {
            const code = resolveTemplate(textOf(n.children), {}).text
            out.push(h(CodeChip, { key: `c${i}`, store: props.store, text: code, query: props.query }))
            break
          }
          case 'a': {
            const href = n.attrs?.href ?? ''
            const label = textOf(n.children).trim()
            out.push(
              h(
                'a',
                {
                  key: `a${i}`,
                  href,
                  title:
                    label && label !== href ? `${href} · ${t('richText.linkHint')}` : t('richText.linkHint'),
                  onClick: (e: MouseEvent) => void onLinkClick(e, href)
                },
                renderInline(n.children, split, true)
              )
            )
            break
          }
          case 'span':
            if (n.attrs?.class === 'sm-quick-copy') {
              const text = textOf(n.children)
              const copy = (e: ModifierState): Promise<void> =>
                copyOrPasteSnippet(props.store, text, e, t('toasts.copied'))
              out.push(
                h('span', {
                  class: 'sm-quick-copy',
                  'data-copyable': 'text',
                  'data-copy-text': text,
                  role: 'button',
                  tabindex: 0,
                  title: t('richText.copyCode'),
                  onClick: (e: MouseEvent) => {
                    e.stopPropagation()
                    void copy(e)
                  },
                  onKeydown: (e: KeyboardEvent) => {
                    if (e.key !== 'Enter' && e.key !== ' ') return
                    e.preventDefault()
                    e.stopPropagation()
                    void copy(e)
                  }
                }, ...renderInline(n.children, split, true))
              )
              break
            }
            // 敏感标记：整段交给 SecretSpan（遮罩 / 展开、可复制项），内部格式不再单独渲染
            if (isSecretNode(n)) {
              out.push(
                h(SecretSpan, {
                  key: `x${i}`,
                  store: props.store,
                  memoId: props.memoId,
                  text: resolveTemplate(textOf(n.children), {}).text
                })
              )
              break
            }
            out.push(h('span', { class: n.attrs?.class }, ...renderInline(n.children, split, inLink)))
            break
          default:
            out.push(h(n.tag, ...renderInline(n.children, split, inLink)))
        }
      })
      return out
    }

    /** 块级序列：行内内容原样留在所在容器里，块级各渲染各的。 */
    function renderFlow(nodes: RichNode[], split: Split): Child[] {
      const out: Child[] = []
      for (const n of nodes) {
        if (n.t === 'text') out.push(n.v)
        else if (INLINE_TAGS.has(n.tag)) out.push(...renderInline([n], split))
        else out.push(renderBlock(n, split))
      }
      return out
    }

    function renderBlock(node: RichEl, split: Split): VNode {
      switch (node.tag) {
        case 'ul':
        case 'ol':
          return h(
            node.tag,
            { start: node.attrs?.start },
            (node.children as RichEl[]).map((li, i) => h('li', { key: i }, renderFlow(li.children, split)))
          )
        case 'blockquote':
          return h('blockquote', renderFlow(node.children, split))
        case 'pre':
          return renderCodeBlock(node)
        case 'table':
          return renderTable(node, split)
        case 'hr':
          return h('hr')
        default:
          return h(node.tag, renderInline(node.children, split))
      }
    }

    /** 渲染代码块和复制按钮，缺失或未知的语言使用本地化的纯文本标签。 */
    function renderCodeBlock(node: RichEl): VNode {
      const lang = node.attrs?.['data-lang'] ?? 'plain'
      const languageLabel = lang !== 'plain' && CODE_LANGS[lang] ? CODE_LANGS[lang] : t('richEditor.plain')
      const code = resolveTemplate(textOf(node.children), {}).text
      const copy = (e: ModifierState): Promise<void> =>
        copyOrPasteSnippet(props.store, code, e, t('toasts.copiedCode'))
      return h('div', { class: 'code-block' }, [
        h('div', { class: 'code-block__bar' }, [
          h('span', { class: 'code-block__lang-label' }, languageLabel),
          h('span', { class: 'code-block__spacer' }),
          h(
            'button',
            {
              type: 'button',
              class: 'code-block__btn',
              'data-copyable': 'text',
              'data-copy-text': code,
              title: t('richText.copyCode'),
              role: 'button',
              tabindex: 0,
              onClick: (e: MouseEvent) => {
                e.stopPropagation()
                void copy(e)
              },
              onKeydown: (e: KeyboardEvent) => {
                if (e.key !== 'Enter' && e.key !== ' ') return
                e.preventDefault()
                e.stopPropagation()
                void copy(e)
              }
            },
            t('richText.copyCode')
          )
        ]),
        h(
          'pre',
          { class: 'code-block__pre' },
          highlightCode(code, lang).map((tk) => (tk.cls ? h('span', { class: tk.cls }, tk.text) : tk.text))
        )
      ])
    }

    function renderTable(node: RichEl, split: Split): VNode {
      const cellNode = (cell: RichEl, ci: number): VNode =>
        h(
          cell.tag,
          { key: ci, colspan: cell.attrs?.colspan, rowspan: cell.attrs?.rowspan },
          renderFlow(cell.children, split)
        )
      return h(
        'table',
        (node.children as RichEl[]).map((section, si) =>
          h(
            section.tag,
            { key: si },
            (section.children as RichEl[]).map((row, ri) =>
              h('tr', { key: ri }, (row.children as RichEl[]).map(cellNode))
            )
          )
        )
      )
    }

    // ---- 链接 ----

    /** 单击复制地址（快贴修饰键+单击直接粘贴）；Mod+单击用系统浏览器打开——插件窗口内不导航。 */
    async function onLinkClick(e: MouseEvent, href: string): Promise<void> {
      e.preventDefault()
      e.stopPropagation()
      if ((e.metaKey || e.ctrlKey) && !isQuickModifierHeld(e, props.store.state.settings.quickKeyModifier)) {
        if (!platform.openExternal(href))
          props.store.actions.toast(t('toasts.linkOpenFailed'), { kind: 'error' })
        return
      }
      await copyOrPasteSnippet(props.store, href, e, t('toasts.copiedLink'))
    }

    return () => h('div', { class: 'sm-rich' }, renderFlow(ast.value, createSmartSplitter(smartCtx.value)))
  }
})
</script>
