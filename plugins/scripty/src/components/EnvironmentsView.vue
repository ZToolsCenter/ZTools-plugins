<script setup lang="ts">
import {nextTick, onMounted, ref} from 'vue'
import type {EnvironmentInput, EnvironmentSummary} from '../types/api'
import AppIcon from './AppIcon.vue'
import {ZButton, ZDrawer, ZDrawerContent, ZInput, ZSwitch, ZTag} from "ztools-ui";

const emit = defineEmits<{ (event: 'feedback', type: 'success' | 'error', message: string): void }>()
const props = defineProps<{
  requestConfirmation: (options: {
    title: string;
    message: string;
    type: 'danger' | 'warning';
    confirmText: string;
    cancelText: string
  }) => Promise<boolean>
  /** Environment variable to highlight and scroll to after a task-card tag jump. */
  focusEnvironmentId?: string | null
}>()
const variables = ref<EnvironmentSummary[]>([])
const drawerVisible = ref(false)
const editingId = ref<string | null>(null)
const form = ref<EnvironmentInput>(emptyInput())
const revealedValues = ref<Record<string, string>>({})
const highlightedId = ref<string | null>(null)

/** Creates a fresh task-independent environment-variable draft. */
function emptyInput(): EnvironmentInput {
  return {name: '', value: '', note: '', scope: 'global', taskId: null, enabled: true, sensitive: false}
}

/** Loads environment variable summaries without requesting sensitive plaintext. */
async function loadData() {
  const variablesResult = await window.scripty?.environments?.list()
  if (variablesResult?.ok === true) variables.value = variablesResult.data
}

/** Opens an empty creation drawer. */
function createVariable() {
  editingId.value = null;
  form.value = emptyInput();
  drawerVisible.value = true
}

/** Opens an edit drawer; sensitive values remain blank unless explicitly replaced. */
function editVariable(variable: EnvironmentSummary) {
  editingId.value = variable.id
  form.value = {
    name: variable.name,
    value: variable.sensitive ? '' : variable.maskedValue,
    note: variable.note,
    scope: variable.scope,
    taskId: null,
    enabled: variable.enabled,
    sensitive: variable.sensitive
  }
  drawerVisible.value = true
}

/** Persists a new or edited environment variable and refreshes masked summaries. */
async function saveVariable() {
  const api = window.scripty?.environments
  if (!api) return
  form.value.taskId = null
  const result = editingId.value ? await api.update(editingId.value, form.value) : await api.create(form.value)
  if (result.ok === false) return emit('feedback', 'error', result.error.message)
  drawerVisible.value = false;
  await loadData();
  emit('feedback', 'success', editingId.value ? '环境变量已更新' : '环境变量已创建')
}

/** Reveals one sensitive value only after explicit warning confirmation. */
async function revealVariable(variable: EnvironmentSummary) {
  if (!await props.requestConfirmation({
    title: '查看敏感值',
    message: `显示 ${variable.name} 的本地明文值？`,
    type: 'warning',
    confirmText: '显示',
    cancelText: '取消'
  })) return
  const result = await window.scripty?.environments?.reveal(variable.id)
  if (result?.ok === false) return emit('feedback', 'error', result.error.message)
  if (result?.ok === true) revealedValues.value = {...revealedValues.value, [variable.id]: result.data.value}
}

/** Copies one value only after explicit confirmation and reveal through preload. */
async function copyVariable(variable: EnvironmentSummary) {
  if (!await props.requestConfirmation({
    title: '复制环境变量',
    message: `复制 ${variable.name} 的值到剪贴板？`,
    type: 'warning',
    confirmText: '复制',
    cancelText: '取消'
  })) return
  const result = await window.scripty?.environments?.reveal(variable.id)
  if (result?.ok === false) return emit('feedback', 'error', result.error.message)
  if (result?.ok === true) {
    await navigator.clipboard.writeText(result.data.value)
    emit('feedback', 'success', `${variable.name} 已复制`)
  }
}

/** Toggles one variable directly from the list while keeping its value inside preload. */
async function setEnabled(variable: EnvironmentSummary, enabled: boolean) {
  const result = await window.scripty?.environments?.setEnabled(variable.id, enabled)
  if (result?.ok === false) return emit('feedback', 'error', result.error.message)
  await loadData()
  emit('feedback', 'success', enabled ? `${variable.name} 已启用` : `${variable.name} 已禁用`)
}

