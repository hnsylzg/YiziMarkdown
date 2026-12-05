/**
 * visualEditModel.ts — 可视化栏结构编辑的纯函数。
 *
 * v1 只处理单行段落/标题：Enter 在纯文本偏移处拆成两块，Backspace/Delete
 * 把相邻两块拼回去。列表/引用/表格/代码块的结构编辑由后续任务接管。
 */
export function splitBlockMarkdown(markdown: string, textOffset: number): [string, string] {
  const offset = Math.max(0, Math.min(textOffset, markdown.length))
  if (offset === 0) return ['', markdown]
  const heading = /^(#{1,6})[ \t]+/.exec(markdown)
  if (heading) {
    const prefixLen = heading[0].length
    if (offset <= prefixLen) return ['', markdown]
    const body = markdown.slice(prefixLen)
    const bodyOffset = offset - prefixLen
    let firstBody = body.slice(0, bodyOffset)
    let secondBody = body.slice(bodyOffset)
    // 切点前的空格归到后半段，避免第二块以词首紧贴第一块
    if (firstBody.endsWith(' ') && secondBody && !secondBody.startsWith(' ')) {
      firstBody = firstBody.slice(0, -1)
      secondBody = ` ${secondBody}`
    }
    return [`${heading[1]} ${firstBody}`.trimEnd(), secondBody]
  }
  return [markdown.slice(0, offset), markdown.slice(offset)]
}

export function mergeBlockMarkdown(prev: string, next: string): string {
  const a = prev.replace(/\s+$/, '')
  const b = next.replace(/^\s+/, '')
  if (!a) return b
  if (!b) return a
  // 块边界通常没有空格；直接拼接会把两个词粘在一起，这里补一个空格。
  return `${a} ${b}`
}
