<script setup>
import { computed, onMounted, ref } from 'vue';
import { targetAuthLabel, targetDestination } from '../core/targets.js';
import { iconMarkup } from '../ui/icons.js';
import TargetForm from './TargetForm.vue';
import { IMAGE_HOST_CATALOG } from './image-host-catalog.js';
import { createDraft, isDirty, moveTarget, newTargetForm, removeTarget, splitTargetForForm, upsertTarget } from './settings-draft.js';

const props = defineProps({
  host: { type: Object, default: null },
  configStore: { type: Object, required: true }
});

const GUIDE = [
  '上传目标是把文件放到哪里：本地目录、SSH 服务器上的目录，或图床。上传时是一个下拉列表，上次使用的目标排在第一行，回车即上传。',
  '下载目录留空时用系统默认的下载目录。',
  'SSH 服务器默认用密钥免密登录（~/.ssh/config、SSH Agent 或已加载的私钥）。也可以给某台服务器填写「登录密码」，上传和下载都会用它登录；密码留空就是免密登录。',
  '图床上传成功后，图片地址会写进剪贴板，直接粘贴就能分享。常规情况只需要填名称和 API 地址，需要 Token 的图床在它自己的设置页里生成后粘进来；其它选项都在「高级选项」里，默认配置就能用。'
];

// 所有改动都先留在草稿里，点「保存设置」才写入存储；saved 是上一次保存的内容，用来判断有没有未保存的改动。
const saved = ref(createDraft({}));
const draft = ref(createDraft({}));
// 正在添加或编辑的目标；为 null 表示没有打开表单。
const form = ref(null);
const editing = ref(false);
// 「添加图床」先出内置目录选择：true 表示正在展示目录列表（尚未进入表单）。
const pickingImageHost = ref(false);
const errors = ref({});
const notice = ref('');
const loadFailed = ref(false);
const saving = ref(false);
const loaded = ref(false);

const dirty = computed(() => isDirty(draft.value, saved.value));
const status = computed(() => {
  if (!loaded.value) return '';
  if (loadFailed.value) return '读取配置失败';
  if (notice.value === '保存失败') return notice.value;
  if (dirty.value) return '有未保存的改动';
  return notice.value || '已保存';
});
const statusTone = computed(() => (loadFailed.value || notice.value === '保存失败' ? 'danger' : dirty.value ? 'warning' : ''));
const downloadLabel = computed(() => draft.value.downloadDir || '使用系统默认的下载目录');

onMounted(async () => {
  try {
    saved.value = createDraft(await props.configStore.load());
    draft.value = createDraft(saved.value);
  } catch {
    loadFailed.value = true;
  }
  loaded.value = true;
});

// 目录条目的接口端点（去掉 ?key= 这类查询参数）；用于编辑时恢复「需 Token」提醒。
const catalogEntryFor = (api) => {
  const endpoint = String(api || '').split('?')[0];
  return IMAGE_HOST_CATALOG.find((entry) => entry.api.split('?')[0] === endpoint);
};

function openForm(target, isEditing) {
  errors.value = {};
  pickingImageHost.value = false;
  const formValue = { ...newTargetForm(target.type), ...target, password: target.password || '', token: target.token || '' };
  // 存储里的 user@host 拆开回填：账号进独立的用户名输入框，主机框只留主机部分，保存时再拼回去。
  const { username, host } = splitTargetForForm(formValue.target);
  formValue.username = username;
  formValue.target = host;
  // 编辑目录里的站点时同样给出「需 Token」提醒（按接口端点匹配目录）。
  formValue.needsTokenHint = Boolean(
    formValue.type === 'imagehost' && catalogEntryFor(formValue.api)?.needsToken
  );
  form.value = formValue;
  editing.value = isEditing;
}

const startAdd = (type) => {
  // 图床先出内置目录（选完预填表单），其它类型直接开空白表单。
  if (type === 'imagehost') {
    pickingImageHost.value = true;
    return;
  }
  openForm(newTargetForm(type), false);
};
const startEdit = (target) => {
  pickingImageHost.value = false;
  openForm(target, true);
};
const cancelForm = () => {
  errors.value = {};
  form.value = null;
  pickingImageHost.value = false;
};

// 目录条目的域名展示（api 里的 host）；目录是纯数据，展示逻辑放在这里。
const catalogHost = (entry) => {
  try {
    return new URL(entry.api.replace(/\?key=$/, '')).host;
  } catch {
    return entry.api;
  }
};

