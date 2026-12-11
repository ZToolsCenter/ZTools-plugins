import { describe, expect, it } from 'vitest'
import {
  clipRich,
  dropFirstLine,
  isRichFormatted,
  normalizeRich,
  parseRich,
  parseRichHtml,
  plainToRich,
  pruneRichImageSlots,
  replaceRichImageSlots,
  richToHtml,
  richToPlain,
  sanitizeRichUrl,
  maskSecrets,
  hasSecretMark,
  hasSecretNode,
  richToPieces,
  secretizeText,
  SECRET_MASK,
  stripRichImages,
  type RichNode
} from '../src/core/richContent'

/** 解析 → 归一 → 规范 HTML 的最短路径（断言归一结果用）。 */
const norm = (html: string) => richToHtml(parseRich(html))

describe('纯文本 ↔ 富文本互逆（未格式化内容保存时回退纯文本的前提）', () => {
  const samples = [
    '',
    'hello',
    'a\nb',
    'a\n\nb',
    'a\n',
    '\na',
    '\n',
    'a\n\n',
    '  two spaces\n\ttab line\n   ',
    'echo `date` done',
    '``a`b`` 与 `x`',
    '未闭合的 ` 反引号',
    '```js\nfenced\n```',
    '图片 {img:abcd1234} 之后',
    '{img:abcd1234}',
    '{img:abcd1234}\n备注一行',
    'a<b & c>d',
    '中文emoji😀与英文 mixed'
  ]

  it.each(samples.map((s) => [JSON.stringify(s).slice(0, 40), s] as [string, string]))(
    '%s 逐字节往返',
    (_label, content) => {
      const ast = plainToRich(content)
      expect(richToPlain(ast)).toBe(content)
      // 未用到富文本格式：不算格式化
      expect(isRichFormatted(ast)).toBe(false)
    }
  )

  it('CRLF / CR 统一为 LF', () => {
    expect(richToPlain(plainToRich('a\r\nb\rc'))).toBe('a\nb\nc')
  })

  it('一行一个段落：空行是 <p><br></p>', () => {
    expect(richToHtml(plainToRich('a\n\nb'))).toBe('<p>a</p><p><br></p><p>b</p>')
  })

  it('反引号代码片还原为行内代码，图片标记还原为行内图片', () => {
    expect(richToHtml(plainToRich('run `npm i` {img:slot_01}'))).toBe(
      '<p>run <code>npm i</code> <img data-slot="slot_01"></p>'
    )
  })

  it('规范 HTML 再解析得到同一结果（存储 ↔ 读取稳定）', () => {
    const html =
      '<p>a<br>b</p><h2>t</h2><ul><li>x<ul><li>y</li></ul></li></ul><pre class="code-block" data-lang="js"><code>if (a &lt; b) {\n  x()\n}</code></pre>'
    const once = richToHtml(parseRich(html))
    expect(once).toBe(html)
    expect(richToHtml(parseRich(once))).toBe(html)
  })
})

describe('是否用到了富文本格式', () => {
  it('标题 / 列表 / 引用 / 代码块 / 表格 / 分割线 / 行内格式 / 链接 / 颜色都算', () => {
    const cases = [
      '<h1>a</h1>',
      '<ul><li>a</li></ul>',
      '<blockquote><p>a</p></blockquote>',
      '<pre class="code-block" data-lang="plain"><code>a</code></pre>',
      '<table><tbody><tr><td>a</td></tr></tbody></table>',
      '<hr>',
      '<p><strong>a</strong></p>',
      '<p><em>a</em></p>',
      '<p><u>a</u></p>',
      '<p><s>a</s></p>',
      '<p>a<sub>1</sub></p>',
      '<p><a href="https://a.b">a</a></p>',
      '<p><span class="tc-red">a</span></p>',
      // 反引号串长到无法包裹的行内代码（标记解析只认 1~3 个）还原不成纯文本
      '<p><code>a```b</code></p>'
    ]
    for (const html of cases) expect(isRichFormatted(parseRich(html)), html).toBe(true)
  })

  it('段落 / 换行 / 图片 / 可还原成反引号标记的行内代码不算', () => {
    const html =
      '<p>a<br>b<code>x</code><code>a`b</code><code> x</code><img data-slot="abcd1234"></p><p><br></p>'
    const ast = parseRich(html)
    expect(isRichFormatted(ast)).toBe(false)
    // 投影回纯文本再载入，投影不变（回退纯文本不丢信息；段落/换行的排版方式可以不同）
    const plain = richToPlain(ast)
    expect(richToPlain(plainToRich(plain))).toBe(plain)
  })
})

