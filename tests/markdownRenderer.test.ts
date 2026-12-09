import test from 'node:test'
import assert from 'node:assert/strict'

import { ensureKatex, isKatexReady } from '../src/renderers/katex.ts'
import { fitMarkmapToWidth, markmapThemeTokens } from '../src/renderers/markmap.ts'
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

// ====== markmap 导出尺寸：与可视化栏同一套「按宽度适配、高度自然增长」 ======

test('markmap 导出按宽度适配，高度随内容增长（不再压进 360px）', () => {
  const fit = fitMarkmapToWidth(832, 998, 900)
  assert.equal(fit.scale, 1, '宽度放得下时不应缩小')
  assert.equal(fit.height, 1014, '高度应为内容高度 + 上下留白，而不是固定 360')
  assert.equal(fit.x, 8)
  assert.equal(fit.y, 8)
})

test('超宽 markmap 等比缩到容器宽度（与实时栏规则一致）', () => {
  const fit = fitMarkmapToWidth(1800, 400, 900)
  const scale = (900 - 16) / 1800
  assert.ok(Math.abs(fit.scale - scale) < 1e-12)
  assert.equal(fit.height, Math.round(400 * scale + 16))
})

test('markmap 居中时在容器内水平居中', () => {
  const fit = fitMarkmapToWidth(400, 300, 900, 'center')
  assert.equal(fit.scale, 1)
  assert.equal(fit.x, (900 - 400) / 2)
})

test('DOCX markmap 主题 token 跟随白纸 palette，分支色沿用默认', () => {
  const tokens = markmapThemeTokens(
    { 'mm-text': '#333333', 'mm-branch-1': '#aabbcc' },
    {
      bg: '#ffffff',
      text: '#1a2538',
      accent: '#2563eb',
      surface: '#f5f5f5',
      border: '#dddddd',
      secondaryText: '#666666',
      fontFamily: 'sans-serif',
      fontMono: 'monospace',
      isDark: false,
    },
  )
  assert.equal(tokens['mm-text'], '#1a2538')
  assert.equal(tokens['mm-bg'], '#ffffff')
  assert.equal(tokens['mm-link'], '#2563eb')
  assert.equal(tokens['mm-code-bg'], '#f5f5f5')
  assert.equal(tokens['mm-branch-1'], '#aabbcc')
})

// ====== renderSanitizedMarkdown：预览 HTML 必须经过用户 HTML 清洗 ======
// 背景：设置页的 MarkdownEditPreview 此前直接把 renderMarkdown 的输出塞进
// dangerouslySetInnerHTML，是全部 HTML 入口里唯一没清洗的一条（导入恶意
// 主题 / 片段即可执行脚本）。jsdom 提供 window 后动态加载被测模块。
import { JSDOM } from 'jsdom'

const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://example.test/' })
;(globalThis as any).window = dom.window
;(globalThis as any).document = dom.window.document
Object.defineProperty(globalThis, 'navigator', { value: dom.window.navigator, configurable: true })

const { renderSanitizedMarkdown } = (await import('../src/lib/markdownRenderer.ts')) as any

test('renderSanitizedMarkdown：移除 script 与 javascript: iframe，保留正常渲染', () => {
  assert.equal(typeof renderSanitizedMarkdown, 'function', 'renderSanitizedMarkdown 应存在')
  const html = renderSanitizedMarkdown(
    '<script>alert(1)</script>\n\n<iframe src="javascript:alert(1)"></iframe>\n\n**hi**\n',
  )
  assert.ok(!html.includes('<script'), 'script 必须被移除')
  assert.ok(!html.includes('javascript:'), 'javascript: iframe 必须被移除')
  assert.match(html, /<strong>hi<\/strong>/, '正常 markdown 渲染保留')
})

// ====== 导出图表尺寸：Mermaid 自然宽度固化（所有图类型共用） ======
const { normalizeMermaidSvgSizes } = (await import('../src/lib/diagramSizing.ts')) as any

test('normalizeMermaidSvgSizes：width=100% 固化为自然宽度，高度按 viewBox 比例', () => {
  const host = dom.window.document.createElement('div')
  host.innerHTML = '<div class="mermaid"><svg width="100%" viewBox="-10 -10 400 300" style="max-width: 400px"><g/></svg></div>'
  normalizeMermaidSvgSizes(host)
  const svg = host.querySelector('svg')!
  assert.equal(svg.getAttribute('width'), '400')
  assert.equal(svg.getAttribute('height'), '300')
})

test('normalizeMermaidSvgSizes：小数自然宽度按 viewBox 比例换算', () => {
  const host = dom.window.document.createElement('div')
  host.innerHTML =
    '<div class="mermaid"><svg width="100%" viewBox="0 0 437.591064453125 581.1497192382812" style="max-width: 437.591064453125px"></svg></div>' +
    '<div class="mermaid"><svg width="100%" viewBox="0 0 200 100" style="max-width: 120px"></svg></div>'
  normalizeMermaidSvgSizes(host)
  const [a, b] = Array.from(host.querySelectorAll('svg'))
  assert.equal(a.getAttribute('width'), '438')
  assert.equal(a.getAttribute('height'), '581')
  assert.equal(b.getAttribute('width'), '120')
  assert.equal(b.getAttribute('height'), '60')
})

test('normalizeMermaidSvgSizes：没有自然宽度或 viewBox 时不改动（交给 CSS 兜底）', () => {
  const host = dom.window.document.createElement('div')
  host.innerHTML = '<div class="mermaid"><svg width="100%" viewBox="0 0 200 100"></svg></div>'
  normalizeMermaidSvgSizes(host)
  const svg = host.querySelector('svg')!
  assert.equal(svg.getAttribute('width'), '100%')
  assert.equal(svg.getAttribute('height'), null)
})

test('normalizeMermaidSvgSizes：venn 标题上方留白，避免被 viewBox 裁切', () => {
  // venn 标题 y=font-size、dominant-baseline=middle，字体行框会越过 viewBox 顶边；
  // 导出时 min-y 下移、高度增加，标题完整落在视口内。
  const host = dom.window.document.createElement('div')
  host.innerHTML =
    '<div class="mermaid"><svg width="100%" viewBox="0 0 800 450" style="max-width: 800px">' +
    '<text class="venn-title" y="16" font-size="16px" dominant-baseline="middle">技能分布</text>' +
    '</svg></div>'
  normalizeMermaidSvgSizes(host)
  const svg = host.querySelector('svg')!
  assert.equal(svg.getAttribute('viewBox'), '0 -10 800 460')
  assert.equal(svg.getAttribute('width'), '800')
  assert.equal(svg.getAttribute('height'), '460')
})

test('normalizeMermaidSvgSizes：普通 Mermaid 图不改 viewBox', () => {
  const host = dom.window.document.createElement('div')
  host.innerHTML = '<div class="mermaid"><svg width="100%" viewBox="0 0 400 300" style="max-width: 400px"><text>普通</text></svg></div>'
  normalizeMermaidSvgSizes(host)
  assert.equal(host.querySelector('svg')!.getAttribute('viewBox'), '0 0 400 300')
})
