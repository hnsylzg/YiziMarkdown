/**
 * previewSourceMap.ts — 预览渲染块 ↔ Markdown 源码行范围的换算。
 *
 * 渲染器在顶层块上写 `data-md-start` / `data-md-end`（1 基、end 不含），
 * 块编辑提交时按这个范围替换源码。front matter 的偏移已在渲染阶段加进属性里。
 */

export interface PreviewBlockRange {
  /** 1 基起始行 */
  start: number
  /** 1 基结束行（不含） */
  end: number
}

/**
 * 统一行尾为 LF。
 * CodeMirror 的文档在创建时就把 CRLF/CR 归一成 LF，而磁盘读入的正文、
 * 预览的字符偏移都来自原始字符串；不统一就会在 CRLF 文件上把块区间算错。
 */
export function normalizeLineEndings(text: string): string {
  return text.replace(/\r\n?/g, '\n')
}

const positiveInt = (value: string | null): number | null => {
  if (value == null || value.trim() === '') return null
  const n = Number(value)
  return Number.isInteger(n) && n > 0 ? n : null
}

/** 纯解析：属性缺失/非法/空范围都返回 null。 */
export function parseBlockRange(start: string | null, end: string | null): PreviewBlockRange | null {
  const s = positiveInt(start)
  const e = positiveInt(end)
  if (s == null || e == null || e <= s) return null
  return { start: s, end: e }
}

/** 从渲染 DOM 节点上读回源码范围（属性由 markdownRenderer 注入）。 */
export function readBlockRange(el: Element): PreviewBlockRange | null {
  return parseBlockRange(el.getAttribute('data-md-start'), el.getAttribute('data-md-end'))
}

/**
 * 用一段新的 Markdown 替换源码中的指定行范围。
 * 范围非法时原样返回，调用方据此放弃提交而不是写坏文档。
 */
export function replaceBlockSource(
  content: string,
  range: PreviewBlockRange,
  markdown: string,
): string {
  const lines = content.split('\n')
  if (range.start < 1 || range.end <= range.start) return content
  if (range.end > lines.length + 1) return content
  const before = lines.slice(0, range.start - 1)
  const after = lines.slice(range.end - 1)
  return [...before, ...markdown.split('\n'), ...after].join('\n')
}

/**
 * 把 1 基、end 不含的行范围换算成字符区间。
 * 区间**不包含**块最后一行的换行符：替换块时保留它与下一行之间的空行分隔。
 * 块内部的行间换行照常包含。
 */
export function blockLineOffsets(
  content: string,
  range: PreviewBlockRange,
): { from: number; to: number } | null {
  const lines = content.split('\n')
  if (range.start < 1 || range.end <= range.start) return null
  if (range.end > lines.length + 1) return null
  let from = 0
  for (let i = 0; i < range.start - 1; i++) from += lines[i].length + 1
  let to = from
  for (let i = range.start - 1; i < range.end - 1; i++) {
    to += lines[i].length
    if (i < range.end - 2) to += 1
  }
  return { from, to }
}
