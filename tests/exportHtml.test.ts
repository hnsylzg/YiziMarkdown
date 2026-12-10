/**
 * 导出文档组装（`src/lib/exportHtml.ts`）的回归测试。
 *
 * 钉住 0.3.5 里 PDF 导出的两条硬要求：
 * 1. **预览的排版现场必须搬进导出文档** —— 字体/字号/行高/列宽在预览里是内联在
 *    `.editor-content` 上的，设置变量在 `<html style>` 上；漏搬就退回主题默认字体字号。
 * 2. **纸面一律白底、暗色主题按亮色配色导出** —— PDF 不铺主题底色（与 Word 一致），
 *    因此打印时要去掉 `dark` 类，否则主题暗色变量会让正文变成浅色字。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { buildExportHtml } from '../src/lib/exportHtml.ts'

const base = {
  css: { base: '/* base */', math: '/* math */', theme: '/* theme */', user: '/* user */', outline: '/* outline */', reader: '/* reader */' },
  bodyHtml: '<h1 id="t">标题</h1>',
  bodyClass: 'editor-content prose prose-lg max-w-none theme-tech dark',
  bodyStyle: 'font-family: var(--font-preview); font-size: 20px; line-height: 2; max-width: 900px;',
  rootStyle: '--font-preview: MiSans, "Microsoft YaHei"; --preview-font-size: 20px;',
  theme: 'tech',
  isDark: true,
}

// ---------- 预览现场 ----------

test('把 <html> 上的 CSS 变量原样带进导出文档（设置面板的字体/字号不至于丢失）', () => {
  const html = buildExportHtml({ ...base, print: true })
  assert.match(html, /<html class="theme-tech"[^>]* style="--font-preview/)
  assert.match(html, /--preview-font-size: 20px;/)
  // 属性里的引号必须转义，否则 style 属性会被截断
  assert.match(html, /&quot;Microsoft YaHei&quot;/)
  assert.doesNotMatch(html, /style="[^"]*"Microsoft YaHei"/)
})

test('把预览正文元素的内联样式带到导出正文（字号/行高/列宽与预览一致）', () => {
  const html = buildExportHtml({ ...base, print: true })
  assert.match(html, /<div class="editor-content prose prose-lg max-w-none theme-tech dark" style="font-family: var\(--font-preview\); font-size: 20px; line-height: 2; max-width: 900px;">/)
  assert.match(html, /<h1 id="t">标题<\/h1>/)
})

test('主题类同时落在 html 与 body 上（主题选择器两种写法都能命中）', () => {
  const html = buildExportHtml({ ...base })
  assert.match(html, /<html class="theme-tech dark"/)
  assert.match(html, /<body id="yizi-export-doc" class="theme-tech dark">/)
})

test('目录边框开关关闭时，导出文档带上 toc-frame-off', () => {
  const html = buildExportHtml({ ...base, tocFrame: false })
  assert.match(html, /<html class="theme-tech dark toc-frame-off"/)
  assert.match(html, /<body id="yizi-export-doc" class="theme-tech dark toc-frame-off">/)
  // 不传 / true 时保持主题默认带框
  const on = buildExportHtml({ ...base, tocFrame: true })
  assert.doesNotMatch(on, /toc-frame-off/)
})

test('代码块行号开关会带到导出文档的根类', () => {
  const html = buildExportHtml({ ...base, codeBlockLineNumbers: true })
  assert.match(html, /<html class="theme-tech dark code-block-line-numbers"/)
  assert.match(html, /<body id="yizi-export-doc" class="theme-tech dark code-block-line-numbers">/)
  const off = buildExportHtml({ ...base, codeBlockLineNumbers: false })
  assert.doesNotMatch(off, /code-block-line-numbers/)
})

test('打印时去掉 dark 类：暗色主题按主题自己的亮色配色导出（与 Word 一致）', () => {
  const html = buildExportHtml({ ...base, print: true })
  assert.match(html, /<html class="theme-tech"/)
  assert.match(html, /<body id="yizi-export-doc" class="theme-tech">/)
  assert.doesNotMatch(html, /<html class="theme-tech dark"/)
  assert.doesNotMatch(html, /<body id="yizi-export-doc" class="theme-tech dark">/)
})

