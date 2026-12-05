/**
 * visualTree.ts — 可视化栏 contentEditable DOM → 可序列化树。
 *
 * 只提取序列化 Markdown 需要的信息：标签、属性、文本、子节点。
 * 预览注入的交互 chrome（代码块按钮、行号、语言标签、脚注浮窗等）一律跳过：
 * 它们不是文档内容，写回源码会污染 Markdown。
 */

export type VisualNode =
  | { type: 'text'; text: string }
  | { type: 'element'; tag: string; attrs: Record<string, string>; children: VisualNode[] }

/** 预览注入、不属于 Markdown 内容的类名 */
export const CHROME_CLASSES = [
  'code-block-actions',
  'code-block-lang',
  'code-block-lang-input',
  'code-line-number',
  'fn-preview-popover',
  'toc-frame-toggle',
  'toc-frame-btn',
] as const

const CHROME_SET = new Set<string>(CHROME_CLASSES)

export function isChromeClassName(className: string): boolean {
  return className.split(/\s+/).some((token) => token && CHROME_SET.has(token))
}

function elementAttrs(el: Element): Record<string, string> {
  const attrs: Record<string, string> = {}
  for (const attr of Array.from(el.attributes)) attrs[attr.name] = attr.value
  return attrs
}

/**
 * 把 DOM 节点转成 VisualNode。浏览器专用（依赖全局 Node/Element 类型）；
 * 纯序列化逻辑在 visualMarkdownSerializer.ts，可在 node:test 里用构造的树测试。
 */
export function fromDom(node: Node): VisualNode | null {
  if (node.nodeType === 3) {
    const text = node.nodeValue ?? ''
    return text ? { type: 'text', text } : null
  }
  if (node.nodeType !== 1) return null
  const el = node as Element
  if (isChromeClassName(el.getAttribute('class') || '')) return null
  const children: VisualNode[] = []
  for (const child of Array.from(el.childNodes)) {
    const mapped = fromDom(child)
    if (mapped) children.push(mapped)
  }
  return {
    type: 'element',
    tag: el.tagName.toLowerCase(),
    attrs: elementAttrs(el),
    children,
  }
}
