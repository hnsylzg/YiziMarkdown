/**
 * visualMarkdownSerializer.ts — 可视化栏 DOM 树 → Markdown。
 *
 * 只管“被编辑的那一块”：未修改的块保留原始 Markdown 字节，不经过这里。
 * 复杂节点（公式/Mermaid/图片/脚注引用等）在渲染阶段带 data-md-source，
 * 序列化时优先恢复原源码，避免把渲染后的 DOM 当成文档内容。
 */
import type { VisualNode } from './visualTree.ts'

const ESCAPE_RE = /([\\`*_{}[\]()#+\-.!|>])/g
const escapeText = (text: string): string => text.replace(ESCAPE_RE, '\\$1')

/** 代码等“原样文本”场景：把子节点文本拼起来，不转义 */
const rawText = (nodes: VisualNode[]): string =>
  nodes.map((node) => node.type === 'text' ? node.text : rawText(node.children)).join('')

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
      return `${fence}${raw}${fence}`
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
    default:
      return inner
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

function paragraphText(node: VisualNode): string {
  if (node.type === 'text') return node.text.trim() ? serializeInline([node]) : ''
  if (node.tag === 'p') {
    const text = serializeInline(node.children)
    // 只含 <br> 的空段落（可视化栏手动补的新行）序列化为空，不写成多余空行
    return text.trim() ? text : ''
  }
  return serializeInline([node])
}

function serializeListItem(li: VisualNode, marker: string, nestedIndent: string): string[] {
  const nested = elementChildren(li).filter(
    (child) => child.type === 'element' && (child.tag === 'ul' || child.tag === 'ol'),
  )
  const direct = elementChildren(li).filter(
    (child) => !(child.type === 'element' && (child.tag === 'ul' || child.tag === 'ol')),
  )
  const text = (direct.length === 1 && direct[0].type === 'element' && direct[0].tag === 'p'
    ? serializeInline(direct[0].children)
    : serializeInline(direct)).trim()
  const lines = [`${marker}${text ? ` ${text}` : ''}`]
  for (const child of nested) {
    const sub = serializeVisualBlock(child)
    if (sub) lines.push(...sub.split('\n').map((line) => `${nestedIndent}${line}`))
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
  const items = elementChildren(node).filter(
    (child) => child.type === 'element' && child.tag === 'li',
  )
  const lines: string[] = []
  items.forEach((li, index) => {
    if (hasClass(li, 'task-list-item')) {
      const children = elementChildren(li)
      const input = findInput(children)
      const checked = input?.type === 'element' && 'checked' in input.attrs
      const text = serializeInline(withoutInputs(children)).trim()
      lines.push(`- [${checked ? 'x' : ' '}]${text ? ` ${text}` : ''}`)
      return
    }
    const marker = ordered ? `${index + 1}.` : '-'
    lines.push(...serializeListItem(li, marker, '  '))
  })
  return lines.join('\n')
}

function serializeCodeBlock(node: VisualNode): string {
  const children = elementChildren(node)
  const code = rawText(children).replace(/\n$/, '')
  let lang = node.type === 'element' ? node.attrs['data-lang'] || '' : ''
  if (!lang) {
    const codeEl = elementChildren(node).find((child) => child.type === 'element' && child.tag === 'code')
    const cls = codeEl ? nodeClass(codeEl) : ''
    lang = /language-([\w-]+)/.exec(cls)?.[1] || ''
  }
  return `\`\`\`${lang}\n${code}\n\`\`\``
}

function tableRows(node: VisualNode, tag: 'thead' | 'tbody'): VisualNode[] {
  const section = elementChildren(node).find((child) => child.type === 'element' && child.tag === tag)
  if (!section) return []
  return elementChildren(section).filter((child) => child.type === 'element' && child.tag === 'tr')
}

function cellText(cell: VisualNode): string {
  return serializeInline(elementChildren(cell)).trim()
}

function serializeTable(node: VisualNode): string {
  const headerRow = tableRows(node, 'thead')[0]
  const headerCells = headerRow
    ? elementChildren(headerRow).filter((c) => c.type === 'element' && (c.tag === 'th' || c.tag === 'td'))
    : []
  const bodyRows = tableRows(node, 'tbody')
  const colCount = Math.max(
    headerCells.length,
    ...bodyRows.map((row) => elementChildren(row).filter((c) => c.type === 'element' && (c.tag === 'td' || c.tag === 'th')).length),
    0,
  )
  if (colCount === 0) return ''
  const headers = Array.from({ length: colCount }, (_, i) => headerCells[i] ? cellText(headerCells[i]) : '')
  const lines = [
    `| ${headers.join(' | ')} |`,
    `| ${headers.map(() => '---').join(' | ')} |`,
  ]
  for (const row of bodyRows) {
    const cells = elementChildren(row).filter((c) => c.type === 'element' && (c.tag === 'td' || c.tag === 'th'))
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
    const bodyText = body.map(paragraphText).filter(Boolean).join('\n\n')
    return bodyText ? `${header}\n${prefixLines(bodyText, '> ')}` : header
  }
  const bodyText = blockChildren(node).map(paragraphText).filter(Boolean).join('\n\n')
  return prefixLines(bodyText, '> ')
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
