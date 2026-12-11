<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { bridge } from "../bridge/ztools.js";
import { contentLabel, detectContentType } from "../core/contentType.js";
import { stampName } from "../core/format.js";
import { ERROR_LEVELS, renderToCanvas, toDataUrl } from "../core/qrEncode.js";

const props = defineProps({
  preset: { type: Object, required: true },
  defaults: { type: Object, required: true },
});

const emit = defineEmits(["record", "notify"]);

const SIZES = [128, 256, 348, 512];

const content = ref("");
const sizePreset = ref(512);
const customSize = ref(512);
const size = computed(() => sizePreset.value === "custom" ? customSize.value : sizePreset.value);
const sizeError = computed(() => Number.isInteger(size.value) && size.value >= 128 && size.value <= 2048
  ? ""
  : "请输入 128–2048 之间的整数像素尺寸");
const level = ref("M");
const fg = ref("#111111");
const bg = ref("#ffffff");
const margin = ref(16);
const maxMargin = computed(() => Math.min(64, Math.floor((Number(size.value) - 64) / 2)));
const marginError = computed(() => Number.isInteger(margin.value) && margin.value >= 0 && margin.value <= maxMargin.value
  ? ""
  : `白边请输入 0–${maxMargin.value} 之间的整数像素`);

const canvasRef = ref(null);
const textareaRef = ref(null);
const error = ref("");
const busy = ref(false);

const contentType = computed(() => detectContentType(content.value));
const hasContent = computed(() => Boolean(content.value.trim()));
const charCount = computed(() => content.value.length);
const canExport = computed(() => hasContent.value && !error.value && !sizeError.value && !marginError.value && !busy.value);

let previewTimer = 0;
let recordTimer = 0;
let renderSeq = 0;

function notify(message) {
  emit("notify", message);
}

function describeError(err) {
  const message = String(err?.message || err || "");
  if (/too big|code length overflow/i.test(message)) {
    return "内容过长，当前容错级别下无法生成，请缩短内容或降低容错级别";
  }
  return message || "生成失败";
}

async function refreshPreview() {
  const text = content.value.trim();
  const canvas = canvasRef.value;
  const seq = ++renderSeq;

  if (!canvas) return;
  if (!text) {
    canvas.getContext("2d").clearRect(0, 0, canvas.width, canvas.height);
    error.value = "";
    return;
  }

  if (sizeError.value || marginError.value) return;

  try {
    await renderToCanvas(canvas, text, {
      size: size.value,
      level: level.value,
      margin: margin.value,
      fg: fg.value,
      bg: bg.value,
    });
    if (seq === renderSeq) error.value = "";
  } catch (err) {
    if (seq === renderSeq) error.value = describeError(err);
  }
}

function schedulePreview(delay = 160) {
  clearTimeout(previewTimer);
  previewTimer = setTimeout(refreshPreview, delay);
}

function scheduleRecord() {
  clearTimeout(recordTimer);
  recordTimer = setTimeout(() => {
    const text = content.value.trim();
    if (!text || error.value || sizeError.value || marginError.value) return;
    emit("record", {
      content: text,
      size: size.value,
      level: level.value,
    });
  }, 1200);
}

watch(content, () => {
  schedulePreview();
  scheduleRecord();
});

watch([size, level, fg, bg, margin], () => schedulePreview(80));

watch(
  () => [props.defaults.size, props.defaults.level, props.defaults.margin, props.defaults.fg, props.defaults.bg],
  ([newSize, newLevel, newMargin, newFg, newBg]) => {
    sizePreset.value = [128, 256, 348, 512].includes(Number(newSize)) ? Number(newSize) : 512;
    customSize.value = sizePreset.value;
    level.value = newLevel || "M";
    margin.value = Number(newMargin ?? 16);
    fg.value = newFg || "#111111";
    bg.value = newBg || "#ffffff";
    schedulePreview(0);
  },
);

watch(
  () => props.preset.stamp,
  async () => {
    if (typeof props.preset.content !== "string" || !props.preset.content) return;
    content.value = props.preset.content;
    await nextTick();
    textareaRef.value?.focus();
    schedulePreview(0);
  },
);

onMounted(() => {
  sizePreset.value = [128, 256, 348, 512].includes(Number(props.defaults.size)) ? Number(props.defaults.size) : 512;
  customSize.value = sizePreset.value;
  level.value = props.defaults.level || "M";
  margin.value = Number(props.defaults.margin ?? 16);
  fg.value = props.defaults.fg || "#111111";
  bg.value = props.defaults.bg || "#ffffff";
  if (props.preset.content) content.value = props.preset.content;
  refreshPreview();
});

onBeforeUnmount(() => {
  clearTimeout(previewTimer);
  clearTimeout(recordTimer);
});

async function buildDataUrl() {
  const text = content.value.trim();
  if (!text) throw new Error("请先输入内容");
  if (sizeError.value) throw new Error(sizeError.value);
  if (marginError.value) throw new Error(marginError.value);
  return toDataUrl(text, {
    size: size.value,
    level: level.value,
    margin: margin.value,
    fg: fg.value,
    bg: bg.value,
  });
}

