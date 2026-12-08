/**
 * 实时编辑栏统一块间距的纯函数测试。
 *
 * 背景：此前段距由「空行 → 前一个非空块下边框」和各类 widget 自己的内边距
 * 拼出来，实测同一文档里相邻块的空隙从 2px 到 22px 不等。现在统一成：
 * 任意两个相邻顶层块的边界只留一份 `--live-block-gap`，并优先贴在可见的一侧。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EditorState } from '@codemirror/state'
import { markdown, markdownLanguage } from '@codemirror/lang-markdown'
import { ensureSyntaxTree } from '@codemirror/language'
import {
  collectTopLevelBlocks,
  placeBlockGap,
} from '../src/lib/liveBlockGaps.ts'

function stateOf(doc: string) {
  const state = EditorState.create({ doc, extensions: [markdown({ base: markdownLanguage })] })
  // 单元测试里同步解析完整篇，避免拿到半棵树
  ensureSyntaxTree(state, doc.length, 5000)
  return state
}

test('collectTopLevelBlocks：标题与紧邻正文是两个块（没有空行也算）', () => {
  const state = stateOf('## 标题\n紧接正文\n')
  assert.deepEqual(collectTopLevelBlocks(state, null), [
    { startLine: 1, endLine: 1 },
    { startLine: 2, endLine: 2 },
  ])
})

test('collectTopLevelBlocks：列表整体算一个块，列表项之间不是块边界', () => {
  const state = stateOf('- 一\n- 二\n\n段落\n')
  assert.deepEqual(collectTopLevelBlocks(state, null), [
    { startLine: 1, endLine: 2 },
    { startLine: 4, endLine: 4 },
  ])
})

test('collectTopLevelBlocks：跳过元信息块', () => {
  const doc = '---\ntitle: x\n---\n\n# 标题\n'
  const state = stateOf(doc)
  assert.deepEqual(collectTopLevelBlocks(state, { from: 0, to: 17 }), [
    { startLine: 5, endLine: 5 },
  ])
})

test('placeBlockGap：优先贴在可见的下一块首行顶部', () => {
  assert.deepEqual(placeBlockGap(3, 5, new Set()), { kind: 'top', line: 5 })
  // 上一块是块级 widget、下一行可见：仍然贴下一行，widget 不需要额外内边距
  assert.deepEqual(placeBlockGap(3, 5, new Set([3])), { kind: 'top', line: 5 })
})

test('placeBlockGap：下一行被 widget 隐藏时贴上一块末行底部', () => {
  assert.deepEqual(placeBlockGap(3, 6, new Set([6])), { kind: 'bottom', line: 3 })
})

test('placeBlockGap：两侧都是块级 widget 时落到中间空行', () => {
  assert.deepEqual(placeBlockGap(3, 6, new Set([3, 6])), { kind: 'blank', line: 4 })
})

test('placeBlockGap：两侧都是块级 widget 且紧邻时没有落脚点', () => {
  assert.equal(placeBlockGap(3, 4, new Set([3, 4])), null)
})
