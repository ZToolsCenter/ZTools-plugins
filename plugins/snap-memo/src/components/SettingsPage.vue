<script setup lang="ts">
/**
 * 设置页：每项一句话说明，修改即时生效（store 内直接持久化）。
 * 外观：明暗模式（跟随系统/亮色/暗色）+ 界面风格（五套皮肤，与明暗正交）+ 密度 + 展示模式
 * + 基准字体大小（滑杆 12~20px：拖动时切到列表实时预览真实效果，松开返回设置页）。
 * 皮肤选择器是缩略预览：每个小样用自身的 data-skin / data-theme 渲染，直接看到该皮肤的
 * 纸色、边框粗细、圆角与选中态，不靠文字猜。
 * 图片 OCR：开关。识别走 ZTools「提供商」中设为默认的 OCR 提供商（宿主 ztools.ocr）。
 * 智能快捷复制：总开关 + 各识别类型开关
 * + 地址识别模型（本地 addr_extractor.node，首次启用「地址」类型时下载到 pluginData；
 *   下载/校验期间「地址」开关只算「已开启待生效」，停在半途转圈，就绪后才完全展开）。
 * 序号快贴：修饰键和禁用名单共用于首页、编辑页。键盘子页打开时保留主设置页的滚动位置。
 */
import { platform } from '../platform'
import { nextTick, onBeforeUnmount, ref } from 'vue'
import QuickKeysPage from './QuickKeysPage.vue'
import type { AppStore } from '../store/appStore'
import { ANIMATION_SPEED_MAX, ANIMATION_SPEED_MIN, BASE_FONT_MAX, BASE_FONT_MIN } from '../core/sanitize'
import { QUICK_KEY_MODIFIERS, SKINS, type SkinId } from '../core/types'
import { enabledQuickKeys, quickModifierKeyLabel } from '../core/quickKeys'
import { SMART_COPY_TYPES, SMART_COPY_TYPE_LABEL_KEY, type SmartCopyType } from '../core/smartCopy/types'
import { t } from '../i18n'

// 两种语言始终显示各自的本名，方便切回熟悉的界面。
const languages = { 'zh-CN': '简体中文', 'en-US': 'English' } as const

const props = defineProps<{ store: AppStore }>()
const keyboardOpen = ref(false)
const keyboardRef = ref<InstanceType<typeof QuickKeysPage> | null>(null)
const viewKeysRef = ref<HTMLButtonElement | null>(null)

/** Esc 先取消拖动，再返回原设置行并恢复焦点。子页未打开时交给全局返回。 */
function closeKeyboard(): boolean {
  if (!keyboardOpen.value) return false
  if (keyboardRef.value?.cancelDrag()) return true
  keyboardOpen.value = false
  void nextTick(() => viewKeysRef.value?.focus({ preventScroll: true }))
  return true
}

defineExpose({ closeKeyboard })

// ---- 基准字体大小滑杆：拖动即切到列表实时预览，松开回设置页 ----

const baseFont = ref(props.store.state.settings.baseFontSize)
/** 拖动/键盘调整中（预览态）：滑杆按下置位，pointerup / 焦点离开 / Esc 结束。 */
const fontDragging = ref(false)
const fontSliderRef = ref<HTMLInputElement | null>(null)

/** 更新基准字号（store 即时持久化 + App.vue 写缩放变量，全站字号同步变化）。 */
function setBaseFont(v: number): void {
  baseFont.value = Math.min(BASE_FONT_MAX, Math.max(BASE_FONT_MIN, Math.round(v)))
  props.store.actions.updateSetting('baseFontSize', baseFont.value)
}

/**
 * 滑杆拇指中心的屏幕坐标（viewport px）：预览层把它当作「被拖动滑块」的起点，
 * 飞行到预览首页顶部正中心（anime.js，见 App.vue）。拇指 14px、轨道实宽取 rect，
 * 中心 x 在 [7, width-7] 内随当前值线性移动（与原生 range 的拇指行程一致）。
 */
