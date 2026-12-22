import { useMemo, type ReactNode } from 'react'

export function tryFormatJson(text: string): string | null {
  const trimmed = text.trim()
  if (!trimmed) return null
  try {
    return JSON.stringify(JSON.parse(trimmed), null, 2)
  } catch {
    return null
  }
}

function highlight(json: string): ReactNode[] {
  const nodes: ReactNode[] = []
  const re = /("(?:[^"\\]|\\.)*")(\s*:)?|(-?\b\d+(?:\.\d+)?(?:[eE][+-]?\d+)?\b)|\b(true|false|null)\b/g
  let last = 0
  let key = 0
  let m: RegExpExecArray | null
  while ((m = re.exec(json))) {
    if (m.index > last) nodes.push(json.slice(last, m.index))
    if (m[1]) {
      if (m[2]) {
        nodes.push(
          <span key={key++} className="jv-key">
            {m[1]}
          </span>
        )
        nodes.push(
          <span key={key++} className="jv-punct">
            {m[2]}
          </span>
        )
      } else {
        nodes.push(
          <span key={key++} className="jv-str">
            {m[1]}
          </span>
        )
      }
    } else if (m[3]) {
      nodes.push(
        <span key={key++} className="jv-num">
          {m[3]}
        </span>
      )
    } else if (m[4]) {
      nodes.push(
        <span key={key++} className="jv-lit">
          {m[4]}
        </span>
      )
    }
    last = re.lastIndex
  }
  if (last < json.length) nodes.push(json.slice(last))
  return nodes
}

export default function JsonView({ text }: { text: string }) {
  const formatted = useMemo(() => tryFormatJson(text), [text])
  if (!formatted) return null
  const nodes = useMemo(() => highlight(formatted), [formatted])
  return <pre className="rt-json-view">{nodes}</pre>
}
