<script setup lang="ts">
/**
 * 扫描本机已安装应用
 * 数据来源：开始菜单 + 桌面上的快捷方式（由 preload 的 scanInstalledApps 提供）
 * 选中后批量加入启动台；已经在启动台里的会自动标记并禁选
 */
import { ref, computed, onMounted } from 'vue'
import { pinyin } from 'pinyin-pro'
import type { ScannedApp } from '../types'
import { addItem, state } from '../store/appStore'
import { safeNotify, getWinLaunchApi } from '../composables/useZTools'
import { withTimeout } from '../composables/iconQueue'
import { guessCategory } from '../composables/autoCategory'

const props = defineProps<{
  /** 当前选中的分组：非虚拟分组时，导入的应用直接归入该分组 */
  defaultCategory?: string
}>()

const emit = defineEmits<{
  (e: 'close'): void
}>()

const loading = ref(true)
const apps = ref<ScannedApp[]>([])
const selected = ref<Set<string>>(new Set())
const keyword = ref('')
const failed = ref(false)

// 路径归一化：去空白、统一小写与斜杠，保证不同来源的同一条目能正确判重
function normPath(p?: string) {
  return (p || '').trim().toLowerCase().replace(/\//g, '\\')
}

// 启动台里已有应用的路径集合（用于去重）
const existingPaths = computed(() => {
  const set = new Set<string>()
  state.items.forEach((i) => {
    const p = normPath(i.path)
    if (p) set.add(p)
    const sp = normPath(i.sourcePath)
    if (sp) set.add(sp)
  })
  return set
})

function isAdded(app: ScannedApp) {
  const t = normPath(app.targetPath)
  if (t && existingPaths.value.has(t)) return true
  const l = normPath(app.lnkPath)
  return !!l && existingPaths.value.has(l)
}

// 扫描结果去重：同一目标（含参数）只保留一条，避免列表里出现重复行
function dedupeApps(list: ScannedApp[]): ScannedApp[] {
  const seen = new Set<string>()
  const out: ScannedApp[] = []
  for (const a of list) {
    const key = (a.kind === 'uwp' ? 'uwp|' : 'app|') + normPath(a.targetPath) + '|' + (a.arguments || '')
    if (seen.has(key)) continue
    seen.add(key)
    out.push(a)
  }
  return out
}

// 搜索：名称 / 路径 / 拼音全拼 / 拼音首字母（输入 wx 可匹配微信）
const pyCache = new Map<string, { name: string; full: string; first: string }>()

function pyOf(name: string) {
  const cached = pyCache.get(name)
  if (cached) return cached

  let full = ''
  let first = ''
  if (/[\u4e00-\u9fa5]/.test(name)) {
    try {
      full = pinyin(name, { toneType: 'none', type: 'array' }).join('').toLowerCase()
      first = pinyin(name, { pattern: 'first', toneType: 'none', type: 'array' }).join('').toLowerCase()
    } catch {
      // 拼音库异常时退化为原文匹配
    }
  }

  const entry = { name, full, first }
  pyCache.set(name, entry)
  return entry
}

function matchKeyword(app: ScannedApp, kw: string) {
  if (app.name.toLowerCase().includes(kw)) return true
  if (app.targetPath.toLowerCase().includes(kw)) return true

  const py = pyOf(app.name)
  return py.first.includes(kw) || py.full.includes(kw)
}

const filtered = computed(() => {
  const kw = keyword.value.trim().toLowerCase()
  if (!kw) return apps.value
  return apps.value.filter(a => matchKeyword(a, kw))
})

const selectedCount = computed(() => selected.value.size)
const addedCount = computed(() => apps.value.filter(isAdded).length)

// 目标分组名称（用于底部提示）
const targetCategoryName = computed(() => {
  if (!props.defaultCategory) return ''
  const cat = state.categories.find((c) => c.id === props.defaultCategory)
  return cat ? cat.name : ''
})

async function scan(force = false) {
  const api = getWinLaunchApi()
  if (!api || typeof api.scanInstalledApps !== 'function') {
    loading.value = false
    failed.value = true
    return
  }

  loading.value = true
  failed.value = false
  selected.value = new Set()

  const result = await withTimeout(api.scanInstalledApps(force), 45000)
  apps.value = dedupeApps(Array.isArray(result) ? result : [])
  loading.value = false
  failed.value = apps.value.length === 0
}

onMounted(scan)

function toggle(app: ScannedApp) {
  if (isAdded(app)) return
  const next = new Set(selected.value)
  if (next.has(app.targetPath)) next.delete(app.targetPath)
  else next.add(app.targetPath)
  selected.value = next
}

const selectableFiltered = computed(() => filtered.value.filter((a) => !isAdded(a)))
const allSelected = computed(() =>
  selectableFiltered.value.length > 0 &&
  selectableFiltered.value.every((a) => selected.value.has(a.targetPath))
)

function toggleAll() {
  const next = new Set(selected.value)
  if (allSelected.value) {
    selectableFiltered.value.forEach((a) => next.delete(a.targetPath))
  } else {
    selectableFiltered.value.forEach((a) => next.add(a.targetPath))
  }
  selected.value = next
}

function handleImport() {
  const picked = apps.value.filter((a) => selected.value.has(a.targetPath))
  if (picked.length === 0) {
    safeNotify('请先选择要添加的应用')
    return
  }

  // 导入前再做一次判重：跳过启动台已有的、以及本批次内重复的目标
  const addedKeys = new Set<string>()
  const toAdd = picked.filter((app) => {
    const key = normPath(app.targetPath)
    if (!key) return false
    if (existingPaths.value.has(key) || addedKeys.has(key)) return false
    addedKeys.add(key)
    return true
  })

  if (toAdd.length === 0) {
    safeNotify('选中的应用已在启动台中')
    emit('close')
    return
  }

  toAdd.forEach((app) => {
    const isUwp = app.kind === 'uwp'
    addItem({
      name: app.name,
      path: app.targetPath,
      type: isUwp ? 'uwp' : 'exe',
      icon: app.icon || undefined,
      // 从具体分组进入时统一归入该分组，否则按关键词自动推断
      category: props.defaultCategory || guessCategory(app.name, app.targetPath),
      description: '',
      favorite: false,
      sourcePath: isUwp ? undefined : (app.lnkPath || undefined),
      arguments: app.arguments || undefined,
      workingDirectory: app.workingDirectory || undefined,
      iconLocation: app.iconLocation || undefined,
    })
  })

  safeNotify(`已添加 ${toAdd.length} 个应用`)
  emit('close')
}

function handleBackdropClick(e: MouseEvent) {
  if ((e.target as HTMLElement).classList.contains('modal-backdrop')) emit('close')
}
</script>

<template>
  <div class="modal-backdrop" @click="handleBackdropClick">
    <div class="scan-modal animate-scaleIn">
      <div class="modal-header">
        <h3>扫描本机已安装应用</h3>
        <button class="close-btn" @click="emit('close')">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
            <path d="M18 6 6 18M6 6l12 12" />
          </svg>
        </button>
      </div>

      <div class="modal-body">
        <!-- 加载中 -->
        <div v-if="loading" class="scan-status">
          <span class="spinner-large"></span>
          <p>正在扫描开始菜单与桌面快捷方式...</p>
        </div>

        <!-- 无结果 -->
        <div v-else-if="apps.length === 0" class="scan-status">
          <p>{{ failed ? '未扫描到可添加的应用' : '没有可用应用' }}</p>
          <button class="btn btn-secondary-sm" @click="scan(true)">重新扫描</button>
        </div>

        <!-- 列表 -->
        <template v-else>
          <div class="scan-toolbar">
            <input
              v-model="keyword"
              class="search-input"
              type="text"
              placeholder="搜索名称、路径或拼音首字母（如 wx、blbl）..."
            />
            <button class="btn btn-secondary-sm" @click="scan(true)">重新扫描</button>
          </div>

          <div class="scan-summary">
            <template v-if="keyword.trim()">匹配 {{ filtered.length }} 个 · </template>
            共 {{ apps.length }} 个 · 已添加 {{ addedCount }} 个 · 已选 {{ selectedCount }} 个
          </div>

          <div class="app-list">
            <label
              v-for="app in filtered"
              :key="app.targetPath"
              class="app-row"
              :class="{ added: isAdded(app), checked: selected.has(app.targetPath) }"
            >
              <input
                type="checkbox"
                :checked="selected.has(app.targetPath)"
                :disabled="isAdded(app)"
                @change="toggle(app)"
              />
              <div class="row-info">
                <div class="row-name">
                  {{ app.name }}
                  <span v-if="app.kind === 'uwp'" class="tag-uwp">商店</span>
                  <span v-if="isAdded(app)" class="tag-added">已添加</span>
                </div>
                <div class="row-path truncate" :title="app.targetPath">{{ app.targetPath }}</div>
              </div>
            </label>

            <div v-if="filtered.length === 0" class="empty-tip">没有匹配的应用</div>
          </div>

          <div class="modal-footer">
            <span v-if="targetCategoryName" class="target-hint">
              将导入到「{{ targetCategoryName }}」
            </span>
            <button class="btn btn-secondary-sm" @click="toggleAll">
              {{ allSelected ? '取消全选' : '全选' }}
            </button>
            <button class="btn btn-primary-sm" :disabled="selectedCount === 0" @click="handleImport">
              导入选中 ({{ selectedCount }})
            </button>
          </div>
        </template>
      </div>
    </div>
  </div>
</template>

<style scoped>
.modal-backdrop {
  position: fixed;
  inset: 0;
  background: rgba(0, 0, 0, 0.5);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 1000;
  padding: 20px;
}

.scan-modal {
  background: var(--bg-primary);
  border-radius: var(--radius-lg);
  width: 100%;
  max-width: 560px;
  max-height: 85vh;
  display: flex;
  flex-direction: column;
  box-shadow: var(--shadow-lg);
  overflow: hidden;
}

.modal-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 16px 20px;
  border-bottom: 1px solid var(--border-color);
  flex-shrink: 0;
}

