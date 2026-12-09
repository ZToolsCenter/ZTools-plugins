<template>
  <div class="app-body">
    <div class="app-left">
      <nav class="app-navigation" aria-label="功能">
        <ul id="navList">
          <template v-for="t in TOOLS" :key="t.id">
            <li v-if="t.divider">
              <div class="nav-divider"></div>
            </li>
            <li>
              <div :class="{ 'Mui-selected': t.id === state.tool }" @click="selectTool(t.id)">
                <span class="app-navigation-icon" v-html="ICONS[t.id]"></span>
                <span>{{ t.label }}</span>
              </div>
            </li>
          </template>
        </ul>
        <el-button circle class="app-setting-btn" id="settingsBtn" title="设置" aria-label="设置" v-html="SETTINGS_ICON" @click="openSettings" />
      </nav>
      <div class="app-content" id="appContent">
        <CompressPanel v-show="state.tool === 'compress'" />
        <FormatPanel v-show="state.tool === 'format'" />
        <ResizePanel v-show="state.tool === 'resize'" />
        <WatermarkPanel v-show="state.tool === 'watermark'" />
        <CornersPanel v-show="state.tool === 'corners'" />
        <PaddingPanel v-show="state.tool === 'padding'" />
        <CropPanel v-show="state.tool === 'crop'" />
        <RotatePanel v-show="state.tool === 'rotate'" />
        <MergeImagePanel v-show="state.tool === 'merge-image'" />
        <MergePdfPanel v-show="state.tool === 'merge-pdf'" />
        <MergeGifPanel v-show="state.tool === 'merge-gif'" />
      </div>
    </div>

    <div class="app-right">
      <QueueList />
      <div class="app-right-empty" id="emptyState" v-show="!state.items.length">
        <div>拖放图片到这里</div>
        <div>
          <el-button id="emptyAddBtn" @click="addFilesFlow">选择文件</el-button>
          <el-button id="emptyFolderBtn" @click="addFolderFlow">选择文件夹</el-button>
        </div>
      </div>
      <div v-if="runHint()" id="runHint" class="run-hint-bar">{{ runHint() }}</div>
      <div class="app-right-bottom">
        <div>
          <el-button circle id="addBtn" title="选择(多选)图片加入" aria-label="添加图片" v-html="PLUS_ICON" @click="addFilesFlow" />
          <el-button circle id="addFolderBtn" title="选择文件夹加入" aria-label="添加文件夹" v-html="FOLDER_ICON" @click="addFolderFlow" />
          <el-button circle id="clearBtn" title="清空全部图片" v-html="TRASH_ICON" @click="clearItems" />
          <span id="queueCount">{{ state.items.length ? `图片读取 ${state.items.length} 张` : '' }}</span>
        </div>
        <el-button type="primary" id="runBtn" :disabled="runButtonDisabled()" @click="run">{{ runButtonLabel() }}</el-button>
      </div>
    </div>

    <!-- image viewer -->
    <div class="image-viewer" id="viewer" v-show="state.viewer.open" @click.self="closeViewer">
      <button type="button" class="viewer-close" id="viewerCloseBtn" v-html="CLOSE_ICON" @click="closeViewer"></button>
      <el-button id="viewerFolderBtn" class="image-viewer-show-in-folder" @click="viewerShowInFolder">在文件夹中显示</el-button>
      <div class="image-viewer-box">
        <img class="image-viewer-img" id="viewerImg" :src="state.viewer.imgUrl" alt="图片预览" @load="onPreviewImgLoad" />
      </div>
      <div class="viewer-name" id="viewerName">{{ state.viewer.name }}</div>
      <el-button id="viewerOpenBtn" class="image-viewer-open-file" @click="viewerOpenFile">本地打开</el-button>
    </div>

    <!-- effect preview viewer -->
    <div class="image-viewer" id="effectViewer" v-show="state.effectViewer.open" @click.self="closeEffectViewer">
      <button type="button" class="viewer-close" id="effectCloseBtn" v-html="CLOSE_ICON" @click="closeEffectViewer"></button>
      <div v-if="state.effectViewer.error" class="effect-error" id="effectError">
        <div class="effect-error-title">效果预览失败</div>
        <div class="effect-error-msg">{{ state.effectViewer.error }}</div>
        <div class="effect-error-hint">调整参数后可重新点“效果”再试，或直接点“开始处理”看批量结果</div>
      </div>
      <div v-else class="image-viewer-box">
        <img class="image-viewer-img" id="effectImg" :src="state.effectViewer.imgUrl" alt="处理后效果预览" @load="onPreviewImgLoad" />
      </div>
      <div class="viewer-name" id="effectLabel">{{ state.effectViewer.label }}</div>
    </div>

    <!-- run progress overlay -->
    <div class="runing-progress" id="progressOverlay" v-show="state.progress.open">
      <div class="runing-progress-body">
        <div class="runing-progress-box">
          <svg class="progress-ring" width="96" height="96" viewBox="0 0 96 96">
            <circle class="ring-bg" cx="48" cy="48" r="42" fill="none" stroke-width="6" />
            <circle class="ring-fg" id="progressRingFg" cx="48" cy="48" r="42" fill="none" stroke-width="6" :stroke-dasharray="263.9" :stroke-dashoffset="263.9 * (1 - state.progress.pct / 100)" />
          </svg>
          <div class="runing-progress-value" id="progressPct">{{ state.progress.pct }}%</div>
        </div>
        <div class="runing-progress-remark" id="progressRemark">{{ state.progress.remark }}</div>
        <el-button id="progressCancelBtn" class="runing-progress-cancel" @click="cancelRun">取消</el-button>
      </div>
    </div>

    <!-- read progress overlay -->
    <div class="app-read-progress" id="readProgress" v-show="state.readProgress.open">
      <div class="spinner"></div>
      <div id="readProgressText">{{ state.readProgress.text }}</div>
    </div>

    <!-- completion dialog -->
    <el-dialog v-model="state.endDialog.open" width="640px" :title="endDialogTitle">
      <div class="end-dialog-content">
        <div class="end-diff-list" id="endDiffList">
          <div v-for="r in state.lastRun?.results || []" :key="r.item.id" class="end-diff-list-row">
            <template v-if="!r.error">
              <div>
                <div class="end-diff-row-file">
                  <span class="ext-icon">{{ (r.item.ext || '?').slice(0, 4) }}</span>
                  <div class="end-diff-row-info">
                    <div :title="r.item.name">{{ r.item.name }}</div>
                    <div>
                      <span>{{ fmtSize(r.item.size) }} → {{ fmtSize(resultAfter(r)) }}</span>
                      <span v-if="resultAfter(r) < r.item.size" class="end-diff-flag-down">↓ 变小</span>
                      <span v-else-if="resultAfter(r) > r.item.size" class="end-diff-flag-up">↑ 变大</span>
                      <span v-else class="end-diff-flag-change">大小不变</span>
                    </div>
                  </div>
                </div>
              </div>
              <div>
                <div class="end-diff-row-info">
                  <div>{{ outputFileName(r.outputPath) }}</div>
                  <div><span>已保存</span></div>
                </div>
              </div>
            </template>
            <template v-else>
              <div>
                <div class="end-diff-row-file">
                  <span class="ext-icon">{{ (r.item.ext || '?').slice(0, 4) }}</span>
                  <div class="end-diff-row-info">
                    <div :title="r.item.name">{{ r.item.name }}</div>
                    <div><span>处理失败</span></div>
                  </div>
                </div>
              </div>
              <div>
                <div class="end-diff-row-error">
                  <div :title="r.error">处理失败 — {{ r.error }}</div>
                </div>
              </div>
            </template>
          </div>
        </div>
      </div>
      <template #footer>
        <div class="end-dialog-footer">
          <span id="endOutputPath" :title="state.lastRun?.outputDir || state.lastRun?.outputPath || ''">{{ state.lastRun?.outputDir || state.lastRun?.outputPath || '' }}</span>
          <div>
            <el-button id="endContinueBtn" @click="state.endDialog.open = false">继续处理</el-button>
            <el-button id="endReplaceBtn" type="danger" link @click="state.replaceDialog.open = true">替换原图</el-button>
            <el-button id="endShowBtn" type="primary" @click="showEndResults">显示结果</el-button>
          </div>
        </div>
      </template>
    </el-dialog>

    <!-- replace originals dialog -->
    <el-dialog v-model="state.replaceDialog.open" width="420px" title="确定要替换原图吗？">
      <div>所有原图都将被新图覆盖，此操作无法撤销！</div>
      <template #footer>
        <div>
          <el-button id="replaceCancelBtn" @click="state.replaceDialog.open = false">取消</el-button>
          <el-button id="replaceConfirmBtn" type="danger" @click="confirmReplace">确定替换</el-button>
        </div>
      </template>
    </el-dialog>

    <!-- settings dialog -->
    <el-dialog v-model="settingsOpen" width="360px" title="设置">
      <div class="form-control">
        <div>图片处理输出路径：</div>
        <div>
          <el-radio-group v-model="outRootKind" @change="onOutRootChange">
            <el-radio label="downloads">下载目录</el-radio>
            <el-radio label="pictures">图片目录</el-radio>
            <el-radio label="desktop">桌面</el-radio>
            <el-radio label="custom">选择其他位置</el-radio>
          </el-radio-group>
        </div>
        <div class="form-hint" id="settingsOutputPath">{{ state.outputDir ? `当前输出根目录：${state.outputDir}` : '当前为默认下载目录' }}</div>
      </div>
      <div class="form-control">
        <div>性能模式：</div>
        <div>
          <el-select id="perfMode" v-model="state.performanceMode" @change="saveSettingsPatch({ performanceMode: $event })">
            <el-option label="兼容（低内存）" value="compatible" />
            <el-option label="均衡" value="balanced" />
            <el-option label="最快（高内存）" value="max" />
          </el-select>
        </div>
        <div class="form-hint">性能模式影响 Sharp 并发与缓存；输出质量默认值 90，压缩默认质量 80。处理结果永不覆盖原图，统一写入带日期的输出文件夹。</div>
      </div>
      <template #footer>
        <el-button type="primary" id="settingsCloseBtn" @click="settingsOpen = false">关闭</el-button>
      </template>
    </el-dialog>

    <CropOverlay ref="cropOverlayRef" />

    <input id="fileInput" type="file" multiple accept="image/*,.heic,.heif,.tif,.tiff,.bmp,.ico,.svg" style="display:none" />
    <input id="folderInput" type="file" webkitdirectory style="display:none" />
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'
import {
  state, TOOLS, selectTool, addPaths, addFilesFlow, addFolderFlow, clearItems,
  run, cancelRun, runButtonLabel, runButtonDisabled, runHint, replaceOriginals,
  initStore, registerCropOpener, fmtSize, bridge, toast,
  outputRootKind, applyOutputRoot, saveSettingsPatch, closeViewer,
} from './store'
import type { RunResult } from './store'
import { ICONS, SETTINGS_ICON, PLUS_ICON, FOLDER_ICON, TRASH_ICON, CLOSE_ICON } from './icons'
import QueueList from './components/QueueList.vue'
import CropOverlay from './components/CropOverlay.vue'
import CompressPanel from './components/panels/CompressPanel.vue'
import FormatPanel from './components/panels/FormatPanel.vue'
import ResizePanel from './components/panels/ResizePanel.vue'
import WatermarkPanel from './components/panels/WatermarkPanel.vue'
import CornersPanel from './components/panels/CornersPanel.vue'
import PaddingPanel from './components/panels/PaddingPanel.vue'
import CropPanel from './components/panels/CropPanel.vue'
import RotatePanel from './components/panels/RotatePanel.vue'
import MergeImagePanel from './components/panels/MergeImagePanel.vue'
import MergePdfPanel from './components/panels/MergePdfPanel.vue'
import MergeGifPanel from './components/panels/MergeGifPanel.vue'

