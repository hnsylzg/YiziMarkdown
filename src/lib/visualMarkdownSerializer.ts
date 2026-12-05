/**
 * visualMarkdownSerializer.ts — 可视化栏 DOM 树 → Markdown。
 *
 * 只管“被编辑的那一块”：未修改的块保留原始 Markdown 字节，不经过这里。
 * 复杂节点（公式/Mermaid/图片/脚注引用等）在渲染阶段带 data-md-source，
 * 序列化时优先恢复原源码，避免把渲染后的 DOM 当成文档内容。
 */
import type { VisualNode } from './visualTree.ts'

// `!` 不需要转义：`[` 已经被转义，`!\[` 不会构成图片语法。
const ESCAPE_RE = /([\\`*_{}[\]()#+\-.|>~^<])/g
const escapeText = (text: string): string => text.replace(ESCAPE_RE, '\\$1')

/** 代码等“原样文本”场景：把子节点文本拼起来，不转义 */
const rawText = (nodes: VisualNode[]): string =>
  nodes.map((node) => node.type === 'text' ? node.text : rawText(node.children)).join('')

const escapeHtmlText = (text: string): string =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

const escapeHtmlAttr = (value: string): string =>
  value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

/** 原始 HTML 中不参与 Markdown 语义的 void 元素 */
const HTML_VOID_TAGS = new Set(['br', 'hr', 'img', 'input', 'wbr', 'area', 'base', 'col', 'embed', 'link', 'meta', 'param', 'source', 'track'])

/**
 * 原始行内 HTML：序列化回 HTML 而不是把标签剥掉。
 * 这些标签不是 Markdown 渲染产物（u / kbd / span …），内容按 HTML 原样输出。
 */
function serializeRawHtml(node: Extract<VisualNode, { type: 'element' }>): string {
  const attrs = Object.entries(node.attrs)
    .filter(([name]) => !name.startsWith('data-md-') && name !== 'contenteditable' && name !== 'spellcheck')
    .map(([name, value]) => ` ${name}="${escapeHtmlAttr(value)}"`)
    .join('')
  const inner = node.children.map((child) => {
    if (child.type === 'text') return escapeHtmlText(child.text)
    return serializeRawHtml(child)
  }).join('')
  if (HTML_VOID_TAGS.has(node.tag)) return `<${node.tag}${attrs}>`
  return `<${node.tag}${attrs}>${inner}</${node.tag}>`
}

export function serializeInline(nodes: VisualNode[]): string {
  return nodes.map(serializeInlineNode).join('')
}

function serializeInlineNode(node: VisualNode): string {
  if (node.type === 'text') return escapeText(node.text)
  const source = node.attrs['data-md-source']
  if (source != null) return source

  const inner = serializeInline(node.children)
  switch (node.tag) {
    case 'strong':
    case 'b':
      return `**${inner}**`
    case 'em':
    case 'i':
      return `*${inner}*`
    case 'del':
    case 's':
    case 'strike':
      return `~~${inner}~~`
    case 'code': {
      const raw = rawText(node.children)
      const longest = Math.max(0, ...(raw.match(/`+/g) ?? []).map((m) => m.length))
      const fence = '`'.repeat(Math.max(1, longest + 1))
      // CommonMark：内容以反引号/空格开头或结尾时，围栏内要补一个空格
      const pad = /^`|`$|^ | $/.test(raw) ? ' ' : ''
      return `${fence}${pad}${raw}${pad}${fence}`
    }
    case 'a': {
      const href = node.attrs.href
      return href ? `[${inner}](${href})` : inner
    }
    case 'img': {
      const src = node.attrs.src || ''
      const alt = node.attrs.alt || ''
      return `![${alt}](${src})`
    }
    case 'br':
      return '  \n'
    case 'sup':
      return inner ? `^${inner}^` : ''
    case 'sub':
      return inner ? `~${inner}~` : ''
    case 'mark':
      return inner ? `==${inner}==` : ''
    case 'label':
      // 任务列表 label 只是渲染外壳，里面的 input 由任务序列化单独处理
      return inner
    default:
      return serializeRawHtml(node)
  }
}

// ---------------------------------------------------------------------------
// Block-level serialization
// ---------------------------------------------------------------------------

const nodeClass = (node: VisualNode): string =>
  node.type === 'element' ? node.attrs.class || '' : ''

const hasClass = (node: VisualNode, name: string): boolean =>
  nodeClass(node).split(/\s+/).includes(name)

const elementChildren = (node: VisualNode): VisualNode[] =>
  node.type === 'element' ? node.children : []

function prefixLines(lines: string, prefix: string): string {
  return lines
    .split('\n')
    .map((line) => `${prefix}${line.trimEnd()}`)
    .join('\n')
}

