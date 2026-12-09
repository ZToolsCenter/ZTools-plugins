const https = require('node:https')

const STORAGE_KEY = 'easyremind_reminders'
const GROUPS_KEY = 'easyremind_groups'
const LOG_KEY = 'easyremind_logs'
const HOLIDAY_KEY = 'easyremind_holidays'
const HOLIDAY_API = 'https://timor.tech/api/holiday/year/'
const HOLIDAY_TIMEOUT_MS = 5000
const HOLIDAY_NEXT_YEAR_MONTH = 11 // 12 月起（getMonth()=11）进插件时顺带补次年数据
const HOLIDAY_RECHECK_MS = 60 * 60 * 1000 // 后台常驻时每小时自检一次节假日数据（跨年补数据）

// 调度自愈参数
const INIT_RETRY_MS = 300 // 宿主 API 未注入时的快速重试间隔
const INIT_FAST_TRIES = 40 // 快速重试次数（300ms × 40 ≈ 12s），之后交给看门狗慢速重试
const WATCHDOG_INTERVAL_MS = 30 * 1000 // 看门狗巡检间隔
const MISSED_FIRE_GRACE_MS = 5 * 60 * 1000 // 错过的触发在此时间内仍补发，超过则只重排不补发
const MIN_REARM_DELAY_MS = 1000 // 触发后重排的最小延迟：数据异常（如状态写不进去）时不会 0 延迟自我循环
const TRIGGER_MATCH_WINDOW_MS = 1000 // 触发命中窗口：实际时刻与计划时刻相差在此范围内即视为「到点」
const ERROR_BACKOFF_MS = 30 * 1000 // 触发处理抛错后的退避间隔

// 屏幕弹窗参数（固定中等尺寸，卡片铺满窗口，内容垂直居中、超长时内部滚动）
const POPUP_WIDTH = 360
const POPUP_HEIGHT = 200
const POPUP_PRESET_COLORS = { info: '#409EFF', warning: '#E6A23C', danger: '#F56C6C', relax: '#67C23A' }

// ==================== 工具函数 ====================
function pad2(n) {
  return String(n).padStart(2, '0')
}

function generateId() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 8)
}

// 日志时间戳：年月日 + 时分秒.毫秒
function formatTimestamp(d) {
  return (
    d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) + ' ' +
    pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + ':' + pad2(d.getSeconds()) + '.' +
    String(d.getMilliseconds()).padStart(3, '0')
  )
}

// ==================== 日志 ====================
let logId = 1

function readLogs() {
  try {
    const data = window.ztools.dbStorage.getItem(LOG_KEY)
    if (!data) return []
    const raw = typeof data === 'string' ? JSON.parse(data) : data
    return Array.isArray(raw) ? raw : []
  } catch (e) {
    return []
  }
}

function writeLogs(logs) {
  try {
    window.ztools.dbStorage.setItem(LOG_KEY, JSON.stringify(logs))
  } catch (e) {}
}

function addLog(message, detail) {
  try {
    const logs = readLogs()
    const time = formatTimestamp(new Date())
    logs.unshift({ id: logId++, time, message, detail: detail || {} })
    if (logs.length > 100) logs.length = 100
    writeLogs(logs)
  } catch (e) {}
}

// ==================== 提醒数据 ====================
// 读失败（宿主 IPC 异常）与「确实没有数据」必须区分：
// 前者要等下一轮重试，后者是合法状态（无待触发项）
let storageReadFailed = false

function readReminders() {
  try {
    const data = window.ztools.dbStorage.getItem(STORAGE_KEY)
    storageReadFailed = false
    if (!data) return []
    const raw = typeof data === 'string' ? JSON.parse(data) : data
    if (!Array.isArray(raw)) return []
    const migrated = normalizeReminders(raw)
    const ordered = normalizeReminderOrders(migrated.list)
    const notified = normalizeReminderNotifies(ordered.list)
    if (migrated.changed || ordered.changed || notified.changed) {
      // 迁移结果落库，避免每次读取都重算（单个任务读失败不影响整体）
      try {
        writeReminders(notified.list)
      } catch (e) {}
    }
    return notified.list
  } catch (e) {
    storageReadFailed = true
    console.error('[easyremind] readReminders error:', e)
    return []
  }
}

function writeReminders(list) {
  window.ztools.dbStorage.setItem(STORAGE_KEY, JSON.stringify(list))
}

function normalizeWeekdays(raw) {
  return Array.isArray(raw) ? raw.filter(d => Number.isInteger(d) && d >= 0 && d <= 6) : []
}

function normalizeSchedules(raw) {
  if (!Array.isArray(raw)) return []
  return raw
    .filter(s => s && Number.isInteger(s.weekday) && s.startTime && s.endTime)
    .map(s => ({ weekday: s.weekday, startTime: s.startTime, endTime: s.endTime }))
}

// 1.4.x 及更早：一条提醒只有一种调度类型，参数直接挂在提醒上。
// 现在改为「任务 + 多条规则」，旧数据在这里就地迁移成单规则任务。
function migrateLegacyReminder(r) {
  const createdAt = r.createdAt || Date.now()
  const prevFired = r.lastTriggered || 0
  const ruleBase = { enabled: true, createdAt, lastTriggered: prevFired || undefined }
  let enabled = r.enabled ?? true
  let rules

  if (r.type === 'once') {
    // 旧版一次性提醒触发后会把整条提醒停用，这里还原任务级启用，由规则的 firedAt 表示已消费
    const firedAt = prevFired > 0 ? prevFired : undefined
    if (firedAt) enabled = true
    rules = [{ ...ruleBase, id: r.id + '-r1', type: 'once', triggerAt: r.triggerAt || 0, firedAt }]
  } else if (r.type === 'daily') {
    rules = [{
      ...ruleBase,
      id: r.id + '-r1',
      type: 'daily',
      weekdays: normalizeWeekdays(r.weekdays),
      triggerTime: r.triggerTime || '09:00',
      dayFilter: r.dayFilter || 'all'
    }]
  } else {
    let schedules = normalizeSchedules(r.schedules)
    // 最旧格式：weekdays + startTime + endTime，没有 schedules
    if (!schedules.length && Array.isArray(r.weekdays)) {
      schedules = normalizeWeekdays(r.weekdays).map(w => ({
        weekday: w,
        startTime: r.startTime || '09:00',
        endTime: r.endTime || '18:00'
      }))
    }
    rules = [{
      ...ruleBase,
      id: r.id + '-r1',
      type: 'interval',
      schedules,
      interval: r.interval || 60,
      align: r.align === 'start' ? 'start' : 'create',
      dayFilter: r.dayFilter || 'all'
    }]
  }

  return { ...r, rules, enabled, lastFiredSlot: r.lastFiredSlot || 0 }
}

