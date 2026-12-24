<script setup lang="ts">
import { computed, nextTick, onDeactivated, ref, shallowRef, watch } from 'vue'
import { editMarkdownTable, parseMarkdownTables, type TableEdit } from '../utils/markdownTable'
import { onEditorFontWheel } from '../composables/useEditorFontWheel'

const renderer = shallowRef<typeof import('katex').default>()
const renderError = ref(false)

const props = defineProps<{ kind: 'formula' | 'table'; readonly?: boolean }>()
const source = defineModel<string>({ required: true })
const editing = ref(false)
const tables = computed(() => props.kind === 'table' ? parseMarkdownTables(source.value) : [])
const selected = ref<{ index: number; row: number; col: number }>()
const active = computed(() => selected.value && tables.value[selected.value.index])
const scroll = ref<HTMLDivElement>()
const menu = ref<HTMLDivElement>()
const menuOpen = ref(false)
const menuPoint = ref({ x: 0, y: 0 })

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

type MenuAction = 'insert-above' | 'insert-below' | 'insert-left' | 'insert-right' | 'delete-row' | 'delete-column'

/** 对右键所点的单元格执行行列增删，操作后关闭菜单并取消选中，防止连续误操作。 */
function applyMenu(action: MenuAction) {
  if (props.readonly || !selected.value) return
  const { index, row, col } = selected.value
  const edits: Record<MenuAction, TableEdit> = {
    'insert-above': { type: 'insert-row', row, side: 'above' },
    'insert-below': { type: 'insert-row', row, side: 'below' },
    'insert-left': { type: 'insert-column', col, side: 'left' },
    'insert-right': { type: 'insert-column', col, side: 'right' },
    'delete-row': { type: 'row', row },
    'delete-column': { type: 'column', col },
  }
  closeMenu()
  source.value = editMarkdownTable(source.value, index, edits[action])
  selected.value = undefined
}

/** 菜单分组：增加行列在前，删除当前行列在后；无法删除时说明保留限制。 */
const menuGroups = computed(() => {
  const cell = selected.value
  const table = active.value
  if (!menuOpen.value || !cell || !table) return []
  return [
    [
      { action: 'insert-above' as const, label: '上侧增加一行', hint: '', disabled: false, danger: false },
      { action: 'insert-below' as const, label: '下侧增加一行', hint: '', disabled: false, danger: false },
      { action: 'insert-left' as const, label: '左侧增加一列', hint: '', disabled: false, danger: false },
      { action: 'insert-right' as const, label: '右侧增加一列', hint: '', disabled: false, danger: false },
    ],
    [
      {
        action: 'delete-row' as const,
        label: '删除当前行',
        hint: table.rows.length ? (cell.row === 0 ? '下一行将成为表头' : '') : '至少保留一行',
        disabled: !table.rows.length,
        danger: true,
      },
      {
        action: 'delete-column' as const,
        label: '删除当前列',
        hint: table.headers.length > 1 ? '' : '至少保留一列',
        disabled: table.headers.length <= 1,
        danger: true,
      },
    ],
  ]
})

/** 收起菜单，不改动当前选中单元格。 */
function closeMenu() {
  menuOpen.value = false
}

/** 右键单元格：选中它并在指针处打开行列操作菜单；历史记录只读不接管右键。 */
function onCellMenu(event: MouseEvent, index: number, row: number, col: number) {
  if (props.readonly) return
  event.preventDefault()
  selected.value = { index, row, col }
  const rect = (event.currentTarget as HTMLElement).getBoundingClientRect()
  menuPoint.value = { x: event.clientX || rect.left + 8, y: event.clientY || rect.bottom }
  if (menuOpen.value) nextTick(positionMenu)
  else menuOpen.value = true
}

/** 在指针处展开，超出视口时向内收拢，量好位置再显示避免闪动。 */
function positionMenu() {
  const panel = menu.value
  if (!panel) return
  const edge = 8
  const left = Math.max(edge, Math.min(menuPoint.value.x, window.innerWidth - panel.offsetWidth - edge))
  const top = Math.max(edge, Math.min(menuPoint.value.y, window.innerHeight - panel.offsetHeight - edge))
  panel.style.left = `${left}px`
  panel.style.top = `${top}px`
  panel.style.visibility = 'visible'
}

/** 点击菜单外部或滚动工作区时收起，保留菜单内部点击与滚动。 */
function dismissMenu(event: Event) {
  if (!menu.value?.contains(event.target as Node)) closeMenu()
}

/** 把焦点交还右键所点的单元格，键盘操作可以继续编辑。 */
function focusCell(index: number, row: number, col: number) {
  const cell = scroll.value?.querySelectorAll<HTMLTableElement>('table')[index]?.rows[row]?.cells[col]
  cell?.querySelector<HTMLInputElement>('input')?.focus({ preventScroll: true })
}

/** Esc / Tab 只收起菜单并回到单元格，不触发输入框自身的取消逻辑。 */
function cancelMenu() {
  const cell = selected.value
  closeMenu()
  if (cell) nextTick(() => focusCell(cell.index, cell.row, cell.col))
}

/** 菜单内方向键循环移动焦点，跳过不可用项。 */
function onMenuKey(event: KeyboardEvent) {
  if (event.key === 'Escape' || event.key === 'Tab') {
    event.preventDefault()
    event.stopPropagation()
    cancelMenu()
    return
  }
  if ((event.key !== 'ArrowDown' && event.key !== 'ArrowUp') || !menu.value?.contains(event.target as Node)) return
  event.preventDefault()
  const items = [...menu.value.querySelectorAll<HTMLButtonElement>('button:enabled')]
  if (!items.length) return
  const index = items.indexOf(document.activeElement as HTMLButtonElement)
  const step = event.key === 'ArrowDown' ? 1 : -1
  items[(index + step + items.length) % items.length].focus()
}

