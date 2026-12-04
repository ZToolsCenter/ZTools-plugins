<script setup>
import { Search } from '@element-plus/icons-vue'

defineOptions({ inheritAttrs: false })
defineProps({
  columns: { type: Array, required: true },
  rows: { type: Array, required: true },
  rowKey: { type: [String, Function], required: true },
  selectable: Boolean,
})
const emit = defineEmits(['selection'])
</script>

<template>
  <el-table v-bind="$attrs" :data="rows" :row-key="rowKey" empty-text="暂无数据"
    :tree-props="{ children: 'nestedRows' }" @selection-change="emit('selection', $event)">
    <el-table-column v-if="selectable" type="selection" width="42" reserve-selection />
    <el-table-column v-for="column in columns" :key="column.key" :column-key="column.key" :prop="column.prop"
      :label="column.title" :width="column.width" :min-width="column.minWidth" :align="column.align"
      :filters="column.filters" :filter-method="column.onFilter" :show-overflow-tooltip="column.ellipsis">
      <template v-if="column.search" #header>
        <div class="table-column-title">
          <span>{{ column.title }}</span>
          <el-popover trigger="click" placement="bottom" :width="200">
            <template #reference>
              <button type="button" class="plain-icon" :aria-label="'搜索' + column.title"><Search /></button>
            </template>
            <slot name="search" />
          </el-popover>
        </div>
      </template>
      <template #default="{ row, $index }">
        <slot v-if="$index >= 0" name="cell" :column="column" :row="row" :index="$index">{{ row[column.prop] }}</slot>
      </template>
    </el-table-column>
  </el-table>
</template>