// 单条规则的形状校验：补齐 id/createdAt 等公共字段与各类型缺省值
function normalizeRuleShape(rule, fallbackId, fallbackCreatedAt) {
  if (!rule || typeof rule !== 'object') return null
  const base = {
    id: rule.id || fallbackId,
    enabled: rule.enabled !== false,
    createdAt: rule.createdAt || fallbackCreatedAt
  }
  if (typeof rule.lastTriggered === 'number') base.lastTriggered = rule.lastTriggered
  if (rule.type === 'once') {
    base.type = 'once'
    base.triggerAt = Number(rule.triggerAt) || 0
    if (typeof rule.firedAt === 'number') base.firedAt = rule.firedAt
    return base
  }
  if (rule.type === 'daily') {
    base.type = 'daily'
    base.weekdays = normalizeWeekdays(rule.weekdays)
    base.triggerTime = rule.triggerTime || '09:00'
    base.dayFilter = rule.dayFilter || 'all'
    return base
  }
  if (rule.type === 'interval') {
    base.type = 'interval'
    base.schedules = normalizeSchedules(rule.schedules)
    base.interval = rule.interval || 60
    base.align = rule.align === 'start' ? 'start' : 'create'
    base.dayFilter = rule.dayFilter || 'all'
    return base
  }
  return null
}

// 不依赖键顺序的结构比较：迁移前后只是字段顺序不同时不应反复重写存储
function stableStringify(value) {
  if (Array.isArray(value)) return '[' + value.map(stableStringify).join(',') + ']'
  if (value && typeof value === 'object') {
    return '{' + Object.keys(value).sort()
      .map(k => JSON.stringify(k) + ':' + stableStringify(value[k]))
      .join(',') + '}'
  }
  return JSON.stringify(value)
}

// 任务数据迁移：旧结构 → 多规则结构，返回 { list, changed }
function normalizeReminders(list) {
  let changed = false
  const out = list.map(r => {
    // 完全没有 rules 字段才是旧格式；rules: [] 视为已被清空的新任务，不再反推
    if (!Array.isArray(r.rules)) {
      changed = true
      return migrateLegacyReminder(r)
    }
    if (!r.rules.length) return r
    const rules = r.rules
      .map((rule, i) => normalizeRuleShape(rule, r.id + '-r' + (i + 1), r.createdAt || Date.now()))
      .filter(Boolean)
    if (rules.length !== r.rules.length || stableStringify(rules) !== stableStringify(r.rules)) {
      changed = true
      return { ...r, rules }
    }
    if (typeof r.lastFiredSlot !== 'number') {
      changed = true
      return { ...r, lastFiredSlot: 0 }
    }
    return r
  })
  return { list: out, changed }
}

// 排序字段迁移：旧数据没有 order，按原显示顺序补齐（任务按创建时间倒序、以分组为桶）
function normalizeReminderOrders(list) {
  const missing = list.some(r => typeof r.order !== 'number')
  if (!missing) return { list, changed: false }
  const buckets = new Map()
  for (const r of list) {
    const key = r.groupId || ''
    if (!buckets.has(key)) buckets.set(key, [])
    buckets.get(key).push(r)
  }
  for (const bucket of buckets.values()) {
    bucket.sort((a, b) => b.createdAt - a.createdAt)
    const len = bucket.length
    bucket.forEach((r, i) => { r.order = len - i })
  }
  return { list, changed: true }
}

// 某分组（空串表示未分组）当前最大 order，用于把新任务/移入任务排到最前或最后
function maxOrderInBucket(list, bucketKey) {
  let max = 0
  for (const r of list) {
    if ((r.groupId || '') !== bucketKey) continue
    if (typeof r.order === 'number' && r.order > max) max = r.order
  }
  return max
}

// ==================== 屏幕弹窗配置 ====================
// notify 有值即表示「弹窗提醒」，无值表示「系统通知」
function clampInt(v, min, max, fallback) {
  const n = Math.round(Number(v))
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback
}

// 弹窗配置归一化：非法值就地修复为默认；非对象返回 undefined（按系统通知处理）
function normalizeNotify(raw) {
  if (!raw || typeof raw !== 'object') return undefined
  const preset = POPUP_PRESET_COLORS[raw.preset] ? raw.preset : 'info'
  const bgColor = typeof raw.bgColor === 'string' && /^#[0-9a-fA-F]{6}$/.test(raw.bgColor)
    ? raw.bgColor
    : POPUP_PRESET_COLORS[preset]
  return {
    preset,
    bgColor,
    opacity: clampInt(raw.opacity, 30, 100, 92),
    closeMode: raw.closeMode === 'manual' ? 'manual' : 'auto',
    duration: clampInt(raw.duration, 5, 600, 15)
  }
}

// 弹窗配置迁移：归一化结果写回存储，避免每次读取都重算
function normalizeReminderNotifies(list) {
  let changed = false
  const out = list.map(r => {
    if (!r.notify) return r
    const notify = normalizeNotify(r.notify)
    if (!notify) {
      changed = true
      const next = { ...r }
      delete next.notify
      return next
    }
    if (stableStringify(notify) !== stableStringify(r.notify)) {
      changed = true
      return { ...r, notify }
    }
    return r
  })
  return { list: out, changed }
}

// ==================== 分组数据 ====================
function readGroups() {
  try {
    const data = window.ztools.dbStorage.getItem(GROUPS_KEY)
    if (!data) return []
    const raw = typeof data === 'string' ? JSON.parse(data) : data
    return Array.isArray(raw) ? normalizeGroupOrders(raw) : []
  } catch (e) {
    console.error('[easyremind] readGroups error:', e)
    return []
  }
}

function writeGroups(list) {
  window.ztools.dbStorage.setItem(GROUPS_KEY, JSON.stringify(list))
}

// 分组排序迁移：旧数据按创建时间正序补齐 order
function normalizeGroupOrders(list) {
  if (list.every(g => typeof g.order === 'number')) return list
  const sorted = [...list].sort((a, b) => a.createdAt - b.createdAt)
  sorted.forEach((g, i) => { g.order = i })
  try {
    writeGroups(list)
  } catch (e) {}
  return list
}

// 按名称查找，找不到就新建；供表单直接输入新组名时复用
function ensureGroupByName(name) {
  const trimmed = String(name || '').trim()
  if (!trimmed) return null
  const groups = readGroups()
  const existing = groups.find(g => g.name === trimmed)
  if (existing) return existing
  const order = groups.reduce((max, g) => Math.max(max, typeof g.order === 'number' ? g.order : 0), 0)
  const group = { id: generateId(), name: trimmed, createdAt: Date.now(), order: order + 1 }
  groups.push(group)
  writeGroups(groups)
  addLog('[新建组] ' + group.name)
  return group
}

// ==================== 法定节假日数据 ====================
// 数据源 timor.tech/api/holiday，holiday=true 放假 / false 补班（调休上班）
// 缓存结构: { years: { "2026": { "01-01": {h:0|1, n:"元旦"} } }, updatedAt: ts }

let holidayCache = null
let holidayCacheLoaded = false
let holidayUpdating = false

// 宿主 API 有可能在 preload 执行完之后才注入（见文件末尾 init 的重试逻辑），
// 所以节假日缓存改成「宿主就绪后首次使用时」读取，
// 避免模块加载那一刻读到空值并被永久缓存下来
function getHolidayCache() {
  if (holidayCacheLoaded) return holidayCache
  if (!hostReady()) return null
  holidayCache = readHolidayCache()
  holidayCacheLoaded = true
  return holidayCache
}

function readHolidayCache() {
  try {
    const data = window.ztools.dbStorage.getItem(HOLIDAY_KEY)
    if (!data) return null
    const raw = typeof data === 'string' ? JSON.parse(data) : data
    if (!raw || typeof raw !== 'object' || !raw.years) return null
    return raw
  } catch (e) {
    return null
  }
}

