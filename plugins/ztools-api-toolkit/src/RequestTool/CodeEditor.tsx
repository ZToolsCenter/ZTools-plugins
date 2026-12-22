import { useEffect, useRef } from 'react'
import { Compartment, EditorState } from '@codemirror/state'
import {
  EditorView,
  keymap,
  lineNumbers,
  highlightActiveLine,
  highlightActiveLineGutter,
  drawSelection,
  dropCursor,
  highlightSpecialChars,
  placeholder as cmPlaceholder
} from '@codemirror/view'
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands'
import { bracketMatching, indentOnInput, syntaxHighlighting, HighlightStyle } from '@codemirror/language'
import { json } from '@codemirror/lang-json'
import { searchKeymap, highlightSelectionMatches } from '@codemirror/search'
import { closeBrackets, closeBracketsKeymap } from '@codemirror/autocomplete'
import { tags } from '@lezer/highlight'

export interface CodeEditorProps {
  value: string
  onChange: (value: string) => void
  language?: 'json' | 'text'
  placeholder?: string
  onFormat?: () => void
}

const highlightStyle = HighlightStyle.define([
  { tag: [tags.propertyName], color: 'var(--rt-code-key)' },
  { tag: [tags.string], color: 'var(--rt-code-str)' },
  { tag: [tags.number], color: 'var(--rt-code-num)' },
  { tag: [tags.bool, tags.null], color: 'var(--rt-code-lit)' },
  { tag: [tags.punctuation, tags.separator, tags.brace, tags.squareBracket], color: 'var(--rt-muted)' }
])

const editorTheme = EditorView.theme({
  '&': {
    backgroundColor: 'transparent',
    color: 'var(--rt-text)',
    fontSize: '12.5px',
    border: '1px solid var(--rt-control-border)',
    borderRadius: 'var(--rt-radius-control)',
    overflow: 'hidden',
    minHeight: '132px',
    maxHeight: '300px'
  },
  '&.cm-focused': {
    outline: 'none',
    borderColor: 'var(--rt-accent)',
    boxShadow: '0 0 0 3px var(--rt-accent-soft)'
  },
  '.cm-scroller': {
    fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
    lineHeight: '1.55',
    overflow: 'auto'
  },
  '.cm-content': {
    padding: '8px 0',
    caretColor: 'var(--rt-accent)'
  },
  '.cm-line': {
    padding: '0 10px 0 6px'
  },
  '.cm-gutters': {
    backgroundColor: 'transparent',
    border: 'none',
    color: 'var(--rt-muted)',
    fontSize: '11.5px'
  },
  '.cm-lineNumbers .cm-gutterElement': {
    padding: '0 2px 0 10px',
    minWidth: '34px'
  },
  '.cm-activeLine': {
    backgroundColor: 'var(--rt-panel)'
  },
  '.cm-activeLineGutter': {
    backgroundColor: 'transparent',
    color: 'var(--rt-text)'
  },
  '.cm-selectionBackground, &.cm-focused .cm-selectionBackground, .cm-content ::selection': {
    backgroundColor: 'var(--rt-accent-soft) !important'
  },
  '.cm-cursor, .cm-dropCursor': {
    borderLeftColor: 'var(--rt-accent)'
  },
  '.cm-matchingBracket': {
    backgroundColor: 'var(--rt-accent-soft)',
    outline: '1px solid var(--rt-accent-border)'
  },
  '.cm-searchMatch': {
    backgroundColor: 'var(--rt-warn-bg)',
    outline: '1px solid var(--rt-warn)'
  },
  '.cm-searchMatch.cm-searchMatch-selected': {
    backgroundColor: 'var(--rt-accent-soft)'
  },
  '.cm-panels': {
    backgroundColor: 'var(--rt-solid-bg)',
    color: 'var(--rt-text)',
    border: '1px solid var(--rt-border)'
  },
  '.cm-textfield': {
    backgroundColor: 'transparent',
    color: 'var(--rt-text)',
    border: '1px solid var(--rt-control-border)'
  },
  '.cm-button': {
    backgroundColor: 'var(--rt-panel-2)',
    color: 'var(--rt-text)',
    backgroundImage: 'none',
    border: '1px solid var(--rt-control-border)'
  },
  '.cm-tooltip': {
    backgroundColor: 'var(--rt-solid-bg)',
    color: 'var(--rt-text)',
    border: '1px solid var(--rt-border)'
  }
})

export default function CodeEditor({
  value,
  onChange,
  language = 'text',
  placeholder = '',
  onFormat
}: CodeEditorProps) {
  const containerRef = useRef<HTMLDivElement>(null)
  const viewRef = useRef<EditorView | null>(null)
  const onChangeRef = useRef(onChange)
  const onFormatRef = useRef(onFormat)
  const langCompartmentRef = useRef<Compartment | null>(null)
  if (!langCompartmentRef.current) langCompartmentRef.current = new Compartment()
  onChangeRef.current = onChange
  onFormatRef.current = onFormat

  const languageExtensions = (lang: 'json' | 'text', ph: string) => [
    lang === 'json' ? json() : [],
    ph ? cmPlaceholder(ph) : []
  ]

  useEffect(() => {
    const container = containerRef.current
    if (!container) return

    const view = new EditorView({
      parent: container,
      state: EditorState.create({
        doc: value,
        extensions: [
          lineNumbers(),
          highlightActiveLineGutter(),
          highlightSpecialChars(),
          history(),
          drawSelection(),
          dropCursor(),
          indentOnInput(),
          bracketMatching(),
          closeBrackets(),
          highlightActiveLine(),
          highlightSelectionMatches(),
          EditorView.lineWrapping,
          keymap.of([
            ...closeBracketsKeymap,
            ...defaultKeymap,
            ...searchKeymap,
            ...historyKeymap,
            {
              key: 'Shift-Alt-f',
              run: () => {
                if (onFormatRef.current) {
                  onFormatRef.current()
                  return true
                }
                return false
              }
            }
          ]),
          langCompartmentRef.current!.of(languageExtensions(language, placeholder)),
          syntaxHighlighting(highlightStyle, { fallback: true }),
          editorTheme,
          EditorView.updateListener.of((update) => {
            if (update.docChanged) {
              onChangeRef.current(update.state.doc.toString())
            }
          })
        ]
      })
    })
    viewRef.current = view
    return () => {
      view.destroy()
      viewRef.current = null
    }
    // 仅初始化一次；外部值、语言、占位符由下方 effect 同步
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // 外部 value 变化（解析、格式化、历史回填）时同步到编辑器
  useEffect(() => {
    const view = viewRef.current
    if (!view) return
    const current = view.state.doc.toString()
    if (current !== value) {
      view.dispatch({ changes: { from: 0, to: current.length, insert: value } })
    }
  }, [value])

  // 切换 JSON / 文本模式时更新语言与占位符
  useEffect(() => {
    const view = viewRef.current
    if (!view) return
    view.dispatch({
      effects: langCompartmentRef.current!.reconfigure(languageExtensions(language, placeholder))
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [language, placeholder])

  return <div className="rt-code-editor" ref={containerRef} />
}