const settingsOpen = ref(false)
const outRootKind = ref('downloads')
const cropOverlayRef = ref<any>(null)

const endDialogTitle = computed(() => {
  const run = state.lastRun
  if (!run) return '批量处理完成'
  const ok = run.results.filter((r) => !r.error).length
  const failed = run.results.length - ok
  return `批量处理完成：${ok} 张成功，${failed} 张失败`
})

function resultAfter(r: RunResult): number {
  return r.size ?? r.item.outSize ?? r.item.size
}

function outputFileName(p?: string): string {
  if (!p) return ''
  const parts = p.split(/[\\/]/)
  return parts[parts.length - 1] || p
}

async function openPathSafe(p: string) {
  try {
    await bridge().openPath(p)
  } catch (e: any) {
    toast('打开失败：' + (e?.message || e))
  }
}

function viewerShowInFolder() {
  const p = state.viewer.item?.path
  if (!p) return
  const folder = p.replace(/[^\\/]*$/, '').replace(/[\\/]$/, '') || p
  void openPathSafe(folder)
}

/** J1: small images render at natural size in the viewer and look tiny on
 * a large screen — upscale so the short side is at least 320px, capped by
 * the 520px max-height and the viewer box width. Explicit sizes are
 * cleared on every load so a later large image is not stuck small. */
