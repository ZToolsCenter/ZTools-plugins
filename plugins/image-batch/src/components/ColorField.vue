<script setup lang="ts">
import { ref } from 'vue'
import { toast, bridge } from '../store'

const props = defineProps<{
  label: string
  modelValue: string
  /** Param path the picked colour is written to, e.g. 'padding.color'.
   * Used to apply the colour if the plugin re-enters via a redirect
   * after the overlay hid it (the original promise is gone then). */
  field: string
}>()

const emit = defineEmits<{
  'update:modelValue': [value: string]
}>()

const pickerRef = ref<any>(null)
/** Diagnostic line shown under the colour row (and logged to console):
 * which pick method actually ran, whether the window hid, and what
 * colour came back. The screen picker has failed in the real client
 * in several different ways, so the user reports this line instead of
 * guessing. */
const diag = ref('')

function logDiag(msg: string) {
  diag.value = msg
  try { console.log('[imgbatch pick]', msg) } catch { /* no console */ }
}

function onColor(v: string | null) {
  if (typeof v === 'string') emit('update:modelValue', v)
}

/** EyeDropper (live, but clipped to the plugin window in Electron). */
async function pickByEyeDropper(): Promise<boolean> {
  const EyeDropperCtor = (window as any).EyeDropper
  if (typeof EyeDropperCtor !== 'function') return false
  try {
    const res = await new EyeDropperCtor().open()
    if (res && typeof res.sRGBHex === 'string') {
      emit('update:modelValue', res.sRGBHex.toUpperCase())
    }
    return true
  } catch (e: any) {
    // Esc / cancelled: stay silent.
    if (e && (e.name === 'AbortError' || e.name === 'NotAllowedError')) return true
    return false
  }
}

/** EyeDropper after hiding the plugin window, so it can reach outside
 * it. The picker must be opened synchronously in the click handler
 * (user activation); the window is hidden right after, while the
 * picker is already open, and restored once it resolves. This samples
 * the LIVE screen — no screenshot, no canvas, no coordinate mapping —
 * so there is nothing to go stale or render blank. */
async function pickByEyeDropperHidden(): Promise<boolean> {
  const EyeDropperCtor = (window as any).EyeDropper
  if (typeof EyeDropperCtor !== 'function') { logDiag('EyeDropper隐藏: 浏览器无 EyeDropper'); return false }
  const api: any = bridge()
  if (!api || typeof api.hideWindowForPick !== 'function' ||
      typeof api.restoreWindowAfterPick !== 'function') { logDiag('EyeDropper隐藏: 桥无 hide/restore'); return false }
  let pickPromise: Promise<any>
  try {
    // Open first (synchronously — user activation), hide right after.
    pickPromise = new EyeDropperCtor().open()
    logDiag('EyeDropper隐藏: 取色器已打开，正在隐藏窗口…')
  } catch (e: any) {
    logDiag('EyeDropper隐藏: 打开失败 ' + (e && e.name ? e.name : String(e)))
    if (e && (e.name === 'AbortError' || e.name === 'NotAllowedError')) return true
    return false
  }
  let hidden = false
  try { hidden = await api.hideWindowForPick(); logDiag('EyeDropper隐藏: 窗口已隐藏=' + hidden + '，等待取色…') } catch (e: any) { logDiag('EyeDropper隐藏: 隐藏窗口失败 ' + (e && e.message ? e.message : String(e)) + '，继续取色') }
  try {
    const res = await pickPromise
    const hex = res && typeof res.sRGBHex === 'string' ? res.sRGBHex.toUpperCase() : ''
    logDiag('EyeDropper隐藏: 取到 ' + (hex || '(空)') + '，窗口已隐藏=' + hidden)
    if (hex) {
      emit('update:modelValue', hex)
    }
    return true
  } catch (e: any) {
    logDiag('EyeDropper隐藏: 取色取消/失败 ' + (e && e.name ? e.name : String(e)) + '，窗口已隐藏=' + hidden)
    if (e && (e.name === 'AbortError' || e.name === 'NotAllowedError')) return true
    return false
  } finally {
    try { await api.restoreWindowAfterPick() } catch { /* best effort */ }
  }
}

