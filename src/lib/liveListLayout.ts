/**
 * liveListLayout.ts — 实时编辑栏列表层级的布局规划（纯函数）。
 *
 * 用户确认的目标：
 *  · 无序 / 有序 / 任务列表的正文都对齐到每级 2em；
 *  · 列表项的续行、松散子段落跟随同一正文起点（自动换行也挂在正文起点）；
 *  · 嵌套列表上下补一份统一留白。
 *
 * 这里只负责从语法树里找出「嵌套列表」和「需要缩进的正文行」，
 * 具体装饰与 CSS 在 cm-live-render.ts。
 */
import { syntaxTree } from '@codemirror/language'
import type { EditorState } from '@codemirror/state'
import { planListLine } from './liveSyntax.ts'

/** 列表正文缩进：每嵌套一级 2em（与无序列表圆点后的正文位置一致）。 */
export const LIST_CONTENT_INDENT_EM = 2

export interface NestedListRange {
  /** 1 基行号，包含 */
  startLine: number
  endLine: number
  /** 位于引用块内：段距不贴透明边框，避免在引用底色上开洞 */
  quoted: boolean
}

export interface ListBodyLine {
  /** 1 基行号 */
  line: number
  /** 列表嵌套深度（1 起）；正文目标缩进 = 2em × depth */
  depth: number
  /** 引用前缀（`> `）长度，隐藏行首源码缩进时要从它后面开始 */
  prefixLength: number
}

function lineSpan(
  state: EditorState,
  from: number,
  to: number,
): { startLine: number; endLine: number } {
  const doc = state.doc
  return {
    startLine: doc.lineAt(from).number,
    endLine: doc.lineAt(Math.max(from, to - 1)).number,
  }
}

function hasAncestor(node: { parent: any } | null, name: string): boolean {
  for (let cur = node?.parent; cur; cur = cur.parent) {
    if (cur.name === name) return true
  }
  return false
}

/** 节点祖先里的列表层数（BulletList / OrderedList 的个数）。 */
function listDepthOf(node: { parent: any }): number {
  let depth = 0
  for (let cur = node.parent; cur; cur = cur.parent) {
    if (cur.name === 'BulletList' || cur.name === 'OrderedList') depth++
  }
  return depth
}

/**
 * 所有「嵌套在列表项里的列表」。
 * 顶层列表（父节点是 Document）不在此列 —— 它们与相邻块之间的留白
 * 已由顶层块间距统一提供，这里只补列表层级内部的上下留白。
 */
export function collectNestedLists(state: EditorState): NestedListRange[] {
  const out: NestedListRange[] = []
  syntaxTree(state).iterate({
    enter(node) {
      if (node.name !== 'BulletList' && node.name !== 'OrderedList') return
      if (node.node.parent?.name !== 'ListItem') return
      const { startLine, endLine } = lineSpan(state, node.from, node.to)
      out.push({ startLine, endLine, quoted: hasAncestor(node.node, 'Blockquote') })
    },
  })
  return out
}

/**
 * 列表项里需要按正文缩进的源码行：
 *  · 同一段落中的续行（`  续行` / 懒续行）；
 *  · 松散列表项里的后续段落（`  子段落`）。
 * 列表标记行由列表分支自己处理，不在此列；嵌套列表的标记行也不在此列。
 */
export function collectListBodyLines(state: EditorState): ListBodyLine[] {
  const doc = state.doc
  const out: ListBodyLine[] = []
  syntaxTree(state).iterate({
    enter(node) {
      if (node.name !== 'Paragraph') return
      const parent = node.node.parent
      if (!parent || parent.name !== 'ListItem') return
      const depth = listDepthOf(parent)
      const { startLine, endLine } = lineSpan(state, node.from, node.to)
      for (let ln = startLine; ln <= endLine; ln++) {
        const text = doc.line(ln).text
        // 列表标记行交给 BulletList / OrderedList 分支
        if (planListLine(text, false)) continue
        const prefixLength = /^\s*(?:>\s?)+/.exec(text)?.[0].length ?? 0
        out.push({ line: ln, depth, prefixLength })
      }
    },
  })
  return out
}

/** 正文目标缩进（em）：depth 1 → 2em，depth 2 → 4em。 */
export function listContentIndentEm(depth: number): number {
  return LIST_CONTENT_INDENT_EM * Math.max(1, depth)
}
