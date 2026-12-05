<script setup lang="ts">
/**
 * 设置面板
 */
import { ref } from 'vue'
import { state, clearHistory, exportData, importData, updateItem, removeItems, organizeItems } from '../store/appStore'
import { safeNotify, storage, getWinLaunchApi } from '../composables/useZTools'
import { withTimeout } from '../composables/iconQueue'
import type { LaunchItem } from '../types'

const emit = defineEmits<{
  (e: 'close'): void
}>()

const importError = ref('')

function handleExport() {
  try {
    const data = exportData()
    const json = JSON.stringify(data, null, 2)

    // 下载为文件
    const blob = new Blob([json], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `winlaunch-backup-${new Date().toISOString().slice(0, 10)}.json`
    document.body.appendChild(a)
    a.click()
    document.body.removeChild(a)
    URL.revokeObjectURL(url)

    safeNotify('数据已导出')
  } catch (e: any) {
    safeNotify(`导出失败: ${e.message}`)
  }
}

function handleImportClick() {
  const input = document.createElement('input')
  input.type = 'file'
  input.accept = '.json'
  input.onchange = (e) => {
    const file = (e.target as HTMLInputElement).files?.[0]
    if (!file) return

    const reader = new FileReader()
    reader.onload = () => {
      try {
        const data = JSON.parse(reader.result as string)
        const result = importData(data)
        safeNotify(result.message)
        if (!result.success) {
          importError.value = result.message
        } else {
          importError.value = ''
        }
      } catch (err: any) {
        safeNotify(`导入失败: ${err.message}`)
      }
    }
    reader.readAsText(file)
  }
  input.click()
}

function handleClearHistory() {
  if (confirm('确定清空所有历史记录？此操作不可撤销。')) {
    clearHistory()
    safeNotify('历史记录已清空')
  }
}

// 检查失效应用（路径已不存在）
function handleCheckMissing() {
  const api = getWinLaunchApi()
  if (!api || typeof api.pathExists !== 'function') {
    safeNotify('当前环境不支持，请在 ZTools 中使用')
    return
  }

  const missing = state.items.filter(item =>
    item.type !== 'url' && item.type !== 'uwp' && !api.pathExists(item.path)
  )

  if (missing.length === 0) {
    safeNotify('没有发现失效的应用')
    return
  }

  if (confirm(`发现 ${missing.length} 个应用的路径已不存在（可能已卸载或移动），是否从启动台移除？`)) {
    removeItems(missing.map(i => i.id))
    safeNotify(`已移除 ${missing.length} 个失效应用`)
  }
}

// 一键整理：自动分类 + 按分类重排
function handleOrganize() {
  if (state.items.length === 0) {
    safeNotify('启动台还没有应用')
    return
  }
  if (!confirm('将根据应用名称和类型自动分类，并按分类重新排列图标。自建分类中的应用不会被改动，是否继续？')) {
    return
  }
  const result = organizeItems()
  safeNotify(
    result.recategorized > 0
      ? `整理完成：${result.recategorized} 个应用已重新归类`
      : '整理完成：图标已按分类重新排列'
  )
}

// 清理图标磁盘缓存
function handleClearIconCache() {
  const api = getWinLaunchApi()
  if (!api || typeof api.clearIconCache !== 'function') {
    safeNotify('当前环境不支持，请在 ZTools 中使用')
    return
  }
  const result = api.clearIconCache()
  if (result.success) {
    safeNotify(`已清理 ${result.removed} 个图标缓存文件`)
  } else {
    safeNotify(`清理失败: ${result.error || '未知错误'}`)
  }
}

// --------------------------------------------------------------
// 批量重新获取「名称 + 图标」
// 用于修复旧版本保存下来的英文名 / 旧图标（存量数据不会自动更新）
// --------------------------------------------------------------
const refreshing = ref(false)
const refreshProgress = ref({ done: 0, total: 0 })

function baseNameOf(p: string) {
  const last = p.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || p
  return last.replace(/\.[^.]+$/, '')
}

async function handleRefreshMetadata() {
  if (refreshing.value) return
  const api = getWinLaunchApi()
  if (!api) {
    safeNotify('当前环境不支持，请在 ZTools 中使用')
    return
  }

  const targets = state.items.filter(i => i.path)
  if (targets.length === 0) {
    safeNotify('没有可刷新的应用')
    return
  }
  if (!confirm(`将重新获取 ${targets.length} 个应用的名称与图标，手动修改过的名称会被覆盖，是否继续？`)) return

  refreshing.value = true
  refreshProgress.value = { done: 0, total: targets.length }

  for (const item of targets) {
    const patch: Partial<LaunchItem> = {}

    try {
      if (item.sourcePath && item.sourcePath.toLowerCase().endsWith('.lnk')) {
        // .lnk 来源：直接用快捷方式文件名（与桌面一致）
        patch.name = baseNameOf(item.sourcePath)
      } else if (item.type === 'exe') {
        let friendly = ''
        if (typeof api.findShortcutForTarget === 'function') {
          const sc = await withTimeout(api.findShortcutForTarget(item.path), 15000)
          if (sc && sc.lnkName) friendly = sc.lnkName
        }
        if (!friendly && typeof api.getAppDisplayName === 'function') {
          const info = await withTimeout(api.getAppDisplayName(item.path), 15000)
          friendly = (info && (info.fileDescription || info.productName)) || ''
        }
        if (friendly) patch.name = friendly
      }
    } catch { /* ignore */ }

    try {
      // 自定义图标不参与刷新；其余按类型取
      if (!item.customIcon) {
        if (item.type === 'uwp') {
          if (typeof api.getUwpIcon === 'function') {
            const icon = await withTimeout(api.getUwpIcon(item.path), 25000)
            if (icon) patch.icon = icon
          }
        } else if (item.type === 'url') {
          if (typeof api.getUrlIcon === 'function') {
            const icon = await withTimeout(api.getUrlIcon(item.path), 25000)
            if (icon) patch.icon = icon
          }
        } else if (typeof api.getFileIcon === 'function') {
          let icon = await withTimeout(api.getFileIcon(item.iconLocation || item.path), 25000)

          // 目标 exe 没有图标资源时（如 Chrome PWA 的 chrome_proxy.exe），
          // 回到原始快捷方式里取 IconLocation 再试一次
          if (!icon && item.sourcePath && typeof api.getShortcutInfo === 'function') {
            const info = await withTimeout(api.getShortcutInfo(item.sourcePath), 15000)
            if (info && info.iconLocation) {
              icon = await withTimeout(api.getFileIcon(info.iconLocation), 25000)
              if (icon) patch.iconLocation = info.iconLocation
            }
          }

          if (icon) patch.icon = icon
        }
      }
    } catch { /* ignore */ }

    // 换到新图标后清除规格版本号，让卡片按新规格重新处理（统一大小/清晰度）
    if (patch.icon) patch.iconVersion = undefined

    if (Object.keys(patch).length > 0) updateItem(item.id, patch)
    refreshProgress.value.done++
  }

  refreshing.value = false
  safeNotify('名称与图标已刷新')
}

function handleResetAll() {
  if (!confirm('确定重置所有数据？这将删除所有应用、分类和设置。')) return
  if (!confirm('请再次确认：此操作不可撤销！')) return

  storage.remove('winlaunch_items')
  storage.remove('winlaunch_categories')
  storage.remove('winlaunch_history')
  storage.remove('winlaunch_settings')

  safeNotify('数据已重置，请重新打开插件')
  setTimeout(() => window.location.reload(), 500)
}

function handleBackdropClick(e: MouseEvent) {
  if ((e.target as HTMLElement).classList.contains('modal-backdrop')) {
    emit('close')
  }
}
</script>

<template>
  <div class="modal-backdrop" @click="handleBackdropClick">
    <div class="settings-panel animate-scaleIn">
      <div class="panel-header">
        <h3>设置</h3>
        <button class="close-btn" @click="emit('close')">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
            <path d="M18 6 6 18M6 6l12 12" />
          </svg>
        </button>
      </div>

      <div class="panel-body">
        <!-- 外观设置 -->
        <section class="settings-section">
          <h4>外观</h4>

          <div class="setting-row">
            <div class="setting-info">
              <span class="setting-label">主题</span>
              <span class="setting-desc">选择界面的主题模式</span>
            </div>
            <select v-model="state.settings.theme" class="setting-select">
              <option value="auto">跟随系统</option>
              <option value="light">浅色</option>
              <option value="dark">深色</option>
            </select>
          </div>

          <div class="setting-row">
            <div class="setting-info">
              <span class="setting-label">卡片大小</span>
              <span class="setting-desc">调整应用卡片的显示大小</span>
            </div>
            <select v-model="state.settings.gridSize" class="setting-select">
              <option value="small">小</option>
              <option value="medium">中</option>
              <option value="large">大</option>
            </select>
          </div>

          <div class="setting-row">
            <div class="setting-info">
              <span class="setting-label">收藏优先</span>
              <span class="setting-desc">收藏的应用显示在最前面</span>
            </div>
            <label class="switch">
              <input type="checkbox" v-model="state.settings.showFavoritesFirst" />
              <span class="slider"></span>
            </label>
          </div>
        </section>

        <!-- 性能 -->
        <section class="settings-section">
          <h4>性能</h4>

          <div class="setting-row">
            <div class="setting-info">
              <span class="setting-label">图标缓存</span>
              <span class="setting-desc">启用后加速应用图标加载</span>
            </div>
            <label class="switch">
              <input type="checkbox" v-model="state.settings.iconCacheEnabled" />
              <span class="slider"></span>
            </label>
          </div>
        </section>

        <!-- 数据管理 -->
        <section class="settings-section">
          <h4>数据管理</h4>

          <div class="setting-row action-row">
            <div class="setting-info">
              <span class="setting-label">刷新名称与图标</span>
              <span class="setting-desc">
                {{ refreshing ? `正在刷新 ${refreshProgress.done}/${refreshProgress.total}...` : '重新获取所有应用的名称与图标（修复英文名/旧图标）' }}
              </span>
            </div>
            <button class="btn btn-secondary-sm" :disabled="refreshing" @click="handleRefreshMetadata">
              {{ refreshing ? '刷新中' : '刷新' }}
            </button>
          </div>

          <div class="setting-row action-row">
            <div class="setting-info">
              <span class="setting-label">一键整理</span>
              <span class="setting-desc">按名称与类型自动分类，并按分类重新排列图标</span>
            </div>
            <button class="btn btn-secondary-sm" @click="handleOrganize">整理</button>
          </div>

          <div class="setting-row action-row">
            <div class="setting-info">
              <span class="setting-label">检查失效应用</span>
              <span class="setting-desc">找出路径已不存在的应用（程序卸载或移动后）</span>
            </div>
            <button class="btn btn-secondary-sm" @click="handleCheckMissing">检查</button>
          </div>

          <div class="setting-row action-row">
            <div class="setting-info">
              <span class="setting-label">清理图标缓存</span>
              <span class="setting-desc">删除本地缓存的图标，下次加载会重新获取</span>
            </div>
            <button class="btn btn-secondary-sm" @click="handleClearIconCache">清理</button>
          </div>

          <div class="setting-row action-row">
            <div class="setting-info">
              <span class="setting-label">导出数据</span>
              <span class="setting-desc">将所有应用和分类导出为 JSON 文件</span>
            </div>
            <button class="btn btn-primary-sm" @click="handleExport">导出</button>
          </div>

          <div class="setting-row action-row">
            <div class="setting-info">
              <span class="setting-label">导入数据</span>
              <span class="setting-desc">从 JSON 文件恢复应用数据</span>
            </div>
            <button class="btn btn-secondary-sm" @click="handleImportClick">导入</button>
          </div>

          <div class="setting-row action-row">
            <div class="setting-info">
              <span class="setting-label">清空历史记录</span>
              <span class="setting-desc">删除所有启动历史</span>
            </div>
            <button class="btn btn-secondary-sm" @click="handleClearHistory">清空</button>
          </div>

          <div class="setting-row action-row danger-row">
            <div class="setting-info">
              <span class="setting-label">重置全部数据</span>
              <span class="setting-desc">删除所有数据并恢复默认设置</span>
            </div>
            <button class="btn btn-danger-sm" @click="handleResetAll">重置</button>
          </div>

          <div v-if="importError" class="import-error">{{ importError }}</div>
        </section>

        <!-- 关于 -->
        <section class="settings-section">
          <h4>关于</h4>
          <div class="about-info">
            <p><strong>ZapPad</strong> v1.11.2</p>
            <p class="text-muted">Windows 快捷启动台 ZTools 插件</p>
            <p class="text-muted" style="margin-top: 8px;">共 {{ state.items.length }} 个应用 · {{ state.categories.filter(c => !['all','favorites','recent'].includes(c.id)).length }} 个分类 · {{ state.history.length }} 条历史</p>
          </div>
        </section>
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

.settings-panel {
  background: var(--bg-primary);
  border-radius: var(--radius-lg);
  width: 100%;
  max-width: 480px;
  max-height: 85vh;
  overflow-y: auto;
  box-shadow: var(--shadow-lg);
}

.panel-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 16px 24px;
  border-bottom: 1px solid var(--border-color);
  position: sticky;
  top: 0;
  background: var(--bg-primary);
  z-index: 1;
}

