<script setup>
import { onBeforeUnmount, onMounted, ref, watch } from "vue";
import { bridge } from "../bridge/ztools.js";
import { contentLabel, isOpenableUrl, normalizeUrl } from "../core/contentType.js";
import { decodeDataUrl } from "../core/qrDecode.js";

const props = defineProps({
  preset: { type: Object, required: true },
});

const emit = defineEmits(["record", "reuse-gen", "notify"]);

const state = ref("idle"); // idle | decoding | done | error
const imageUrl = ref("");
const results = ref([]);
const error = ref("");
const fileName = ref("");
const dragging = ref(false);
const fileInput = ref(null);

let decodeSeq = 0;

function notify(message) {
  emit("notify", message);
}

function isImageFile(file) {
  if (!file) return false;
  return /^image\//i.test(file.type || "") || /\.(png|jpe?g|webp|gif|bmp)$/i.test(file.name || "");
}

async function decodeFromDataUrl(dataUrl) {
  const seq = ++decodeSeq;
  imageUrl.value = dataUrl;
  results.value = [];
  error.value = "";
  state.value = "decoding";

  try {
    const found = await decodeDataUrl(dataUrl);
    if (seq !== decodeSeq) return;

    if (!found.length) {
      state.value = "error";
      error.value = "没有识别到二维码。可以换一张更清晰、二维码更完整的图片再试。";
      return;
    }

    results.value = found;
    state.value = "done";
    emit("record", { results: found, name: fileName.value });
  } catch (err) {
    if (seq !== decodeSeq) return;
    state.value = "error";
    error.value = String(err?.message || err || "解析失败");
  }
}

async function handleFile(file) {
  if (!isImageFile(file)) {
    state.value = "error";
    error.value = "请选择图片文件（PNG / JPG / WebP / GIF）";
    return;
  }

  const read = await bridge.readImageFile(file);
  if (!read.ok) {
    state.value = "error";
    error.value = read.error || "读取图片失败";
    return;
  }

  fileName.value = file.name || "";
  await decodeFromDataUrl(read.dataUrl);
}

function pickFile() {
  fileInput.value?.click();
}

function onFileChange(event) {
  const file = event.target.files?.[0];
  event.target.value = "";
  if (file) handleFile(file);
}

function onDragOver(event) {
  event.preventDefault();
  dragging.value = true;
}

function onDragLeave(event) {
  if (event.currentTarget?.contains?.(event.relatedTarget)) return;
  dragging.value = false;
}

function onDrop(event) {
  event.preventDefault();
  dragging.value = false;
  const file = event.dataTransfer?.files?.[0];
  if (file) handleFile(file);
}

function onPaste(event) {
  const items = Array.from(event.clipboardData?.items || []);
  const imageItem = items.find((item) => item.type?.startsWith("image/"));
  if (!imageItem) return;
  const file = imageItem.getAsFile();
  if (!file) return;
  event.preventDefault();
  handleFile(file);
}

function reset() {
  decodeSeq += 1;
  state.value = "idle";
  imageUrl.value = "";
  results.value = [];
  error.value = "";
  fileName.value = "";
}

function copyResult(item) {
  bridge.copyText(item.data).then((result) => {
    notify(result.ok ? "内容已复制" : result.error);
  });
}

function openResult(item) {
  bridge.openExternal(normalizeUrl(item.data));
}

function toGenerate(item) {
  emit("reuse-gen", item.data);
}

watch(
  () => props.preset.stamp,
  async () => {
    const preset = props.preset;
    if (preset.image) {
      fileName.value = preset.name || "";
      await decodeFromDataUrl(preset.image);
      return;
    }
    if (preset.results?.length) {
      decodeSeq += 1;
      imageUrl.value = "";
      results.value = preset.results;
      fileName.value = preset.name || "";
      error.value = "";
      state.value = "done";
    }
  },
);

onMounted(() => {
  window.addEventListener("paste", onPaste);
});

onBeforeUnmount(() => {
  window.removeEventListener("paste", onPaste);
});
</script>

