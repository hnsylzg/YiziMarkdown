/**
 * 源码模式等宽范围：只覆盖行首空白和 Markdown 标记，正文不进入等宽。
 * 对应 Typora 源码模式的 `.cm-startspace` / `.cm-block-start` 处理。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EditorState } from '@codemirror/state'
import { markdown, markdownLanguage } from '@codemirror/lang-markdown'
import { sourceMonoRanges } from '../src/lib/cm-source-mono.ts'

function stateOf(doc: string): EditorState {
  return EditorState.create({ doc, extensions: [markdown({ base: markdownLanguage })] })
}

/** 返回落在等宽范围内的文本（按文档顺序） */
function monoTexts(doc: string, from?: number, to?: number): string[] {
  const state = stateOf(doc)
  return sourceMonoRanges(state, from, to).map((r) => doc.slice(r.from, r.to))
}

test('行首缩进空格与列表标记进入等宽范围', () => {
  assert.deepEqual(monoTexts('  - item\n'), ['  ', '-'])
})

test('标题 / 引用 / 无序 / 有序列表的标记进入等宽范围', () => {
  assert.deepEqual(monoTexts('# H\n> q\n- i\n1. o\n'), ['#', '>', '-', '1.'])
})

test('行内标记（加粗/斜体/删除线/代码/链接）只覆盖记号，不覆盖正文', () => {
  assert.deepEqual(
    monoTexts('**b** *i* ~~s~~ `c` [l](u)\n'),
    ['**', '**', '*', '*', '~~', '~~', '`', '`', '[', ']', '(', ')'],
  )
})

test('任务项：列表标记与 [ ] 都进入等宽范围', () => {
  assert.deepEqual(monoTexts('- [ ] t\n'), ['-', '[ ]'])
})

test('表格竖线与分隔行进入等宽范围，单元格正文不进入', () => {
  assert.deepEqual(
    monoTexts('| a | b |\n| --- | --- |\n| 1 | 2 |\n'),
    ['|', '|', '|', '| --- | --- |', '|', '|', '|'],
  )
})

test('分割线整行进入等宽范围', () => {
  assert.deepEqual(monoTexts('---\n'), ['---'])
})

test('围栏代码块：围栏与语言标记进入等宽范围，代码内容不进入', () => {
  const doc = '```js\ncode\n```\n'
  assert.deepEqual(monoTexts(doc), ['```', 'js', '```'])
})

test('只处理传入的可见区间，且结果按位置排序', () => {
  const doc = '# one\n- two\n'
  const state = stateOf(doc)
  const line2 = state.doc.line(2)
  const ranges = sourceMonoRanges(state, line2.from, line2.to)
  assert.deepEqual(ranges.map((r) => doc.slice(r.from, r.to)), ['-'])
  for (let i = 1; i < ranges.length; i++) assert.ok(ranges[i].from >= ranges[i - 1].from)
})