describe('解析与归一：白名单', () => {
  it('脚本 / 框架 / 表单控件连同内容整体丢弃，事件属性不进结果', () => {
    const html =
      '<p onclick="alert(1)">a<script>alert(1)</script>b</p><iframe src="x"></iframe><style>p{}</style><input value="v"><button>btn</button>'
    expect(norm(html)).toBe('<p>ab</p>')
  })

  it('javascript: 链接拆壳，合法协议保留；中间带空白的地址拒绝', () => {
    expect(
      norm(
        '<p><a href="javascript:alert(1)">x</a> | <a href="https://a.b/c?d=1">y</a> | <a href="/rel">z</a></p>'
      )
    ).toBe('<p>x | <a href="https://a.b/c?d=1">y</a> | z</p>')
    expect(sanitizeRichUrl('https://a.b/x y')).toBeNull()
    expect(sanitizeRichUrl('mailto:a@b.c')).toBe('mailto:a@b.c')
    expect(sanitizeRichUrl('HTTPS://A.B')).toBe('HTTPS://A.B')
  })

  it('未知与排版标签拆壳，别名归一，h5/h6 降为 h4', () => {
    expect(
      norm(
        '<div><font size="3"><b>x</b><i>y</i><u>z</u><strike>w</strike><small>s</small></font></div><h5>t</h5>'
      )
    ).toBe('<p><strong>x</strong><em>y</em><u>z</u><s>w</s>s</p><h4>t</h4>')
  })

  it('顶层裸行内内容包成段落；块级之间的排版空白丢弃；粘贴模式再折叠首尾空白', () => {
    const src = '\n  <p>first</p>\n  hello <b>world</b>\n'
    expect(norm(src)).toBe('<p>first</p><p>\n  hello <strong>world</strong>\n</p>')
    expect(richToHtml(normalizeRich(parseRichHtml(src), { collapseWs: true }))).toBe(
      '<p>first</p><p>hello <strong>world</strong></p>'
    )
  })

  it('span 只保留调色板类名，没有合法类名则拆壳', () => {
    expect(
      norm('<p><span class="tc-red hl-yellow x" style="color:red">a</span><span class="other">b</span></p>')
    ).toBe('<p><span class="tc-red hl-yellow">a</span>b</p>')
  })

  it('图片只认合法的 data-slot 槽 ID；远程图片丢弃', () => {
    expect(
      norm(
        '<p><img src="https://x/y.png" onerror="alert(1)"><img data-slot="abcd1234"><img data-slot="bad id"></p>'
      )
    ).toBe('<p><img data-slot="abcd1234"></p>')
  })

  it('所有 pre 归一为代码块，语言收敛到白名单，行内格式剥掉', () => {
    expect(norm('<pre data-lang="nope"><code>a &lt; b</code></pre><pre><b>x</b><br>y</pre>')).toBe(
      '<pre class="code-block" data-lang="plain"><code>a &lt; b</code></pre><pre class="code-block" data-lang="plain"><code>x\ny</code></pre>'
    )
  })

  it('代码块语言：data-lang 优先，其次 pre / 内层 code 上的 language-xxx 类名（粘贴网页、Markdown 渲染结果）', () => {
    expect(norm('<pre class="language-js"><code>let a = 1</code></pre>')).toBe(
      '<pre class="code-block" data-lang="js"><code>let a = 1</code></pre>'
    )
    expect(norm('<pre><code class="language-ts">let a: string</code></pre>')).toBe(
      '<pre class="code-block" data-lang="typescript"><code>let a: string</code></pre>'
    )
    expect(norm('<pre class="language-py" data-lang="json"><code>1</code></pre>')).toBe(
      '<pre class="code-block" data-lang="json"><code>1</code></pre>'
    )
    expect(norm('<pre class="language-xyz"><code>1</code></pre>')).toBe(
      '<pre class="code-block" data-lang="plain"><code>1</code></pre>'
    )
  })

  it('代码块的规范结构固定为 pre > code > 文字（编辑区重建按这个形状取代码）', () => {
    const [block] = parseRich('<pre class="code-block" data-lang="js"><code>const a = 1\nb()</code></pre>')
    expect(block && block.t === 'el' && block.tag).toBe('pre')
    const codeEl = block && block.t === 'el' ? block.children[0] : undefined
    expect(codeEl && codeEl.t === 'el' && codeEl.tag).toBe('code')
    const codeText = codeEl && codeEl.t === 'el' ? codeEl.children[0] : undefined
    expect(codeText && codeText.t === 'text' ? codeText.v : undefined).toBe('const a = 1\nb()')
  })

  it('代码块可以以空行开头（存储读取不丢首行换行）', () => {
    const html = '<pre class="code-block" data-lang="plain"><code>\nfoo</code></pre>'
    expect(richToHtml(parseRich(html))).toBe(html)
  })

  it('编辑器部件形态的代码块只取代码正文', () => {
    const html =
      '<div class="code-block" contenteditable="false" data-lang="js"><div class="code-block__bar"><span>JavaScript</span><button data-copy-code>复制</button></div><pre class="code-block__pre"><code>let a = 1;\nlet b = 2;</code></pre></div>'
    expect(norm(html)).toBe(
      '<pre class="code-block" data-lang="js"><code>let a = 1;\nlet b = 2;</code></pre>'
    )
  })

  it('实体解码：常用命名 / 十进制 / 十六进制 / 未知原样；&nbsp; 归为普通空格', () => {
    expect(norm('<p>a&amp;b &lt;c&gt; &#20013;&#x6587; &unknown; x&nbsp;y</p>')).toBe(
      '<p>a&amp;b &lt;c&gt; 中文 &amp;unknown; x y</p>'
    )
  })

  it('输出转义：文本与属性值里的 < > & " 都转义', () => {
    expect(norm('<p title="&quot;x&quot;">1 &lt; 2 && "q"</p>')).toBe('<p>1 &lt; 2 &amp;&amp; "q"</p>')
  })

  it('零宽锚点字符剥除', () => {
    expect(norm('<p>a\u200Bb</p>')).toBe('<p>ab</p>')
  })

  it('编辑器 DOM 形态：空单元格的 <br> 占位、图片与代码块后的零宽落点都不进内容', () => {
    expect(norm('<table><tbody><tr><td><br></td><td>a<br></td></tr></tbody></table>')).toBe(
      '<table><tbody><tr><td></td><td>a<br></td></tr></tbody></table>'
    )
    expect(norm('<p>a</p><pre class="code-block" data-lang="js"><code>x</code></pre><p>\u200B</p>')).toBe(
      '<p>a</p><pre class="code-block" data-lang="js"><code>x</code></pre>'
    )
    expect(richToPlain(parseRich('<p><img data-slot="abcd1234">\u200Bafter</p>'))).toBe('{img:abcd1234}after')
  })
})

