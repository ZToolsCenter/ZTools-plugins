<script setup lang="ts">
import { nextTick, ref, watch } from "vue";
import type { ShelfUiVersion } from "../preload/window-preferences";
import Shelf from "./components/Shelf.vue";
import ThemeImageBackdrop from "./components/ThemeImageBackdrop.vue";
import Preview from "./components/Preview.vue";
import SettingsPanel from "./components/SettingsPanel.vue";
import TextEditor from "./components/TextEditor.vue";
import WhatsNewModal from "./components/WhatsNewModal.vue";
import SelectionPasteDialog from "./components/SelectionPasteDialog.vue";
import { CURRENT_APP_VERSION } from "./whats-new";
import { defaultSmartPinboards } from "./smart-pinboards";
import { usePasteboardApplication } from "./use-pasteboard-application";

const {
  panelMode, isShelfMode, isEmbeddedFloating, hostCompatibility, requiresHostUpgrade, shortcutPlatform,
  state, pinboards, query, pagedHistory, historyTotal, hasMoreHistory, queryPending,
  activePinboardId, previewItem, previewItemId, previewImageItems, visibleItems, reorderEnabled,
  selectPreviewItem,
  updateQuery, selectItem, focusLatestItem, selectPinboard, reorderVisibleItems,
  loadMoreHistory, createPinboard, renamePinboard, updatePinboardColor,
  reorderPinboard, deletePinboard, assignPinboard,
  syncSettings, privacySettings, windowPreferences, prefersDark, themeStyle,
  hasImageBackground, settingsOpen, settingsSaving, settingsSaveError, settingsInitialTab,
  openPrivacySettings, saveSettings, retrySync, closeSettings,
  selectionPasteNotice, queueSaving, supportsGlobalQueue, editor, editorSaving,
  rotatingImage, panelError, clearPanelError,
  pasteItem, startSelectionQueue, createTextItem, editItem, renameItem,
  openPreview, closeInlinePreview, saveEditor, pasteStackController, updatePasteStack,
  captureScreen, recognizeItem, rotateImage, quickLookItem,
  status, paused, startupError, shelfView, canCaptureScreen, togglePause,
  openWhatsNew, closeWhatsNew, closeWindow, onHistoryCleared, pointerReorderActive,
} = usePasteboardApplication();

const previewUiVersion = ref<ShelfUiVersion>();
function onPreviewUiVersion(v: ShelfUiVersion) {
  previewUiVersion.value = v;
}
function handleCloseSettings() {
  previewUiVersion.value = undefined;
  closeSettings();
}
function handleClosePanel(): void {
  clearPanelError();
  closeWindow();
}
function handleCloseInlinePreview(): void {
  const closedId = previewItemId.value;
  closeInlinePreview();
  if (closedId !== undefined) void nextTick(() => shelfView.value?.focusItem(closedId));
}
function handleInlinePreviewPaste(itemId: string, plainText: boolean): void {
  closeInlinePreview();
  void pasteItem(itemId, plainText);
}
function handleSelectPreviewImage(itemId: string): void {
  clearPanelError();
  selectPreviewItem(itemId);
}
watch(previewItem, (item) => {
  if (isEmbeddedFloating && item === undefined && previewItemId.value !== undefined) {
    closeInlinePreview();
  }
});
watch(previewUiVersion, (v) => {
  if (typeof document !== "undefined") {
    document.documentElement.dataset.pbUiVersion = v ?? windowPreferences.value.uiVersion;
  }
});
</script>