/** Open the built-in colour panel. The component exposes show()/hide();
 * do NOT click the trigger programmatically — the panel opens and the
 * same click then closes it again as an outside click, which is why the
 * button looked dead. */
function openPanel() {
  const picker: any = pickerRef.value
  if (!picker) return
  if (typeof picker.show === 'function') {
    picker.show()
    return
  }
  const trigger = picker.$el?.querySelector?.('.el-color-picker__trigger') as HTMLElement | null | undefined
  trigger?.click()
}

async function pickFromScreen() {
  logDiag('开始取色…')
  // 1. Screenshot-overlay picker (the uTools way, primary): the plugin
  // window hides, a fresh screenshot is taken, and it is shown as a
  // FROZEN fullscreen <img> — the plugin is never in the capture and
  // the live screen cannot change under the picker. The display uses a
  // plain <img> (not a canvas): in this host the overlay window's
  // canvas did not composite (v1.0.12–v1.0.15: blank canvas sampling
  // #000000 while the live desktop showed through). Sampling uses an
  // offscreen canvas drawn once from the same image. A user cancel
  // resolves null — stop silently; only a launch failure falls through.
  // (For reference: the uTools plugin itself does not implement a
  // picker at all — it just calls the host's screenColorPick. That host
  // API is present in ZTools but is not modal on the user's machine and
  // returns inconsistent colours, so this plugin implements its own
  // overlay picker instead of delegating to it.)
  try {
    const api: any = bridge()
    if (api && typeof api.pickColorOverlay === 'function') {
      const hex = await api.pickColorOverlay(props.field)
      if (typeof hex === 'string' && hex) {
        logDiag('浮层取色: 取到 ' + hex.toUpperCase())
        emit('update:modelValue', hex.toUpperCase())
        return
      }
      if (hex === null) { logDiag('浮层取色: 已取消'); return }
    }
    logDiag('浮层取色: 不可用')
  } catch (e: any) { logDiag('浮层取色: 不可用 ' + (e && e.message ? e.message : String(e))) }
  // 2. Chromium EyeDropper after hiding the plugin window. NOTE: in
  // this host the EyeDropper aborts (AbortError) as soon as the window
  // hides, so this step usually falls through immediately — it is kept
  // only as a cheap attempt before the host picker.
  if (await pickByEyeDropperHidden()) return
  // 3. host native picker (window.ztools.screenColorPick). Present on
  // the user's machine but not modal (the mouse can interact with the
  // desktop while picking) and returns inconsistent colours, so it is
  // only a fallback. A cancelled pick resolves null — stop silently.
  try {
    const api: any = bridge()
    if (api && typeof api.screenColorPick === 'function') {
      const hexValue = await api.screenColorPick()
      if (typeof hexValue === 'string' && hexValue) {
        logDiag('宿主取色器: 取到 ' + hexValue.toUpperCase())
        emit('update:modelValue', hexValue.toUpperCase())
      } else {
        logDiag('宿主取色器: 已取消')
      }
      return
    }
    logDiag('宿主取色器: 不可用')
  } catch (e: any) { logDiag('宿主取色器: 不可用 ' + (e && e.message ? e.message : String(e))) }
  // 4. Chromium EyeDropper in-window (fallback when hiding is unavailable).
  logDiag('窗口内 EyeDropper: 尝试…')
  if (await pickByEyeDropper()) { logDiag('窗口内 EyeDropper: 已取色'); return }
  // 5. built-in panel
  logDiag('均不可用: 已打开内置颜色选择器')
  toast('当前环境不支持屏幕取色，已打开颜色选择器')
  openPanel()
}
</script>

<template>
  <div class="form-control">
    <div>{{ label }}</div>
    <div class="color-row">
      <el-color-picker
        ref="pickerRef"
        :model-value="modelValue"
        :show-alpha="false"
        size="small"
        @update:model-value="onColor"
      />
      <span class="color-hex">{{ modelValue.toUpperCase() }}</span>
      <el-button size="small" @click="pickFromScreen">屏幕取色</el-button>
    </div>
    <div v-if="diag" class="form-hint" style="text-align: left">{{ diag }}</div>
  </div>
</template>
