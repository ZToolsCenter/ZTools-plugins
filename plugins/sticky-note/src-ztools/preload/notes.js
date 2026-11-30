'use strict'

const { randomUUID } = require('node:crypto')

const PREFIX = 'note-doc-'
const DEFAULT_COLOR = '#c1f3bd'
const DEFAULT_BOUNDS = { winWidth: 310, winHeight: 330, winX: 0, winY: 0 }
const SAMPLES = [
  { text: '### 数据\n- 数据保存在本地，保证安全不泄露\n- 若需要同步，开启ztools账号的数据同步功能即可', background: '#f3f0bd' },
  { text: '### 快速入门\n1. 输入“新便签”，可以快速新建悬浮标签\n2. 支持Markdown\n3. 支持更换背景颜色', background: DEFAULT_COLOR },
  { text: '### 待办列表\n - [ ] 未完成待办\n - [x] 已完成', background: '#bdd7f3' },
  { text: '### 温馨提示\n#### 双击便签进入编辑模式，Ctrl+S保存', background: '#f3cbbd' },
]

function text(value) {
  return typeof value === 'string' ? value : ''
}

function position(value, fallback) {
  return Number.isFinite(value) ? Math.round(value) : fallback
}

function dimension(value, fallback) {
  return Number.isFinite(value) && value >= 50 ? Math.round(value) : fallback
}

function getBounds(value) {
  return {
    winWidth: dimension(value?.winWidth, DEFAULT_BOUNDS.winWidth),
    winHeight: dimension(value?.winHeight, DEFAULT_BOUNDS.winHeight),
    winX: position(value?.winX, DEFAULT_BOUNDS.winX),
    winY: position(value?.winY, DEFAULT_BOUNDS.winY),
  }
}

function appearance(value) {
  return {
    background: typeof value.background === 'string' && /^#[0-9a-f]{6}$/i.test(value.background)
      ? value.background.toLowerCase() : DEFAULT_COLOR,
    backgroundOpacity: Number.isFinite(value.backgroundOpacity)
      ? Math.min(1, Math.max(0, value.backgroundOpacity)) : 1,
    alwaysOnTop: value.alwaysOnTop !== false,
  }
}

function normalize(note) {
  const type = note.type === 'todo' ? 'todo' : 'normal'
  const result = { ...note, ...getBounds(note), ...appearance(note), type, text: text(note.text) }
  if (type === 'todo') {
    result.title = text(note.title)
    result.todoList = Array.isArray(note.todoList) ? note.todoList.filter(item => item && typeof item === 'object').map(item => ({
      id: text(item.id) || randomUUID(),
      text: text(item.text),
      completed: item.completed === true,
    })) : []
  }
  return result
}

function stamp(now) {
  const date = new Date(now)
  const two = value => String(value).padStart(2, '0')
  return date.getFullYear() + '-' + two(date.getMonth() + 1) + '-' + two(date.getDate()) +
    ' ' + two(date.getHours()) + ':' + two(date.getMinutes()) + ':' + two(date.getSeconds())
}

function key(id) {
  if (typeof id !== 'string' || !id || id.length > 160 || /[\u0000-\u001f]/.test(id)) {
    throw new Error('便签 ID 无效')
  }
  return PREFIX + id
}

function createNoteStore(host) {
  const db = host.db.promises ?? host.db
  const prefs = host.dbStorage

  async function list() {
    const docs = await db.allDocs(PREFIX)
    return docs.filter(doc => doc?.data?.id && typeof doc.data.id === 'string')
      .map(doc => normalize(doc.data))
      .sort((left, right) => (Number(left.create) || 0) - (Number(right.create) || 0))
  }

  async function get(id) {
    const doc = await db.get(key(id))
    return doc?.data ? normalize(doc.data) : null
  }

  async function create(input, now = Date.now(), id = 'note-' + randomUUID()) {
    const date = stamp(now)
    const type = input.type === 'todo' ? 'todo' : 'normal'
    const note = normalize({
      id, type, text: type === 'normal' ? input.text : '',
      ...(type === 'todo' ? { title: input.title, todoList: input.todoList } : {}),
      ...appearance(input), ...getBounds(input), createdAt: date, updatedAt: date, create: now, update: now,
    })
    const result = await db.put({ _id: key(id), data: note })
    if (!result?.ok) throw new Error('无法新建便签')
    return note
  }

  async function update(id, patch, updateTimestamp = false) {
    const _id = key(id)
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const doc = await db.get(_id)
      if (!doc?.data) throw new Error('这张便签已被删除')
      const data = normalize(doc.data)
      for (const field of ['text', 'title', 'todoList', 'background', 'backgroundOpacity', 'alwaysOnTop',
        'winWidth', 'winHeight', 'winX', 'winY']) {
        if (Object.hasOwn(patch, field)) data[field] = patch[field]
      }
      if (updateTimestamp) {
        data.update = Date.now()
        data.updatedAt = stamp(data.update)
      }
      const next = normalize(data)
      const result = await db.put({ _id, _rev: doc._rev, data: next })
      if (result?.ok) return next
      if ((await db.get(_id))?._rev === doc._rev) break
    }
    throw new Error('无法保存便签，请重试')
  }

  async function remove(id) {
    const doc = await db.get(key(id))
    if (doc?.data && !(await db.remove(doc))?.ok) throw new Error('无法删除便签，请重试')
  }

  function setPreference(key, value) {
    const result = prefs.setItem(key, value)
    if (result?.error || result?.ok === false) throw new Error('无法保存便签设置')
  }

  async function initialize() {
    if (prefs.getItem('isFirstLaunch') == null) {
      const existing = await list()
      const examples = new Set(existing.filter(note => note.id.startsWith('sticky-example-')).map(note => note.id))
      if (existing.length === examples.size) {
        const now = Date.now()
        for (const [index, sample] of SAMPLES.entries()) {
          const id = 'sticky-example-' + index
          if (!examples.has(id)) await create(sample, now + index, id)
        }
        setPreference('needDriver', true)
      }
      setPreference('isFirstLaunch', true)
    }
    const count = Number(prefs.getItem('launchCount')) || 0
    setPreference('launchCount', count + 1)
    return count === 3
  }

  function takeGuide() {
    if (prefs.getItem('needDriver') !== true) return false
    setPreference('needDriver', false)
    return true
  }

  return { list, get, create, update, remove, initialize, takeGuide }
}

module.exports = { createNoteStore, getBounds }