function writeHolidayCache(cache) {
  try {
    window.ztools.dbStorage.setItem(HOLIDAY_KEY, JSON.stringify(cache))
  } catch (e) {}
}

// 拉取某年的节假日表（次年未公布时返回空对象，视为"没有新数据"）
function fetchHolidayYear(year) {
  return new Promise((resolve) => {
    let settled = false
    const done = (val) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(val)
    }
    const req = https.get(HOLIDAY_API + year, (res) => {
      let buf = ''
      res.on('data', (c) => { buf += c })
      res.on('end', () => {
        try {
          const json = JSON.parse(buf)
          if (json.code === 0 && json.holiday && typeof json.holiday === 'object') {
            done(json.holiday)
          } else {
            done(null)
          }
        } catch (e) {
          done(null)
        }
      })
    })
    const timer = setTimeout(() => {
      req.destroy()
      done(null)
    }, HOLIDAY_TIMEOUT_MS)
    req.on('error', () => done(null))
  })
}

function normalizeHolidayYear(raw) {
  const out = {}
  for (const key of Object.keys(raw)) {
    const v = raw[key]
    if (!v || typeof v !== 'object') continue
    out[key] = { h: v.holiday ? 1 : 0, n: v.name || '' }
  }
  return out
}

// 进入插件时检查：缓存缺哪年就拉哪年，存在就不管
function holidayNeedFetch(cache) {
  const now = new Date()
  const y = now.getFullYear()
  const years = []
  if (!cache || !cache.years || !cache.years[String(y)]) years.push(y)
  // 12 月起次年被跨年调度用到，若缺则顺带补一次（次年安排此时已公布）
  if (now.getMonth() >= HOLIDAY_NEXT_YEAR_MONTH && (!cache || !cache.years || !cache.years[String(y + 1)])) years.push(y + 1)
  return { need: years.length > 0, years }
}

async function ensureHolidayData(force) {
  if (holidayUpdating) return false
  const cache = readHolidayCache()
  const plan = force
    ? { need: true, years: [new Date().getFullYear()] } // 手动更新：强制重拉当年并覆盖
    : holidayNeedFetch(cache)
  if (!plan.need) return false

  holidayUpdating = true
  try {
    const results = await Promise.all(plan.years.map((y) => fetchHolidayYear(y).then((d) => (d ? normalizeHolidayYear(d) : null))))
    const next = cache || { years: {}, updatedAt: 0 }
    let changed = false
    let anySuccess = false
    results.forEach((norm, i) => {
      if (norm === null) return // 网络/接口失败，保留缓存
      anySuccess = true
      if (Object.keys(norm).length > 0 && JSON.stringify(next.years[plan.years[i]]) !== JSON.stringify(norm)) {
        next.years[plan.years[i]] = norm
        changed = true
      }
    })
    if (anySuccess) {
      next.updatedAt = Date.now()
      writeHolidayCache(next)
      holidayCache = next
      holidayCacheLoaded = true
      if (changed) {
        addLog('[节假日] 数据已更新，覆盖: ' + Object.keys(next.years).map((y) => y + '年').join('、'))
        scheduleNext() // 数据变化后重算下次触发时间
      }
    }
    return changed
  } finally {
    holidayUpdating = false
  }
}

// 某天是工作日还是节假日（无数据时退化为自然周）
function getDayType(d) {
  const cache = getHolidayCache()
  const ym = cache && cache.years && cache.years[d.getFullYear()]
  const key = pad2(d.getMonth() + 1) + '-' + pad2(d.getDate())
  if (ym && Object.prototype.hasOwnProperty.call(ym, key)) {
    return ym[key].h === 1 ? 'holiday' : 'workday'
  }
  const wd = d.getDay()
  return wd === 0 || wd === 6 ? 'holiday' : 'workday'
}

function matchDayFilter(d, dayFilter) {
  if (!dayFilter || dayFilter === 'all') return true
  return getDayType(d) === dayFilter
}

// ==================== 触发时间计算 ====================
// 任务的「下次触发」= 所有启用规则里最近的一个时刻；规则之间互不影响
function getNextTriggerTime(r, atTime) {
  if (!r || !r.enabled) return null
  let next = null
  for (const rule of r.rules || []) {
    const t = getRuleNextTime(rule, r, atTime)
    if (t !== null && (next === null || t < next)) next = t
  }
  return next
}

function getRuleNextTime(rule, reminder, atTime) {
  if (!rule || !rule.enabled) return null
  switch (rule.type) {
    case 'once': {
      // firedAt 有值表示这条一次性规则已消费，不再参与调度
      if (!rule.triggerAt || rule.firedAt) return null
      return rule.triggerAt
    }
    case 'daily': {
      if (!rule.weekdays || !rule.weekdays.length || !rule.triggerTime) return null
      return calcNextDailyTime(rule, atTime)
    }
    case 'interval': {
      if (!rule.schedules || !rule.schedules.length) return null
      return calcNextIntervalTime(rule, reminder, atTime)
    }
    default:
      return null
  }
}

// 某个计划时刻命中了任务里的哪些规则（同一时刻可能多条规则同时到点，只提醒一次）
function matchRulesAt(reminder, target) {
  const hit = []
  for (const rule of reminder.rules || []) {
    const t = getRuleNextTime(rule, reminder, target)
    if (t !== null && Math.abs(t - target) < TRIGGER_MATCH_WINDOW_MS) hit.push(rule)
  }
  return hit
}

// 向前找 31 天：最长法定假期 8 天左右，即使叠加「仅工作日/仅节假日」过滤也足够
function calcNextDailyTime(rule, atTime) {
  const parts = (rule.triggerTime || '').split(':')
  if (parts.length < 2) return null
  const h = Number(parts[0])
  const m = Number(parts[1])
  const base = new Date(atTime)

  for (let i = 0; i <= 30; i++) {
    const next = new Date(base.getFullYear(), base.getMonth(), base.getDate() + i, h, m, 0, 0)
    if (next.getTime() < atTime) continue
    if (!rule.weekdays.includes(next.getDay())) continue
    if (!matchDayFilter(next, rule.dayFilter)) continue
    return next.getTime()
  }
  return null
}

function calcNextIntervalTime(rule, reminder, atTime) {
  const intervalMs = rule.interval * 60 * 1000

  // 对齐起点模式：触发点 = 每天 startTime + k × 间隔，与创建时刻无关
  if (rule.align === 'start') {
    return calcNextIntervalAligned(rule, atTime)
  }

  // 随创建时间起算：锚点 = 该规则上次触发时间（首次为规则创建时间）
  const anchor = rule.lastTriggered > 0 ? rule.lastTriggered : (rule.createdAt || reminder.createdAt || atTime)
  const elapsed = atTime - anchor
  const periods = Math.max(1, Math.ceil(elapsed / intervalMs))
  let current = anchor + periods * intervalMs

  const schedules = rule.schedules
  if (!schedules.length) return null

  // 跳过不满足「工作日/节假日」过滤的整天
  for (let attempt = 0; attempt < 40; attempt++) {
    const d = new Date(current)
    if (!matchDayFilter(d, rule.dayFilter)) {
      current = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1, 0, 0, 0, 0).getTime()
      continue
    }
    const day = d.getDay()
    const hm = pad2(d.getHours()) + ':' + pad2(d.getMinutes())

    const daySchedules = schedules.filter(s => s.weekday === day).sort((a, b) => a.startTime.localeCompare(b.startTime))
    if (daySchedules.length > 0) {
      for (const s of daySchedules) {
        if (hm >= s.startTime && hm <= s.endTime) {
          return current
        }
      }
      for (const s of daySchedules) {
        if (hm < s.startTime) {
          const sp = s.startTime.split(':')
          const nextStart = new Date(d)
          nextStart.setHours(Number(sp[0]), Number(sp[1]), 0, 0)
          return nextStart.getTime()
        }
      }
    }
    current = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1, 0, 0, 0, 0).getTime()
  }
  return null
}