async function handleSave() {
  if (!canExport.value) return;
  busy.value = true;
  try {
    const dataUrl = await buildDataUrl();
    const result = await bridge.savePng(dataUrl, stampName("qrcode"));
    if (result.ok) notify(result.path ? `已保存：${result.path}` : "已保存");
    else if (!result.canceled) notify(result.error || "保存失败");
  } catch (err) {
    notify(describeError(err));
  } finally {
    busy.value = false;
  }
}

async function handleCopyImage() {
  if (!canExport.value) return;
  busy.value = true;
  try {
    const dataUrl = await buildDataUrl();
    const result = await bridge.copyImage(dataUrl);
    notify(result.ok ? "二维码图片已复制" : result.error);
  } catch (err) {
    notify(describeError(err));
  } finally {
    busy.value = false;
  }
}

async function handlePaste() {
  const text = await bridge.readClipboardText();
  if (!text) {
    notify("剪贴板里没有文本");
    return;
  }
  content.value = text;
}

function handleClear() {
  content.value = "";
  error.value = "";
  textareaRef.value?.focus();
}

function handleKeydown(event) {
  if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
    event.preventDefault();
    handleSave();
  }
}
</script>

<template>
  <div class="gen">
    <section class="card editor">
      <div class="card-head">
        <span class="card-title">内容</span>
        <span v-if="hasContent" class="badge">{{ contentLabel(contentType) }}</span>
      </div>

      <textarea
        ref="textareaRef"
        v-model="content"
        class="textarea"
        rows="3"
        spellcheck="false"
        placeholder="输入文本、网址或任意内容，右侧实时生成二维码"
        @keydown="handleKeydown"
      ></textarea>

      <div class="editor-foot">
        <span class="hint">{{ charCount }} 字</span>
        <div class="editor-tools">
          <button class="btn btn-ghost btn-sm" type="button" @click="handlePaste">粘贴</button>
          <button class="btn btn-ghost btn-sm" type="button" :disabled="!hasContent" @click="handleClear">
            清空
          </button>
        </div>
      </div>

      <p v-if="error" class="error">{{ error }}</p>

      <div class="options">
        <label class="field">
          <span class="field-label">导出尺寸</span>
          <select v-model="sizePreset" class="select">
            <option v-for="item in SIZES" :key="item" :value="item">{{ item }} × {{ item }}</option>
            <option value="custom">自定义尺寸</option>
          </select>
        </label>

        <label v-if="sizePreset === 'custom'" class="field custom-size">
          <span class="field-label">像素（px）</span>
          <input v-model.number="customSize" class="input" type="number" min="128" max="2048" step="1" :aria-invalid="Boolean(sizeError)" />
        </label>

        <label class="field margin-field">
          <span class="field-label">白边（px）</span>
          <input v-model.number="margin" class="input" type="number" min="0" :max="maxMargin" step="1" :aria-invalid="Boolean(marginError)" />
        </label>

        <div class="field">
          <span class="field-label">容错级别</span>
          <div class="chip-group">
            <button
              v-for="item in ERROR_LEVELS"
              :key="item"
              type="button"
              class="chip"
              :class="{ active: level === item }"
              :title="{ L: '低（约 7%）', M: '中（约 15%）', Q: '较高（约 25%）', H: '高（约 30%）' }[item]"
              @click="level = item"
            >
              {{ item }}
            </button>
          </div>
        </div>

        <label class="field color-field">
          <span class="field-label">前景色</span>
          <input v-model="fg" class="color-input" type="color" />
        </label>

        <label class="field color-field">
          <span class="field-label">背景色</span>
          <input v-model="bg" class="color-input" type="color" />
        </label>
      </div>
      <p v-if="sizeError" class="error">{{ sizeError }}</p>
      <p v-if="marginError" class="error">{{ marginError }}</p>
    </section>

    <aside class="card preview">
      <div class="qr-box" :class="{ 'is-empty': !hasContent }">
        <canvas ref="canvasRef" width="320" height="320" class="qr-canvas"></canvas>
        <div v-if="!hasContent" class="qr-placeholder">
          <svg viewBox="0 0 24 24" width="30" height="30" fill="none" stroke="currentColor" stroke-width="1.5">
            <rect x="3" y="3" width="7" height="7" rx="1" />
            <rect x="14" y="3" width="7" height="7" rx="1" />
            <rect x="3" y="14" width="7" height="7" rx="1" />
            <path d="M14 14h3v3h-3zM20 14v3M14 20h3M20 20h1" />
          </svg>
          <span>等待输入内容</span>
        </div>
      </div>
      <p class="preview-tip">{{ sizeError || marginError ? '请设置有效的尺寸与白边' : `导出尺寸 ${size} × ${size}px · 白边 ${margin}px` }}</p>
      <div class="preview-actions">
        <button class="btn" type="button" :disabled="!canExport" @click="handleCopyImage">复制</button>
        <button class="btn btn-primary" type="button" :disabled="!canExport" @click="handleSave">下载</button>
      </div>
    </aside>
  </div>
