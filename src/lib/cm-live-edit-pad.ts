/**
 * cm-live-edit-pad.ts — 实时模式「点开编辑」块的源码内边距。
 *
 * 代码块 / Mermaid / Markmap / HTML / 公式在渲染态由 widget 自带内边距；
 * 光标进入后 widget 收起、露出原始源码，如果源码直接贴到内容列或块底色边缘，
 * 编辑态会明显比渲染态更挤。这里给这些源码行补上与渲染态一致的内边距：
 *   · 左右各 1em，文字不贴边；
 *   · 首行 / 末行上下各 0.8em，和独立代码块的内边距一致。
 *
 * 表格单元格（0.6em 1em）和属性面板（10px）本身已有内边距，不再叠加。
 */
import { Decoration } from '@codemirror/view'
import type { Range } from '@codemirror/state'

export const BLOCK_EDIT_CLASS = 'cm-md-block-edit'
export const BLOCK_EDIT_FIRST_CLASS = 'cm-md-block-edit-first'
export const BLOCK_EDIT_LAST_CLASS = 'cm-md-block-edit-last'

const editLine = Decoration.line({ class: BLOCK_EDIT_CLASS })
const editFirst = Decoration.line({ class: BLOCK_EDIT_FIRST_CLASS })
const editLast = Decoration.line({ class: BLOCK_EDIT_LAST_CLASS })

/** 给一行源码补编辑内边距；首行 / 末行额外补上下内边距。 */
export function blockEditPad(
  from: number,
  isFirst: boolean,
  isLast: boolean,
): Range<Decoration>[] {
  const out: Range<Decoration>[] = [editLine.range(from)]
  if (isFirst) out.push(editFirst.range(from))
  if (isLast) out.push(editLast.range(from))
  return out
}
