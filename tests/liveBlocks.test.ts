/**
 * 实时模式块级装饰（`cm-live-blocks.ts`）的区间计算回归测试。
 *
 * 背景：用户报"公式之后的内容在实时模式下不渲染"。排查发现 `$$…$$` 的区间计算有两处缺陷：
 *   1) 找不到闭合行时 `endLine` 兜底成**文档最后一行** ⇒ 生成「从 $$ 到文档末尾」的替换，吞掉正文
 *   2) 闭合检测只认「整行恰好是 $$」，`…$$` 挂在行尾时永远匹配不上 ⇒ 必然走 1 的兜底
 * 两条都会把正文吞掉，所以这里对三种形态各写一条用例：
 *   合法闭合 / 闭合挂行尾 / **完全没有闭合**（最危险的一条）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EditorState } from '@codemirror/state'
import { markdown, markdownLanguage } from '@codemirror/lang-markdown'
import { ensureSyntaxTree, syntaxTree } from '@codemirror/language'
import { useSettingsStore } from '../src/stores/settingsStore.ts'
import {
  liveBlocksBundle,
  docAnalysis,
  selectionTouchesBlock,
} from '../src/lib/cm-live-blocks.ts'

// 块级公式渲染由 katex 插件开关控制，测试里必须显式打开
useSettingsStore.setState({ enabledPlugins: ['katex'] })

const [blockDecorField] = liveBlocksBundle()

const TAIL = '\n---\n\n## 显式对齐示例\n\n这一段必须仍然可见\n'

function docOf(body: string) {
  return `---\ntitle: x\n---\n${body}${TAIL}`
}

/** 返回块装饰覆盖到的最末位置；无装饰为 0 */
function lastCovered(doc: string) {
  const state = EditorState.create({ doc, extensions: [markdown(), blockDecorField] })
  const deco = state.field(blockDecorField)
  let last = 0
  deco.between(0, doc.length, (_from, to) => { if (to > last) last = to })
  return { last, total: doc.length, deco }
}

test('合法闭合（$$ 独占一行）：区间只覆盖公式块，不吞后续内容', () => {
  const doc = docOf('\n# 正文\n\n$$\n\\int x\\,dx\n$$\n')
  const { last, total } = lastCovered(doc)
  assert.ok(last > 0, '应当有块装饰（公式块）')
  assert.ok(last < total - 1, `装饰覆盖到了文档末尾（${last}/${total}）`)
  assert.ok(doc.slice(last).includes('这一段必须仍然可见'), '装饰之后必须还有内容')
})

test('闭合挂在公式行尾（…$$）：同样不能吞后续内容（旧代码会走兜底）', () => {
  const doc = docOf('\n$$\n\\int x\\,dx\n\\sqrt{\\pi}$$\n')
  const { last, total } = lastCovered(doc)
  assert.ok(last > 0, '应当有块装饰（公式块）')
  assert.ok(last < total - 1, `装饰覆盖到了文档末尾（${last}/${total}）`)
  assert.ok(doc.slice(last).includes('这一段必须仍然可见'), '装饰之后必须还有内容')
})

test('完全没有闭合 $$：不生成任何替换（不能吞掉整个文档 —— 最危险的一条）', () => {
  const doc = docOf('\n$$\n\\int x\\,dx\n\n正文还在这里\n')
  const { last, total } = lastCovered(doc)
  assert.ok(last < total - 1, `装饰覆盖到了文档末尾（${last}/${total}）—— 正文被吞掉了`)
  assert.ok(doc.slice(last).includes('正文还在这里'), '没有闭合就不该替换掉后续正文')
})

