/**
 * `src/lib/liveSyntax.ts` 的纯函数回归测试。
 *
 * 这些函数决定实时模式「能不能把源码渲染成预览的样子」，而且全部不依赖 DOM，
 * 所以在这里逐条钉住：实体解码、行内 HTML 解析、表格对齐、脚注续行、引用式定义、
 * 行内图片、目录标题、行内公式拆分。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  addTableColumn,
  addTableRow,
  analyzeFootnotes,
  collectHeadings,
  decodeHtmlEntity,
  deleteTableColumns,
  deleteTableRows,
  extendHtmlContainerBlock,
  extractFencedCode,
  inSpans,
  inlineCodeSpans,
  inlineIframeSpan,
  isEmbeddableIframeSrc,
  normalizeEmbedIframeSrc,
  insertTableColumn,
  insertTableRow,
  isStandaloneImageLine,
  moveTableColumn,
  moveTableRow,
  parseHtmlTag,
  parseImageMarkdown,
  parseReferenceDefinition,
  parseReferenceImage,
  parseTableAlignments,
  parseTableRow,
  planListLine,
  quotePrefixOf,
  sanitizeInlineStyle,
  setTableColumnAlign,
  sortTableRows,
  splitInlineMath,
  stripInlineMarkers,
  stripQuotePrefix,
  TOC_LINE_RE,
} from '../src/lib/liveSyntax.ts'

test('decodeHtmlEntity：数字实体 / 十六进制 / 常用命名实体', () => {
  assert.equal(decodeHtmlEntity('&#169;'), '©')
  assert.equal(decodeHtmlEntity('&#xA9;'), '©')
  assert.equal(decodeHtmlEntity('&amp;'), '&')
  assert.equal(decodeHtmlEntity('&copy;'), '©')
  assert.equal(decodeHtmlEntity('&hellip;'), '…')
  // 不认识的实体原样返回，不能吞字符
  assert.equal(decodeHtmlEntity('&notareal;'), '&notareal;')
})

test('parseHtmlTag：起止标签 / 自闭合 / 属性引号', () => {
  const open = parseHtmlTag('<span style="color: red" data-x=\'1\'>')
  assert.ok(open)
  assert.equal(open!.closing, false)
  assert.equal(open!.name, 'span')
  assert.equal(open!.attrs.style, 'color: red')
  assert.equal(open!.attrs['data-x'], '1')

  assert.equal(parseHtmlTag('</sup>')!.closing, true)
  assert.equal(parseHtmlTag('</sup>')!.name, 'sup')
  assert.equal(parseHtmlTag('<br/>')!.selfClosing, true)
  assert.equal(parseHtmlTag('<!-- comment -->'), null)
  assert.equal(parseHtmlTag('not a tag'), null)
})

test('isEmbeddableIframeSrc：http(s) 与协议相对 // 允许；javascript:/data:/空 拒绝', () => {
  assert.ok(isEmbeddableIframeSrc('https://player.bilibili.com/embed'))
  assert.ok(isEmbeddableIframeSrc('http://example.com/a'))
  assert.ok(isEmbeddableIframeSrc('//player.bilibili.com/embed'), '协议相对 src 是 B 站嵌入代码的常见写法')
  assert.ok(isEmbeddableIframeSrc('  //example.com/x  '), '两端空白应被忽略')
  assert.ok(!isEmbeddableIframeSrc('javascript:alert(1)'))
  assert.ok(!isEmbeddableIframeSrc('data:text/html,<script>alert(1)</script>'))
  assert.ok(!isEmbeddableIframeSrc(''))
  assert.ok(!isEmbeddableIframeSrc('/relative/only'))
})

test('normalizeEmbedIframeSrc：协议相对 // 补 https:（Tauri 自定义协议下 // 会解析成 tauri://）', () => {
  assert.equal(normalizeEmbedIframeSrc('//player.bilibili.com/x'), 'https://player.bilibili.com/x')
  assert.equal(normalizeEmbedIframeSrc('  //example.com/a  '), 'https://example.com/a')
  assert.equal(normalizeEmbedIframeSrc('https://a.com/x'), 'https://a.com/x', '已是 https 不改')
  assert.equal(normalizeEmbedIframeSrc('http://a.com/x'), 'http://a.com/x', '用户显式写的 http 不改')
})

test('inlineIframeSpan：自闭合只盖开标签；成对盖到 </iframe>；无闭合返回 null', () => {
  // 自闭合：<iframe … /> —— 旧代码在这里 continue，原始标签文本会露出来
  const sc = 'pre <iframe src="https://a.com/e" width="300" /> post'
  const scStart = sc.indexOf('<iframe')
  const scEnd = sc.indexOf('/>') + 2
  assert.deepEqual(inlineIframeSpan(sc, scStart, scEnd, true), { start: scStart, end: scEnd })

  // 成对：范围必须覆盖到 </iframe> 的 >
  const paired = 'pre <iframe src="https://a.com/e"></iframe> post'
  const pStart = paired.indexOf('<iframe')
  const pEnd = paired.indexOf('>') + 1
  const r = inlineIframeSpan(paired, pStart, pEnd, false)
  assert.ok(r)
  assert.equal(r.start, pStart)
  assert.equal(r.end, paired.indexOf('</iframe>') + '</iframe>'.length)

  // 开标签后完全没有闭合：返回 null（保持原样，不猜范围）
  const unclosed = 'pre <iframe src="https://a.com/e"> post'
  const uStart = unclosed.indexOf('<iframe')
  const uEnd = unclosed.indexOf('>') + 1
  assert.equal(inlineIframeSpan(unclosed, uStart, uEnd, false), null)
})

test('extendHtmlContainerBlock：跨空行补齐未闭合的 blockquote', () => {
  const doc = '<blockquote>\n  第一段\n\n  第二段\n</blockquote>\n\nEND'
  // Lezer 的 HTMLBlock 在第一个空行处截止；模拟它给出的首段范围
  const firstEnd = doc.indexOf('\n\n')
  const end = extendHtmlContainerBlock(doc, 0, firstEnd)
  assert.ok(end > firstEnd, '应延伸到闭合标签之后')
  assert.ok(doc.slice(0, end).includes('第二段'), '跨空行内容必须被包含')
  assert.ok(doc.slice(0, end).trimEnd().endsWith('</blockquote>'))
  assert.equal(end, doc.indexOf('</blockquote>') + '</blockquote>'.length)
})

test('extendHtmlContainerBlock：嵌套同名容器按深度配对', () => {
  const doc = '<div>\n外层\n\n<div>内层</div>\n\n仍然在外层\n</div>\n\nEND'
  const firstEnd = doc.indexOf('\n\n')
  const end = extendHtmlContainerBlock(doc, 0, firstEnd)
  assert.ok(doc.slice(0, end).includes('仍然在外层'))
  assert.equal(end, doc.indexOf('</div>\n\nEND') + '</div>'.length)
})

test('extendHtmlContainerBlock：完整标签 / 无闭合标签 / 非容器标签都不扩展', () => {
  const complete = '<blockquote>\n完整\n</blockquote>\n'
  assert.equal(
    extendHtmlContainerBlock(complete, 0, complete.indexOf('</blockquote>')),
    complete.indexOf('</blockquote>') + '</blockquote>'.length,
  )

  const unclosed = '<blockquote>\n没有闭合\n\n后续正文\n'
  const firstEnd = unclosed.indexOf('\n\n')
  assert.equal(extendHtmlContainerBlock(unclosed, 0, firstEnd), firstEnd)

  const p = '<p>段落</p>\n\n后续\n'
  assert.equal(extendHtmlContainerBlock(p, 0, p.indexOf('\n\n')), p.indexOf('\n\n'))
})

test('sanitizeInlineStyle：只保留文字视觉属性，危险值丢弃', () => {
  const style = sanitizeInlineStyle('color: #f00; background-image: url(x); width: 200px; font-weight: 700')
  assert.equal(style, 'color: #f00; font-weight: 700')
  assert.equal(sanitizeInlineStyle('color: expression(alert(1))'), '')
})

test('parseTableAlignments：对齐 + 列数不足补 left', () => {
  assert.deepEqual(parseTableAlignments('| :--- | :---: | ---: | --- |', 4), ['left', 'center', 'right', 'left'])
  assert.deepEqual(parseTableAlignments('| --- | --- |', 4), ['left', 'left', 'left', 'left'])
  // 无首尾竖线也要认
  assert.deepEqual(parseTableAlignments(':-- | --:', 2), ['left', 'right'])
})

test('parseTableRow：空单元格与转义竖线都保留，位置可直接编辑', () => {
  const cells = parseTableRow('| a | b |  |', 100)
  assert.deepEqual(cells.map((c) => c.text), ['a', 'b', ''])
  assert.deepEqual(cells.map((c) => [c.from - 100, c.to - 100]), [[1, 4], [5, 8], [9, 11]])
  // 无首尾竖线的写法
  assert.deepEqual(parseTableRow('a | b').map((c) => c.text), ['a', 'b'])
  // 转义竖线不切分
  assert.deepEqual(parseTableRow('| a \\| b | c |').map((c) => c.text), ['a \\| b', 'c'])
})

test('addTableColumn：每行末尾补单元格，分隔行补 ---', () => {
  const src = '| a | b |\n| --- | --- |\n| 1 | 2 |'
  assert.equal(
    addTableColumn(src),
    '| a | b |  |\n| --- | --- | --- |\n| 1 | 2 |  |',
  )
  // 没有首尾竖线的写法也能识别
  const loose = addTableColumn('a | b\n--- | ---')
  assert.equal(loose, 'a | b|  \n--- | ---| --- ')
  // 新增列后分隔行列数与表头一致
  const out = addTableColumn(src)
  assert.equal(parseTableAlignments(out.split('\n')[1], 3).length, 3)
})

test('addTableRow：按表头列数补空行，保留缩进与首尾竖线', () => {
  const src = '| a | b |\n| --- | --- |\n| 1 | 2 |'
  assert.equal(addTableRow(src), src + '\n|  |  |')
  // 列表内缩进表格
  const indented = '  | a | b |\n  | --- | --- |'
  assert.equal(addTableRow(indented), indented + '\n  |  |  |')
})

test('insertTableRow / deleteTableRows / moveTableRow：正文行增删与移动', () => {
  const src = '| a | b |\n| --- | --- |\n| 1 | 2 |\n| 3 | 4 |'
  // 在第 2 行（第一条正文）前插入
  assert.equal(
    insertTableRow(src, 2),
    '| a | b |\n| --- | --- |\n|  |  |\n| 1 | 2 |\n| 3 | 4 |',
  )
  // 末尾插入
  assert.equal(
    insertTableRow(src, 4),
    '| a | b |\n| --- | --- |\n| 1 | 2 |\n| 3 | 4 |\n|  |  |',
  )
  assert.equal(deleteTableRows(src, [2]), '| a | b |\n| --- | --- |\n| 3 | 4 |')
  // 表头与分隔行不可删除
  assert.equal(deleteTableRows(src, [0, 1]), src)
  assert.equal(moveTableRow(src, 2, 1), '| a | b |\n| --- | --- |\n| 3 | 4 |\n| 1 | 2 |')
  // 第一条正文不能再上移
  assert.equal(moveTableRow(src, 2, -1), src)
})

test('insertTableColumn / deleteTableColumns / moveTableColumn：列增删与移动', () => {
  const src = '| a | b |\n| --- | --- |\n| 1 | 2 |'
  assert.equal(
    insertTableColumn(src, 1),
    '| a |  | b |\n| --- | --- | --- |\n| 1 |  | 2 |',
  )
  assert.equal(
    insertTableColumn(src, 2),
    '| a | b |  |\n| --- | --- | --- |\n| 1 | 2 |  |',
  )
  assert.equal(deleteTableColumns(src, [0]), '| b |\n| --- |\n| 2 |')
  // 删光列时至少保留一列
  assert.equal(deleteTableColumns(src, [0, 1]), '|  |\n|  |\n|  |')
  assert.equal(moveTableColumn(src, 0, 1), '| b | a |\n| --- | --- |\n| 2 | 1 |')
  // 转义竖线在重建时保持转义
  const escaped = insertTableColumn('| a \\| b | c |\n| --- | --- |', 1)
  assert.equal(escaped, '| a \\| b |  | c |\n| --- | --- | --- |')
})

test('setTableColumnAlign / sortTableRows：对齐标记与排序', () => {
  const src = '| a | b |\n| --- | --- |\n| 1 | 2 |'
  assert.equal(
    setTableColumnAlign(src, 1, 'right'),
    '| a | b |\n| --- | ---: |\n| 1 | 2 |',
  )
  assert.deepEqual(parseTableAlignments(setTableColumnAlign(src, 0, 'center').split('\n')[1], 2), ['center', 'left'])

  const numbers = '| n |\n| --- |\n| 10 |\n| 2 |\n| 1 |'
  assert.equal(sortTableRows(numbers, 0, 'asc'), '| n |\n| --- |\n| 1 |\n| 2 |\n| 10 |')
  assert.equal(sortTableRows(numbers, 0, 'desc'), '| n |\n| --- |\n| 10 |\n| 2 |\n| 1 |')
  // 行数不足时原样返回
  assert.equal(sortTableRows('| a |\n| --- |', 0, 'asc'), '| a |\n| --- |')
})

test('analyzeFootnotes：引用编号 + 多行续行 + 多段定义', () => {
  const lines = [
    'ref[^a] and [^b] and `code [^c]`',
    '',
    '[^a]: first',
    '    continuation',
    '',
    '    second paragraph',
    '',
    '[^b]: bee',
  ]
  const fn = analyzeFootnotes(lines)
  assert.equal(fn.order.get('a'), 1)
  assert.equal(fn.order.get('b'), 2)
  // 行内代码里的 [^c] 不算引用
  assert.equal(fn.order.has('c'), false)

  const defA = fn.byMarkerLine.get(2)
  assert.ok(defA)
  assert.equal(defA!.label, 'a')
  assert.deepEqual(defA!.continuationLines, [3, 4, 5])
  assert.equal(fn.firstDefinitionLine, 2)
  assert.equal(fn.definitionLines.has(6), false)
  assert.equal(fn.continuationLines.has(7), false)
})

test('inlineCodeSpans / inSpans：行内代码区间', () => {
  const spans = inlineCodeSpans('a `x` b `y`')
  assert.equal(spans.length, 2)
  assert.equal(inSpans(spans, 3), true)
  assert.equal(inSpans(spans, 5), false)
})

test('parseImageMarkdown：title 三种写法 / 带括号的 URL / 尖括号', () => {
  assert.deepEqual(parseImageMarkdown('![alt](x.png)'), { alt: 'alt', src: 'x.png', title: '' })
  assert.deepEqual(parseImageMarkdown('![alt](x.png "T")'), { alt: 'alt', src: 'x.png', title: 'T' })
  assert.deepEqual(parseImageMarkdown("![alt](x.png 'T')"), { alt: 'alt', src: 'x.png', title: 'T' })
  assert.deepEqual(parseImageMarkdown('![alt](x.png (T))'), { alt: 'alt', src: 'x.png', title: 'T' })
  assert.deepEqual(parseImageMarkdown('![alt](a_(b).png)'), { alt: 'alt', src: 'a_(b).png', title: '' })
  assert.deepEqual(parseImageMarkdown('![alt](<my image.png> "T")'), { alt: 'alt', src: 'my image.png', title: 'T' })
  assert.equal(parseImageMarkdown('text ![a](x.png) more'), null)
})

test('isStandaloneImageLine：独占一行才交给块级 widget', () => {
  assert.equal(isStandaloneImageLine('  ![a](x.png "T")  '), true)
  assert.equal(isStandaloneImageLine('文字 ![a](x.png)'), false)
  assert.equal(isStandaloneImageLine('![a](x.png) 文字'), false)
})

test('parseReferenceImage：完整引用 / 折叠引用 / 定义缺失', () => {
  const defs = new Map([
    ['bar', { label: 'bar', dest: 'b.png', title: 'B' }],
    ['alt', { label: 'alt', dest: 'c.png', title: '' }],
  ])
  assert.deepEqual(parseReferenceImage('![alt][bar]', defs), { alt: 'alt', src: 'b.png', title: 'B' })
  // `![alt][]` = 折叠引用，label 取 alt（大小写不敏感）
  assert.deepEqual(parseReferenceImage('![ALT][]', defs), { alt: 'ALT', src: 'c.png', title: '' })
  // 定义缺失：返回 null，调用方保留源码
  assert.equal(parseReferenceImage('![alt][nope]', defs), null)
  // 普通行内图片不是引用式
  assert.equal(parseReferenceImage('![alt](x.png)', defs), null)
})

test('parseReferenceDefinition：普通定义 / 尖括号 / 标题；脚注定义不算', () => {
  assert.deepEqual(parseReferenceDefinition('[foo]: https://e.com "T"'), {
    label: 'foo', dest: 'https://e.com', title: 'T',
  })
  assert.deepEqual(parseReferenceDefinition('   [bar]: <a b>'), {
    label: 'bar', dest: 'a b', title: '',
  })
  assert.equal(parseReferenceDefinition('[^note]: 脚注定义'), null)
  assert.equal(parseReferenceDefinition('[foo]: '), null)
})

test('collectHeadings：跳过元信息块 / 围栏代码 / 注释，支持 Setext', () => {
  const lines = [
    '---',
    'title: x',
    '---',
    '# A',
    '```',
    '# not a heading',
    '```',
    'B',
    '===',
    '<!--',
    '# hidden',
    '-->',
    '## C',
  ]
  const heads = collectHeadings(lines)
  assert.deepEqual(heads.map((h) => [h.level, h.text, h.line]), [
    [1, 'A', 4],
    [1, 'B', 8],
    [2, 'C', 13],
  ])
})

test('stripInlineMarkers：目录里显示纯文字', () => {
  assert.equal(stripInlineMarkers('**Bold** and `code` and [link](x)'), 'Bold and code and link')
  assert.equal(stripInlineMarkers('![alt](x.png) heading'), 'alt heading')
})

test('splitInlineMath：跳过行内代码 / 转义 $ / $$，公式与其它行内语法共存', () => {
  assert.deepEqual(splitInlineMath('a $x^2$ b'), [
    { type: 'text', value: 'a ' },
    { type: 'math', value: 'x^2' },
    { type: 'text', value: ' b' },
  ])
  assert.equal(splitInlineMath('`$x$`'), null)
  assert.equal(splitInlineMath('$$x$$'), null)
  assert.deepEqual(splitInlineMath('\\$5 and $y$'), [
    { type: 'text', value: '\\$5 and ' },
    { type: 'math', value: 'y' },
  ])
  // `**b**` 必须留给 markdown-it 渲染，不能被公式拆分吞掉
  assert.deepEqual(splitInlineMath('$a$ and **b**'), [
    { type: 'math', value: 'a' },
    { type: 'text', value: ' and **b**' },
  ])
})

test('TOC_LINE_RE：[toc] / [[toc]] 独立成行', () => {
  assert.equal(TOC_LINE_RE.test('[toc]'), true)
  assert.equal(TOC_LINE_RE.test('[[toc]]'), true)
  assert.equal(TOC_LINE_RE.test('  [toc]  '), true)
  assert.equal(TOC_LINE_RE.test('see [toc] here'), false)
})

test('planListLine：无序列表记号按行计算，缩进保留', () => {
  const plain = planListLine('- 第一项', false)
  assert.equal(plain?.kind, 'bullet')
  assert.deepEqual(plain?.marker, { from: 0, to: 2 })
  assert.equal(plain?.checkbox, null)

  const nested = planListLine('  * 嵌套项', false)
  assert.equal(nested?.kind, 'bullet')
  assert.deepEqual(nested?.marker, { from: 2, to: 4 })

  assert.equal(planListLine('普通正文', false), null)
  assert.equal(planListLine('# 标题', false), null)
  assert.equal(planListLine('', false), null)
})

test('quotePrefixOf / stripQuotePrefix：引用前缀长度与层数', () => {
  assert.deepEqual(quotePrefixOf('> 文本'), { length: 2, depth: 1 })
  assert.deepEqual(quotePrefixOf('> > 文本'), { length: 4, depth: 2 })
  assert.deepEqual(quotePrefixOf('  >  文本'), { length: 4, depth: 1 })
  assert.deepEqual(quotePrefixOf('文本'), { length: 0, depth: 0 })
  assert.equal(stripQuotePrefix('> `code`'), '`code`')
  assert.equal(stripQuotePrefix('> > x'), 'x')
  assert.equal(stripQuotePrefix('没有引用'), '没有引用')
})

test('extractFencedCode：普通围栏 / 引用围栏 / 无闭合', () => {
  assert.deepEqual(extractFencedCode(['```js', 'const a = 1', '```']), {
    lang: 'js',
    code: 'const a = 1',
  })
  // 引用里的围栏：内容不能带 `> `，闭合围栏不能算进代码
  assert.deepEqual(extractFencedCode(['> ```js', '> const answer = 42', '> ```'], true), {
    lang: 'js',
    code: 'const answer = 42',
  })
  assert.deepEqual(extractFencedCode(['> ```', '> a'], true), { lang: '', code: 'a' })
  assert.deepEqual(extractFencedCode(['```', '```']), { lang: '', code: '' })
  // 非引用块不能剥行首 `>`：代码内容本身就可能以 `>` 开头
  assert.deepEqual(extractFencedCode(['```', '> output', '```']), {
    lang: '',
    code: '> output',
  })
})

test('extractFencedCode：列表缩进的围栏按容器缩进剥离', () => {
  // 列表项里的围栏带 4 格容器缩进：语言要识别、闭合围栏不进内容、
  // 内容行剥掉同一层容器缩进（多出来的缩进保留）。
  assert.deepEqual(
    extractFencedCode(['    ```python', '    r = 5', '      area = r', '    ```']),
    { lang: 'python', code: 'r = 5\n  area = r' },
  )
})

test('planListLine：有序列表的编号范围（含点号与空格，正文据此对齐）', () => {
  assert.deepEqual(planListLine('1. 第一项', false)?.marker, { from: 0, to: 3 })
  assert.deepEqual(planListLine('10. 第十项', false)?.marker, { from: 0, to: 4 })
  assert.deepEqual(planListLine('   12) 项目', false)?.marker, { from: 3, to: 7 })
})

test('planListLine：引用块里的列表按 > 前缀偏移', () => {
  const quoteBullet = planListLine('> - 引用项', false)
  assert.equal(quoteBullet?.kind, 'bullet')
  assert.deepEqual(quoteBullet?.marker, { from: 2, to: 4 })

  assert.equal(planListLine('> 1. 引用有序', false)?.kind, 'ordered')
  assert.equal(planListLine('> 普通引用', false), null)

  const quoteTask = planListLine('> - [ ] 引用任务', false)
  assert.equal(quoteTask?.kind, 'task-bullet')
  assert.deepEqual(quoteTask?.marker, { from: 2, to: 8 })
  assert.equal(quoteTask?.checkbox, 2)

  const nested = planListLine('>   * 嵌套', false)
  assert.deepEqual(nested?.marker, { from: 4, to: 6 })

  const deepQuote = planListLine('> > + 深引用', false)
  assert.deepEqual(deepQuote?.marker, { from: 4, to: 6 })
})

test('planListLine：行首缩进范围用于渲染层级缩进', () => {
  const top = planListLine('- 顶级', false)
  assert.equal(top?.indentFrom, 0)
  assert.equal(top?.indent, 0)

  const nested = planListLine('    - 两级', false)
  assert.equal(nested?.indentFrom, 0)
  assert.equal(nested?.indent, 4)

  const ordered = planListLine('  1. 有序', false)
  assert.equal(ordered?.indentFrom, 0)
  assert.equal(ordered?.indent, 2)

  const quote = planListLine('>   - 引用嵌套', false)
  assert.equal(quote?.indentFrom, 2)
  assert.equal(quote?.indent, 2)
})

test('planListLine：任务列表——光标不在本行才渲染 checkbox', () => {
  const away = planListLine('- [ ] 待办', false)
  assert.equal(away?.kind, 'task-bullet')
  assert.equal(away?.checked, false)
  // 隐藏 `- [ ] `（含后随空格），checkbox 插在缩进之后
  assert.deepEqual(away?.marker, { from: 0, to: 6 })
  assert.equal(away?.checkbox, 0)

  // 光标在本行：marker 仍然存在（交给 caret-line CSS 还原源码），但不插 checkbox
  const here = planListLine('- [x] 完成', true)
  assert.equal(here?.kind, 'task-bullet')
  assert.equal(here?.checked, true)
  assert.deepEqual(here?.marker, { from: 0, to: 6 })
  assert.equal(here?.checkbox, null)

  const nested = planListLine('  - [ ] 子任务', true)
  assert.deepEqual(nested?.marker, { from: 2, to: 8 })
  assert.equal(nested?.checkbox, null)
  assert.deepEqual(planListLine('  - [ ] 子任务', false)?.checkbox, 2)
})

test('planListLine：输入法 NBSP 也能识别为任务项', () => {
  const NBSP = '\u00a0'
  // Linux 输入法会把 ] 后的空格写成 NBSP；实时模式不能因此退化成普通列表
  const after = planListLine(`- [ ]${NBSP}待办`, false)
  assert.equal(after?.kind, 'task-bullet')
  assert.deepEqual(after?.marker, { from: 0, to: 6 })

  const inside = planListLine(`- [${NBSP}] 待办`, false)
  assert.equal(inside?.kind, 'task-bullet')
  assert.deepEqual(inside?.marker, { from: 0, to: 6 })
})

test('planListLine：有序任务保留编号，只隐藏 [ ]', () => {
  const away = planListLine('1. [ ] 有序任务', false)
  assert.equal(away?.kind, 'task-ordered')
  assert.deepEqual(away?.marker, { from: 3, to: 7 })
  assert.equal(away?.checkbox, 3)

  const here = planListLine('2) [x] 已完成', true)
  assert.equal(here?.kind, 'task-ordered')
  assert.equal(here?.checked, true)
  assert.deepEqual(here?.marker, { from: 3, to: 7 })
  assert.equal(here?.checkbox, null)

  // 普通有序列表：编号范围交给渲染层换成固定宽度的编号槽
  const ordered = planListLine('12. 普通项', false)
  assert.equal(ordered?.kind, 'ordered')
  assert.deepEqual(ordered?.marker, { from: 0, to: 4 })
  assert.equal(ordered?.checkbox, null)
})
