<script setup lang="ts">
/**
 * 轻量 Toast 宿主：成功/失败/带撤销动作三种形态，自动消失（撤销类 5 秒）。
 * 批量浮条与 Toast 同在 bottom:44px 会叠在一起：批量模式开启期间 Toast 整体上移
 * （浮条高度 + 间距，随浮条进出平滑过渡），不再互相遮盖。
 */
import { computed } from 'vue'
import type { AppStore } from '../store/appStore'

const props = defineProps<{ store: AppStore }>()

const lifted = computed(() => props.store.state.batchMode)

function dismiss(id: number): void {
  props.store.actions.dismissToast(id)
}
</script>

<template>
  <div class="toast-host" :class="{ lifted }" aria-live="polite">
    <TransitionGroup name="slide">
      <div
        v-for="item in store.state.toasts"
        :key="item.id"
        class="toast"
        :class="item.kind"
        role="status"
        @click="dismiss(item.id)"
      >
        <span class="toast-text">{{ item.text }}</span>
        <button v-if="item.actionLabel" class="toast-action" @click.stop="item.onAction?.(); dismiss(item.id)">
          {{ item.actionLabel }}
        </button>
      </div>
    </TransitionGroup>
  </div>
</template>

<style scoped>
.toast-host {
  position: absolute;
  left: 50%;
  bottom: 44px;
  transform: translateX(-50%);
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  z-index: 60;
  pointer-events: none;
  transition: bottom var(--sm-dur-base) var(--sm-ease-in-out);
}

/* 批量浮条显示期间整体上移（浮条实高约 42px + 8px 间距），给浮条让位；退出多选时落回原位 */
.toast-host.lifted {
  bottom: calc(44px + 50px);
}

.toast {
  pointer-events: auto;
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px 12px;
  border-radius: var(--sm-radius-m);
  background: var(--sm-surface);
  border: var(--sm-control-border-w) solid var(--sm-border);
  box-shadow: var(--sm-shadow-2);
  font-size: var(--sm-font-s);
  max-width: 460px;
}

/* 语义色只留一条 2px 左侧标记，不把整圈边框染成彩色 */
.toast.success {
  box-shadow: inset 2px 0 0 var(--sm-success), var(--sm-shadow-2);
}

.toast.error {
  box-shadow: inset 2px 0 0 var(--sm-danger), var(--sm-shadow-2);
}

.toast-action {
  border: none;
  background: none;
  color: var(--sm-accent-text);
  font-weight: 600;
  padding: 2px 4px;
  flex: none;
}

.toast-action:hover {
  color: var(--sm-text);
}

.toast-action:active {
  transform: translateY(0.5px);
}
</style>