</template>

<style scoped>
/* 行高用 minmax(0, 1fr)：允许整行被压缩到内容最小尺寸以下，
   左右两列再各自内部收缩，避免主区域自己冒滚动条。
   overflow 保留作兜底（正常窗口尺寸下不会触发）。 */
.gen {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(216px, 40%);
  grid-template-rows: minmax(0, 1fr);
  gap: 12px;
  overflow: auto;
}

.card {
  padding: 12px;
  border: 1px solid var(--line);
  border-radius: var(--radius);
  background: var(--panel);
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

.editor {
  display: flex;
  flex-direction: column;
  min-width: 0;
}

/* height: 0 + flex: 1：把输入框的弹性基准降到底，窗口变矮时它会跟着缩，
   而不是被 rows=3 的固有高度顶住（那会把主区域撑出滚动条）。 */
.textarea {
  flex: 1 1 auto;
  height: 0;
  min-height: 44px;
  resize: none;
}

.editor-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-top: 6px;
}

.editor-tools {
  display: flex;
  gap: 2px;
}

.hint {
  color: var(--muted);
  font-size: 11.5px;
}

.error {
  margin: 8px 0 0;
  padding: 7px 10px;
  border-radius: var(--radius-sm);
  background: var(--danger-soft);
  color: var(--danger);
  font-size: 12px;
  line-height: 1.5;
}

.options {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  gap: 6px 12px;
  margin-top: 6px;
  padding-top: 6px;
  border-top: 1px dashed var(--line);
}

.options .field-label {
  margin-bottom: 4px;
  font-size: 11px;
}

.options .input,
.options .select {
  height: 28px;
}

.field {
  display: flex;
  flex-direction: column;
  min-width: 0;
}

.field .select {
  width: 108px;
}

.color-field .field-label {
  text-align: center;
}

.color-input {
  width: 34px;
  height: 26px;
  padding: 0;
  border: 1px solid var(--line-strong);
  border-radius: 6px;
  background: var(--panel);
  cursor: pointer;
}

.preview {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  min-width: 0;
}

/* 二维码按可用高度自适应缩小：高度由 flex 分配，宽度跟随 aspect-ratio，
   这样窗口变矮时先牺牲预览尺寸，而不是让主区域出现滚动条。 */
.qr-box {
  position: relative;
  display: flex;
  flex: 1 1 auto;
  align-items: center;
  justify-content: center;
  width: auto;
  height: 0;
  min-height: 0;
  max-height: 216px;
  max-width: 216px;
  margin: 0 auto;
  aspect-ratio: 1 / 1;
  overflow: hidden;
  border-radius: var(--radius-sm);
  background: #ffffff;
}

.qr-box.is-empty {
  background: var(--panel-2);
}

/* 用 aspect-ratio 定高，不依赖父级高度百分比：
   父级高度来自 aspect-ratio 时百分比无法解析，画布会保留固有 320px 而被裁切。 */
.qr-canvas {
  display: block;
  width: 100%;
  height: auto;
  aspect-ratio: 1 / 1;
  image-rendering: pixelated;
}

.qr-placeholder {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  color: var(--muted);
  font-size: 12px;
}

/* 提示与按钮不参与压缩，压缩压力全部给二维码预览。 */
.preview-tip {
  flex: 0 0 auto;
  margin: 0;
  color: var(--muted);
  font-size: 11px;
  text-align: center;
}

.custom-size .input,
.margin-field .input {
  width: 108px;
}

.preview-actions {
  display: flex;
  flex: 0 0 auto;
  gap: 8px;
  width: 100%;
  max-width: 216px;
  margin: 0 auto;
}

.preview-actions .btn {
  flex: 1;
}

/* 窗口较矮时整体收紧，避免主区域出现内部滚动条。 */
@media (max-height: 680px) {
  .card {
    padding: 10px;
  }

  .textarea {
    min-height: 36px;
  }

  .options {
    gap: 4px 10px;
  }

  .options .field-label {
    margin-bottom: 2px;
    font-size: 10.5px;
  }

  .options .input,
  .options .select {
    height: 24px;
  }

  /* 控件收窄，保证窄窗口下选项仍排成一行，不额外吃掉高度。 */
  .field .select,
  .custom-size .input,
  .margin-field .input {
    width: 92px;
  }

  .chip {
    min-width: 26px;
    padding: 0 6px;
  }
}

@media (max-width: 560px) {
  .gen {
    grid-template-columns: minmax(0, 1fr);
    grid-template-rows: minmax(300px, 1fr) auto;
  }

  .qr-box {
    flex: 0 0 auto;
    width: 140px;
    height: auto;
    max-width: 140px;
  }

  .preview-actions {
    width: 140px;
  }
}
</style>
