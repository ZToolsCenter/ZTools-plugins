<script setup lang="ts">
import { ref, computed, onMounted, watch } from 'vue'
import { ElMessage } from 'element-plus'
import type {
  AlignMode,
  DayFilter,
  DaySchedule,
  PopupNotify,
  PopupPreset,
  Reminder,
  ReminderFormData,
  ReminderGroup,
  ReminderType,
  TriggerRule
} from '../../types/reminder'
import {
  DAY_FILTER_LABELS,
  REMINDER_TYPE_LABELS,
  POPUP_PRESET_LABELS,
  POPUP_PRESET_COLORS,
  POPUP_OPACITY_MIN,
  POPUP_OPACITY_MAX,
  POPUP_DURATION_MIN,
  POPUP_DURATION_MAX,
  createPopupNotify,
  normalizePopupNotify,
  createRule,
  describeRule,
  migrateReminder
} from '../../types/reminder'
import { useReminders } from '../../composables/useReminders'
import OnceForm from './form/OnceForm.vue'
import DailyForm from './form/DailyForm.vue'
import IntervalForm from './form/IntervalForm.vue'

const props = defineProps<{
  editReminder?: Reminder | null
  groups?: ReminderGroup[]
}>()

const emit = defineEmits<{
  save: [data: ReminderFormData]
  cancel: []
}>()

const { addGroup } = useReminders()

const TYPE_DESCRIPTIONS: Record<ReminderType, string> = {
  interval: '在所选星期的时间段内，每隔固定间隔提醒一次，适合久坐、喝水等循环提醒',
  daily: '在所选星期的固定时刻提醒一次',
  once: '在指定的日期和时刻只提醒一次，触发后自动标记为已触发'
}

interface RuleDraft {
  key: string
  // 编辑已有规则时保留原始对象：id/createdAt/lastTriggered/firedAt 等触发状态要带回存储
  source?: TriggerRule
  type: ReminderType
  enabled: boolean
  expanded: boolean
  dayFilter: DayFilter
  // 各类型参数缓存：切换类型/折叠时回写，子表单重新挂载时作为初始值
  once: { triggerAt?: number }
  daily: { weekdays: number[]; triggerTime: string }
  interval: { schedules: DaySchedule[]; interval: number; align: AlignMode }
}

interface RuleFormInstance {
  validate: () => boolean
  getData: () => any
}

const form = ref({ title: '', content: '', groupId: '' })
const drafts = ref<RuleDraft[]>([])

// 提醒方式：notification=系统通知（默认，notify 不落库），popup=屏幕弹窗
const notifyMode = ref<'notification' | 'popup'>('notification')
const notify = ref<PopupNotify>(createPopupNotify())

// 预设图标与弹窗页保持一致的字形
const POPUP_PRESET_GLYPHS: Record<PopupPreset, string> = {
  info: 'i',
  warning: '!',
  danger: '✕',
  relax: '✓'
}

// ==================== 弹窗效果预览 ====================
function hexToRgb(hex: string): string {
  const v = hex.replace('#', '')
  return `${parseInt(v.slice(0, 2), 16)}, ${parseInt(v.slice(2, 4), 16)}, ${parseInt(v.slice(4, 6), 16)}`
}

// 浅色背景换深色文字，与弹窗页的判断规则一致
function isLightBg(hex: string): boolean {
  const v = hex.replace('#', '')
  const r = parseInt(v.slice(0, 2), 16)
  const g = parseInt(v.slice(2, 4), 16)
  const b = parseInt(v.slice(4, 6), 16)
  return (0.299 * r + 0.587 * g + 0.114 * b) / 255 > 0.62
}

const previewStyle = computed(() => ({
  background: `rgba(${hexToRgb(notify.value.bgColor)}, ${notify.value.opacity / 100})`,
  color: isLightBg(notify.value.bgColor) ? '#1d2129' : '#ffffff'
}))

