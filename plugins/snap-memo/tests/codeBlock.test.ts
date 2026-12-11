import { describe, expect, it } from 'vitest'
import { cleanCodeText, highlightCode, langHintFromClass, normalizeCodeLang } from '../src/core/codeBlock'

const plain = (lang: string, code: string) =>
  highlightCode(code, lang)
    .map((t) => t.text)
    .join('')

describe('代码块语言', () => {
  it('未知 / 缺失语言回退纯文本；已知别名（忽略大小写与首尾空白）映射到白名单', () => {
    expect(normalizeCodeLang('js')).toBe('js')
    expect(normalizeCodeLang('nope')).toBe('plain')
    expect(normalizeCodeLang(undefined)).toBe('plain')
    expect(normalizeCodeLang('constructor')).toBe('plain')
    expect(normalizeCodeLang('ts')).toBe('typescript')
    expect(normalizeCodeLang(' JavaScript ')).toBe('js')
    // 别名表被人改坏、指向不存在的键时不能漏出去
    expect(normalizeCodeLang('constructor')).toBe('plain')
  })

  it('langHintFromClass：从 language-xxx / lang-xxx 类名取语言，别名收敛到白名单', () => {
    expect(langHintFromClass('language-js')).toBe('js')
    expect(langHintFromClass('foo language-ts bar')).toBe('typescript')
    expect(langHintFromClass('lang-python')).toBe('python')
    expect(langHintFromClass('LANG-csharp')).toBe('csharp')
    expect(langHintFromClass('language-c++')).toBe('cpp')
    // 认不出的语言、与语言无关的类名：不给提示（调用方回退 plain）
    expect(langHintFromClass('language-xyz')).toBeUndefined()
    expect(langHintFromClass('code-block editing')).toBeUndefined()
    expect(langHintFromClass(undefined)).toBeUndefined()
  })

  it('cleanCodeText：换行统一、只去块尾的空白与换行、保留开头与行尾空白', () => {
    expect(cleanCodeText('a\r\nb\rc\n\n')).toBe('a\nb\nc')
    expect(cleanCodeText('line  \nnext\n  \n')).toBe('line  \nnext')
    expect(cleanCodeText('\nfoo')).toBe('\nfoo')
  })
})

describe('轻量语法着色', () => {
  it('各语言着色后拼回原文不变', () => {
    const code = `// comment\nconst url = 'http://a.b/x'\nlet n = 42.5 /* block\ncomment */\n# not a comment in js\nif (x < 3) return "s\\"q"`
    for (const lang of ['js', 'python', 'bash', 'sql', 'css', 'json', 'go', 'plain']) {
      expect(plain(lang, code), lang).toBe(code)
    }
  })

  it('纯文本与空代码不着色', () => {
    expect(highlightCode('const x = 1', 'plain')).toEqual([{ text: 'const x = 1', cls: '' }])
    expect(highlightCode('', 'js')).toEqual([])
  })

  it('关键字 / 字符串 / 数字 / 行注释分别着色，URL 里的 // 不是注释', () => {
    const tokens = highlightCode(`const url = "http://a.b" // note`, 'js')
    expect(tokens).toEqual([
      { text: 'const', cls: 'tok-kw' },
      { text: ' url = ', cls: '' },
      { text: '"http://a.b"', cls: 'tok-str' },
      { text: ' ', cls: '' },
      { text: '// note', cls: 'tok-com' }
    ])
    expect(highlightCode('return 3.14', 'js').map((t) => t.cls)).toEqual(['tok-kw', '', 'tok-num'])
  })

  it('块注释可以跨行', () => {
    expect(highlightCode('/* a\nb */ x', 'js')).toEqual([
      { text: '/* a\nb */', cls: 'tok-com' },
      { text: ' x', cls: '' }
    ])
  })

  it('bash 的 # 是注释、// 不是；css 的颜色值不是注释', () => {
    expect(highlightCode('# install\necho http://a.b', 'bash').map((t) => t.cls)).toEqual([
      'tok-com',
      '',
      'tok-kw',
      ''
    ])
    expect(highlightCode('color: #fff; // c', 'css').map((t) => t.cls)).toEqual(['tok-kw', '', 'tok-com'])
  })

  it('SQL 关键字大小写不敏感', () => {
    expect(highlightCode('SELECT * FROM t', 'sql').map((t) => t.cls)).toEqual(['tok-kw', '', 'tok-kw', ''])
  })

  it('超长代码跳过着色', () => {
    const big = 'const x = 1;\n'.repeat(6000)
    expect(highlightCode(big, 'js')).toEqual([{ text: big, cls: '' }])
  })
})
