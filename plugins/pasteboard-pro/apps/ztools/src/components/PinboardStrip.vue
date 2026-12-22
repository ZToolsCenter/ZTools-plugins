<script setup lang="ts">
import { computed, inject, nextTick, ref, toRef, watch } from "vue";

import type { Pinboard } from "@pasteboard-pro/core";
import type { DockEdge } from "@pasteboard-pro/design-tokens";
import type { ShelfUiVersion } from "../../preload/window-preferences";

import { primaryModifierLabel, resolveShortcutPlatform } from "../platform-shortcuts";
import type { SmartPinboard } from "../smart-pinboards";
import { usePinboardReorder, type PinboardReorderRequest } from "../use-pinboard-reorder";
import { usePinboardStripControls } from "../use-pinboard-strip-controls";
import { shelfUiVersionKey } from "../shelf-presentation";
import PinboardChip from "./PinboardChip.vue";
import PinboardManageMenu from "./PinboardManageMenu.vue";
import PinboardNameDialog from "./PinboardNameDialog.vue";
import "../styles/popover-theme.css";

const props = withDefaults(
  defineProps<{
    pinboards: readonly Pinboard[];
    smartPinboards: readonly SmartPinboard[];
    activeId: string | undefined;
    edge?: DockEdge;
  }>(),
  { edge: "bottom" },
);

const isVertical = computed(() => props.edge === "left" || props.edge === "right");
const emit = defineEmits<{
  select: [id: string | undefined]; create: [name: string]; rename: [id: string, name: string];
  updateColor: [value: { id: string; color: string }]; reorder: [value: PinboardReorderRequest];
  delete: [id: string]; assign: [pinboardId: string | undefined, itemId: string];
}>();

const quickPasteShortcutLabel = computed(() => {
  const platform = resolveShortcutPlatform(
    window.pasteboardPro?.getPlatformCapabilities().platform,
  );
  return `${primaryModifierLabel(platform)} 1–9 快捷粘贴`;
});

const uiVersion = inject(shelfUiVersionKey, ref<ShelfUiVersion>("modern"));
const pinboardNav = ref<HTMLElement>();
const addButton = ref<HTMLButtonElement>();
const pinboardIds = computed(() => props.pinboards.map((pinboard) => pinboard.id));
const {
  active: reorderState,
  offsets: reorderOffsets,
  start: beginPointerReorder,
  cancel: cancelPinboardReorder,
  resetClickSuppression,
} = usePinboardReorder(
  pinboardNav,
  pinboardIds,
  (value) => emit("reorder", value),
);

const {
  nameDialogOpen,
  nameDialogMode,
  nameDialogInitialName,
  managementAnchor,
  managementAlign,
  managedPinboard,
  customExpanded,
  imeSubmitGuard,
  classicCreateOpen,
  classicRenameId,
  isCustomPinboardActive,
  activeCustomPinboard,
  setInlineNameInput,
  beginCreate,
  beginRename,
  beginRenameFromMenu,
  openManagementMenu,
  closeManagementMenu,
  handleColorUpdate,
  closeNameDialog,
  commitName,
  submitInlineName,
  deleteFromMenu,
  toggleCustomExpanded,
  onPinboardMouseEnter,
  onPinboardMouseLeave,
} = usePinboardStripControls({
  uiVersion,
  pinboards: toRef(props, "pinboards"),
  activeId: toRef(props, "activeId"),
  addButton,
  reorderState,
  cancelReorder: cancelPinboardReorder,
  resetClickSuppression,
  callbacks: {
    create: (name) => emit("create", name),
    rename: (id, name) => emit("rename", id, name),
    updateColor: (value) => emit("updateColor", value),
    delete: (id) => emit("delete", id),
  },
});

// Moving keyed DOM nodes can blur the focused management button after the
// asynchronous order reload. Restore only focus that the patch itself lost.
watch(() => props.pinboards.map((pinboard) => pinboard.id).join("\0"), async () => {
  const focused = document.activeElement;
  if (!(focused instanceof HTMLElement) || !pinboardNav.value?.contains(focused)) return;
  await nextTick();
  if (focused.isConnected && document.activeElement === document.body) {
    focused.focus({ preventScroll: true });
  }
});

