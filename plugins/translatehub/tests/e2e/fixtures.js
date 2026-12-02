import { providers } from '../../src/providers.js'

export async function installWebsiteFixtures(app, liveHosts = []) {
  const hosts = providers.map(provider => new URL(provider.url).hostname)
    .filter(hostname => !liveHosts.includes(hostname))
  await app.evaluate(({ session, net }, hosts) => {
    const fixture = request => {
      const { hostname, pathname } = new URL(request.url)
      if (!hosts.includes(hostname)) return net.fetch(request, { bypassCustomProtocolHandlers: true })
      if (pathname === '/favicon.svg') {
        return new Response('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><rect x="1" y="1" width="14" height="14" fill="#1976d2" rx="3"/><path d="M5 8h6" stroke="white" stroke-width="2"/></svg>', {
          headers: { 'Content-Type': 'image/svg+xml' },
        })
      }
      const youdao = hostname === 'fanyi.youdao.com'
      const editorId = youdao ? 'js_fanyi_input'
        : hostname.includes('bing') ? 'tta_input_ta' : 'source'
      const textarea = '<textarea id="' + editorId + '"></textarea>'
      const slateEditor = '<div role="textbox" aria-multiline="true" data-slate-editor="true" contenteditable="true">' +
        '<div data-slate-node="element"><span data-slate-zero-width="n">&#xfeff;</span></div></div>'
      const slateInput = "const slate = document.querySelector('[data-slate-editor]');" +
        "slate?.addEventListener('beforeinput', event => {" +
          "if (!event.isTrusted) return;" +
          "event.preventDefault();" +
          "const leaf = slate.querySelector('[data-slate-zero-width], [data-slate-string]');" +
          "leaf.toggleAttribute('data-slate-string', Boolean(event.data));" +
          "leaf.toggleAttribute('data-slate-zero-width', !event.data);" +
          "leaf.textContent = event.data || '\\ufeff';" +
          "slate.dispatchEvent(new Event('input', { bubbles: true }));" +
        "});"
      const editor = hostname.includes('deepl') ? '<d-textarea><div contenteditable="true"></div></d-textarea>'
        : hostname.includes('bing') ? '<div id="tta_input_ta" contenteditable="true"></div>'
        : hostname === 'fanyi.baidu.com' ? slateEditor
        : textarea
      const translation = '<main><section><h2>原文</h2>' + editor +
        '</section><section><h2>译文</h2><output></output></section></main>'
      const pageContent = youdao
        ? '<div class="web-frame-content-scroll-container" style="height:calc(100vh - 64px);overflow-y:auto">' +
          '<div style="height:120px"></div>' + translation + '<div style="height:1200px"></div></div>' +
          '<script>document.querySelector(".web-frame-content-scroll-container").scrollTop = 176</script>'
        : translation
      return new Response('<!doctype html><html lang="zh-Hans"><meta charset="UTF-8">' +
        '<link rel="icon" href="/favicon.svg"><title>翻译服务测试页</title>' +
        '<style>body{font:16px system-ui;margin:32px}main{display:flex;gap:24px}section{flex:1}' +
        'textarea,[contenteditable],output{box-sizing:border-box;display:block;width:100%;height:140px;' +
        'border:1px solid #dadce0;border-radius:4px;padding:12px;font:inherit;resize:none;caret-color:transparent}h2{font-size:17px}</style>' +
        pageContent +
        '<script>' + slateInput +
        'document.addEventListener("input",e=>{document.querySelector("output").textContent=' +
        'e.target.value||e.target.innerText||""})</script>', {
        headers: { 'Content-Type': 'text/html; charset=utf-8' },
      })
    }

    session.defaultSession.protocol.handle('https', fixture)
    session.fromPartition('persist:translatehub__dev').protocol.handle('https', fixture)
    session.fromPartition('persist:translatehub-websites').protocol.handle('https', fixture)
  }, hosts)
}

export function providerInput(app, hostname, text) {
  return app.evaluate(({ webContents }, { hostname, text }) => {
    const guest = webContents.getAllWebContents().find(contents =>
      contents.getType() === 'webview' && contents.getURL().includes(hostname))
    return guest?.executeJavaScript(`(() => {
      const input = document.querySelector('textarea, [contenteditable="true"]')
      if (!input) return null
      const property = input.tagName === 'TEXTAREA' ? 'value' : 'innerText'
      const text = ${JSON.stringify(text)}
      if (typeof text === 'string') {
        input[property] = text
        input.dispatchEvent(new Event('input', { bubbles: true }))
      }
      return input[property].trim()
    })()`)
  }, { hostname, text })
}
