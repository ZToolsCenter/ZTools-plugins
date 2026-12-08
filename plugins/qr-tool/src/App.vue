<script setup>
import { onBeforeUnmount, onMounted, reactive, ref } from "vue";
import DecodePanel from "./components/DecodePanel.vue";
import GeneratePanel from "./components/GeneratePanel.vue";
import HistoryPanel from "./components/HistoryPanel.vue";
import TabBar from "./components/TabBar.vue";
import { bridge } from "./bridge/ztools.js";
import { HistoryStore } from "./core/history.js";

const store = new HistoryStore({ storage: bridge.storage });

const activeTab = ref("gen");
const genRecords = ref(store.list("gen"));
const decRecords = ref(store.list("dec"));

const genPreset = reactive({ content: "", stamp: 0 });
const decPreset = reactive({ image: "", results: [], name: "", stamp: 0 });

const status = ref("");

let statusTimer = 0;

function notify(message) {
  if (!message) return;
  status.value = message;
  bridge.toast(message);
  clearTimeout(statusTimer);
  statusTimer = setTimeout(() => {
    status.value = "";
  }, 2800);
}

function addGen(record) {
  if (!record?.content) return;
  store.add("gen", record);
  genRecords.value = store.list("gen");
}

function addDec(record) {
  if (!record?.results?.length) return;
  store.add("dec", record);
  decRecords.value = store.list("dec");
}

function removeRecord(kind, id) {
  store.remove(kind, id);
  if (kind === "gen") genRecords.value = store.list("gen");
  else decRecords.value = store.list("dec");
  notify("记录已删除");
}

function clearRecords(kind) {
  store.clear(kind);
  if (kind === "gen") genRecords.value = [];
  else decRecords.value = [];
  notify(kind === "gen" ? "生成记录已清空" : "解析记录已清空");
}

function reuseGen(content) {
  if (!content) return;
  genPreset.content = String(content);
  genPreset.stamp += 1;
  activeTab.value = "gen";
}

function openDecodeImage(dataUrl, name = "") {
  if (!dataUrl) return;
  decPreset.image = dataUrl;
  decPreset.results = [];
  decPreset.name = name;
  decPreset.stamp += 1;
  activeTab.value = "dec";
}

function extractImageValue(payload) {
  if (!payload) return "";
  if (typeof payload === "string") return payload;
  if (Array.isArray(payload)) return extractImageValue(payload[0]);
  return payload.dataUrl || payload.path || payload.filePath || payload.url || "";
}

function fileNameOf(filePath) {
  return String(filePath).split(/[\\/]/).pop() || "";
}

function handleImagePayload(payload) {
  const value = extractImageValue(payload);
  if (!value) return false;

  if (/^data:image\//i.test(value)) {
    openDecodeImage(value);
    return true;
  }

  const read = bridge.readImageByPath(value);
  if (!read.ok) {
    notify(read.error || "无法读取图片");
    return false;
  }
  openDecodeImage(read.dataUrl, fileNameOf(value));
  return true;
}

function setupEntry() {
  bridge.onPluginEnter((param = {}) => {
    const { code, payload, type } = param || {};

    if (code === "history") return;

    if (code === "decode" || type === "img") {
      activeTab.value = "dec";
      if (payload) handleImagePayload(payload);
      return;
    }

    if (code === "gen" || type === "regex") {
      activeTab.value = "gen";
      if (typeof payload === "string" && payload.trim()) reuseGen(payload.trim());
      return;
    }

    if (typeof payload === "string" && payload.trim()) {
      activeTab.value = "gen";
      reuseGen(payload.trim());
    }
  });
}

function onToastEvent(event) {
  status.value = String(event.detail || "");
  clearTimeout(statusTimer);
  statusTimer = setTimeout(() => {
    status.value = "";
  }, 2800);
}

onMounted(() => {
  bridge.watchTheme();
  setupEntry();
  // 顺手清理历史版本可能残留的缩略图数据。
  try {
    store.write(store.read());
  } catch {
    /* 清理失败不影响使用 */
  }
  window.addEventListener("qr-tool:toast", onToastEvent);
});

onBeforeUnmount(() => {
  clearTimeout(statusTimer);
  window.removeEventListener("qr-tool:toast", onToastEvent);
});
</script>

<template>
  <div class="app">
    <header class="app-head">
      <TabBar v-model="activeTab" />
    </header>

    <main class="app-body">
      <GeneratePanel v-show="activeTab === 'gen'" :preset="genPreset" @record="addGen" @notify="notify" />
      <DecodePanel
        v-show="activeTab === 'dec'"
        :preset="decPreset"
        @record="addDec"
        @notify="notify"
        @reuse-gen="reuseGen"
      />
    </main>

    <section class="history-dock" aria-label="历史记录">
      <HistoryPanel
        id="history-panel"
        :kind="activeTab"
        :gen="genRecords"
        :dec="decRecords"
        @reuse-gen="reuseGen"
        @remove="removeRecord"
        @clear="clearRecords"
        @goto="activeTab = $event"
      />
    </section>

    <footer v-if="status" class="app-foot">
      <span class="status">{{ status }}</span>
    </footer>
  </div>
</template>

<style scoped>
/* 外层整页不滚动：html / body / #app 都是 100% 高，这里撑满 #app，
   所有滚动都限制在内部区域，避免宿主里出现整页滚动条。 */
.app {
  display: flex;
  flex-direction: column;
  height: 100%;
  overflow: hidden;
  gap: 10px;
  padding: 12px 14px 10px;
  background: var(--bg);
  border-radius: 12px;
}

.app-head {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 12px;
}

/* 主区域优先占位，但允许被压缩；记录区有最小高度，窗口再矮也看得见。 */
.app-body {
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  min-height: 0;
  overflow: hidden;
}

/* 面板根节点直接作为 flex 子项撑满可用高度（子组件根节点带父级 scope）。 */
.app-body > * {
  flex: 1;
  min-height: 0;
}

.app-head,
.app-foot {
  flex-shrink: 0;
}

/* 记录区按内容撑开，空间够时记录完整可见；窗口变矮时按高度让位给主区域
   （上限最多占 56%，且始终给主区域留出约 340px），超出部分在列表内滚动。 */
.history-dock {
  display: flex;
  flex: 0 0 auto;
  flex-direction: column;
  min-height: 0;
  max-height: min(56%, max(96px, calc(100% - 340px)));
}

.history-dock > :deep(.his) {
  flex: 0 1 auto;
  min-height: 0;
}

.app-foot {
  display: flex;
  align-items: center;
  min-height: 16px;
  font-size: 11px;
}

.status {
  overflow: hidden;
  color: var(--brand);
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* 窗口较矮时收紧外边距与间距，把像素让给内容。 */
@media (max-height: 680px) {
  .app {
    gap: 8px;
    padding: 10px 12px 8px;
  }
}

</style>
