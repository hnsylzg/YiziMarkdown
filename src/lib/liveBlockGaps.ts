/**
 * liveBlockGaps.ts — 实时编辑栏统一块间距的纯计算。
 *
 * 段距只有一个来源：任意两个相邻的**顶层 Markdown 块**之间留同一份
 * `--live-block-gap`。间距优先贴在「看得见」的一侧：
 *
 *   1. 下一块首行（顶部内边距式的 border-top）
 *   2. 上一块末行（底部 border-bottom，下一块首行被块级 widget 替换时）
 *   3. 两侧都被块级 widget 替换时，落在它们之间的第一个空行上（空行允许有高度）
 *
 * 这样标题、列表、引用、代码块、公式块、表格、图片之间的间距一致，
 * 也不再依赖各类 widget 各自的内边距来「凑」段距。
 */
import { syntaxTree } from '@codemirror/language'
import type { EditorState } from '@codemirror/state'

/**
 * 统一块间距。按基础字号缩放（不随标题等行内 font-size 放大），
 * 默认 0.75em / 16px 基准 = 12px。globals.css 会定义 --live-block-gap；
 * 这里的兜底值供单测 / 冒烟页（不加载全局样式）使用。
 */
export const LIVE_BLOCK_GAP =
  'var(--live-block-gap, calc(0.75 * var(--font-size-base, 16px)))'

export interface TopLevelBlock {
  /** 1 基行号 */
  startLine: number
  /** 1 基行号，包含 */
  endLine: number
}

export type BlockGapKind = 'top' | 'bottom' | 'blank'

export interface BlockGapPlacement {
  kind: BlockGapKind
  /** 段落间距落脚的行号（1 基） */
  line: number
}

/**
 * 文档的顶层块（Document 的直接子节点），跳过元信息块。
 *
 * lezer-markdown 把列表整体解析成一个节点（列表项不是顶层块），
 * 表格 / 代码块 / HTML 块 / 引用各自是一个节点，正好对应「块」的语义。
 */
export function collectTopLevelBlocks(
  state: EditorState,
  frontMatter: { from: number; to: number } | null,
): TopLevelBlock[] {
  const doc = state.doc
  const tree = syntaxTree(state)
  const blocks: TopLevelBlock[] = []
  for (let node = tree.topNode.firstChild; node; node = node.nextSibling) {
    if (node.to <= node.from) continue
    if (frontMatter && node.from < frontMatter.to && node.to > frontMatter.from) continue
    blocks.push({
      startLine: doc.lineAt(node.from).number,
      // node.to 可能停在下一条块的行首；用 to-1 定位真正的末行
      endLine: doc.lineAt(Math.max(node.from, node.to - 1)).number,
    })
  }
  return blocks
}

/**
 * 相邻两块之间唯一段距的落脚点。
 *
 * @param prevLine 上一块末行（1 基）
 * @param nextLine 下一块首行（1 基）
 * @param hiddenLines 被块级 replace 替换掉、不再渲染的源码行
 */
export function placeBlockGap(
  prevLine: number,
  nextLine: number,
  hiddenLines: ReadonlySet<number>,
): BlockGapPlacement | null {
  if (!hiddenLines.has(nextLine)) return { kind: 'top', line: nextLine }
  if (!hiddenLines.has(prevLine)) return { kind: 'bottom', line: prevLine }
  // 两侧都是块级 widget：段距只能落在中间的空行上。
  // 紧邻（没有空行）时无处落脚，交给上一次块间距的余量兜底。
  if (nextLine > prevLine + 1) return { kind: 'blank', line: prevLine + 1 }
  return null
}
