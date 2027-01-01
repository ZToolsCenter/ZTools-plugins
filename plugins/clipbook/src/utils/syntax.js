import { createLowlight } from 'lowlight'
import javascript from 'highlight.js/lib/languages/javascript'
import typescript from 'highlight.js/lib/languages/typescript'
import python from 'highlight.js/lib/languages/python'
import java from 'highlight.js/lib/languages/java'
import c from 'highlight.js/lib/languages/c'
import cpp from 'highlight.js/lib/languages/cpp'
import csharp from 'highlight.js/lib/languages/csharp'
import go from 'highlight.js/lib/languages/go'
import rust from 'highlight.js/lib/languages/rust'
import kotlin from 'highlight.js/lib/languages/kotlin'
import swift from 'highlight.js/lib/languages/swift'
import php from 'highlight.js/lib/languages/php'
import ruby from 'highlight.js/lib/languages/ruby'
import sql from 'highlight.js/lib/languages/sql'
import json from 'highlight.js/lib/languages/json'
import xml from 'highlight.js/lib/languages/xml'
import css from 'highlight.js/lib/languages/css'
import yaml from 'highlight.js/lib/languages/yaml'
import ini from 'highlight.js/lib/languages/ini'
import bash from 'highlight.js/lib/languages/bash'
import powershell from 'highlight.js/lib/languages/powershell'
import dockerfile from 'highlight.js/lib/languages/dockerfile'
import markdown from 'highlight.js/lib/languages/markdown'
import diff from 'highlight.js/lib/languages/diff'

const parser = createLowlight({
  javascript, typescript, python, java, c, cpp, csharp, go, rust, kotlin, swift, php,
  ruby, sql, json, xml, css, yaml, ini, bash, powershell, dockerfile, markdown, diff
})

// 只取语法树的文本和高亮类名，交给 Vue 转义。保留原始换行，行号不混入复制内容。
export function highlight(segment, lang) {
  const rows = [[]]
  function append(text, color) {
    for (const [value] of text.matchAll(/[^\r\n]+|\r\n?|\n/g)) {
      rows.at(-1).push({ value, color })
      if (/^[\r\n]/.test(value)) rows.push([])
    }
  }
  function visit(node, inherited = '') {
    if (node.type === 'text') return append(node.value, inherited)
    const color = node.properties?.className?.join(' ') || inherited
    for (const child of node.children) visit(child, color)
  }
  if (lang === 'plaintext') append(segment, '')
  else visit(parser.highlight(lang === 'vue' ? 'xml' : lang, segment))
  if (!rows.at(-1).length) rows.pop()
  return rows
}
