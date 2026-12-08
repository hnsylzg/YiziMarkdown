/**
 * 实时编辑栏列表层级布局的纯函数测试。
 *
 * 目标（与用户确认过的范围）：
 *  · 正文缩进对齐：无序 / 有序 / 任务列表的正文都落在每级 2em；
 *  · 续行、子段落跟随同一正文起点（含自动换行）；
 *  · 嵌套列表上下补一份统一留白。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EditorState } from '@codemirror/state'
import { markdown, markdownLanguage } from '@codemirror/lang-markdown'
import { ensureSyntaxTree } from '@codemirror/language'
import {
  collectListBodyLines,
  collectNestedLists,
  listContentIndentEm,
} from '../src/lib/liveListLayout.ts'

function stateOf(doc: string) {
  const state = EditorState.create({ doc, extensions: [markdown({ base: markdownLanguage })] })
  ensureSyntaxTree(state, doc.length, 5000)
  return state
}

test('listContentIndentEm：每级 2em，最小一级', () => {
  assert.equal(listContentIndentEm(1), 2)
  assert.equal(listContentIndentEm(2), 4)
  assert.equal(listContentIndentEm(0), 2)
})

test('collectNestedLists：顶层列表不算嵌套，子列表各自成段', () => {
  const state = stateOf('- 父\n  - 子\n    - 孙\n- 父二\n')
  assert.deepEqual(
    collectNestedLists(state).map((r) => [r.startLine, r.endLine, r.quoted]),
    // 第一层嵌套列表包含它的子列表行（2–3），最内层只有第 3 行
    [[2, 3, false], [3, 3, false]],
  )
})

test('collectNestedLists：只有顶层列表时为空', () => {
  const state = stateOf('- 一\n- 二\n')
  assert.deepEqual(collectNestedLists(state), [])
})

test('collectNestedLists：引用里的嵌套列表标记为 quoted（不在引用底色上开洞）', () => {
  const state = stateOf('> - 父\n>   - 子\n')
  assert.deepEqual(
    collectNestedLists(state).map((r) => [r.startLine, r.endLine, r.quoted]),
    [[2, 2, true]],
  )
})

test('collectListBodyLines：续行与松散段落都要对齐到正文', () => {
  const state = stateOf('- 父项\n  续行\n- 子项\n\n  子段落一\n  子段落二\n')
  assert.deepEqual(
    collectListBodyLines(state).map((l) => [l.line, l.depth, l.prefixLength]),
    [[2, 1, 0], [5, 1, 0], [6, 1, 0]],
  )
})

test('collectListBodyLines：嵌套列表里的续行按嵌套深度', () => {
  const state = stateOf('- 父二\n  - 嵌套子\n    嵌套续行\n')
  assert.deepEqual(
    collectListBodyLines(state).map((l) => [l.line, l.depth, l.prefixLength]),
    [[3, 2, 0]],
  )
})

test('collectListBodyLines：引用里的列表续行带 > 前缀长度', () => {
  const state = stateOf('> - 引用项\n>   续行\n')
  assert.deepEqual(
    collectListBodyLines(state).map((l) => [l.line, l.depth, l.prefixLength]),
    [[2, 1, 2]],
  )
})
