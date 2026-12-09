<script lang="ts" setup>
import { ref, watch } from 'vue'
import { ElMessage } from 'element-plus'
import { Delete, CopyDocument } from '@element-plus/icons-vue'
import { pinyin } from 'pinyin-pro'

interface FormatItem {
  label: string
  lower: string
  upper: string
}

interface CharItem {
  origin: string
  pinyin: string
  isZh: boolean
}

const input = ref('')
const charItems = ref<CharItem[]>([])
const formats = ref<FormatItem[]>([])
let debounceTimer: ReturnType<typeof setTimeout> | null = null

function convert() {
  const text = input.value.trim()
  if (!text) {
    charItems.value = []
    formats.value = []
    return
  }

  const all: CharItem[] = pinyin(text, { type: 'all', toneType: 'none' })
  charItems.value = all.filter(c => c.isZh && c.origin.trim())

  const ps: string[] = pinyin(text, { type: 'array', toneType: 'none' })
  const joined = ps.join('')
  const spaced = ps.join(' ')
  const snake = ps.join('_')
  const kebab = ps.join('-')
  const initials = ps.map(s => s.charAt(0)).join('')

  formats.value = [
    { label: '全拼', lower: joined, upper: joined.toUpperCase() },
    { label: '空格分隔', lower: spaced, upper: spaced.toUpperCase() },
    { label: '下划线', lower: snake, upper: snake.toUpperCase() },
    { label: '短横线', lower: kebab, upper: kebab.toUpperCase() },
    { label: '小驼峰', lower: toCamel(ps, false), upper: toCamel(ps, false) },
    { label: '大驼峰', lower: toCamel(ps, true), upper: toCamel(ps, true) },
    { label: '首字母', lower: initials, upper: initials.toUpperCase() },
  ]
}

function toCamel(ps: string[], capFirst: boolean) {
  return ps.map((s, i) => {
    const capped = s.charAt(0).toUpperCase() + s.slice(1)
    return i === 0 && !capFirst ? s : capped
  }).join('')
}

function copyText(text: string) {
  const doCopy = (window as any).ztools?.copyText
    ? Promise.resolve((window as any).ztools.copyText(text))
    : navigator.clipboard.writeText(text)
  doCopy
    .then(() => ElMessage.success({ message: '已复制到剪贴板', duration: 800 }))
    .catch(() => ElMessage.error({ message: '复制失败', duration: 1000 }))
}

function clear() {
  input.value = ''
  charItems.value = []
  formats.value = []
}

watch(input, () => {
  if (debounceTimer) clearTimeout(debounceTimer)
  debounceTimer = setTimeout(convert, 200)
})
</script>

<template>
  <div class="pinyin-tool">
    <h2>中文转拼音</h2>
    <p class="desc">将中文转换为拼音命名格式，单字大小写点击即复制，全拼、驼峰、下划线、短横线、首字母均提供大小写两种结果</p>

    <div class="input-area">
      <el-input
        v-model="input"
        type="textarea"
        :rows="3"
        placeholder=""
        size="small"
      />
      <div class="input-actions" v-if="input">
        <el-button size="small" @click="clear">
          <el-icon><Delete /></el-icon>
          清空
        </el-button>
      </div>
    </div>

    <h3 class="section-title" v-if="charItems.length">单字拼音</h3>
    <div class="char-list" v-if="charItems.length">
      <div v-for="(c, i) in charItems" :key="i" class="char-item">
        <span class="char-origin">{{ c.origin }}</span>
        <span class="char-py" title="点击复制小写" @click="copyText(c.pinyin)">{{ c.pinyin }}</span>
        <span class="char-py upper" title="点击复制大写" @click="copyText(c.pinyin.toUpperCase())">{{ c.pinyin.toUpperCase() }}</span>
      </div>
    </div>

    <h3 class="section-title" v-if="formats.length">命名格式</h3>
    <div class="format-list" v-if="formats.length">
      <div v-for="item in formats" :key="item.label" class="format-item">
        <span class="format-label">{{ item.label }}</span>
        <div class="format-values">
          <span class="value-chip" @click="copyText(item.lower)">
            <span v-if="item.lower !== item.upper" class="chip-tag">小写</span>{{ item.lower }}
            <el-icon class="chip-copy"><CopyDocument /></el-icon>
          </span>
          <span v-if="item.lower !== item.upper" class="value-chip" @click="copyText(item.upper)">
            <span class="chip-tag">大写</span>{{ item.upper }}
            <el-icon class="chip-copy"><CopyDocument /></el-icon>
          </span>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.pinyin-tool {
  padding: 12px;
  max-width: 600px;
  margin: 0 auto;
  font-size: 13px;
}