function sliderThumbPoint(): { x: number; y: number } | undefined {
  const rect = fontSliderRef.value?.getBoundingClientRect()
  if (!rect) return undefined
  const range = BASE_FONT_MAX - BASE_FONT_MIN
  const ratio = range > 0 ? (baseFont.value - BASE_FONT_MIN) / range : 0
  return {
    x: rect.left + 7 + ratio * (rect.width - 14),
    y: rect.top + rect.height / 2
  }
}

/** 按下滑杆：进入预览态（App.vue 把列表整层叠在设置页上实时反映字号），并记录滑块起点。 */
function onFontPointerDown(): void {
  if (fontDragging.value) return
  fontDragging.value = true
  props.store.actions.beginFontPreview(sliderThumbPoint())
}

/** 结束预览：移除叠层回到设置页。 */
function endFontPreview(): void {
  if (!fontDragging.value) return
  fontDragging.value = false
  props.store.actions.endFontPreview()
}

/** Esc 在预览中优先结束预览（收叠层回设置页），不冒泡给全局路由。 */
function onFontKeydown(e: KeyboardEvent): void {
  if (e.key !== 'Escape' || !fontDragging.value) return
  e.preventDefault()
  e.stopPropagation()
  endFontPreview()
  fontSliderRef.value?.focus()
}

// 组件卸载兜底：预览中被切走（如用户在预览层打开别的入口）也要把标记清掉
onBeforeUnmount(() => {
  if (fontDragging.value) {
    fontDragging.value = false
    props.store.actions.endFontPreview()
  }
})

const ocrAvailable = platform.ocr !== null
/** 地址模型依赖宿主 preload（原生模块下载/加载）；浏览器开发态为 null。 */
const addrModelAvailable = platform.addressModel !== null

/** 字节 → MB（一位小数）：设置页体积展示用。 */
function megabytes(bytes: number): string {
  return (bytes / 1048576).toFixed(1)
}

/** 模型状态一句话说明（下载中显示百分比，校验中/加载失败/本平台无产物各说各的）。 */
function addrModelHint(): string {
  const m = props.store.state.addrModel
  if (!addrModelAvailable) return t('smartCopy.addressModelUnavailable')
  // 当前平台-架构在 release 里没有产物（如 win32-arm64 / linux-arm64）：能力整体停用
  if (!m.supported) return t('smartCopy.addressModelUnsupported', { target: m.target })
  if (m.phase === 'downloading') return t('smartCopy.addressModelDownloading', { percent: m.percent })
  // 「校验中」排在 loadError 之前：这一阶段还没收尾，提前报失败会自相矛盾
  if (m.phase === 'verifying') return t('smartCopy.addressModelVerifying')
  if (m.loadError) return t('smartCopy.addressModelLoadFailed', { detail: m.loadError })
  if (m.ready) return t('smartCopy.addressModelReady', { size: megabytes(m.bytes), version: m.version })
  if (m.phase === 'error' && m.error) return t('smartCopy.addressModelDownloadFailed', { detail: m.error })
  return t('smartCopy.addressModelMissing')
}

/** 进度条是否显示：传输中与校验中都属于「安装还没完」。 */
function modelBusy(): boolean {
  const phase = props.store.state.addrModel.phase
  return phase === 'downloading' || phase === 'verifying'
}

/**
 * 该类型开关是否「已开启但还没生效」：地址类型要等本地模型下载并校验完成，
 * 期间开关只停在半途转圈，就绪后才滑到最右（避免「开着却什么也不识别」）。
 */
function isTypePending(type: SmartCopyType): boolean {
  if (type !== 'address') return false
  if (!props.store.state.settings.smartCopy.types.address) return false
  const phase = props.store.state.addrModel.phase
  return phase === 'checking' || phase === 'downloading' || phase === 'verifying'
}