// 对齐起点模式：枚举每天的触发点（startTime、startTime+间隔、…、≤ endTime，含 endTime 端点），
// 返回第一个不早于 atTime 的触发点；跨天/跳过节假日由外层循环处理。
// 每次都重新对格，错过（如睡眠唤醒）不会拖累后续序列。
function calcNextIntervalAligned(rule, atTime) {
  const intervalMs = rule.interval * 60 * 1000
  const base = new Date(atTime)

  for (let i = 0; i <= 40; i++) {
    const d = new Date(base.getFullYear(), base.getMonth(), base.getDate() + i)
    if (!matchDayFilter(d, rule.dayFilter)) continue

    const daySchedules = rule.schedules.filter(s => s.weekday === d.getDay()).sort((a, b) => a.startTime.localeCompare(b.startTime))
    for (const s of daySchedules) {
      const sp = s.startTime.split(':')
      const ep = s.endTime.split(':')
      const start = new Date(d.getFullYear(), d.getMonth(), d.getDate(), Number(sp[0]), Number(sp[1]), 0, 0).getTime()
      const end = new Date(d.getFullYear(), d.getMonth(), d.getDate(), Number(ep[0]), Number(ep[1]), 0, 0).getTime()
      for (let t = start; t <= end; t += intervalMs) {
        if (t >= atTime) return t
      }
    }
  }
  return null
}

const TYPE_LABELS = { daily: '每日提醒', interval: '间隔提醒', once: '定时提醒' }

// 任务第一条规则的类别标签（列表与日志里代表这条任务）
function ruleTypeLabel(r) {
  const rule = (r.rules || [])[0]
  return (rule && TYPE_LABELS[rule.type]) || '提醒'
}

function ruleCountSuffix(r) {
  const n = (r.rules || []).length
  return n > 1 ? ' · ' + n + ' 条规则' : ''
}

// 一次触发可能同时命中多条规则，日志里逐条标出
function ruleLabel(rules) {
  return (rules || []).map(rule => {
    if (rule.type === 'daily') return '每日 ' + (rule.triggerTime || '')
    if (rule.type === 'interval') return '间隔 每' + (rule.interval || 60) + '分钟'
    if (rule.type === 'once') return '定时 ' + formatNextTime(rule.triggerAt || 0)
    return '规则'
  }).join(' + ')
}

function formatTime(ts) {
  const d = new Date(ts)
  return pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + ':' + pad2(d.getSeconds())
}

// 下次触发时间的人类可读格式：今天/明天带日期词，更远的日子带月-日
function formatNextTime(ts) {
  const d = new Date(ts)
  const now = new Date()
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate())
  const dayStart = new Date(d.getFullYear(), d.getMonth(), d.getDate())
  const diffDays = Math.round((dayStart.getTime() - todayStart.getTime()) / 86400000)
  const datePart = diffDays === 0 ? '今天' : diffDays === 1 ? '明天' : pad2(d.getMonth() + 1) + '-' + pad2(d.getDate())
  return datePart + ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes())
}

// ==================== 调度器 ====================
let schedulerTimer = null
let scheduledTime = null
// 连续算出「下次触发时间仍在过去」的次数：第一次立即补触发（启动时已过期的一次性提醒），
// 之后按退避间隔重试，避免异常数据把渲染进程拖进 0 延迟死循环
let overdueStreak = 0

function calcNextTick(reminders) {
  let next = null
  for (const r of reminders) {
    const t = getNextTriggerTime(r, Date.now())
    if (t !== null && (next === null || t < next)) {
      next = t
    }
  }
  return next
}

// 重排下一次触发。minDelay 用于「刚触发完」的场景，
// 保证异常数据下也不会出现 0 延迟的自我循环
function scheduleNext(minDelay) {
  if (schedulerTimer) {
    clearTimeout(schedulerTimer)
    schedulerTimer = null
  }
  scheduledTime = null

  let next = null
  try {
    next = calcNextTick(readReminders())
  } catch (e) {
    // 计算异常等同于「暂时没有待触发项」，交给看门狗下一轮重试
    console.error('[easyremind] scheduleNext calc error:', e)
  }
  if (next === null) {
    overdueStreak = 0
    return
  }

  scheduledTime = next
  const rawDelay = next - Date.now()
  let delay
  if (rawDelay < 0) {
    delay = Math.max(minDelay || 0, overdueStreak === 0 ? 0 : ERROR_BACKOFF_MS)
    overdueStreak++
  } else {
    delay = Math.max(minDelay || 0, rawDelay)
    overdueStreak = 0
  }
  schedulerTimer = setTimeout(() => {
    // 先摘掉句柄：万一 triggerDue 抛错，看门狗才能识别出「定时器已不在」并补设
    schedulerTimer = null
    // triggerDue 里的存储写入、系统通知都可能抛错，
    // 但重排必须执行，否则一次异常就会让整条调度链永久停摆
    let errored = false
    try {
      triggerDue()
    } catch (e) {
      errored = true
      console.error('[easyremind] triggerDue error:', e)
      addLog('[异常] 触发处理失败，' + Math.round(ERROR_BACKOFF_MS / 1000) + 's 后重试：' + ((e && e.message) || String(e)))
    } finally {
      scheduleNext(errored ? ERROR_BACKOFF_MS : MIN_REARM_DELAY_MS)
    }
  }, delay)
}

function triggerDue() {
  if (scheduledTime === null) return
  const target = scheduledTime
  const now = Date.now()

  // 定时器提前唤醒（系统时钟被回拨、休眠唤醒后的时间补偿）不能当作「到点」：
  // 直接跳过这一轮，调用方（定时器回调的 finally）会按剩余时间重新等待。
  // 否则会在同一计划时刻先触发一次、重排后再触发一次，变成重复提醒
  if (now < target - TRIGGER_MATCH_WINDOW_MS) {
    addLog('[自愈] 定时器提前唤醒，重新等待 · ' + formatTime(target) + '（早 ' + Math.round((target - now) / 1000) + 's）', {
      scheduledTime: formatTime(target),
      earlyByMs: target - now
    })
    return
  }

  const reminders = readReminders()

  for (const r of reminders) {
    if (!r.enabled) continue
    // 命中规则以任务级匹配结果为准：同一任务同一时刻可能有多条规则同时到点
    if (matchRulesAt(r, target).length) {
      // 单条提醒出错不影响同一时刻的其他提醒
      try {
        doTrigger(r, target)
      } catch (e) {
        console.error('[easyremind] doTrigger error:', r.id, e)
        addLog('[异常] 「' + (r.title || r.id) + '」触发失败：' + ((e && e.message) || String(e)), { id: r.id })
      }
    }
  }
}

// 同一计划时刻已发过通知的任务：状态写库失败时防止每轮重排都重复通知
const notifiedSlots = new Map()

