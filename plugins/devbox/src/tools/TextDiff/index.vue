<script lang="ts" setup>
import { computed, onUnmounted, ref, watch } from 'vue'
import { ElMessage } from 'element-plus'
import { diffText, unifiedText } from './diff'

const left = ref('')
const right = ref('')
const debouncedLeft = ref('')
const debouncedRight = ref('')
const ignoreCase = ref(false)
const ignoreWhitespace = ref(false)
const ignoreBlank = ref(false)
const viewMode = ref<'side' | 'unified'>('side')

let debounceTimer: ReturnType<typeof setTimeout> | undefined
watch([left, right], () => {
  if (debounceTimer) clearTimeout(debounceTimer)
  debounceTimer = setTimeout(() => {
    debouncedLeft.value = left.value
    debouncedRight.value = right.value
  }, 250)
})
onUnmounted(() => {
  if (debounceTimer) clearTimeout(debounceTimer)
})

const result = computed(() =>
  diffText(debouncedLeft.value, debouncedRight.value, {
    ignoreCase: ignoreCase.value,
    ignoreWhitespace: ignoreWhitespace.value,
    ignoreBlank: ignoreBlank.value,
  })
)
const bothEmpty = computed(() => !debouncedLeft.value && !debouncedRight.value)
const hasDiff = computed(() => !result.value.tooLarge && !result.value.equal && !bothEmpty.value)

function swap() {
  const l = left.value
  left.value = right.value
  right.value = l
}

function clearAll() {
  left.value = ''
  right.value = ''
}

function copyResult() {
  const text = unifiedText(result.value)
  const doCopy = (window as any).ztools?.copyText
    ? Promise.resolve((window as any).ztools.copyText(text))
    : navigator.clipboard.writeText(text)
  doCopy
    .then(() => ElMessage.success({ message: '差异文本已复制', duration: 800 }))
    .catch(() => ElMessage.error({ message: '复制失败', duration: 1000 }))
}

if ((window as any).ztools?.onPluginEnter) {
  ;(window as any).ztools.onPluginEnter(() => {
    try { (window as any).ztools.setExpendHeight(600) } catch (_) {}
  })
}
</script>