/** Confirms and removes one environment variable. */
async function removeVariable(variable: EnvironmentSummary) {
  if (!await props.requestConfirmation({
    title: '删除环境变量',
    message: `确定删除 ${variable.name}？`,
    type: 'danger',
    confirmText: '删除',
    cancelText: '取消'
  })) return
  const result = await window.scripty?.environments?.remove(variable.id)
  if (result?.ok === false) return emit('feedback', 'error', result.error.message)
  await loadData();
  emit('feedback', 'success', `已删除 ${variable.name}`)
}

/** Highlights and scrolls to the requested variable after arriving from a task-card tag. */
async function focusEnvironment(id?: string | null) {
  if (!id || !variables.value.some(variable => variable.id === id)) return
  highlightedId.value = id
  await nextTick()
  document.getElementById(`environment-row-${id}`)?.scrollIntoView({ block: 'center', behavior: 'smooth' })
}

onMounted(async () => {
  await loadData()
  await focusEnvironment(props.focusEnvironmentId)
})
</script>

<template>
  <section class="environments-view">
    <ZDrawer v-model:show="drawerVisible" placement="right" :width="440" trap-focus>
      <ZDrawerContent :title="editingId ? '编辑环境变量' : '创建环境变量'" closable>
        <form class="settings-form task-form" @submit.prevent="saveVariable">
          <div class="settings-row settings-row--stacked">
            <div class="settings-row__copy">
              <span class="settings-row__title">名称</span>
              <span class="settings-row__desc">仅支持字母、数字和下划线，需以字母或下划线开头</span>
            </div>
            <div class="settings-row__control">
              <ZInput v-model="form.name" placeholder="API_TOKEN"/>
            </div>
          </div>
          <div class="settings-row settings-row--stacked">
            <div class="settings-row__copy">
              <span class="settings-row__title">值</span>
              <span class="settings-row__desc">敏感变量会在列表中遮罩显示，需要确认后才能查看明文</span>
            </div>
            <div class="settings-row__control">
              <ZInput v-model="form.value" :type="form.sensitive ? 'password' : 'text'" placeholder="变量值"/>
            </div>
          </div>
          <div class="settings-row">
            <div class="settings-row__copy">
              <span class="settings-row__title">全局变量</span>
              <span class="settings-row__desc">开启后自动应用于所有任务，任务中默认选中且不可取消</span>
            </div>
            <div class="settings-row__control">
              <ZSwitch :model-value="form.scope === 'global'" @update:model-value="(global) => (form.scope = global ? 'global' : 'task')"/>
            </div>
          </div>
          <div class="settings-row settings-row--stacked">
            <div class="settings-row__copy">
              <span class="settings-row__title">备注</span>
              <span class="settings-row__desc">可选，最多 500 个字符</span>
            </div>
            <div class="settings-row__control">
              <ZInput v-model="form.note"/>
            </div>
          </div>
          <div class="settings-row">
            <div class="settings-row__copy">
              <span class="settings-row__title">启用</span>
              <span class="settings-row__desc">关闭后该变量不再注入任何任务</span>
            </div>
            <div class="settings-row__control">
              <ZSwitch v-model="form.enabled"/>
            </div>
          </div>
          <div class="settings-row">
            <div class="settings-row__copy">
              <span class="settings-row__title">敏感值</span>
              <span class="settings-row__desc">默认隐藏明文，查看或复制前需要确认</span>
            </div>
            <div class="settings-row__control">
              <ZSwitch v-model="form.sensitive"/>
            </div>
          </div>
        </form>
        <template #footer>
          <div class="drawer-actions">
            <ZButton @click="drawerVisible=false">取消</ZButton>
            <ZButton type="primary" @click="saveVariable">保存</ZButton>
          </div>
        </template>
      </ZDrawerContent>
    </ZDrawer>
    <div class="section-heading">
      <div><h2>环境变量</h2></div>
      <div class="section-heading__actions">
        <ZButton type="default" @click="createVariable">
          <template #icon>
            <AppIcon name="plus" :size="15"/>
          </template>
          创建变量
        </ZButton>
      </div>
    </div>
    <div class="view-body">
      <div v-if="variables.length === 0" class="empty-state">
        <div class="empty-state__mark">E</div>
        <h3>还没有环境变量</h3></div>
      <ul v-else class="environment-list">
        <li
          v-for="variable in variables"
          :id="`environment-row-${variable.id}`"
          :key="variable.id"
          class="environment-row"
          :class="{ 'environment-row--highlight': highlightedId === variable.id }"
        >
          <div class="environment-row__header">
            <div class="environment-row__title">
              <strong>{{ variable.name }}</strong>
              <ZTag size="small">{{ variable.scope === 'global' ? '全局' : '按任务选择' }}</ZTag>
              <ZTag v-if="variable.sensitive" type="warning" size="small">敏感</ZTag>
            </div>
            <div class="environment-row__actions">
              <ZButton v-if="variable.sensitive" type="text" size="small" class="icon-button" aria-label="查看变量"
                       title="查看" @click="revealVariable(variable)">
                <template #icon>
                  <AppIcon name="eye" :size="15"/>
                </template>
              </ZButton>
              <ZButton type="text" size="small" class="icon-button" aria-label="复制变量" title="复制"
                       @click="copyVariable(variable)">
                <template #icon>
                  <AppIcon name="copy" :size="15"/>
                </template>
              </ZButton>
              <ZButton type="text" size="small" class="icon-button" aria-label="编辑变量" title="编辑"
                       @click="editVariable(variable)">
                <template #icon>
                  <AppIcon name="edit" :size="15"/>
                </template>
              </ZButton>
              <ZButton type="danger" size="small" class="icon-button" aria-label="删除变量" title="删除"
                       @click="removeVariable(variable)">
                <template #icon>
                  <AppIcon name="trash" :size="15"/>
                </template>
              </ZButton>
            </div>
          </div>
          <p class="environment-row__value">{{ revealedValues[variable.id] ?? variable.maskedValue }}</p>
          <div class="environment-row__footer">
            <span class="environment-row__note">{{ variable.note || '暂无备注' }}</span>
            <div class="environment-row__toggle">
              <span>{{ variable.enabled ? '已启用' : '已禁用' }}</span>
              <ZSwitch :model-value="variable.enabled" size="small"
                       :aria-label="`${variable.enabled ? '禁用' : '启用'}变量 ${variable.name}`"
                       @update:model-value="(enabled) => setEnabled(variable, enabled)"/>
            </div>
          </div>
        </li>
      </ul>
    </div>
  </section>
