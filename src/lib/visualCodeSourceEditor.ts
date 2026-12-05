/**
 * visualCodeSourceEditor.ts — 可视化栏代码块展开后的源码编辑器。
 *
 * 旧实时视图在光标进入代码块时把围栏源码显示在 CodeMirror 里；预览 DOM
 * 不能直接复用那段行为，所以这里挂一个轻量 CodeMirror：语法高亮、Markdown
 * 围栏内的代码语言着色、行内编辑，但**不带行号 gutter**（行号只属于源码栏）。
 * 编辑通过 onDocChanged 即时写回权威源码；失焦 / Ctrl+Enter 收起，Esc 取消。
 */
import { EditorSelection, EditorState } from '@codemirror/state'
import { EditorView, dropCursor, highlightSpecialChars, keymap, drawSelection } from '@codemirror/view'
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands'
import { bracketMatching, HighlightStyle, indentOnInput, syntaxHighlighting } from '@codemirror/language'
import { markdown } from '@codemirror/lang-markdown'
import { languages } from '@codemirror/language-data'
import { tags as t } from '@lezer/highlight'
import { caretOffsetForCodeLine } from './codeSourceEditor.ts'

const codeSourceHighlight = HighlightStyle.define([
  { tag: t.monospace, fontFamily: 'var(--font-mono)', color: 'var(--code-inline-fg)', backgroundColor: 'var(--code-inline-bg)' },
  { tag: t.processingInstruction, color: 'var(--code-punct)' },
  { tag: t.keyword, color: 'var(--code-keyword)' },
  { tag: t.string, color: 'var(--code-string)' },
  { tag: t.number, color: 'var(--code-number)' },
  { tag: t.comment, color: 'var(--code-comment)', fontStyle: 'italic' },
  { tag: t.function(t.variableName), color: 'var(--code-function)' },
  { tag: t.variableName, color: 'var(--code-variable)' },
  { tag: t.typeName, color: 'var(--code-type)' },
  { tag: t.className, color: 'var(--code-type)' },
  { tag: t.propertyName, color: 'var(--code-variable)' },
  { tag: t.operator, color: 'var(--code-operator)' },
  { tag: t.punctuation, color: 'var(--code-punct)' },
  { tag: t.bracket, color: 'var(--code-punct)' },
  { tag: t.bool, color: 'var(--code-constant)' },
  { tag: t.null, color: 'var(--code-constant)' },
  { tag: t.tagName, color: 'var(--code-tag)' },
  { tag: t.attributeName, color: 'var(--code-attr)' },
  { tag: t.attributeValue, color: 'var(--code-string)' },
])

const codeSourceTheme = EditorView.theme({
  '&': {
    backgroundColor: 'transparent',
    color: 'var(--editor-text)',
    fontSize: '0.9em',
  },
  '&.cm-focused': { outline: 'none' },
  '.cm-scroller': {
    fontFamily: 'var(--font-mono)',
    lineHeight: '1.6',
    maxHeight: '70vh',
    overflow: 'auto',
  },
  '.cm-content': {
    padding: '0.8em 1em',
    caretColor: 'var(--editor-text)',
  },
  '.cm-line': { padding: '0' },
  '.cm-gutters': { display: 'none' },
  '.cm-activeLine': { backgroundColor: 'transparent' },
  '.cm-selectionBackground': { backgroundColor: 'var(--code-selection-bg) !important' },
  '.cm-cursor': { borderLeftColor: 'var(--editor-text)' },
})

export interface CodeSourceEditorOptions {
  parent: HTMLElement
  doc: string
  /** 点击的代码正文行（0 基）；-1 表示没有具体行（Mermaid 等） */
  lineIndex: number
  onDocChanged: (value: string) => void
  onClose: (reason: 'blur' | 'commit' | 'cancel') => void
}

export interface CodeSourceEditorHandle {
  focus(): void
  destroy(): void
}

function initialCaret(doc: string, lineIndex: number): EditorSelection {
  return EditorSelection.create([
    EditorSelection.cursor(Math.min(caretOffsetForCodeLine(doc, lineIndex), doc.length)),
  ])
}

export function createCodeSourceEditor(opts: CodeSourceEditorOptions): CodeSourceEditorHandle {
  let closed = false
  const close = (reason: 'blur' | 'commit' | 'cancel') => {
    if (closed) return
    closed = true
    opts.onClose(reason)
  }

  const view = new EditorView({
    parent: opts.parent,
    state: EditorState.create({
      doc: opts.doc,
      selection: initialCaret(opts.doc, opts.lineIndex),
      extensions: [
        history(),
        drawSelection(),
        highlightSpecialChars(),
        dropCursor(),
        bracketMatching(),
        indentOnInput(),
        syntaxHighlighting(codeSourceHighlight),
        markdown({ codeLanguages: languages }),
        EditorView.lineWrapping,
        codeSourceTheme,
        keymap.of([
          { key: 'Escape', run: () => { close('cancel'); return true } },
          { key: 'Mod-Enter', run: () => { close('commit'); return true } },
          {
            key: 'Tab',
            run: (target) => {
              target.dispatch(target.state.replaceSelection('  '))
              return true
            },
          },
          ...defaultKeymap,
          ...historyKeymap,
        ]),
        EditorView.updateListener.of((update) => {
          if (update.docChanged) opts.onDocChanged(update.state.doc.toString())
        }),
      ],
    }),
  })

  const onBlur = () => close('blur')
  view.contentDOM.addEventListener('blur', onBlur)
  view.focus()
  view.dispatch({
    effects: EditorView.scrollIntoView(view.state.selection.main.head, { y: 'nearest' }),
  })

  return {
    focus: () => view.focus(),
    destroy: () => {
      view.contentDOM.removeEventListener('blur', onBlur)
      view.destroy()
    },
  }
}
