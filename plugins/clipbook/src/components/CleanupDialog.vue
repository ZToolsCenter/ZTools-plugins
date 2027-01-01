<script setup>
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { retentionTargets, timeRange } from '@/utils/historyCleanup'

const props = defineProps({
  request: { type: Object, required: true },
  snapshot: Object,
  busy: Boolean,
  error: String
})
const emit = defineEmits(['cancel', 'confirm', 'retry'])
const dialog = ref(null)
const range = ref('olderMonth')
const start = ref('')
const end = ref('')
const period = computed(() => timeRange(range.value, start.value, end.value, props.request.now))
const rules = computed(() => props.request.rules)
const targets = computed(() => {
  if (!props.snapshot) return []
  const { items } = props.snapshot
  if (rules.value) return retentionTargets(items, rules.value, props.request.now)
  if (!period.value) return []
  const [from, until] = period.value
  return items.filter(item => item.timestamp >= from && item.timestamp < until)
})
onMounted(() => dialog.value.showModal())
onBeforeUnmount(() => dialog.value.close())
</script>

<template>
  <dialog ref="dialog" class="cleanup-dialog" aria-labelledby="cleanup-title" :aria-busy="busy"
    @cancel.prevent="!busy && emit('cancel')" @click.self="!busy && emit('cancel')">
    <div class="cleanup-content">
      <h2 id="cleanup-title">{{ rules ? '确认自动清理规则' : '按时间清理历史' }}</h2>
      <p v-if="rules" class="rule-summary">
        {{ rules.days ? `超过 ${rules.days} 天自动过期` : '不过期' }}，{{ rules.limit ? `最多保留最新 ${rules.limit} 条` : '数量不限' }}。
      </p>
      <template v-else>
        <label for="cleanup-range">时间范围</label>
        <select id="cleanup-range" v-model="range" :disabled="busy">
          <option value="hour">最近 1 小时</option>
          <option value="today">今天</option>
          <option value="day">最近 24 小时</option>
          <option value="week">最近 7 天</option>
          <option value="olderWeek">早于 7 天</option>
          <option value="olderMonth">早于 30 天</option>
          <option value="custom">自定义日期</option>
          <option value="all">全部时间</option>
        </select>
        <div v-if="range === 'custom'" class="date-range">
          <input v-model="start" type="date" aria-label="开始日期" :disabled="busy" />
          <span>至</span>
          <input v-model="end" type="date" aria-label="结束日期" :disabled="busy" />
        </div>
      </template>
      <div class="cleanup-info">
        <p v-if="error" role="alert">{{ error }}</p>
        <p v-else-if="!snapshot" role="status">正在核对历史记录…</p>
        <p v-else-if="!rules && !period" role="status">请选择有效的起止日期，包含首尾两天。</p>
        <p v-else role="status">预计删除 <strong>{{ targets.length }}</strong> 条记录</p>
        <p>涵盖所有分类，保留置顶和收藏。删除后无法恢复。</p>
        <p v-if="snapshot?.skipped">已排除 {{ snapshot.skipped }} 条受保护或时间无效的记录。</p>
        <p v-if="rules">确认后将在后台持续清理现有和新增记录。</p>
      </div>
      <footer>
        <button type="button" :disabled="busy" autofocus @click="emit('cancel')">取消</button>
        <button v-if="error" type="button" @click="emit('retry')">重新核对</button>
        <button v-else type="button" class="confirm-cleanup" :class="{ danger: !rules }"
          :disabled="busy || !snapshot || (!rules && !targets.length)" @click="emit('confirm', targets)">
          {{ busy ? '处理中…' : rules ? '启用规则' : `删除 ${targets.length} 条` }}
        </button>
      </footer>
    </div>
  </dialog>
</template>

<style scoped>
.cleanup-dialog {
  width: min(400px, calc(100% - 28px));
  max-height: calc(100% - 28px);
  margin: auto;
  border: 1px solid var(--border-color);
  border-radius: 16px;
  color: var(--text-primary);
  background: var(--panel-bg);
  box-shadow: var(--panel-shadow);
  font-size: 14px;
}
dialog::backdrop { background: var(--overlay-color); }
.cleanup-content { padding: 20px; }
h2 { font-size: 17px; margin-bottom: 18px; }
label { display: block; font-size: 13px; color: var(--text-secondary); margin-bottom: 6px; }
select, input {
  min-width: 0;
  width: 100%;
  font: inherit;
  font-size: 13px;
  color: inherit;
  background: var(--panel-bg);
  border: 1px solid var(--border-color);
  border-radius: 8px;
  padding: 8px;
}
.date-range, footer { display: flex; align-items: center; gap: 8px; margin-top: 12px; }
.cleanup-info { border-radius: 10px; padding: 12px; background: var(--bg-hover-light); margin: 16px 0; }
.cleanup-info p { font-size: 13px; line-height: 1.65; color: var(--text-secondary); }
.cleanup-info p:first-child { color: var(--text-primary); font-size: 14px; margin-bottom: 4px; }
.cleanup-info p[role=alert], strong { color: var(--danger-fg); }
strong { font-size: 17px; font-variant-numeric: tabular-nums; }
footer { justify-content: flex-end; }
button { font: inherit; border: 0; padding: 8px 16px; border-radius: 8px; color: inherit; background: var(--bg-hover); cursor: pointer; }
.confirm-cleanup { background: var(--primary-color); color: var(--text-white); }
.danger { background: #c4333d; }
button:disabled { opacity: .5; cursor: default; }
button:enabled:hover { filter: brightness(.93); }
:focus-visible { outline: 2px solid var(--primary-color); outline-offset: 2px; }
@media (max-width: 375px) {
  .date-range { flex-direction: column; gap: 4px; }
}
</style>
