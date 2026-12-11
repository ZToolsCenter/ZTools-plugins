<script setup>
import { onBeforeUnmount, onMounted, reactive, ref } from "vue";
import DecodePanel from "./components/DecodePanel.vue";
import GeneratePanel from "./components/GeneratePanel.vue";
import HistoryPanel from "./components/HistoryPanel.vue";
import TabBar from "./components/TabBar.vue";
import { bridge } from "./bridge/ztools.js";
import { HistoryStore } from "./core/history.js";

const store = new HistoryStore({ storage: bridge.storage });
const SETTINGS_KEY = "qr-tool:settings:v1";
const defaultSettings = { size: 512, level: "M", margin: 16, fg: "#111111", bg: "#ffffff", historyLimit: 50 };
function readSettings() {
  try {
    const saved = bridge.storage.get(SETTINGS_KEY);
    return { ...defaultSettings, ...(typeof saved === "string" ? JSON.parse(saved) : saved || {}) };
  } catch { return { ...defaultSettings }; }
}
const settings = reactive(readSettings());
const settingsOpen = ref(false);
function saveSettings() {
  settings.historyLimit = Math.max(5, Math.min(200, Number(settings.historyLimit) || 50));
  store.limit = settings.historyLimit;
  bridge.storage.set(SETTINGS_KEY, { ...settings });
  genRecords.value = store.list("gen");
  decRecords.value = store.list("dec");
  settingsOpen.value = false;
  notify("默认配置已保存");
}
function resetSettings() { Object.assign(settings, defaultSettings); }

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
  store.limit = settings.historyLimit;
  store.add("gen", record);
  genRecords.value = store.list("gen");
}

function addDec(record) {
  if (!record?.results?.length) return;
  store.limit = settings.historyLimit;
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
      <button class="btn btn-ghost btn-sm settings-trigger" type="button" @click="settingsOpen = true">⚙ 配置</button>
    </header>

    <main class="app-body">
      <GeneratePanel v-show="activeTab === 'gen'" :preset="genPreset" :defaults="settings" @record="addGen" @notify="notify" />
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
        :limit="settings.historyLimit"
        @reuse-gen="reuseGen"
        @remove="removeRecord"
        @clear="clearRecords"
        @goto="activeTab = $event"
      />
    </section>

    <div v-if="settingsOpen" class="modal-backdrop" @click.self="settingsOpen = false">
      <section class="settings-modal" role="dialog" aria-modal="true" aria-label="默认配置">
        <div class="modal-head"><div><h2>配置</h2><p>选择常用参数与记录保留数量</p></div><button class="btn btn-ghost btn-icon" @click="settingsOpen = false">×</button></div>
        <div class="settings-grid">
          <label class="field"><span class="field-label">二维码尺寸</span><select v-model.number="settings.size" class="select"><option :value="128">128 × 128</option><option :value="256">256 × 256</option><option :value="348">348 × 348</option><option :value="512">512 × 512</option></select></label>
          <label class="field"><span class="field-label">容错级别</span><select v-model="settings.level" class="select"><option v-for="v in ['L','M','Q','H']" :key="v">{{ v }}</option></select></label>
          <label class="field"><span class="field-label">白边（px）</span><input v-model.number="settings.margin" class="input" type="number" min="0" max="64"></label>
          <label class="field"><span class="field-label">记录保留数量</span><input v-model.number="settings.historyLimit" class="input" type="number" min="5" max="200"><small class="setting-hint">5–200 条，超出后自动淘汰最旧记录</small></label>
          <label class="field color-setting"><span class="field-label">前景色</span><input v-model="settings.fg" class="color-input" type="color"></label>
          <label class="field color-setting"><span class="field-label">背景色</span><input v-model="settings.bg" class="color-input" type="color"></label>
        </div>
        <div class="modal-actions"><button class="btn" @click="resetSettings">恢复初始值</button><span></span><button class="btn" @click="settingsOpen = false">取消</button><button class="btn btn-primary" @click="saveSettings">保存配置</button></div>
      </section>
    </div>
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
.settings-trigger { flex:0 0 auto; }
.modal-backdrop { position:fixed; z-index:20; inset:0; display:grid; place-items:center; padding:16px; background:rgba(10,15,25,.42); }
.settings-modal { width:min(460px,100%); padding:20px; border:1px solid var(--line); border-radius:16px; background:var(--panel); box-shadow:var(--shadow-md); }
.modal-head { display:flex; align-items:flex-start; justify-content:space-between; gap:12px; margin-bottom:18px; }
.modal-head h2 { margin:0; font-size:17px; }
.modal-head p { margin:5px 0 0; color:var(--muted); font-size:12px; }
.settings-grid { display:grid; grid-template-columns:1fr 1fr; gap:14px; }
.setting-hint { margin-top:5px; color:var(--muted); font-size:10px; }
.color-setting .color-input { width:100%; height:34px; }
.modal-actions { display:flex; align-items:center; gap:8px; margin-top:22px; }
.modal-actions > span { flex:1; }
@media(max-width:520px) { .app-head { gap:6px; } .settings-grid { grid-template-columns:1fr 1fr; } }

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