describe('解析与归一：结构', () => {
  it('可省略结束标签的元素自动闭合（li / p / td），游离结束标签忽略', () => {
    expect(norm('<ul><li>a<li>b</ul><p>one<p>two</p></div>')).toBe(
      '<ul><li>a</li><li>b</li></ul><p>one</p><p>two</p>'
    )
    expect(norm('<table><tr><td>1<td>2<tr><td>3</table>')).toBe(
      '<table><tbody><tr><td>1</td><td>2</td></tr><tr><td>3</td></tr></tbody></table>'
    )
  })

  it('表格：thead/tbody 归位，空单元格保留，colspan 白名单', () => {
    expect(
      norm(
        '<table><thead><tr><th>a</th><th></th></tr></thead><tbody><tr><td colspan="2" rowspan="999" border="1">1</td><td colspan="1"></td></tr></tbody></table>'
      )
    ).toBe(
      '<table><thead><tr><th>a</th><th></th></tr></thead><tbody><tr><td colspan="2">1</td><td></td></tr></tbody></table>'
    )
  })

  it('列表项内的多段落：首段直接作为条目内容，其余段落跟在后面', () => {
    expect(norm('<ul><li><p>a</p><p>b</p></li></ul>')).toBe('<ul><li>a<p>b</p></li></ul>')
  })

  it('直接挂在列表下的块级内容包成列表项', () => {
    expect(norm('<ul><p>a</p><ul><li>x</li></ul></ul>')).toBe(
      '<ul><li>a</li><li><ul><li>x</li></ul></li></ul>'
    )
  })

  it('引用里的裸行内内容包成段落；空引用丢弃', () => {
    expect(norm('<blockquote>quote</blockquote><blockquote></blockquote>')).toBe(
      '<blockquote><p>quote</p></blockquote>'
    )
  })

  it('有序列表的 start 只在非 1 时保留且必须是整数', () => {
    expect(
      norm('<ol start="3"><li>a</li></ol><ol start="1"><li>b</li></ol><ol start="x"><li>c</li></ol>')
    ).toBe('<ol start="3"><li>a</li></ol><ol><li>b</li></ol><ol><li>c</li></ol>')
  })

  it('行内元素包着块级时：块级上浮，其中的行内文本仍被包住', () => {
    expect(norm('<strong>a<div>b</div>c</strong>')).toBe(
      '<p><strong>a</strong></p><p><strong>b</strong></p><p><strong>c</strong></p>'
    )
    expect(norm('<a href="https://a.b"><div>card</div></a>')).toBe('<p><a href="https://a.b">card</a></p>')
  })

  it('段落里的块级把段落截开', () => {
    expect(norm('<p>a<div>b</div>c</p>')).toBe('<p>a</p><p>b</p><p>c</p>')
  })

  it('相邻文本与同类行内元素合并，空行内元素丢弃', () => {
    expect(norm('<p><b>a</b><b>b</b><i></i>c</p>')).toBe('<p><strong>ab</strong>c</p>')
  })

  it('行内代码只取文本，换行折成空格', () => {
    expect(norm('<p><code>a<br>b<span>c</span></code></p>')).toBe('<p><code>a bc</code></p>')
  })

  it('嵌套层级封顶：超深嵌套不抛错', () => {
    const deep = '<div>'.repeat(5000) + 'x' + '</div>'.repeat(5000)
    expect(norm(deep)).toBe('<p>x</p>')
  })

  it('注释 / doctype / 处理指令跳过，残缺标签丢弃，孤立的 < 当文本', () => {
    expect(norm('<!-- c --><!doctype html><?pi?><p>a <!-- not closed</p>')).toBe('<p>a </p>')
    expect(norm('<p>a < b</p>')).toBe('<p>a &lt; b</p>')
    expect(norm('<p>x</p><div class="unterminated')).toBe('<p>x</p>')
  })

  it('script 内容里的伪标签不影响解析，自闭合的 script 不吞后文', () => {
    expect(
      norm('<p>a</p><script>if (a</div>) { b = "</scr" + "ipt>" }</script><p>b</p><script src="x"/><p>c</p>')
    ).toBe('<p>a</p><p>b</p><p>c</p>')
  })

  it('script 在第一个 </script 处结束（与浏览器一致），其后的内容照常解析', () => {
    expect(norm('<script>"</script>"</script>x')).toBe('<p>"x</p>')
  })

  it('属性写法：双引号 / 单引号 / 无引号 / 布尔属性；引号内的 > 不结束标签', () => {
    const [node] = parseRichHtml(
      '<a data-a="1 > 0" data-b=\'two\' data-c=three hidden HREF="HTTPS://X"></a>'
    ) as unknown as Array<Record<string, unknown>>
    expect(node.attrs).toEqual({
      'data-a': '1 > 0',
      'data-b': 'two',
      'data-c': 'three',
      hidden: '',
      href: 'HTTPS://X'
    })
  })

  it('只闭合最近一层同名元素', () => {
    expect(norm('<strong>a<strong>b</strong>c</strong>')).toBe('<p><strong>a<strong>b</strong>c</strong></p>')
  })

  it('粘贴模式：折叠空白、去首尾空白、pre 开头的换行丢弃', () => {
    const pasted = parseRichHtml(
      '<div>\n  <p>\n    Hello   <b>world</b>\n  </p>\n  <pre>\nline1\nline2\n  </pre>\n</div>'
    )
    expect(richToHtml(normalizeRich(pasted, { collapseWs: true, paste: true }))).toBe(
      '<p>Hello <strong>world</strong></p><pre class="code-block" data-lang="plain"><code>line1\nline2</code></pre>'
    )
  })
})

