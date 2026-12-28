<script setup lang="ts">
import type { Step } from './activity'
import { onUnmounted, ref, watch } from 'vue'
import PersonaAvatar from './PersonaAvatar.vue'
import AttachmentCard from './AttachmentCard.vue'
import logo from '../src-ztools/logo.png'

const props = defineProps<{
  steps: Step[]
  current?: Step
  reviewing: boolean
  replies: Reply[]
  error: string
}>()
const emit = defineEmits<{ (event: 'copy-error', message: string): void }>()

const stack = ref<HTMLElement>()
watch(() => props.replies[0]?.id, () => {
  if (stack.value) stack.value.scrollTop = 0
}, { flush: 'post' })

const copiedId = ref<number>()
let copiedTimer: ReturnType<typeof setTimeout> | undefined

function copyReply(reply: Reply) {
  clearTimeout(copiedTimer)
  let copied = false
  try {
    copied = window.ztools.copyText(reply.text)
  } catch { /* Report failures below. */ }
  if (!copied) {
    copiedId.value = undefined
    emit('copy-error', '复制失败，请手动选择文本。')
    return
  }
  copiedId.value = reply.id
  copiedTimer = setTimeout(() => {
    if (copiedId.value === reply.id) copiedId.value = undefined
  }, 1600)
}

onUnmounted(() => clearTimeout(copiedTimer))

const icons = {
  send: 'M3 10 21 3l-7 18-3-8-8-3Zm8 3 10-10',
  queue: 'M5 3h14M5 21h14M7 3v4l5 5-5 5v4m10 0v-4l-5-5 5-5V3',
  run: 'M11 3Q12 12 21 13Q12 14 11 23Q10 14 1 13Q10 12 11 3ZM19 1v6m-3-3h6',
  tool: 'M8 6 2 12l6 6m8-12 6 6-6 6M14 4l-4 16',
  success: 'M4 12l5 5L20 6',
  failure: 'M12 4v10m0 5v1',
  message: 'M5 4h14v16H5zM9 9h6m-6 5h4'
}
</script>

<template>
  <section class="stage" aria-label="本次活动">
    <div class="process" :class="{ live: current && !reviewing, expanded: reviewing, compact: !current && !reviewing && steps.length }">
      <Transition name="reveal">
        <ol v-if="reviewing" class="record" aria-label="本次过程">
          <li v-for="step in steps" :key="step.id" :class="step.kind">
            <time>+{{ (step.elapsed / 1000).toFixed(1) }}s</time>
            <svg viewBox="0 0 24 24" aria-hidden="true"><path :d="icons[step.kind]" /></svg>
            <div><b>{{ step.title }}</b><p v-if="step.detail">{{ step.detail }}</p></div>
          </li>
        </ol>
        <div v-else-if="current" class="stream" role="status">
          <Transition name="lift">
            <div :key="current.id" class="block" :class="current.kind">
              <PersonaAvatar v-if="current.persona" :path="current.persona.avatar" />
              <div v-else class="symbol">
                <svg viewBox="0 0 24 24" aria-hidden="true"><path :d="icons[current.kind]" /></svg>
              </div>
              <div class="content">
                <b>{{ current.title }}</b>
                <p v-if="current.detail">{{ current.detail }}</p>
              </div>
              <div v-if="!['success','failure','message'].includes(current.kind)" class="wave" aria-hidden="true">
                <i v-for="n in 5" :key="n" :style="{ animationDelay: n * -0.13 + 's' }" />
              </div>
            </div>
          </Transition>
        </div>
        <div v-else-if="steps.length" class="summary" role="status">
          <span v-if="!error" class="success">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path :d="icons.success" /></svg>
            {{ steps[steps.length - 1].title }} · {{ (steps[steps.length - 1].elapsed / 1000).toFixed(1) }} 秒
          </span>
        </div>
        <div v-else class="idle">
          <img :src="logo" alt="SakuBot" />
          <p>在顶栏输入问题，按 Enter 发送</p>
        </div>
      </Transition>
    </div>
    <p v-if="error" role="alert" class="error">{{ error }}</p>
    <div v-if="steps.length || replies.length" ref="stack" class="stack" aria-label="回复，最新在前" aria-live="polite">
      <TransitionGroup name="stack">
        <article v-for="reply in replies" :key="reply.id" :class="{ copyable: !reply.attachment }">
          <PersonaAvatar :path="reply.avatar" />
          <div>
            <strong>{{ reply.name }}</strong>
            <AttachmentCard v-if="reply.attachment" :file="reply.attachment" />
            <div v-else class="reply">{{ reply.text }}</div>
          </div>
          <button v-if="!reply.attachment" type="button" class="copy" :class="{ copied: copiedId === reply.id }"
            :title="copiedId === reply.id ? '已复制' : '复制回复'"
            :aria-label="copiedId === reply.id ? '已复制' : '复制回复'" @click="copyReply(reply)">
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path v-if="copiedId === reply.id" d="M4.5 12.5 9.5 17.5 19.5 6.5" />
              <template v-else>
                <rect x="9" y="9" width="11" height="11" rx="2.2" />
                <path d="M5 15V6a2 2 0 0 1 2-2h9" />
              </template>
            </svg>
          </button>
        </article>
      </TransitionGroup>
    </div>
  </section>
