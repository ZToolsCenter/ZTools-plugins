import assert from 'node:assert/strict'
import test from 'node:test'
import { setMarkdownTask } from '../../src/markdown-tasks.js'

test('勾选嵌套任务仅修改目标标记，代码块和正文原样保留', () => {
  const markdown = '# 标题\n\n* [ ] 第一项\n  - [x] 子任务\n  - [ ] 第二项\n\n```md\n- [ ] 代码示例\n```\n\n1. [ ] 第三项\n'
  assert.equal(setMarkdownTask(markdown, 2, true), markdown.replace('- [ ] 第二项', '- [x] 第二项'))
  assert.equal(setMarkdownTask(markdown, 3, true), markdown.replace('1. [ ] 第三项', '1. [x] 第三项'))
  assert.equal(setMarkdownTask(markdown, 1, false), markdown.replace('- [x] 子任务', '- [ ] 子任务'))
  assert.equal(setMarkdownTask(markdown, 4, true), markdown)
})