function onPreviewImgLoad(e: Event) {
  const img = e.target as HTMLImageElement
  const w = img.naturalWidth, h = img.naturalHeight
  img.style.width = ''
  img.style.height = ''
  if (!w || !h) return
  const short = Math.min(w, h)
  if (short >= 320) return
  let dw = (w * 320) / short
  let dh = (h * 320) / short
  if (dh > 520) { const s = 520 / dh; dw *= s; dh *= s }
  // Cap by the viewer's content width (padding 60px each side) — NOT the
  // image box width: the box shrink-wraps the image, so capping by it
  // would cap the upscale back to the natural size.
  const viewer = img.closest('.image-viewer') as HTMLElement | null
  const maxW = viewer ? viewer.clientWidth - 120 : 0
  if (maxW > 0 && dw > maxW) { const s = maxW / dw; dw *= s; dh *= s }
  img.style.width = Math.round(dw) + 'px'
  img.style.height = Math.round(dh) + 'px'
}

function viewerOpenFile() {
  const p = state.viewer.item?.path
  if (!p) return
  void openPathSafe(p)
}

function closeEffectViewer() {
  state.effectViewer.open = false
  state.effectViewer.error = ''
}

async function showEndResults() {
  state.endDialog.open = false
  const dir = state.lastRun?.outputDir || ''
  if (dir) await openPathSafe(dir)
}