// 切换样式预设时套用该预设的默认背景色
function changePreset(preset: PopupPreset): void {
  notify.value.preset = preset
  notify.value.bgColor = POPUP_PRESET_COLORS[preset]
}

// 子表单实例：key = 规则 key + ':' + 规则类型，不同类型间切换时各自挂载
const ruleForms = new Map<string, RuleFormInstance>()

function setRuleForm(d: RuleDraft, el: any): void {
  // 卸载回调不删除实例：切类型时新旧实例的卸载顺序不可靠，留着旧键也不会被读取
  if (el) ruleForms.set(d.key + ':' + d.type, el as RuleFormInstance)
}

function getRuleForm(d: RuleDraft): RuleFormInstance | undefined {
  return ruleForms.get(d.key + ':' + d.type)
}

let ruleKeySeed = 0
function nextRuleKey(): string {
  ruleKeySeed += 1
  return 'r' + Date.now().toString(36) + ruleKeySeed
}

function draftFromRule(rule: TriggerRule): RuleDraft {
  const draft: RuleDraft = {
    key: rule.id,
    source: rule,
    type: rule.type,
    enabled: rule.enabled,
    expanded: false,
    dayFilter: rule.type === 'once' ? 'all' : rule.dayFilter,
    once: {},
    daily: { weekdays: [], triggerTime: '09:00' },
    interval: { schedules: [], interval: 60, align: 'start' }
  }
  if (rule.type === 'once') {
    draft.once = { triggerAt: rule.triggerAt }
  } else if (rule.type === 'daily') {
    draft.daily = { weekdays: [...rule.weekdays], triggerTime: rule.triggerTime }
  } else {
    draft.interval = {
      schedules: rule.schedules.map(s => ({ ...s })),
      interval: rule.interval,
      align: rule.align
    }
  }
  return draft
}

function draftFromNew(type: ReminderType): RuleDraft {
  const draft = draftFromRule(createRule(type))
  draft.key = nextRuleKey()
  draft.source = undefined
  draft.expanded = true
  return draft
}

function loadFromReminder(r: Reminder): void {
  const migrated = migrateReminder(r)
  form.value = { title: migrated.title, content: migrated.content, groupId: migrated.groupId || '' }
  drafts.value = migrated.rules.map(draftFromRule)
  drafts.value.forEach((d, i) => { d.expanded = i === 0 })
  ruleForms.clear()
  const saved = normalizePopupNotify(migrated.notify)
  if (saved) {
    notifyMode.value = 'popup'
    notify.value = saved
  } else {
    notifyMode.value = 'notification'
    notify.value = createPopupNotify()
  }
}

function resetForm(): void {
  form.value = { title: '', content: '', groupId: '' }
  drafts.value = [draftFromNew('interval')]
  ruleForms.clear()
  notifyMode.value = 'notification'
  notify.value = createPopupNotify()
}

onMounted(() => {
  if (props.editReminder) loadFromReminder(props.editReminder)
  else resetForm()
})

watch(() => props.editReminder, (val) => {
  if (val) loadFromReminder(val)
  else resetForm()
})

// 下拉里直接输入的新组名会以文本为值，保存时换成真实分组 id
function resolveGroupId(value?: string): string | undefined {
  const v = (value || '').trim()
  if (!v) return undefined
  if ((props.groups || []).some(g => g.id === v)) return v
  if (typeof window.services?.addGroup !== 'function') return undefined
  const group = addGroup(v)
  return group ? group.id : undefined
}

// ==================== 规则编辑 ====================

function expandRule(d: RuleDraft): void {
  for (const other of drafts.value) {
    if (other === d) continue
    // 折叠前先回写缓存，保证折叠态的摘要显示的是最新配置
    if (other.expanded) syncDraftCache(other)
    other.expanded = false
  }
  d.expanded = true
}

function toggleRule(d: RuleDraft): void {
  if (d.expanded) {
    syncDraftCache(d)
    d.expanded = false
    return
  }
  expandRule(d)
}