describe('纯文本投影', () => {
  it('列表 / 嵌套列表 / 有序起始号 / 引用 / 代码块 / 表格 / 分割线', () => {
    const html =
      '<h2>标题</h2><ul><li>a<ol start="3"><li>b</li></ol></li><li>c</li></ul><blockquote><p>q1<br>q2</p></blockquote>' +
      '<pre class="code-block" data-lang="js"><code>if (x) {\n  y()\n}</code></pre>' +
      '<table><thead><tr><th>h1</th><th>h2</th></tr></thead><tbody><tr><td>a</td><td></td></tr></tbody></table><hr><p>end</p>'
    expect(richToPlain(parseRich(html))).toBe(
      [
        '标题',
        '- a',
        '  3. b',
        '- c',
        '> q1',
        '> q2',
        'if (x) {',
        '  y()',
        '}',
        'h1\th2',
        'a\t',
        '---',
        'end'
      ].join('\n')
    )
  })

  it('链接：显示文字与地址相同只留一份，否则「文字 (地址)」；行内代码还原反引号', () => {
    const html =
      '<p><a href="https://a.b">https://a.b</a> <a href="https://a.b">docs</a> <a href="mailto:a@b.c">mail</a> <code>ls -la</code> <code>a`b</code></p>'
    expect(richToPlain(parseRich(html))).toBe(
      'https://a.b docs (https://a.b) mail (mailto:a@b.c) `ls -la` ``a`b``'
    )
  })

  it('一个可见行对应一行文本：空段落与换行位置精确（共 5 个可见行 → 4 个换行）', () => {
    expect(richToPlain(parseRich('<p>a<br></p><p><br></p><p><br>b</p>'))).toBe('a\n\n\n\nb')
  })
})

