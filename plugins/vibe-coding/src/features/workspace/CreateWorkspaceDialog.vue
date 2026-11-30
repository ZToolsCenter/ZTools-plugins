<script setup>
// @ts-check
import { onMounted, ref } from 'vue'
import { X } from '@lucide/vue'
import { useAppStore } from '../../stores/app-store.js'

const { state, workspaces } = useAppStore()
const name = ref('')
const input = ref(null)

onMounted(() => {
  input.value?.focus()
})

/**
 * 关闭工作区创建弹窗。
 * @returns {void} 无返回值。
 */
function close() {
  state.ui.createWorkspaceOpen = false
}

/**
 * 创建空工作区并绑定到当前会话；失败时保留弹窗，错误显示在会话中。
 * @returns {Promise<void>} 创建或错误处理完成后结束的 Promise。
 */
async function create() {
  await workspaces.createWorkspace(name.value)
}
</script>

<template>
  <div
    class="modal-backdrop"
    @mousedown.self="close"
  >
    <section
      class="modal small-modal"
      role="dialog"
      aria-modal="true"
      aria-label="创建新工作区"
    >
      <header class="modal-header">
        <div>
          <h2>创建新工作区</h2>
          <p>目录将创建在当前插件数据目录的 workspace/ 子目录下。</p>
        </div>
        <button
          class="icon-button"
          type="button"
          v-tooltip.bottom="'关闭'"
          aria-label="关闭"
          @click="close"
        >
          <X :size="19" />
        </button>
      </header>
      <div class="modal-body">
        <label
          >工作区名称<input
            id="workspace-name"
            ref="input"
            v-model="name"
            placeholder="例如：网站重构"
            @keydown.enter="create"
        /></label>
      </div>
      <footer class="modal-footer">
        <button
          class="button-secondary"
          type="button"
          @click="close"
        >
          取消</button
        ><button
          class="button-primary"
          type="button"
          :disabled="!name.trim()"
          @click="create"
        >
          创建工作区
        </button>
      </footer>
    </section>
  </div>
</template>
