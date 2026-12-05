<script setup lang="ts">
/**
 * 应用卡片
 * 图标加载策略：
 *   - item.icon 已存在（添加时抓取过）→ 直接用
 *   - 否则走全局并发队列，异步抓取并写回 item.icon，只抓一次
 */
import { ref, computed, watch, onMounted } from 'vue'
import type { LaunchItem } from '../types'
import { toggleFavorite, recordUsage, updateItem } from '../store/appStore'
import { enqueueIconTask } from '../composables/iconQueue'
import { normalizeIconEx, ICON_SPEC_VERSION } from '../composables/iconDisplay'

const ICON_VERSION = ICON_SPEC_VERSION

const props = defineProps<{
  item: LaunchItem
  selected?: boolean
  batchMode?: boolean
  batchSelected?: boolean
}>()

const emit = defineEmits<{
  (e: 'launch'): void
  (e: 'contextmenu', event: MouseEvent): void
  (e: 'toggle-select'): void
}>()

const iconUrl = ref<string | null>(null)
const iconLight = ref(false)
const iconLoading = ref(false)

/**
 * 图标统一规格（参考 Windows 开始菜单 / PowerToys Run 的做法）：
 * 首次显示时把图标规范化为「正方形画布 + 内容占比 80%」，写回数据并打版本号；
 * 之后直接使用存储好的图标，渲染时不再裁剪或缩放，保证大小一致且清晰。
 */
async function applyIcon(raw: string) {
  // 已按统一规格处理且数据没有变化，直接使用
  if (props.item.iconVersion === ICON_VERSION && raw === props.item.icon) {
    iconUrl.value = raw
    iconLight.value = !!props.item.iconLight
    return
  }

  const info = await normalizeIconEx(raw, true)
  iconUrl.value = info.url
  iconLight.value = info.light

  updateItem(props.item.id, {
    icon: info.url,
    iconVersion: ICON_VERSION,
    iconLight: info.light,
  })
}

async function loadIcon() {
  // 已有图标直接用
  if (props.item.icon) {
    await applyIcon(props.item.icon)
    iconLoading.value = false
    return
  }

  // 无路径不取图标
  if (!props.item.path) return

  // 商店应用（UWP）：数据里没有图标时按 AUMID 兜底获取
  if (props.item.type === 'uwp') {
    const api = window.winlaunchApi
    if (!api || typeof api.getUwpIcon !== 'function') return

    iconLoading.value = true
    const icon = await enqueueIconTask(() => api.getUwpIcon(props.item.path))
    iconLoading.value = false

    if (icon) {
      // applyIcon 内部会把规范化后的图标写回数据
      await applyIcon(icon)
    }
    return
  }

  const api = window.winlaunchApi
  if (!api) return

  const isUrl = props.item.type === 'url'
  if (isUrl) {
    if (typeof api.getUrlIcon !== 'function') return
  } else if (typeof api.getFileIcon !== 'function') {
    return
  }

  iconLoading.value = true
  // 快捷方式自带 IconLocation 时优先用它（如 Chrome PWA 的图标在 .ico 里，
  // 直接取 chrome_proxy.exe 会拿不到图标）
  const iconSource = props.item.iconLocation || props.item.path
  const icon = await enqueueIconTask(() =>
    isUrl ? api.getUrlIcon(props.item.path) : api.getFileIcon(iconSource)
  )
  // 组件可能已卸载或 item 已换路径，这里直接赋值是安全的（ref 仍存在）
  iconLoading.value = false

  if (icon) {
    // applyIcon 内部会把规范化后的图标写回数据，下次打开不再重复抓取
    await applyIcon(icon)
  }
}

onMounted(loadIcon)
watch(() => props.item.path, loadIcon)
watch(() => props.item.icon, (val) => {
  if (val && val !== iconUrl.value) applyIcon(val)
})

function handleClick() {
  // 批量模式下点击仅切换选中，不计入使用次数
  if (props.batchMode) {
    emit('toggle-select')
    return
  }
  recordUsage(props.item.id)
  emit('launch')
}

function handleFavorite(e: MouseEvent) {
  e.stopPropagation()
  toggleFavorite(props.item.id)
}

function handleRightClick(e: MouseEvent) {
  e.preventDefault()
  emit('contextmenu', e)
}

const iconBgColor = computed(() => {
  const colors: Record<string, string> = {
    exe: 'linear-gradient(135deg, #6366f1, #8b5cf6)',
    lnk: 'linear-gradient(135deg, #0ea5e9, #06b6d4)',
    file: 'linear-gradient(135deg, #f59e0b, #f97316)',
    folder: 'linear-gradient(135deg, #eab308, #f59e0b)',
    url: 'linear-gradient(135deg, #10b981, #059669)',
    uwp: 'linear-gradient(135deg, #0ea5e9, #6366f1)',
  }
  return colors[props.item.type] || colors.file
})

// 有图标时容器透明；纯白图标改用深色底衬，避免在浅色主题下看不见
const wrapStyle = computed(() => {
  if (!iconUrl.value) return { background: iconBgColor.value }
  return iconLight.value ? {} : { background: 'transparent' }
})
</script>