// 标记命中规则的触发状态：一次性规则记 firedAt（已消费，不再参与调度），
// 其余规则记 lastTriggered（「随创建时间」对齐的锚点）
function markRulesFired(target, hitRules, scheduled, now) {
  for (const rule of hitRules) {
    rule.lastTriggered = now
    if (rule.type === 'once') rule.firedAt = now
  }
  target.lastTriggered = now
  target.lastFiredSlot = scheduled
}

function doTrigger(reminder, scheduled) {
  const now = Date.now()
  const reminders = readReminders()
  const target = reminders.find(r => r.id === reminder.id)
  if (!target) return

  // 同一计划时刻只触发一次：时钟回拨、定时器提前唤醒、多个插件视图各跑一份调度器，
  // 都可能让同一时刻再次进到这里。命中 lastFiredSlot 就跳过通知
  if (target.lastFiredSlot === scheduled) {
    addLog('[去重] 「' + target.title + '」已触发过该时刻，跳过重复通知 · ' + formatTime(scheduled), {
      id: target.id,
      scheduledTime: formatTime(scheduled)
    })
    return
  }

  // 命中规则以最新存储为准：并发窗口里可能已被其他视图消费
  const hitRules = matchRulesAt(target, scheduled)
  if (!hitRules.length) return

  // 上次已经发过通知但状态没落库：这次只补状态，不再重复通知。
  // 否则过期数据会一直占住 calcNextTick 的最小值，饿死其他提醒
  if (notifiedSlots.get(target.id) === scheduled) {
    markRulesFired(target, hitRules, scheduled, now)
    try {
      writeReminders(reminders)
    } catch (e) {
      console.error('[easyremind] writeReminders retry error:', e)
    }
    return
  }

  markRulesFired(target, hitRules, scheduled, now)
  try {
    writeReminders(reminders)
  } catch (e) {
    // 状态没写进去也要把提醒发出去，漏提醒比重复提醒更糟；
    // 下一轮重排会再试一次写入
    console.error('[easyremind] writeReminders error:', e)
    addLog('[异常] 「' + target.title + '」触发状态保存失败：' + ((e && e.message) || String(e)), { id: target.id })
  }
  notifiedSlots.set(target.id, scheduled)

  const drift = now - scheduled
  addLog(
    '[触发] ' + target.title + ' · ' + formatTime(scheduled) + ' · ' + ruleLabel(hitRules) +
      (drift ? '（偏差 ' + (drift > 0 ? '+' : '') + drift + 'ms）' : '（准点）'),
    {
      id: target.id,
      rules: hitRules.map(rule => rule.id),
      ruleCount: (target.rules || []).length,
      scheduledTime: formatTime(scheduled),
      actualTime: formatTime(now)
    }
  )

  deliverNotification(target)
}

// ==================== 弹窗投递 ====================
// 弹窗页面路径：优先按 preload 自身位置定位（开发时 public/preload → public/popup.html，
// 发布时 dist/preload → dist/popup.html），绝对路径不依赖宿主对相对路径的解析规则；
// 定位失败时退化：开发模式走开发服务器，发布形态交宿主按插件根目录解析相对路径
function popupPageUrl() {
  try {
    if (typeof __dirname === 'string' && __dirname) {
      const popupFile = require('node:path').resolve(__dirname, '..', 'popup.html')
      if (require('node:fs').existsSync(popupFile)) {
        return require('node:url').pathToFileURL(popupFile).href
      }
    }
  } catch (e) {}
  try {
    if (window.ztools && typeof window.ztools.isDev === 'function' && window.ztools.isDev()) {
      return 'http://localhost:5173/popup.html'
    }
  } catch (e) {}
  return 'popup.html'
}

// 主显示器正中央；取不到显示器信息时让宿主用 center:true 兜底
function popupCenterPosition(width, height) {
  try {
    const display = window.ztools.getPrimaryDisplay()
    const b = display.bounds || display.workArea
    if (!b || typeof b.width !== 'number' || typeof b.height !== 'number') return null
    return {
      x: Math.round(b.x + (b.width - width) / 2),
      y: Math.round(b.y + (b.height - height) / 2)
    }
  } catch (e) {
    return null
  }
}

// 打开屏幕弹窗；任何失败（宿主能力缺失、创建异常、返回空值）返回 false，由调用方降级为系统通知。
// 关闭链路：页面只置 window.__popupShouldClose 标志（ZTools 独立窗口里页面自身的 window.close()
// 不生效，实测点击按钮与倒计时到期都关不掉），这里轮询标志后走宿主代理 win.close()，
// close 不生效再 destroy 兜底，确保窗口一定消失。
const POPUP_POLL_MS = 400
const POPUP_PAGE_FAIL_LIMIT = 20 // 页面持续取不到关闭标志（加载失败等）时强制销毁的阈值
const activePopups = new Map() // winId → 弹窗记录（轮询/兜底定时器与窗口代理）

function releasePopup(record) {
  if (record.pollTimer) {
    clearInterval(record.pollTimer)
    record.pollTimer = null
  }
  if (record.backupTimer) {
    clearTimeout(record.backupTimer)
    record.backupTimer = null
  }
  activePopups.delete(record.winId)
}

function destroyPopupWindow(win) {
  try {
    if (!win.isDestroyed()) win.destroy()
  } catch (e) {}
}

// 经宿主代理关窗；close 调用返回 Error（宿主拒绝/窗口已不存在）时直接销毁
function closePopupWindow(win) {
  let closed = false
  try {
    if (win.isDestroyed()) return
    const r = win.close()
    closed = !(r instanceof Error)
  } catch (e) {
    closed = false
  }
  if (!closed) destroyPopupWindow(win)
}

function startPopupLifecycle(win, notify) {
  const record = { win, winId: win.id, pollTimer: null, backupTimer: null, pageFailCount: 0 }
  activePopups.set(record.winId, record)

  // 轮询页面关闭标志（关闭按钮 / Esc / 自动关闭到期都会置位）
  record.pollTimer = setInterval(() => {
    let destroyed = false
    try {
      destroyed = win.isDestroyed() === true
    } catch (e) {
      destroyed = true
    }
    if (destroyed) {
      releasePopup(record)
      return
    }
    let pending
    try {
      pending = win.webContents.executeJavaScript('window.__popupShouldClose === true')
    } catch (e) {
      pending = null
    }
    if (!pending || typeof pending.then !== 'function') return
    pending.then((shouldClose) => {
      if (shouldClose === true) {
        releasePopup(record)
        closePopupWindow(win)
      }
    }).catch(() => {
      // executeJavaScript 失败：页面加载失败或渲染进程异常，连续多次后强制销毁防止死窗口
      record.pageFailCount++
      if (record.pageFailCount >= POPUP_PAGE_FAIL_LIMIT) {
        releasePopup(record)
        destroyPopupWindow(win)
      }
    })
  }, POPUP_POLL_MS)

  // 自动关闭的宿主侧兜底：页面倒计时是主路径，这里留 5s 余量强制关闭
  if (notify.closeMode === 'auto') {
    record.backupTimer = setTimeout(() => {
      releasePopup(record)
      closePopupWindow(win)
    }, (notify.duration + 5) * 1000)
  }
}

