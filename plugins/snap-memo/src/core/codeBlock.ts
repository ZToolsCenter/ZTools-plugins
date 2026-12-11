/**
 * 代码块（纯函数）：语言白名单与轻量语法着色。
 * 存储形态为 `<pre class="code-block" data-lang="x"><code>原文</code></pre>`（见 core/richContent.ts）；
 * 编辑器与列表展示共用这里的语言表与着色结果，各自再包一层外观。
 */

/** 代码块语言白名单：键为存储值，值为界面显示名。未知语言按纯文本（plain）保存。 */
export const CODE_LANGS: Record<string, string> = {
  plain: '纯文本',
  html: 'HTML',
  css: 'CSS',
  js: 'JavaScript',
  typescript: 'TypeScript',
  json: 'JSON',
  xml: 'XML',
  php: 'PHP',
  sql: 'SQL',
  bash: 'Bash',
  python: 'Python',
  java: 'Java',
  go: 'Go',
  c: 'C',
  cpp: 'C++',
  csharp: 'C#',
  ruby: 'Ruby',
  rust: 'Rust',
  yaml: 'YAML',
  markdown: 'Markdown'
}

/** 语言键的展示顺序（弹窗下拉用）。 */
export const CODE_LANG_KEYS: string[] = Object.keys(CODE_LANGS)

/** 白名单之外常见的语言写法（highlight.js / Markdown 的习惯）→ 白名单键。 */
const LANG_ALIASES: Record<string, string> = {
  javascript: 'js',
  ts: 'typescript',
  sh: 'bash',
  shell: 'bash',
  zsh: 'bash',
  py: 'python',
  'c++': 'cpp',
  'c#': 'csharp',
  cs: 'csharp',
  md: 'markdown',
  yml: 'yaml',
  rb: 'ruby',
  rs: 'rust',
  golang: 'go',
  txt: 'plain',
  text: 'plain'
}

/** 语言名（忽略大小写）→ 白名单键；不在白名单也不是已知别名返回 undefined。 */
function whitelistKeyOf(name: string): string | undefined {
  const key = name.toLowerCase()
  if (Object.prototype.hasOwnProperty.call(CODE_LANGS, key)) return key
  const alias = LANG_ALIASES[key]
  return alias && Object.prototype.hasOwnProperty.call(CODE_LANGS, alias) ? alias : undefined
}

/** 把任意语言值收敛到白名单内（已知别名如 ts / sh / javascript 照常映射；认不出回退 plain）。 */
export function normalizeCodeLang(lang: string | undefined | null): string {
  return lang ? (whitelistKeyOf(String(lang).trim()) ?? 'plain') : 'plain'
}

/**
 * 从 class 属性里取语言提示：`language-xxx` / `lang-xxx`（网页、Markdown 渲染出来的代码块都这么标）。
 * 收敛到白名单键；没有提示或认不出返回 undefined（调用方回退 plain）。
 */