<template>
  <div class="dec" @dragover="onDragOver" @dragleave="onDragLeave" @drop="onDrop">
    <section class="card">
      <div
        class="dropzone"
        :class="{ dragging, 'has-image': Boolean(imageUrl) }"
        role="button"
        tabindex="0"
        @click="pickFile"
        @keydown.enter.prevent="pickFile"
        @keydown.space.prevent="pickFile"
      >
        <input ref="fileInput" type="file" accept="image/*" class="file-input" @change="onFileChange" />

        <template v-if="imageUrl">
          <img :src="imageUrl" class="preview-img" alt="待解析的图片" />
          <div class="preview-mask">
            <span>点击更换图片</span>
          </div>
        </template>

        <template v-else>
          <svg viewBox="0 0 24 24" width="30" height="30" fill="none" stroke="currentColor" stroke-width="1.5">
            <rect x="3" y="4" width="18" height="16" rx="2" />
            <circle cx="9" cy="10" r="1.6" />
            <path d="M4 17l4.5-4.5 3 3L15 12l5 5" />
          </svg>
          <p class="drop-title">拖入图片或点击选择</p>
          <p class="drop-sub">也可以直接 Ctrl / ⌘ + V 粘贴截图</p>
        </template>
      </div>

      <div class="drop-foot">
        <span class="file-name">{{ fileName || "支持 PNG / JPG / WebP / GIF" }}</span>
        <div class="drop-tools">
          <button v-if="imageUrl" class="btn btn-ghost btn-sm" type="button" @click.stop="reset">清空</button>
          <button class="btn btn-sm" type="button" @click.stop="pickFile">选择图片</button>
        </div>
      </div>
    </section>

    <section class="card result">
      <div class="card-head">
        <span class="card-title">解析结果</span>
        <span v-if="results.length" class="badge">{{ results.length }} 个</span>
      </div>

      <div v-if="state === 'decoding'" class="state">
        <span class="spinner"></span>
        <span>正在识别…</span>
      </div>

      <div v-else-if="state === 'error'" class="state state-error">
        <p>{{ error }}</p>
        <button class="btn btn-sm" type="button" @click="pickFile">换一张图片</button>
      </div>

      <div v-else-if="!results.length" class="state">
        <p>识别结果会显示在这里</p>
        <p class="state-sub">支持一张图片里的多个二维码</p>
      </div>

      <ul v-else class="results scroll">
        <li v-for="(item, index) in results" :key="`${index}-${item.data}`" class="result-item">
          <div class="result-head">
            <span class="badge">{{ contentLabel(item.type) }}</span>
            <span v-if="results.length > 1" class="result-index">#{{ index + 1 }}</span>
          </div>
          <p class="result-text">{{ item.data }}</p>
          <div class="result-actions">
            <button class="btn btn-sm" type="button" @click="copyResult(item)">复制</button>
            <button v-if="isOpenableUrl(item.type, item.data)" class="btn btn-sm" type="button" @click="openResult(item)">
              打开链接
            </button>
            <button class="btn btn-sm btn-ghost" type="button" @click="toGenerate(item)">生成二维码</button>
          </div>
        </li>
      </ul>
    </section>
  </div>
</template>

<style scoped>
.dec {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  grid-template-rows: minmax(min-content, 1fr);
  gap: 12px;
  overflow: auto;
}

.card {
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  padding: 12px;
  border: 1px solid var(--line);
  border-radius: var(--radius);
  background: var(--panel);
}

.dropzone {
  position: relative;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 6px;
  flex: 1;
  min-height: 112px;
  padding: 14px;
  border: 1.5px dashed var(--line-strong);
  border-radius: var(--radius-sm);
  background: var(--panel-2);
  color: var(--muted);
  cursor: pointer;
  outline: none;
  transition: border-color 0.15s, background 0.15s, color 0.15s;
}

.dropzone:hover,
.dropzone:focus-visible {
  border-color: var(--brand);
  color: var(--text-2);
}

.dropzone.dragging {
  border-color: var(--brand);
  background: var(--brand-soft);
  color: var(--brand);
}

.dropzone.has-image {
  padding: 0;
  overflow: hidden;
  border-style: solid;
  border-color: var(--line);
  background: var(--panel-3);
}

.file-input {
  display: none;
}

.preview-img {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: contain;
  background: var(--panel-3);
}

.preview-mask {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: flex-end;
  justify-content: center;
  padding-bottom: 8px;
  background: linear-gradient(to bottom, transparent 60%, rgba(0, 0, 0, 0.45));
  color: #fff;
  font-size: 11.5px;
  opacity: 0;
  transition: opacity 0.15s;
}

.dropzone.has-image:hover .preview-mask {
  opacity: 1;
}

.drop-title {
  margin: 0;
  color: var(--text-2);
  font-size: 13px;
}

.drop-sub {
  margin: 0;
  font-size: 11.5px;
}

.drop-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-top: 8px;
}

.file-name {
  overflow: hidden;
  color: var(--muted);
  font-size: 11.5px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.drop-tools {
  display: flex;
  flex: 0 0 auto;
  gap: 6px;
}

.card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 8px;
}

.card-title {
  color: var(--text-2);
  font-size: 12px;
  font-weight: 500;
}

.state {
  display: flex;
  flex: 1;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  min-height: 96px;
  padding: 14px;
  color: var(--muted);
  font-size: 12.5px;
  text-align: center;
}

.state p {
  margin: 0;
}

.state-sub {
  color: var(--muted);
  font-size: 11.5px;
  opacity: 0.85;
}

.state-error {
  color: var(--danger);
}

.state-error p {
  line-height: 1.6;
}

.spinner {
  width: 18px;
  height: 18px;
  border: 2px solid var(--line-strong);
  border-top-color: var(--brand);
  border-radius: 50%;
  animation: spin 0.7s linear infinite;
}

@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}

.results {
  display: flex;
  flex-direction: column;
  gap: 6px;
  flex: 1;
  min-height: 0;
  padding-right: 2px;
}

.result-item {
  padding: 7px 9px;
  border: 1px solid var(--line);
  border-radius: var(--radius-sm);
  background: var(--panel-2);
}

.result-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 4px;
}

.result-index {
  color: var(--muted);
  font-size: 11px;
}

/* 内容按行数自动收敛，尽量不产生条目内滚动条。 */
.result-text {
  display: -webkit-box;
  margin: 0;
  overflow: hidden;
  color: var(--text);
  font-size: 12.5px;
  line-height: 1.5;
  word-break: break-all;
  white-space: pre-wrap;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 3;
}

.result-actions {
  display: flex;
  gap: 6px;
  margin-top: 6px;
}

@media (max-width: 560px) {
  .dec {
    grid-template-columns: minmax(0, 1fr);
    grid-template-rows: minmax(240px, 1fr) minmax(220px, 1fr);
  }
}
</style>