<template>
  <div class="text-diff">
    <h2>文本对比</h2>
    <p class="desc">逐行对比两段文本差异，行内差异精确到字符，实时计算、可复制</p>

    <div class="input-grid">
      <div class="input-col">
        <div class="input-label">原始文本</div>
        <el-input
          v-model="left"
          type="textarea"
          :rows="6"
          :autosize="{ minRows: 4, maxRows: 10 }"
          placeholder="粘贴或输入原始文本..."
          resize="vertical"
        />
      </div>
      <div class="input-col">
        <div class="input-label">目标文本</div>
        <el-input
          v-model="right"
          type="textarea"
          :rows="6"
          :autosize="{ minRows: 4, maxRows: 10 }"
          placeholder="粘贴或输入目标文本..."
          resize="vertical"
        />
      </div>
    </div>

    <div class="option-bar">
      <span class="option-label">选项</span>
      <span class="preset-tag" :class="{ active: ignoreCase }" @click="ignoreCase = !ignoreCase">忽略大小写</span>
      <span class="preset-tag" :class="{ active: ignoreWhitespace }" @click="ignoreWhitespace = !ignoreWhitespace">忽略空白</span>
      <span class="preset-tag" :class="{ active: ignoreBlank }" @click="ignoreBlank = !ignoreBlank">忽略空行</span>
      <span class="option-label">视图</span>
      <span class="preset-tag" :class="{ active: viewMode === 'side' }" @click="viewMode = 'side'">并排</span>
      <span class="preset-tag" :class="{ active: viewMode === 'unified' }" @click="viewMode = 'unified'">合并</span>
      <span class="spacer" />
      <el-button link size="small" @click="swap" :disabled="!left && !right">交换</el-button>
      <el-button link size="small" @click="clearAll" :disabled="!left && !right">清空</el-button>
      <el-button link size="small" @click="copyResult" :disabled="!hasDiff">复制差异</el-button>
    </div>

    <div v-if="result.tooLarge" class="limit-warn">
      两份文本行数过多（超过约 2000 行），差异计算暂不支持，请精简后再试
    </div>
    <div v-else-if="bothEmpty" class="empty-hint">在两侧输入或粘贴文本，差异将实时计算</div>
    <div v-else-if="result.equal" class="empty-hint">两段文本没有差异</div>
    <template v-else>
      <div class="stats-bar">
        <span class="stat add">新增 {{ result.stats.insLines }} 行</span>
        <span class="stat del">删除 {{ result.stats.delLines }} 行</span>
        <span class="stat mod">修改 {{ result.stats.modLines }} 行</span>
        <span class="stat-chars">字符 +{{ result.stats.addChars }} / -{{ result.stats.delChars }}</span>
      </div>

      <div v-if="viewMode === 'side'" class="side-view">
        <div v-for="(row, i) in result.rows" :key="i" class="side-row" :class="'k-' + row.kind">
          <span class="ln" :class="{ has: !!row.left }">{{ row.left?.no ?? '' }}</span>
          <span class="code" :class="{ blank: !row.left, has: !!row.left }">
            <template v-if="row.left">
              <template v-if="row.left.segs">
                <span v-for="(s, j) in row.left.segs" :key="j" :class="'seg-' + s.kind">{{ s.text }}</span>
              </template>
              <template v-else>{{ row.left.text }}</template>
            </template>
          </span>
          <span class="ln" :class="{ has: !!row.right }">{{ row.right?.no ?? '' }}</span>
          <span class="code" :class="{ blank: !row.right, has: !!row.right }">
            <template v-if="row.right">
              <template v-if="row.right.segs">
                <span v-for="(s, j) in row.right.segs" :key="j" :class="'seg-' + s.kind">{{ s.text }}</span>
              </template>
              <template v-else>{{ row.right.text }}</template>
            </template>
          </span>
        </div>
      </div>

      <div v-else class="unified-view">
        <div v-for="(r, i) in result.unified" :key="i" class="uni-row" :class="'k-' + r.kind">
          <span class="sign">{{ r.kind === 'del' ? '-' : r.kind === 'ins' ? '+' : ' ' }}</span>
          <span class="ln">{{ r.no }}</span>
          <span class="code">
            <template v-if="r.segs">
              <span v-for="(s, j) in r.segs" :key="j" :class="'seg-' + s.kind">{{ s.text }}</span>
            </template>
            <template v-else>{{ r.text }}</template>
          </span>
        </div>
      </div>
    </template>
  </div>
</template>