describe('展示层变换', () => {
  it('dropFirstLine：段落 / 标题 / 引用 / 列表 / 代码块各丢第一行', () => {
    expect(richToHtml(dropFirstLine(parseRich('<p>title<br>rest</p><p>b</p>')))).toBe('<p>rest</p><p>b</p>')
    expect(richToHtml(dropFirstLine(parseRich('<h1>only</h1><p>b</p>')))).toBe('<p>b</p>')
    expect(richToHtml(dropFirstLine(parseRich('<p>only</p>')))).toBe('')
    expect(richToHtml(dropFirstLine(parseRich('<blockquote><p>q1<br>q2</p></blockquote>')))).toBe(
      '<blockquote><p>q2</p></blockquote>'
    )
    expect(richToHtml(dropFirstLine(parseRich('<ul><li>a<br>a2</li><li>b</li></ul>')))).toBe(
      '<ul><li>a2</li><li>b</li></ul>'
    )
    expect(richToHtml(dropFirstLine(parseRich('<ul><li>a<ul><li>x</li></ul></li></ul>')))).toBe(
      '<ul><li><ul><li>x</li></ul></li></ul>'
    )
    expect(
      richToHtml(dropFirstLine(parseRich('<pre class="code-block" data-lang="js"><code>l1\nl2</code></pre>')))
    ).toBe('<pre class="code-block" data-lang="js"><code>l2</code></pre>')
    expect(richToHtml(dropFirstLine(parseRich('<hr><p>b</p>')))).toBe('<p>b</p>')
    expect(richToHtml(dropFirstLine(parseRich('<table><tbody><tr><td>a</td></tr></tbody></table>')))).toBe(
      '<table><tbody><tr><td>a</td></tr></tbody></table>'
    )
  })

  it('clipRich：按字符数截断，只计文本', () => {
    const ast = parseRich('<p>hello <strong>world</strong></p><ul><li>item</li></ul>')
    const hit = clipRich(ast, 8)
    expect(hit.clipped).toBe(true)
    expect(richToPlain(hit.nodes)).toBe('hello wo')
    const miss = clipRich(ast, 100)
    expect(miss.clipped).toBe(false)
    expect(richToHtml(miss.nodes)).toBe(richToHtml(ast))
  })

  it('stripRichImages：行内图片剥掉，只含图片的段落与剥空的容器一并丢弃', () => {
    const ast = parseRich(
      '<p>文字 <img data-slot="aaaa1111"> 继续</p>' +
        '<p><img data-slot="bbbb2222"></p>' +
        '<p><strong><img data-slot="cccc3333"></strong></p>' +
        '<p>纯文字</p>'
    )
    expect(richToHtml(stripRichImages(ast))).toBe('<p>文字  继续</p><p>纯文字</p>')
    // 没有图片时原样返回（结构不变）
    expect(richToHtml(stripRichImages(parseRich('<p>a<br>b</p>')))).toBe('<p>a<br>b</p>')
  })

  it('replaceRichImageSlots / pruneRichImageSlots', () => {
    const html = '<p><img data-slot="aaaa1111"> and <img data-slot="bbbb2222"></p>'
    expect(replaceRichImageSlots(html, new Map([['aaaa1111', 'cccc3333']]))).toBe(
      '<p><img data-slot="cccc3333"> and <img data-slot="bbbb2222"></p>'
    )
    expect(pruneRichImageSlots(html, new Set(['bbbb2222']))).toBe('<p> and <img data-slot="bbbb2222"></p>')
  })
})