<template>
  <div
    class="app-card"
    :class="{ selected: selected, favorite: item.favorite, 'batch-selected': batchSelected }"
    @click="handleClick"
    @contextmenu="handleRightClick"
  >
    <div
      class="card-icon-wrap"
      :class="{ 'icon-light-bg': iconLight && iconUrl }"
      :style="wrapStyle"
    >
      <div v-if="iconLoading && !iconUrl" class="icon-loading">
        <div class="spinner"></div>
      </div>

      <img
        v-else-if="iconUrl"
        :src="iconUrl"
        class="card-icon card-icon-fade"
        decoding="async"
        draggable="false"
        @error="iconUrl = null"
      />

      <svg v-else class="card-icon fallback-icon" width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="white" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
        <template v-if="item.type === 'folder'">
          <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" />
        </template>
        <template v-else-if="item.type === 'url'">
          <circle cx="12" cy="12" r="10" />
          <path d="M2 12h20" />
          <path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z" />
        </template>
        <template v-else>
          <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
          <polyline points="14 2 14 8 20 8" />
        </template>
      </svg>

      <button v-if="item.favorite" class="favorite-badge" title="取消收藏" @click="handleFavorite">
        <svg width="10" height="10" viewBox="0 0 24 24" fill="currentColor">
          <path d="M12 2l3.09 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14 2 9.27l6.91-1.01L12 2z"/>
        </svg>
      </button>
    </div>

    <div class="card-info">
      <div class="card-name truncate" :title="item.name">{{ item.name }}</div>
    </div>
  </div>
</template>

<style scoped>
.app-card {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  padding: 12px 6px 10px;
  border-radius: var(--radius-lg);
  background: transparent;
  border: 1px solid transparent;
  box-shadow: none;
  cursor: pointer;
  transition:
    transform var(--transition-normal),
    box-shadow var(--transition-normal),
    background var(--transition-fast),
    border-color var(--transition-fast);
  position: relative;
  user-select: none;
  animation: cardIn 260ms cubic-bezier(0.2, 0.8, 0.2, 1) backwards;
}

.app-card:hover {
  transform: translateY(-3px);
  background: var(--bg-card);
  border-color: var(--border-color);
  box-shadow: var(--shadow-lg);
}

.app-card:active {
  transform: translateY(-1px) scale(0.985);
}

.app-card.selected {
  background: var(--bg-card);
  border-color: var(--accent);
  box-shadow: 0 0 0 2px var(--accent-soft), var(--shadow-md);
}

/* 批量选中 */
.app-card.batch-selected {
  background: var(--bg-card);
  border-color: var(--accent);
  box-shadow: 0 0 0 2px var(--accent);
}

.app-card.batch-selected::before {
  content: '';
  position: absolute;
  left: 8px;
  top: 8px;
  width: 14px;
  height: 14px;
  border-radius: 50%;
  background: var(--accent);
  box-shadow: 0 0 0 2px var(--bg-card);
  z-index: 2;
}

/* 拖拽排序 */
.app-card.dragging {
  opacity: 0.4;
  transform: scale(0.96);
}

.app-card.drop-before {
  box-shadow: inset 0 3px 0 var(--accent);
}

.app-card.drop-after {
  box-shadow: inset 0 -3px 0 var(--accent);
}

.card-icon-wrap {
  width: var(--icon-box);
  height: var(--icon-box);
  border-radius: var(--radius-lg);
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  position: relative;
  overflow: hidden;
}

.card-icon {
  width: var(--icon-size);
  height: var(--icon-size);
  object-fit: contain;
  image-rendering: auto;
  position: relative;
  z-index: 1;
}

/* 纯白图标（如 ChatGPT）在浅色背景上不可见，需要深色底衬。
 * 底衬尺寸必须与其它图标的内容区一致（约 --icon-size 的 84%），
 * 否则深色方块会占满整个容器，看起来比其它图标大一圈。 */
.icon-light-bg::before {
  content: '';
  position: absolute;
  left: 50%;
  top: 50%;
  transform: translate(-50%, -50%);
  width: calc(var(--icon-size) * 0.84);
  height: calc(var(--icon-size) * 0.84);
  border-radius: 24%;
  background: linear-gradient(135deg, #3b4049, #22262d);
  z-index: 0;
}

/* 图标出现时轻微淡入，避免生硬跳变 */
@keyframes iconFadeIn {
  from { opacity: 0; }
  to { opacity: 1; }
}

.card-icon-fade {
  animation: iconFadeIn 160ms ease-out;
}

.fallback-icon { opacity: 0.92; }

.icon-loading {
  width: var(--icon-box);
  height: var(--icon-box);
  display: flex; align-items: center; justify-content: center;
}

.spinner {
  width: 18px; height: 18px;
  border: 2px solid var(--border-strong);
  border-top-color: var(--accent);
  border-radius: 50%;
  animation: spin 0.8s linear infinite;
}

@keyframes spin { to { transform: rotate(360deg); } }

.favorite-badge {
  position: absolute;
  top: -3px; right: -3px;
  width: 18px; height: 18px;
  display: flex; align-items: center; justify-content: center;
  background: linear-gradient(135deg, #fbbf24, #f59e0b);
  border-radius: 50%;
  color: #fff;
  z-index: 2;
  box-shadow: 0 2px 6px rgba(245, 158, 11, 0.45);
  transition: transform var(--transition-fast);
}

.favorite-badge:hover {
  transform: scale(1.12);
}

.card-info { width: 100%; text-align: center; }

.card-name {
  font-size: 12.5px;
  font-weight: 600;
  letter-spacing: -0.01em;
  color: var(--text-primary);
  line-height: 1.3;
  max-width: 100%;
}
</style>
