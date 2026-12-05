/**
 * visualEditModel.ts — 可视化栏结构编辑的纯函数。
 *
 * Enter 的拆分直接在 DOM 上按光标切块（见 visualEditorController.ts），
 * 因为「渲染文本偏移」和 Markdown 偏移不是同一套坐标：加粗、链接、转义字符
 * 与标题前缀都会让两边错位。这里只保留合并：Backspace/Delete 把相邻两块拼回去。
 */

/**
 * 两个块合并时是否补一个空格。
 * 只在两边都是 ASCII 字母/数字时补；中文、标点或空白边界直接相接，
 * 避免 `你好` + `世界` 变成 `你好 世界`。
 */
export function mergeJoinGap(prevText: string, nextText: string): number {
  const a = prevText.replace(/\s+$/, '')
  const b = nextText.replace(/^\s+/, '')
  if (!a || !b) return 0
  return /[A-Za-z0-9]$/.test(a) && /^[A-Za-z0-9]/.test(b) ? 1 : 0
}

export function mergeBlockMarkdown(prev: string, next: string, gap = 1): string {
  const a = prev.replace(/\s+$/, '')
  let b = next.replace(/^\s+/, '')
  if (!a) return b
  if (!b) return a
  // 被合并进来的标题不再是行首标记：去掉 # 前缀，避免它变成正文里的字面量
  b = b.replace(/^#{1,6}[ \t]+/, '')
  return gap > 0 ? `${a} ${b}` : `${a}${b}`
}