test('光标进入公式块时，源码行带编辑内边距（首末行另有上下内边距）', () => {
  const doc = docOf('\n# 正文\n\n$$\na+b\n$$\n')
  const state = EditorState.create({
    doc,
    selection: { anchor: doc.indexOf('a+b') },
    extensions: [markdown(), blockDecorField],
  })
  const classes: string[] = []
  state.field(blockDecorField).between(0, doc.length, (_from, _to, value) => {
    const cls = (value as { spec?: { class?: string } }).spec?.class
    if (cls) classes.push(cls)
  })
  assert.ok(classes.includes('cm-md-block-edit'), '公式源码行应有左右内边距')
  assert.ok(classes.includes('cm-md-block-edit-first'), '公式首行应有上内边距')
  assert.ok(classes.includes('cm-md-block-edit-last'), '公式末行应有下内边距')
})

test('光标在公式块外时不加编辑内边距（渲染态不额外占高）', () => {
  const doc = docOf('\n# 正文\n\n$$\na+b\n$$\n')
  const state = EditorState.create({
    doc,
    selection: { anchor: doc.indexOf('这一段必须仍然可见') },
    extensions: [markdown(), blockDecorField],
  })
  const classes: string[] = []
  state.field(blockDecorField).between(0, doc.length, (_from, _to, value) => {
    const cls = (value as { spec?: { class?: string } }).spec?.class
    if (cls) classes.push(cls)
  })
  assert.ok(!classes.some((c) => c.includes('cm-md-block-edit')), '渲染态不应有编辑内边距')
})

test('相邻行内公式（$a$$b$，中间无空格）仍按行内公式渲染', () => {
  const doc = docOf('\n$xxx$$xxx$\n')
  const state = EditorState.create({
    doc,
    selection: { anchor: doc.indexOf('这一段必须仍然可见') },
    extensions: [markdown(), blockDecorField],
  })
  const blocks: Array<{ from: number; to: number }> = []
  state.field(blockDecorField).between(0, doc.length, (from, to, value) => {
    const spec = (value as { spec?: { widget?: unknown; block?: boolean } }).spec
    if (spec?.widget && spec.block) blocks.push({ from, to })
  })
  assert.ok(
    blocks.some((b) => doc.slice(b.from, b.to) === '$xxx$$xxx$'),
    '两个紧邻的 $…$ 应整行替换成行内公式 widget，而不是保留源码',
  )
})

test('HTML 容器跨空行：一个 blockquote widget 覆盖整段，而不是拆成多块', () => {
  const doc = docOf('\n<blockquote>\n第一段\n\n第二段\n</blockquote>\n\nEND\n')
  const state = EditorState.create({ doc, extensions: [markdown(), blockDecorField] })
  const blocks: Array<{ from: number; to: number }> = []
  state.field(blockDecorField).between(0, doc.length, (from, to, value) => {
    const spec = (value as { spec?: { widget?: unknown; block?: boolean } }).spec
    if (spec?.widget && spec.block) blocks.push({ from, to })
  })
  assert.equal(blocks.length, 1, '整段 HTML 应只有一个块 widget')
  assert.equal(
    doc.slice(blocks[0].from, blocks[0].to),
    '<blockquote>\n第一段\n\n第二段\n</blockquote>',
  )
})

test('引用里的行内 HTMLBlock（<center>）不生成整块 widget，后续引用行不被吞掉', () => {
  const doc = docOf('\n> 引用块内\n>\n> <center>居中文字</center>\n>\n> 引用内其他文字。\n')
  const state = EditorState.create({ doc, extensions: [markdown(), blockDecorField] })
  const blocks: Array<{ from: number; to: number }> = []
  state.field(blockDecorField).between(0, doc.length, (from, to, value) => {
    const spec = (value as { spec?: { widget?: unknown; block?: boolean } }).spec
    if (spec?.widget && spec.block) blocks.push({ from, to })
  })
  assert.equal(blocks.length, 0, '引用内的 <center> 应走行内 HTML，而不是整块替换')
})

/* ------------------------------------------------------------------ */
/*  大文档交互性能：文档级分析缓存 + 选区敏感的块重建                    */
/* ------------------------------------------------------------------ */