h2 {
  margin: 0 0 4px;
  font-size: 20px;
  font-weight: 600;
}

.desc {
  color: #909399;
  margin: 0 0 16px;
  font-size: 13px;
}

.input-area {
  margin-bottom: 16px;
}

.input-actions {
  display: flex;
  justify-content: flex-end;
  margin-top: 8px;
}

.section-title {
  margin: 16px 0 8px;
  font-size: 13px;
  font-weight: 600;
  color: #909399;
}

.char-list {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.char-item {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 2px;
  padding: 8px 10px;
  background: var(--bg-card, #fff);
  border: 1px solid var(--border-color, #e5e5e5);
  border-radius: 6px;
  min-width: 58px;
}

.char-origin {
  font-size: 15px;
  font-weight: 600;
  color: var(--text-primary, #333);
}

.char-py {
  font-family: 'Consolas', 'Courier New', monospace;
  font-size: 12px;
  padding: 1px 6px;
  border-radius: 4px;
  cursor: pointer;
  color: var(--text-primary, #333);
  transition: background 0.15s;
  user-select: none;
}

.char-py.upper {
  color: #667eea;
}

.char-py:hover {
  background: var(--bg-hover, #f5f7ff);
}

.format-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.format-item {
  display: flex;
  align-items: center;
  padding: 6px 12px;
  background: var(--bg-card, #fff);
  border: 1px solid var(--border-color, #e5e5e5);
  border-radius: 6px;
  gap: 12px;
}

.format-label {
  flex-shrink: 0;
  width: 64px;
  color: #909399;
  font-size: 12px;
}

.format-values {
  flex: 1;
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.value-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  max-width: 100%;
  padding: 4px 10px;
  background: var(--bg-hover, #f5f7ff);
  border: 1px solid var(--border-color, #e5e5e5);
  border-radius: 6px;
  font-family: 'Consolas', 'Courier New', monospace;
  font-size: 13px;
  color: var(--text-primary, #333);
  cursor: pointer;
  transition: border-color 0.15s, background 0.15s;
  word-break: break-all;
}

.value-chip:hover {
  border-color: #667eea;
}

.chip-tag {
  flex-shrink: 0;
  font-size: 11px;
  font-family: system-ui, sans-serif;
  color: #909399;
}

.chip-copy {
  flex-shrink: 0;
  font-size: 12px;
  color: #667eea;
  opacity: 0;
  transition: opacity 0.15s;
}

.value-chip:hover .chip-copy {
  opacity: 1;
}

@media (prefers-color-scheme: dark) {
  .char-item {
    background: #2c2c2c;
    border-color: #444;
  }

  .char-origin {
    color: #e0e0e0;
  }

  .char-py {
    color: #ddd;
  }

  .char-py.upper {
    color: #8ba4f7;
  }

  .char-py:hover {
    background: #363640;
  }

  .section-title {
    color: #8a8a8a;
  }

  .format-item {
    background: #2c2c2c;
    border-color: #444;
  }

  .value-chip {
    background: #363640;
    border-color: #555;
    color: #ddd;
  }

  .value-chip:hover {
    border-color: #8ba4f7;
  }

  .chip-tag {
    color: #909399;
  }

  .chip-copy {
    color: #8ba4f7;
  }

  h2 {
    color: #e0e0e0;
  }

  .desc {
    color: #8a8a8a;
  }
}
</style>
