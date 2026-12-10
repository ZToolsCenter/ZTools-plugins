<script setup>
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { contentLabel } from "../core/contentType.js";
import { formatTime } from "../core/format.js";

const props = defineProps({
  // 跟随顶部当前 Tab：gen 显示生成记录，dec 显示解析记录。
  kind: { type: String, default: "gen" },
  gen: { type: Array, default: () => [] },
  dec: { type: Array, default: () => [] },
  limit: { type: Number, default: 50 },
});

const emit = defineEmits(["reuse-gen", "remove", "clear", "goto"]);

const clearArmed = ref(false);
let clearTimer = 0;

const isGen = computed(() => props.kind !== "dec");
const current = computed(() => (isGen.value ? props.gen : props.dec));
const emptyText = computed(() => (isGen.value ? "还没有生成记录" : "还没有解析记录"));
const emptyAction = computed(() => (isGen.value ? "去生成二维码" : "去解析二维码"));

function summary(item) {
  if (isGen.value) return String(item.content ?? "");
  const list = (item.results || []).map((entry) => String(entry?.data ?? "")).filter(Boolean);
  return list.join("\n");
}

/**
 * 生成记录直接带内容回到生成页；解析记录取第一条结果跳到生成页重新生成二维码。
 */
function reuse(item) {
  if (isGen.value) {
    emit("reuse-gen", item.content);
    return;
  }
  const content = (item.results || []).map((entry) => String(entry?.data ?? "")).find(Boolean);
  if (content) emit("reuse-gen", content);
}

function askClear() {
  if (!current.value.length) return;
  if (!clearArmed.value) {
    clearArmed.value = true;
    clearTimer = setTimeout(() => (clearArmed.value = false), 3000);
    return;
  }
  clearTimeout(clearTimer);
  clearArmed.value = false;
  emit("clear", props.kind);
}

watch(
  () => props.kind,
  () => {
    clearArmed.value = false;
    clearTimeout(clearTimer);
  },
);

onBeforeUnmount(() => clearTimeout(clearTimer));
</script>

<template>
  <div class="his">
    <ul v-if="current.length" class="his-list scroll">
      <li v-for="item in current" :key="item.id" class="his-item">
        <div class="meta">
          <p class="line">{{ summary(item) }}</p>
          <p class="sub">
            <span>{{ formatTime(item.time) }}</span>
            <template v-if="isGen">
              <span class="dot">·</span>
              <span>{{ item.size }}px</span>
            </template>
            <template v-else>
              <span class="dot">·</span>
              <span class="badge badge-muted">{{ contentLabel(item.results?.[0]?.type) }}</span>
            </template>
          </p>
        </div>

        <div class="item-actions">
          <button class="btn btn-sm" type="button" :title="isGen ? '回到生成页继续编辑' : '用这条内容生成二维码'" @click="reuse(item)">
            {{ isGen ? "复用" : "生成" }}
          </button>
          <button
            class="btn btn-ghost btn-icon"
            type="button"
            title="删除这条记录"
            @click="emit('remove', props.kind, item.id)"
          >
            ×
          </button>
        </div>
      </li>
    </ul>

    <div v-else class="empty">
      <svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="1.4">
        <circle cx="12" cy="12" r="8.5" />
        <path d="M12 7.5V12l3 1.8" />
      </svg>
      <span class="empty-title">{{ emptyText }}</span>
      <button class="btn btn-sm" type="button" @click="emit('goto', isGen ? 'gen' : 'dec')">
        {{ emptyAction }}
      </button>
    </div>

    <div v-if="current.length" class="his-foot">
      <span>共 {{ current.length }} 条，最多保留 {{ props.limit }} 条</span>
      <button
        class="btn btn-danger-ghost btn-sm his-clear"
        type="button"
        :disabled="!current.length"
        @click="askClear"
      >
        {{ clearArmed ? "确认清空？" : "清空" }}
      </button>
    </div>
  </div>
</template>

<style scoped>
.his {
  display: flex;
  flex-direction: column;
  min-height: 0;
  overflow: hidden;
  padding: 8px;
  border: 1px solid var(--line);
  border-radius: var(--radius);
  background: var(--panel);
}

.his .empty {
  flex: 0 0 auto;
  min-height: 64px;
}

/* 分类由顶部选项卡决定，这里只保留底部信息行与清空操作。 */
.his-foot {
  display: flex;
  flex: 0 0 auto;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin: 6px 0 0;
  padding-top: 5px;
  border-top: 1px dashed var(--line);
  color: var(--muted);
  font-size: 11px;
}

/* 每行一条记录，文本完整换行显示。 */
.his-list {
  display: flex;
  flex-direction: column;
  gap: 5px;
  flex: 0 1 auto;
  min-height: 0;
  padding-right: 2px;
}

.his-item {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 4px 9px;
  border: 1px solid var(--line);
  border-radius: var(--radius-sm);
  background: var(--panel-2);
  transition: border-color 0.15s, background 0.15s;
}

.his-item:hover {
  border-color: var(--line-strong);
  background: var(--panel);
}

.meta {
  min-width: 0;
  flex: 1;
}

.line {
  margin: 0;
  color: var(--text);
  font-size: 12.5px;
  line-height: 1.4;
  word-break: break-all;
  white-space: pre-wrap;
}

.sub {
  display: flex;
  align-items: center;
  gap: 5px;
  margin: 1px 0 0;
  color: var(--muted);
  font-size: 11px;
}

.dot {
  opacity: 0.7;
}

/* 操作按钮靠右并与首行文字对齐。 */
.item-actions {
  display: flex;
  flex: 0 0 auto;
  align-items: center;
  gap: 4px;
  margin-top: -2px;
}

.his-clear {
  flex: 0 0 auto;
}
</style>