export function langHintFromClass(cls: string | undefined | null): string | undefined {
  for (const token of (cls ?? '').split(/\s+/)) {
    const m = /^(?:language|lang)-([\w#+-]+)$/i.exec(token)
    if (!m) continue
    const key = whitelistKeyOf(m[1]!)
    if (key) return key
  }
  return undefined
}

/**
 * 代码块正文规范化：换行统一为 \n，去掉结尾的换行与空白（块尾空白不可见）；
 * 开头紧随标签的换行是否丢弃由调用方决定。
 */
export function cleanCodeText(code: string): string {
  return String(code ?? '')
    .replace(/\r\n?/g, '\n')
    .replace(/[\t \n]+$/, '')
}

/** 各语言的关键词表（缺省用 _default）；只做轻量识别，不追求完整语法。 */
const KEYWORDS: Record<string, string> = {
  _default:
    'if|else|elseif|for|foreach|while|do|switch|case|break|continue|return|function|class|new|public|private|protected|static|const|var|let|this|true|false|null|try|catch|finally|throw|echo|print|import|from|export|default|async|await',
  php: 'if|else|elseif|for|foreach|while|switch|case|break|continue|return|function|class|interface|trait|new|public|private|protected|static|const|abstract|final|extends|implements|namespace|use|echo|print|true|false|null|try|catch|finally|throw|array|as|isset|unset',
  sql: 'select|from|where|insert|into|values|update|set|delete|create|table|alter|drop|join|left|right|inner|outer|on|group|by|order|having|limit|as|and|or|not|null|distinct|count|sum|avg',
  python:
    'def|class|if|elif|else|for|while|in|not|and|or|return|import|from|as|try|except|finally|with|lambda|None|True|False|pass|break|continue|yield|self',
  bash: 'if|then|else|elif|fi|for|do|done|while|case|esac|function|echo|cd|export|local|return|sudo|apt|yum|docker',
  css: 'color|background|display|margin|padding|width|height|font|border|position|absolute|relative|flex|grid|none|block|inline|solid|px|rem|em',
  ruby: 'def|end|if|elsif|else|unless|while|until|for|do|begin|rescue|class|module|return|self|nil|true|false|yield|require|attr',
  go: 'func|package|import|if|else|for|range|switch|case|default|return|var|const|type|struct|interface|map|chan|go|defer|select|break|continue|nil|true|false',
  rust: 'fn|let|mut|if|else|match|loop|while|for|in|return|struct|enum|impl|trait|use|pub|mod|const|static|true|false|self|Self'
}

/** 行注释起始符：多数语言只有 //；bash/python/ruby/yaml 用 #；php/go/rust 两者都有。 */
const LINE_COMMENTS: Record<string, string[]> = {
  bash: ['#'],
  python: ['#'],
  ruby: ['#'],
  yaml: ['#'],
  php: ['//', '#'],
  go: ['//'],
  rust: ['//']
}

export interface CodeToken {
  text: string
  /** 空串为普通文本；其余为着色类名（tok-kw 关键字 / tok-com 注释 / tok-str 字符串 / tok-num 数字）。 */
  cls: '' | 'tok-kw' | 'tok-com' | 'tok-str' | 'tok-num'
}

/** 超过该长度的代码块跳过着色（见 highlightCode）。 */
const HIGHLIGHT_MAX_CHARS = 50_000

/**
 * 轻量语法着色：把代码拆成带类名的 token 序列（调用方负责转义后输出）。
 * 注释与字符串不跨行；纯文本语言原样返回单个 token。
 */
export function highlightCode(code: string, lang: string): CodeToken[] {
  const key = normalizeCodeLang(lang)
  if (key === 'plain' || !code) return code ? [{ text: code, cls: '' }] : []
  // 超长代码不着色：正则在病态输入（大量未闭合的 /* 或引号）下会退化为平方级扫描
  if (code.length > HIGHLIGHT_MAX_CHARS) return [{ text: code, cls: '' }]
  // `//` 注释排除 URL 里紧跟冒号的情形（http://x 不是注释）；`#` 注释要求前面不是字母数字（CSS 的 #fff、C 的 #include 不算）
  const commentAlt = (LINE_COMMENTS[key] ?? ['//'])
    .map((c) => (c === '//' ? '(?<!:)\\/\\/[^\\n]*' : '(?<![\\w!])#[^\\n]*'))
    .join('|')
  const kw = KEYWORDS[key] ?? KEYWORDS._default!
  const re = new RegExp(
    `${commentAlt}|\\/\\*[\\s\\S]*?\\*\\/|"(?:[^"\\n]|\\\\[\\s\\S])*"?|'(?:[^'\\n]|\\\\[\\s\\S])*'?|\\b\\d+(?:\\.\\d+)?\\b|\\b(?:${kw})\\b`,
    key === 'sql' ? 'gi' : 'g'
  )
  const tokens: CodeToken[] = []
  let last = 0
  for (const m of code.matchAll(re)) {
    const idx = m.index ?? 0
    if (idx > last) tokens.push({ text: code.slice(last, idx), cls: '' })
    const t = m[0]
    let cls: CodeToken['cls'] = 'tok-kw'
    if (t.startsWith('/*') || t.startsWith('//') || t.startsWith('#')) cls = 'tok-com'
    else if (t.startsWith('"') || t.startsWith("'")) cls = 'tok-str'
    else if (/^\d/.test(t)) cls = 'tok-num'
    tokens.push({ text: t, cls })
    last = idx + t.length
  }
  if (last < code.length) tokens.push({ text: code.slice(last), cls: '' })
  return tokens
}