</template>

<style scoped>
.stage {
  display: flex; flex-direction: column; flex: 1; min-height: 0; overflow: hidden;
  --tone: var(--accent);
}
.process {
  position: relative; isolation: isolate; flex: none; height: 100%; min-height: 0;
  transition: height .42s cubic-bezier(.2,.75,.2,1); overflow: hidden;
}
.process.live { height: clamp(92px, 29vh, 162px) }
.process.expanded { height: 46% }
.process.compact { height: 38px }
.process::before {
  content: ''; position: absolute; inset: 0; z-index: -1; opacity: 0;
  background: radial-gradient(ellipse closest-side, color-mix(in srgb, var(--accent) 16%, transparent), transparent);
  transition: opacity .45s;
}
.process.live::before { opacity: 1 }
.stream, .idle, .summary, .record { position: absolute; inset: 0; margin: 0 }
.summary, .summary span { display: flex; justify-content: center; align-items: center; gap: 6px; font-size: 13px; color: var(--muted) }
.summary svg { width: 17px; height: 17px }
.stream, .idle { display: grid; grid-template-columns: minmax(0, 1fr); place-items: center }
.idle { align-content: center; gap: 16px }
.idle img { width: 52px; filter: drop-shadow(0 8px 14px #6249cc25) }
.block {
  grid-area: 1 / 1; display: flex; align-items: center; gap: 16px;
  width: max-content; min-width: min(244px, 94%); max-width: min(490px, 94%);
  background: var(--field); padding: 16px 21px 16px 16px; border-radius: 26px;
  border: 1px solid color-mix(in srgb, var(--tone) 21%, var(--field));
  box-shadow: 0 16px 34px -16px #37257840, 0 3px 8px #2012470a;
  overflow-wrap: anywhere;
}
.symbol {
  flex: none; display: grid; place-items: center; width: 44px; height: 44px;
  border-radius: 16px; background: color-mix(in srgb, var(--tone) 12%, var(--field));
}
.run .symbol svg, .tool .symbol svg { animation: breathe 1.8s ease-in-out infinite alternate }
@keyframes breathe { from { transform: scale(.88) rotate(-8deg) } to { transform: scale(1.12) rotate(8deg) } }
svg { width: 22px; height: 22px; fill: none; stroke: var(--tone); stroke-width: 1.85; stroke-linejoin: round; stroke-linecap: round }
.success { --tone: light-dark(#15765c, #71dfb6) }
.failure { --tone: var(--error) }
.content { flex: 1; min-width: 0 }
.content b, .content p { display: -webkit-box; -webkit-box-orient: vertical; overflow: hidden; -webkit-line-clamp: 2 }
.content b { font-size: 16px; font-weight: 600 }
.content p { margin-top: 2px; color: var(--tone) }
.wave { display: flex; align-items: center; gap: 3px; height: 24px; padding-inline: 4px }
.wave i { width: 3px; height: 20px; border-radius: 3px; background: var(--accent); animation: pulse 1s ease-in-out infinite alternate }
@keyframes pulse {
  0%, 25% { transform: scaleY(.25); opacity: .45 }
  75%, 100% { transform: scaleY(1); opacity: 1 }
}
.lift-enter-active { animation: rise .46s both }
.lift-leave-active { transition: transform .3s ease-in, opacity .23s, filter .26s }
.lift-leave-to { transform: translateY(-58px) scale(.87); opacity: 0; filter: blur(4px) }
@keyframes rise {
  0% { transform: translateY(60px) scale(.76); opacity: 0; filter: blur(5px) }
  64% { transform: translateY(-4px) scale(1.025); opacity: 1; filter: blur(0) }
  100% { transform: none }
}
.reveal-enter-active { transition: opacity .32s, transform .42s cubic-bezier(.18,.9,.27,1.15) }
.reveal-leave-active { transition: opacity .18s, transform .22s; pointer-events: none }
.reveal-enter-from { opacity: 0; transform: translateY(24px) scale(.95) }
.reveal-leave-to { opacity: 0; transform: translateY(-20px) scale(.94) }
.error { padding: 6px 12px; overflow: auto; max-height: 30%; flex-shrink: 0 }
.stack, .record { overflow: auto; overflow-wrap: anywhere; padding: 8px clamp(2px, 1.2vw, 16px); scrollbar-gutter: stable both-edges }
.stack { flex: 1; min-height: 0; overflow-anchor: none }
article {
  position: relative;
  display: grid; grid-template-columns: auto minmax(0, 1fr); align-items: start; gap: 14px;
  margin: 0 auto 12px; padding: 16px 20px; background: var(--field); border: 1px solid var(--line);
  border-radius: 20px; box-shadow: 0 4px 12px #20124706;
}
article:first-child { border-color: color-mix(in srgb, var(--accent) 30%, var(--line)) }
article.copyable { padding-right: 52px }
strong { color: var(--accent); font-size: 14px }
.reply { white-space: pre-wrap; margin-top: 4px; line-height: 1.75; font-size: 15px }
.copy {
  position: absolute; top: 10px; right: 10px; display: grid; place-items: center;
  width: 28px; height: 28px; padding: 0; border: none; border-radius: 9px;
  color: var(--muted); background: transparent;
  transition: color .18s, background-color .18s, transform .12s;
}
.copy:hover:not(:disabled) {
  color: var(--accent); background: color-mix(in srgb, var(--accent) 10%, transparent); filter: none;
}
.copy:active { transform: scale(.92) }
.copy.copied, .copy.copied:hover:not(:disabled) { color: light-dark(#15765c, #71dfb6) }
.copy svg { width: 15px; height: 15px; stroke: currentColor; stroke-width: 1.9 }
.stack-move, .stack-enter-active { transition: transform .42s cubic-bezier(.2,.9,.23,1.05), opacity .26s }
.stack-enter-from { transform: translateY(-16px) scale(.97); opacity: 0 }
.record { list-style: none }
.record li { display: grid; grid-template-columns: 62px 20px 1fr; align-items: baseline; gap: 10px; padding: 9px 0 }
.record time { font-variant-numeric: tabular-nums; font-size: 12px; color: var(--muted) }
.record svg { width: 17px; height: 17px; align-self: start; margin-top: 2px }
.record p { white-space: pre-wrap; margin-top: 2px }
@media (max-height: 340px) {
  .process.live { height: 74px }
  .process.compact { height: 26px }
  article { padding: 10px 12px }
  article.copyable { padding-right: 42px }
  .copy { top: 6px; right: 6px }
  .block { padding-block: 8px }
  .content b, .content p { -webkit-line-clamp: 1 }
}
@media (prefers-reduced-motion: reduce) {
  .process::before, .stage * { animation: none !important; transition: none !important }
  .wave i { height: 6px }
}
</style>
