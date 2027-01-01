// 限制格式化范围，避免深嵌套输入膨胀；保留数字和字符串的原始字面值。
export function prettyJson(source) {
  if (source.length > 65536 || !/^\s*[\[{]/.test(source)) return ''
  try { JSON.parse(source) } catch { return '' }
  let depth = 0, result = ''
  const newline = () => '\n' + '  '.repeat(depth)
  for (const [token] of source.matchAll(/"(?:\\.|[^"\\])*"|[^\s"]/g)) {
    if (token === '{' || token === '[') {
      if (++depth > 48) return ''
      result += token + newline()
    } else if (token === '}' || token === ']') {
      depth--
      result += newline() + token
    } else if (token === ',') result += ',' + newline()
    else result += token === ':' ? ': ' : token
    if (result.length > 262144) return ''
  }
  return result
}

export const languages = {
  javascript: 'JavaScript', typescript: 'TypeScript', python: 'Python', java: 'Java',
  c: 'C', cpp: 'C++', csharp: 'C#', go: 'Go', rust: 'Rust', kotlin: 'Kotlin',
  swift: 'Swift', php: 'PHP', ruby: 'Ruby', sql: 'SQL', json: 'JSON', xml: 'HTML / XML',
  vue: 'Vue', css: 'CSS', yaml: 'YAML', ini: 'INI', bash: 'Shell', powershell: 'PowerShell',
  dockerfile: 'Dockerfile', markdown: 'Markdown', diff: 'Diff', plaintext: '纯文本'
}

const aliases = new Map(Object.entries({
  js: 'javascript', jsx: 'javascript', ts: 'typescript', tsx: 'typescript', py: 'python',
  'c++': 'cpp', 'c#': 'csharp', cs: 'csharp', rs: 'rust', html: 'xml', yml: 'yaml',
  shell: 'bash', sh: 'bash', ps1: 'powershell', rb: 'ruby', md: 'markdown', kt: 'kotlin'
}))
const patterns = [
  ['markdown', /^#{1,6} .*\n/],
  ['ruby', /^(?:def \w+|require ['"]|puts )[\s\S]*\nend\b/],
  ['diff', /^(?:diff --git |@@ -\d)/],
  ['dockerfile', /^FROM \S+.*\n/i],
  ['php', /<\?php|\$\w+->/],
  ['vue', /<(?:template|script setup)\b|\bv-(?:if|for|model|bind)=/],
  ['xml', /^<(?:[a-z!?]|\/\w)/i],
  ['ini', /^\[[\w.-]+\]\s*\n/],
  ['sql', /^(?:select|insert into|update|delete from|create table|alter table|drop table|with \w+ as)\b/im],
  ['powershell', /^(?:\$(?:env:|\w+\s*=)|(?:Get|Set|New|Remove|Write|Invoke|Select|Where|ForEach|Out|ConvertTo|Start)-[A-Z])/m],
  ['swift', /^import (?:Foundation|SwiftUI)/m],
  ['python', /^(?:#!.*python|(?:async )?def |from \S+ import |import [\w.]+(?: as \w+)?$|print\(|(?:class|if|for|while|elif) .*:$)/m],
  ['bash', /^(?:#!.*sh\b|npm |yarn |pnpm |bun |git |npx |curl |wget |docker |pip3? |echo |printf |(?:export )?[A-Z_]\w*=)/m],
  ['rust', /^(?:(?:pub )?fn |use \w+::|let mut |impl )|println!\(/m],
  ['swift', /^(?:(?:public |private )?func .*->|(?:let|var) \w+:\s*(?:Int|String|Bool)\b)/m],
  ['go', /^(?:package main|func \w+\(|fmt\.\w+)|\s:=\s/m],
  ['kotlin', /\bfun \w+\(|^(?:val |import kotlin\.)/m],
  ['csharp', /^(?:using \w+|namespace [\w.]+[ ;{])|Console\.Write|public (?:record|sealed class) /m],
  ['cpp', /std::|^#include\s*<(?:iostream|vector|string|map|algorithm)>|using namespace std/m],
  ['c', /^(?:#include|(?:int|void|char|double|float) [*\w]+[ (;\[])|printf\(/m],
  ['java', /^(?:package [\w.]+;|import java[x]?\.|(?:public|private|protected) (?:static |final )*(?:class|void|String|int|interface) )|System\.out\./m],
  ['typescript', /\b(?:interface|enum|type) \w+|(?:\w|\))\s*:\s*(?:string|number|boolean|unknown|never|void)\b|^(?:const|let|var) \w+:\s*\w+/m],
  ['css', /^(?:@(?:media|keyframes|import|supports)|[.#][\w-]+.*\{|[\w-]+\s*:\s*[^;]+;$|[a-z]+\s*\{[^}]*:[^}]*;)/im],
  ['yaml', /^[\w.-]+:(?:\s|$)/],
  ['ruby', /^(?:def \w+|require ['"]|puts )/m],
  ['javascript', /\b(?:const|let|var|function|export|import|await|console|return|class|async|new|if|for)\b|=>|\.\w+\(/]
]

export function language(source) {
  const sample = source.slice(0, 2048).trim()
  const fence = sample.match(/^(?:\x60{3}|~~~)\s*([\w+#-]+)/)?.[1].toLowerCase()
  if (fence) return aliases.get(fence) || (Object.hasOwn(languages, fence) ? fence : 'markdown')
  if (source.length <= 2048 && /^[\[{]/.test(sample)) {
    try { JSON.parse(sample); return 'json' } catch { /* 非 JSON，继续识别 */ }
  }
  const prefix = sample.replace(/^[ \t]+/gm, '')
  return patterns.find(([, pattern]) => pattern.test(prefix))?.[0] || 'plaintext'
}
