import { toRaw } from 'vue'

export const TEXT_SCAN_LIMIT = 2048
const MAX_LINES = 12
const PLAIN = { kind: 'text' }
const CODE = { kind: 'code' }
const cache = new WeakMap()

// 只接受完整地址。URL 构造器本身会容忍缺失的斜杠、反斜杠和换行。
function classifyLink(text) {
  if (!/^https?:\/\/[^/]/i.test(text) || /[\s\\\x00-\x1f\x7f]/.test(text)) return
  if (/[,，;；]https?:\/\//i.test(text)) return
  try {
    const { hostname, host } = new URL(text)
    return { kind: 'link', hostname, host }
  } catch {
    return
  }
}

function isJson(text) {
  if (!(text.startsWith('{') && text.endsWith('}')) &&
      !(text.startsWith('[') && text.endsWith(']'))) return false
  try {
    JSON.parse(text)
    return true
  } catch {
    return false
  }
}

// 要求多个语法特征同时出现，避免仅凭关键字、标点或文件名判断。
const codePatterns = [
  // 带有明确语法标记的声明、配置与脚本。
  /^(?:ALTER TABLE \S+ (?:ADD|DROP|ALTER) |DROP TABLE \S+;)/i,
  /^(?:public |private |internal |export )?(?:interface|enum|struct|namespace|record|trait) [\w.]+[^;{}]*\{/,
  /^(?:public |private |suspend )?fun \w+\s*\([^)]*\)\s*(?::[\w<>? ]+)?\s*[{=]/,
  /^(?:public |private )?func \w+\s*\([^)]*\)\s*->\s*\w+\s*\{/,
  /^(?:using [\w.]+;|package [\w.]+;|package main$|import (?:java|javax|kotlin)\.[\w.*]+;?$)/,
  /^(?:let|const|var|val) \w+\s*:\s*[\w<>,[\] |?]+\s*=\s*\S+/,
  /^(?:fn \w+\(|impl \w+ \{|(?:console|fmt)\.\w+\(|(?:const )?[\w:]+<\w+> \w+[;=])/,
  /^(?:<\?xml\s+version=|<!DOCTYPE html|<script setup\b|<!--.*-->)/i,
  /^(?:\$[\w]+\s*=\s*['"$\d]|(?:export )?[A-Z_]\w*=\S+|(?:echo|printf) ['"$]|docker (?:build|compose|run) )/,
  /^(?:diff --git a\/|@@ -\d+(?:,\d+)? \+\d+(?:,\d+)? @@)/,
  // 声明和导入
  /^(?:`{3,}|~{3,}) ?[\w.+#-]+$/,
  /^(?:export )?(?:const|let|var|val|using|let mut) (?:[a-zA-Z_$][\w$]*|\{[^}]+\}|\[[^\]]+\]) ?(?::[^=]+)?=(?![=>]) ?\S/,
  /^(?:export (?:default )?)?(?:async )?function\b(?: ?\*)?(?: [\w$]+)? ?\([^)]*\) ?\{/,
  /^(?:async )?def \w+ ?\([^)]*\) ?(?:-> ?[^:]+)?:/,
  /^(?:(?:public|private|abstract|final|sealed|export|default|data|pub) )*(?:class|interface|enum|struct|namespace|record) [\w$]+[^;{}]*\{/,
  /^(?:export )?type [\w$]+(?:<[^>]+>)? ?= ?\S/,
  /^(?:import|export) [^;]+ from ['"][^'"]+['"];?/,
  /^import (?:['"][^'"]+['"]|(?:static )?[\w$.]+\.\*?\w*;|[\w.]+(?: as \w+)?$)/,
  /^from [\w.]+ import (?:\w+|\*|\()/,
  /^class \w+(?:\([^)]*\))? ?:/,
  /^(?:async )?(?:for \w+(?:, ?\w+)* in |(?:if|elif|while|with|except) ).+:|^(?:try|except|finally|else):$/,
  /^(?:if|while|for|switch|catch|else if) ?\([^)]+\).*?(?:\{|\b(?:return|throw) [^;]+;)|^(?:try|finally|else|do) ?\{/,
  /^(?:pub )?(?:async )?(?:func|fn|fun) (?:\([^)]+\) )?\w+(?:<[^>]+>)? ?\([^)]*\)[^;{}]*\{/,
  /^(?:[\w$]+, )?[\w$]+ ?:= ?\S/,
  /^#\s*(?:include ?[<"][\w./+-]+[>"]|define \w+ \S)|^#!\/(?:usr\/)?bin\/\S+/,
  /^(?:package|using) [\w.]+;|^use [\w:]+::[^;]+;/,
  /^(?:(?:public|private|protected|static|async|final|const|virtual|override|inline|unsigned|extern|readonly) )*(?:void|bool|boolean|int|long|short|float|double|char|string|auto|byte|[A-Z]\w*|std::\w+)(?:<[^;{}=]+>)?(?:\[\]|[&*?])? [\w$]+ ?(?:[=;]|\([^)]*\) ?(?:const )?[{;])/,
  // 调用、表达式、短语句
  /^(?:return|throw|yield|await) (?:[^;]+;|(?:new )?[\w$.]+\(.*\)|\S+ (?:[+*/%-]|[!=<>]=?|&&|\|\|) \S+|(?:true|false|null|undefined|None|True|False)$)/,
  /^(?:async )?(?:\([^)]*\)|[\w$]+) ?=> ?\S/,
  /^(?:[\w$]+\.)+[\w$]+\s*\(.*\)|^\.[\w$]+\(.*(?:=>|\))/,
  /^(?:print|printf|println|alert|require|fetch|echo|var_dump|print_r|dump|len|range|setTimeout|setInterval|assert|describe|it|test|useEffect|ref|computed)\s*\(.*\)/,
  /^[a-zA-Z_$][\w$]*\((?:.*\);|['"`][^)]*\)$|.*=>|(?:[\w$.]+(?:, ?[\w$.]+)*)?\)$)/,
  /^(?:[\w$.]+(?:\[[^\]]+\])?) ?(?:[+*/%-]?=)(?!=|>) ?(?:[\w$.]+\(|(?:await |new |lambda )\S|["'`[{]|.+;\s*$)/,
  /^(?:[\w$.]+(?:\+\+|--)|(?:break|continue|return));$/,
  /^[a-zA-Z_$][\w$.]* ?= ?[\w.]+ ?(?:[+*/%-]|[!=]=|&&|\|\|) ?[\w.]+$/,
  /^(?:std::)?(?:cout|cerr|cin) ?(?:<<|>>)|^<\?php\b|^\$\w+->\w+\(/,
  // HTML、组件模板和样式
  /^<!(?:doctype html|--.*--)>|^<\?xml\b/i,
  /^<[\w:-]+(?: [^<>]*)?\/?>(?:.*<\/[\w:-]+>|$)|^<[\w:-]+ [^<>]*=(?:['"{]|\S+\/>)/,
  /^@(?:media|supports|keyframes|font-face)\b.*\{|^@(?:import|use) ['"][^'"]+['"];?/,
  /^(?:--)?[a-z][\w-]*: ?(?:#[\da-f]{3,8}|[\d.]+(?:px|rem|em|%|vh|vw)|(?:var|rgba?|calc)\(.+\)|[\w-]+(?: [\w.-]+)*);$/i,
  // 命令行、环境变量和 PowerShell
  /^(?:(?:npm|pnpm|yarn|bun) install|npm (?:i|ci)|go mod tidy|cargo build)$/,
  /^(?:npm (?:i|install|uninstall)|(?:pnpm|yarn|bun) (?:add|install|remove)|pip3? install|cargo (?:add|run)|go (?:get|run)|docker (?:run|build|pull|compose)|git (?:clone|checkout|add|commit|switch)|npx|python3?|node) [\w@./:-]+(?: (?:[\w@./:=~-]+|"[^"]*"|'[^']*'))*$/,
  /^(?:curl|wget) (?:-\S+ )*(?:https?:\/\/|-[A-Z] )|^\$ (?:cd|ls|echo|sudo|git|npm) \S/,
  /^(?:Get|Set|New|Remove|Write|Invoke|Select|Where|ForEach|Out|ConvertTo|Start)-[A-Z]\w*(?: |$)/,
  /^(?:export )?[A-Z_][A-Z_\d]+=\S+|^\$[\w:]+ ?= ?\S|^echo ["'$`]/,
  /^(?:npm|pnpm|yarn|bun) run [\w@./:-]+(?: --?.*)?;?$/,
  /^git (?:status|diff|log|pull|push|fetch|branch)(?: --?.*)?$/
]

// 跨行的函数签名、选择器和脚本片段，单独一行常常没有足够的特征。
const blockPatterns = [
  /^(?:export (?:default )?)?(?:async )?(?:function\b|def |fn |func |fun )[^;{}(]*\([^)]*\) ?(?:-> [^:]+:|[:{])/,
  /^(?:[.#][\w-]|[a-z*])[^{};]*\{ ?[\w-]+: ?[^{};]+[;}]/i,
  /^<\w[\w:-]*\b[^>]*>.*<\/[\w:-]+>/,
  /^\{ ?(?:[\w$]+|'[^']+') ?: ?(?:['"`]|[\w$]+ ?[,}]|\[|\{)/,
  /^[\w$.]+\([^;]*\) ?=>/
]

const sqlPatterns = [
  /^select (?:\d+|[\w.]+\([^;]*\));?$/i,
  /^(?:select [^;]+? from|delete from) (?:\(|[^ ;]+(?:$|;| (?:as|where|join|left|right|inner|outer|group|order|limit|union)\b))/i,
  /^insert into [^;]+?\b(?:values ?\(|select )/i,
  /^update \S+ set [\w.]+ ?=/i,
  /^create table [^ (]+ ?\(/i
]

/** 分类只读取有界前缀，链接和 JSON 必须能验证全文。 */
export function classifyText(content) {
  if (typeof content !== 'string' || !content) return PLAIN
  const prefix = content.slice(0, TEXT_SCAN_LIMIT).trim()
  if (content.length <= TEXT_SCAN_LIMIT) {
    const link = classifyLink(prefix)
    if (link) return link
    if (isJson(prefix)) return CODE
  }

  // 折叠行内空白后再匹配，长缩进不会让相邻的可选空白反复回溯。
  const lines = prefix.split(/\r\n?|\n/).map(line => line.trim().replace(/\s+/g, ' '))
    .filter(line => line && !/^(?:\/\/|\/\*|\* |\*\/|# |-- )/.test(line)).slice(0, MAX_LINES)
  if (lines.some(line => codePatterns.some(pattern => pattern.test(line)))) return CODE
  if (/^#{1,6} /.test(prefix) && /\n(?:[-*] |#{1,6} |\x60{3})/.test(prefix)) return CODE
  if (lines.length > 1 && (
    (/^(?:def \w+|require ['"]|puts )/.test(lines[0]) && lines.includes('end')) ||
    lines.filter(line => /^[a-zA-Z_][\w.-]*:(?: |$)/.test(line)).length >= 2 ||
    (/^\[[\w.-]+\]$/.test(lines[0]) && /^[\w.-]+ ?=/.test(lines[1])) ||
    (/^FROM \S+/i.test(lines[0]) && lines.some(line => /^(?:RUN|CMD|COPY|WORKDIR|EXPOSE) /i.test(line))) ||
    (/^WITH \w+ AS ?\(/i.test(lines[0]) && lines.some(line => /^select /i.test(line)))
  )) return CODE
  const statement = lines.join(' ')
  if (blockPatterns.some(pattern => pattern.test(statement))) return CODE
  if (lines.length > 1 && lines.filter(line => /^(?:[\w.]+ ?= ?[^=]|[\w.]+\(.*\)$|(?:return|import) \w+|["']?[\w-]+["']?: .+[,;]$)/.test(line)).length >= 2) return CODE
  return sqlPatterns.some(pattern => pattern.test(statement)) ? CODE : PLAIN
}

// 历史过滤取得原对象，Vue 列表取得代理；共用缓存，不把分类写入收藏快照。
export function getTextCategory(item) {
  if (item.type !== 'text') return PLAIN
  const content = item.content
  const key = toRaw(item)
  const previous = cache.get(key)
  if (previous && previous.content === content) return previous.category
  const category = classifyText(content)
  cache.set(key, { content, category })
  return category
}
