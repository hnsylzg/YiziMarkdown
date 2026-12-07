/**
 * liveParseSync.ts 的回归测试。
 *
 * 背景：CodeMirror 的语法解析是后台分片进行的，解析推进后会派发一个
 * 只带 Language.setState effect 的事务（有时是 forceParsing 的空事务）。
 * 实时装饰插件原来只认 docChanged / viewportChanged / selectionSet，
 * 这类事务一条都不满足 —— 整篇渲染下，打开时只解析了前 3000 字符，
 * 后半篇的装饰就永远缺失，直到用户点一下（selectionSet）。
 *
 * syntaxTreeAdvanced 用「事务前后语法树引用是否变化」来识别这类事务，
 * 不依赖 CM 内部 effect 名称。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EditorState } from '@codemirror/state'
import { markdown } from '@codemirror/lang-markdown'
import { ensureSyntaxTree, syntaxTree } from '@codemirror/language'
import { syntaxTreeAdvanced } from '../src/lib/liveParseSync.ts'

function longDoc(): string {
  const parts: string[] = []
  for (let i = 0; i < 200; i++) {
    parts.push(`## 第 ${i} 节`, '', `这是第 ${i} 节的正文内容，用来把文档拉长到超过初始解析范围。`, '')
  }
  return parts.join('\n')
}

test('后台解析推进后，空事务会被识别为语法树前进', () => {
  const doc = longDoc()
  assert.ok(doc.length > 6000, '测试文档必须超过初始解析的 3000 字符')
  const state = EditorState.create({ doc, extensions: [markdown()] })
  assert.ok(
    syntaxTree(state).length < doc.length,
    '初始语法树应只覆盖文档前一部分（解析是分片的）',
  )

  const full = ensureSyntaxTree(state, doc.length, 5000)
  assert.ok(full && full.length === doc.length, '应能在超时内强制解析整篇')

  // 解析完成本身不会自动产生事务；forceParsing 会派发空事务，
  // apply 之后状态里的语法树才更新。这里模拟同一个空事务。
  const tr = state.update({})
  assert.equal(syntaxTreeAdvanced(tr), true, '语法树前进必须被识别')
  assert.equal(syntaxTree(tr.state).length, doc.length, '事务后状态应持有完整语法树')
})

test('已完整解析时，普通事务不会误判为解析推进', () => {
  const doc = '# 标题\n\n一段短文本。\n'
  const state = EditorState.create({ doc, extensions: [markdown()] })
  assert.equal(syntaxTree(state).length, doc.length, '短文档初始化即解析完整')

  const empty = state.update({})
  assert.equal(syntaxTreeAdvanced(empty), false, '空事务不应触发重建')

  const selection = state.update({ selection: { anchor: 2 } })
  assert.equal(syntaxTreeAdvanced(selection), false, '选区事务不应触发重建')
})

test('文档变化本身由 docChanged 负责，工具函数不重复报告', () => {
  const doc = '# 标题\n\n一段短文本。\n'
  const state = EditorState.create({ doc, extensions: [markdown()] })
  const tr = state.update({ changes: { from: doc.length, insert: '追加' } })
  assert.equal(syntaxTreeAdvanced(tr), false)
})
