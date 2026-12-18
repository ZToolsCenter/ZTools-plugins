<script setup lang="ts">
import { computed, ref, shallowRef, watch } from 'vue'
import { editMarkdownTable, parseMarkdownTables } from '../utils/markdownTable'

const renderer = shallowRef<typeof import('katex').default>()
const renderError = ref(false)

const props = defineProps<{ kind: 'formula' | 'table'; readonly?: boolean }>()
const source = defineModel<string>({ required: true })
const editing = ref(false)
const tables = computed(() => props.kind === 'table' ? parseMarkdownTables(source.value) : [])
const selected = ref<{ index: number; row: number; col: number }>()
const active = computed(() => selected.value && tables.value[selected.value.index])

/** 离开单元格时提交一次，避免逐字重绘和中文输入中途改写源码。 */
function commitCell(event: FocusEvent, index: number, row: number, col: number) {
  if (props.readonly) return
  const value = (event.target as HTMLInputElement).value
  source.value = editMarkdownTable(source.value, index, { type: 'cell', row, col, value })
}

/** 回车提交，Esc 恢复原值；输入法选词时让系统处理按键。 */
function onCellKey(event: KeyboardEvent, original: string) {
  if (event.isComposing || (event.key !== 'Enter' && event.key !== 'Escape')) return
  event.preventDefault()
  event.stopPropagation()
  const input = event.target as HTMLInputElement
  if (event.key === 'Escape') input.value = original
  input.blur()
}

/** 仅删除当前选中单元格所在的行或列，操作后取消选中，防止连续误删。 */
function removeSelected(type: 'row' | 'column') {
  if (props.readonly || !selected.value) return
  const { index, row, col } = selected.value
  source.value = editMarkdownTable(source.value, index, type === 'row' ? { type, row } : { type, col })
  selected.value = undefined
}

/** 首次查看公式时加载本地渲染器和字体，普通识别无需加载该资源。 */
watch(() => props.kind, async kind => {
  if (kind !== 'formula' || renderer.value) return
  try {
    const [module] = await Promise.all([import('katex'), import('katex/dist/katex.min.css')])
    renderer.value = module.default
  } catch { renderError.value = true }
}, { immediate: true })

/** 仅渲染 KaTeX 生成的 HTML，异常时保留可编辑源码。 */
const preview = computed(() => {
  if (!renderer.value) return renderError.value ? '公式预览加载失败，仍可复制源码' : '正在加载公式预览…'
  try { return renderer.value.renderToString(source.value, { throwOnError: false, displayMode: true, output: 'html' }) }
  catch { return '请检查公式源码' }
})
</script>

<template>
  <section class="structured">
    <template v-if="kind === 'formula'">
      <div class="formula" v-html="preview"></div>
      <label class="fp-meta">LaTeX 源码</label>
      <textarea v-model="source" :readonly="readonly" class="fp-editor" aria-label="LaTeX 源码" spellcheck="false" />
    </template>
    <template v-else>
      <div class="fp-bar">
        <div class="fp-segment" role="group" aria-label="表格显示方式">
          <button class="fp-btn" :aria-pressed="!editing" @click="editing = false">预览</button>
          <button class="fp-btn" :aria-pressed="editing" @click="selected = undefined; editing = true">Markdown</button>
        </div>
        <div v-if="!editing && !readonly && tables.length" class="actions" role="group" aria-label="表格编辑">
          <button class="fp-btn" :disabled="!active?.rows.length"
            :title="!active ? '请先点击单元格' : !active.rows.length ? '至少保留一行' : selected?.row === 0 ? '删除表头，下一行将成为表头' : `删除第 ${selected.row + 1} 行`"
            @click="removeSelected('row')">删除行</button>
          <button class="fp-btn" :disabled="!active || active.headers.length <= 1"
            :title="!active ? '请先点击单元格' : active.headers.length <= 1 ? '至少保留一列' : `删除第 ${selected.col + 1} 列`"
            @click="removeSelected('column')">删除列</button>
        </div>
        <span v-if="tables.length === 1" class="fp-meta fp-end">{{ tables[0].rows.length + 1 }} 行 × {{ tables[0].headers.length }} 列</span>
        <span v-else-if="tables.length" class="fp-meta fp-end">{{ tables.length }} 张表</span>
      </div>
      <textarea v-if="editing" v-model="source" :readonly="readonly" class="fp-editor" aria-label="Markdown 表格源码" spellcheck="false" />
      <div v-else-if="tables.length" class="scroll">
        <table v-for="(table, index) in tables" :key="index">
          <caption v-if="tables.length > 1" class="fp-meta">表 {{ index + 1 }} · {{ table.rows.length + 1 }} 行 × {{ table.headers.length }} 列</caption>
          <tbody>
            <tr v-for="(row, r) in [table.headers, ...table.rows]" :key="r">
              <component :is="r === 0 ? 'th' : 'td'" v-for="(cell, c) in row" :key="c"
                :style="{ textAlign: table.aligns[c] || 'left' }"
                :class="{ selected: selected?.index === index && selected.row === r && selected.col === c }">
                <template v-if="readonly">{{ cell }}</template>
                <div v-else class="cell">
                  <span aria-hidden="true">{{ cell }}</span>
                  <input :value="cell" :aria-label="`表 ${index + 1} 第 ${r + 1} 行第 ${c + 1} 列`" spellcheck="false"
                    title="点击编辑，回车确认，Esc 取消" @focus="selected = { index, row: r, col: c }"
                    @keydown="onCellKey($event, cell)" @blur="commitCell($event, index, r, c)" @paste.stop />
                </div>
              </component>
            </tr>
          </tbody>
        </table>
      </div>
      <div v-else class="fp-message">未解析出表格，请查看 Markdown 源码</div>
    </template>
  </section>
</template>

<style scoped>
.structured { min-height: 0; flex: 1; display: flex; flex-direction: column; overflow: hidden; }
.formula { flex: 1; overflow: auto; padding: 16px; align-content: center; user-select: text; }
label { padding: 8px 16px 0; border-top: 1px solid var(--fp-line); }
textarea { font: 14px/22px var(--fp-mono); }
.formula, .scroll { animation: fp-reveal var(--fp-enter); }
.actions { display: flex; }
.actions button { padding-inline: 6px; }
.actions button:enabled:hover { color: var(--fp-error); }
.scroll { overflow: auto; user-select: text; }
table { border-collapse: separate; border-spacing: 0; min-width: 100%; white-space: nowrap; }
caption { text-align: left; padding: 8px 12px; }
th, td { padding: 8px 12px; border-right: 1px solid var(--fp-line); border-bottom: 1px solid var(--fp-line); }
th { position: sticky; top: 0; z-index: 1; background: var(--fp-base); font-weight: 500; }
tr:hover td { background: var(--fp-hover); }
.cell { position: relative; min-width: 64px; margin: -8px -12px; padding: 8px 12px; }
.cell span { visibility: hidden; white-space: pre; }
.cell span::after { content: '\200b'; }
.cell input { position: absolute; inset: 0; width: 100%; height: 100%; padding: 8px 12px; border: 0; border-radius: 0; background: transparent; font: inherit; text-align: inherit; }
.cell { transition: background-color var(--fp-ease); }
.cell:hover { background: var(--fp-hover); }
.selected .cell { background: var(--fp-selected); transition-duration: 0s; }
.selected input { outline: 1px solid var(--fp-focus); outline-offset: -1px; }
.cell input:focus { outline: 2px solid var(--fp-focus); outline-offset: -2px; background: var(--fp-sheet); }
</style>