</template>

<style scoped lang="scss">
.environments-view {
  padding-top: 0;
}

.security-notice {
  max-width: 680px;
  margin-top: 10px !important;
  padding: 9px 12px;
  border-left: 3px solid var(--warning-color);
  background: var(--surface-warning);
  line-height: 1.6;
}

.environment-list {
  display: grid;
  gap: 10px;
  margin: 0;
  padding: 0;
  list-style: none;
  min-width: 0;
}

.environment-row {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
  padding: 14px 16px;
  border-radius: 12px;
  background: var(--surface-card);
  box-shadow: var(--shadow-card);
  width: 100%;
  transition: background-color 0.2s ease, box-shadow 0.2s ease;
}

.environment-row--highlight {
  background: var(--surface-card-hover);
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--plugin-primary-color) 45%, transparent), var(--shadow-card-hover);
}

.environment-row__header {
  display: flex;
  min-width: 0;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
}

.environment-row__title {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}

.environment-row__title strong {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.environment-row__actions {
  display: flex;
  flex: 0 0 auto;
  align-items: center;
  gap: 8px;
}

.environment-row__value {
  min-width: 0;
  margin: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--text-secondary);
  font-family: "SFMono-Regular", Consolas, monospace;
}

.environment-row__footer {
  display: flex;
  min-width: 0;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.environment-row__toggle {
  display: flex;
  align-items: center;
  gap: 10px;
  flex: 0 0 auto;
}

.environment-row__note,
.environment-row__toggle > span {
  color: var(--text-secondary);
  font-size: 12px;
}

.environment-row__note {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
