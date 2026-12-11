/**
 * CDP 直接驱动 headless Chromium 验证 RichEditor 的敏感标记 / 行内代码区块光标行为。
 * 不依赖 playwright npm 包：手写最小 WebSocket 客户端 + CDP JSON 协议。
 */
import net from 'node:net'
import { EventEmitter } from 'node:events'
const CDP_HTTP = 'http://127.0.0.1:9339'

/** 极简 WebSocket 客户端（RFC6455，文本帧；仅够 CDP 用）：Node 没有内置 ws，这里手写。 */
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
    // 跳过 HTTP 升级响应头
    if (!this._opened) {
      const idx = this._buf.indexOf('\r\n\r\n')
      if (idx < 0) return
      this._opened = true
      this._buf = this._buf.subarray(idx + 4)
      queueMicrotask(() => this.emit('open'))
    }
    // 解析帧（文本帧 opcode 0x1）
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
    else if (payload.length < 65536) {
      header = Buffer.alloc(4)
      header[0] = 0x81
      header[1] = 0x80 | 126
      header.writeUInt16BE(payload.length, 2)
    } else {
      header = Buffer.alloc(10)
      header[0] = 0x81
      header[1] = 0x80 | 127
      header.writeBigUInt64BE(BigInt(payload.length), 2)
    }
    this._sock.write(Buffer.concat([header, mask, masked]))
  }

  off(ev, fn) {
    return this.removeListener(ev, fn)
  }
}

