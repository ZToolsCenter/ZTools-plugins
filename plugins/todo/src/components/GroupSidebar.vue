<script setup lang="ts">
import { computed } from 'vue'
import type { GroupId } from '../todo/types'

const props = defineProps<{
  /** 当前激活的分组。 */
  active: GroupId
  /** 各分组的条目数量。 */
  counts: Record<GroupId, number>
  /** 近三天已完成数量，用于「已完成」入口的辅助提示。 */
  recentDoneCount: number
}>()

const emit = defineEmits<{
  select: [group: GroupId]
  openSettings: []
}>()

/** 侧边栏分组入口。 */
interface GroupEntry {
  /** 分组标识。 */
  id: GroupId
  /** 显示名称。 */
  label: string
  /** 悬浮提示，包含数量与近三天统计。 */
  hint: string
}

/** 分组入口列表；「已完成」提示同时给出总数与近三天数量，「全部」排在最后。 */
const groups = computed<GroupEntry[]>(() => [
  { id: 'pending', label: '待处理', hint: `待处理 ${props.counts.pending} 项` },
  {
    id: 'done',
    label: '已完成',
    hint: `已完成 ${props.counts.done} 项，近三天 ${props.recentDoneCount} 项`,
  },
  {
    id: 'all',
    label: '全部',
    hint: `全部 ${props.counts.all} 项（待处理 ${props.counts.pending} 项，已完成 ${props.counts.done} 项）`,
  },
])
</script>

<template>
  <aside class="sidebar">
    <nav class="group-list" aria-label="待办分组">
      <button
        v-for="group in groups"
        :key="group.id"
        type="button"
        class="group-item"
        :class="{ active: active === group.id }"
        :data-group="group.id"
        :aria-current="active === group.id ? 'page' : undefined"
        :title="group.hint"
        @click="emit('select', group.id)"
      >
        <svg
          v-if="group.id === 'pending'"
          class="group-icon"
          viewBox="0 0 20 20"
          fill="none"
          stroke="currentColor"
          stroke-width="1.7"
          stroke-linecap="round"
          aria-hidden="true"
        >
          <circle cx="4.6" cy="5.6" r="1.1" fill="currentColor" stroke="none" />
          <circle cx="4.6" cy="10" r="1.1" fill="currentColor" stroke="none" />
          <circle cx="4.6" cy="14.4" r="1.1" fill="currentColor" stroke="none" />
          <path d="M8.4 5.6h7.2M8.4 10h7.2M8.4 14.4h7.2" />
        </svg>
        <svg
          v-else-if="group.id === 'done'"
          class="group-icon"
          viewBox="0 0 20 20"
          fill="none"
          stroke="currentColor"
          stroke-width="1.7"
          stroke-linecap="round"
          stroke-linejoin="round"
          aria-hidden="true"
        >
          <path d="M3.1 5.4 4.5 6.8 7.2 4.1" />
          <path d="M3.1 13.4l1.4 1.4 2.7-2.7" />
          <path d="M10.4 5.6h6.4M10.4 13.6h6.4" />
        </svg>
        <svg
          v-else
          class="group-icon"
          viewBox="0 0 20 20"
          fill="none"
          stroke="currentColor"
          stroke-width="1.7"
          stroke-linecap="round"
          stroke-linejoin="round"
          aria-hidden="true"
        >
          <path d="M10 3.2 17 6.7 10 10.2 3 6.7 10 3.2Z" />
          <path d="m3 10 7 3.5 7-3.5" />
          <path d="m3 13.2 7 3.5 7-3.5" />
        </svg>
        <span class="group-label">{{ group.label }}</span>
        <span class="group-count" :data-count="group.id">{{ counts[group.id] }}</span>
      </button>
    </nav>

    <div class="sidebar-footer">
      <button
        type="button"
        class="settings-btn"
        title="设置 (?)"
        aria-label="打开设置"
        @click="emit('openSettings')"
      >
        <span class="settings-icon" aria-hidden="true">
          <svg
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="1.7"
            stroke-linecap="round"
            stroke-linejoin="round"
          >
            <path
              d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"
            />
            <circle cx="12" cy="12" r="3" />
          </svg>
        </span>
        <span class="settings-label">设置</span>
        <span class="settings-key" aria-hidden="true">?</span>
      </button>
    </div>
  </aside>
</template>