<style scoped>
.text-diff { padding: 12px; max-width: 860px; margin: 0 auto; font-size: 13px; }
h2 { margin: 0 0 4px; font-size: 20px; font-weight: 600; }
.desc { color: #909399; margin: 0 0 12px; font-size: 13px; }

.input-grid { display: flex; gap: 8px; margin-bottom: 10px; }
.input-col { flex: 1; min-width: 0; }
.input-label { font-size: 12px; color: #909399; margin-bottom: 4px; }
.input-col :deep(.el-textarea__inner) { font-family: 'Consolas', 'Courier New', monospace; font-size: 13px; line-height: 1.5; }

.option-bar { display: flex; align-items: center; gap: 4px; margin-bottom: 10px; flex-wrap: wrap; }
.option-label { font-size: 12px; color: #909399; white-space: nowrap; margin: 0 4px 0 8px; }
.option-label:first-child { margin-left: 0; }
.preset-tag { display: inline-flex; align-items: center; height: 22px; padding: 0 8px; font-size: 12px; border-radius: 4px; cursor: pointer; border: 1px solid #dcdfe6; color: #606266; background: var(--bg-main, #fff); user-select: none; transition: all 0.15s; }
.preset-tag:hover { border-color: #667eea; color: #667eea; }
.preset-tag.active { border-color: #667eea; background: #667eea; color: #fff; }
.spacer { flex: 1; }
.option-bar :deep(.el-button.is-link) { color: #667eea; padding: 4px 8px; height: auto; font-size: 13px; }
.option-bar :deep(.el-button.is-link:hover) { color: #8ba4f7; }
.option-bar :deep(.el-button.is-link.is-disabled) { color: #909399; }

.limit-warn, .empty-hint { background: var(--bg-card, #f5f7fa); border: 1px dashed var(--border-color, #dcdfe6); border-radius: 8px; padding: 18px; text-align: center; color: #909399; font-size: 13px; }
.limit-warn { color: #e6a23c; border-style: solid; }

.stats-bar { display: flex; align-items: center; gap: 12px; margin-bottom: 8px; flex-wrap: wrap; }
.stat { font-size: 12px; font-weight: 500; }
.stat.add { color: #1a7f37; }
.stat.del { color: #cf222e; }
.stat.mod { color: #9a6700; }
.stat-chars { font-size: 12px; color: #909399; }

.side-view, .unified-view {
  font-family: 'Consolas', 'Courier New', monospace;
  font-size: 12px;
  line-height: 1.6;
  border: 1px solid var(--border-color, #e5e5e5);
  border-radius: 8px;
  overflow: auto;
  max-height: 420px;
  background: var(--bg-main, #fff);
}
.side-view { display: grid; grid-template-columns: 44px 1fr 44px 1fr; }

.side-row { display: contents; }
.side-row .ln, .uni-row .ln {
  padding: 0 6px; text-align: right; color: #909399; font-size: 11px;
  user-select: none; white-space: nowrap;
}
.side-row .code, .uni-row .code { padding: 0 8px; white-space: pre-wrap; word-break: break-all; min-width: 0; }
.side-row .code.blank { background: transparent; }

.side-row.k-del .code.has, .side-row.k-del .ln.has { background: #ffebe9; }
.side-row.k-ins .code.has, .side-row.k-ins .ln.has { background: #e6ffec; }
.side-row.k-mod .code.has, .side-row.k-mod .ln.has { background: #fff8c5; }
.uni-row.k-del { background: #ffebe9; }
.uni-row.k-ins { background: #e6ffec; }
.uni-row .sign { padding: 0 2px 0 8px; user-select: none; white-space: pre; }
.uni-row.k-del .sign { color: #cf222e; font-weight: 600; }
.uni-row.k-ins .sign { color: #1a7f37; font-weight: 600; }

.seg-del { background: rgba(255, 129, 130, 0.45); border-radius: 2px; }
.seg-add { background: rgba(46, 160, 67, 0.3); border-radius: 2px; }

@media (prefers-color-scheme: dark) {
  h2 { color: #e0e0e0; }
  .desc, .input-label, .option-label, .stat-chars { color: #8a8a8a; }
  .preset-tag { border-color: #444; color: #aaa; background: #2c2c2c; }
  .preset-tag:hover { border-color: #8ba4f7; color: #8ba4f7; }
  .preset-tag.active { border-color: #8ba4f7; background: #8ba4f7; color: #fff; }
  .option-bar :deep(.el-button.is-link) { color: #8ba4f7; }
  .option-bar :deep(.el-button.is-link:hover) { color: #b0c4ff; }
  .option-bar :deep(.el-button.is-link.is-disabled) { color: #666; }
  .limit-warn, .empty-hint { background: #2c2c2c; border-color: #444; color: #8a8a8a; }
  .limit-warn { color: #e6a23c; }
  .side-view, .unified-view { border-color: #444; background: #252526; }
  .side-row .ln, .uni-row .ln { color: #6e7681; }
  .side-row.k-del .code.has, .side-row.k-del .ln.has, .uni-row.k-del { background: rgba(248, 81, 73, 0.16); }
  .side-row.k-ins .code.has, .side-row.k-ins .ln.has, .uni-row.k-ins { background: rgba(63, 185, 80, 0.16); }
  .side-row.k-mod .code.has, .side-row.k-mod .ln.has { background: rgba(210, 153, 34, 0.18); }
  .uni-row.k-del .sign { color: #f85149; }
  .uni-row.k-ins .sign { color: #3fb950; }
  .seg-del { background: rgba(248, 81, 73, 0.4); }
  .seg-add { background: rgba(63, 185, 80, 0.35); }
  .stat.add { color: #3fb950; }
  .stat.del { color: #f85149; }
  .stat.mod { color: #d29922; }
}
</style>
