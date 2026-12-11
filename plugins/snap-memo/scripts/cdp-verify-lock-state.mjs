/**
 * 验证：锁定输入态的进入 / 退出边界。
 *  - 进入：单击正文、直接输入、中文输入法组合、粘贴、拖入
 *  - 退出：Esc、点击编辑器组件外部（标题输入框 / 取消按钮 / 保存按钮）、键盘把焦点切走
 *  - 保持：点工具栏按钮（不夺焦点）、打开链接弹层时焦点短暂进弹层
 */
import net from 'node:net'
import { EventEmitter } from 'node:events'
const CDP_HTTP = 'http://127.0.0.1:9339'

class MiniWS extends EventEmitter {
  constructor(url) {
    super()
    this._buf = null
    const key = Buffer.from(Math.random().toString()).toString('base64')
    const { port, hostname, pathname } = new URL(url)
    this._sock = net.connect(Number(port), hostname)
    this._sock.on('connect', () => {
      this._sock.write(
        `GET ${pathname} HTTP/1.1\r\nHost: ${hostname}:${port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\n\r\n`
      )
    })
    this._sock.on('data', (d) => this._onData(d))
    this._sock.on('error', (e) => this.emit('error', e))
  }
  _onData(d) {
    this._buf = this._buf ? Buffer.concat([this._buf, d]) : d
    if (!this._opened) {
      const idx = this._buf.indexOf('\r\n\r\n')
      if (idx < 0) return
      this._opened = true
      this._buf = this._buf.subarray(idx + 4)
      queueMicrotask(() => this.emit('open'))
    }
    for (;;) {
      const buf = this._buf
      if (buf.length < 2) return
      const len0 = buf[1] & 0x7f
      let offset = 2
      let len = len0
      if (len0 === 126) {
        if (buf.length < 4) return
        len = buf.readUInt16BE(2)
        offset = 4
      } else if (len0 === 127) {
        if (buf.length < 10) return
        len = Number(buf.readBigUInt64BE(2))
        offset = 10
      }
      if (buf.length < offset + len) return
      const payload = buf.subarray(offset, offset + len).toString('utf8')
      this._buf = buf.subarray(offset + len)
      if ((buf[0] & 0x0f) === 0x1) this.emit('message', payload)
      else if ((buf[0] & 0x0f) === 0x8) {
        this._sock.end()
        this.emit('close')
      }
    }
  }
  send(text) {
    const payload = Buffer.from(text, 'utf8')
    const mask = Buffer.from([1, 2, 3, 4])
    const masked = Buffer.from(payload.map((b, i) => b ^ mask[i % 4]))
    let header
    if (payload.length < 126) header = Buffer.from([0x81, 0x80 | payload.length])
    else {
      header = Buffer.alloc(4)
      header[0] = 0x81
      header[1] = 0x80 | 126
      header.writeUInt16BE(payload.length, 2)
    }
    this._sock.write(Buffer.concat([header, mask, masked]))
  }
  off(ev, fn) {
    return this.removeListener(ev, fn)
  }
}

let id = 0
const send = (ws, method, params = {}) =>
  new Promise((resolve, reject) => {
    const myId = ++id
    const onMsg = (raw) => {
      const data = JSON.parse(raw.toString())
      if (data.id === myId) {
        ws.off('message', onMsg)
        if (data.error) reject(new Error(JSON.stringify(data.error)))
        else resolve(data.result)
      }
    }
    ws.on('message', onMsg)
    ws.send(JSON.stringify({ id: myId, method, params }))
  })

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
let pass = 0
let fail = 0
const check = (name, cond, detail = '') => {
  if (cond) {
    pass++
    console.log(`  PASS  ${name}`)
  } else {
    fail++
    console.log(`  FAIL  ${name}  ${detail}`)
  }
}