<style scoped>
.sidebar {
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  gap: 6px;
  width: 148px;
  min-width: 0;
  min-height: 0;
  padding: 10px 8px;
  background: var(--plugin-surface-alt, #f2f4f7);
}

.group-list {
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
}

.group-item {
  box-sizing: border-box;
  display: flex;
  align-items: center;
  gap: 7px;
  width: 100%;
  min-width: 0;
  padding: 7px 8px;
  border-radius: 8px;
  font-size: 13px;
  line-height: 1.2;
  color: var(--plugin-text, #1f2329);
  transition: background 0.15s ease, color 0.15s ease;
}

.group-item:hover {
  background: color-mix(in srgb, var(--plugin-accent, #2f6bff) 10%, transparent);
}

.group-item.active {
  background: var(--plugin-accent-soft, rgba(47, 107, 255, 0.14));
  color: var(--plugin-accent, #2f6bff);
  font-weight: 600;
}

.group-icon {
  flex: none;
  width: 16px;
  height: 16px;
}

.group-label {
  flex: 1;
  min-width: 0;
  text-align: left;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.group-count {
  flex: none;
  min-width: 16px;
  text-align: right;
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  color: var(--plugin-text-muted, #8a919f);
}

.group-item.active .group-count {
  color: var(--plugin-accent, #2f6bff);
}

.sidebar-footer {
  display: flex;
  flex-direction: column;
  min-width: 0;
}

.settings-btn {
  box-sizing: border-box;
  display: flex;
  align-items: center;
  gap: 7px;
  width: 100%;
  min-width: 0;
  padding: 4px 6px 4px 4px;
  border: 1px solid transparent;
  border-radius: 9px;
  font-size: 12px;
  color: var(--plugin-text-muted, #8a919f);
  transition: background 0.15s ease, border-color 0.15s ease, color 0.15s ease;
}

.settings-btn:hover {
  border-color: color-mix(in srgb, var(--plugin-accent, #2f6bff) 24%, transparent);
  background: color-mix(in srgb, var(--plugin-accent, #2f6bff) 9%, transparent);
  color: var(--plugin-accent, #2f6bff);
}

.settings-icon {
  display: grid;
  flex: none;
  place-items: center;
  width: 26px;
  height: 26px;
  border: 1px solid color-mix(in srgb, var(--plugin-border, #e6e8eb) 82%, transparent);
  border-radius: 8px;
  background: color-mix(in srgb, var(--plugin-surface, #fff) 78%, transparent);
  transition: background 0.15s ease, border-color 0.15s ease;
}

.settings-btn:hover .settings-icon {
  border-color: color-mix(in srgb, var(--plugin-accent, #2f6bff) 36%, var(--plugin-border, #e6e8eb));
  background: var(--plugin-accent-soft, rgba(47, 107, 255, 0.14));
}

.settings-icon svg {
  width: 16px;
  height: 16px;
}

.settings-label {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-align: left;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.settings-key {
  display: grid;
  flex: none;
  place-items: center;
  min-width: 16px;
  height: 16px;
  padding: 0 4px;
  border: 1px solid var(--plugin-border, #e6e8eb);
  border-radius: 5px;
  background: var(--plugin-surface, #fff);
  font-family: ui-monospace, 'Cascadia Mono', Consolas, monospace;
  font-size: 10px;
  line-height: 1;
  color: var(--plugin-text-muted, #8a919f);
}

.settings-btn:hover .settings-key {
  border-color: color-mix(in srgb, var(--plugin-accent, #2f6bff) 30%, var(--plugin-border, #e6e8eb));
  color: var(--plugin-accent, #2f6bff);
}

@media (max-width: 720px) {
  .sidebar {
    width: 60px;
    align-items: center;
    padding: 10px 4px;
  }

  .group-list,
  .sidebar-footer {
    width: 100%;
    align-items: center;
  }

  .group-item {
    flex-direction: column;
    gap: 2px;
    padding: 7px 2px;
  }

  .group-label,
  .settings-label,
  .settings-key {
    display: none;
  }

  .group-count {
    min-width: 0;
    text-align: center;
    font-size: 10px;
  }

  .settings-btn {
    justify-content: center;
    padding: 4px 2px;
  }
}

@media (prefers-color-scheme: dark) {
  .sidebar {
    background: var(--plugin-surface-alt, #35383d);
  }

  .group-item:hover,
  .settings-btn:hover {
    background: var(--plugin-accent-soft, rgba(88, 156, 255, 0.18));
  }
}

@media (prefers-reduced-motion: reduce) {
  .group-item,
  .settings-btn {
    transition: none;
  }
}
</style>