.modal-header h3 {
  font-size: 15px;
  font-weight: 600;
}

.close-btn {
  width: 28px;
  height: 28px;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: var(--radius-sm);
  color: var(--text-secondary);
}

.close-btn:hover {
  background: var(--bg-hover);
  color: var(--text-primary);
}

.modal-body {
  padding: 16px 20px 20px;
  display: flex;
  flex-direction: column;
  min-height: 0;
  flex: 1;
}

.scan-status {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 12px;
  padding: 48px 0;
  color: var(--text-secondary);
  font-size: 13px;
}

.spinner-large {
  width: 28px;
  height: 28px;
  border: 3px solid var(--border-color);
  border-top-color: var(--accent);
  border-radius: 50%;
  animation: spin 0.8s linear infinite;
}

@keyframes spin {
  to { transform: rotate(360deg); }
}

.scan-toolbar {
  display: flex;
  gap: 8px;
  flex-shrink: 0;
}

.search-input {
  flex: 1;
  padding: 8px 12px;
  border: 1px solid var(--border-color);
  border-radius: var(--radius-sm);
  background: var(--bg-secondary);
  color: var(--text-primary);
  font-size: 13px;
}

.search-input:focus {
  border-color: var(--accent);
  outline: none;
}

.scan-summary {
  font-size: 11px;
  color: var(--text-tertiary);
  margin: 10px 0 8px;
  flex-shrink: 0;
}

