<script setup lang="ts">
/**
 * 纯文本片段渲染：把正文拆为普通文字、行内代码片（`code`）与行内图片标记（{img:}），
 * 普通文字应用搜索命中高亮；代码片（CodeChip）与图片（MemoImage）各自处理点击复制；
 * 普通文字上再做「智能快捷复制」识别（仅普通片段，反引号内容天然优先）：
 * 值得复制的内容叠加淡色下划线，右键弹出操作菜单（SmartCopySpan），不改原文。
 * 富文本条目（Memo.html）在展开区的结构化展示见 RichHtml.vue——它逐个文本节点复用同一套切片逻辑。
 * 父容器负责 white-space 与换行。
 */
import { computed } from 'vue'
import type { AppStore } from '../store/appStore'
import { parseCodeSpans } from '../core/codespan'
import { splitByImageTokens } from '../core/inlineImage'
import { SMART_COPY_TYPES } from '../core/smartCopy/types'
import type { SmartCopyType, SmartMatch } from '../core/smartCopy/types'
import { createSmartSplitter, highlightPieces, type SmartContext } from './textSegments'
import SmartCopySpan from './SmartCopySpan.vue'
import CodeChip from './CodeChip.vue'
import MemoImage from './MemoImage.vue'

const props = defineProps<{
  store: AppStore
  text: string
  query: string
  /** 行内图片渲染模式：chip 摘要徽标（默认）/ inline 限高缩略图。 */
  imageMode?: 'inline' | 'chip'
}>()

type Node = { kind: 'text'; text: string; code: boolean; smart?: SmartMatch } | { kind: 'image'; id: string }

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

/** 正文 → 文字/代码/图片节点序列（先按图片标记切分，文字段内再解析代码片与智能命中）。 */
const nodes = computed<Node[]>(() => {
  const split = createSmartSplitter(smartCtx.value)
  const out: Node[] = []
  for (const seg of splitByImageTokens(props.text)) {
    if (seg.type === 'image') {
      out.push({ kind: 'image', id: seg.id })
      continue
    }
    for (const cs of parseCodeSpans(seg.text)) {
      if (cs.code) {
        out.push({ kind: 'text', text: cs.text, code: true })
        continue
      }
      for (const part of split(cs.text)) out.push({ kind: 'text', text: part.text, code: false, smart: part.smart })
    }
  }
  return out
})

function pieces(text: string) {
  return highlightPieces(text, props.query)
}
</script>

<template>
  <span class="rich-text">
    <template v-for="(node, i) in nodes" :key="i">
      <CodeChip v-if="node.kind === 'text' && node.code" :store="store" :text="node.text" :query="query" />
      <SmartCopySpan v-else-if="node.kind === 'text' && node.smart" :store="store" :match="node.smart" :query="query" />
      <template v-else-if="node.kind === 'text'">
        <span v-for="(p, j) in pieces(node.text)" :key="`${i}-${j}`" :class="{ hl: p.hit }">{{ p.text }}</span>
      </template>
      <MemoImage v-else :store="store" :id="node.id" :mode="imageMode ?? 'chip'" />
    </template>
  </span>
</template>

<style scoped>
.rich-text {
  white-space: inherit;
}
</style>