function showPopupWindow(reminder, notify) {
  try {
    const z = window.ztools
    if (!z || typeof z.createBrowserWindow !== 'function') return false
    const query = new URLSearchParams({
      preset: notify.preset,
      bg: notify.bgColor,
      opacity: String(notify.opacity),
      close: notify.closeMode,
      dur: String(notify.duration),
      title: reminder.title || '提醒',
      content: reminder.content || ''
    }).toString()
    const pos = popupCenterPosition(POPUP_WIDTH, POPUP_HEIGHT)
    // 屏上已有弹窗时按活动数量阶梯错位，避免多个弹窗完全重叠
    const cascade = activePopups.size * 28
    if (pos) {
      pos.x += cascade
      pos.y += cascade
    }
    const win = z.createBrowserWindow(popupPageUrl() + '?' + query, {
      width: POPUP_WIDTH,
      height: POPUP_HEIGHT,
      ...(pos ? { x: pos.x, y: pos.y } : { center: true }),
      frame: false,
      transparent: true,
      resizable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      alwaysOnTop: true,
      skipTaskbar: true,
      hasShadow: false,
      webPreferences: { devTools: false, zoomFactor: 1, backgroundThrottling: false }
    })
    if (!win || typeof win.id !== 'number') return false
    startPopupLifecycle(win, notify)
    return true
  } catch (e) {
    console.error('[easyremind] showPopupWindow error:', e)
    return false
  }
}

function deliverNotification(target) {
  // 弹窗提醒：优先开屏幕弹窗，失败自动降级为系统通知，保证不漏提醒
  if (target.notify) {
    if (showPopupWindow(target, target.notify)) return
    addLog('[降级] 「' + target.title + '」弹窗打开失败，已改用系统通知', { id: target.id })
  }

  // 发送系统通知：标题=任务名，内容=描述
  try {
    const notif = new Notification(target.title, {
      body: target.content || '提醒时间到了',
      requireInteraction: true
    })
    // 点击通知回到插件
    notif.onclick = function () {
      notif.close()
    }
  } catch (e) {
    // 降级：ztools 通知（只支持单字符串）
    if (window.ztools && window.ztools.showNotification) {
      window.ztools.showNotification(target.title + ': ' + (target.content || '提醒时间到了'))
    }
  }
}

// ==================== 启动与自愈 ====================
// ZTools 只在创建插件视图时才执行 preload.js：要么用户打开插件，
// 要么勾选「插件设置 → 跟随主程序同时启动运行」后由主程序在启动时后台预加载。
// 所以这里不能假设「模块加载即一切就绪」：宿主 API 可能尚未注入、
// 存储可能瞬时读失败、提醒数据可能稍后才落库。一次性排程只要读空一次
// 就会永久停摆，因此启动走显式 init + 快速重试，长期由看门狗兜底。
let schedulerReady = false
let watchdogTimer = null
let lastHolidayCheckAt = 0
const hostReadyAtLoad = hostReady()

function hostReady() {
  const z = window.ztools
  return !!(z && z.dbStorage && typeof z.dbStorage.getItem === 'function')
}

function init() {
  if (schedulerReady) return true
  if (!hostReady()) return false

  schedulerReady = true
  scheduleNext()
  startWatchdog()
  logSchedulerStart()
  // 节假日数据：异步拉取，成功后内部会重算调度，不阻塞启动
  ensureHolidayData(false).catch(() => {})
  return true
}

function logSchedulerStart() {
  const list = readReminders()
  const enabled = list.filter(r => r.enabled).length
  const suffix = scheduledTime
    ? ' · 下次触发 ' + formatNextTime(scheduledTime)
    : storageReadFailed
      ? ' · 存储读取失败，稍后自动重试'
      : ' · 暂无待触发项'
  addLog('[启动] 调度器已就绪 · 提醒 ' + list.length + ' 条（启用 ' + enabled + '）' + suffix, {
    hostReadyAtLoad,
    total: list.length,
    enabled,
    nextTriggerAt: scheduledTime || undefined
  })
}

// 宿主 API 还没注入时快速重试；重试窗口用尽后交给看门狗长期兜底
function requestInit(triesLeft) {
  if (init()) return
  if (triesLeft > 0) {
    setTimeout(() => requestInit(triesLeft - 1), INIT_RETRY_MS)
    return
  }
  startWatchdog()
}

function startWatchdog() {
  if (watchdogTimer) return
  watchdogTimer = setInterval(watchdogTick, WATCHDOG_INTERVAL_MS)
}

function watchdogTick() {
  try {
    if (!schedulerReady) {
      init()
      return
    }
    if (!hostReady()) return

    const now = Date.now()

    // 1. 定时器不在：上次排程读到空数据、触发链被打断、或视图被冻结后丢弃
    if (!schedulerTimer) {
      const list = readReminders()
      // 读失败 ≠ 没有提醒：等下一轮巡检，别把瞬时故障当成「无待触发项」
      if (!storageReadFailed && calcNextTick(list) !== null) {
        scheduleNext()
        if (scheduledTime !== null) {
          addLog('[自愈] 调度器已停摆，重新排程 · 下次触发 ' + formatNextTime(scheduledTime), { nextTriggerAt: scheduledTime })
        }
      }
      checkHolidayData(now)
      return
    }

    // 2. 排程时间已过却还没触发：定时器丢失、睡眠/休眠唤醒、系统时间跳变。
    //    渲染进程单线程，这里补发后再 scheduleNext（内部会 clearTimeout）
    //    就不会和原定时器重复触发
    if (scheduledTime !== null && scheduledTime <= now) {
      const missedBy = now - scheduledTime
      if (missedBy <= MISSED_FIRE_GRACE_MS) {
        addLog('[自愈] 补发错过的触发（迟到 ' + Math.round(missedBy / 1000) + 's）· ' + formatTime(scheduledTime), {
          scheduledTime: formatTime(scheduledTime),
          missedByMs: missedBy
        })
        triggerDue()
      } else {
        addLog('[自愈] 触发已过期 ' + Math.round(missedBy / 60000) + ' 分钟，跳过补发并重新排程', {
          scheduledTime: formatTime(scheduledTime),
          missedByMs: missedBy
        })
      }
      scheduleNext()
      checkHolidayData(now)
      return
    }

    // 3. 数据被外部改动（另一个插件窗口、上一次读取失败后恢复）→ 重新对齐
    const list = readReminders()
    if (storageReadFailed) {
      checkHolidayData(now)
      return
    }
    const next = calcNextTick(list)
    const mismatch = next === null ? scheduledTime !== null : scheduledTime === null || Math.abs(next - scheduledTime) > TRIGGER_MATCH_WINDOW_MS
    if (mismatch) scheduleNext()

    checkHolidayData(now)
  } catch (e) {
    // 巡检自身绝不能把调度带崩
    console.error('[easyremind] watchdog error:', e)
  }
}

// 后台常驻时插件视图不会重建，节假日数据靠这里按小时自检补全（跨年、次年数据公布）
function checkHolidayData(now) {
  if (now - lastHolidayCheckAt < HOLIDAY_RECHECK_MS) return
  lastHolidayCheckAt = now
  if (!holidayNeedFetch(getHolidayCache()).need) return
  ensureHolidayData(false).catch(() => {})
}

