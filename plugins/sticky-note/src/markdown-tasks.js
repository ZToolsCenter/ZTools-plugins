import { unified } from 'unified'
import remarkParse from 'remark-parse'
import remarkGfm from 'remark-gfm'

const parser = unified().use(remarkParse).use(remarkGfm)

export function setMarkdownTask(markdown, index, checked) {
  if (!Number.isInteger(index) || index < 0) return markdown
  const nodes = [parser.parse(markdown)]
  let seen = 0
  while (nodes.length) {
    const node = nodes.pop()
    if (node.type === 'listItem' && typeof node.checked === 'boolean' && seen++ === index) {
      const start = node.position.start.offset
      const marker = /^(?:[-+*]|\d+[.)])[\t ]+\[([ xX])\]/.exec(markdown.slice(start))
      if (!marker || checked === node.checked) return markdown
      const offset = start + marker[0].length - 2
      return markdown.slice(0, offset) + (checked ? 'x' : ' ') + markdown.slice(offset + 1)
    }
    if (node.children) {
      for (let i = node.children.length - 1; i >= 0; i -= 1) nodes.push(node.children[i])
    }
  }
  return markdown
}
