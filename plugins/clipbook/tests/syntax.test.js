import test from 'node:test'
import assert from 'node:assert/strict'
import { classifyText } from '../src/utils/classifyText.js'
import { language, languages } from '../src/utils/previewCode.js'
import { highlight } from '../src/utils/syntax.js'

test('常见开发语言和配置在代码分类中识别，预览保留原文', () => {
  for (const [lang, text] of Object.entries({
    javascript: 'const count = 3;', typescript: 'interface Profile { name: string }',
    python: 'def add(a, b):\r\n    return a + b', java: 'public class Demo { }',
    markdown: '# Example\n- Task', ruby: 'def hello\n  puts "hi"\nend',
    c: '#include <stdio.h>', cpp: '#include <iostream>', csharp: 'using System;',
    go: 'package main\nfunc main() {}', rust: 'fn main() { println!("hi"); }',
    kotlin: 'fun main() { println("Hi") }', swift: 'func count() -> Int { return 1 }',
    php: '<?php echo 1;', sql: 'SELECT title FROM notes;', json: '{"a": 1}',
    xml: '<div>文字</div>', vue: '<template><p>{{ title }}</p></template>',
    css: '.card { color: red; }', yaml: 'server:\n  port: 8080', ini: '[server]\nport=8080',
    bash: 'npm run build', powershell: 'Get-ChildItem -File',
    dockerfile: 'FROM node:22\nWORKDIR /app\nCOPY . .', diff: 'diff --git a/a.js b/a.js'
  })) {
    assert.equal(classifyText(text).kind, 'code', lang)
    assert.equal(language(text), lang, text)
    assert.equal(highlight(text, lang).flat().map(part => part.value).join(''), text)
  }
})

test('所有可选语法均可加载，标签、空行和换行符作为文本保留', () => {
  const source = '<script>alert(1)</script>\r\n\r\nconst value = "中文"\n'
  for (const lang of Object.keys(languages)) {
    const rows = highlight(source, lang)
    assert.equal(rows.length, 3, lang)
    assert.equal(rows.flat().map(part => part.value).join(''), source, lang)
  }
})
