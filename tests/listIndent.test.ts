/**
 * 列表 Tab / Shift+Tab 缩进（Typora auto 风格）。
 *
 * 目标：Tab 把当前列表项缩进到上一级兄弟项的正文起点
 * （`- ` → 2 格、`1. ` → 3 格、`10. ` → 4 格），而不是固定 2 空格；
 * Shift+Tab 退回上一级，已多缩的先进到规范正文起点。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EditorState } from '@codemirror/state'
import type { EditorView } from '@codemirror/view'
import { markdown, markdownLanguage } from '@codemirror/lang-markdown'
import { listIndentLess, listIndentMore, planListIndent } from '../src/lib/listIndent.ts'

function stateOf(doc: string): EditorState {
  return EditorState.create({ doc, extensions: [markdown({ base: markdownLanguage })] })
}

/** 在第 lineNo 行行尾按 Tab（dir=1）/Shift+Tab（dir=-1），返回结果文本 */
function indentAt(doc: string, lineNo: number, dir: 1 | -1): string | null {
  const state = stateOf(doc)
  const plan = planListIndent(state, state.doc.line(lineNo).to, dir)
  if (plan == null) return null
  if (plan === 'noop') return doc
  return state.update({ changes: plan }).state.doc.toString()
}

// ---------------------------------------------------------------------------
// Tab：缩进到上一级兄弟项的正文起点
// ---------------------------------------------------------------------------

test('无序列表：Tab 缩进 2 格，成为上一项的子项', () => {
  assert.equal(indentAt('- a\n- b\n', 2, 1), '- a\n  - b\n')
})

test('有序列表 1.：Tab 缩进 3 格（不是固定 2 格）', () => {
  assert.equal(indentAt('1. a\n2. b\n', 2, 1), '1. a\n   2. b\n')
})

test('有序列表 10.：Tab 缩进 4 格', () => {
  assert.equal(indentAt('10. a\n11. b\n', 2, 1), '10. a\n    11. b\n')
})

test('任务列表：子项缩进 2 格（[ ] 属于正文，不按 6 格算）', () => {
  assert.equal(indentAt('- [ ] a\n- [ ] b\n', 2, 1), '- [ ] a\n  - [ ] b\n')
})

test('有序任务列表：子项缩进 3 格', () => {
  assert.equal(indentAt('1. [x] a\n2. [x] b\n', 2, 1), '1. [x] a\n   2. [x] b\n')
})

test('同级嵌套：Tab 以同级兄弟项的正文起点为目标', () => {
  const doc = '1. a\n   1. b\n   2. c\n'
  assert.equal(indentAt(doc, 3, 1), '1. a\n   1. b\n      2. c\n')
})

test('上一行是更深子项时，跳过子树、挂在同级兄弟项下', () => {
  const doc = '- a\n  - x\n    - deep\n- b\n'
  assert.equal(indentAt(doc, 4, 1), '- a\n  - x\n    - deep\n  - b\n')
})

test('没有上一级兄弟项时 Tab 不修改（noop）', () => {
  assert.equal(indentAt('- a\n', 1, 1), '- a\n')
})

test('非列表行 Tab 不接管（交给默认 indentWithTab）', () => {
  assert.equal(indentAt('hello\n', 1, 1), null)
})

test('围栏代码块里的 - 不是列表，不接管', () => {
  const doc = '```\n- a\n```\n'
  assert.equal(indentAt(doc, 2, 1), null)
})

test('引用里的列表暂不接管（避免把空格插到 > 前面）', () => {
  assert.equal(indentAt('> - a\n> - b\n', 2, 1), null)
})

test('列表项的续行不是标记行，不接管', () => {
  assert.equal(indentAt('- a\n  continued\n', 2, 1), null)
})

// ---------------------------------------------------------------------------
// Shift+Tab：退回上一级
// ---------------------------------------------------------------------------

test('有序列表 Shift+Tab：从 3 格退回顶层 0 格', () => {
  assert.equal(indentAt('1. a\n   2. b\n', 2, -1), '1. a\n2. b\n')
})

test('无序列表 Shift+Tab：从 2 格退回顶层', () => {
  assert.equal(indentAt('- a\n  - b\n', 2, -1), '- a\n- b\n')
})

test('多缩进先回到规范正文起点（4 格 → 2 格）', () => {
  assert.equal(indentAt('- a\n    - b\n', 2, -1), '- a\n  - b\n')
})

test('嵌套三级 Shift+Tab 只退一级', () => {
  assert.equal(indentAt('- a\n  - b\n    - c\n', 3, -1), '- a\n  - b\n  - c\n')
})

test('顶层列表 Shift+Tab 不修改（noop）', () => {
  assert.equal(indentAt('- a\n', 1, -1), '- a\n')
})

// ---------------------------------------------------------------------------
// CodeMirror 命令层：把规划 dispatch 到文档
// ---------------------------------------------------------------------------

/** 只实现命令用到的 state / dispatch，够验证命令接线，不需要真实 DOM */
function fakeView(doc: string, lineNo: number) {
  let state = stateOf(doc)
  state = state.update({ selection: { anchor: state.doc.line(lineNo).to } }).state
  const view = {
    get state() { return state },
    dispatch(spec: Parameters<EditorState['update']>[0]) {
      state = state.update(spec).state
    },
  } as unknown as EditorView
  return { view, text: () => state.doc.toString() }
}

test('listIndentMore 命令：1. 下按 Tab 后文档缩进 3 格', () => {
  const { view, text } = fakeView('1. a\n2. b\n', 2)
  assert.equal(listIndentMore(view), true)
  assert.equal(text(), '1. a\n   2. b\n')
})

test('listIndentLess 命令：Shift+Tab 退回顶层', () => {
  const { view, text } = fakeView('1. a\n   2. b\n', 2)
  assert.equal(listIndentLess(view), true)
  assert.equal(text(), '1. a\n2. b\n')
})

test('非列表行命令返回 false，交给 indentWithTab 兜底', () => {
  const { view, text } = fakeView('hello\n', 1)
  assert.equal(listIndentMore(view), false)
  assert.equal(text(), 'hello\n')
})