.panel-header h3 {
  font-size: 16px;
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

.panel-body {
  padding: 20px 24px;
  display: flex;
  flex-direction: column;
  gap: 24px;
}

.settings-section h4 {
  font-size: 11px;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.5px;
  color: var(--text-tertiary);
  margin-bottom: 12px;
}

.setting-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 10px 0;
  border-bottom: 1px solid var(--border-color);
  gap: 16px;
}

.setting-row:last-child {
  border-bottom: none;
}

.setting-info {
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.setting-label {
  font-size: 13px;
  font-weight: 500;
  color: var(--text-primary);
}

.setting-desc {
  font-size: 11px;
  color: var(--text-tertiary);
}

.setting-select {
  padding: 6px 10px;
  border: 1px solid var(--border-color);
  border-radius: var(--radius-sm);
  background: var(--bg-secondary);
  font-size: 12px;
  color: var(--text-primary);
}

.setting-select:focus {
  border-color: var(--accent);
  outline: none;
}

/* Switch 开关 */
.switch {
  position: relative;
  width: 40px;
  height: 22px;
  flex-shrink: 0;
}

.switch input {
  opacity: 0;
  width: 0;
  height: 0;
}

.slider {
  position: absolute;
  cursor: pointer;
  inset: 0;
  background: var(--bg-tertiary);
  border-radius: 22px;
  transition: background var(--transition-fast);
}

.slider::before {
  content: '';
  position: absolute;
  height: 16px;
  width: 16px;
  left: 3px;
  top: 3px;
  background: white;
  border-radius: 50%;
  transition: transform var(--transition-fast);
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.2);
}

.switch input:checked + .slider {
  background: var(--accent);
}

.switch input:checked + .slider::before {
  transform: translateX(18px);
}

/* 按钮 */
.btn {
  padding: 6px 14px;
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
.btn-primary-sm:hover { background: var(--accent-hover); }

.btn-secondary-sm {
  background: var(--bg-tertiary);
  color: var(--text-secondary);
  border: 1px solid var(--border-color);
}
.btn-secondary-sm:hover {
  background: var(--bg-hover);
  color: var(--text-primary);
}

.btn-danger-sm {
  background: transparent;
  color: var(--danger);
  border: 1px solid var(--danger);
}
.btn-danger-sm:hover {
  background: var(--danger);
  color: white;
}

.import-error {
  margin-top: 8px;
  padding: 8px 12px;
  background: rgba(239, 68, 68, 0.1);
  border: 1px solid var(--danger);
  border-radius: var(--radius-sm);
  font-size: 12px;
  color: var(--danger);
}

.about-info {
  font-size: 12px;
  line-height: 1.6;
}

.text-muted {
  color: var(--text-secondary);
}
</style>
