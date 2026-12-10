<script setup lang="ts">
import { ref, computed, onMounted, watch } from 'vue'
import { ElMessage } from 'element-plus'
import { WEEKDAY_LABELS } from '../../../types/reminder'

const props = defineProps<{
  initialWeekdays?: number[]
  initialTime?: string
}>()

const ALL_DAYS = [0, 1, 2, 3, 4, 5, 6]
const weekdays = ref<number[]>([])
const dailyTime = ref('09:00')

function initDefaults() {
  // 新建时默认全选；编辑时用已有选择
  weekdays.value = props.initialWeekdays && props.initialWeekdays.length ? [...props.initialWeekdays] : [...ALL_DAYS]
  dailyTime.value = props.initialTime || '09:00'
}

const allSelected = computed(() => weekdays.value.length === ALL_DAYS.length)

function toggleAll() {
  weekdays.value = allSelected.value ? [] : [...ALL_DAYS]
}

function toggleWeekday(day: number) {
  const index = weekdays.value.indexOf(day)
  if (index > -1) {
    weekdays.value.splice(index, 1)
  } else {
    weekdays.value.push(day)
  }
  weekdays.value.sort()
}

function validate(): boolean {
  if (weekdays.value.length === 0) {
    ElMessage.warning('请选择至少一个星期')
    return false
  }
  return true
}

function getData() {
  return {
    weekdays: [...weekdays.value],
    triggerTime: dailyTime.value
  }
}

onMounted(() => {
  initDefaults()
})

watch(() => [props.initialWeekdays, props.initialTime], () => {
  initDefaults()
})

defineExpose({
  validate,
  getData
})
</script>

<template>
  <div class="form-item">
    <div class="weekday-header">
      <label>提醒星期</label>
      <button class="btn-select-all" @click="toggleAll">{{ allSelected ? '取消全选' : '全选' }}</button>
    </div>
    <div class="weekday-selector">
      <button
        v-for="(label, index) in WEEKDAY_LABELS"
        :key="index"
        :class="['weekday-btn', { active: weekdays.includes(index) }]"
        @click="toggleWeekday(index)"
      >
        {{ label }}
      </button>
    </div>
  </div>
  <div class="form-item">
    <label>提醒时间</label>
    <el-input v-model="dailyTime" size="small" type="time" />
  </div>
</template>

<style scoped>
.form-item {
  margin-bottom: 10px;
}

.form-item label {
  display: block;
  font-size: 13px;
  color: var(--el-text-color-secondary);
  margin-bottom: 5px;
}

.weekday-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 6px;
}

.weekday-header label {
  margin-bottom: 0;
}

.btn-select-all {
  height: 24px;
  padding: 0 10px;
  border: 1px solid var(--el-border-color);
  border-radius: 4px;
  background: var(--el-bg-color);
  color: var(--el-text-color-secondary);
  font-size: 11px;
  cursor: pointer;
  transition: all 0.2s;
}

.btn-select-all:hover {
  border-color: var(--el-color-primary);
  color: var(--el-color-primary);
}

.weekday-selector {
  display: flex;
  gap: 6px;
}

.weekday-btn {
  width: 28px;
  height: 28px;
  border-radius: 50%;
  border: 1px solid var(--el-border-color);
  background: var(--el-bg-color);
  color: var(--el-text-color-primary);
  cursor: pointer;
  font-size: 12px;
  transition: all 0.2s;
  display: flex;
  align-items: center;
  justify-content: center;
}

.weekday-btn:hover {
  border-color: var(--el-color-primary);
}

.weekday-btn.active {
  background: var(--el-color-primary);
  color: #fff;
  border-color: var(--el-color-primary);
}
</style>
