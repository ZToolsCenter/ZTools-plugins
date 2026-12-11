<script setup lang="ts">
/**
 * 应用内确认对话框（替代原生 window.confirm——宿主 WebView 可能禁用原生对话框）。
 * 两种形态：单动作（确定/取消）与多动作（按 store 下发的 actions 顺序渲染动作按钮，
 * 点任意动作即执行并关闭，多动作形态没有独立的「确定」按钮）。
 * 状态在 store（confirm），键盘路由在 App（Esc 取消 / Enter 确认）；打开时自动聚焦
 * 主按钮（单动作=确定，多动作=首个动作），回车/空格即执行确认。
 */
import { nextTick, onMounted, ref, watch } from 'vue'
import type { AppStore } from '../store/appStore'
import { t } from '../i18n/zh-CN'

const props = defineProps<{ store: AppStore }>()
const primaryRef = ref<HTMLButtonElement | null>(null)

async function focusFirst(): Promise<void> {
  await nextTick()
  primaryRef.value?.focus()
}

onMounted(() => {
  void focusFirst()
})

watch(
  () => props.store.state.confirm,
  (c) => {
    if (c) void focusFirst()
  }
)
</script>

<template>
  <Transition name="pop">
    <div v-if="store.state.confirm" class="modal-mask" @click.self="store.actions.resolveConfirm(false)">
      <div class="modal" role="alertdialog" aria-modal="true" :aria-label="t('confirm.title')">
        <p class="confirm-text">{{ store.state.confirm.text }}</p>
        <!-- 多动作形态：actions 存在时按序渲染动作按钮（无确定/取消），点动作即执行并关闭 -->
        <div v-if="store.state.confirm.actions?.length" class="modal-foot">
          <button
            v-for="(a, i) in store.state.confirm.actions"
            :key="a.label"
            :ref="i === 0 ? (el) => (primaryRef = el as HTMLButtonElement) : undefined"
            class="sm-btn"
            :class="a.danger ? 'danger primary' : 'primary'"
            @click="store.actions.runConfirmAction(i)"
          >
            {{ a.label }}
          </button>
          <span class="spacer" />
          <button class="sm-btn" @click="store.actions.resolveConfirm(false)">{{ t('confirm.cancel') }}</button>
        </div>
        <!-- 单动作形态：取消 + 确定（确定按 danger 决定主/危险样式；默认焦点在确定钮） -->
        <div v-else class="modal-foot">
          <span class="spacer" />
          <button class="sm-btn" @click="store.actions.resolveConfirm(false)">{{ t('confirm.cancel') }}</button>
          <button
            ref="primaryRef"
            class="sm-btn"
            :class="store.state.confirm.danger ? 'danger primary' : 'primary'"
            @click="store.actions.resolveConfirm(true)"
          >
            {{ t('confirm.ok') }}
          </button>
        </div>
      </div>
    </div>
  </Transition>
</template>

<style scoped>
.modal-mask {
  position: absolute;
  inset: 0;
  background: var(--sm-mask);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 58; /* 高于分组管理(50)，低于填写框(55) */
}

.modal {
  width: 360px;
  background: var(--sm-surface);
  border: var(--sm-control-border-w) solid var(--sm-border);
  border-radius: var(--sm-radius-l);
  box-shadow: var(--sm-shadow-2);
  padding: 16px 20px;
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.confirm-text {
  font-size: var(--sm-font-m);
  line-height: 1.6;
  color: var(--sm-text);
  white-space: pre-wrap;
}

.modal-foot {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}

.spacer {
  flex: 1;
}
</style>
