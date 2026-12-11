<script setup lang="ts">
/**
 * 批量操作浮条：多选模式（Mod+A / 分组栏按钮）开启时悬浮在列表底部。
 * 全选 / 移到分组 / 加标签 / 删除所选 / 退出多选；删除走应用内确认 + 撤销。
 */
import { computed, ref } from 'vue'
import type { AppStore } from '../store/appStore'
import SmSelect from './SmSelect.vue'
import Icon from './Icon.vue'
import { t } from '../i18n/zh-CN'

const props = defineProps<{ store: AppStore }>()

const tagText = ref('')

/** 移动分组选择器：无选中值（占位态），选完即执行并回到占位。 */
const groupOptions = computed(() =>
  props.store.computed.batchGroupOptions.value.map((opt) => ({ value: opt.id, label: opt.label }))
)

function onPickGroup(opt: { value: string | null }): void {
  props.store.actions.batchMoveToGroup(opt.value)
}

function addTag(): void {
  props.store.actions.batchAddTags(tagText.value)
  tagText.value = ''
}
</script>

<template>
  <!-- 多选模式进出：纯透明度淡入淡出（batch-bar 用 margin 定位，预设无位移要求满足） -->
  <Transition name="fade">
    <div
      v-if="store.state.batchMode"
      class="batch-bar"
      role="toolbar"
      :aria-label="t('batch.selected', { count: store.state.batchSelection.size })"
    >
      <span class="count">{{ t('batch.selected', { count: store.state.batchSelection.size }) }}</span>
      <button class="sm-btn small" @click="store.actions.selectAllBatch()">{{ t('batch.selectAll') }}</button>
      <SmSelect
        class="batch-select"
        :options="groupOptions"
        :placeholder="t('batch.moveGroup')"
        dense
        :aria-label="t('batch.moveGroup')"
        @select="onPickGroup"
      />
      <input v-model="tagText" class="sm-input batch-tag" :placeholder="t('batch.tagPlaceholder')" @keydown.enter.prevent="addTag" />
      <button
        class="sm-btn small danger"
        :disabled="store.state.batchSelection.size === 0"
        @click="store.actions.batchDeleteSelected()"
      >
        <Icon name="trash" :size="12" />
        {{ t('batch.delete') }}
      </button>
      <span class="spacer" />
      <button class="sm-btn small" @click="store.actions.toggleBatchMode(false)">{{ t('batch.exit') }}</button>
    </div>
  </Transition>
</template>

<style scoped>
/* 居中用 margin auto（left/right 双 0 + fit-content）。
   不能用 translateX(-50%)：transform 会把浮条变成 fixed 后代（SmSelect 弹层）的包含块，
   弹层的视口坐标被改算到浮条原点，整个掉到页面底部。 */
.batch-bar {
  position: absolute;
  left: 0;
  right: 0;
  margin: 0 auto;
  width: fit-content;
  bottom: 44px;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 12px;
  border-radius: var(--sm-radius-m);
  background: var(--sm-surface);
  border: 1px solid var(--sm-border-strong);
  box-shadow: var(--sm-shadow-2);
  z-index: 45;
  max-width: calc(100% - 24px);
}

.count {
  font-size: var(--sm-font-s);
  font-weight: 600;
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}

.batch-select {
  width: 120px;
}

/* 与浮条内 .sm-btn.small / dense 下拉触发器同档：26px 高、13px 字号
   （.sm-input 基类的 min-height:32px 与默认字号会让输入框高出 6px） */
.batch-tag {
  width: 96px;
  min-height: 26px;
  padding: 3px 8px;
  font-size: var(--sm-font-s);
}

.spacer {
  flex: 1;
}
</style>
