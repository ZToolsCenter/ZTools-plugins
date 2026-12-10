<script setup lang="ts">
import { onMounted, onUnmounted, shallowRef, ref } from 'vue'

const props = defineProps<{ cfg: Record<string, string> }>()

const LANE_GAP = 24
const LANE_H = 48

interface Pill {
  key: number
  lane: number
  entry: NoticeEntry
  x: number
  w: number
  active: boolean
  el?: HTMLElement | null
  // 激活时定格起点/时刻/速度/方向：位移按 (now - startAt) 绝对推算，
  // 不随单帧耗时抖动；速度与方向变更只对新弹幕生效，避免存量弹幕跳位
  x0: number
  startAt: number
  speed: number
  dir: 1 | -1
}

const root = ref<HTMLElement | null>(null)
const pills = shallowRef<Pill[]>([])
let laneFreeAt: number[] = []
let pillSeq = 0
let raf = 0
let lastCfgSpeed = 0
let lastCfgDir: 0 | 1 | -1 = 0

// 位移坐标对齐物理像素：亚像素位置会让文字/圆角在运动中反复重采样，产生锯齿与闪烁
const DPR = Math.max(1, window.devicePixelRatio || 1)
function snap(x: number) {
  return Math.round(x * DPR) / DPR
}

function rgba(hex: string, alpha: string | number) {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex || '')
  if (!m) return 'rgba(20,22,28,' + alpha + ')'
  const n = parseInt(m[1], 16)
  return 'rgba(' + ((n >> 16) & 255) + ',' + ((n >> 8) & 255) + ',' + (n & 255) + ',' + alpha + ')'
}

function textColor() {
  if (props.cfg.dmText) return props.cfg.dmText
  const m = /^#?([0-9a-f]{6})$/i.exec(props.cfg.dmBg || '')
  if (!m) return '#eef1f6'
  const n = parseInt(m[1], 16)
  const lum = 0.299 * ((n >> 16) & 255) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)
  return lum > 150 ? '#1a1c22' : '#eef1f6'
}

function hhmm(ms: number) {
  return new Date(ms).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })
}

function pillText(e: NoticeEntry) {
  const mode = props.cfg.dmContent || 'full'
  let s: string
  if (mode === 'title') s = e.title
  else if (mode === 'body') s = e.body || e.title
  else s = e.title + (e.body ? ' · ' + e.body : '')
  const max = Number(props.cfg.dmMaxLen) || 0
  if (max > 0 && s.length > max) s = Array.from(s).slice(0, max).join('') + '…'
  return s
}

function radiusStyle() {
  const shape = props.cfg.dmShape || 'pill'
  if (shape === 'square') return { borderRadius: '2px' }
  if (shape === 'rect') return { borderRadius: Math.min(20, Math.max(0, Number(props.cfg.dmRadius) || 12)) + 'px' }
  return { borderRadius: '20px' }
}

function lanes() {
  return Math.max(1, Number(props.cfg.dmLanes) || 3)
}

function push(entry: NoticeEntry) {
  if (!entry.modes.includes('danmaku')) return
  const ltr = props.cfg.dmDirection === 'ltr'
  const vw = root.value ? root.value.clientWidth : 800
  pills.value = pills.value.concat({
    key: ++pillSeq,
    lane: -1,
    entry,
    x: ltr ? -8 : vw + 8,
    w: 0,
    active: false,
    el: null,
    x0: 0,
    startAt: 0,
    speed: 0,
    dir: ltr ? 1 : -1
  })
}

