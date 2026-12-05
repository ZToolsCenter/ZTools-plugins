<script setup lang="ts">
/**
 * 添加/编辑应用弹窗
 * 
 * 修复 .lnk 解析：选完 .lnk 文件后自动读取完整元数据
 * （TargetPath / Description / Arguments / WorkingDirectory），
 * 把 .lnk 的"显示名+描述"作为默认值填入表单，
 * 把 path 替换为解析后的 targetPath，同时保留 sourcePath。
 */
import { ref, computed, watch, onMounted } from 'vue'
import type { LaunchItem, AppItemType } from '../types'
import { addItem, updateItem, state } from '../store/appStore'
import { safeNotify, getWinLaunchApi } from '../composables/useZTools'
import { withTimeout } from '../composables/iconQueue'
import { normalizeIconEx, ICON_SPEC_VERSION } from '../composables/iconDisplay'

const props = defineProps<{
  item: LaunchItem | null
  /** 新建时的默认分类（跟随当前选中的分组） */
  defaultCategory?: string
}>()

const emit = defineEmits<{
  (e: 'close'): void
}>()

const isEdit = computed(() => !!props.item)

// 表单状态
const form = ref({
  name: '',
  path: '',
  type: 'exe' as AppItemType,
  category: props.defaultCategory || 'other',
  description: '',
  favorite: false,
  icon: '' as string | undefined,
  iconVersion: undefined as number | undefined,
  iconLight: false as boolean | undefined,
  customIcon: false,
  // lnk 补充元数据
  sourcePath: '' as string | undefined,
  arguments: '' as string | undefined,
  workingDirectory: '' as string | undefined,
  iconLocation: '' as string | undefined,
})

// 加载/解析中状态
const resolving = ref(false)
// 预览图标是否为浅色（浅色图标需要深色底衬）
const previewLight = ref(false)

async function setPreviewIcon(raw: string, trim: boolean) {
  const info = await normalizeIconEx(raw, trim)
  form.value.icon = info.url
  form.value.iconVersion = ICON_SPEC_VERSION
  form.value.iconLight = info.light
  previewLight.value = info.light
}

// 类型选项
const typeOptions: Array<{ value: AppItemType; label: string }> = [
  { value: 'exe', label: 'EXE 程序' },
  { value: 'lnk', label: '快捷方式' },
  { value: 'file', label: '文件' },
  { value: 'folder', label: '文件夹' },
  { value: 'url', label: '网站 URL' },
  { value: 'uwp', label: 'Windows 应用' },
]

// 回填已有 item
watch(() => props.item, (item) => {
  if (item) {
    form.value = {
      name: item.name,
      path: item.path,
      type: item.type,
      category: item.category,
      description: item.description || '',
      favorite: item.favorite,
      icon: item.icon,
      iconVersion: item.iconVersion,
      iconLight: item.iconLight,
      customIcon: !!item.customIcon,
      sourcePath: item.sourcePath,
      arguments: item.arguments,
      workingDirectory: item.workingDirectory,
      iconLocation: item.iconLocation,
    }
    if (item.icon) setPreviewIcon(item.icon, true)
  }
}, { immediate: true })

onMounted(() => {
  if (!props.item) {
    form.value = { ...form.value, type: 'exe' }
  }
})

// --------------------------------------------------------------
// 路径 → 类型/名称/描述/path 的智能推断（支持 .lnk 解析）
// --------------------------------------------------------------

// 记录"自动填入的名称"，用户手动改过之后就不再覆盖
const lastAutoName = ref('')

function setAutoName(name: string) {
  const current = form.value.name.trim()
  if (!current || current === lastAutoName.value) {
    form.value.name = name
    lastAutoName.value = name
  }
}

function baseNameOf(p: string) {
  const last = p.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || p
  return last.replace(/\.[^.]+$/, '')
}

