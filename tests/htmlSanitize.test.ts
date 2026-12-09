/**
 * htmlSanitize.ts 的清洗行为回归测试。
 *
 * 此前 sanitizeUserHtml 在 Node 里直接原样返回（purifier() 只认浏览器形态的
 * DOMPurify 实例），导致清洗逻辑零测试覆盖。这里用 jsdom 提供 window，
 * 让真实的 DOMPurify 跑起来，覆盖：
 *   · 危险标签 / 危险 URL 必须被移除；
 *   · 合法 iframe（http(s) 与协议相对 //）必须保留并补 lazy / no-referrer；
 *   · data-* 属性必须保留（行号、源码映射依赖它们）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { JSDOM } from 'jsdom'

// 必须在 import htmlSanitize 之前准备好 window（purifier() 运行时检查）
const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://example.test/' })
;(globalThis as any).window = dom.window
;(globalThis as any).document = dom.window.document
// Node 24 的 globalThis.navigator 是只读 getter，只能 defineProperty 覆盖
Object.defineProperty(globalThis, 'navigator', { value: dom.window.navigator, configurable: true })

const { sanitizeUserHtml, setSanitizedHtml } = await import('../src/lib/htmlSanitize.ts')
const { readDiagramSource, rememberDiagramSource } = await import('../src/lib/diagramSource.ts')

test('mermaid 源码含 --> 时 data-source 会被清洗掉；渲染前要兜底读 textContent 并写回', () => {
  const raw = '<div class="mermaid" data-source="graph LR; A--&gt;B">graph LR; A--&gt;B</div>'
  const out = sanitizeUserHtml(raw)
  assert.ok(!out.includes('data-source'), 'SAFE_FOR_XML 会丢掉含 --> 的属性（这就是导出失败的根因）')

  const holder = document.createElement('div')
  holder.innerHTML = out
  const el = holder.querySelector('.mermaid')!
  const code = readDiagramSource(el)
  assert.equal(code, 'graph LR; A-->B', '首次渲染前必须能从 textContent 读到源码')
  rememberDiagramSource(el, code)
  assert.equal(el.getAttribute('data-source'), 'graph LR; A-->B', '源码要写回 data-source')

  // 渲染完成后 textContent 变成 SVG 样式 + 文本，源码仍必须可读，否则导出会拿它去 parse
  el.innerHTML = '<svg><style>#mmd-x{font-family:system-ui}</style></svg>'
  assert.equal(readDiagramSource(el), 'graph LR; A-->B')
})

test('rememberDiagramSource 不覆盖已有的 data-source（未清洗路径）', () => {
  const el = document.createElement('div')
  el.setAttribute('data-source', 'graph TD; A-->B')
  rememberDiagramSource(el, 'other')
  assert.equal(el.getAttribute('data-source'), 'graph TD; A-->B')
})

test('移除 script 标签，保留正常内容', () => {
  const out = sanitizeUserHtml('<p>hi</p><script>alert(1)</script>')
  assert.ok(!out.includes('<script'), 'script 必须被移除')
  assert.ok(out.includes('hi'), '正常内容必须保留')
})

test('移除 javascript: URL 的 iframe', () => {
  const out = sanitizeUserHtml('<iframe src="javascript:alert(1)"></iframe>')
  assert.ok(!out.includes('javascript:'), 'javascript: iframe 必须被移除')
})

test('保留 http(s) iframe 并补 referrerpolicy（不要求 lazy —— 打开即加载）', () => {
  const out = sanitizeUserHtml('<iframe src="https://player.bilibili.com/embed"></iframe>')
  assert.ok(out.includes('https://player.bilibili.com/embed'), 'http iframe 必须保留')
  assert.ok(out.includes('referrerpolicy="no-referrer"'), '应补 referrerpolicy')
  assert.ok(!out.includes('loading="lazy"'), '不能加 lazy：隐藏预览在屏幕外，会导致打开文档时不加载/不播放')
})

test('保留协议相对（//）iframe —— B 站等嵌入代码的常见写法，并补成 https:', () => {
  const out = sanitizeUserHtml('<iframe src="//player.bilibili.com/player.html?bvid=BV1"></iframe>')
  // Tauri 自定义协议下 // 会解析成 tauri://host 而加载失败，必须规范化为 https:
  assert.ok(out.includes('src="https://player.bilibili.com/player.html?bvid=BV1"'), `应保留并补 https:，实际：${out}`)
  assert.ok(out.includes('referrerpolicy="no-referrer"'), 'hook 应已运行（补了 referrerpolicy）—— 证明不是原样返回')
})

test('保留 data-* 属性（行号 / 源码映射依赖）', () => {
  const out = sanitizeUserHtml('<div data-line="3">x</div>')
  assert.ok(out.includes('data-line="3"'), 'data-* 属性必须保留')
})


test('setSanitizedHtml：写入前清洗，script 不落地；mermaid 占位与 katex 内联样式保留', () => {
  // 背景：PPTX 导出把 buildSlideHtml 的产物写进同源 iframe（contentDocument 可访问），
  // 用户文档里的 <script> 会在应用上下文执行。注入必须走清洗版。
  //
  // 注意 data-source：DOMPurify 的 XML 安全检查（SAFE_FOR_XML 的属性值 breakout
  // 检测）会丢掉值里含 `-->` 的属性，而 mermaid 源码里 `A-->B` 很常见。渲染器
  // （renderers/mermaid.ts）用 `data-source || textContent` 兜底，所以这里钉住的是
  // 「占位元素 + 源码文本仍在」，而不是属性本身。
  const el = document.createElement('div')
  setSanitizedHtml(
    el,
    '<div class="mermaid">graph TD;A--&gt;B</div>'
    + '<span class="katex" style="color: red">x</span>'
    + '<script>window.__pwned = 1</script>',
  )
  assert.equal(el.querySelector('script'), null, 'script 不能进入 DOM')
  const mermaid = el.querySelector('.mermaid')
  assert.ok(mermaid, 'mermaid 占位必须保留（之后 postRenderMermaid 渲染）')
  assert.equal(mermaid!.textContent, 'graph TD;A-->B', '渲染源码必须保留（textContent 兜底）')
  const katex = el.querySelector('.katex')
  assert.ok(katex, 'katex 节点必须保留')
  assert.equal(katex!.getAttribute('style'), 'color: red', '内联样式必须保留')
})