// ---------- 打印样式（PDF） ----------

test('打印去掉页面背景与页面边框（主题把正文做成"卡片"时也不上纸）', () => {
  const html = buildExportHtml({ ...base, print: true })
  // 液态玻璃 Prism / Facebook 这类主题给 .editor-content 加了渐变底 + 圆角 + box-shadow 描边
  assert.match(html, /\.editor-content\{[^}]*background:none!important/)
  assert.match(html, /box-shadow:none!important/)
  assert.match(html, /border:none!important/)
  assert.match(html, /border-radius:0!important/)
  // 只清容器：代码块/表头/引用的局部底色还靠 print-color-adjust 照常打印
  assert.match(html, /print-color-adjust:exact/)
})

test('打印一律白底：亮色主题不铺主题底色，暗色主题也不印深色纸面', () => {
  const html = buildExportHtml({ ...base, print: true })
  assert.match(html, /html,body\{[^}]*background:#fff!important/)
  // 不能再用主题底色当纸面背景
  assert.doesNotMatch(html, /background(-color)?:\s*var\(--editor-bg\)/)
  // 但代码块/表头/引用的**局部**底色仍要照实打印
  assert.match(html, /print-color-adjust:exact/)
})

test('打印用 A4 + 18mm 页边距，与 Rust 侧 PrintSettings 保持一致', () => {
  const html = buildExportHtml({ ...base, print: true })
  assert.match(html, /@page\{size:A4;margin:18mm\}/)
})

test('打印时把图表与图片封顶到版心宽度，避免整篇文档被缩小适配', () => {
  const html = buildExportHtml({ ...base, print: true })
  // 比版心宽的 SVG（Mermaid 自然宽度常上千 px）会触发 Chromium/WebView2 的
  // “缩放以适应页面”：正文 15px 会印成 8pt。图表/图片必须先 max-width:100%。
  assert.match(
    html,
    /#yizi-export-doc \.editor-content \.mermaid svg,#yizi-export-doc \.editor-content \.markmap svg,#yizi-export-doc \.editor-content img\{max-width:100%!important;height:auto!important\}/,
  )
  // 屏幕版不注入打印规则
  assert.doesNotMatch(buildExportHtml({ ...base }), /\.mermaid svg,#yizi-export-doc/)
})

test('打印有分页保护：标题不落页尾、代码/表格/公式不跨页断开', () => {
  const html = buildExportHtml({ ...base, print: true })
  assert.match(html, /break-after:avoid/)
  assert.match(html, /\.editor-content pre,\.editor-content table,\.editor-content blockquote/)
  assert.match(html, /break-inside:avoid/)
  assert.match(html, /display:table-header-group/)
})

test('打印时隐藏预览里的悬浮控件，并让代码块长行折行（纸面上没有横向滚动条）', () => {
  const html = buildExportHtml({ ...base, print: true })
  assert.match(html, /\.code-block-actions,\.code-block-lang,\.code-block-lang-input\{display:none!important\}/)
  assert.match(html, /white-space:pre-wrap!important/)
})

test('PDF 不带大纲侧栏，也不注入大纲样式', () => {
  const outline = { title: '目录', items: [{ level: 1, id: 't', text: '标题' }] }
  const html = buildExportHtml({ ...base, print: true, outline })
  assert.doesNotMatch(html, /export-toc/)
  assert.doesNotMatch(html, /\/\* outline \*\//)
})

// ---------- 独立 HTML ----------

test('HTML 导出带大纲侧栏、外壳和阅读 UI，且不做打印专属设置', () => {
  const outline = { title: '目录', items: [{ level: 2, id: 't', text: '标题' }] }
  const html = buildExportHtml({ ...base, outline })
  assert.match(html, /<nav class="export-toc" id="export-toc"/)
  assert.match(html, /<div class="export-toc-title">目录<\/div>/)
  assert.match(html, /class="export-toc-body"/)
  assert.match(html, /<a href="#t" style="--lv:2">标题<\/a>/)
  assert.match(html, /tocActiveId/)
  assert.match(html, /\.export-toc a\.is-active\{[^}]*box-shadow:inset 2px 0 0 var\(--editor-accent\)/)
  assert.match(html, /class="export-shell"/)
  assert.match(html, /class="export-main"/)
  assert.match(html, /class="export-readerbar"/)
  assert.match(html, /id="export-search"/)
  assert.match(html, /class="export-brand"/)
  assert.match(html, /\/\* outline \*\//)
  assert.match(html, /\/\* reader \*\//)
  assert.doesNotMatch(html, /@page\{size:A4/)
  // 屏幕导出同样要解开应用 UI 的视口锁定，否则文档高度锁死、无法滚动
  assert.match(html, /html,body\{height:auto!important;overflow:visible!important\}/)
})

test('HTML 导出补 viewport / title / generator / OG，手机不会按桌面宽度缩小', () => {
  const outline = { title: '目录', items: [{ level: 2, id: 't', text: '标题' }] }
  const html = buildExportHtml({
    ...base,
    outline,
    title: '测试文档',
    description: '这是一段摘要',
    lang: 'zh-CN',
  })
  assert.match(html, /<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">/)
  assert.match(html, /<html class="theme-tech dark" lang="zh-CN"/)
  assert.match(html, /<title>测试文档 · YiziMarkdown<\/title>/)
  assert.match(html, /<meta name="generator" content="YiziMarkdown">/)
  assert.match(html, /<meta name="description" content="这是一段摘要">/)
  assert.match(html, /<meta property="og:title" content="测试文档">/)
  assert.match(html, /<meta property="og:site_name" content="YiziMarkdown">/)
})

test('HTML 导出品牌 footer 只保留 YiziMarkdown 文本链接', () => {
  const html = buildExportHtml({ ...base, title: '测试', lang: 'zh-CN' })
  assert.match(html, /<footer class="export-brand"><a [^>]*>YiziMarkdown<\/a><\/footer>/)
  assert.match(html, /https:\/\/md\.yizigpt\.com\/\?utm_source=html_export/)
  assert.match(html, /rel="noopener noreferrer"/)
  assert.doesNotMatch(html, /export-brand-mark|export-brand-tagline|免费开源/)
})

test('打印 / PDF 不出现搜索、工具栏、品牌 footer 和 reader CSS', () => {
  const html = buildExportHtml({ ...base, print: true, title: '测试' })
  assert.doesNotMatch(html, /class="export-readerbar"/)
  assert.doesNotMatch(html, /id="export-search"/)
  assert.doesNotMatch(html, /class="export-brand"/)
  assert.doesNotMatch(html, /\/\* reader \*\//)
  assert.doesNotMatch(html, /meta name="viewport"/)
})

test('没有标题时不生成空大纲', () => {
  const html = buildExportHtml({ ...base, outline: { title: '目录', items: [] } })
  assert.doesNotMatch(html, /id="export-toc"/)
  assert.doesNotMatch(html, /data-action="toc"/)
})

// ---------- 代码块与可视化栏同款 ----------

/** 取导出 HTML 里某条 CSS 规则的完整文本（规则体不含 `}`）。 */
function cssRule(html: string, selector: string): string {
  const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const m = html.match(new RegExp(`${esc}\\{[^}]*\\}`))
  assert.ok(m, `缺少规则：${selector}`)
  return m[0]
}

test('PDF 与 HTML 的代码块都重置成可视化栏外观（字号跟随设置）', () => {
  const scope = '#yizi-export-doc'
  for (const print of [true, false]) {
    const html = buildExportHtml({ ...base, print })
    const pre = cssRule(html, `${scope} pre`)
    assert.match(pre, /background:var\(--code-block-bg\)!important/)
    assert.match(pre, /border:0!important/)
    assert.match(pre, /box-shadow:none!important/)
    assert.match(pre, /border-radius:var\(--radius-md\)!important/)
    // 字号基准 = 设置里的预览字号（1em），不引入主题自定义代码字号
    assert.match(pre, /font-size:1em!important/)
    const code = cssRule(html, `${scope} pre code`)
    assert.match(code, /background:transparent!important/)
    assert.match(code, /padding:0\.8em 1em!important/)
    assert.match(code, /font-size:1em!important/)
    // 可视化栏的代码块行高来自 CodeMirror scroller 的 1.4，不是正文行高
    assert.match(code, /line-height:1\.4!important/)
    assert.match(html, new RegExp(`<body id="yizi-export-doc"`), '导出文档缺少作用域 ID')
  }
})

test('代码块文字颜色交给主题：不强制正文色（forest 等深色代码底主题）', () => {
  for (const print of [true, false]) {
    const html = buildExportHtml({ ...base, print })
    const preCode = cssRule(html, '#yizi-export-doc pre code')
    // forest 亮色主题的代码块是深青底 + 浅色字；导出若强制 --editor-text（深灰），
    // 就会深字压深底。文字色由主题的 pre / pre code 规则决定，缺省由 hljs 兜底。
    assert.doesNotMatch(preCode, /color:/)
    // 底色仍锁定主题令牌，保证与可视化栏一致
    assert.match(cssRule(html, '#yizi-export-doc pre'), /background:var\(--code-block-bg\)!important/)
  }
})

test('行内代码也回到可视化栏的令牌配色（强调色、极淡底、无描边）', () => {
  const html = buildExportHtml({ ...base })
  const rule = cssRule(html, '#yizi-export-doc :not(pre) > code')
  assert.match(rule, /background:var\(--code-inline-bg\)!important/)
  assert.match(rule, /color:var\(--code-inline-fg\)!important/)
  assert.match(rule, /border:0!important/)
  assert.match(rule, /box-shadow:none!important/)
  assert.match(rule, /padding:0 0\.2em!important/)
  assert.match(rule, /font-size:1em!important/)
})

test('代码块覆盖排在主题与用户 CSS 之后，任何主题都压得住', () => {
  const html = buildExportHtml({ ...base })
  const theme = html.indexOf('/* theme */')
  const user = html.indexOf('/* user */')
  const code = html.search(/#yizi-export-doc pre\{/)
  assert.ok(theme >= 0 && user >= 0, '主题 / 用户 CSS 没有内联进导出')
  assert.ok(code > user, `代码块规则不在用户 CSS 之后：code=${code} user=${user}`)
})

test('导出 markmap 随容器宽度等比缩放，容器高度不再锁死 360px（PDF 同样生效）', () => {
  for (const print of [true, false]) {
    const html = buildExportHtml({ ...base, print })
    const box = cssRule(html, '.editor-content .markmap')
    assert.match(box, /height:auto!important/)
    const svg = cssRule(html, '.editor-content .markmap svg')
    assert.match(svg, /max-width:100%!important/)
    assert.match(svg, /height:auto!important/)
  }
})

// ---------- 转义 ----------

test('正文内的尖括号/& 不被二次转义（正文本身已是 HTML）', () => {
  const html = buildExportHtml({ ...base, print: true, bodyHtml: '<p>a &amp; b &lt;c&gt;</p>' })
  assert.match(html, /<p>a &amp; b &lt;c&gt;<\/p>/)
})

test('HTML 导出移动端 CSS 保留 900px 断点、阅读工具栏与品牌样式', () => {
  const css = fs.readFileSync('src/styles/export-reader.css', 'utf8')
  assert.match(css, /@media \(max-width: 900px\)/)
  assert.match(css, /\.export-readerbar/)
  assert.match(css, /\.export-brand/)
  assert.match(css, /font-size: max\(17px, var\(--preview-font-size, 20px\)\) !important/)
})

test('目录过长时限制高度并在卡片内滚动，不一路顶到页面底部', () => {
  const css = fs.readFileSync('src/styles/export-toc.css', 'utf8')
  assert.match(css, /max-height: min\(58vh, calc\(100vh - var\(--toc-top, 96px\) - 32px\), 480px\)/)
  assert.match(css, /\.export-toc-body \{[\s\S]*overflow-y: auto/)
  assert.match(css, /\.export-toc a\.is-active/)
  assert.match(css, /position: sticky/)
})