// 选中目录条目：已知值全部预填进表单，用户可以再改。needsToken 只做提醒，不阻断保存。
const pickCatalogEntry = (entry) => {
  pickingImageHost.value = false;
  errors.value = {};
  form.value = {
    ...newTargetForm('imagehost'),
    name: entry.name,
    api: entry.api,
    fileNameField: entry.fileNameField,
    responsePath: entry.responsePath,
    urlPrefix: entry.urlPrefix,
    customHeaders: entry.customHeaders || '',
    needsTokenHint: entry.needsToken
  };
};

// 「自定义图床」：空白表单，与目录站点同一条配置路径。
const startCustomImageHost = () => {
  pickingImageHost.value = false;
  openForm(newTargetForm('imagehost'), false);
};

// 表单只改草稿；真正写入存储要等「保存设置」。
function submitForm() {
  const result = upsertTarget(draft.value, form.value);
  errors.value = result.errors;
  if (Object.keys(result.errors).length) return;
  draft.value = result.draft;
  form.value = null;
}

function dropTarget(id) {
  draft.value = removeTarget(draft.value, id);
  if (form.value?.id === id) form.value = null;
}

const move = (id, offset) => {
  draft.value = moveTarget(draft.value, id, offset);
};

// 宿主里弹出目录选择框；普通浏览器没有这个接口，直接在输入框里填路径即可。
function pickDirectory(field) {
  const picked = props.host?.showOpenDialog?.({ title: '选择目录', properties: ['openDirectory'] });
  const dir = Array.isArray(picked) ? picked[0] : '';
  if (!dir) return;
  if (field === 'downloadDir') draft.value = { ...draft.value, downloadDir: dir };
  else if (form.value) form.value[field] = dir;
}

async function save() {
  if (saving.value || !dirty.value || loadFailed.value) return;
  saving.value = true;
  try {
    // 「上次使用的目标」不在这页编辑，保存时带上存储里最新的值（对应的目标还在时才有效）。
    const { lastUsedId } = await props.configStore.load();
    const ok = await props.configStore.saveSettings({ ...draft.value, lastUsedId });
    if (!ok) throw new Error('保存设置失败');
    saved.value = createDraft(draft.value);
    notice.value = '已保存';
  } catch {
    notice.value = '保存失败';
  }
  saving.value = false;
}

const close = () => props.host?.outPlugin?.(false);
</script>

