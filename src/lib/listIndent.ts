/**
 * listIndent.ts — 列表 Tab / Shift+Tab 的缩进规划（源码与实时共用）。
 *
 * Typora 的 auto 行为：Tab 把当前列表项缩进到**上一级兄弟项的正文起点**
 * （`- ` → 2 格、`1. ` → 3 格、`10. ` → 4 格、任务项按列表标记算），
 * 而不是固定 2 空格 —— 固定 2 格时 `1. ` 下的子项实际嵌不进去。
 * Shift+Tab 退回上一级；已经多缩的先进到规范正文起点，再退一级。
 *
 * 为什么用语法树而不是按行数空格：代码块里的 `- `、引用里的列表、续行
 * （段落内换行）都长得像列表行，只有语法树能区分；正文起点也由节点位置
 * 给出，能正确处理 1–4 个标记后空格、`1.`/`10.` 宽度差和任务项。
 *
 * 返回约定（调用方是 CodeMirror 命令）：
 *   · `null`  = 不接管，继续走默认的 indentWithTab；
 *   · `'noop'` = 接管但不修改（例如已经是第一项，没有可挂靠的上级）；
 *   · `{...}` = 把行首空白替换成目标数量的空格。
 */
import type { EditorState } from '@codemirror/state'
import { syntaxTree } from '@codemirror/language'
import type { SyntaxNode } from '@lezer/common'
import type { Command, EditorView } from '@codemirror/view'
import { quotePrefixOf } from './liveSyntax.ts'

export type ListIndentPlan = { from: number; to: number; insert: string } | 'noop' | null

/** 列表项正文起点：第一个非 ListMark 子节点的起点（任务项是 Task 节点）。 */
function itemContentStart(item: SyntaxNode): number | null {
  for (let child = item.firstChild; child; child = child.nextSibling) {
    if (child.name !== 'ListMark') return child.from
  }
  // 空项（`-` / `- `）：标记后一格就是正文起点
  const mark = item.getChild('ListMark')
  return mark ? mark.to + 1 : null
}

/** 从 pos 向上找所在的 ListItem；先遇到代码块则不是列表内容。 */
function listItemAt(state: EditorState, pos: number): SyntaxNode | null {
  const tree = syntaxTree(state)
  for (let node: SyntaxNode | null = tree.resolveInner(pos, 1); node; node = node.parent) {
    if (node.name === 'FencedCode' || node.name === 'CodeBlock') return null
    if (node.name === 'ListItem') return node
  }
  return null
}

export function planListIndent(state: EditorState, pos: number, dir: -1 | 1): ListIndentPlan {
  const doc = state.doc
  const line = doc.lineAt(pos)
  // 引用里的列表：缩进应插在 `>` 之后，与行首空白的处理不同；先不接管
  if (quotePrefixOf(line.text).length > 0) return null
  const lead = /^[ \t]*/.exec(line.text)?.[0] ?? ''
  // 制表符与空格混用时要按列宽换算，这里按字符数会错位；交给默认缩进
  if (lead.includes('\t')) return null
  const indent = lead.length

  // 行首空白不属于任何 Markdown 节点，从第一个非空白字符解析。
  // 续行也会解析出所在 ListItem（from 在更早的标记行），下面会把它排除。
  const markerPos = Math.min(line.from + indent, line.to)
  const item = listItemAt(state, markerPos)
  if (!item) return null
  if (doc.lineAt(item.from).number !== line.number) return null

  if (dir === 1) {
    // 上一棵同级的 ListItem（跳过列表内部更深的内容）
    let prev = item.prevSibling
    while (prev && prev.name !== 'ListItem') prev = prev.prevSibling
    if (!prev) return 'noop'
    const content = itemContentStart(prev)
    if (content == null) return 'noop'
    const target = content - doc.lineAt(content).from
    if (target <= indent) return 'noop'
    return { from: line.from, to: line.from + indent, insert: ' '.repeat(target) }
  }

  // Shift+Tab：外层 ListItem 是当前项的父亲；没有父亲就是顶层
  let parent: SyntaxNode | null = item.parent
  while (parent && parent.name !== 'ListItem') parent = parent.parent
  let target = 0
  if (parent) {
    const content = itemContentStart(parent)
    if (content == null) return 'noop'
    const contentIndent = content - doc.lineAt(content).from
    const markerIndent = parent.from - doc.lineAt(parent.from).from
    // 多缩的先进到规范正文起点（仍是同一层），否则退出父亲这一级
    target = indent > contentIndent ? contentIndent : markerIndent
  }
  if (target >= indent) return 'noop'
  return { from: line.from, to: line.from + indent, insert: ' '.repeat(target) }
}

function run(view: EditorView, dir: -1 | 1): boolean {
  const sel = view.state.selection.main
  // 多行 / 有选区时仍走默认行为（逐行加固定缩进）
  if (!sel.empty) return false
  const plan = planListIndent(view.state, sel.head, dir)
  if (plan == null) return false
  if (plan === 'noop') return true
  view.dispatch({ changes: plan, userEvent: 'input.indent' })
  return true
}

/** Tab：把列表项缩进到上一级兄弟项的正文起点（Typora auto 行为）。 */
export const listIndentMore: Command = (view) => run(view, 1)

/** Shift+Tab：退回上一级列表；已多缩的先进到规范正文起点。 */
export const listIndentLess: Command = (view) => run(view, -1)