/** 该类型开关是否不可用：地址类型依赖本地模型，本平台没有产物时直接置灰。 */
function isTypeDisabled(type: SmartCopyType): boolean {
  if (type !== 'address') return false
  return !props.store.state.addrModel.supported
}

/** 皮肤 id → 文案键：设置页与预览小样共用。 */
const SKIN_LABEL_KEY: Record<SkinId, string> = {
  graphite: 'settingsPage.skinGraphite',
  wabi: 'settingsPage.skinWabi',
  retro: 'settingsPage.skinRetro',
  brutal: 'settingsPage.skinBrutal',
  sketch: 'settingsPage.skinSketch'
}
</script>

<template>
  <div class="settings-stack">
    <QuickKeysPage v-if="keyboardOpen" ref="keyboardRef" :store="store" @back="closeKeyboard" />
    <section v-show="!keyboardOpen" class="settings" :aria-label="t('settingsPage.title')">
      <h2 class="page-title">{{ t('settingsPage.title') }}</h2>

      <div class="section">
        <h3 class="section-title">{{ t('settingsPage.sectionAppearance') }}</h3>
        <div class="row">
          <span id="language-label" class="row-label">{{ t('settingsPage.language') }}</span>
          <div class="sm-seg" role="group" aria-labelledby="language-label">
            <button
              v-for="(label, locale) in languages"
              :key="locale"
              type="button"
              :lang="locale"
              :class="{ active: store.state.settings.locale === locale }"
              :aria-pressed="store.state.settings.locale === locale"
              @click="store.actions.updateSetting('locale', locale)"
            >
              {{ label }}
            </button>
          </div>
        </div>
        <div class="row">
          <div class="row-text">
            <span class="row-label">{{ t('settingsPage.theme') }}</span>
          </div>
          <div class="sm-seg">
            <button
              v-for="opt in ['system', 'light', 'dark'] as const"
              :key="opt"
              :class="{ active: store.state.settings.themeMode === opt }"
              @click="store.actions.updateSetting('themeMode', opt)"
            >
              {{
                opt === 'system'
                  ? t('settingsPage.themeSystem')
                  : opt === 'light'
                    ? t('settingsPage.themeLight')
                    : t('settingsPage.themeDark')
              }}
            </button>
          </div>
        </div>

        <div class="skin-block">
          <div class="skin-head">
            <span class="row-label">{{ t('settingsPage.skin') }}</span>
            <span class="row-hint">{{ t('settingsPage.skinHint') }}</span>
          </div>
          <div class="skin-grid" role="radiogroup" :aria-label="t('settingsPage.skin')">
            <button
              v-for="skin in SKINS"
              :key="skin"
              class="skin-tile"
              :class="{ active: store.state.settings.skin === skin }"
              role="radio"
              :aria-checked="store.state.settings.skin === skin"
              @click="store.actions.updateSetting('skin', skin)"
            >
              <span
                class="skin-preview"
                :data-skin="skin"
                :data-theme="store.state.dark ? 'dark' : 'light'"
                aria-hidden="true"
              >
                <span class="sp-row"><i /></span>
                <span class="sp-row sel"><i /></span>
                <span class="sp-row"><i /></span>
                <span class="sp-row"><i /></span>
              </span>
              <span class="skin-name">{{ t(SKIN_LABEL_KEY[skin]) }}</span>
            </button>
          </div>
        </div>

        <div class="row">
          <div class="row-text">
            <span class="row-label">{{ t('settingsPage.density') }}</span>
          </div>
          <div class="sm-seg">
            <button
              :class="{ active: store.state.settings.density === 'comfortable' }"
              @click="store.actions.updateSetting('density', 'comfortable')"
            >
              {{ t('settingsPage.densityComfortable') }}
            </button>
            <button
              :class="{ active: store.state.settings.density === 'compact' }"
              @click="store.actions.updateSetting('density', 'compact')"
            >
              {{ t('settingsPage.densityCompact') }}
            </button>
          </div>
        </div>

        <!-- 基准字体大小：拖动时借道列表视图实时预览，松开回到设置页（状态机见 script 顶部） -->
        <div class="row font-row">
          <div class="row-text">
            <span class="row-label">{{ t('settingsPage.baseFontSize') }}</span>
          </div>
          <div class="row-control font-control">
            <input
              ref="fontSliderRef"
              v-model.number="baseFont"
              class="font-slider"
              type="range"
              :min="BASE_FONT_MIN"
              :max="BASE_FONT_MAX"
              step="1"
              :aria-label="t('settingsPage.baseFontSize')"
              :aria-valuetext="`${baseFont} px`"
              @pointerdown="onFontPointerDown"
              @input="setBaseFont(baseFont)"
              @pointerup="endFontPreview"
              @pointercancel="endFontPreview"
              @keydown="onFontKeydown"
              @blur="endFontPreview"
            />
            <span class="font-value" :class="{ previewing: fontDragging }">{{ baseFont }}px</span>
          </div>
        </div>

        <div class="row">
          <div class="row-text">
            <span class="row-label">{{ t('settingsPage.animationSpeed') }}</span>
            <span class="row-hint">{{ t('settingsPage.animationSpeedHint') }}</span>
          </div>
          <div class="row-control font-control">
            <input
              class="font-slider"
              type="range"
              :min="ANIMATION_SPEED_MIN"
              :max="ANIMATION_SPEED_MAX"
              step="0.1"
              :value="store.state.settings.animationSpeed"
              :aria-label="t('settingsPage.animationSpeed')"
              :aria-valuetext="`${store.state.settings.animationSpeed}×`"
              @input="
                store.actions.updateSetting(
                  'animationSpeed',
                  Number(($event.target as HTMLInputElement).value)
                )
              "
            />
            <span class="font-value">{{ store.state.settings.animationSpeed }}×</span>
          </div>
        </div>

        <div class="row">
          <div class="row-text">
            <span class="row-label">{{ t('settingsPage.listMode') }}</span>
          </div>
          <div class="sm-seg">
            <button
              :class="{ active: store.state.settings.listMode === 'brief' }"
              @click="store.actions.updateSetting('listMode', 'brief')"
            >
              {{ t('settingsPage.listModeBrief') }}
            </button>
            <button
              :class="{ active: store.state.settings.listMode === 'full' }"
              @click="store.actions.updateSetting('listMode', 'full')"
            >
              {{ t('settingsPage.listModeFull') }}
            </button>
          </div>
        </div>
      </div>

      <div class="section">
        <h3 class="section-title">{{ t('settingsPage.sectionBehavior') }}</h3>
        <div class="row">
          <div class="row-text">
            <span class="row-label">{{ t('settingsPage.enterAction') }}</span>
            <span class="row-hint">{{ t('settingsPage.enterActionHint') }}</span>
          </div>
          <div class="sm-seg">
            <button
              :class="{ active: store.state.settings.enterAction === 'paste' }"
              @click="store.actions.updateSetting('enterAction', 'paste')"
            >
              {{ t('settingsPage.enterActionPaste') }}
            </button>
            <button
              :class="{ active: store.state.settings.enterAction === 'copy' }"
              @click="store.actions.updateSetting('enterAction', 'copy')"
            >
              {{ t('settingsPage.enterActionCopy') }}
            </button>
          </div>
        </div>

        <div class="row">
          <div class="row-text">
            <span class="row-label">{{ t('settingsPage.quickKeyModifier') }}</span>
            <span class="row-hint" aria-live="polite">
              <strong v-if="store.state.settings.quickKeyModifier === 'shift'" class="shift-hint">
                {{ t('settingsPage.quickKeyModifierShiftHint') }}
              </strong>
              <template v-else>{{ t('settingsPage.quickKeyModifierHint') }}</template>
            </span>
          </div>
          <div class="sm-seg">
            <button
              v-for="opt in QUICK_KEY_MODIFIERS"
              :key="opt"
              :class="{ active: store.state.settings.quickKeyModifier === opt }"
              @click="store.actions.updateSetting('quickKeyModifier', opt)"
            >
              {{ quickModifierKeyLabel(opt, platform.isMac) }}
            </button>
          </div>
        </div>

        <div class="row">
          <div class="row-text">
            <span class="row-label">{{ t('settingsPage.disabledQuickKeys') }}</span>
            <span id="quick-keys-description" class="row-hint">
              {{
                t('settingsPage.disabledQuickKeysHint', {
                  count: enabledQuickKeys(store.state.settings).length
                })
              }}
            </span>
          </div>
          <button
            ref="viewKeysRef"
            type="button"
            class="sm-btn small"
            aria-describedby="quick-keys-description"
            @click="keyboardOpen = true"
          >
            {{ t('settingsPage.viewKeys') }}
          </button>
        </div>

        <div class="row">
          <div class="row-text">
            <span class="row-label">{{ t('settingsPage.sortBy') }}</span>
          </div>
          <div class="sm-seg">
            <button
              v-for="opt in ['smart', 'manual', 'updated', 'created'] as const"
              :key="opt"
              :class="{ active: store.state.settings.sortBy === opt }"
              @click="store.actions.updateSetting('sortBy', opt)"
            >
              {{
                opt === 'smart'
                  ? t('settingsPage.sortBySmart')
                  : opt === 'manual'
                    ? t('settingsPage.sortByManual')
                    : opt === 'updated'
                      ? t('settingsPage.sortByUpdated')
                      : t('settingsPage.sortByCreated')
              }}
            </button>
          </div>
        </div>

        <div class="row">
          <div class="row-text">
            <span class="row-label">{{ t('settingsPage.sensitiveCopyable') }}</span>
            <span class="row-hint">{{ t('settingsPage.sensitiveCopyableHint') }}</span>
          </div>
          <button
            class="sm-switch"
            :class="{ on: store.state.settings.sensitiveCopyable }"
            role="switch"
            :aria-checked="store.state.settings.sensitiveCopyable"
            :aria-label="t('settingsPage.sensitiveCopyable')"
            @click="store.actions.updateSetting('sensitiveCopyable', !store.state.settings.sensitiveCopyable)"
          />
        </div>

        <div class="row">
          <div class="row-text">
            <span class="row-label">{{ t('settingsPage.restoreClipboard') }}</span>
          </div>
          <button
            class="sm-switch"
            :class="{ on: store.state.settings.restoreClipboard }"
            role="switch"
            :aria-checked="store.state.settings.restoreClipboard"
            :aria-label="t('settingsPage.restoreClipboard')"
            @click="store.actions.updateSetting('restoreClipboard', !store.state.settings.restoreClipboard)"
          />
        </div>
      </div>

      <div class="section">
        <h3 class="section-title">{{ t('settingsPage.sectionData') }}</h3>
        <div class="row">
          <div class="row-text">
            <span class="row-label">{{ t('settingsPage.recordUsage') }}</span>
            <span class="row-hint">{{ t('settingsPage.recordUsageHint') }}</span>
          </div>
          <div class="row-control">
            <!-- 清空使用记录影响智能排序数据，与删除操作同一标准：先弹应用内危险确认 -->
            <button
              class="sm-btn small"
              :disabled="!store.state.memos.some((m) => m.useCount > 0)"
              @click="
                store.actions.requestConfirm(
                  t('settingsPage.clearUsageConfirm'),
                  () => store.actions.clearUsage(),
                  { danger: true }
                )
              "
            >
              {{ t('settingsPage.clearUsage') }}
            </button>
            <button
              class="sm-switch"
              :class="{ on: store.state.settings.recordUsage }"
              role="switch"
              :aria-checked="store.state.settings.recordUsage"
              :aria-label="t('settingsPage.recordUsage')"
              @click="store.actions.updateSetting('recordUsage', !store.state.settings.recordUsage)"
            />
          </div>
        </div>

        <div class="row">
          <div class="row-text">
            <span class="row-label">{{ t('settingsPage.imageOcr') }}</span>
            <span class="row-hint">{{
              ocrAvailable ? t('settingsPage.imageOcrHint') : t('settingsPage.ocrUnavailable')
            }}</span>
          </div>
          <button
            class="sm-switch"
            :class="{ on: store.state.settings.imageOcrEnabled }"
            role="switch"
            :aria-checked="store.state.settings.imageOcrEnabled"
            :aria-label="t('settingsPage.imageOcr')"
            :disabled="!ocrAvailable"
            @click="store.actions.updateSetting('imageOcrEnabled', !store.state.settings.imageOcrEnabled)"
          />
        </div>
      </div>

      <div class="section">
        <h3 class="section-title">{{ t('smartCopy.section') }}</h3>

        <div class="row">
          <div class="row-text">
            <span class="row-label">{{ t('smartCopy.masterLabel') }}</span>
            <span class="row-hint">{{ t('smartCopy.masterHint') }}</span>
          </div>
          <button
            class="sm-switch"
            :class="{ on: store.state.settings.smartCopy.enabled }"
            role="switch"
            :aria-checked="store.state.settings.smartCopy.enabled"
            :aria-label="t('smartCopy.section')"
            @click="
              store.actions.patchSmartCopySettings({ enabled: !store.state.settings.smartCopy.enabled })
            "
          />
        </div>

        <div class="smart-type-grid" :class="{ dim: !store.state.settings.smartCopy.enabled }">
          <div v-for="type in SMART_COPY_TYPES" :key="type" class="type-row">
            <span class="type-label">{{ t(SMART_COPY_TYPE_LABEL_KEY[type]) }}</span>
            <button
              class="sm-switch"
              :class="{ on: store.state.settings.smartCopy.types[type], loading: isTypePending(type) }"
              role="switch"
              :aria-checked="store.state.settings.smartCopy.types[type]"
              :aria-busy="isTypePending(type)"
              :aria-label="t(SMART_COPY_TYPE_LABEL_KEY[type])"
              :disabled="!store.state.settings.smartCopy.enabled || isTypeDisabled(type)"
              @click="store.actions.toggleSmartCopyType(type, !store.state.settings.smartCopy.types[type])"
            />
          </div>
        </div>

        <!-- 地址识别模型：不随安装包分发，首次启用「地址」类型时自动下载到 pluginData；
           这里展示体积/进度并提供重试与删除，删除后开关会自动关掉 -->
        <div class="model-block">
          <div class="row model-row">
            <div class="row-text">
              <span class="row-label">{{ t('smartCopy.addressModel') }}</span>
              <span class="row-hint">{{ addrModelHint() }}</span>
              <span
                v-if="!store.state.addrModel.loadError && store.state.addrModel.supported"
                class="row-hint"
              >
                {{ t('smartCopy.addressModelHint') }}
              </span>
            </div>
            <div class="row-control">
              <button
                v-if="store.state.addrModel.phase === 'downloading'"
                class="sm-btn small"
                @click="store.actions.cancelAddrModelDownload()"
              >
                {{ t('smartCopy.addressModelCancel') }}
              </button>
              <template v-else-if="addrModelAvailable && store.state.addrModel.supported">
                <button
                  v-if="store.state.addrModel.ready"
                  class="sm-btn small"
                  @click="store.actions.removeAddrModel()"
                >
                  {{ t('smartCopy.addressModelRemove') }}
                </button>
                <button v-else class="sm-btn small" @click="store.actions.downloadAddrModel()">
                  {{
                    store.state.addrModel.installedVersion || store.state.addrModel.loadError
                      ? t('smartCopy.addressModelRetry')
                      : t('smartCopy.addressModelDownload')
                  }}
                </button>
              </template>
              <!-- 本平台无产物但磁盘上还留着旧文件（历史版本下过）：给个删除入口清理 -->
              <button
                v-else-if="addrModelAvailable && store.state.addrModel.bytes > 0"
                class="sm-btn small"
                @click="store.actions.removeAddrModel()"
              >
                {{ t('smartCopy.addressModelRemove') }}
              </button>
            </div>
          </div>
          <div
            v-if="modelBusy()"
            class="model-progress"
            :class="{ verifying: store.state.addrModel.phase === 'verifying' }"
            role="progressbar"
            :aria-valuenow="store.state.addrModel.percent"
            aria-valuemin="0"
            aria-valuemax="100"
          >
            <span class="model-progress-bar" :style="{ width: `${store.state.addrModel.percent}%` }" />
          </div>
        </div>
      </div>
    </section>
  </div>