async function send(ws, id, method, params = {}) {
  return new Promise((resolve, reject) => {
    const onMsg = (raw) => {
      const data = JSON.parse(raw.toString())
      if (data.id === id) {
        ws.off('message', onMsg)
        if (data.error) reject(new Error(JSON.stringify(data.error)))
        else resolve(data.result)
      }
    }
    ws.on('message', onMsg)
    ws.send(JSON.stringify({ id, method, params }))
  })
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function main() {
  // 新开一个 tab
  const res = await fetch(`${CDP_HTTP}/json/new?about:blank`, { method: 'PUT' })
  const tab = await res.json()
  const ws = new MiniWS(tab.webSocketDebuggerUrl)
  await new Promise((r) => ws.on('open', r))
  let id = 0
  const evalJs = async (expr) => {
    id++
    const r = await send(ws, id, 'Runtime.evaluate', {
      expression: expr,
      returnByValue: true,
      awaitPromise: true
    })
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || 'eval error')
    return r.result.value
  }

  await send(ws, ++id, 'Page.enable')
  await send(ws, ++id, 'Runtime.enable')

  /** 截图辅助（Z 场景用）：命名不与顶层 send(ws,...) 冲突。 */
  const sendRaw = (method, params = {}) => new Promise((resolve, reject) => {
    const onMsg = (raw) => {
      const data = JSON.parse(raw.toString())
      if (data.id === id) { ws.off('message', onMsg); data.error ? reject(new Error(JSON.stringify(data.error))) : resolve(data.result) }
    }
    ws.on('message', onMsg)
    ws.send(JSON.stringify({ id: ++id, method, params }))
  })

  await evalJs(`location.href = 'http://localhost:5183/'`)
  await sleep(2500)

  // 进入编辑器：点「新建」按钮（GroupBar 的 new-btn）
  await evalJs(`
    document.querySelector('.new-btn')?.click()
  `)
  await sleep(1200)
  const hasEditor = await evalJs(`!!document.querySelector('.rich-editor')`)
  if (!hasEditor) {
    console.error('FAIL: rich editor not opened')
    process.exit(1)
  }

  // ---- 测试辅助函数注入 ----
  // CDP 按键桥：页面里 window.__cdpPress 由脚本侧注册（通过 Runtime.addBinding），
  // 这里用 Page.addScriptToEvaluateOnNewDocument 不可行（页面已加载），改为轮询 binding 事件。
  const pendingPresses = []
  ws.on('message', (raw) => {
    const data = JSON.parse(raw.toString())
    if (data.method === 'Runtime.bindingCalled' && data.params.name === '__press') {
      pendingPresses.push(JSON.parse(data.params.payload))
    }
  })
  await send(ws, ++id, 'Runtime.addBinding', { name: '__press' })

  const pressKey = async (key, mods = {}) => {
    pendingPresses.length = 0
    // windowsVirtualKeyCode 粗表：方向键 37-40
    const vk = { ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, Home: 36, End: 35 }[key] ?? 0
    const base = { type: 'keyDown', key, windowsVirtualKeyCode: vk, ...mods }
    await send(ws, ++id, 'Input.dispatchKeyEvent', base)
    await send(ws, ++id, 'Input.dispatchKeyEvent', { ...base, type: 'keyUp' })
    await sleep(150)
    return pendingPresses[0] ?? null
  }

  /** 真实鼠标点击（mousemove + down + up）。 */
  const clickAt = async (x, y) => {
    await send(ws, ++id, 'Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'left' })
    await send(ws, ++id, 'Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 })
    await send(ws, ++id, 'Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 })
    await sleep(200)
  }

  /** 确认真实选区已落在指定区块外；失败时报告完整落点便于定位 Chromium 行为回归。 */
  const assertOutsideShell = async (label, selector) => {
    const detail = await evalJs(`window.__T.selDetail()`)
    const inside = selector === 'secret' ? detail.inSecret : detail.inCode
    if (inside) throw new Error(`${label}: 光标仍在区块内部：${JSON.stringify(detail)}`)
  }

  await evalJs(`
    window.__T = {
      html: () => document.querySelector('.rich-editor').innerHTML,
      plain: () => document.querySelector('.rich-editor').textContent,
      // 把光标放到某个文本节点的 offset 处并聚焦
      caret(node, offset) {
        const ed = document.querySelector('.rich-editor')
        ed.focus()
        const r = document.createRange()
        r.setStart(node, offset)
        r.collapse(true)
        const sel = getSelection()
        sel.removeAllRanges()
        sel.addRange(r)
      },
      // 找编辑器里第一个匹配选择器的元素
      q(sel) { return document.querySelector('.rich-editor ' + sel) },
      // 发送可信（trusted）的键盘事件：CDP Input.dispatchKeyEvent 走真实输入管线
      async pressReal(key, mods = {}) {
        return window.__cdpPress({ key, ...mods })
      },
      type(text) {
        const ed = document.querySelector('.rich-editor')
        document.execCommand('insertText', false, text)
        ed.dispatchEvent(new InputEvent('input', { bubbles: true }))
      },
      // 重置编辑区：直接重建 DOM（不走 execCommand，避免上一场景残留的空壳与输入样式串场）
      async reset(text) {
        const ed = document.querySelector('.rich-editor')
        ed.focus()
        ed.innerHTML = text ? '<p>' + text + '</p>' : '<p><br></p>'
        const p = ed.querySelector('p')
        const r = document.createRange()
        r.setStart(p, 0)
        r.collapse(true)
        const sel = getSelection()
        sel.removeAllRanges()
        sel.addRange(r)
        ed.dispatchEvent(new InputEvent('input', { bubbles: true }))
        await new Promise(r2 => setTimeout(r2, 250))
      },
      // 选区信息：详细描述锚点的宿主与前后邻居
      selDetail() {
        const s = getSelection()
        const n = s.anchorNode
        const host = n?.nodeType === 3 ? n.parentElement : n
        // 把文本节点换成「第几个文字 + 是谁」的可读描述：精确报告光标的停靠点
        const describe = (x) => {
          if (!x) return null
          if (x.nodeType === 3) {
            const v = x.nodeValue || ''
            const zw = v.split(String.fromCharCode(8203)).join('')
            return '#text[len=' + v.length + (zw === '' ? ',ZWSP' : '') + '](' + JSON.stringify(v.slice(0, 10)) + ')'
          }
          const rawCls = x.nodeType === 1 ? x.getAttribute('class') : ''
          const cls = rawCls ? '.' + rawCls.split(' ').filter(Boolean).join('.') : ''
          return (x.tagName || '?').toString().toLowerCase() + cls
        }
        // 文本节点在父级中的字符位置（前面所有兄弟文本长度之和 + 元素判定）
        const textPos = (n) => {
          if (!n) return null
          const parent = n.parentElement
          if (!parent) return null
          let chars = 0
          for (let c = n.previousSibling; c; c = c.previousSibling) {
            chars += c.nodeType === 3 ? (c.nodeValue || '').length : 1
          }
          return { parentTag: parent.tagName, charsBefore: chars, len: n.nodeValue?.length ?? 0 }
        }
        return {
          offset: s.anchorOffset,
          host: describe(host),
          parent: describe(host?.parentElement),
          prevSibling: describe(host?.previousSibling),
          nextSibling: describe(host?.nextSibling),
          pos: n?.nodeType === 3 ? textPos(n) : null,
          inSecret: !!(host && host.closest && host.closest('span.sm-secret')),
          inCode: !!(host && host.closest && host.closest('code'))
        }
      },
      selInfo() {
        const s = getSelection()
        const n = s.anchorNode
        const host = n?.nodeType === 3 ? n.parentElement : n
        return {
          offset: s.anchorOffset,
          inSecret: !!(host && host.closest && host.closest('span.sm-secret')),
          inCode: !!(host && host.closest && host.closest('code')),
          collapsed: s.isCollapsed
        }
      }
    }
    'ok'
  `)

  // ============ 场景 A：直接插入敏感标记（行中） ============
  await evalJs(`
    (async () => {
      const T = window.__T
      await T.reset('hello world')
      // 光标移到 hello| world 的 | 处（文本节点 offset 5）
      const p = T.q('p')
      const text = p.firstChild
      T.caret(text, 5)
      const btns = [...document.querySelectorAll('.rich-bar .rich-tool')]
      const shield = btns.find(b => (b.getAttribute('aria-label')||'').includes('敏感') || (b.title||'').includes('敏感'))
      shield.click()
      await new Promise(r => setTimeout(r, 200))
      return T.html()
    })()
  `)
  await sleep(250)
  const htmlA = await evalJs(`window.__T.html()`)
  console.log('A html:', JSON.stringify(htmlA))
  console.log('A sel (should be inside secret):', JSON.stringify(await evalJs(`window.__T.selInfo()`)))

  // 方向键 →（右）：应从标记内切出到标记外右侧
  await pressKey('ArrowRight')
  console.log('A after ArrowRight:', JSON.stringify(await evalJs(`window.__T.selDetail()`)))

  // 再按一次 → 应进入后续文字
  await pressKey('ArrowRight')
  console.log('A after 2nd ArrowRight:', JSON.stringify(await evalJs(`window.__T.selDetail()`)))

  // 方向键 ←（左）从右侧外部切回标记内
  await pressKey('ArrowLeft')
  console.log('A after ArrowLeft (back):', JSON.stringify(await evalJs(`window.__T.selDetail()`)))

  // ============ 场景 B：从标记内部向左切出 ============
  // 光标回到标记内（inner ZWSP offset 1），然后按 ←：应 1 次切出到标记外左侧（hello 末尾）
  await evalJs(`
    (() => {
      const T = window.__T
      const secret = T.q('span.sm-secret')
      const inner = secret.firstChild
      T.caret(inner, 1)
      return T.selDetail()
    })()
  `)
  await pressKey('ArrowLeft')
  console.log('B inside->ArrowLeft:', JSON.stringify(await evalJs(`window.__T.selDetail()`)))
  // 再按 ← 应到 hello 的 offset 4
  await pressKey('ArrowLeft')
  console.log('B 2nd ArrowLeft:', JSON.stringify(await evalJs(`window.__T.selDetail()`)))
  // 从 hello 末尾按 → 应切回标记内（切入点）
  await pressKey('ArrowRight')
  console.log('B hello-end->ArrowRight:', JSON.stringify(await evalJs(`window.__T.selDetail()`)))

  // ============ 场景 C：行首插入敏感标记 ============
  await evalJs(`
    (async () => {
      const T = window.__T
      await T.reset('hello world')
      const p = T.q('p')
      T.caret(p.firstChild, 0)
      const btns = [...document.querySelectorAll('.rich-bar .rich-tool')]
      const shield = btns.find(b => (b.getAttribute('aria-label')||'').includes('敏感'))
      shield.click()
      await new Promise(r => setTimeout(r, 200))
      return T.html()
    })()
  `)
  console.log('C line-start html:', JSON.stringify(await evalJs(`window.__T.html()`)))
  console.log('C sel:', JSON.stringify(await evalJs(`window.__T.selDetail()`)))
  await pressKey('ArrowRight')
  console.log('C ->ArrowRight:', JSON.stringify(await evalJs(`window.__T.selDetail()`)))
  await pressKey('ArrowLeft')
  await pressKey('ArrowLeft')
  await pressKey('ArrowLeft')
  console.log('C 3xArrowLeft:', JSON.stringify(await evalJs(`window.__T.selDetail()`)))

  // ============ 场景 D：行尾插入敏感标记 ============
  await evalJs(`
    (async () => {
      const T = window.__T
      await T.reset('hello world')
      const p = T.q('p')
      const text = p.firstChild
      T.caret(text, text?.nodeValue?.length ?? 0)
      const btns = [...document.querySelectorAll('.rich-bar .rich-tool')]
      const shield = btns.find(b => (b.getAttribute('aria-label')||'').includes('敏感'))
      shield.click()
      await new Promise(r => setTimeout(r, 200))
      return T.html()
    })()
  `)
  console.log('D line-end html:', JSON.stringify(await evalJs(`window.__T.html()`)))
  console.log('D sel:', JSON.stringify(await evalJs(`window.__T.selDetail()`)))
  await pressKey('ArrowLeft')
  console.log('D ->ArrowLeft:', JSON.stringify(await evalJs(`window.__T.selDetail()`)))
  await pressKey('ArrowRight')
  await pressKey('ArrowRight')
  console.log('D 2xArrowRight:', JSON.stringify(await evalJs(`window.__T.selDetail()`)))

  // ============ 场景 E：鼠标点击行尾右侧 / 区块左侧外部 ============
  // 用 CDP Input.dispatchMouseEvent 模拟真实点击：点在 span.sm-secret 的右边缘外侧与左边缘外侧
  await evalJs(`
    (async () => {
      const T = window.__T
      await T.reset('hello world')
      const p = T.q('p')
      const text = p.firstChild
      T.caret(text, text?.nodeValue?.length ?? 0)
      const btns = [...document.querySelectorAll('.rich-bar .rich-tool')]
      const shield = btns.find(b => (b.getAttribute('aria-label')||'').includes('敏感'))
      shield.click()
      await new Promise(r => setTimeout(r, 200))
      // 记录敏感 span 的几何位置（视口坐标）
      const r = T.q('span.sm-secret').getBoundingClientRect()
      window.__geom = { left: r.left, right: r.right, top: r.top + r.height / 2, bottom: r.bottom, midY: r.top + r.height / 2 }
      return window.__geom
    })()
  `)
  const geom = await evalJs(`window.__geom`)
  // 点右缘外 3px：光标应出现在区块外右侧（不是进入区块内部末尾）
  await clickAt(geom.right + 3, geom.midY)
  console.log('E click right-outside:', JSON.stringify(await evalJs(`window.__T.selDetail()`)))
  // 点左缘外 3px：光标应出现在区块外左侧（hello 末尾），不进入区块内部开头
  await clickAt(geom.left - 3, geom.midY)
  console.log('E click left-outside:', JSON.stringify(await evalJs(`window.__T.selDetail()`)))
  // 点区块正中：光标应进入区块内部
  await clickAt((geom.left + geom.right) / 2, geom.midY)
  console.log('E click center:', JSON.stringify(await evalJs(`window.__T.selDetail()`)))

  // ============ 场景 F：选中文本后应用敏感标记 ============
  await evalJs(`
    (async () => {
      const T = window.__T
      await T.reset('hello world')
      const p = T.q('p')
      const ed = document.querySelector('.rich-editor')
      ed.focus()
      // 选 "world"（文本节点 offset 6-11；选区落在文字上而不是元素上）
      const textNode = (() => {
        const w = document.createTreeWalker(p, NodeFilter.SHOW_TEXT)
        let c
        while ((c = w.nextNode())) if ((c.nodeValue || '').includes('world')) return c
        return null
      })()
      const r = document.createRange()
      const from = textNode.nodeValue.indexOf('world')
      r.setStart(textNode, from)
      r.setEnd(textNode, from + 5)
      const sel = getSelection()
      sel.removeAllRanges()
      sel.addRange(r)
      const btns = [...document.querySelectorAll('.rich-bar .rich-tool')]
      const shield = btns.find(b => (b.getAttribute('aria-label')||'').includes('敏感'))
      shield.click()
      await new Promise(r => setTimeout(r, 200))
      return T.html()
    })()
  `)
  console.log('F wrap-selection html:', JSON.stringify(await evalJs(`window.__T.html()`)))
  await pressKey('ArrowRight')
  console.log('F ->ArrowRight:', JSON.stringify(await evalJs(`window.__T.selDetail()`)))
  await pressKey('ArrowLeft')
  await pressKey('ArrowLeft')
  console.log('F 2xArrowLeft:', JSON.stringify(await evalJs(`window.__T.selDetail()`)))
  await pressKey('ArrowLeft')
  console.log('F 3xArrowLeft:', JSON.stringify(await evalJs(`window.__T.selDetail()`)))
  await pressKey('ArrowRight')
  console.log('F ->ArrowRight back in:', JSON.stringify(await evalJs(`window.__T.selDetail()`)))

  // ============ 场景 G：行内代码直接插入（行中） ============
  await evalJs(`
    (async () => {
      const T = window.__T
      await T.reset('hello world')
      const p = T.q('p')
      const firstText = (() => {
        const w = document.createTreeWalker(p, NodeFilter.SHOW_TEXT)
        return w.nextNode()
      })()
      T.caret(firstText, 5)
      const btns = [...document.querySelectorAll('.rich-bar .rich-tool')]
      const code = btns.find(b => (b.getAttribute('aria-label')||'').includes('行内代码'))
      code.click()
      await new Promise(r => setTimeout(r, 200))
      return T.html()
    })()
  `)
  console.log('G inline-code html:', JSON.stringify(await evalJs(`window.__T.html()`)))
  console.log('G sel:', JSON.stringify(await evalJs(`window.__T.selDetail()`)))
  await pressKey('ArrowLeft')
  console.log('G ->ArrowLeft:', JSON.stringify(await evalJs(`window.__T.selDetail()`)))
  await pressKey('ArrowRight')
  await pressKey('ArrowRight')
  console.log('G 2xArrowRight:', JSON.stringify(await evalJs(`window.__T.selDetail()`)))

  // ============ 场景 H：行内代码选中文本应用 ============
  await evalJs(`
    (async () => {
      const T = window.__T
      await T.reset('hello world')
      const p = T.q('p')
      const ed = document.querySelector('.rich-editor')
      ed.focus()
      const textNode = (() => {
        const w = document.createTreeWalker(p, NodeFilter.SHOW_TEXT)
        let c
        while ((c = w.nextNode())) if ((c.nodeValue || '').includes('world')) return c
        return null
      })()
      const r = document.createRange()
      const from = textNode.nodeValue.indexOf('world')
      r.setStart(textNode, from)
      r.setEnd(textNode, from + 5)
      const sel = getSelection()
      sel.removeAllRanges()
      sel.addRange(r)
      const btns = [...document.querySelectorAll('.rich-bar .rich-tool')]
      const code = btns.find(b => (b.getAttribute('aria-label')||'').includes('行内代码'))
      code.click()
      await new Promise(r => setTimeout(r, 200))
      return T.html()
    })()
  `)
  console.log('H code-wrap html:', JSON.stringify(await evalJs(`window.__T.html()`)))
  console.log('H sel:', JSON.stringify(await evalJs(`window.__T.selDetail()`)))
  await pressKey('ArrowLeft')
  console.log('H ->ArrowLeft:', JSON.stringify(await evalJs(`window.__T.selDetail()`)))
  await pressKey('ArrowRight')
  await pressKey('ArrowRight')
  console.log('H 2xArrowRight:', JSON.stringify(await evalJs(`window.__T.selDetail()`)))
  // 行内代码：点左缘外 / 右缘外
  await evalJs(`
    (() => {
      const T = window.__T
      const r = T.q('code').getBoundingClientRect()
      window.__geom = { left: r.left, right: r.right, midY: r.top + r.height / 2 }
      return window.__geom
    })()
  `)
  const geom2 = await evalJs(`window.__geom`)
  await clickAt(geom2.right + 3, geom2.midY)
  console.log('H click right-outside:', JSON.stringify(await evalJs(`window.__T.selDetail()`)))
  await clickAt(geom2.left - 3, geom2.midY)
  console.log('H click left-outside:', JSON.stringify(await evalJs(`window.__T.selDetail()`)))
  await clickAt((geom2.left + geom2.right) / 2, geom2.midY)
  console.log('H click center:', JSON.stringify(await evalJs(`window.__T.selDetail()`)))

  // ============ 场景 I：区块在行尾时，点行尾右侧（区块外） ============
  await evalJs(`
    (async () => {
      const T = window.__T
      await T.reset('hello world')
      const p = T.q('p')
      const firstText = (() => {
        const w = document.createTreeWalker(p, NodeFilter.SHOW_TEXT)
        return w.nextNode()
      })()
      T.caret(firstText, firstText.nodeValue.length)
      const btns = [...document.querySelectorAll('.rich-bar .rich-tool')]
      const code = btns.find(b => (b.getAttribute('aria-label')||'').includes('行内代码'))
      code.click()
      await new Promise(r => setTimeout(r, 200))
      const codeEl = T.q('code')
      const r = codeEl.getBoundingClientRect()
      window.__geom = { left: r.left, right: r.right, midY: r.top + r.height / 2 }
      return T.html()
    })()
  `)
  const geom3 = await evalJs(`window.__geom`)
  // 区块已在行尾：点它右缘外 12px（行尾右侧的空白），光标应停在区块外右侧的行尾落点
  await clickAt(geom3.right + 12, geom3.midY)
  console.log('I line-end click right of block:', JSON.stringify(await evalJs(`window.__T.selDetail()`)))
  // 再点左缘外：应回到区块外左侧（hello 末尾）
  await clickAt(geom3.left - 6, geom3.midY)
  console.log('I line-end click left of block:', JSON.stringify(await evalJs(`window.__T.selDetail()`)))

  // ============ 场景 J：键入文字后的标记内容稳定性 + Backspace/Delete ============
  await evalJs(`
    (async () => {
      const T = window.__T
      await T.reset('ab')
      const p = T.q('p')
      T.caret(p.firstChild, 1)
      const btns = [...document.querySelectorAll('.rich-bar .rich-tool')]
      const shield = btns.find(b => (b.getAttribute('aria-label')||'').includes('敏感'))
      shield.click()
      await new Promise(r => setTimeout(r, 200))
      // 在标记内输入文字
      document.execCommand('insertText', false, 'XY')
      document.querySelector('.rich-editor').dispatchEvent(new InputEvent('input', { bubbles: true }))
      await new Promise(r => setTimeout(r, 250))
      return T.html()
    })()
  `)
  await sleep(250)
  console.log('J typed-in-secret html:', JSON.stringify(await evalJs(`window.__T.html()`)))
  console.log('J sel:', JSON.stringify(await evalJs(`window.__T.selDetail()`)))
  await pressKey('ArrowRight')
  console.log('J ->ArrowRight:', JSON.stringify(await evalJs(`window.__T.selDetail()`)))

  // ---- 复现「直接插入敏感标记出现换行」：各种光标上下文 ----

  // K：光标在根级别（点击正文下方空白后 placeCaretAtEnd 的产物）
  await evalJs(`
    (async () => {
      const T = window.__T
      await T.reset('hello')
      const ed = document.querySelector('.rich-editor')
      ed.focus()
      const r = document.createRange()
      r.setStart(ed, ed.childNodes.length)
      r.collapse(true)
      const sel = getSelection(); sel.removeAllRanges(); sel.addRange(r)
      const btns = [...document.querySelectorAll('.rich-bar .rich-tool')]
      btns.find(b => (b.getAttribute('aria-label')||'').includes('敏感')).click()
      await new Promise(r2 => setTimeout(r2, 300))
      return T.html()
    })()
  `)
  console.log('K root-caret html:', JSON.stringify(await evalJs(`window.__T.html()`)))
  console.log('K plain:', JSON.stringify(await evalJs(`window.__T.plain()`)))

  // L：光标在第二个空段落里（回车后的新行）
  await evalJs(`
    (async () => {
      const T = window.__T
      await T.reset('hello')
      const ed = document.querySelector('.rich-editor')
      ed.innerHTML = '<p>hello</p><p><br></p>'
      const ps = ed.querySelectorAll('p')
      const r = document.createRange(); r.setStart(ps[1], 0); r.collapse(true)
      const sel = getSelection(); sel.removeAllRanges(); sel.addRange(r)
      ed.dispatchEvent(new InputEvent('input', { bubbles: true }))
      await new Promise(r2 => setTimeout(r2, 300))
      const btns = [...document.querySelectorAll('.rich-bar .rich-tool')]
      btns.find(b => (b.getAttribute('aria-label')||'').includes('敏感')).click()
      await new Promise(r2 => setTimeout(r2, 300))
      return T.html()
    })()
  `)
  console.log('L empty-p html:', JSON.stringify(await evalJs(`window.__T.html()`)))

  // M：全空编辑器（占位符状态）
  await evalJs(`
    (async () => {
      const T = window.__T
      await T.reset('')
      const ed = document.querySelector('.rich-editor')
      ed.innerHTML = '<p><br></p>'
      const p = ed.querySelector('p')
      const r = document.createRange(); r.setStart(p, 0); r.collapse(true)
      const sel = getSelection(); sel.removeAllRanges(); sel.addRange(r)
      ed.dispatchEvent(new InputEvent('input', { bubbles: true }))
      await new Promise(r2 => setTimeout(r2, 300))
      const btns = [...document.querySelectorAll('.rich-bar .rich-tool')]
      btns.find(b => (b.getAttribute('aria-label')||'').includes('敏感')).click()
      await new Promise(r2 => setTimeout(r2, 300))
      return T.html()
    })()
  `)
  console.log('M empty-editor html:', JSON.stringify(await evalJs(`window.__T.html()`)))

  // O：真实点击正文下方空白区域，再点盾牌
  await evalJs(`
    (() => {
      const T = window.__T
      T.reset('hello')
      const ed = document.querySelector('.rich-editor')
      const r = ed.getBoundingClientRect()
      window.__geom = { x: r.left + 30, y: r.bottom - 6 }
      return window.__geom
    })()
  `)
  const geom4 = await evalJs(`window.__geom`)
  await clickAt(geom4.x, geom4.y)
  console.log('O click-below sel:', JSON.stringify(await evalJs(`window.__T.selDetail()`)))
  await evalJs(`
    (async () => {
      const btns = [...document.querySelectorAll('.rich-bar .rich-tool')]
      btns.find(b => (b.getAttribute('aria-label')||'').includes('敏感')).click()
      await new Promise(r2 => setTimeout(r2, 300))
      return window.__T.html()
    })()
  `)
  console.log('O click-below html:', JSON.stringify(await evalJs(`window.__T.html()`)))

  // Q：光标在列表项里
  await evalJs(`
    (async () => {
      const T = window.__T
      await T.reset('hello')
      const ed = document.querySelector('.rich-editor')
      ed.innerHTML = '<ul><li>item text</li></ul>'
      const li = ed.querySelector('li')
      const t = li.firstChild
      const r = document.createRange(); r.setStart(t, 4); r.collapse(true)
      const sel = getSelection(); sel.removeAllRanges(); sel.addRange(r)
      ed.dispatchEvent(new InputEvent('input', { bubbles: true }))
      await new Promise(r2 => setTimeout(r2, 300))
      const btns = [...document.querySelectorAll('.rich-bar .rich-tool')]
      btns.find(b => (b.getAttribute('aria-label')||'').includes('敏感')).click()
      await new Promise(r2 => setTimeout(r2, 300))
      return T.html()
    })()
  `)
  console.log('Q in-li html:', JSON.stringify(await evalJs(`window.__T.html()`)))

  // S：复现「在已有富文本条目上编辑」——先做一个带敏感标记的条目保存后再打开编辑
  // 模拟真实入口：把模型 HTML 直接喂给编辑器（等价于 editMemo 打开已有条目）
  await evalJs(`
    (async () => {
      const T = window.__T
      const ed = document.querySelector('.rich-editor')
      // 直接触发外部模型变化：走 Vue 组件的 watch（需要操作 store——不可达，改用直接重建 DOM 验证归一）
      // 直接验证 richToDom 重建路径：
      ed.innerHTML = ''
      return 'manual'
    })()
  `)
  // S2：连续插入两个敏感标记（第一个输入文字后再插第二个）
  await evalJs(`
    (async () => {
      const T = window.__T
      await T.reset('hello world')
      const p = T.q('p')
      T.caret(p.firstChild, 5)
      const btns = [...document.querySelectorAll('.rich-bar .rich-tool')]
      const shield = btns.find(b => (b.getAttribute('aria-label')||'').includes('敏感'))
      shield.click()
      await new Promise(r2 => setTimeout(r2, 300))
      document.execCommand('insertText', false, 'SECRET')
      document.querySelector('.rich-editor').dispatchEvent(new InputEvent('input', { bubbles: true }))
      await new Promise(r2 => setTimeout(r2, 300))
      // 光标应在标记内末尾；按 → 切出，再插入第二个标记
      return T.html()
    })()
  `)
  console.log('S2 typed html:', JSON.stringify(await evalJs(`window.__T.html()`)))
  console.log('S2 sel:', JSON.stringify(await evalJs(`window.__T.selDetail()`)))
  await pressKey('ArrowRight')
  console.log('S2 ->:', JSON.stringify(await evalJs(`window.__T.selDetail()`)))
  // 切出后插入第二个敏感标记（光标在 " world" 文本节点 offset 1）
  await evalJs(`
    (async () => {
      const btns = [...document.querySelectorAll('.rich-bar .rich-tool')]
      btns.find(b => (b.getAttribute('aria-label')||'').includes('敏感')).click()
      await new Promise(r2 => setTimeout(r2, 300))
      await new Promise(r2 => setTimeout(r2, 400))
      return window.__T.html()
    })()
  `)
  console.log('S2 second insert html:', JSON.stringify(await evalJs(`window.__T.html()`)))
  console.log('S2 plain:', JSON.stringify(await evalJs(`window.__T.plain()`)))
  console.log('S2 sel:', JSON.stringify(await evalJs(`window.__T.selDetail()`)))

  // T：行尾 typed 块——插入空壳后输入文字，再点区块右缘外，看光标落在哪、输入去哪
  await evalJs(`
    (async () => {
      const T = window.__T
      await T.reset('ab')
      const p = T.q('p')
      const firstText = (() => {
        const w = document.createTreeWalker(p, NodeFilter.SHOW_TEXT)
        return w.nextNode()
      })()
      T.caret(firstText, 2)
      const btns = [...document.querySelectorAll('.rich-bar .rich-tool')]
      btns.find(b => (b.getAttribute('aria-label')||'').includes('敏感')).click()
      await new Promise(r2 => setTimeout(r2, 300))
      document.execCommand('insertText', false, 'XY')
      document.querySelector('.rich-editor').dispatchEvent(new InputEvent('input', { bubbles: true }))
      await new Promise(r2 => setTimeout(r2, 300))
      const sp = T.q('span.sm-secret')
      const r = sp.getBoundingClientRect()
      window.__geom = { left: r.left, right: r.right, midY: r.top + r.height / 2 }
      return T.html()
    })()
  `)
  const geomT = await evalJs(`window.__geom`)
  console.log('T typed-at-line-end html:', JSON.stringify(await evalJs(`window.__T.html()`)))
  await clickAt(geomT.right + 3, geomT.midY)
  console.log('T click right-outside:', JSON.stringify(await evalJs(`window.__T.selDetail()`)))
  await evalJs(`
    (async () => {
      document.execCommand('insertText', false, 'Z')
      document.querySelector('.rich-editor').dispatchEvent(new InputEvent('input', { bubbles: true }))
      await new Promise(r2 => setTimeout(r2, 300))
      return window.__T.html()
    })()
  `)
  console.log('T type-after-click html:', JSON.stringify(await evalJs(`window.__T.html()`)))
  await pressKey('ArrowRight')
  console.log('T ->ArrowRight:', JSON.stringify(await evalJs(`window.__T.selDetail()`)))

  // U：行尾插入行内代码空壳——验证是否换行 + 点右缘外落点
  await evalJs(`
    (async () => {
      const T = window.__T
      await T.reset('ab')
      const p = T.q('p')
      const firstText = (() => {
        const w = document.createTreeWalker(p, NodeFilter.SHOW_TEXT)
        return w.nextNode()
      })()
      T.caret(firstText, 2)
      const btns = [...document.querySelectorAll('.rich-bar .rich-tool')]
      btns.find(b => (b.getAttribute('aria-label')||'').includes('行内代码')).click()
      await new Promise(r2 => setTimeout(r2, 300))
      return T.html()
    })()
  `)
  console.log('U line-end code html:', JSON.stringify(await evalJs(`window.__T.html()`)))
  // V：行尾 code 壳输入文字后再看点击（U 场景的 typed 版）
  await evalJs(`
    (async () => {
      const T = window.__T
      // 光标仍在 code 内锚点（U 场景插入后），输入文字
      const codeEl = T.q('code')
      const anchor = codeEl.firstChild
      T.caret(anchor, anchor.nodeValue.length)
      document.execCommand('insertText', false, 'XY')
      document.querySelector('.rich-editor').dispatchEvent(new InputEvent('input', { bubbles: true }))
      await new Promise(r2 => setTimeout(r2, 300))
      const c = T.q('code')
      const r = c.getBoundingClientRect()
      window.__geom = { left: r.left, right: r.right, midY: r.top + r.height / 2 }
      return T.html()
    })()
  `)
  const geomV = await evalJs(`window.__geom`)
  console.log('V typed code html:', JSON.stringify(await evalJs(`window.__T.html()`)))
  await clickAt(geomV.right + 3, geomV.midY)
  console.log('V click right-outside:', JSON.stringify(await evalJs(`window.__T.selDetail()`)))
  await evalJs(`
    (async () => {
      document.execCommand('insertText', false, 'Z')
      document.querySelector('.rich-editor').dispatchEvent(new InputEvent('input', { bubbles: true }))
      await new Promise(r2 => setTimeout(r2, 300))
      return window.__T.html()
    })()
  `)
  console.log('V type-after-click html:', JSON.stringify(await evalJs(`window.__T.html()`)))

  // W：行尾敏感壳/代码壳/行中壳的盒模型高度对比——行尾换行问题的几何证据
  await evalJs(`
    (async () => {
      const T = window.__T
      await T.reset('ab')
      const p = T.q('p')
      const t = p.firstChild
      T.caret(t, 2)
      const btns = [...document.querySelectorAll('.rich-bar .rich-tool')]
      btns.find(b => (b.getAttribute('aria-label')||'').includes('敏感')).click()
      await new Promise(r2 => setTimeout(r2, 300))
      const pRect = T.q('p').getBoundingClientRect()
      const sRect = T.q('span.sm-secret').getBoundingClientRect()
      return { pHeight: pRect.height, spanHeight: sRect.height, spanWidth: sRect.width, pWidth: pRect.width }
    })()
  `)
  console.log('W secret-at-end geom:', JSON.stringify(await evalJs(`(function(){const p=document.querySelector('.rich-editor p');const s=document.querySelector('.rich-editor span.sm-secret');const pr=p.getBoundingClientRect();const sr=s.getBoundingClientRect();return {pHeight:pr.height, spanHeight:sr.height, spanW:sr.width, pW:pr.width}})()`)))
  // 对比：行中
  await evalJs(`
    (async () => {
      const T = window.__T
      await T.reset('abcdef')
      const p = T.q('p')
      T.caret(p.firstChild, 3)
      const btns = [...document.querySelectorAll('.rich-bar .rich-tool')]
      btns.find(b => (b.getAttribute('aria-label')||'').includes('敏感')).click()
      await new Promise(r2 => setTimeout(r2, 300))
      return T.html()
    })()
  `)
  console.log('W secret-mid geom:', JSON.stringify(await evalJs(`(function(){const p=document.querySelector('.rich-editor p');const s=document.querySelector('.rich-editor span.sm-secret');const pr=p.getBoundingClientRect();const sr=s.getBoundingClientRect();return {pHeight:pr.height, spanHeight:sr.height, spanW:sr.width}})()`)))

  // X：行尾插入「行内代码」——复现用户报的换行；分别截取 DOM 形态与几何
  await evalJs(`
    (async () => {
      const T = window.__T
      await T.reset('ab')
      const p = T.q('p')
      const firstText = (() => {
        const w = document.createTreeWalker(p, NodeFilter.SHOW_TEXT)
        return w.nextNode()
      })()
      T.caret(firstText, 2)
      const btns = [...document.querySelectorAll('.rich-bar .rich-tool')]
      btns.find(b => (b.getAttribute('aria-label')||'').includes('行内代码')).click()
      await new Promise(r2 => setTimeout(r2, 400))
      return T.html()
    })()
  `)
  console.log('X code-at-end geom:', JSON.stringify(await evalJs(`(function(){const p=document.querySelector('.rich-editor p');const c=document.querySelector('.rich-editor code');const z=document.evaluate("//p//text()[contains(.,'')]", p, null, XPathResult.ORDERED_NODE_SNAPSHOT_TYPE, null);let chars=0;const pr=p.getBoundingClientRect();const cr=c.getBoundingClientRect();return {pHeight:pr.height, codeHeight:cr.height, codeW:cr.width, caretTop: window.getSelection().anchorNode.parentElement.getBoundingClientRect().top}})()`)))
  // 行中对照
  await evalJs(`
    (async () => {
      const T = window.__T
      await T.reset('abcdef')
      const p = T.q('p')
      T.caret(p.firstChild, 3)
      const btns = [...document.querySelectorAll('.rich-bar .rich-tool')]
      btns.find(b => (b.getAttribute('aria-label')||'').includes('行内代码')).click()
      await new Promise(r2 => setTimeout(r2, 400))
      return T.html()
    })()
  `)
  console.log('X code-mid geom:', JSON.stringify(await evalJs(`(function(){const p=document.querySelector('.rich-editor p');const c=document.querySelector('.rich-editor code');const pr=p.getBoundingClientRect();const cr=c.getBoundingClientRect();return {pHeight:pr.height, codeHeight:cr.height}})()`)))

  // Y：完整换行复现——更接近真实场景：先有多个段落，在末段行尾插入敏感壳，看是否出现第二行
  await evalJs(`
    (async () => {
      const T = window.__T
      const ed = document.querySelector('.rich-editor')
      ed.innerHTML = '<p>first line</p><p>second</p>'
      const ps = ed.querySelectorAll('p')
      const last = ps[1].firstChild
      const r = document.createRange(); r.setStart(last, 6); r.collapse(true)
      const sel = getSelection(); sel.removeAllRanges(); sel.addRange(r)
      ed.dispatchEvent(new InputEvent('input', { bubbles: true }))
      await new Promise(r2 => setTimeout(r2, 300))
      const btns = [...document.querySelectorAll('.rich-bar .rich-tool')]
      btns.find(b => (b.getAttribute('aria-label')||'').includes('敏感')).click()
      await new Promise(r2 => setTimeout(r2, 500))
      // 数一下视觉行数：用 caretRangeFromPoint 扫描编辑器每一像素行
      const edRect = ed.getBoundingClientRect()
      const lines = []
      for (let y = edRect.top + 4; y < edRect.bottom - 2; y += 2) {
        const el = document.elementFromPoint(edRect.left + 20, y)
        if (el && el.closest('.rich-editor') && !lines.includes(y)) {
          const text = el.textContent ? 'has' : 'empty'
          lines.push(y)
        }
      }
      return { html: T.html(), pCount: ed.querySelectorAll('p').length }
    })()
  `)
  console.log('Y two-para result:', JSON.stringify(await evalJs(`window.__T.html()`)))
  console.log('Y pCount:', await evalJs(`document.querySelector('.rich-editor').querySelectorAll('p').length`))

  // Z：行尾 code 壳 —— visual 截图确认是否换行（带 ZWSP 落点的 code：壳前+壳内+壳后三个零宽）
  await evalJs(`
    (async () => {
      const ed = document.querySelector('.rich-editor')
      ed.innerHTML = '<p>ab</p>'
      const p = ed.querySelector('p')
      const r = document.createRange(); r.setStart(p.firstChild, 2); r.collapse(true)
      const sel = getSelection(); sel.removeAllRanges(); sel.addRange(r)
      ed.dispatchEvent(new InputEvent('input', { bubbles: true }))
      await new Promise(r2 => setTimeout(r2, 300))
      const btns = [...document.querySelectorAll('.rich-bar .rich-tool')]
      btns.find(b => (b.getAttribute('aria-label')||'').includes('行内代码')).click()
      await new Promise(r2 => setTimeout(r2, 500))
      return document.querySelector('.rich-editor').innerHTML
    })()
  `)
  const fs = await import('node:fs')
  const sendShot = async (name) => {
    id++
    const clip = await evalJs(`
      (() => {
        const el = document.querySelector('.rich-editor')
        const r = el.getBoundingClientRect()
        return { x: r.x, y: r.y, width: r.width, height: 80, scale: 2 }
      })()
    `)
    const shot = await sendRaw('Page.captureScreenshot', { format: 'png', clip })
    fs.writeFileSync(process.env.TEMP + '/' + name, Buffer.from(shot.data, 'base64'))
    console.log('saved', name)
  }
  await sendShot('code-line-end.png')
  await evalJs(`
    (() => {
      const T = window.__T
      const c = T.q('code')
      const r = c.getBoundingClientRect()
      window.__geom = { left: r.left, right: r.right, midY: r.top + r.height / 2 }
      return window.__geom
    })()
  `)
  const geomU = await evalJs(`window.__geom`)
  await clickAt(geomU.right + 3, geomU.midY)
  console.log('U click right-outside:', JSON.stringify(await evalJs(`window.__T.selDetail()`)))
  await evalJs(`
    (async () => {
      document.execCommand('insertText', false, 'Z')
      document.querySelector('.rich-editor').dispatchEvent(new InputEvent('input', { bubbles: true }))
      await new Promise(r2 => setTimeout(r2, 300))
      return window.__T.html()
    })()
  `)
  console.log('U type-after-click html:', JSON.stringify(await evalJs(`window.__T.html()`)))

  // 回归：行首区块右侧点击必须落在壳外，不能因区块前没有文字而进到壳内。
  await evalJs(`(() => {
    const ed = document.querySelector('.rich-editor')
    ed.innerHTML = '<p><span class="sm-secret">secret</span>tail</p>'
    const shell = ed.querySelector('.sm-secret')
    const r = shell.getBoundingClientRect()
    window.__geom = { x: r.right + 4, y: r.top + r.height / 2 }
  })()`)
  const lineStartSecret = await evalJs('window.__geom')
  await clickAt(lineStartSecret.x, lineStartSecret.y)
  await assertOutsideShell('行首敏感标记右侧点击', 'secret')

  // 回归：右侧没有正文时，方向键仍能从敏感标记/行内代码移到壳外零宽落点。
  for (const item of [
    { selector: 'span.sm-secret', html: '<p><span class="sm-secret">secret</span></p>', kind: 'secret' },
    { selector: 'code', html: '<p><code>inline</code></p>', kind: 'code' }
  ]) {
    await evalJs(`(() => {
      const ed = document.querySelector('.rich-editor')
      ed.innerHTML = ${JSON.stringify(item.html)}
      const shell = ed.querySelector(${JSON.stringify(item.selector)})
      const text = shell.firstChild
      const r = document.createRange()
      r.setStart(text, text.textContent.length)
      r.collapse(true)
      const selection = getSelection()
      selection.removeAllRanges()
      selection.addRange(r)
      ed.focus()
    })()`)
    await pressKey('ArrowRight')
    await assertOutsideShell(`右侧空白 ${item.kind} ArrowRight`, item.kind)
  }

  // 真实代码块同样是原子部件：其后的空白处由 ArrowRight 到达。
  await evalJs(`(() => {
    const ed = document.querySelector('.rich-editor')
    ed.innerHTML = '<p><span class="sm-secret">before</span></p><div class="code-block" contenteditable="false"><pre class="code-block__pre"><code>code</code></pre></div>'
    const shell = ed.querySelector('.sm-secret')
    const text = shell.firstChild
    const r = document.createRange(); r.setStart(text, text.textContent.length); r.collapse(true)
    const selection = getSelection(); selection.removeAllRanges(); selection.addRange(r)
    ed.focus()
  })()`)
  await pressKey('ArrowRight')
  if (await evalJs(`!!document.querySelector('.rich-editor .code-block') && !document.querySelector('.rich-editor .code-block').contains(getSelection().anchorNode)`) !== true) {
    throw new Error('代码块后的方向键未能离开原子区块')
  }

  // 回归：普通文字与行内区块混排时，点击文字必须服从浏览器命中，不得跳到首个区块外侧。
  await evalJs(`(() => {
    const ed = document.querySelector('.rich-editor')
    ed.innerHTML = '<p>left <span class="sm-secret">secret</span> middle <code>code</code> right</p>'
    const text = [...ed.querySelector('p').childNodes].filter(n => n.nodeType === Node.TEXT_NODE)
    const left = text[0].getBoundingClientRect()
    const middle = text[1].getBoundingClientRect()
    const right = text[2].getBoundingClientRect()
    window.__mixed = {
      left: { x: left.left + left.width / 2, y: left.top + left.height / 2 },
      middle: { x: middle.left + middle.width / 2, y: middle.top + middle.height / 2 },
      right: { x: right.left + right.width / 2, y: right.top + right.height / 2 }
    }
  })()`)
  const mixed = await evalJs('window.__mixed')
  for (const [label, point] of Object.entries(mixed)) {
    await clickAt(point.x, point.y)
    const detail = await evalJs('window.__T.selDetail()')
    if (detail.inSecret || detail.inCode) throw new Error(`混排 ${label} 文本点击被重定向到区块：${JSON.stringify(detail)}`)
  }
  await send(ws, ++id, 'Input.dispatchMouseEvent', { type: 'mouseMoved', x: mixed.left.x - 12, y: mixed.left.y, button: 'left' })
  await send(ws, ++id, 'Input.dispatchMouseEvent', { type: 'mousePressed', x: mixed.left.x - 12, y: mixed.left.y, button: 'left', clickCount: 1 })
  await send(ws, ++id, 'Input.dispatchMouseEvent', { type: 'mouseMoved', x: mixed.left.x + 2, y: mixed.left.y, button: 'left', buttons: 1 })
  await send(ws, ++id, 'Input.dispatchMouseEvent', { type: 'mouseReleased', x: mixed.left.x + 2, y: mixed.left.y, button: 'left', clickCount: 1 })
  const selectedText = await evalJs('getSelection().toString()')
  if (!selectedText) throw new Error('混排行内区块时，普通文本拖选未形成选区')

  try { ws._sock.end() } catch { /* ignore */ }
}

main().catch((e) => { console.error('ERROR', e); process.exit(1) })