.app-list {
  flex: 1;
  min-height: 160px;
  max-height: 46vh;
  overflow-y: auto;
  border: 1px solid var(--border-color);
  border-radius: var(--radius-sm);
  background: var(--bg-secondary);
}

.app-row {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px 12px;
  cursor: pointer;
  border-bottom: 1px solid var(--border-color);
}

.app-row:last-child {
  border-bottom: none;
}

.app-row:hover {
  background: var(--bg-hover);
}

.app-row.added {
  opacity: 0.55;
  cursor: not-allowed;
}

.app-row input[type='checkbox'] {
  width: 15px;
  height: 15px;
  accent-color: var(--accent);
  flex-shrink: 0;
  cursor: pointer;
}

.app-row.added input[type='checkbox'] {
  cursor: not-allowed;
}

.row-info {
  min-width: 0;
  flex: 1;
}

.row-name {
  font-size: 13px;
  color: var(--text-primary);
  display: flex;
  align-items: center;
  gap: 6px;
}

.row-path {
  font-size: 10px;
  color: var(--text-tertiary);
  margin-top: 2px;
}

.truncate {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.tag-added {
  font-size: 10px;
  padding: 1px 6px;
  border-radius: 8px;
  background: var(--bg-tertiary);
  color: var(--text-tertiary);
}

.tag-uwp {
  font-size: 10px;
  padding: 1px 6px;
  border-radius: 8px;
  background: var(--accent-light);
  color: var(--accent);
}

.empty-tip {
  padding: 24px;
  text-align: center;
  font-size: 12px;
  color: var(--text-tertiary);
}

.target-hint {
  margin-right: auto;
  font-size: 12px;
  color: var(--text-tertiary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.modal-footer {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
  margin-top: 12px;
  flex-shrink: 0;
}

.btn {
  padding: 7px 14px;
  border-radius: var(--radius-sm);
  font-size: 12px;
  font-weight: 500;
  transition: all var(--transition-fast);
  white-space: nowrap;
}

.btn-primary-sm {
  background: var(--accent);
  color: white;
}

.btn-primary-sm:hover {
  background: var(--accent-hover);
}

.btn-primary-sm:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.btn-secondary-sm {
  background: var(--bg-tertiary);
  color: var(--text-secondary);
  border: 1px solid var(--border-color);
}

.btn-secondary-sm:hover {
  background: var(--bg-hover);
  color: var(--text-primary);
}
</style>