describe('类型层面的空值防护', () => {
  it('空输入得到空结果', () => {
    expect(richToHtml(plainToRich(''))).toBe('')
    expect(richToPlain([] as RichNode[])).toBe('')
    expect(parseRich('')).toEqual([])
    expect(dropFirstLine([])).toEqual([])
    expect(clipRich([], 10).clipped).toBe(false)
  })
})

describe('敏感标记（span.sm-secret）', () => {
  it('保留空敏感壳，允许编辑器插入区块后再输入内容', () => {
    expect(norm('<p><span class="sm-secret"></span></p>')).toBe('<p><span class="sm-secret"></span></p>')
  })

  it('归一后保留标记类名，纯文本投影仍是明文', () => {
    const html = '<p>密码：<span class="sm-secret">abc123</span></p>'
    expect(norm(html)).toBe(html)
    const ast = parseRich(html)
    expect(richToPlain(ast)).toBe('密码：abc123')
    expect(isRichFormatted(ast)).toBe(true)
  })

  it('标记与文字色/底色可叠加共存（类名都留在白名单里）', () => {
    const html = '<p><span class="sm-secret tc-red">x</span></p>'
    expect(norm(html)).toBe(html)
  })

  it('hasSecretMark / hasSecretNode 判定', () => {
    expect(hasSecretMark(undefined)).toBe(false)
    expect(hasSecretMark('<p>plain</p>')).toBe(false)
    expect(hasSecretMark('<p><span class="sm-secret">x</span></p>')).toBe(true)
    expect(hasSecretNode(parseRich('<p><span class="sm-secret">x</span></p>'))).toBe(true)
    expect(hasSecretNode(parseRich('<p>x</p>'))).toBe(false)
  })

  it('maskSecrets 把标记内文字换成遮罩占位，其余文字不动', () => {
    const ast = parseRich('<p>账号 a@b.com 密码 <span class="sm-secret">abc123</span></p>')
    const masked = richToPlain(maskSecrets(ast))
    expect(masked).toBe(`账号 a@b.com 密码 ${SECRET_MASK}`)
    expect(masked).not.toContain('abc123')
  })

  it('secretizeText 把每段文字包进标记（旧数据迁移），代码内容不参与', () => {
    const ast = parseRich('<p>a <strong>b</strong></p><pre class="code-block" data-lang="js"><code>x=1</code></pre>')
    const html = richToHtml(secretizeText(ast))
    expect(html).toContain('<span class="sm-secret">a </span>')
    expect(html).toContain('<span class="sm-secret">b</span>')
    expect(html).toContain('<code>x=1</code>')
    expect(html.match(/sm-secret/g)?.length).toBe(2)
    // 已是标记的节点不重复包
    expect(richToHtml(secretizeText(parseRich(html)))).toBe(html)
  })
})