function startPinboardReorder(event: PointerEvent, id: string): void {
  const handle = event.currentTarget;
  if (handle instanceof HTMLElement) beginPointerReorder(event, id, handle);
}

function dropItem(event: DragEvent, pinboardId: string | undefined): void {
  const itemId = event.dataTransfer?.getData("application/x-pasteboard-pro-item");
  if (itemId) emit("assign", pinboardId, itemId);
}

function selectPinboardChip(id: string): void {
  if (props.activeId === id) {
    emit("select", undefined);
  } else {
    emit("select", id);
  }
}

function dropItemOnDot(event: DragEvent): void {
  if (isCustomPinboardActive.value && activeCustomPinboard.value) {
    dropItem(event, activeCustomPinboard.value.id);
  } else {
    customExpanded.value = true;
  }
}

defineExpose({ beginCreate });
</script>

<template>
  <nav
    ref="pinboardNav"
    class="pinboards"
    aria-label="分组"
    :data-pb-reorder-active="reorderState ? 'true' : undefined"
  >
    <!-- Classic view: original full display -->
    <template v-if="uiVersion === 'classic'">
      <button
        type="button"
        :class="{ active: activeId === undefined }"
        @dragover.prevent
        @drop.prevent="dropItem($event, undefined)"
        @click="emit('select', undefined)"
      >
        全部
      </button>
      <button
        v-for="pinboard in smartPinboards"
        :key="pinboard.id"
        type="button"
        class="smart-pinboard"
        :class="{ active: activeId === pinboard.id }"
        :title="`${pinboard.name}会根据全部历史中的内容类型自动同步`"
        @click="emit('select', pinboard.id)"
      >
        <span class="smart-pinboard__icon" :style="{ color: pinboard.color }" aria-hidden="true">{{ pinboard.icon === "text" ? "T" : "▧" }}</span>
        <span>{{ pinboard.name }}</span>
      </button>
      <PinboardChip
        v-for="pinboard in pinboards"
        :key="pinboard.id"
        :pinboard="pinboard"
        :active="activeId === pinboard.id"
        :dragging="reorderState?.id === pinboard.id"
        :reorder-target="reorderState?.target?.id === pinboard.id ? reorderState.target.position : undefined"
        :reorder-offset="reorderOffsets[pinboard.id]"
        :is-managed="managedPinboard?.id === pinboard.id"
        :is-renaming="classicRenameId === pinboard.id"
        @select="emit('select', $event)"
        @begin-rename="beginRename"
        @open-menu="openManagementMenu"
        @start-reorder="startPinboardReorder"
        @drop="dropItem"
      >
        <template #inline-rename>
          <form
            v-if="classicRenameId === pinboard.id"
            class="pinboard-inline-name"
            @submit.prevent="submitInlineName"
          >
            <input
              :ref="setInlineNameInput"
              v-model="nameDialogInitialName"
              type="text"
              autocomplete="off"
              aria-label="重命名分组"
              @click.stop
              @keydown="imeSubmitGuard.noteKeydown"
              @keydown.esc.stop.prevent="closeNameDialog()"
              @blur="submitInlineName"
            />
          </form>
        </template>
      </PinboardChip>
      <form
        v-if="classicCreateOpen"
        class="pinboard-inline-name pinboard-inline-name--new"
        @submit.prevent="submitInlineName"
      >
        <input
          :ref="setInlineNameInput"
          v-model="nameDialogInitialName"
          type="text"
          autocomplete="off"
          aria-label="新建分组"
          placeholder="分组名称"
          @keydown="imeSubmitGuard.noteKeydown"
          @keydown.esc.stop.prevent="closeNameDialog()"
          @blur="submitInlineName"
        />
      </form>
      <button
        ref="addButton"
        v-show="!classicCreateOpen"
        type="button"
        class="add-button"
        aria-label="新建分组"
        @click="beginCreate"
      >+</button>
    </template>

    <!-- Modern view: smart pinboards hidden, custom pinboards collapsed into a dot -->
    <template v-else>
      <div
        class="pinboards__modern-group"
        @mouseenter="onPinboardMouseEnter"
        @mouseleave="onPinboardMouseLeave"
      >
        <button
          v-if="pinboards.length > 0"
          type="button"
          class="pinboard-dot-toggle"
          :class="{
            'pinboard-dot-toggle--expanded': customExpanded,
            'pinboard-dot-toggle--active': isCustomPinboardActive,
          }"
          :title="customExpanded ? '收起收藏夹列表' : (isCustomPinboardActive ? '当前分组：' + activeCustomPinboard?.name + '（点击或悬停展开）' : '展开收藏夹列表 (' + pinboards.length + ')')"
          :aria-label="customExpanded ? '收起收藏夹列表' : '展开收藏夹列表'"
          :aria-expanded="customExpanded"
          @click="toggleCustomExpanded"
          @dragover.prevent
          @drop.prevent="dropItemOnDot"
        >
          <span
            class="dot"
            :style="{ background: activeCustomPinboard?.color ?? 'var(--pb-violet, #7a68e8)' }"
            aria-hidden="true"
          ></span>
          <span v-if="!customExpanded && isCustomPinboardActive" class="pinboard-dot-toggle__name">
            {{ activeCustomPinboard?.name }}
          </span>
          <svg
            class="pinboard-dot-toggle__chevron"
            :class="{
              'pinboard-dot-toggle__chevron--open': customExpanded,
              'pinboard-dot-toggle__chevron--vertical': isVertical,
            }"
            viewBox="0 0 12 12"
            width="10"
            height="10"
            aria-hidden="true"
          >
            <path d="M4.5 3l3 3-3 3" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" />
          </svg>
        </button>

        <div
          class="pinboards__collapsible"
          :class="{
            'pinboards__collapsible--expanded': customExpanded,
            'pinboards__collapsible--vertical': isVertical,
          }"
        >
          <button
            type="button"
            class="pinboard-chip-all"
            :class="{ 'pinboard-chip-all--active': activeId === undefined }"
            @dragover.prevent
            @drop.prevent="dropItem($event, undefined)"
            @click="emit('select', undefined)"
          >
            全部
          </button>
        <PinboardChip
          v-for="pinboard in pinboards"
          :key="pinboard.id"
          :pinboard="pinboard"
          :active="activeId === pinboard.id"
          :dragging="reorderState?.id === pinboard.id"
          :reorder-target="reorderState?.target?.id === pinboard.id ? reorderState.target.position : undefined"
          :reorder-offset="reorderOffsets[pinboard.id]"
          :is-managed="managedPinboard?.id === pinboard.id"
          @select="selectPinboardChip"
          @begin-rename="beginRename"
          @open-menu="openManagementMenu"
          @start-reorder="startPinboardReorder"
          @drop="dropItem"
        />

        <button
          ref="addButton"
          type="button"
          class="add-button"
          title="新建分组"
          aria-label="新建分组"
          @click="beginCreate"
        >+</button>
        </div>
      </div>

      <button
        v-if="pinboards.length === 0"
        ref="addButton"
        type="button"
        class="add-button"
        title="新建分组"
        aria-label="新建分组"
        @click="beginCreate"
      >+</button>
    </template>
    <span class="pinboards__hint">{{ quickPasteShortcutLabel }}</span>
  </nav>
  <PinboardManageMenu
    :pinboard="managedPinboard"
    :anchor="managementAnchor"
    :align="managementAlign"
    @close="closeManagementMenu"
    @rename="beginRenameFromMenu"
    @update-color="handleColorUpdate"
    @delete="deleteFromMenu"
  />
  <PinboardNameDialog
    :open="nameDialogOpen && uiVersion === 'modern'"
    :mode="nameDialogMode"
    :initial-name="nameDialogInitialName"
    @close="closeNameDialog()"
    @submit="commitName"
  />
</template>

<style scoped src="../styles/pinboard-strip.css"></style>