// ==================== 批量操作 ====================
// 批量启停：已是目标状态的任务跳过，返回是否发生变化
function applyEnabledByIds(ids, enabled, groupId) {
  const idSet = new Set(ids)
  const reminders = readReminders()
  let changed = false
  for (const r of reminders) {
    if (!idSet.has(r.id) || r.enabled === enabled) continue
    r.enabled = enabled
    changed = true
    if (enabled) {
      const next = getNextTriggerTime(r, Date.now())
      addLog('[启用] ' + r.title + (next ? ' · 下次触发 ' + formatNextTime(next) : ' · 当前不会触发'), {
        id: r.id,
        groupId,
        nextTriggerAt: next || undefined
      })
    } else {
      addLog('[停用] ' + r.title, { id: r.id, groupId })
    }
  }
  if (changed) {
    writeReminders(reminders)
    scheduleNext()
  }
  return changed
}

// groupId 为空表示移出分组；分组不存在时不做任何修改
function applyAssignGroup(ids, groupId) {
  const groups = readGroups()
  const group = groupId ? groups.find(g => g.id === groupId) : null
  if (groupId && !group) return false

  const idSet = new Set(ids)
  const reminders = readReminders()
  let order = maxOrderInBucket(reminders, groupId || '')
  let changed = false
  for (const r of reminders) {
    if (!idSet.has(r.id)) continue
    if (groupId) {
      if (r.groupId === groupId) continue
      r.groupId = groupId
      r.order = ++order
      addLog('[移入组] ' + r.title + ' → ' + group.name, { id: r.id, groupId })
    } else {
      if (!r.groupId) continue
      delete r.groupId
      r.order = ++order
      addLog('[移出组] ' + r.title, { id: r.id })
    }
    changed = true
  }
  if (changed) writeReminders(reminders)
  return changed
}

function applyDeleteByIds(ids) {
  const idSet = new Set(ids)
  const reminders = readReminders()
  const removed = reminders.filter(r => idSet.has(r.id))
  if (!removed.length) return false

  writeReminders(reminders.filter(r => !idSet.has(r.id)))
  for (const r of removed) addLog('[删除] ' + r.title, { id: r.id })
  scheduleNext()
  return true
}

// ==================== 暴露服务 ====================

// 表单提交的规则 → 存储结构：补齐 id/公共字段与各类型缺省值
function normalizeRulesForSave(rules) {
  const list = []
  ;(Array.isArray(rules) ? rules : []).forEach((rule, i) => {
    const normalized = normalizeRuleShape(rule, generateId() + '-' + i, Date.now())
    if (normalized) list.push(normalized)
  })
  return list
}

// 编辑保存时，规则的触发状态（lastTriggered、once 的 firedAt）只由调度器维护：
// 表单打开期间规则可能刚好触发，用表单里的快照写回会丢状态（重启后重复提醒）。
// 调度参数没变就沿用存储里的已消费状态；一次性规则换了时刻则按表单重新武装。
function mergeRuleRuntimeState(rules, prevById) {
  return rules.map(rule => {
    const prev = prevById.get(rule.id)
    if (!prev || prev.type !== rule.type) return rule
    const merged = { ...rule }
    if (prev.lastTriggered) merged.lastTriggered = prev.lastTriggered
    if (rule.type === 'once' && prev.firedAt && prev.triggerAt === rule.triggerAt) {
      merged.firedAt = prev.firedAt
    }
    return merged
  })
}

// 按第一条规则回写旧的单类型字段：仅为回退到 1.4.x 时还能按第一条规则提醒，
// 新版本读取一律以 rules 为准
function mirrorLegacyFields(r) {
  const rule = (r.rules || [])[0]
  if (!rule) return
  r.type = rule.type
  r.dayFilter = rule.type === 'once' ? 'all' : (rule.dayFilter || 'all')
  r.schedules = rule.type === 'interval' ? rule.schedules : []
  r.interval = rule.type === 'interval' ? rule.interval : 60
  r.align = rule.type === 'interval' ? rule.align : 'create'
  r.weekdays = rule.type === 'daily' ? rule.weekdays : []
  r.triggerTime = rule.type === 'daily' ? rule.triggerTime : ''
  r.triggerAt = rule.type === 'once' ? rule.triggerAt : undefined
}