// 把子表单当前值写回缓存：折叠、切换类型、以及重新挂载时都要用
function syncDraftCache(d: RuleDraft): void {
  const inst = getRuleForm(d)
  if (!inst) return
  try {
    const data = inst.getData()
    if (d.type === 'once') {
      if (Number.isFinite(data.triggerAt)) d.once = { triggerAt: data.triggerAt }
    } else if (d.type === 'daily') {
      const weekdays = [...(data.weekdays || [])]
      // 空选择是非法状态（保存时会被拦下）：不要用它覆盖缓存，否则子表单 watch 到
      // props 变化会按默认值重新灌回「全选」，把用户刚清掉的选择冲掉
      if (weekdays.length) d.daily = { weekdays, triggerTime: data.triggerTime }
    } else {
      const schedules = data.schedules || []
      if (schedules.length) {
        d.interval = {
          schedules: schedules.map((s: DaySchedule) => ({ ...s })),
          interval: data.interval,
          align: data.align === 'create' ? 'create' : 'start'
        }
      }
    }
  } catch {
    // getData 不应抛错，这里仅防御：缓存失败不影响保存（保存时以子表单为准）
  }
}

function changeType(d: RuleDraft, type: ReminderType): void {
  if (d.type === type) return
  syncDraftCache(d)
  d.type = type
  expandRule(d)
}

// 添加规则：默认复制上一次规则的配置（类型、星期、时间、触发日），只需改差异部分
function addRule(): void {
  const prev = drafts.value[drafts.value.length - 1]
  const draft = prev ? cloneDraft(prev) : draftFromNew('daily')
  drafts.value.push(draft)
  expandRule(draft)
}

function cloneDraft(src: RuleDraft): RuleDraft {
  // 以子表单当前值为准：用户可能正在编辑最后一条规则、还没折叠
  syncDraftCache(src)
  return {
    key: nextRuleKey(),
    type: src.type,
    enabled: src.enabled,
    expanded: true,
    dayFilter: src.dayFilter,
    once: { ...src.once },
    daily: { weekdays: [...src.daily.weekdays], triggerTime: src.daily.triggerTime },
    interval: {
      schedules: src.interval.schedules.map(s => ({ ...s })),
      interval: src.interval.interval,
      align: src.interval.align
    }
  }
}

function removeRule(d: RuleDraft): void {
  if (drafts.value.length <= 1) {
    ElMessage.warning('至少保留一条规则')
    return
  }
  drafts.value = drafts.value.filter(x => x !== d)
}

// 折叠态的规则摘要（直接复用列表项的格式化逻辑）
function draftSummary(d: RuleDraft): string {
  const base = { id: d.key, enabled: d.enabled, createdAt: d.source?.createdAt || 0 }
  if (d.type === 'once') {
    return describeRule({ ...base, type: 'once', triggerAt: d.once.triggerAt || 0 })
  }
  if (d.type === 'daily') {
    return describeRule({
      ...base,
      type: 'daily',
      weekdays: d.daily.weekdays,
      triggerTime: d.daily.triggerTime,
      dayFilter: d.dayFilter
    })
  }
  return describeRule({
    ...base,
    type: 'interval',
    schedules: d.interval.schedules,
    interval: d.interval.interval,
    align: d.interval.align,
    dayFilter: d.dayFilter
  })
}

// ==================== 一次性规则的初始值 ====================

