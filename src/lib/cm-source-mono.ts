/**
 * cm-source-mono.ts — 源码模式：行首空白与 Markdown 标记用等宽字体。
 *
 * Typora 的源码模式就是这样分层的：正文用主题字体，而 `.cm-startspace` /
 * `.cm-block-start` 等记号 span 用 `--monospace`。这样行首缩进空格按等宽字体
 * 的宽度显示（JetBrains Mono 约 0.6em，比例字体空格约 0.25em），源码层级更
 * 容易对齐；正文仍然是比例字体，不会整栏变等宽。
 *
 * 只做视觉装饰，不改文档内容、不参与编辑逻辑。
 */
import { syntaxTree } from '@codemirror/language'
import type { EditorState, Range } from '@codemirror/state'
import {
  Decoration,
  EditorView,
  ViewPlugin,
  type DecorationSet,
  type ViewUpdate,
} from '@codemirror/view'
import { syntaxTreeAdvanced } from './liveParseSync.ts'

/**
 * 语法树里属于「Markdown 标记」的节点。只渲染记号本身：
 * 正文（Paragraph / CodeText / TableCell …）不进入这个集合。
 */
const MARKER_NODES = new Set([
  'HeaderMark',        // # / ===（Setext 下划线）
  'QuoteMark',         // >
  'ListMark',          // - / 1.
  'TaskMarker',        // [ ]
  'EmphasisMark',      // * / _ / ** / __
  'StrikethroughMark', // ~~
  'CodeMark',          // ` / ``` 围栏
  'CodeInfo',          // ```js 里的语言名
  'LinkMark',          // [ ] ( )
  'TableDelimiter',    // 表格竖线、分隔行
  'HorizontalRule',    // --- 分割线
])

export interface SourceMonoRange {
  from: number
  to: number
}

/**
 * 计算 `[from, to)` 区间内需要等宽渲染的范围：
 * 每行行首的连续空格/Tab + 语法树里的 Markdown 标记节点。
 * 结果去重并按位置排序，方便直接生成 Decoration。
 */
export function sourceMonoRanges(
  state: EditorState,
  from = 0,
  to = state.doc.length,
): SourceMonoRange[] {
  const doc = state.doc
  const safeFrom = Math.max(0, Math.min(from, doc.length))
  const safeTo = Math.max(safeFrom, Math.min(to, doc.length))
  const seen = new Set<string>()
  const out: SourceMonoRange[] = []
  const push = (a: number, b: number) => {
    if (b <= a) return
    const key = `${a}:${b}`
    if (seen.has(key)) return
    seen.add(key)
    out.push({ from: a, to: b })
  }

  // 行首空白：缩进宽度直接决定源码里的层级观感
  const startLine = doc.lineAt(safeFrom).number
  const endLine = doc.lineAt(safeTo).number
  for (let ln = startLine; ln <= endLine; ln++) {
    const line = doc.line(ln)
    const lead = /^[ \t]+/.exec(line.text)
    if (lead) push(line.from, line.from + lead[0].length)
  }

  // Markdown 标记：只取记号节点，不进正文
  syntaxTree(state).iterate({
    from: safeFrom,
    to: safeTo,
    enter(node) {
      if (MARKER_NODES.has(node.name)) push(node.from, node.to)
    },
  })

  out.sort((a, b) => a.from - b.from || a.to - b.to)
  return out
}

const monoMark = Decoration.mark({ class: 'cm-md-source-mono' })

const sourceMonoTheme = EditorView.baseTheme({
  '.cm-md-source-mono': {
    fontFamily: 'var(--font-mono, monospace)',
  },
})

function buildSourceMono(view: EditorView): DecorationSet {
  const ranges: Range<Decoration>[] = []
  const seen = new Set<string>()
  for (const visible of view.visibleRanges) {
    for (const r of sourceMonoRanges(view.state, visible.from, visible.to)) {
      const key = `${r.from}:${r.to}`
      if (seen.has(key)) continue
      seen.add(key)
      ranges.push(monoMark.range(r.from, r.to))
    }
  }
  ranges.sort((a, b) => a.from - b.from || a.to - b.to)
  return Decoration.set(ranges)
}

const sourceMonoPlugin = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet
    constructor(view: EditorView) {
      this.decorations = buildSourceMono(view)
    }
    update(u: ViewUpdate) {
      // 解析是后台分片推进的：语法树前进后要重建，否则后半篇标记不显示
      if (u.docChanged || u.viewportChanged || u.transactions.some(syntaxTreeAdvanced)) {
        this.decorations = buildSourceMono(u.view)
      }
    }
  },
  { decorations: (v) => v.decorations },
)

/** 源码栏专用扩展：只给行首空白和 Markdown 标记套等宽字体 */
export function sourceMonoExtension() {
  return [sourceMonoTheme, sourceMonoPlugin]
}