async function autoDetectFromPath() {
  const raw = form.value.path.trim()
  if (!raw) return
  // 商店应用路径是 AUMID，不参与文件/快捷方式推断
  if (form.value.type === 'uwp') return

  // URL
  if (form.value.type === 'url' || /^https?:\/\//i.test(raw)) {
    form.value.type = 'url'
    form.value.sourcePath = undefined
    form.value.arguments = undefined
    form.value.workingDirectory = undefined
    form.value.iconLocation = undefined
    try {
      const normalized = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`
      setAutoName(new URL(normalized).hostname.replace(/^www\./i, ''))
    } catch {
      setAutoName(raw)
    }
    await refreshIcon()
    return
  }

  const ext = (raw.split('.').pop() || '').toLowerCase()

  // ---- 非 .lnk ----
  if (ext !== 'lnk') {
    if (ext === 'exe') form.value.type = 'exe'
    else if (raw.endsWith('\\') || raw.endsWith('/') || !ext) form.value.type = 'folder'
    else form.value.type = 'file'

    // 清掉旧的 lnk 元数据（用户改了路径）
    form.value.sourcePath = undefined
    form.value.arguments = undefined
    form.value.workingDirectory = undefined
    form.value.iconLocation = undefined

    const api = getWinLaunchApi()
    if (ext === 'exe' && api) {
      // 优先：在桌面 / 开始菜单里找指向该 exe 的快捷方式，用它的名字（与桌面完全一致）
      // 其次：读取 exe 版本信息里的 FileDescription（chrome.exe => Google Chrome）
      resolving.value = true
      let friendly = ''
      if (typeof api.findShortcutForTarget === 'function') {
        const sc = await withTimeout(api.findShortcutForTarget(raw), 15000)
        if (sc && sc.lnkName) friendly = sc.lnkName
      }
      if (!friendly && typeof api.getAppDisplayName === 'function') {
        const info = await withTimeout(api.getAppDisplayName(raw), 15000)
        friendly = (info && (info.fileDescription || info.productName)) || ''
      }
      resolving.value = false
      setAutoName(friendly || baseNameOf(raw))
    } else {
      setAutoName(baseNameOf(raw))
    }

    await refreshIcon()
    return
  }

  // ---- .lnk ----
  resolving.value = true
  const api = getWinLaunchApi()
  try {
    const info = api && typeof api.getShortcutInfo === 'function'
      ? await withTimeout(api.getShortcutInfo(raw), 15000)
      : null

    // 名称：与桌面快捷方式一致 —— 用 .lnk 的文件名
    setAutoName(baseNameOf(raw))

    if (info && info.targetPath) {
      form.value.path = info.targetPath
      form.value.sourcePath = raw
      form.value.arguments = info.arguments || undefined
      form.value.workingDirectory = info.workingDirectory || undefined
      form.value.iconLocation = info.iconLocation || undefined

      const targetExt = (info.targetPath.split('.').pop() || '').toLowerCase()
      form.value.type = targetExt === 'exe' ? 'exe' : (targetExt === 'lnk' ? 'lnk' : 'file')

      if (!form.value.description && info.description) {
        form.value.description = info.description
      }
    } else {
      // 解析失败：保留 .lnk 本身，仍可正常启动
      form.value.path = raw
      form.value.sourcePath = raw
    }
  } catch {
    // 异常不阻塞用户
    setAutoName(baseNameOf(raw))
  } finally {
    resolving.value = false
    await refreshIcon()
  }
}

// 图标（带超时，绝不悬挂）
async function refreshIcon() {
  const api = getWinLaunchApi()
  if (!api || !form.value.path) return
  // 用户自定义过图标，自动获取不覆盖
  if (form.value.customIcon) return
  // 商店应用的路径是 AUMID，按 AUMID 取图标
  if (form.value.type === 'uwp') {
    if (typeof api.getUwpIcon !== 'function') return
    const icon = await withTimeout(api.getUwpIcon(form.value.path), 25000)
    if (icon) await setPreviewIcon(icon, true)
    return
  }

  if (form.value.type === 'url') {
    if (typeof api.getUrlIcon !== 'function') return
    const icon = await withTimeout(api.getUrlIcon(form.value.path), 25000)
    if (icon) await setPreviewIcon(icon, true)
    return
  }

  if (typeof api.getFileIcon !== 'function') return
  // 快捷方式自带 IconLocation 时优先用它（Chrome PWA 等的真实图标在 .ico 里）
  const icon = await withTimeout(api.getFileIcon(form.value.iconLocation || form.value.path), 25000)
  if (icon) await setPreviewIcon(icon, true)
}

// 选择本地图片作为自定义图标
function chooseCustomIcon() {
  const ztools = (window as any).ztools
  if (!ztools?.showOpenDialog) {
    safeNotify('当前环境不支持文件选择')
    return
  }
  const api = getWinLaunchApi()
  if (!api || typeof api.readImageAsDataUrl !== 'function') {
    safeNotify('当前环境不支持读取图片')
    return
  }

  const result = ztools.showOpenDialog({
    title: '选择图标图片',
    properties: ['openFile'],
    filters: [{ name: '图片', extensions: ['png', 'jpg', 'jpeg', 'ico', 'gif', 'webp', 'bmp', 'svg'] }],
  })
  if (!result || !result[0]) return

  api.readImageAsDataUrl(result[0]).then(async (dataUrl) => {
    if (dataUrl) {
      await setPreviewIcon(dataUrl, true)
      form.value.customIcon = true
      safeNotify('已应用自定义图标')
    } else {
      safeNotify('图片读取失败（支持 png/jpg/ico/webp，且不超过 4MB）')
    }
  })
}

// 恢复自动获取图标
async function resetAutoIcon() {
  form.value.customIcon = false
  form.value.icon = ''
  form.value.iconVersion = undefined
  previewLight.value = false
  await refreshIcon()
  if (!form.value.icon) safeNotify('未能自动获取图标，可再手动选择')
}

// --------------------------------------------------------------
// 选择文件 / 文件夹
// --------------------------------------------------------------
function chooseFile() {
  const ztools = (window as any).ztools
  if (!ztools?.showOpenDialog) {
    safeNotify('当前环境不支持文件选择，请手动输入路径')
    return
  }
  const result = ztools.showOpenDialog({
    title: '选择文件或快捷方式',
    properties: ['openFile'],
  })
  if (result && result[0]) {
    form.value.path = result[0]
    autoDetectFromPath() // async，但不 await（让用户立刻看到 UI 变化）
  }
}

function chooseFolder() {
  const ztools = (window as any).ztools
  if (!ztools?.showOpenDialog) {
    safeNotify('当前环境不支持文件夹选择，请手动输入路径')
    return
  }
  const result = ztools.showOpenDialog({
    title: '选择文件夹',
    properties: ['openDirectory'],
  })
  if (result && result[0]) {
    form.value.path = result[0]
    form.value.type = 'folder'
    if (!form.value.name) {
      form.value.name = result[0].split(/[\\/]/).filter(Boolean).pop() || result[0]
    }
    form.value.sourcePath = undefined
    form.value.arguments = undefined
    form.value.workingDirectory = undefined
    refreshIcon()
  }
}

// --------------------------------------------------------------
// 保存
// --------------------------------------------------------------
function handleSave() {
  const f = form.value

  if (!f.name.trim()) { safeNotify('请填写应用名称'); return }
  if (!f.path.trim()) { safeNotify('请填写路径或网址'); return }

  // 非 URL 路径存在性校验
  if (f.type !== 'url') {
    const api = getWinLaunchApi()
    if (api && typeof api.pathExists === 'function' && !api.pathExists(f.path)) {
      if (!confirm('路径不存在，是否仍然保存？')) return
    }
  }

  const payload: Partial<LaunchItem> = {
    name: f.name.trim(),
    path: f.path.trim(),
    type: f.type,
    category: f.category,
    description: f.description.trim() || undefined,
    favorite: f.favorite,
    icon: f.icon,
    iconVersion: f.iconVersion,
    iconLight: f.iconLight,
    customIcon: f.customIcon,
    // lnk 元数据（空值不传，保持数据整洁）
    sourcePath: f.sourcePath?.trim() || undefined,
    arguments: f.arguments?.trim() || undefined,
    workingDirectory: f.workingDirectory?.trim() || undefined,
    iconLocation: f.iconLocation?.trim() || undefined,
  }

  if (isEdit.value && props.item) {
    updateItem(props.item.id, payload)
    safeNotify('已更新')
  } else {
    addItem(payload as any)
    safeNotify('已添加')
  }

  emit('close')
}

function handleBackdropClick(e: MouseEvent) {
  if ((e.target as HTMLElement).classList.contains('modal-backdrop')) emit('close')
}

function handleKeydown(e: KeyboardEvent) {
  if (e.key === 'Escape') emit('close')
  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) handleSave()
}
</script>

<template>
  <div class="modal-backdrop" @click="handleBackdropClick" @keydown="handleKeydown" tabindex="0">
    <div class="modal-content animate-scaleIn">
      <div class="modal-header">
        <h3>{{ isEdit ? '编辑应用' : '添加新应用' }}</h3>
        <button class="close-btn" @click="emit('close')">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
            <path d="M18 6 6 18M6 6l12 12" />
          </svg>
        </button>
      </div>

      <div class="modal-body">
        <!-- 类型选择 -->
        <div class="form-group">
          <label>类型</label>
          <div class="type-picker">
            <button
              v-for="opt in typeOptions" :key="opt.value"
              class="type-btn" :class="{ active: form.type === opt.value }"
              @click="form.type = opt.value"
            >{{ opt.label }}</button>
          </div>
        </div>

        <!-- 名称 -->
        <div class="form-group">
          <label>名称 <span class="required">*</span></label>
          <input v-model="form.name" class="form-input" placeholder="显示名称" maxlength="60" />
        </div>

        <!-- 路径 / URL -->
        <div class="form-group">
          <label>{{ form.type === 'url' ? '网址' : '路径' }} <span class="required">*</span></label>
          <div class="path-input-wrap">
            <input
              v-model="form.path"
              class="form-input"
              :placeholder="form.type === 'url' ? 'https://example.com' : 'C:\\Program Files\\App\\app.exe'"
              @blur="autoDetectFromPath"
            />
            <template v-if="form.type !== 'url'">
              <button class="browse-btn" @click="chooseFolder" v-if="form.type === 'folder'">浏览...</button>
              <button class="browse-btn" @click="chooseFile" v-else>浏览...</button>
            </template>
          </div>
          <!-- 解析状态 -->
          <div v-if="resolving" class="hint resolving">
            <span class="spinner-mini"></span>
            正在解析快捷方式元数据...
          </div>
          <!-- 快捷方式来源提示 -->
          <div v-if="form.sourcePath && form.sourcePath !== form.path" class="hint source">
            来源：{{ form.sourcePath }}
          </div>
        </div>

        <!-- 启动参数（解析出来后自动显示，也可手动改） -->
        <div class="form-group" v-if="form.type !== 'url'">
          <label>启动参数</label>
          <input
            v-model="form.arguments"
            class="form-input"
            placeholder="可选，例如 --arg=value"
          />
        </div>

        <!-- 图标 -->
        <div class="form-group">
          <label>图标</label>
          <div class="icon-row">
            <div class="icon-preview" :class="{ 'icon-preview--light': previewLight && form.icon }">
              <img v-if="form.icon" :src="form.icon" alt="图标" />
              <svg v-else width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <rect x="3" y="3" width="18" height="18" rx="2" />
                <circle cx="8.5" cy="8.5" r="1.5" />
                <polyline points="21 15 16 10 5 21" />
              </svg>
            </div>
            <div class="icon-actions">
              <button class="btn btn-secondary-sm" @click="chooseCustomIcon">选择本地图片</button>
              <button class="btn btn-secondary-sm" @click="resetAutoIcon">恢复自动获取</button>
              <span v-if="form.customIcon" class="icon-hint">当前使用自定义图标</span>
            </div>
          </div>
        </div>

        <!-- 分类 -->
        <div class="form-group">
          <label>分类</label>
          <select v-model="form.category" class="form-select">
            <option
              v-for="cat in state.categories.filter(c => !['all', 'favorites', 'recent'].includes(c.id))"
              :key="cat.id" :value="cat.id"
            >{{ cat.name }}</option>
          </select>
        </div>

        <!-- 描述 -->
        <div class="form-group">
          <label>描述</label>
          <input v-model="form.description" class="form-input" placeholder="可选，简短描述" maxlength="120" />
        </div>

        <!-- 收藏 -->
        <div class="form-group checkbox-group">
          <label class="checkbox-label">
            <input v-model="form.favorite" type="checkbox" />
            <span>加入收藏</span>
          </label>
        </div>
      </div>

      <div class="modal-footer">
        <button class="btn btn-secondary" @click="emit('close')">取消</button>
        <button class="btn btn-primary" @click="handleSave">
          {{ isEdit ? '保存修改' : '添加应用' }}
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.modal-backdrop {
  position: fixed; inset: 0;
  background: rgba(0, 0, 0, 0.5);
  display: flex; align-items: center; justify-content: center;
  z-index: 1000; padding: 20px;
}
.modal-content {
  background: var(--bg-primary);
  border-radius: var(--radius-lg);
  width: 100%; max-width: 460px;
  max-height: 90vh; overflow-y: auto;
  box-shadow: var(--shadow-lg);
}
.modal-header {
  display: flex; align-items: center; justify-content: space-between;
  padding: 16px 20px; border-bottom: 1px solid var(--border-color);
}
.modal-header h3 { font-size: 16px; font-weight: 600; }
.close-btn {
  width: 28px; height: 28px;
  display: flex; align-items: center; justify-content: center;
  border-radius: var(--radius-sm); color: var(--text-secondary);
}
.close-btn:hover { background: var(--bg-hover); color: var(--text-primary); }
.modal-body {
  padding: 16px 20px;
  display: flex; flex-direction: column; gap: 14px;
}
.form-group { display: flex; flex-direction: column; gap: 6px; }
.form-group label { font-size: 12px; font-weight: 500; color: var(--text-secondary); }
.required { color: var(--danger); }
.form-input, .form-select {
  padding: 8px 12px;
  border: 1px solid var(--border-color);
  border-radius: var(--radius-sm);
  background: var(--bg-secondary);
  font-size: 13px;
  transition: border-color var(--transition-fast), box-shadow var(--transition-fast);
}
.form-input:focus, .form-select:focus {
  border-color: var(--accent);
  box-shadow: 0 0 0 3px rgba(99, 102, 241, 0.15);
  background: var(--bg-primary);
}
.path-input-wrap { display: flex; gap: 6px; }
.path-input-wrap .form-input { flex: 1; }
.browse-btn {
  padding: 8px 12px;
  border: 1px solid var(--border-color);
  border-radius: var(--radius-sm);
  background: var(--bg-secondary);
  font-size: 12px;
  color: var(--text-secondary);
  white-space: nowrap;
  transition: all var(--transition-fast);
}
.browse-btn:hover { border-color: var(--accent); color: var(--accent); }
.type-picker { display: flex; flex-wrap: wrap; gap: 6px; }
.type-btn {
  padding: 6px 12px;
  border: 1px solid var(--border-color);
  border-radius: var(--radius-sm);
  background: var(--bg-secondary);
  font-size: 12px;
  color: var(--text-secondary);
  transition: all var(--transition-fast);
}
.type-btn:hover { border-color: var(--accent); }
.type-btn.active { background: var(--accent); border-color: var(--accent); color: white; }

.hint {
  font-size: 11px;
  color: var(--text-tertiary);
  display: flex; align-items: center; gap: 6px;
}
.hint.resolving { color: var(--accent); }
.hint.source {
  color: var(--text-secondary);
  font-family: monospace;
  background: var(--bg-tertiary);
  padding: 4px 8px;
  border-radius: 4px;
  word-break: break-all;
  max-height: 36px;
  overflow: hidden;
  text-overflow: ellipsis;
}

.spinner-mini {
  width: 10px; height: 10px;
  border: 2px solid var(--accent-light);
  border-top-color: var(--accent);
  border-radius: 50%;
  animation: spin 0.8s linear infinite;
}
@keyframes spin { to { transform: rotate(360deg); } }

.checkbox-group { flex-direction: row; align-items: center; }
.checkbox-label {
  display: flex; align-items: center; gap: 8px;
  cursor: pointer; font-size: 13px; color: var(--text-primary);
}
.checkbox-label input { width: 16px; height: 16px; accent-color: var(--accent); }
.modal-footer {
  display: flex; justify-content: flex-end; gap: 10px;
  padding: 14px 20px; border-top: 1px solid var(--border-color);
}
.btn {
  padding: 8px 18px;
  border-radius: var(--radius-sm);
  font-size: 13px; font-weight: 500;
  transition: all var(--transition-fast);
}
.btn-secondary { background: var(--bg-tertiary); color: var(--text-secondary); }
.btn-secondary:hover { background: var(--bg-hover); color: var(--text-primary); }
.btn-primary { background: var(--accent); color: white; }
.btn-primary:hover { background: var(--accent-hover); }

/* 图标选择 */
.icon-row {
  display: flex;
  align-items: center;
  gap: 12px;
}

.icon-preview {
  width: var(--icon-box);
  height: var(--icon-box);
  border-radius: var(--radius-sm);
  border: 1px solid var(--border-color);
  background: var(--bg-secondary);
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--text-tertiary);
  flex-shrink: 0;
  overflow: hidden;
  position: relative;
}

/* 纯白图标需要深色底衬才看得见；底衬尺寸与卡片一致，避免视觉大小偏差 */
.icon-preview--light {
  background: transparent;
  border-color: transparent;
}

.icon-preview--light::before {
  content: '';
  position: absolute;
  left: 50%;
  top: 50%;
  transform: translate(-50%, -50%);
  width: calc(var(--icon-size) * 0.84);
  height: calc(var(--icon-size) * 0.84);
  border-radius: 24%;
  background: linear-gradient(135deg, #3b4049, #22262d);
}

.icon-preview img {
  width: var(--icon-size);
  height: var(--icon-size);
  object-fit: contain;
  image-rendering: -webkit-optimize-contrast;
  position: relative;
  z-index: 1;
}

.icon-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}

.btn-secondary-sm {
  padding: 5px 10px;
  border-radius: var(--radius-sm);
  font-size: 11px;
  background: var(--bg-tertiary);
  color: var(--text-secondary);
  border: 1px solid var(--border-color);
  transition: all var(--transition-fast);
}

.btn-secondary-sm:hover {
  background: var(--bg-hover);
  color: var(--text-primary);
}

.icon-hint {
  font-size: 10px;
  color: var(--accent);
}
</style>