function onceInitialDate(d: RuleDraft): string | undefined {
  const ts = d.once.triggerAt
  if (!ts || !Number.isFinite(ts)) return undefined
  const dt = new Date(ts)
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`
}

function onceInitialTime(d: RuleDraft): string | undefined {
  const ts = d.once.triggerAt
  if (!ts || !Number.isFinite(ts)) return undefined
  const dt = new Date(ts)
  return `${String(dt.getHours()).padStart(2, '0')}:${String(dt.getMinutes()).padStart(2, '0')}`
}

// 编辑历史一次性规则时，原始时刻（时刻没改动则允许保留过去的时刻，不阻断整条任务保存）
function onceOriginalTriggerAt(d: RuleDraft): number | undefined {
  const src = d.source
  return src && src.type === 'once' ? src.triggerAt : undefined
}

// ==================== 保存 ====================

function buildRule(d: RuleDraft, data: any): TriggerRule {
  const base = {
    id: d.source?.id || d.key,
    enabled: d.enabled,
    createdAt: d.source?.createdAt || Date.now(),
    lastTriggered: d.source?.lastTriggered
  }
  if (d.type === 'once') {
    const source = d.source?.type === 'once' ? d.source : undefined
    // 改了时刻就重新变成待触发；没改则保留「已触发」状态
    const keepFired = !!source && source.triggerAt === data.triggerAt
    return {
      ...base,
      type: 'once',
      triggerAt: Number(data.triggerAt) || 0,
      firedAt: keepFired && source ? source.firedAt : undefined
    }
  }
  if (d.type === 'daily') {
    return {
      ...base,
      type: 'daily',
      weekdays: [...(data.weekdays || [])].sort((a: number, b: number) => a - b),
      triggerTime: data.triggerTime,
      dayFilter: d.dayFilter
    }
  }
  return {
    ...base,
    type: 'interval',
    schedules: (data.schedules || []).map((s: DaySchedule) => ({ ...s })),
    interval: data.interval,
    align: data.align === 'create' ? 'create' : 'start',
    dayFilter: d.dayFilter
  }
}

// 判重只看调度参数：同一任务里两条完全相同的规则没有意义
function ruleSignature(rule: TriggerRule): unknown[] {
  if (rule.type === 'once') return ['once', rule.triggerAt]
  if (rule.type === 'daily') {
    return ['daily', [...rule.weekdays].sort((a, b) => a - b).join(','), rule.triggerTime, rule.dayFilter]
  }
  // 时段顺序不影响语义：排序后再序列化，避免历史数据顺序不同被判成两条不同规则
  const schedules = [...rule.schedules].sort((a, b) =>
    a.weekday - b.weekday || a.startTime.localeCompare(b.startTime) || a.endTime.localeCompare(b.endTime)
  )
  return ['interval', JSON.stringify(schedules), rule.interval, rule.align, rule.dayFilter]
}

function handleSubmit(): void {
  // 没重启 ZTools 时 preload 还是 1.4.x 的旧调度模块，只认旧的单类型字段；
  // 这时保存会落出一条「没有规则、永远不触发」的任务，直接拦下并提示重启
  if (window.services?.supportsMultiRules !== true) {
    ElMessage.warning('定时提醒的调度模块已更新，请重启 ZTools 后再保存')
    return
  }
  if (!form.value.title.trim()) {
    ElMessage.warning('请输入提醒标题')
    return
  }
  if (!drafts.value.length) {
    ElMessage.warning('请至少添加一条提醒规则')
    return
  }

  const rules: TriggerRule[] = []
  const seen = new Set<string>()
  for (const d of drafts.value) {
    const inst = getRuleForm(d)
    if (!inst) {
      expandRule(d)
      ElMessage.warning('请完善提醒规则')
      return
    }
    if (!inst.validate()) {
      expandRule(d)
      return
    }
    const rule = buildRule(d, inst.getData())
    const signature = JSON.stringify(ruleSignature(rule))
    if (seen.has(signature)) {
      expandRule(d)
      ElMessage.warning('存在完全相同的规则，请合并或删除其中一条')
      return
    }
    seen.add(signature)
    rules.push(rule)
  }

  emit('save', {
    title: form.value.title,
    content: form.value.content,
    rules,
    groupId: resolveGroupId(form.value.groupId),
    notify: notifyMode.value === 'popup' ? { ...notify.value } : undefined
  })
}
</script>

<template>
  <div class="reminder-form">
    <div class="form-header">
      <h3>{{ editReminder ? '编辑提醒' : '新建提醒' }}</h3>
    </div>

    <div class="form-body">
      <div class="form-row">
        <div class="form-item form-col-title">
          <label>提醒标题</label>
          <el-input v-model="form.title" size="small" placeholder="输入提醒标题" maxlength="50" clearable />
        </div>
        <div class="form-item form-col-group">
          <label>分组</label>
          <el-select
            v-model="form.groupId"
            size="small"
            filterable
            allow-create
            default-first-option
            placeholder="不分组，可输入新组名"
          >
            <el-option label="不分组" value="" />
            <el-option v-for="g in groups || []" :key="g.id" :label="g.name" :value="g.id" />
          </el-select>
        </div>
      </div>

      <div class="form-item">
        <label>提醒内容</label>
        <el-input v-model="form.content" type="textarea" size="small" placeholder="输入提醒内容（可选）" :rows="2" maxlength="200" show-word-limit />
      </div>

      <div class="form-item">
        <label>提醒方式</label>
        <el-radio-group v-model="notifyMode" size="small">
          <el-radio-button value="notification">系统通知</el-radio-button>
          <el-radio-button value="popup">屏幕弹窗</el-radio-button>
        </el-radio-group>
        <div class="form-tip">屏幕弹窗在屏幕正中央弹出独立窗口，比系统通知更容易被注意到</div>
      </div>

      <template v-if="notifyMode === 'popup'">
        <div class="form-item">
          <label>弹窗样式</label>
          <el-radio-group
            :model-value="notify.preset"
            size="small"
            @update:model-value="(v: string | number | boolean | undefined) => changePreset(v as PopupPreset)"
          >
            <el-radio-button v-for="(label, key) in POPUP_PRESET_LABELS" :key="key" :value="key">
              {{ label }}
            </el-radio-button>
          </el-radio-group>
          <div class="form-tip">预设样式决定默认背景色，也可在下方自定义背景颜色</div>
        </div>

        <div class="form-item popup-style-row">
          <div class="popup-style-col">
            <label>背景颜色</label>
            <el-color-picker v-model="notify.bgColor" size="small" />
          </div>
          <div class="popup-style-col popup-opacity-col">
            <label>背景不透明度 {{ notify.opacity }}%</label>
            <el-slider v-model="notify.opacity" size="small" :min="POPUP_OPACITY_MIN" :max="POPUP_OPACITY_MAX" />
          </div>
        </div>

        <div class="form-item">
          <label>关闭方式</label>
          <el-radio-group v-model="notify.closeMode" size="small">
            <el-radio-button value="auto">自动关闭</el-radio-button>
            <el-radio-button value="manual">手动关闭</el-radio-button>
          </el-radio-group>
          <div v-if="notify.closeMode === 'auto'" class="popup-duration">
            显示 <el-input-number v-model="notify.duration" size="small" :min="POPUP_DURATION_MIN" :max="POPUP_DURATION_MAX" /> 秒后自动关闭
          </div>
          <div class="form-tip" v-else>弹窗停留直到手动点击关闭；按住顶部标题区域可拖动窗口</div>
        </div>

        <div class="form-item">
          <label>效果预览</label>
          <div class="popup-preview" :style="previewStyle">
            <div class="popup-preview-head">
              <span class="popup-preview-badge">{{ POPUP_PRESET_GLYPHS[notify.preset] }}</span>
              <span class="popup-preview-title">{{ form.title.trim() || '提醒标题' }}</span>
            </div>
            <div class="popup-preview-body">{{ form.content.trim() || '提醒内容显示在这里' }}</div>
            <div class="popup-preview-foot">
              <span class="popup-preview-tip">
                {{ notify.closeMode === 'auto' ? notify.duration + ' 秒后自动关闭' : '手动关闭 · 可拖动' }}
              </span>
            </div>
          </div>
        </div>
      </template>

      <div class="form-item">
        <div class="rules-header">
          <label>提醒规则</label>
          <span class="rules-tip">同一任务可配置多条规则，任意一条到点即提醒一次</span>
        </div>

        <div
          v-for="(d, i) in drafts"
          :key="d.key"
          :class="['rule-card', { expanded: d.expanded }]"
        >
          <div class="rule-head" @click="toggleRule(d)">
            <span class="rule-index">规则 {{ i + 1 }}</span>
            <span class="rule-summary">{{ d.expanded ? REMINDER_TYPE_LABELS[d.type] : draftSummary(d) }}</span>
            <el-switch v-model="d.enabled" size="small" title="启用/停用该规则" @click.stop />
            <button
              class="rule-del"
              :disabled="drafts.length <= 1"
              title="删除该规则"
              @click.stop="removeRule(d)"
            >
              ×
            </button>
            <span class="rule-arrow" :class="{ open: d.expanded }">▾</span>
          </div>

          <div v-show="d.expanded" class="rule-body">
            <div class="form-item">
              <el-radio-group
                :model-value="d.type"
                size="small"
                @update:model-value="(v: string | number | boolean | undefined) => changeType(d, v as ReminderType)"
              >
                <el-radio-button v-for="(label, key) in REMINDER_TYPE_LABELS" :key="key" :value="key">
                  {{ label }}
                </el-radio-button>
              </el-radio-group>
              <div class="form-tip">{{ TYPE_DESCRIPTIONS[d.type] }}</div>
            </div>

            <div class="form-item" v-if="d.type !== 'once'">
              <label>触发日</label>
              <el-radio-group v-model="d.dayFilter" size="small">
                <el-radio-button v-for="(label, key) in DAY_FILTER_LABELS" :key="key" :value="key">
                  {{ label }}
                </el-radio-button>
              </el-radio-group>
              <div class="form-tip" v-if="d.dayFilter !== 'all'">
                按国家法定节假日安排（含调休）判断，与所选星期同时生效
              </div>
            </div>

            <OnceForm
              v-if="d.type === 'once'"
              :ref="(el) => setRuleForm(d, el)"
              :initial-date="onceInitialDate(d)"
              :initial-time="onceInitialTime(d)"
              :original-trigger-at="onceOriginalTriggerAt(d)"
            />
            <DailyForm
              v-if="d.type === 'daily'"
              :ref="(el) => setRuleForm(d, el)"
              :initial-weekdays="d.daily.weekdays"
              :initial-time="d.daily.triggerTime"
            />
            <IntervalForm
              v-if="d.type === 'interval'"
              :ref="(el) => setRuleForm(d, el)"
              :initial-schedules="d.interval.schedules"
              :initial-interval="d.interval.interval"
              :initial-align="d.interval.align"
            />
          </div>
        </div>

        <el-button class="add-rule" size="small" plain @click="addRule">+ 添加规则</el-button>
      </div>
    </div>

    <div class="form-actions">
      <el-button size="small" @click="emit('cancel')">取消</el-button>
      <el-button size="small" type="primary" @click="handleSubmit">保存</el-button>
    </div>
  </div>
</template>

<style scoped>
.reminder-form {
  /* 统一表单内所有 Element Plus 控件的默认高度为小号，消除大小不一 */
  --el-component-size: 24px;
  display: flex;
  flex-direction: column;
  min-height: 0;
}

.form-header {
  flex-shrink: 0;
}

.form-header h3 {
  margin: 0 0 12px 0;
  font-size: 16px;
  color: var(--el-text-color-primary);
}

/* 中间区域内部滚动，底部操作栏固定可见，不再需要翻页找保存按钮 */
.form-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overflow-x: hidden;
  padding-right: 6px;
}

.form-item {
  margin-bottom: 10px;
}

.form-item label {
  display: block;
  font-size: 13px;
  color: var(--el-text-color-secondary);
  margin-bottom: 5px;
}

.form-tip {
  font-size: 11px;
  color: var(--el-text-color-placeholder);
  margin-top: 4px;
  line-height: 1.5;
}

.form-row {
  display: flex;
  gap: 10px;
}

.form-col-title {
  flex: 1.6;
  min-width: 0;
}

.form-col-group {
  flex: 1;
  min-width: 0;
}

/* ===== 弹窗提醒配置 ===== */
.popup-style-row {
  display: flex;
  gap: 18px;
}

.popup-style-col {
  flex-shrink: 0;
}

.popup-style-col label {
  margin-bottom: 8px;
}

.popup-opacity-col {
  flex: 1;
  min-width: 160px;
}

.popup-opacity-col :deep(.el-slider) {
  margin-top: 10px;
  padding-right: 8px;
}

.popup-duration {
  margin-top: 8px;
  font-size: 12px;
  color: var(--el-text-color-secondary);
  display: flex;
  align-items: center;
  gap: 6px;
}

.popup-preview {
  border-radius: 10px;
  padding: 12px 14px;
  box-shadow: 0 6px 18px rgba(0, 0, 0, 0.25);
  transition: background 0.15s, color 0.15s;
}

.popup-preview-head {
  display: flex;
  align-items: center;
  gap: 8px;
}

.popup-preview-badge {
  flex-shrink: 0;
  width: 24px;
  height: 24px;
  border-radius: 50%;
  background: rgba(255, 255, 255, 0.25);
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 13px;
  font-weight: 700;
}

.popup-preview-title {
  flex: 1;
  min-width: 0;
  font-size: 14px;
  font-weight: 600;
  text-align: center;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.popup-preview-body {
  padding: 6px 0 0;
  font-size: 12px;
  line-height: 1.6;
  text-align: center;
  opacity: 0.95;
  white-space: pre-wrap;
  word-break: break-word;
}

.popup-preview-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 8px 0 0;
}

.popup-preview-tip {
  font-size: 11px;
  opacity: 0.8;
}

.rules-header {
  display: flex;
  align-items: baseline;
  gap: 8px;
  margin-bottom: 8px;
}

.rules-header label {
  margin-bottom: 0;
}

.rules-tip {
  font-size: 11px;
  color: var(--el-text-color-placeholder);
}

.rule-card {
  border: 1px solid var(--el-border-color-lighter);
  border-radius: 8px;
  margin-bottom: 10px;
  background: var(--el-bg-color);
  overflow: hidden;
}

.rule-card.expanded {
  border-color: var(--el-border-color);
}

.rule-head {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 10px;
  cursor: pointer;
  user-select: none;
}

.rule-head:hover {
  background: var(--el-fill-color-lighter);
}

.rule-index {
  flex-shrink: 0;
  font-size: 12px;
  color: var(--el-text-color-secondary);
}

.rule-summary {
  flex: 1;
  min-width: 0;
  font-size: 12px;
  color: var(--el-text-color-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.rule-del {
  flex-shrink: 0;
  width: 20px;
  height: 20px;
  padding: 0;
  border: none;
  border-radius: 4px;
  background: transparent;
  color: var(--el-text-color-secondary);
  font-size: 14px;
  line-height: 1;
  cursor: pointer;
}

.rule-del:hover:not(:disabled) {
  background: var(--el-color-danger-light-9);
  color: var(--el-color-danger);
}

.rule-del:disabled {
  opacity: 0.35;
  cursor: not-allowed;
}

.rule-arrow {
  flex-shrink: 0;
  font-size: 12px;
  color: var(--el-text-color-placeholder);
  transition: transform 0.2s;
}

.rule-arrow.open {
  transform: rotate(180deg);
}

.rule-body {
  padding: 4px 10px 8px;
  border-top: 1px solid var(--el-border-color-lighter);
}

.add-rule {
  width: 100%;
}

.form-actions {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
  padding: 8px 0;
  margin-top: 4px;
  border-top: 1px solid var(--el-border-color-lighter);
  background: var(--el-bg-color);
}
</style>