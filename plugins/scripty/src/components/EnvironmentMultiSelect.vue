<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { EnvironmentSummary } from '../types/api'
import { ZCheckbox, ZInput, ZPopover, ZTag } from 'ztools-ui'
import AppIcon from './AppIcon.vue'

const props = defineProps<{
  modelValue: string[]
  environments: EnvironmentSummary[]
}>()

const emit = defineEmits<{ (event: 'update:modelValue', value: string[]): void }>()

const open = ref(false)
const search = ref('')

/** Global and disabled variables cannot be changed from the task form. */
function isLocked(variable: EnvironmentSummary) {
  return variable.scope === 'global' || !variable.enabled
}

/** Global enabled variables are always injected; other variables follow the task selection. */
function isChecked(variable: EnvironmentSummary) {
  if (variable.scope === 'global') return variable.enabled
  if (!variable.enabled) return false
  return props.modelValue.includes(variable.id)
}

const selected = computed(() => props.environments.filter(isChecked))
const visibleSelected = computed(() => selected.value.slice(0, 3))
const hiddenSelectedCount = computed(() => Math.max(0, selected.value.length - 3))

const filtered = computed(() => {
  const keyword = search.value.trim().toLocaleLowerCase()
  if (!keyword) return props.environments
  return props.environments.filter(variable =>
    `${variable.name} ${variable.note}`.toLocaleLowerCase().includes(keyword)
  )
})

/** Toggles one optional environment variable and emits a new selection snapshot. */
function toggle(variable: EnvironmentSummary, checked: boolean) {
  if (isLocked(variable)) return
  const next = new Set(props.modelValue)
  if (checked) next.add(variable.id)
  else next.delete(variable.id)
  emit('update:modelValue', [...next])
}

/** Removes one optional variable directly from its tag in the trigger. */
function remove(variable: EnvironmentSummary) {
  toggle(variable, false)
}

watch(open, visible => {
  if (!visible) search.value = ''
})
</script>

<template>
  <div class="env-multiselect">
    <ZPopover
      v-model:show="open"
      trigger="click"
      placement="bottom-start"
      width="trigger"
      :show-arrow="false"
    >
      <template #trigger>
        <button
          type="button"
          class="env-multiselect__trigger"
          :class="{ 'is-open': open }"
          aria-haspopup="listbox"
          :aria-expanded="open"
        >
          <span v-if="selected.length === 0" class="env-multiselect__placeholder">
            {{ environments.length === 0 ? '暂无环境变量' : '选择环境变量' }}
          </span>
          <span v-else class="env-multiselect__tags">
            <span
              v-for="variable in visibleSelected"
              :key="variable.id"
              class="env-multiselect__tag"
              :class="{ 'is-locked': isLocked(variable) }"
            >
              <span class="env-multiselect__tag-name">{{ variable.name }}</span>
              <span v-if="isLocked(variable)" class="env-multiselect__tag-lock">全局</span>
              <button
                v-else
                type="button"
                class="env-multiselect__tag-remove"
                :aria-label="`移除环境变量 ${variable.name}`"
                @click.stop="remove(variable)"
              >×</button>
            </span>
            <span v-if="hiddenSelectedCount > 0" class="env-multiselect__more">+{{ hiddenSelectedCount }}</span>
          </span>
          <AppIcon name="chevron-down" :size="14" class="env-multiselect__chevron" />
        </button>
      </template>
      <div class="env-multiselect__panel">
        <ZInput
          v-model="search"
          type="search"
          placeholder="搜索环境变量名称或备注"
          clearable
          aria-label="搜索环境变量"
        />
        <ul v-if="filtered.length > 0" class="env-multiselect__options" role="listbox" aria-multiselectable="true">
          <li v-for="variable in filtered" :key="variable.id">
            <div class="env-multiselect__option" :class="{ 'is-disabled': isLocked(variable) }">
              <ZCheckbox
                :model-value="isChecked(variable)"
                :disabled="isLocked(variable)"
                @update:model-value="(checked) => toggle(variable, checked)"
              >
                <span class="env-multiselect__option-name">{{ variable.name }}</span>
                <ZTag v-if="variable.scope === 'global'" size="small">全局</ZTag>
                <ZTag v-if="variable.sensitive" type="warning" size="small">敏感</ZTag>
                <span v-if="!variable.enabled" class="env-multiselect__option-disabled">已禁用</span>
              </ZCheckbox>
              <span v-if="variable.note" class="env-multiselect__option-note">{{ variable.note }}</span>
            </div>
          </li>
        </ul>
        <p v-else class="env-multiselect__empty">未找到匹配的环境变量</p>
      </div>
    </ZPopover>
  </div>