async function main() {
  const res = await fetch(`${CDP_HTTP}/json/new?about:blank`, { method: 'PUT' })
  const tab = await res.json()
  const ws = new MiniWS(tab.webSocketDebuggerUrl)
  await new Promise((r) => ws.on('open', r))
  const evalJs = async (expr) => {
    const r = await send(ws, 'Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || 'eval error')
    return r.result.value
  }
  await send(ws, 'Page.enable')
  await send(ws, 'Runtime.enable')

  const VK = { Tab: 9, Escape: 27 }
  const press = async (key, mods = {}) => {
    const base = { type: 'keyDown', key, code: key, windowsVirtualKeyCode: VK[key] ?? 0, ...mods }
    await send(ws, 'Input.dispatchKeyEvent', base)
    await send(ws, 'Input.dispatchKeyEvent', { ...base, type: 'keyUp' })
    await sleep(150)
  }
  const typeText = async (text) => {
    await send(ws, 'Input.insertText', { text })
    await sleep(200)
  }
  const mouse = (type, x, y, extra = {}) =>
    send(ws, 'Input.dispatchMouseEvent', { type, x, y, button: 'left', ...extra })
  const clickAt = async (x, y) => {
    await mouse('mouseMoved', x, y)
    await mouse('mousePressed', x, y, { clickCount: 1 })
    await mouse('mouseReleased', x, y, { clickCount: 1 })
    await sleep(350)
  }
  /** 取一个元素中心点（按选择器）。 */
  const center = (sel) =>
    evalJs(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return null; const b = el.getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 } })()`)
  const state = () =>
    evalJs(`
    (() => ({
      locked: !!document.querySelector('.rich-editor.is-locked'),
      badge: !!document.querySelector('.rich-lock-badge'),
      active: document.activeElement ? (document.activeElement.className || document.activeElement.tagName).toString().slice(0, 30) : null,
      view: document.querySelector('.editor') ? 'editor' : 'other',
      html: document.querySelector('.rich-editor')?.innerHTML ?? null
    }))()
  `)

  const openEditor = async () => {
    await evalJs(`location.href = 'http://localhost:5183/'`)
    await sleep(1800)
    await evalJs(`[...document.querySelectorAll('.tour-card button')].find(b => /跳过/.test(b.textContent))?.click()`)
    await sleep(400)
    await evalJs(`document.querySelector('.new-btn')?.click()`)
    await sleep(1200)
    await evalJs(`
      (() => {
        const ed = document.querySelector('.rich-editor')
        ed.focus()
        ed.innerHTML = '<p>hello world</p>'
        const r = document.createRange()
        r.setStart(ed.querySelector('p').firstChild, 5); r.collapse(true)
        const s = getSelection(); s.removeAllRanges(); s.addRange(r)
      })()
    `)
    await sleep(300)
  }

  // ---------- 基线 ----------
  console.log('\n== 基线 ==')
  await openEditor()
  let s = await state()
  check('打开编辑器自动聚焦：焦点在正文且未锁定', !s.locked && !s.badge && /rich-editor/.test(s.active ?? ''), JSON.stringify(s))

  // ---------- 进入：单击 ----------
  console.log('\n== 进入：单击正文 ==')
  let c = await center('.rich-editor p')
  await clickAt(c.x, c.y)
  s = await state()
  check('单击正文 → 锁定', s.locked && s.badge, JSON.stringify(s))

  // ---------- 退出：Esc ----------
  console.log('\n== 退出：Esc ==')
  await press('Escape')
  await sleep(350)
  s = await state()
  check('Esc → 退出锁定、角标消失', !s.locked && !s.badge, JSON.stringify(s))
  check('Esc 不关闭编辑器', s.view === 'editor', JSON.stringify(s))

  // ---------- 进入：直接输入 ----------
  console.log('\n== 进入：直接输入 ==')
  await evalJs(`document.querySelector('.rich-editor').focus()`)
  await typeText('X')
  s = await state()
  check('直接输入 → 锁定', s.locked && s.badge, JSON.stringify(s))

  // ---------- 退出：点击标题徽片（编辑器组件外部） ----------
  console.log('\n== 退出：点击外部 ==')
  c = await center('.title-display')
  await clickAt(c.x, c.y)
  await sleep(200)
  s = await state()
  check('点击标题徽片 → 退出锁定（焦点到了标题输入框）', !s.locked && !s.badge, JSON.stringify(s))
  // 标题进入编辑态后按 Esc 还原，回到正文
  await press('Escape')
  await sleep(250)

  // 重新锁定后点取消按钮上方的空白（编辑器组件之外、不触发关闭）
  await evalJs(`document.querySelector('.rich-editor').focus()`)
  await typeText('Y')
  c = await center('.editor-head .mode-badge')
  await clickAt(c.x, c.y)
  await sleep(200)
  s = await state()
  check('点击顶栏「新建」徽标 → 退出锁定', !s.locked && !s.badge, JSON.stringify(s))

  // ---------- 保持：点工具栏按钮 ----------
  console.log('\n== 保持：点工具栏按钮 ==')
  await evalJs(`document.querySelector('.rich-editor').focus()`)
  await typeText('Z')
  c = await center('.rich-bar button:nth-of-type(1)') // 段落样式
  await clickAt(c.x, c.y)
  await sleep(300)
  s = await state()
  check('点工具栏按钮 → 仍锁定（工具栏不算外部）', s.locked && s.badge, JSON.stringify(s))
  // 关掉弹出来的段落样式弹层
  await press('Escape')
  await sleep(300)

  // ---------- 保持：打开链接弹层（焦点进弹层输入框） ----------
  console.log('\n== 保持：链接弹层 ==')
  c = await center('.rich-bar button[title*="链接"]')
  if (c) {
    await clickAt(c.x, c.y)
    await sleep(400)
    s = await state()
    const hasPop = await evalJs(`!!document.querySelector('.rich-pop')`)
    check('链接弹层已打开', hasPop, JSON.stringify(s))
    check('弹层打开期间仍锁定（焦点短暂进弹层不算离开）', s.locked && s.badge, JSON.stringify(s))
    // 在弹层输入框里输入网址，焦点在弹层里
    const focusedPopInput = await evalJs(`!!document.activeElement?.closest('.rich-pop')`)
    if (focusedPopInput) {
      await typeText('https://example.com')
      s = await state()
      check('弹层输入框里输入后仍锁定', s.locked, JSON.stringify(s))
    }
    await press('Escape')
    await sleep(350)
    s = await state()
    check('关掉弹层后焦点回正文、锁定保持', s.locked && /rich-editor/.test(s.active ?? ''), JSON.stringify(s))
  } else {
    console.log('  SKIP  找不到链接按钮')
  }

  // ---------- 退出：键盘把焦点切走（Shift+Tab 从正文往前切） ----------
  console.log('\n== 退出：键盘切走焦点 ==')
  // 先退出锁定再进入，保证状态干净
  await press('Escape')
  await sleep(200)
  c = await center('.rich-editor p')
  await clickAt(c.x, c.y)
  s = await state()
  check('重新单击进入锁定', s.locked, JSON.stringify(s))
  // 未锁定时 Tab 会切走；锁定时 Tab 是缩进。要测「键盘切走」，先把焦点交给别的控件：
  // 用 Shift+Tab 不行（锁定时是减缩进），改用点击工具栏后再 Tab（工具栏按钮 preventDefault 不夺焦点）
  // → 直接验证 blur 路径：程序化把焦点移到保存按钮
  await evalJs(`document.querySelector('.toggle-row .sm-btn.primary')?.focus()`)
  await sleep(250)
  s = await state()
  check('焦点被切到保存按钮 → 退出锁定', !s.locked && !s.badge, JSON.stringify(s))
  check('此时焦点确实在保存按钮上', /primary|sm-btn/.test(s.active ?? ''), JSON.stringify(s))

  // ---------- 进入：中文输入法组合 ----------
  console.log('\n== 进入：中文输入法组合 ==')
  await evalJs(`document.querySelector('.rich-editor').focus()`)
  // 合成 compositionstart（CDP 的 Input.imeSetComposition 可以走真实 IME 管线）
  await send(ws, 'Input.imeSetComposition', { text: 'ni', selectionStart: 2, selectionEnd: 2 })
  await sleep(300)
  s = await state()
  check('IME 组合输入 → 锁定', s.locked && s.badge, JSON.stringify(s))
  await send(ws, 'Input.insertText', { text: '你' })
  await sleep(250)

  // ---------- 进入：粘贴 ----------
  console.log('\n== 进入：粘贴 ==')
  await openEditor()
  await evalJs(`document.querySelector('.rich-editor').focus()`)
  // 程序化派发 paste 事件（带 clipboardData），走 onPaste 处理器
  await evalJs(`
    (() => {
      const ed = document.querySelector('.rich-editor')
      const dt = new DataTransfer()
      dt.setData('text/plain', 'pasted text')
      ed.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }))
    })()
  `)
  await sleep(350)
  s = await state()
  check('粘贴 → 锁定', s.locked && s.badge, JSON.stringify(s))
  check('粘贴内容已进入正文', /pasted text/.test(s.html ?? ''), JSON.stringify(s.html))

  // ---------- 进入：拖入 ----------
  console.log('\n== 进入：拖入 ==')
  await openEditor()
  await evalJs(`document.querySelector('.rich-editor').focus()`)
  await evalJs(`
    (() => {
      const ed = document.querySelector('.rich-editor')
      const dt = new DataTransfer()
      dt.setData('text/plain', 'dropped text')
      const b = ed.getBoundingClientRect()
      ed.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true, clientX: b.left + 20, clientY: b.top + 20 }))
    })()
  `)
  await sleep(350)
  s = await state()
  check('拖入 → 锁定', s.locked && s.badge, JSON.stringify(s))

  console.log(`\n结果：${pass} 通过，${fail} 失败`)
  await send(ws, 'Page.close')
  ws._sock.end()
  process.exit(fail === 0 ? 0 : 1)
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