test('docAnalysis：同一文档对象复用缓存，文档变化后重新分析', () => {
  const doc = docOf('\n# 正文\n\n[^1]: 脚注定义\n\n正文引用[^1]。\n')
  const state = EditorState.create({ doc, extensions: [markdown()] })
  const a = docAnalysis(state.doc)
  const b = docAnalysis(state.doc)
  assert.equal(a, b, '同一 Text 对象必须返回同一个分析结果')
  assert.deepEqual(a.allLines, state.doc.toString().split('\n'))
  assert.ok(a.fn.definitionLines.size > 0, '脚注定义行必须被分析出来')

  const changed = state.update({ changes: { from: 0, insert: 'x' } })
  assert.notEqual(docAnalysis(changed.state.doc), a, '文档变化后必须重新分析')
})

test('selectionTouchesBlock：单行候选与区间候选的命中判断', () => {
  const index = { lines: [3, 8, 20], intervals: [[10, 12], [30, 35]] as Array<[number, number]> }
  assert.equal(selectionTouchesBlock(index, 1, 2), false)
  assert.equal(selectionTouchesBlock(index, 3, 3), true, '命中单行候选')
  assert.equal(selectionTouchesBlock(index, 13, 15), false)
  assert.equal(selectionTouchesBlock(index, 11, 11), true, '命中区间内部')
  assert.equal(selectionTouchesBlock(index, 5, 11), true, '选区跨越区间')
  assert.equal(selectionTouchesBlock(index, 36, 40), false)
})

test('光标进出代码块：移出后 widget 必须恢复（旧索引覆盖被抑制的块）', () => {
  const doc = docOf('\n# 正文\n\n```js\nconst a = 1\n```\n\n尾段\n')
  const blockWidgets = (state: EditorState) => {
    const out: Array<{ from: number; to: number }> = []
    state.field(blockDecorField).between(0, state.doc.length, (from, to, value) => {
      const spec = (value as { spec?: { widget?: unknown; block?: boolean } }).spec
      if (spec?.widget && spec.block) out.push({ from, to })
    })
    return out
  }

  const outsidePos = doc.length - 1
  const state = EditorState.create({
    doc,
    selection: { anchor: outsidePos },
    extensions: [markdown(), blockDecorField],
  })
  assert.equal(blockWidgets(state).length, 1, '光标在块外时应有代码块 widget')

  const codePos = doc.indexOf('const a')
  const inside = state.update({ selection: { anchor: codePos } })
  assert.equal(blockWidgets(inside.state).length, 0, '光标进入代码块后应恢复源码')

  const backOutside = inside.state.update({ selection: { anchor: outsidePos } })
  assert.equal(blockWidgets(backOutside.state).length, 1, '光标移出后必须重新生成 widget')
})

test('语法树推进后，后面才解析到的表格要补上块装饰（虚拟化模式）', () => {
  const filler = '段落文字，用于把文档拉长到初始解析范围之外。\n\n'.repeat(300)
  const doc = `# 标题\n\n${filler}| 列 A | 列 B |\n| --- | --- |\n| 1 | 2 |\n`
  const state = EditorState.create({
    doc,
    extensions: [markdown({ base: markdownLanguage }), blockDecorField],
  })
  assert.ok(syntaxTree(state).length < doc.length, '初始语法树应只覆盖前一部分')

  const hasTable = (s: EditorState) => {
    let found = false
    s.field(blockDecorField).between(0, s.doc.length, (from, to, value) => {
      const spec = (value as { spec?: { widget?: unknown; block?: boolean } }).spec
      if (spec?.widget && spec.block && s.doc.sliceString(from, to).includes('| 列 A |')) {
        found = true
      }
    })
    return found
  }
  assert.equal(hasTable(state), false, '初始构建时表格还没解析到，不应有表格 widget')

  const full = ensureSyntaxTree(state, state.doc.length, 5000)
  assert.ok(full && full.length === state.doc.length, '应能强制解析整篇')
  const tr = state.update({})
  assert.equal(hasTable(tr.state), true, '解析推进事务必须触发块装饰重建')
})
