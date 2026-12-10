/**
 * EPUB 导出：代码块与 markmap 的成品外观。
 *
 * 回归背景：
 *   · EPUB 序列化的是隐藏预览 DOM。代码块在预览里是主题的旧外框样式，
 *     必须与 HTML / PDF 一样用导出 CSS 拉回可视化栏的 --code-* 令牌；
 *   · markmap 的 SVG 由预览渲染，EPUB 里要按阅读页宽度等比缩放，
 *     依赖 SVG 自带 viewBox 与 .epub-content 的宽度规则。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { JSDOM } from 'jsdom'
import { epubPlugin } from '../src/plugins/builtin/epub.ts'
import type { PluginExportContext } from '../src/plugins/types.ts'

const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://example.test/' })
Object.assign(globalThis, {
  document: dom.window.document,
  XMLSerializer: dom.window.XMLSerializer,
})

const BODY_HTML = `
<pre class="hljs" data-lang="ts"><div class="code-block-actions"><button>copy</button></div><code class="language-ts"><span class="hljs-keyword">const</span> a = 1</code></pre>
<div class="markmap"><svg class="markmap" width="780" height="178" viewBox="0 0 780 178" style="width: 780px; height: 178px"><g transform="translate(8,88.9375) scale(1)"><text y="0">项目规划</text></g></svg></div>
<div class="mermaid"><svg width="100%" viewBox="-10 -10 400 300" style="max-width: 400px"><g><text>鱼骨图</text></g></svg></div>
`

function context(): PluginExportContext {
  return {
    content: '# 标题\n\n正文\n',
    title: '测试书',
    bodyHtml: BODY_HTML,
    bodyClass: 'editor-content prose prose-lg max-w-none theme-note',
    bodyStyle: '',
    rootStyle: '',
    css: {
      base: '',
      math: '',
      theme: '.editor-content pre{background:red}',
      user: '',
      outline: '',
    },
    theme: 'note',
    isDark: false,
    locale: 'zh',
    options: { chapterSplit: 'single', cover: false, tocVisible: false, theme: 'light' },
  }
}

async function exportAndReadFiles() {
  const result = await epubPlugin.exporters!.epub(context())
  const { default: JSZip } = await import('jszip')
  const zip = await JSZip.loadAsync(result.bytes)
  const read = async (name: string) => (await zip.file(name)!.async('string'))
  return { styles: await read('OEBPS/styles.css'), chapter: await read('OEBPS/chapter-01.xhtml') }
}

test('EPUB 样式：代码块使用可视化栏令牌，且排在主题 CSS 之后', async () => {
  const { styles, chapter } = await exportAndReadFiles()
  const scope = '#yizi-export-doc'
  const codeRule = styles.indexOf(`${scope} pre{background:var(--code-block-bg)`)
  assert.ok(codeRule >= 0, '缺少代码块导出规则')
  assert.ok(styles.indexOf('.editor-content pre{background:red}') < codeRule, '代码块规则必须后置')
  assert.ok(styles.includes(`${scope} pre code{display:block`), '缺少 code 内层重置')
  assert.ok(styles.includes('--code-inline-bg'), '缺少行内代码重置')
  // 电子书里没有可交互的代码块按钮
  assert.ok(styles.includes('.code-block-actions'), '应隐藏代码块动作按钮')
  // 导出规则挂在专用作用域 ID 上，主题的类选择器（含 !important）压不过它
  assert.ok(chapter.includes('<body id="yizi-export-doc"'), '章节缺少导出作用域 ID')
})

test('EPUB 样式：markmap 按阅读页宽度等比缩放', async () => {
  const { styles } = await exportAndReadFiles()
  assert.ok(styles.includes('.epub-content .markmap { height: auto !important; }'), 'markmap 占位盒应解除固定高度')
  assert.ok(
    styles.includes('.epub-content .markmap svg { width: 100% !important; max-width: 100% !important; height: auto !important; }'),
    'markmap SVG 应按宽度铺满并保持比例',
  )
})

test('EPUB 章节：Mermaid 按自然宽度固化，避免被页面拉大', async () => {
  const { chapter } = await exportAndReadFiles()
  // Mermaid 的 width="100%" + max-width 自然宽度，在宽页面上会被 CSS 放大；
  // 序列化前应固化成 width/height 属性（400×300），阅读器只会缩小。
  assert.ok(chapter.includes('width="400"'), 'Mermaid 宽度未固化')
  assert.ok(chapter.includes('height="300"'), 'Mermaid 高度未固化')
  assert.ok(!chapter.includes('width="100%"'), 'Mermaid 仍保留百分比宽度')
  assert.ok(chapter.includes('viewBox="-10 -10 400 300"'), 'Mermaid viewBox 丢失')
  assert.ok(chapter.includes('鱼骨图'), 'Mermaid 内容丢失')
})

test('EPUB 章节：保留 SVG 的 viewBox 供等比缩放', async () => {
  const { chapter } = await exportAndReadFiles()
  assert.ok(chapter.includes('viewBox="0 0 780 178"'), 'markmap viewBox 丢失')
  assert.ok(chapter.includes('项目规划'), 'markmap 内容丢失')
  assert.ok(chapter.includes('hljs-keyword'), '代码块高亮内容丢失')
})