function frame(now: number) {
  const vw = root.value ? root.value.clientWidth : 800
  const n = lanes()
  while (laneFreeAt.length < n) laneFreeAt.push(0)
  // 设置里改速度/方向要实时生效：以当前位置为起点重置时间基准，存量弹幕平滑切换不跳位
  const wantSpeed = Math.max(20, Number(props.cfg.dmSpeed) || 140)
  const wantDir: 1 | -1 = props.cfg.dmDirection === 'ltr' ? 1 : -1
  if (wantSpeed !== lastCfgSpeed || wantDir !== lastCfgDir) {
    lastCfgSpeed = wantSpeed
    lastCfgDir = wantDir
    for (const p of pills.value) {
      if (!p.active) continue
      p.x0 = p.x
      p.startAt = now
      p.speed = wantSpeed
      p.dir = wantDir
    }
  }
  let removed = false
  for (const p of pills.value) {
    if (!p.active) {
      if (!p.el) p.el = document.querySelector('[data-pill="' + p.key + '"]') as HTMLElement | null
      if (p.el && p.w === 0) p.w = p.el.offsetWidth
      let lane = -1
      for (let i = 0; i < n; i++) {
        if (now >= laneFreeAt[i]) {
          lane = i
          break
        }
      }
      if (lane >= 0 && p.w > 0) {
        p.lane = lane
        p.active = true
        p.dir = props.cfg.dmDirection === 'ltr' ? 1 : -1
        p.speed = Math.max(20, Number(props.cfg.dmSpeed) || 140)
        p.x0 = p.dir === 1 ? -p.w - 8 : vw + 8
        p.x = p.x0
        p.startAt = now
        laneFreeAt[lane] = now + ((p.w + LANE_GAP) / p.speed) * 1000
        if (p.el) {
          p.el.style.visibility = 'visible'
          p.el.style.transform = 'translate(' + snap(p.x) + 'px,' + (p.lane * LANE_H + 8) + 'px)'
        }
      }
    } else {
      p.x = p.x0 + p.dir * p.speed * ((now - p.startAt) / 1000)
      if (p.el) p.el.style.transform = 'translate(' + snap(p.x) + 'px,' + (p.lane * LANE_H + 8) + 'px)'
      if (p.dir === 1 ? p.x > vw + 80 : p.x + p.w < -80) removed = true
    }
  }
  if (removed) pills.value = pills.value.filter((p) => !p.active || (p.dir === 1 ? p.x <= vw + 80 : p.x + p.w >= -80))
  raf = requestAnimationFrame(frame)
}

function borderStyle() {
  const b = props.cfg.dmBorder || 'none'
  if (b === 'none') return {}
  return { border: '1px ' + b + ' currentColor' }
}

onMounted(() => {
  raf = requestAnimationFrame(frame)
})
onUnmounted(() => cancelAnimationFrame(raf))

defineExpose({ push })
</script>

<template>
  <div ref="root" class="danmaku">
    <div
      v-for="p in pills"
      :key="p.key"
      :data-pill="p.key"
      class="pill"
      :class="{ merged: p.entry.merged }"
      :style="[
        {
          transform: 'translate(' + p.x + 'px,' + (p.lane * 48 + 8) + 'px)',
          visibility: p.active ? 'visible' : 'hidden',
          fontSize: (cfg.dmFontSize || 13) + 'px',
          background: rgba(cfg.dmBg, cfg.dmOpacity || 0.78),
          color: textColor()
        },
        borderStyle(),
        radiusStyle()
      ]"
    >
      <span v-if="cfg.showApp !== '0'" class="who">{{ p.entry.name }}</span>
      <span class="txt">{{ pillText(p.entry) }}</span>
      <span v-if="cfg.showTime === '1'" class="time">{{ hhmm(p.entry.at) }}</span>
      <span v-if="cfg.dmEmoji" class="badge" :class="'b-' + (cfg.dmBadgePos || 'tr')" :style="{ background: rgba(cfg.dmBg, 1) }">{{ cfg.dmEmoji }}</span>
    </div>
  </div>
</template>

<style scoped>
.danmaku {
  position: absolute;
  inset: 0;
  overflow: hidden;
}
.pill {
  position: absolute;
  top: 0;
  left: 0;
  display: flex;
  align-items: center;
  gap: 8px;
  height: 40px;
  padding: 0 16px 0 12px;
  border-radius: 20px;
  font-family: system-ui, 'Microsoft YaHei', sans-serif;
  line-height: 1.4;
  white-space: nowrap;
  max-width: calc(100% - 8px);
  box-shadow: 0 2px 12px rgba(0, 0, 0, 0.3);
  will-change: transform;
}
.pill.merged {
  outline: 1px dashed currentColor;
  outline-offset: -3px;
}
.badge {
  position: absolute;
  display: grid;
  place-items: center;
  width: 20px;
  height: 20px;
  border-radius: 50%;
  box-shadow:
    0 1px 5px rgba(0, 0, 0, 0.4),
    inset 0 0 0 1px rgba(127, 127, 127, 0.5);
  font-size: 12px;
  z-index: 1;
}
.b-tr {
  top: -6px;
  right: -4px;
}
.b-tl {
  top: -6px;
  left: -4px;
}
.b-br {
  bottom: -6px;
  right: -4px;
}
.b-bl {
  bottom: -6px;
  left: -4px;
}
.who {
  opacity: 0.72;
}
.time {
  opacity: 0.55;
  font-size: 0.85em;
}
.txt {
  overflow: hidden;
  text-overflow: ellipsis;
}
</style>
