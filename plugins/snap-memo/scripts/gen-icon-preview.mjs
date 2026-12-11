// 从 Icon.vue 解析图标数据，生成图标集预览页（仅用于人工核对，不属于构建产物）
import fs from 'node:fs'

const SRC = 'D:/workspace/self/ztools-plugins-monorepo/plugins/ztools-plugin-snap-memo/src/components/Icon.vue'
const OUT = 'D:/workspace/self/ztools-plugins-monorepo/plugins/ztools-plugin-snap-memo/docs/icon-set-preview.html'

const src = fs.readFileSync(SRC, 'utf8')
const body = src.match(/const ICONS: Record<IconName, string> = \{([\s\S]*?)\n\}/)[1]
// 逐个匹配「键: '值'」，兼容单行、多行（值换行书写）与同行多个键值对
const re = /(?:'([a-z-]+)'|([a-z-]+)):\s*(?:\n\s*)?'((?:[^'\\]|\\.)*)'/g
const icons = []
let m
while ((m = re.exec(body))) icons.push({ name: m[1] || m[2], svg: m[3] })

const get = (n) => icons.find((i) => i.name === n)?.svg ?? ''
const svg = (n, s) =>
  `<svg viewBox="0 0 24 24" width="${s}" height="${s}" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${get(n)}</svg>`

const groups = {
  '富文本工具栏 · Rich Editor toolbar': [
    'note', 'heading', 'list-ul', 'list-ol', 'quote', 'bold', 'italic', 'underline', 'strike', 'code',
    'shield', 'palette', 'highlight', 'link', 'code-block', 'table', 'hr', 'clear', 'undo', 'redo', 'ban', 'chevron'
  ],
  '列表 / 条目 · List & item': [
    'search', 'pin', 'edit', 'copy', 'copy-plus', 'eye', 'eye-off', 'trash', 'more', 'chevron-right',
    'chevron-left', 'note', 'pip', 'maximize', 'external', 'image', 'shield', 'tag'
  ],
  '分组 / 设置 / 数据 · Groups, settings & data': [
    'folder', 'folder-pen', 'keyboard', 'transfer', 'layers', 'grip', 'settings', 'download', 'upload',
    'bolt', 'restore', 'plus', 'close', 'check'
  ],
  '其他（备用）· Reserved': ['panel', 'minimize']
}

const used = new Set()
let gridHtml = ''
for (const [g, list] of Object.entries(groups)) {
  gridHtml += `<h2>${g}</h2><div class="grid">`
  for (const n of list) {
    used.add(n)
    gridHtml += `<div class="c">${svg(n, 28)}${svg(n, 15)}<span class="n">${n}</span></div>`
  }
  gridHtml += '</div>'
}
const ungrouped = icons.map((i) => i.name).filter((n) => !used.has(n))

const tool = (n, extra = '') => `<div class="t${extra}">${svg(n, 15)}</div>`
const sep = '<div class="sep"></div>'

const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>snap-memo · Lucide 图标集</title><style>
body{margin:0;padding:28px 36px 48px;font:14px/1.5 -apple-system,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;background:#f7f6f3;color:#2b2b2b}
h1{font-size:20px;margin:0 0 4px}p.sub{margin:0 0 22px;color:#666}
h2{font-size:13px;letter-spacing:.4px;color:#555;margin:26px 0 10px;padding-bottom:6px;border-bottom:1px solid #ddd}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(104px,1fr));gap:10px}
.c{background:#fff;border:1px solid #e3e0d8;border-radius:10px;padding:12px 8px 8px;display:flex;flex-direction:column;align-items:center;gap:6px;box-shadow:0 1px 2px rgba(0,0,0,.04)}
.c svg:first-child{color:#1f1f1f}.c svg+svg{color:#777}.n{font:11px/1.3 ui-monospace,Consolas,monospace;color:#555;text-align:center}
.toolbar{display:flex;gap:4px;flex-wrap:wrap;align-items:center;background:#fff;border:1px solid #e3e0d8;border-radius:10px;padding:8px 10px;box-shadow:0 1px 2px rgba(0,0,0,.04)}
.t{width:34px;height:30px;display:grid;place-items:center;border-radius:6px;color:#333}.t.on{background:#e6e2d6}
.t.block{width:auto;padding:0 8px;display:flex;gap:4px;align-items:center;font-size:13px}
.sep{width:1px;height:20px;background:#e3e0d8;margin:0 4px}
</style></head><body>
<h1>snap-memo · 图标集统一为 Lucide</h1><p class="sub">主体来源 icones.js.org/collection/lucide（ISC）· 文字颜色 / 底色两枚取自同规格的 Remix 与 Tabler · 24×24 网格 / 2px 圆角描边 · 仍为 currentColor 内联 SVG（共 ${icons.length} 个图标${ungrouped.length ? '，未分组: ' + ungrouped.join(', ') : ''}）</p>
<h2>工具栏实际效果 · Toolbar preview（15px，与 RichEditor 一致）</h2>
<div class="toolbar">
<div class="t block">正文 ${svg('chevron', 11)}</div>${sep}
${['bold', 'italic', 'underline', 'strike', 'code', 'shield'].map((n) => tool(n, n === 'bold' ? ' on' : '')).join('')}${sep}
${['palette', 'highlight'].map((n) => tool(n)).join('')}${sep}
${['link', 'code-block', 'table', 'hr', 'clear'].map((n) => tool(n)).join('')}${sep}
${['undo', 'redo'].map((n) => tool(n)).join('')}
</div>
${gridHtml}
</body></html>`

fs.writeFileSync(OUT, html)
console.log('written:', OUT)
console.log('icons:', icons.length, 'ungrouped:', ungrouped)
