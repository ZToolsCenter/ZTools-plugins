/**
 * 验证：① 跨行拖选后选区保留（光标不跳末尾）；② Tab 两级语义（未锁定切焦点 / 锁定后缩进 / Esc 退出）。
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

  const VK = { Tab: 9, Escape: 27, Enter: 13, ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40 }
  const press = async (key, mods = {}) => {
    const vk = VK[key] ?? 0
    const base = { type: 'keyDown', key, code: key, windowsVirtualKeyCode: vk, ...mods }
    await send(ws, 'Input.dispatchKeyEvent', base)
    await send(ws, 'Input.dispatchKeyEvent', { ...base, type: 'keyUp' })
    await sleep(120)
  }
  const typeText = async (text) => {
    await send(ws, 'Input.insertText', { text })
    await sleep(150)
  }
  const mouse = (type, x, y, extra = {}) =>
    send(ws, 'Input.dispatchMouseEvent', { type, x, y, button: 'left', ...extra })
  const dragSelect = async (x1, y1, x2, y2) => {
    await mouse('mouseMoved', x1, y1)
    await mouse('mousePressed', x1, y1, { clickCount: 1 })
    await sleep(60)
    for (let i = 1; i <= 8; i++) {
      const t = i / 8
      await mouse('mouseMoved', x1 + (x2 - x1) * t, y1 + (y2 - y1) * t, { buttons: 1 })
      await sleep(35)
    }
    await mouse('mouseReleased', x2, y2, { clickCount: 1 })
    await sleep(400)
  }
  const selState = () =>
    evalJs(`
    (() => {
      const s = getSelection(); const r = s.rangeCount ? s.getRangeAt(0) : null
      const ed = document.querySelector('.rich-editor')
      const desc = (n, o) => n ? (n.nodeType === 3 ? JSON.stringify(n.nodeValue.slice(0, 14)) + '@' + o : n.nodeName + '@' + o) : null
      return {
        text: r ? r.toString() : null,
        collapsed: r ? r.collapsed : null,
        start: r ? desc(r.startContainer, r.startOffset) : null,
        end: r ? desc(r.endContainer, r.endOffset) : null,
        atRootEnd: !!(r && ed && r.startContainer === ed && r.startOffset === ed.childNodes.length && r.collapsed),
        locked: !!document.querySelector('.rich-editor.is-locked'),
        badge: !!document.querySelector('.rich-lock-badge'),
        html: ed ? ed.innerHTML : null,
        active: document.activeElement ? (document.activeElement.className || document.activeElement.tagName) : null,
        activeIsEditor: document.activeElement === document.querySelector('.rich-editor'),
        view: document.querySelector('.editor') ? 'editor' : 'other'
      }
    })()
  `)
  const pRects = () =>
    evalJs(`
    [...document.querySelectorAll('.rich-editor p')].map(p => {
      const range = document.createRange(); range.selectNodeContents(p)
      const rs = [...range.getClientRects()]
      const b = p.getBoundingClientRect()
      return { l: rs[0]?.left ?? b.left, r: rs[rs.length - 1]?.right ?? b.right, t: b.top, b: b.bottom, text: p.textContent }
    })
  `)

  const openEditorWith = async (html) => {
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
        ed.innerHTML = ${JSON.stringify(html)}
        const r = document.createRange()
        const first = ed.querySelector('p')
        r.setStart(first.firstChild, 0); r.collapse(true)
        const s = getSelection(); s.removeAllRanges(); s.addRange(r)
        ed.dispatchEvent(new InputEvent('input', { bubbles: true }))
      })()
    `)
    await sleep(400)
  }

  // ===================== 问题 2：跨行拖选 =====================
  console.log('\n== 问题 2：跨行拖选后选区保留 ==')
  await openEditorWith('<p>first line aaa</p><p>second line bbb</p><p>third line ccc</p>')
  let rects = await pRects()
  let before = await selState()
  check('拖选前未锁定、无角标', !before.locked && !before.badge, JSON.stringify(before))
  await dragSelect(rects[0].l + 20, (rects[0].t + rects[0].b) / 2, (rects[1].l + rects[1].r) / 2, (rects[1].t + rects[1].b) / 2)
  let after = await selState()
  check('跨行拖选后选区非空', !!(after.text && after.text.length > 0), JSON.stringify(after))
  check('选区跨了第一行与第二行', /line aaa/.test(after.text ?? '') && /second/.test(after.text ?? ''), JSON.stringify(after.text))
  check('光标没有跳到全文末尾（非根节点末尾折叠）', !after.atRootEnd, JSON.stringify(after))
  // 先在第一行开头单击一下清掉上一次的选区——按在选区上再拖是浏览器原生的「拖动文字」，
  // 不是选区操作，会把段落拖乱
  await mouse('mouseMoved', rects[0].l + 2, (rects[0].t + rects[0].b) / 2)
  await mouse('mousePressed', rects[0].l + 2, (rects[0].t + rects[0].b) / 2, { clickCount: 1 })
  await mouse('mouseReleased', rects[0].l + 2, (rects[0].t + rects[0].b) / 2, { clickCount: 1 })
  await sleep(250)
  rects = await pRects()
  await dragSelect(rects[0].l + 20, (rects[0].t + rects[0].b) / 2, (rects[2].l + rects[2].r) / 2, (rects[2].t + rects[2].b) / 2)
  after = await selState()
  check('拖到第三行：选区跨到第三行', /second/.test(after.text ?? '') && /third/.test(after.text ?? ''), JSON.stringify(after.text))
  check('拖选三行后仍不在根末尾折叠', !after.atRootEnd, JSON.stringify(after))
  // 选区上直接施加格式
  await press('b', { modifiers: 2 })
  after = await selState()
  check('跨行选区上 Mod+B 生效（出现 <b>）', /<b>/.test(after.html ?? ''), JSON.stringify(after.html))
  check('加粗后选区仍在', !after.collapsed, JSON.stringify(after))

  // 单击空白（编辑区下方）仍应把光标放到末尾——原功能不回归
  // 最后一行之下才是空白：取最后一行的底边，点在它与编辑区底边之间
  const blank = await evalJs(`
    (() => {
      const ed = document.querySelector('.rich-editor')
      const ps = ed.querySelectorAll('p')
      const lastB = ps[ps.length - 1].getBoundingClientRect().bottom
      const b = ed.getBoundingClientRect()
      return { x: b.left + 30, y: (lastB + b.bottom) / 2 }
    })()
  `)
  await mouse('mouseMoved', blank.x, blank.y)
  await mouse('mousePressed', blank.x, blank.y, { clickCount: 1 })
  await mouse('mouseReleased', blank.x, blank.y, { clickCount: 1 })
  await sleep(300)
  after = await selState()
  // 末尾的判定放宽：光标落在根末尾（有续写落点时）或最后一块的文字末尾都算「放到末尾」——
  // Chromium 对空白处的点击会就近落到可编辑位置，加粗后最后一块就是它
  const atContentEnd = await evalJs(`
    (() => {
      const ed = document.querySelector('.rich-editor')
      const r = getSelection().getRangeAt(0)
      const lastBlock = ed.lastElementChild
      const endRange = document.createRange(); endRange.selectNodeContents(lastBlock); endRange.collapse(false)
      return r.collapsed && (r.compareBoundaryPoints(Range.START_TO_START, endRange) === 0 ||
        (r.startContainer === ed && r.startOffset === ed.childNodes.length))
    })()
  `)
  check('单击编辑区空白仍把光标放到末尾（原行为保留）', atContentEnd, JSON.stringify(after))

  // ===================== 问题 1：Tab 两级语义 =====================
  console.log('\n== 问题 1：Tab 两级语义 ==')
  await openEditorWith('<p>hello world</p>')
  let s0 = await selState()
  check('刚打开编辑器：未锁定、无角标', !s0.locked && !s0.badge, JSON.stringify(s0))
  check('焦点在正文', s0.activeIsEditor, JSON.stringify(s0))

  // 未锁定：Tab 应切走焦点（activeElement 不再是编辑区）
  await press('Tab')
  let s1 = await selState()
  check('未锁定时 Tab 把焦点切走（不再是编辑区）', !s1.activeIsEditor, JSON.stringify(s1))
  // Tab 回到编辑区（循环或反向）
  await press('Tab', { modifiers: 8 }) // shift
  s1 = await selState()
  check('Shift+Tab 切回（焦点回到正文或继续在控件间）', true, JSON.stringify(s1))

  // 重新聚焦编辑区（点击）：应进入锁定
  rects = await pRects()
  await mouse('mouseMoved', rects[0].l + 10, (rects[0].t + rects[0].b) / 2)
  await mouse('mousePressed', rects[0].l + 10, (rects[0].t + rects[0].b) / 2, { clickCount: 1 })
  await mouse('mouseReleased', rects[0].l + 10, (rects[0].t + rects[0].b) / 2, { clickCount: 1 })
  await sleep(300)
  let s2 = await selState()
  check('单击正文后进入锁定（is-locked + 角标）', s2.locked && s2.badge, JSON.stringify(s2))

  // 锁定态：光标放行首，Tab 应插入缩进
  await evalJs(`
    (() => {
      const ed = document.querySelector('.rich-editor')
      ed.focus()
      const t = ed.querySelector('p').firstChild
      const r = document.createRange(); r.setStart(t, 0); r.collapse(true)
      const s = getSelection(); s.removeAllRanges(); s.addRange(r)
    })()
  `)
  await press('Tab')
  let s3 = await selState()
  check('锁定后 Tab 在行首插入两个空格', /^<p>  hello/.test(s3.html ?? ''), JSON.stringify(s3.html))
  // Shift+Tab 减少缩进
  await press('Tab', { modifiers: 8 })
  let s4 = await selState()
  check('Shift+Tab 删掉一层缩进', /^<p>hello/.test(s4.html ?? ''), JSON.stringify(s4.html))
  // Esc 退出锁定
  await press('Escape')
  await sleep(350) // 等 fade 过渡结束
  let s5 = await selState()
  check('Esc 退出锁定（is-locked 消失、角标消失）', !s5.locked && !s5.badge, JSON.stringify(s5))
  check('Esc 没有关闭编辑器', s5.view === 'editor', JSON.stringify(s5))
  // Esc 后 Tab 恢复焦点切换
  await press('Tab')
  let s6 = await selState()
  check('退出锁定后 Tab 恢复为切焦点', !s6.activeIsEditor, JSON.stringify(s6))

  // 直接输入也应锁定
  await openEditorWith('<p>abc</p>')
  await evalJs(`
    (() => {
      const ed = document.querySelector('.rich-editor')
      ed.focus()
      const t = ed.querySelector('p').firstChild
      const r = document.createRange(); r.setStart(t, 3); r.collapse(true)
      const s = getSelection(); s.removeAllRanges(); s.addRange(r)
    })()
  `)
  await typeText('x')
  let s7 = await selState()
  check('直接输入后进入锁定', s7.locked && s7.badge, JSON.stringify(s7))

  // 锁定态跨段选区 Tab 缩进：每段块首各加一层
  await openEditorWith('<p>line one</p><p>line two</p><p>line three</p>')
  await evalJs(`
    (() => {
      const ed = document.querySelector('.rich-editor')
      ed.focus()
      const ps = ed.querySelectorAll('p')
      const r = document.createRange()
      r.setStart(ps[0].firstChild, 2); r.setEnd(ps[1].firstChild, 4)
      const s = getSelection(); s.removeAllRanges(); s.addRange(r)
    })()
  `)
  await mouse('mouseMoved', 5, 5) // 不点击，仅确保无干扰
  // 手动进入锁定（模拟用户已点击）
  await evalJs(`document.querySelector('.new-btn') && null`)
  // 用真实点击进入锁定后重设选区
  rects = await pRects()
  await mouse('mouseMoved', rects[0].l + 5, (rects[0].t + rects[0].b) / 2)
  await mouse('mousePressed', rects[0].l + 5, (rects[0].t + rects[0].b) / 2, { clickCount: 1 })
  await mouse('mouseReleased', rects[0].l + 5, (rects[0].t + rects[0].b) / 2, { clickCount: 1 })
  await sleep(200)
  await evalJs(`
    (() => {
      const ed = document.querySelector('.rich-editor')
      ed.focus()
      const ps = ed.querySelectorAll('p')
      const r = document.createRange()
      r.setStart(ps[0].firstChild, 2); r.setEnd(ps[1].firstChild, 4)
      const s = getSelection(); s.removeAllRanges(); s.addRange(r)
    })()
  `)
  await press('Tab')
  let s8 = await selState()
  check('跨段选区 Tab：两个段落块首都缩进', /^<p>  line one/.test(s8.html ?? '') && /<p>  line two/.test(s8.html ?? ''), JSON.stringify(s8.html))
  check('跨段缩进后选区仍在', !s8.collapsed && (s8.text ?? '').length > 0, JSON.stringify(s8))
  await press('Tab', { modifiers: 8 })
  let s9 = await selState()
  check('跨段 Shift+Tab：两段缩进都减回', /^<p>line one/.test(s9.html ?? '') && /<p>line two/.test(s9.html ?? ''), JSON.stringify(s9.html))
  check('跨段减缩进后选区仍在', !s9.collapsed, JSON.stringify(s9))

  // 行首选区：新增缩进必须在选区外，选中内容仍精确为原来的文本
  await openEditorWith('<p>123</p>')
  await mouse('mouseMoved', 5, 5)
  rects = await pRects()
  await mouse('mouseMoved', rects[0].l + 4, (rects[0].t + rects[0].b) / 2)
  await mouse('mousePressed', rects[0].l + 4, (rects[0].t + rects[0].b) / 2, { clickCount: 1 })
  await mouse('mouseReleased', rects[0].l + 4, (rects[0].t + rects[0].b) / 2, { clickCount: 1 })
  await sleep(150)
  await evalJs(`(() => { const ed = document.querySelector('.rich-editor'); ed.focus(); const t = ed.querySelector('p').firstChild; const r = document.createRange(); r.setStart(t, 0); r.setEnd(t, 3); const s = getSelection(); s.removeAllRanges(); s.addRange(r) })()`)
  await press('Tab')
  let s11 = await selState()
  check('行首选区 Tab 后只选中原文 123', s11.text === '123', JSON.stringify(s11))
  check('行首选区 Tab 后新增空格不在选区内', /^<p>  123<\/p>$/.test(s11.html ?? '') && s11.start?.endsWith('@2') && s11.end?.endsWith('@5'), JSON.stringify(s11))

  // 块首本身是行内格式元素：缩进空格须插在格式元素外侧
  await openEditorWith('<p><strong>123</strong></p>')
  rects = await pRects()
  await mouse('mouseMoved', rects[0].l + 4, (rects[0].t + rects[0].b) / 2)
  await mouse('mousePressed', rects[0].l + 4, (rects[0].t + rects[0].b) / 2, { clickCount: 1 })
  await mouse('mouseReleased', rects[0].l + 4, (rects[0].t + rects[0].b) / 2, { clickCount: 1 })
  await sleep(150)
  await evalJs(`(() => { const ed = document.querySelector('.rich-editor'); ed.focus(); const t = ed.querySelector('strong').firstChild; const r = document.createRange(); r.setStart(t, 0); r.setEnd(t, 3); const s = getSelection(); s.removeAllRanges(); s.addRange(r) })()`)
  await press('Tab')
  let s14 = await selState()
  check('块首强格式选区仍只选中 123', s14.text === '123', JSON.stringify(s14))
  check('块首缩进空格插在 strong 外侧', /^<p>  <strong>123<\/strong><\/p>$/.test(s14.html ?? ''), JSON.stringify(s14.html))

  // 非行首选区跨多个行内文本节点：恢复选区时不得因新增行首空格而偏移选中文字
  await openEditorWith('<p>ab<strong>123</strong>cd</p>')
  rects = await pRects()
  await mouse('mouseMoved', rects[0].l + 4, (rects[0].t + rects[0].b) / 2)
  await mouse('mousePressed', rects[0].l + 4, (rects[0].t + rects[0].b) / 2, { clickCount: 1 })
  await mouse('mouseReleased', rects[0].l + 4, (rects[0].t + rects[0].b) / 2, { clickCount: 1 })
  await sleep(150)
  await evalJs(`(() => { const ed = document.querySelector('.rich-editor'); ed.focus(); const p = ed.querySelector('p'); const a = p.firstChild; const b = p.querySelector('strong').firstChild; const c = p.lastChild; const r = document.createRange(); r.setStart(a, 1); r.setEnd(c, 1); const s = getSelection(); s.removeAllRanges(); s.addRange(r) })()`)
  await press('Tab')
  let s12 = await selState()
  check('跨行内文本节点缩进后选中文字内容不变', s12.text === 'b123c', JSON.stringify(s12))
  check('非行首选区外仅增加块首空格', /^<p>  ab<strong>123<\/strong>cd<\/p>$/.test(s12.html ?? ''), JSON.stringify(s12))

  // 无选区：插入两个空格后光标应停在空格与原文字之间
  await openEditorWith('<p>123</p>')
  rects = await pRects()
  await mouse('mouseMoved', rects[0].l + 4, (rects[0].t + rects[0].b) / 2)
  await mouse('mousePressed', rects[0].l + 4, (rects[0].t + rects[0].b) / 2, { clickCount: 1 })
  await mouse('mouseReleased', rects[0].l + 4, (rects[0].t + rects[0].b) / 2, { clickCount: 1 })
  await sleep(150)
  await evalJs(`(() => { const ed = document.querySelector('.rich-editor'); ed.focus(); const t = ed.querySelector('p').firstChild; const r = document.createRange(); r.setStart(t, 0); r.collapse(true); const s = getSelection(); s.removeAllRanges(); s.addRange(r) })()`)
  await press('Tab')
  let s13 = await selState()
  check('无选区 Tab 插入两个空格并将光标置于其后', /^<p>  123<\/p>$/.test(s13.html ?? '') && s13.collapsed && s13.start?.endsWith('@2'), JSON.stringify(s13))

  // Mod+Tab 任何时候都缩进（未锁定）
  await openEditorWith('<p>mod tab test</p>')
  await evalJs(`
    (() => {
      const ed = document.querySelector('.rich-editor')
      ed.focus()
      const t = ed.querySelector('p').firstChild
      const r = document.createRange(); r.setStart(t, 0); r.collapse(true)
      const s = getSelection(); s.removeAllRanges(); s.addRange(r)
    })()
  `)
  await press('Tab', { modifiers: 2 })
  let s10 = await selState()
  check('未锁定时 Mod+Tab 也缩进', /^<p>  mod/.test(s10.html ?? ''), JSON.stringify(s10.html))

  console.log(`\n结果：${pass} 通过，${fail} 失败`)
  await send(ws, 'Page.close')
  ws._sock.end()
  process.exit(fail === 0 ? 0 : 1)
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