/** 打开时贴住指针并聚焦首个可用项，监听器仅在展开期间存在，切换缓存页或卸载时回收。 */
watch(menuOpen, (visible, _, cleanup) => {
  if (!visible) return
  positionMenu()
  menu.value?.querySelector<HTMLButtonElement>('button:enabled')?.focus({ preventScroll: true })
  document.addEventListener('pointerdown', dismissMenu, true)
  document.addEventListener('scroll', dismissMenu, true)
  document.addEventListener('keydown', onMenuKey, true)
  window.addEventListener('resize', closeMenu)
  window.addEventListener('blur', closeMenu)
  cleanup(() => {
    document.removeEventListener('pointerdown', dismissMenu, true)
    document.removeEventListener('scroll', dismissMenu, true)
    document.removeEventListener('keydown', onMenuKey, true)
    window.removeEventListener('resize', closeMenu)
    window.removeEventListener('blur', closeMenu)
  })
}, { flush: 'post' })
watch([editing, () => props.kind], closeMenu)
watch(active, table => { if (!table) closeMenu() })
onDeactivated(closeMenu)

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
      <textarea v-model="source" :readonly="readonly" class="fp-editor" aria-label="LaTeX 源码" spellcheck="false" @wheel="onEditorFontWheel" />
    </template>
    <template v-else>
      <div class="fp-bar">
        <div class="fp-segment" role="group" aria-label="表格显示方式">
          <button class="fp-btn" :aria-pressed="!editing" @click="editing = false">预览</button>
          <button class="fp-btn" :aria-pressed="editing" @click="selected = undefined; editing = true">Markdown</button>
        </div>
        <span v-if="tables.length === 1" class="fp-meta fp-end">{{ tables[0].rows.length + 1 }} 行 × {{ tables[0].headers.length }} 列</span>
        <span v-else-if="tables.length" class="fp-meta fp-end">{{ tables.length }} 张表</span>
      </div>
      <textarea v-if="editing" v-model="source" :readonly="readonly" class="fp-editor" aria-label="Markdown 表格源码" spellcheck="false" @wheel="onEditorFontWheel" />
      <div v-else-if="tables.length" ref="scroll" class="scroll">
        <table v-for="(table, index) in tables" :key="index">
          <caption v-if="tables.length > 1" class="fp-meta">表 {{ index + 1 }} · {{ table.rows.length + 1 }} 行 × {{ table.headers.length }} 列</caption>
          <tbody>
            <tr v-for="(row, r) in [table.headers, ...table.rows]" :key="r">
              <component :is="r === 0 ? 'th' : 'td'" v-for="(cell, c) in row" :key="c"
                :style="{ textAlign: table.aligns[c] || 'left' }"
                :class="{ selected: selected?.index === index && selected.row === r && selected.col === c }"
                @contextmenu="onCellMenu($event, index, r, c)">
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
      <Teleport to="body">
        <div v-if="menuOpen" ref="menu" class="fp-context" role="menu" aria-label="表格编辑"
          @contextmenu.prevent @mousedown.prevent>
          <template v-for="(group, g) in menuGroups" :key="g">
            <div v-if="g" class="fp-context-sep" role="separator"></div>
            <button v-for="item in group" :key="item.action" type="button" role="menuitem"
              :class="{ danger: item.danger }" :disabled="item.disabled" @click="applyMenu(item.action)">
              <span>{{ item.label }}</span>
              <span v-if="item.hint" class="fp-meta">{{ item.hint }}</span>
            </button>
          </template>
        </div>
      </Teleport>
    </template>
  </section>
</template>

<style scoped>
.structured { min-height: 0; flex: 1; display: flex; flex-direction: column; overflow: hidden; }
.formula { flex: 1; overflow: auto; padding: 16px; align-content: center; user-select: text; }
label { padding: 8px 16px 0; border-top: 1px solid var(--fp-line); }
textarea { font: 14px/22px var(--fp-mono); }
.formula, .scroll { animation: fp-reveal var(--fp-enter); }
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
.fp-context {
  position: fixed; z-index: 10010; visibility: hidden; inset: 0 auto auto 0; min-width: 136px;
  padding: 4px; border: 1px solid var(--fp-line); border-radius: var(--fp-panel);
  color: var(--fp-ink); background: var(--fp-sheet); box-shadow: var(--fp-menu-shadow); cursor: default;
}
.fp-context button {
  display: flex; align-items: center; justify-content: space-between; gap: 12px; width: 100%;
  min-height: var(--fp-control); padding: 6px 8px; border: 0; border-radius: var(--fp-radius);
  background: transparent; color: inherit; text-align: left; white-space: nowrap;
}
.fp-context button + button { margin-top: 4px; }
.fp-context-sep { height: 1px; margin: 4px 0; background: var(--fp-line); }
.fp-context button:enabled:is(:hover, :focus-visible) { background: var(--fp-selected); }
.fp-context button.danger:enabled:is(:hover, :focus-visible) { color: var(--fp-error); }
.fp-context button:enabled:active { background: var(--fp-down); }
.fp-context button:disabled { color: var(--fp-muted); }
@media (forced-colors: active) {
  .fp-context button:is(:hover, :focus-visible) { outline: 1px solid Highlight; outline-offset: -1px; }
  .fp-context button:disabled { color: GrayText; }
}
</style>
