import test from 'node:test'
import assert from 'node:assert/strict'

import { ensureKatex, isKatexReady } from '../src/renderers/katex.ts'
import { getMarkdownIt, renderMarkdown } from '../src/lib/markdownRenderer.ts'
import { toggleTaskAtLine } from '../src/lib/taskList.ts'

test('top-level blocks carry data-md-start/end ranges', () => {
  const html = renderMarkdown('# Title\n\nFirst paragraph\n\n- a\n- b\n\n```js\ncode\n```\n')
  assert.match(html, /<h1[^>]*data-md-start="1"[^>]*data-md-end="2"/)
  assert.match(html, /<p[^>]*data-md-start="3"[^>]*data-md-end="4"/)
  assert.match(html, /<ul[^>]*data-md-start="5"[^>]*data-md-end="7"/)
  assert.match(html, /<pre[^>]*data-md-start="8"[^>]*data-md-end="11"/)
})

test('source ranges include front matter lines', () => {
  const html = renderMarkdown('---\ntitle: x\n---\n\n# T\n')
  assert.match(html, /<h1[^>]*data-md-start="5"[^>]*data-md-end="6"/)
  assert.match(html, /<h1[^>]*data-source-line="5"/)
})

test('nested fences carry their own source line range', () => {
  const html = renderMarkdown('> ```js\n> const x = 1\n> ```\n')
  assert.match(html, /<pre[^>]*data-source-line="1"[^>]*data-source-line-end="4"/)
})

test('fence range is absolute after front matter', () => {
  const html = renderMarkdown('---\ntitle: x\n---\n\n```js\ncode\n```\n')
  assert.match(html, /<pre[^>]*data-source-line="5"[^>]*data-md-start="5"[^>]*data-md-end="8"/)
})

test('tables, quotes, and indented code carry ranges', () => {
  const html = renderMarkdown('> q\n\n| a | b |\n| - | - |\n| 1 | 2 |\n\n    code\n')
  assert.match(html, /<blockquote[^>]*data-md-start="1"[^>]*data-md-end="2"/)
  assert.match(html, /<table[^>]*data-md-start="3"[^>]*data-md-end="6"/)
  assert.match(html, /<pre[^>]*data-md-start="7"[^>]*data-md-end="8"/)
})

test('BOM + front matter keeps absolute task lines', () => {
  const content = '﻿---\ntitle: x\n---\n\n- [ ] a\n- [ ] b\n'
  const html = renderMarkdown(content)
  const lines = [...html.matchAll(/<li[^>]*data-source-line="(\d+)"/g)].map((m) => Number(m[1]))
  assert.deepEqual(lines, [5, 6])
  const next = toggleTaskAtLine(content, lines[0], true)
  assert.ok(next?.includes('- [x] a'), 'first task should be checked')
  assert.ok(next?.includes('- [ ] b'), 'second task should stay unchecked')
})

// 回归：KaTeX 是异步加载的，首次渲染可能早于插件就绪。旧实现只按插件扩展缓存
// markdown-it 实例，导致随后即使 KaTeX 已加载，`$...$` 仍会一直渲染成源码。
test('KaTeX 就绪后重建 markdown-it 实例，公式不再降级为源码', async () => {
  assert.equal(isKatexReady(), false, '测试进程内 KaTeX 应处于未加载状态')

  const before = getMarkdownIt()
  assert.equal(getMarkdownIt(), before, '未就绪时重复获取应命中缓存')

  const beforeHtml = before.render('公式 $x^2$ 和价格 $5')
  assert.ok(!beforeHtml.includes('class="katex"'), '插件未加载时不应渲染公式')
  assert.ok(beforeHtml.includes('$x^2$'), '插件未加载时应保留源码')

  const ok = await ensureKatex()
  assert.equal(ok, true)
  assert.equal(isKatexReady(), true)

  const after = getMarkdownIt()
  assert.notEqual(after, before, 'KaTeX 就绪后应重建实例')

  const afterHtml = after.render('公式 $x^2$ 和价格 $5')
  assert.ok(afterHtml.includes('class="katex"'), '就绪后应渲染原生公式 DOM')
  assert.ok(afterHtml.includes('$5'), '货币不应被误判为公式')
})

test('complex nodes carry data-md-source for serializer recovery', async () => {
  await ensureKatex()
  const inline = renderMarkdown('a $x^2$ b')
  assert.ok(inline.includes('data-md-source="$x^2$"'), inline)
  const block = renderMarkdown('$$\nx^2\n$$\n')
  assert.ok(block.includes('data-md-source="$$\nx^2\n$$"'), block)
  const img = renderMarkdown('![alt](a.png)')
  assert.ok(img.includes('data-md-source="![alt](a.png)"'), img)
  const foot = renderMarkdown('a[^1]\n\n[^1]: note')
  assert.ok(foot.includes('data-md-source="[^1]"'), foot)
  const mermaid = renderMarkdown('```mermaid\ngraph TD;A-->B\n```')
  assert.ok(mermaid.includes('data-md-source="```mermaid\ngraph TD;A--&gt;B\n```"'), mermaid)
  const toc = renderMarkdown('# T\n\n[toc]\n')
  assert.ok(toc.includes('data-md-source="[toc]"'), toc)
})

test('代码块：已注册语言高亮，未知语言退化为纯文本', () => {
  const md = getMarkdownIt()

  const js = md.render('```js\nconst x = 1\n```')
  assert.ok(js.includes('hljs-keyword'), 'JavaScript 关键字应高亮')
  assert.ok(js.includes('language-js'), '语言 class 应保留')

  const ts = md.render('```ts\nconst x: number = 1\n```')
  assert.ok(ts.includes('hljs-keyword'), 'TypeScript 关键字应高亮')

  const info = md.render('```js title="demo"\nconst y = 2\n```')
  assert.ok(info.includes('language-js'), 'info string 附带信息时仍按第一个 token 识别语言')

  const unknown = md.render('```foobar\nconst x = 1\n```')
  assert.ok(unknown.includes('data-lang="foobar"'), '未知语言应保留 data-lang')
  assert.ok(!unknown.includes('hljs-keyword'), '未知语言不应被 highlightAuto 误判')

  const auto = md.render('```\nconst x = 1\n```')
  assert.ok(auto.includes('data-lang="auto"'), '未标注语言应走自动识别')
  assert.ok(auto.includes('hljs-keyword'), '自动识别应能高亮常见关键字')
})

test('markmap 围栏渲染为占位块并保留源码', () => {
  const html = getMarkdownIt().render('```markmap\n# 根节点\n- 分支\n```')
  assert.ok(html.includes('class="markmap"'), html)
  assert.ok(html.includes('data-source="# 根节点\n- 分支\n"'), html)
  assert.ok(!html.includes('hljs'), 'markmap 不应走代码高亮')
})

test('markmap 大小写与 info string 后缀都能识别', () => {
  const html = getMarkdownIt().render('```Markmap title="demo"\n# 根\n```')
  assert.ok(html.includes('class="markmap"'), html)
})