<template>
  <main
    class="stage"
    :aria-busy="queryPending"
    :style="themeStyle"
    :class="{
      'stage--shelf': isShelfMode,
      'stage--panel': panelMode !== undefined,
      'stage--primary': !requiresHostUpgrade && !isShelfMode && panelMode === undefined,
      'stage--image-background': hasImageBackground,
    }"
  >
    <ThemeImageBackdrop v-if="hasImageBackground && !isShelfMode" :background="windowPreferences.theme.background" />
    <section v-if="requiresHostUpgrade" class="upgrade-required" role="alert">
      <img src="/logo.png" alt="" />
      <h1>请升级 ZTools</h1>
      <p>
        Paste剪切板需要 ZTools {{ hostCompatibility?.minimumVersion ?? "2.4.0" }} 或更高版本。
      </p>
      <small v-if="hostCompatibility?.currentVersion">
        当前版本：{{ hostCompatibility.currentVersion }}
      </small>
    </section>
    <section v-else-if="startupError" class="upgrade-required" role="alert">
      <p>{{ startupError }}</p>
      <button type="button" @click="closeWindow">关闭</button>
    </section>
    <template v-else>
    <Shelf
      ref="shelfView"
      v-if="isShelfMode"
      :inert="selectionPasteNotice !== undefined || settingsOpen || (isEmbeddedFloating && previewItem !== undefined)"
      :items="visibleItems"
      :total="pagedHistory ? historyTotal : visibleItems.length"
      :has-more="hasMoreHistory"
      @load-more="loadMoreHistory"
      :pinboards="pinboards"
      :smart-pinboards="defaultSmartPinboards"
      :selected-ids="state.selection.selected"
      :focused-item-id="state.selection.focus"
      :query="query"
      :paused="paused"
      :edge="state.dockEdge"
      :density="state.density"
      :ui-version="previewUiVersion ?? windowPreferences.uiVersion"
      :accent-color="windowPreferences.theme.accentColor"
      :theme-background="windowPreferences.theme.background"
      :card-background="windowPreferences.theme.cardBackground"
      :background-base-color="windowPreferences.theme.backgroundBaseColor"
      :dark-mode="prefersDark"
      :active-pinboard-id="activePinboardId"
      :paste-stack-count="state.pasteStack.itemIds.length"
      :paste-stack-direction="state.pasteStack.direction"
      :reorder-enabled="reorderEnabled"
      :can-capture-screen="canCaptureScreen"
      @update:query="updateQuery"
      @select="selectItem"
      @paste="pasteItem"
      @preview="openPreview"
      @latest-visible="focusLatestItem"
      @select-pinboard="selectPinboard"
      @create-pinboard="createPinboard"
      @rename-pinboard="renamePinboard"
      @update-pinboard-color="updatePinboardColor"
      @reorder-pinboard="reorderPinboard"
      @delete-pinboard="deletePinboard"
      @assign-pinboard="assignPinboard"
      @toggle-pause="togglePause"
      @toggle-compact="state.setDensity(state.density === 'compact' ? 'expanded' : 'compact')"
      @toggle-stack-direction="updatePasteStack({ type: 'set-direction', direction: state.pasteStack.direction === 'forward' ? 'reverse' : 'forward' })"
      @clear-stack="pasteStackController.clearSelection()"
      @start-stack="startSelectionQueue()"
      @open-privacy-settings="openPrivacySettings"
      @create-text="createTextItem"
      @capture-screen="captureScreen"
      @edit-item="editItem"
      @rename-item="renameItem"
      @pointer-reorder-active="pointerReorderActive = $event"
      @reorder="reorderVisibleItems"
    />
    <div
      v-if="isShelfMode && isEmbeddedFloating && previewItem"
      class="inline-preview-layer"
    >
      <Preview
        standalone
        :item="previewItem"
        :image-items="previewImageItems"
        :rotating="rotatingImage"
        :error="panelError"
        @close="handleCloseInlinePreview"
        @clear-error="clearPanelError"
        @select-image="handleSelectPreviewImage"
        @paste="handleInlinePreviewPaste"
        @ocr="recognizeItem"
        @rotate="rotateImage($event.itemId, $event.quarterTurns)"
        @quick-look="quickLookItem"
        @edit="editItem"
        @rename="renameItem"
      />
    </div>
    <SelectionPasteDialog
      v-if="selectionPasteNotice"
      :notice="selectionPasteNotice"
      :supports-queue="supportsGlobalQueue"
      :busy="queueSaving"
      :paste-shortcut="shortcutPlatform === 'darwin' ? '⌘V' : 'Ctrl+V'"
      @close="selectionPasteNotice = undefined"
      @queue="startSelectionQueue(selectionPasteNotice.itemIds)"
    />
    <SettingsPanel
      v-if="settingsOpen && (panelMode === undefined || panelMode === 'privacy' || panelMode === 'sync')"
      :standalone="panelMode === 'privacy' || panelMode === 'sync'"
      :initial-tab="settingsInitialTab"
      :dark-mode="prefersDark"
      :privacy-settings="privacySettings"
      :sync-settings="syncSettings"
      :window-preferences="windowPreferences"
      :saving="settingsSaving"
      :save-error="settingsSaveError"
      @close="handleCloseSettings"
      @save="saveSettings"
      @retry="retrySync"
      @history-cleared="onHistoryCleared"
      @show-whats-new="openWhatsNew"
      @preview-ui-version="onPreviewUiVersion"
    />
    <WhatsNewModal
      v-if="panelMode === 'whatsnew'"
      standalone
      :version="CURRENT_APP_VERSION"
      @close="closeWhatsNew"
    />
    <TextEditor
      v-if="panelMode === 'editor' && editor"
      standalone
      :mode="editor.mode"
      :title="editor.title"
      :text="editor.text"
      :saving="editorSaving"
      @close="handleClosePanel"
      @save="saveEditor"
    />
    <p
      v-if="panelMode === 'editor' && panelError"
      class="panel-error-banner"
      role="alert"
    >
      <span>{{ panelError }}</span>
      <button type="button" aria-label="关闭错误提示" @click="clearPanelError">×</button>
    </p>
    <Preview
      v-if="panelMode === 'preview' && previewItem"
      standalone
      :item="previewItem"
      :image-items="previewImageItems"
      :rotating="rotatingImage"
      :error="panelError"
      @close="handleClosePanel"
      @clear-error="clearPanelError"
      @select-image="handleSelectPreviewImage"
      @paste="pasteItem"
      @ocr="recognizeItem"
      @rotate="rotateImage($event.itemId, $event.quarterTurns)"
      @quick-look="quickLookItem"
      @edit="editItem"
      @rename="renameItem"
    />
    <p v-if="isShelfMode" class="status" :class="{ 'visually-hidden': windowPreferences.uiVersion === 'modern' }" aria-live="polite">{{ status }}</p>
    </template>
  </main>