<template>
  <main class="setup-shell">
    <section class="config-panel" aria-label="快传配置">
      <header class="config-header">
        <h2>快传配置</h2>
        <div class="setup-header-side">
          <span class="setup-notice" role="status" :data-tone="statusTone">{{ status }}</span>
          <button type="button" class="icon-button" title="关闭" @click="close">
            <span class="button-icon" v-html="iconMarkup('close')"></span>关闭
          </button>
        </div>
      </header>

      <div class="config-scroll">
        <details class="provider-guide">
          <summary>设置说明</summary>
          <div class="provider-guide-body">
            <p v-for="line in GUIDE" :key="line">{{ line }}</p>
          </div>
        </details>

        <section class="config-card" aria-label="上传目标">
          <div class="card-label">
            <span>上传目标</span>
            <small>列表里上次使用的目标排在第一行</small>
            <span class="setup-actions">
              <button type="button" class="secondary-button" @click="startAdd('local')">添加本地目录</button>
              <button type="button" class="secondary-button" @click="startAdd('ssh')">添加 SSH 服务器</button>
              <button type="button" class="secondary-button" @click="startAdd('imagehost')">添加图床</button>
            </span>
          </div>

          <!-- 添加图床：先出内置目录（免 Token 的在前），选中即预填表单；「自定义图床」走空白表单。 -->
          <div v-if="pickingImageHost" class="catalog-picker" data-field="catalog">
            <p class="catalog-note">选择一个图床会把它的地址等已知配置预填到表单里，都可以改。这些是 <em>{{ IMAGE_HOST_CATALOG[0].verified.slice(0, 7) }}</em> 验证过的默认值，网站改了形态时在高级选项里自己调整即可。</p>
            <ul class="catalog-list" role="listbox" aria-label="内置图床目录">
              <li
                v-for="entry in IMAGE_HOST_CATALOG"
                :key="entry.id"
                class="catalog-item"
                role="option"
                :aria-selected="false"
                :data-catalog-id="entry.id"
                @click="pickCatalogEntry(entry)"
              >
                <span class="catalog-main">
                  <span class="catalog-name">
                    {{ entry.name }}
                    <span class="target-auth" :data-auth="entry.needsToken ? 'token' : 'anonymous'">{{ entry.needsToken ? '需 Token' : '免 Token' }}</span>
                  </span>
                  <span class="catalog-note">{{ catalogHost(entry) }} · {{ entry.note }}（{{ entry.verified }} 验证）</span>
                </span>
              </li>
              <li class="catalog-item catalog-custom" role="option" :aria-selected="false" data-catalog-id="custom" @click="startCustomImageHost">
                <span class="catalog-main">
                  <span class="catalog-name">自定义图床</span>
                  <span class="catalog-note">不在目录里的站点，从空白表单开始填</span>
                </span>
              </li>
            </ul>
          </div>

          <!-- 添加新目标：表单保持在列表上方；编辑已有目标：表单在被编辑行下方展开（见列表内）。 -->
          <TargetForm
            v-else-if="form && !editing"
            :form="form"
            :errors="errors"
            :editing="editing"
            @submit="submitForm"
            @cancel="cancelForm"
            @pick-directory="pickDirectory"
          />

          <p v-if="loaded && !loadFailed && !draft.targets.length" class="setup-empty">还没有上传目标。添加一个本地目录、SSH 服务器或图床。</p>
          <ul v-else-if="!loadFailed" class="target-list" :class="{ 'target-list-editing': form && editing }">
            <template v-for="(target, index) in draft.targets" :key="target.id">
              <li class="target-item" :data-target-id="target.id">
              <span class="target-icon" v-html="iconMarkup(target.type === 'ssh' ? 'server' : target.type === 'imagehost' ? 'image' : 'folder')"></span>
              <span class="target-main">
                <span class="target-name">
                  {{ target.name }}
                  <span v-if="targetAuthLabel(target)" class="target-auth" :data-auth="target.type === 'ssh' ? (target.password ? 'password' : 'key') : 'imagehost'">{{ targetAuthLabel(target) }}</span>
                </span>
                <span class="target-dest">{{ targetDestination(target) }}</span>
              </span>
              <span class="target-tools">
                <button type="button" class="tool-btn" title="上移" aria-label="上移" :disabled="index === 0" @click="move(target.id, -1)" v-html="iconMarkup('up')"></button>
                <button type="button" class="tool-btn" title="下移" aria-label="下移" :disabled="index === draft.targets.length - 1" @click="move(target.id, 1)" v-html="iconMarkup('down')"></button>
                <button type="button" class="tool-btn" title="编辑" aria-label="编辑" @click="startEdit(target)" v-html="iconMarkup('edit')"></button>
                <button type="button" class="tool-btn danger" title="删除" aria-label="删除" @click="dropTarget(target.id)" v-html="iconMarkup('trash')"></button>
              </span>
              </li>
              <!-- 编辑表单在被编辑行正下方展开；被编辑行移动时表单跟着走，删除时表单关闭。 -->
              <li v-if="form && editing && form.id === target.id" class="target-edit-slot">
                <TargetForm
                  :form="form"
                  :errors="errors"
                  editing
                  inline
                  @submit="submitForm"
                  @cancel="cancelForm"
                  @pick-directory="pickDirectory"
                />
              </li>
            </template>
          </ul>
        </section>

        <section class="config-card" aria-label="下载目录">
          <div class="card-label">
            <span>下载目录</span>
          </div>
          <div class="download-row">
            <span class="download-dir">{{ downloadLabel }}</span>
            <button type="button" class="secondary-button" @click="pickDirectory('downloadDir')">更改…</button>
          </div>
        </section>

        <section class="sync-warning" aria-label="同步密钥">
          <label class="switch-line">
            <input v-model="draft.syncSecrets" type="checkbox" role="switch" />
            <span class="switch-ui" aria-hidden="true"></span>
            <span>同步密钥</span>
          </label>
          <p>开启后登录密码写入 ZTools dbStorage 并随备份同步；该存储未声明端到端加密。关闭后删除同步副本，保留本机密码。</p>
        </section>
      </div>

      <footer class="config-footer">
        <span class="setup-footer-note">改动要点「保存设置」才生效</span>
        <button type="button" class="primary-button" :disabled="!loaded || loadFailed || !dirty || saving" @click="save">
          <span class="button-icon" v-html="iconMarkup('check')"></span>保存设置
        </button>
      </footer>
    </section>
  </main>
</template>