const LIST_TAGS = new Set(['ul', 'ol'])
const BLOCK_TAGS = new Set(['p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'ul', 'ol', 'blockquote', 'pre', 'table', 'hr'])

const isList = (node: VisualNode): boolean =>
  node.type === 'element' && LIST_TAGS.has(node.tag)

function serializeBlockValue(node: VisualNode): string {
  if (node.type === 'text') return node.text.trim() ? serializeInline([node]) : ''
  return serializeVisualBlock(node)
}

/** 引用 / alert 等容器里的子块：逐块序列化，保留列表、代码、表格等结构 */
function serializeBlockChildren(nodes: VisualNode[]): string {
  return nodes.map(serializeBlockValue).filter(Boolean).join('\n\n')
}

function serializeListItem(
  li: VisualNode,
  marker: string,
  task: boolean,
  checked: boolean,
): string[] {
  const children = elementChildren(li)
  const inlineNodes: VisualNode[] = []
  let text = ''
  let tookText = false
  const rest: VisualNode[] = []

  for (const child of children) {
    if (isList(child)) {
      rest.push(child)
      continue
    }
    if (!tookText && child.type === 'element' && child.tag === 'p') {
      text = serializeInline(withoutInputs(child.children)).trim()
      tookText = true
      continue
    }
    if (!tookText && !(child.type === 'element' && BLOCK_TAGS.has(child.tag))) {
      inlineNodes.push(child)
      continue
    }
    rest.push(child)
  }
  if (!tookText) text = serializeInline(withoutInputs(inlineNodes)).trim()

  const checkbox = task ? ` [${checked ? 'x' : ' '}]` : ''
  const lines = [`${marker}${checkbox}${text ? ` ${text}` : ''}`]
  const indent = ' '.repeat(marker.length + 1)

  for (const child of rest) {
    if (isList(child)) {
      const sub = serializeVisualBlock(child)
      if (sub) lines.push(...sub.split('\n').map((line) => `${indent}${line}`))
      continue
    }
    const sub = serializeBlockValue(child)
    if (sub) lines.push('', ...sub.split('\n').map((line) => `${indent}${line}`))
  }
  return lines
}

function findInput(nodes: VisualNode[]): VisualNode | null {
  for (const node of nodes) {
    if (node.type !== 'element') continue
    if (node.tag === 'input') return node
    const nested = findInput(node.children)
    if (nested) return nested
  }
  return null
}

function withoutInputs(nodes: VisualNode[]): VisualNode[] {
  const out: VisualNode[] = []
  for (const node of nodes) {
    if (node.type === 'text') {
      out.push(node)
      continue
    }
    if (node.tag === 'input') continue
    out.push({ ...node, children: withoutInputs(node.children) })
  }
  return out
}

function serializeList(node: VisualNode, ordered: boolean): string {
  if (node.type !== 'element') return ''
  const items = elementChildren(node).filter(
    (child) => child.type === 'element' && child.tag === 'li',
  )
  const start = ordered ? Math.max(1, Number(node.attrs.start) || 1) : 1
  const lines: string[] = []
  items.forEach((li, index) => {
    const task = hasClass(li, 'task-list-item')
    const input = task ? findInput(elementChildren(li)) : null
    const checked = input?.type === 'element' && 'checked' in input.attrs
    const marker = ordered ? `${start + index}.` : '-'
    lines.push(...serializeListItem(li, marker, task, checked))
  })
  return lines.join('\n')
}

/** 代码块内所有按逻辑行拆分的 .code-line 节点（行号是渲染 chrome，不属于内容） */
function collectCodeLines(node: VisualNode): VisualNode[] {
  const out: VisualNode[] = []
  if (node.type !== 'element') return out
  const walk = (n: VisualNode): void => {
    if (n.type !== 'element') return
    if (hasClass(n, 'code-line')) {
      out.push(n)
      return
    }
    n.children.forEach(walk)
  }
  node.children.forEach(walk)
  return out
}

function codeLineText(line: VisualNode): string {
  const content = elementChildren(line).find((child) => hasClass(child, 'code-line-content'))
  const nodes = content && content.type === 'element'
    ? content.children
    : elementChildren(line).filter((child) => !hasClass(child, 'code-line-number'))
  return rawText(nodes).replace(/​/g, '')
}

function serializeCodeBlock(node: VisualNode): string {
  const codeLines = collectCodeLines(node)
  const code = codeLines.length > 0
    ? codeLines.map(codeLineText).join('\n')
    : rawText(elementChildren(node)).replace(/​/g, '').replace(/\n$/, '')
  let lang = node.type === 'element' ? node.attrs['data-lang'] || '' : ''
  if (lang === 'auto') lang = ''
  if (!lang) {
    const codeEl = elementChildren(node).find((child) => child.type === 'element' && child.tag === 'code')
    const cls = codeEl ? nodeClass(codeEl) : ''
    lang = /language-([\w-]+)/.exec(cls)?.[1] || ''
  }
  // 内容里出现连续反引号时用更长的围栏，避免提前闭合
  const longest = Math.max(0, ...(code.match(/`+/g) ?? []).map((run) => run.length))
  const fence = '`'.repeat(Math.max(3, longest + 1))
  return `${fence}${lang}\n${code}\n${fence}`
}

function tableRows(node: VisualNode, tag: 'thead' | 'tbody'): VisualNode[] {
  const section = elementChildren(node).find((child) => child.type === 'element' && child.tag === tag)
  if (!section) return []
  return elementChildren(section).filter((child) => child.type === 'element' && child.tag === 'tr')
}

/** 表格单元格里的 `|` 必须转义，包括代码 span 里的（GFM 表格先切列再解析行内） */
function escapeTablePipes(text: string): string {
  let out = ''
  let backslashes = 0
  for (const char of text) {
    if (char === '|') {
      out += backslashes % 2 === 0 ? '\\|' : '|'
      backslashes = 0
      continue
    }
    out += char
    backslashes = char === '\\' ? backslashes + 1 : 0
  }
  return out
}

function cellText(cell: VisualNode): string {
  return escapeTablePipes(serializeInline(elementChildren(cell)).trim())
}

function cellAlign(cell: VisualNode | undefined): 'left' | 'center' | 'right' | null {
  if (!cell || cell.type !== 'element') return null
  const align = (cell.attrs.align || '').toLowerCase()
  if (align === 'left' || align === 'center' || align === 'right') return align
  const match = /text-align\s*:\s*(left|center|right)/i.exec(cell.attrs.style || '')
  return match ? match[1].toLowerCase() as 'left' | 'center' | 'right' : null
}

function serializeTable(node: VisualNode): string {
  const headerRow = tableRows(node, 'thead')[0]
  const headerCells = headerRow
    ? elementChildren(headerRow).filter((c) => c.type === 'element' && (c.tag === 'th' || c.tag === 'td'))
    : []
  const bodyRows = tableRows(node, 'tbody')
  const rowCells = (row: VisualNode): VisualNode[] =>
    elementChildren(row).filter((c) => c.type === 'element' && (c.tag === 'td' || c.tag === 'th'))
  const colCount = Math.max(headerCells.length, ...bodyRows.map((row) => rowCells(row).length), 0)
  if (colCount === 0) return ''
  const headers = Array.from({ length: colCount }, (_, i) => headerCells[i] ? cellText(headerCells[i]) : '')
  // 对齐优先取表头，表头没有就取正文第一处显式对齐
  const aligns = Array.from({ length: colCount }, (_, i) => {
    const headerAlign = cellAlign(headerCells[i])
    if (headerAlign) return headerAlign
    for (const row of bodyRows) {
      const cell = rowCells(row)[i]
      const align = cellAlign(cell)
      if (align) return align
    }
    return null
  })
  const delimiters = aligns.map((align) =>
    align === 'center' ? ':---:' : align === 'right' ? '---:' : align === 'left' ? ':---' : '---',
  )
  const lines = [
    `| ${headers.join(' | ')} |`,
    `| ${delimiters.join(' | ')} |`,
  ]
  for (const row of bodyRows) {
    const cells = rowCells(row)
    const values = Array.from({ length: colCount }, (_, i) => cells[i] ? cellText(cells[i]) : '')
    lines.push(`| ${values.join(' | ')} |`)
  }
  return lines.join('\n')
}

/** 块级子节点：忽略预览 HTML 美化时产生的空白文本节点 */
const blockChildren = (node: VisualNode): VisualNode[] =>
  elementChildren(node).filter((child) => child.type === 'element' || child.text.trim() !== '')

function serializeBlockquote(node: VisualNode): string {
  const classes = nodeClass(node)
  if (hasClass(node, 'md-alert')) {
    const type = /md-alert-(note|tip|important|warning|caution)/.exec(classes)?.[1]?.toUpperCase() || 'NOTE'
    const children = blockChildren(node)
    const titleNode = children.find((child) => hasClass(child, 'md-alert-title'))
    const body = children.filter((child) => !hasClass(child, 'md-alert-title'))
    const defaultTitle = type.charAt(0) + type.slice(1).toLowerCase()
    const title = titleNode ? serializeInline(elementChildren(titleNode)).trim() : ''
    const header = `> [!${type}]${title && title !== defaultTitle ? ` ${title}` : ''}`
    const bodyText = serializeBlockChildren(body)
    return bodyText ? `${header}\n${prefixLines(bodyText, '> ')}` : header
  }
  const bodyText = serializeBlockChildren(blockChildren(node))
  return bodyText ? prefixLines(bodyText, '> ') : ''
}

export function serializeVisualBlock(node: VisualNode): string {
  if (node.type === 'text') return serializeInline([node])
  const source = node.attrs['data-md-source']
  if (source != null) return source
  switch (node.tag) {
    case 'p':
      return serializeInline(node.children).replace(/\s+$/, '')
    case 'h1':
    case 'h2':
    case 'h3':
    case 'h4':
    case 'h5':
    case 'h6': {
      const level = Number(node.tag[1])
      return `${'#'.repeat(level)} ${serializeInline(node.children).trim()}`
    }
    case 'ul':
      return serializeList(node, false)
    case 'ol':
      return serializeList(node, true)
    case 'blockquote':
      return serializeBlockquote(node)
    case 'pre':
      return serializeCodeBlock(node)
    case 'table':
      return serializeTable(node)
    case 'hr':
      return '---'
    default:
      return serializeInline(node.children)
  }
}
