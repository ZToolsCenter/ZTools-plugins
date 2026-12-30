<script setup lang="ts">
import { ref, watch, onActivated } from 'vue';
import { invoke } from '@tauri-apps/api/core';
import { ElMessage, ElMessageBox } from 'element-plus';
import { useI18n } from 'vue-i18n';
import { applyMcp, mcpError, mcpStatus, refreshMcp, resetMcpConfig, type McpOptions } from '../../mcp/native';

const { t } = useI18n();
const busy = ref(false);
const port = ref<number>();
watch(mcpStatus, status => { port.value = status?.options.port; }, { immediate: true });
onActivated(refreshMcp);

async function update(patch: Partial<McpOptions>, rotate = false) {
  if (!mcpStatus.value || busy.value) return;
  busy.value = true;
  try {
    const options = { ...mcpStatus.value.options, ...patch };
    if (await applyMcp(options, rotate)) ElMessage.success(t(rotate ? 'mcp.rotated' : 'common.success'));
  } finally {
    busy.value = false;
  }
}

async function resetKey() {
  const confirmed = await ElMessageBox.confirm(t('mcp.resetHint'), t('mcp.reset'), {
    type: 'warning', confirmButtonText: t('common.confirm'), cancelButtonText: t('common.cancel'),
  }).then(() => true, () => false);
  if (confirmed) await update({}, true);
}

async function resetConfig() {
  if (busy.value) return;
  const confirmed = await ElMessageBox.confirm(t('mcp.resetConfigHint'), t('mcp.resetConfig'), {
    type: 'warning', confirmButtonText: t('common.confirm'), cancelButtonText: t('common.cancel'),
  }).then(() => true, () => false);
  if (!confirmed) return;
  busy.value = true;
  try {
    if (await resetMcpConfig()) ElMessage.success(t('mcp.configReset'));
  } finally {
    busy.value = false;
  }
}

async function copyConfig() {
  busy.value = true;
  try {
    const config = await invoke<string>('mcp_client_config');
    await navigator.clipboard.writeText(config);
    ElMessage.success(t('mcp.copied'));
  } catch {
    ElMessage.error(t('mcp.copyFailed'));
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <div class="mcp-controls">
    <el-alert v-if="mcpError" type="error" :closable="false" :title="t(`mcp.errors.${mcpError}`)" />
    <div class="mcp-row">
      <div>
        <strong>{{ t('mcp.enable') }}</strong>
        <p>{{ t('mcp.hint') }}</p>
      </div>
      <div class="mcp-actions">
        <el-tag v-if="mcpStatus" :type="mcpStatus.running ? 'success' : 'info'">
          {{ t(mcpStatus.running ? 'mcp.running' : 'mcp.stopped') }}
        </el-tag>
        <el-button v-if="!mcpStatus && mcpError === 'config'" type="warning" plain :disabled="busy" @click="resetConfig">
          {{ t('mcp.resetConfig') }}
        </el-button>
        <el-button text :disabled="busy" @click="refreshMcp">{{ t('common.refresh') }}</el-button>
        <el-switch v-if="mcpStatus" :aria-label="t('mcp.enable')" :model-value="mcpStatus.options.enabled"
          :disabled="busy" @change="update({ enabled: Boolean($event) })" />
      </div>
    </div>
    <template v-if="mcpStatus">
      <div class="mcp-row">
        <div>
          <strong>{{ t('mcp.port') }}</strong>
          <p><code>http://127.0.0.1:{{ mcpStatus.options.port }}/mcp</code></p>
        </div>
        <div class="mcp-actions">
          <el-input-number v-model="port" :aria-label="t('mcp.port')" :min="1" :max="65535" :precision="0"
            :disabled="busy" controls-position="right" />
          <el-button :disabled="busy || !port || (port === mcpStatus.options.port && (!mcpStatus.options.enabled || mcpStatus.running))"
            @click="update({ port })">{{ t('mcp.apply') }}</el-button>
        </div>
      </div>
      <div v-for="key in (['read', 'write'] as const)" :key="key" class="mcp-row">
        <div>
          <strong>{{ t(`mcp.${key}`) }}</strong>
          <p>{{ t(`mcp.${key}Hint`) }}</p>
        </div>
        <el-switch :aria-label="t(`mcp.${key}`)" :model-value="mcpStatus.options[key]" :disabled="busy"
          @change="update({ [key]: Boolean($event) })" />
      </div>
      <div class="mcp-row">
        <div>
          <strong>{{ t('mcp.client') }}</strong>
          <p>{{ t('mcp.secret') }}</p>
        </div>
        <div class="mcp-actions">
          <el-button :disabled="busy" @click="resetKey">{{ t('mcp.reset') }}</el-button>
          <el-button type="primary" :disabled="busy || !mcpStatus.running" @click="copyConfig">{{ t('mcp.copy') }}</el-button>
        </div>
      </div>
    </template>
  </div>
</template>

<style scoped>
.mcp-row, .mcp-actions { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.mcp-row { justify-content: space-between; padding: var(--app-row-padding-y) 0; min-height: calc(var(--app-control-height) + 16px); }
.mcp-row + .mcp-row { border-top: 1px solid var(--app-border); }
.mcp-row > div:first-child { flex: 1 1 220px; }
.mcp-row strong { font-size: var(--app-font-body); font-weight: 600; }
.mcp-row p { margin: 4px 0 0; font-size: var(--app-font-meta); color: var(--app-text-secondary); line-height: 1.5; }
.mcp-actions :deep(.el-button + .el-button) { margin-left: 0; }
.mcp-actions :deep(.el-input-number) { width: 120px; }
</style>