window.services = {
  // 能力标记：渲染层据此判断当前加载的 preload 是否支持「任务 + 多规则」。
  // 未声明时说明 ZTools 还没重启、跑的还是 1.4.x 的旧 preload，表单会拒绝保存并提示重启，
  // 避免按旧结构落库出「规则缺失、永不触发」的任务
  supportsMultiRules: true,

  // ===== 提醒数据 CRUD =====
  getReminders() {
    return readReminders()
  },

  getGroups() {
    return readGroups()
  },

  // 按名称复用已有分组，不存在则新建（表单里直接输入组名）
  addGroup(name) {
    return ensureGroupByName(name)
  },

  addReminder(formData) {
    const reminders = readReminders()
    const bucketKey = formData.groupId || ''
    const rules = normalizeRulesForSave(formData.rules)
    const reminder = {
      id: generateId(),
      title: formData.title,
      content: formData.content || '',
      rules,
      groupId: formData.groupId || undefined,
      order: maxOrderInBucket(reminders, bucketKey) + 1,
      enabled: true,
      lastTriggered: 0,
      lastFiredSlot: 0,
      notify: normalizeNotify(formData.notify),
      createdAt: Date.now()
    }
    mirrorLegacyFields(reminder)
    reminders.push(reminder)
    writeReminders(reminders)
    const next = getNextTriggerTime(reminder, Date.now())
    addLog('[新建] ' + reminder.title + ' · ' + ruleTypeLabel(reminder) + ruleCountSuffix(reminder) + (next ? ' · 下次触发 ' + formatNextTime(next) : ' · 当前不会触发'), {
      id: reminder.id,
      rules: rules.map(rule => rule.type),
      nextTriggerAt: next || undefined
    })
    scheduleNext()
    return reminder
  },

  updateReminder(id, formData) {
    const reminders = readReminders()
    const index = reminders.findIndex(r => r.id === id)
    if (index === -1) return false

    const prevBucket = reminders[index].groupId || ''
    const nextGroupId = formData.groupId || undefined
    const nextBucket = nextGroupId || ''
    // 换了分组就排到新分组最前面；同组内编辑保持原排序
    const order = prevBucket === nextBucket
      ? reminders[index].order
      : maxOrderInBucket(reminders, nextBucket) + 1

    const prevRules = new Map((reminders[index].rules || []).map(rule => [rule.id, rule]))
    reminders[index] = {
      ...reminders[index],
      title: formData.title,
      content: formData.content || '',
      rules: mergeRuleRuntimeState(normalizeRulesForSave(formData.rules), prevRules),
      groupId: nextGroupId,
      order,
      // 改了调度参数，旧的「已触发时刻」不能再挡住重新算出来的同一时刻
      lastFiredSlot: 0,
      // 提醒方式（弹窗配置）：以表单为准整体替换；未配置（系统通知）时为 undefined，序列化时不落键
      notify: normalizeNotify(formData.notify)
    }
    mirrorLegacyFields(reminders[index])
    writeReminders(reminders)
    const next = getNextTriggerTime(reminders[index], Date.now())
    addLog('[修改] ' + reminders[index].title + ' · ' + ruleTypeLabel(reminders[index]) + ruleCountSuffix(reminders[index]) + (next ? ' · 下次触发 ' + formatNextTime(next) : ' · 当前不会触发'), {
      id,
      rules: reminders[index].rules.map(rule => rule.type),
      nextTriggerAt: next || undefined
    })
    scheduleNext()
    return true
  },

  deleteReminder(id) {
    const reminders = readReminders()
    const deleted = reminders.find(r => r.id === id)
    const filtered = reminders.filter(r => r.id !== id)
    if (filtered.length < reminders.length) {
      writeReminders(filtered)
      addLog('[删除] ' + (deleted ? deleted.title : id), { id })
      scheduleNext()
      return true
    }
    return false
  },

  toggleReminder(id) {
    const reminders = readReminders()
    const reminder = reminders.find(r => r.id === id)
    if (!reminder) return false

    reminder.enabled = !reminder.enabled
    writeReminders(reminders)
    if (reminder.enabled) {
      const next = getNextTriggerTime(reminder, Date.now())
      addLog('[启用] ' + reminder.title + (next ? ' · 下次触发 ' + formatNextTime(next) : ' · 当前不会触发'), { id, nextTriggerAt: next || undefined })
    } else {
      addLog('[停用] ' + reminder.title, { id })
    }
    scheduleNext()
    return true
  },

  // 复制提醒：配置与启用状态保持不变，重置触发记录作为一条全新任务
  copyReminder(id) {
    const reminders = readReminders()
    const src = reminders.find(r => r.id === id)
    if (!src) return null

    const copy = JSON.parse(JSON.stringify(src))
    copy.id = generateId()
    copy.title = (src.title + '（副本）').slice(0, 50)
    copy.createdAt = Date.now()
    copy.order = maxOrderInBucket(reminders, src.groupId || '') + 1
    copy.lastTriggered = 0
    copy.lastFiredSlot = 0
    // 规则状态原样保留、只换规则 id：已消费的一次性规则复制出来仍是已消费，
    // 不会因为过去的触发时刻被立即补发
    copy.rules = (copy.rules || []).map(rule => ({ ...rule, id: generateId() }))
    mirrorLegacyFields(copy)
    reminders.push(copy)
    writeReminders(reminders)

    const next = getNextTriggerTime(copy, Date.now())
    addLog('[复制] ' + copy.title + ' · ' + ruleTypeLabel(copy) + ruleCountSuffix(copy) + (next ? ' · 下次触发 ' + formatNextTime(next) : ' · 当前不会触发'), {
      id: copy.id,
      from: src.id,
      rules: copy.rules.map(rule => rule.type),
      nextTriggerAt: next || undefined
    })
    scheduleNext()
    return copy
  },

  // ===== 分组操作 =====
  // 批量启停组内任务
  setGroupEnabled(groupId, enabled) {
    const group = readGroups().find(g => g.id === groupId)
    if (!group) return false
    const ids = readReminders().filter(r => r.groupId === groupId).map(r => r.id)
    applyEnabledByIds(ids, enabled, groupId)
    return true
  },

  // 解散分组：只移除分组本身，组内任务保留为未分组
  dissolveGroup(groupId) {
    const groups = readGroups()
    const group = groups.find(g => g.id === groupId)
    if (!group) return false

    writeGroups(groups.filter(g => g.id !== groupId))
    const reminders = readReminders()
    // 原未分组任务的 order 不与解散出来的任务冲突，解散出来的追加到末尾
    let order = maxOrderInBucket(reminders, '')
    let touched = false
    for (const r of reminders) {
      if (r.groupId !== groupId) continue
      delete r.groupId
      r.order = ++order
      touched = true
    }
    if (touched) writeReminders(reminders)
    addLog('[解散组] ' + group.name)
    return true
  },

  // 删除分组：连同组内任务一起删除
  deleteGroup(groupId) {
    const groups = readGroups()
    const group = groups.find(g => g.id === groupId)
    if (!group) return false

    writeGroups(groups.filter(g => g.id !== groupId))
    addLog('[删除组] ' + group.name)
    applyDeleteByIds(readReminders().filter(r => r.groupId === groupId).map(r => r.id))
    return true
  },

  // ===== 批量任务操作 =====
  assignGroup(ids, groupId) {
    return applyAssignGroup(ids, groupId || '')
  },

  setRemindersEnabled(ids, enabled) {
    applyEnabledByIds(ids, enabled)
    return true
  },

  deleteReminders(ids) {
    return applyDeleteByIds(ids)
  },

  // ===== 排序 =====
  // 分组拖拽排序：ids 为拖拽后的完整顺序
  reorderGroups(ids) {
    const groups = readGroups()
    const orderMap = new Map(ids.map((id, i) => [id, i]))
    let changed = false
    for (const g of groups) {
      const order = orderMap.get(g.id)
      if (order === undefined || g.order === order) continue
      g.order = order
      changed = true
    }
    if (changed) writeGroups(groups)
    return true
  },

  // 任务拖拽排序/换组：items = [{ id, groupId, order }]，只更新传入的任务
  updateReminderOrder(items) {
    if (!Array.isArray(items) || !items.length) return false
    const groups = readGroups()
    const groupName = (gid) => {
      const g = groups.find(x => x.id === gid)
      return g ? g.name : gid
    }
    const itemMap = new Map(items.map(it => [it.id, it]))
    const reminders = readReminders()
    let changed = false
    for (const r of reminders) {
      const it = itemMap.get(r.id)
      if (!it) continue
      if (it.groupId) {
        if (r.groupId !== it.groupId) {
          r.groupId = it.groupId
          addLog('[移入组] ' + r.title + ' → ' + groupName(it.groupId), { id: r.id, groupId: it.groupId })
          changed = true
        }
      } else if (r.groupId) {
        delete r.groupId
        addLog('[移出组] ' + r.title, { id: r.id })
        changed = true
      }
      if (typeof it.order === 'number' && r.order !== it.order) {
        r.order = it.order
        changed = true
      }
    }
    if (changed) writeReminders(reminders)
    return true
  },

  // ===== 调度器控制 =====
  // 渲染层不参与调度，只在进入插件时请求一次重排（睡眠唤醒/长时间后台后立刻对齐）
  refreshScheduler() {
    scheduleNext()
  },

  // 调度状态（供 UI 展示，只读）
  getSchedulerState() {
    return {
      ready: schedulerReady,
      nextTriggerText: scheduledTime ? formatNextTime(scheduledTime) : ''
    }
  },

  // ===== 法定节假日数据 =====
  getHolidayStatus() {
    const cache = readHolidayCache()
    const years = cache && cache.years ? Object.keys(cache.years).map(Number).sort((a, b) => a - b) : []
    return {
      years,
      updatedAt: cache ? cache.updatedAt || 0 : 0,
      refreshing: holidayUpdating
    }
  },

  // 强制重新拉取（resolve 后可调 getHolidayStatus 读取最新状态）
  refreshHolidayData() {
    return ensureHolidayData(true)
  },

  // ===== 日志 =====
  getLogs() {
    return readLogs()
  },

  clearLogs() {
    window.ztools.dbStorage.setItem(LOG_KEY, JSON.stringify([]))
  }
}

// ==================== 启动调度 ====================
// 插件视图一被创建（用户打开插件，或主程序自启时后台预加载）就把内部任务调度起来。
// 宿主 API 未就绪时快速重试，重试窗口用尽后由看门狗长期兜底。
requestInit(INIT_FAST_TRIES)