describe('richToPieces（摘要按片段渲染）', () => {
  it('普通文字与敏感片段交替，换行与 richToPlain 一致', () => {
    const ast = parseRich(
      '<p>账号 a@b.com</p><p>密码 <span class="sm-secret">abc123</span> 别外传</p>'
    )
    const pieces = richToPieces(ast)
    expect(pieces).toEqual([
      { text: '账号 a@b.com\n密码 ', secret: false },
      { text: 'abc123', secret: true },
      { text: ' 别外传', secret: false }
    ])
    // 拼回去就是 richToPlain 的结果（同一套投影，只是切了片）
    expect(pieces.map((p) => p.text).join('')).toBe(richToPlain(ast))
  })

  it('没有敏感标记时只有一段普通文字', () => {
    expect(richToPieces(parseRich('<p>纯文本</p><ul><li>a</li></ul>'))).toEqual([
      { text: '纯文本\n- a', secret: false }
    ])
  })

  it('跨段落的敏感标记合并成一个片段（多行内容只显示一个遮罩，复制仍带换行）', () => {
    const ast = parseRich(
      '<p><span class="sm-secret">第一行</span></p>' +
        '<p><span class="sm-secret">第二行</span></p>' +
        '<p>结尾</p>'
    )
    const pieces = richToPieces(ast)
    expect(pieces).toEqual([
      { text: '第一行\n第二行', secret: true },
      { text: '\n结尾', secret: false }
    ])
    // 拼回去仍是同一套投影（换行没丢）
    expect(pieces.map((p) => p.text).join('')).toBe(richToPlain(ast))
  })

  it('列表符号这类块前缀不吞进遮罩（否则列表结构被一起藏掉）', () => {
    const ast = parseRich(
      '<ul><li><span class="sm-secret">甲</span></li><li><span class="sm-secret">乙</span></li></ul>'
    )
    expect(richToPieces(ast)).toEqual([
      { text: '- ', secret: false },
      { text: '甲', secret: true },
      { text: '\n- ', secret: false },
      { text: '乙', secret: true }
    ])
  })
})