async function confirmReplace() {
  state.replaceDialog.open = false
  state.endDialog.open = false
  await replaceOriginals()
}

function openSettings() {
  outRootKind.value = outputRootKind()
  settingsOpen.value = true
}

async function onOutRootChange(value: string) {
  await applyOutputRoot(value)
  outRootKind.value = outputRootKind()
}

function onDragOver(e: DragEvent) {
  e.preventDefault()
}

function onDrop(e: DragEvent) {
  e.preventDefault()
  const files = Array.from(e.dataTransfer?.files || [])
  const paths = files.map((f: any) => f.path).filter(Boolean)
  if (paths.length) void addPaths(paths)
  else toast('拖入的文件无法读取路径，请用「选择文件」')
}

/**
 * Paths resolved by the preload's drop handler (see services.js). The preload
 * listens in the capture phase and resolves real paths via Electron's
 * webUtils.getPathForFile (the webview does not populate `file.path`, which
 * is why every drag ended with the "cannot read path" toast), including
 * dropped folders via webkitGetAsEntry. It stops the drop event, so this
 * handler only runs when the preload did not claim the drop.
 */
function onDropPaths(e: Event) {
  const paths = Array.isArray((e as CustomEvent).detail?.paths)
    ? (e as CustomEvent).detail.paths.filter(Boolean)
    : []
  if (paths.length) void addPaths(paths)
  else toast('拖入的文件无法读取路径，请用「选择文件」')
}

function onKeydown(e: KeyboardEvent) {
  if (e.key !== 'Escape') return
  if (state.viewer.open) closeViewer()
  else if (state.effectViewer.open) closeEffectViewer()
}

onMounted(() => {
  initStore()
  registerCropOpener((opts) => cropOverlayRef.value?.open(opts))
  document.addEventListener('dragover', onDragOver)
  document.addEventListener('drop', onDrop)
  document.addEventListener('keydown', onKeydown)
  window.addEventListener('imgbatch:drop-paths', onDropPaths)
})

onUnmounted(() => {
  document.removeEventListener('dragover', onDragOver)
  document.removeEventListener('drop', onDrop)
  document.removeEventListener('keydown', onKeydown)
  window.removeEventListener('imgbatch:drop-paths', onDropPaths)
})
</script>

<style scoped>
.viewer-close { background: transparent; border: none; cursor: pointer; padding: 4px; display: inline-flex; }
.viewer-close :deep(svg) { width: 24px; height: 24px; }
</style>