</template>

<style>
@import "./styles/tokens.css";
@import "./styles/glass.css";
@import "./styles/layout.css";
@import "./styles/modern-panels.css";
@import "./styles/custom-theme-surfaces.css";

.stage {
  display: grid;
  height: 100%;
  min-height: 100%;
  padding: 0;
  place-items: end center;
  background-color: var(--pb-theme-background-color, var(--pb-window-bg));
  background-image: var(--pb-theme-background-image, none);
  background-position: center;
  background-repeat: no-repeat;
  background-size: cover;
}

.stage--shelf {
  grid-template-columns: minmax(0, 1fr);
  justify-items: stretch;
  background: transparent !important;
  background-color: transparent !important;
  background-image: none !important;
}

.stage.stage--image-background {
  position: relative;
  isolation: isolate;
  background-color: var(--pb-window-bg);
  background-image: none;
}

.stage--panel {
  position: relative;
  height: 100%;
  min-height: 0;
  padding: 0;
  place-items: center;
}

.upgrade-required {
  align-self: center;
  justify-self: center;
  width: min(420px, calc(100% - 32px));
  padding: 28px;
  border: 1px solid var(--pb-line);
  border-radius: 20px;
  background: var(--pb-glass-strong);
  box-shadow: 0 24px 80px var(--pb-shadow);
  color: var(--pb-ink);
  text-align: center;
}

.upgrade-required img { width: 52px; height: 52px; border-radius: 14px; }
.upgrade-required h1 { margin: 14px 0 8px; font-size: 22px; }
.upgrade-required p { margin: 0; color: var(--pb-muted); line-height: 1.6; }
.upgrade-required small { display: block; margin-top: 10px; color: var(--pb-muted); }


.stage--primary {
  display: none;
}

.status {
  position: fixed;
  left: 50%;
  bottom: 2px;
  margin: 0;
  color: var(--pb-muted);
  font-size: 9px;
  transform: translateX(-50%);
}

.inline-preview-layer {
  position: fixed;
  inset: 0;
  z-index: 60;
}

.panel-error-banner {
  position: fixed;
  z-index: 30;
  right: 22px;
  bottom: 68px;
  left: 22px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin: 0;
  padding: 9px 12px;
  border: 1px solid color-mix(in srgb, #e5484d 45%, var(--pb-line));
  border-radius: 10px;
  background: color-mix(in srgb, #e5484d 14%, var(--pb-glass-strong));
  color: #d93036;
  font-size: 12px;
  line-height: 1.4;
}

.panel-error-banner button {
  flex: 0 0 auto;
  width: 22px;
  height: 22px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: inherit;
  cursor: pointer;
  font-size: 16px;
  line-height: 1;
}

@media (prefers-color-scheme: dark) {
  .panel-error-banner {
    color: #ff8a8f;
  }
}

body:has(.shelf--bottom) .stage {
  padding-bottom: 0;
}

body:has(.shelf--top) .stage {
  padding-top: 0;
  place-items: start center;
}

body:has(.shelf--left) .stage {
  padding-left: 0;
  place-items: center start;
}

body:has(.shelf--right) .stage {
  padding-right: 0;
  place-items: center end;
}

body:has(.shelf--bottom) .stage--shelf,
body:has(.shelf--top) .stage--shelf,
body:has(.shelf--left) .stage--shelf,
body:has(.shelf--right) .stage--shelf {
  justify-items: stretch;
}
</style>