</template>

<style scoped lang="scss">
.env-multiselect {
  width: 100%;
  min-width: 0;
}

.env-multiselect :deep(.zt-popover) {
  display: flex;
  width: 100%;
}

.env-multiselect :deep(.zt-popover__trigger) {
  display: flex;
  width: 100%;
}

.env-multiselect__trigger {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  width: 100%;
  min-height: 36px;
  padding: 4px 10px;
  border: 1px solid var(--control-border);
  border-radius: 6px;
  background: var(--control-bg);
  color: var(--text-color);
  font: inherit;
  font-size: 13px;
  text-align: left;
  cursor: pointer;
  transition: border-color 0.15s ease, background-color 0.15s ease, box-shadow 0.15s ease;
}

.env-multiselect__trigger:hover {
  background: var(--hover-bg);
  border-color: color-mix(in srgb, var(--plugin-primary-color), black 15%);
}

.env-multiselect__trigger.is-open {
  border-color: color-mix(in srgb, var(--plugin-primary-color), black 15%);
  box-shadow: 0 0 0 3px var(--primary-light-bg);
  background: var(--active-bg);
}

.env-multiselect__placeholder {
  color: var(--placeholder-color);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.env-multiselect__tags {
  display: flex;
  flex: 1 1 auto;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px;
  min-width: 0;
}

.env-multiselect__tag {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  max-width: 100%;
  height: 22px;
  padding: 0 6px;
  border-radius: 6px;
  background: var(--surface-chip);
  color: var(--text-color);
  font-size: 12px;
  line-height: 1;
}

.env-multiselect__tag.is-locked {
  padding-right: 4px;
}

.env-multiselect__tag-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.env-multiselect__tag-lock {
  color: var(--text-secondary);
  font-size: 10px;
}

.env-multiselect__tag-remove {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 14px;
  height: 14px;
  padding: 0;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: var(--text-secondary);
  font-size: 12px;
  line-height: 1;
  cursor: pointer;
}

.env-multiselect__tag-remove:hover {
  background: color-mix(in srgb, var(--text-color) 12%, transparent);
  color: var(--text-color);
}

.env-multiselect__more {
  color: var(--text-secondary);
  font-size: 11px;
  line-height: 1;
}

.env-multiselect__chevron {
  flex: 0 0 auto;
  color: var(--text-secondary);
  transition: transform 0.15s ease;
}

.env-multiselect__trigger.is-open .env-multiselect__chevron {
  transform: rotate(180deg);
}

.env-multiselect__panel {
  display: grid;
  gap: 8px;
  width: 100%;
  min-width: 0;
  padding: 10px;
}

.env-multiselect__options {
  display: grid;
  gap: 2px;
  max-height: 240px;
  margin: 0;
  padding: 0;
  overflow-y: auto;
  list-style: none;
}

.env-multiselect__option {
  display: grid;
  gap: 2px;
  min-width: 0;
  padding: 4px 2px;
  border-radius: 6px;
}

.env-multiselect__option:hover {
  background: color-mix(in srgb, var(--text-color) 6%, transparent);
}

.env-multiselect__option.is-disabled {
  cursor: default;
}

.env-multiselect__option :deep(.zt-checkbox) {
  display: flex;
  align-items: center;
  gap: 6px;
  min-height: 24px;
}

.env-multiselect__option :deep(.zt-checkbox__label) {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  min-width: 0;
}

.env-multiselect__option-name {
  color: var(--text-color);
  font-size: 13px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.env-multiselect__option-disabled {
  color: var(--text-secondary);
  font-size: 11px;
}

.env-multiselect__option-note {
  padding-left: 20px;
  color: var(--text-secondary);
  font-size: 11px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.env-multiselect__empty {
  margin: 4px 0;
  padding: 10px 2px;
  color: var(--text-secondary);
  font-size: 12.5px;
  text-align: center;
}
</style>