</template>

<style scoped>
.settings-stack {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-width: 0;
  min-height: 0;
}

.settings {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 16px 20px 24px;
  display: flex;
  flex-direction: column;
  gap: 0;
}

.page-title {
  font-size: var(--sm-font-l);
  font-weight: 600;
  margin-bottom: 12px;
}

.section {
  display: flex;
  flex-direction: column;
}

/* 分组标题：比行标签更轻，只承担结构 */
.section-title {
  font-size: var(--sm-font-xs);
  font-weight: 600;
  color: var(--sm-text-3);
  margin: 16px 0 2px;
}

.section:first-of-type .section-title {
  margin-top: 4px;
}

.row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 0;
  border-bottom: 1px solid var(--sm-border);
}

.row:last-child {
  border-bottom: none;
}

.row-text {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.row-label {
  font-size: var(--sm-font-m);
}

.row-hint {
  font-size: var(--sm-font-xs);
  color: var(--sm-text-3);
  line-height: 1.45;
}

.shift-hint {
  color: var(--sm-warning-text);
  font-weight: 500;
}

.row-control {
  display: flex;
  align-items: center;
  gap: 10px;
  flex: none;
}

/* ---- 基准字体大小滑杆 ---- */
.font-control {
  gap: 8px;
}

/* 自绘 range：轨道 4px 圆条 + accent 圆钮（WebKit 与 Firefox 两套伪元素）；
   拖动预览期间给钮加一圈外环，强化「正在调节」的活性 */
.font-slider {
  appearance: none;
  -webkit-appearance: none;
  width: 140px;
  height: 20px;
  background: transparent;
}

.font-slider::-webkit-slider-runnable-track {
  height: 4px;
  border-radius: 999px;
  background: var(--sm-border-strong);
}

.font-slider::-webkit-slider-thumb {
  appearance: none;
  -webkit-appearance: none;
  width: 14px;
  height: 14px;
  margin-top: -5px;
  border: none;
  border-radius: 50%;
  background: var(--sm-accent-fill);
  transition: box-shadow var(--sm-dur-fast) var(--sm-ease-out);
}

.font-slider:active::-webkit-slider-thumb {
  box-shadow: 0 0 0 4px var(--sm-accent-soft);
}

.font-slider::-moz-range-track {
  height: 4px;
  border-radius: 999px;
  background: var(--sm-border-strong);
}

.font-slider::-moz-range-thumb {
  width: 14px;
  height: 14px;
  border: none;
  border-radius: 50%;
  background: var(--sm-accent-fill);
}

.font-slider:focus-visible {
  outline: 2px solid var(--sm-accent);
  outline-offset: 2px;
  border-radius: var(--sm-radius-xs);
}

/* 当前值：等宽 + 表格数字，拖动中高亮成 accent 提示「这个数就是生效值」 */
.font-value {
  min-width: 42px;
  font-family: var(--sm-font-mono);
  font-size: var(--sm-font-xs);
  font-variant-numeric: tabular-nums;
  color: var(--sm-text-2);
  text-align: right;
}

.font-value.previewing {
  color: var(--sm-accent-text);
}

/* ---- 界面风格选择器 ----
   五张小样等宽排开：每张是「窗口底 + 三条备忘行」，中间那条按该皮肤的选中态渲染。
   小样自身带 data-skin / data-theme，直接复用 skins.css 的令牌，因此预览与实际效果一致。 */
.skin-block {
  padding: 10px 0 12px;
  border-bottom: 1px solid var(--sm-border);
}

.skin-head {
  display: flex;
  flex-direction: column;
  gap: 2px;
  margin-bottom: 8px;
}

.skin-grid {
  display: grid;
  grid-template-columns: repeat(5, 1fr);
  gap: 8px;
}

.skin-tile {
  display: flex;
  flex-direction: column;
  align-items: stretch;
  gap: 5px;
  padding: 3px;
  border: 1px solid transparent;
  border-radius: var(--sm-radius-s);
  background: transparent;
  transition:
    border-color var(--sm-dur-fast) var(--sm-ease-out),
    background var(--sm-dur-fast) var(--sm-ease-out);
}

.skin-tile:hover {
  background: var(--sm-hover);
}

.skin-tile:active {
  background: var(--sm-active);
}

.skin-tile.active {
  border-color: var(--sm-accent);
  background: var(--sm-accent-soft);
}

.skin-tile:focus-visible {
  outline: 2px solid var(--sm-accent);
  outline-offset: 1px;
}

/* 小样窗口：底色/圆角/边框都取该皮肤的令牌 */
.skin-preview {
  display: flex;
  flex-direction: column;
  gap: 3px;
  padding: 5px;
  border-radius: var(--sm-radius-s);
  background: var(--sm-bg);
  box-shadow: inset 0 0 0 1px var(--sm-border-strong);
}

.sp-row {
  display: flex;
  align-items: center;
  height: 10px;
  padding: 0 3px;
  border-radius: var(--sm-radius-xs);
  background: var(--sm-surface);
  box-shadow: inset 0 0 0 1px var(--sm-border);
}

.sp-row.sel {
  background: var(--sm-select-bg);
  box-shadow: inset 0 0 0 1px var(--sm-select-border);
}

.sp-row i {
  display: block;
  width: 58%;
  height: 2px;
  border-radius: 1px;
  background: var(--sm-text-3);
}

.sp-row.sel i {
  width: 78%;
  background: var(--sm-text);
}

.skin-name {
  font-size: var(--sm-font-xs);
  line-height: 1.2;
  color: var(--sm-text-2);
  text-align: center;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.skin-tile.active .skin-name {
  color: var(--sm-text);
}

/* 智能复制类型开关网格：两列排布，总开关关闭时整体置灰不可点 */
.smart-type-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  column-gap: 24px;
  padding: 4px 0 8px;
  transition: opacity var(--sm-dur-fast) var(--sm-ease-out);
}

.smart-type-grid.dim {
  opacity: 0.45;
}

.type-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 7px 0;
  border-bottom: 1px dashed var(--sm-border);
}

.type-label {
  font-size: var(--sm-font-xs);
}

/* ---- 地址识别模型 ----
   状态行比普通行多一行说明（体积/进度/失败原因），进度条贴在该块底部 */
.model-block {
  padding-bottom: 4px;
  border-bottom: 1px solid var(--sm-border);
}

.model-block .model-row {
  border-bottom: none;
}

.model-progress {
  height: 3px;
  margin: 0 0 8px;
  border-radius: 2px;
  background: var(--sm-hover);
  overflow: hidden;
}

.model-progress-bar {
  display: block;
  height: 100%;
  background: var(--sm-accent);
  transition: width var(--sm-dur-fast) var(--sm-ease-out);
}

/* 校验中：字节已收齐（条满），但安装还没完——让条呼吸起来，别像卡死在 100% */
.model-progress.verifying .model-progress-bar {
  animation: sm-model-verifying var(--sm-dur-pulse) var(--sm-ease-in-out) infinite;
}

@keyframes sm-model-verifying {
  0%,
  100% {
    opacity: 0.3;
  }
  50% {
    opacity: 1;
  }
}
</style>
