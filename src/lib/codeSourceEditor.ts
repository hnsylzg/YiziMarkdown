/**
 * codeSourceEditor.ts — 可视化栏代码块的「展开为源码」纯逻辑。
 *
 * 代码块在预览里是渲染后的 <pre>，看不到 ``` 围栏。点击代码块时把这几个
 * 纯函数算出的原始 fence 文本放进原地展开的 textarea；编辑过程中按
 * planCodeSourceEdit 持续写回源码，行数变化时用 nextRange 继续定位。
 */
import { blockLineOffsets, type PreviewBlockRange } from './previewSourceMap.ts'

export interface CodeSourceView {
  /** 源码里的原始 fence 文本（含围栏与语言） */
  source: string
  from: number
  to: number
  range: PreviewBlockRange
}

/** 读取某个预览块对应的原始 Markdown；范围非法/为空返回 null。 */
export function codeSourceAt(content: string, range: PreviewBlockRange | null): CodeSourceView | null {
  if (!range) return null
  const offsets = blockLineOffsets(content, range)
  if (!offsets) return null
  const source = content.slice(offsets.from, offsets.to)
  if (!source.trim()) return null
  return { source, from: offsets.from, to: offsets.to, range }
}

/**
 * 引用 / 列表里的代码块源码每行都带结构前缀（`> `、缩进）。展开编辑器里
 * 把它们剥掉，让用户看到和顶层代码块一样的干净源码；写回时再统一加回去。
 * 前缀取所有非空行的公共前缀，避免把代码自身的缩进误当成结构。
 */
export function splitCodeSourcePrefix(source: string): { prefix: string; body: string } {
  const lines = source.split('\n')
  const nonEmpty = lines.filter((line) => line.trim() !== '')
  if (nonEmpty.length === 0) return { prefix: '', body: source }
  let prefix = /^[\s>]*/.exec(nonEmpty[0])?.[0] ?? ''
  for (const line of nonEmpty) {
    while (prefix && !line.startsWith(prefix)) prefix = prefix.slice(0, -1)
    if (!prefix) break
  }
  return {
    prefix,
    body: lines.map((line) => line.startsWith(prefix) ? line.slice(prefix.length) : line).join('\n'),
  }
}

export function applyCodeSourcePrefix(body: string, prefix: string): string {
  if (!prefix) return body
  return body.split('\n').map((line) => `${prefix}${line}`).join('\n')
}

export interface CodeSourceEditPlan {
  from: number
  to: number
  insert: string
  blockStart: number
  blockEnd: number
  /** 替换后的源码行范围：后续输入继续在这段范围上提交 */
  nextRange: PreviewBlockRange
}

/**
 * 把展开编辑器里的当前文本规划成一次源码替换。
 * 文本没变返回 null（不产生一次空的撤销/提交）。
 */
export function planCodeSourceEdit(
  content: string,
  range: PreviewBlockRange,
  nextSource: string,
): CodeSourceEditPlan | null {
  const view = codeSourceAt(content, range)
  if (!view) return null
  if (view.source === nextSource) return null
  return {
    from: view.from,
    to: view.to,
    insert: nextSource,
    blockStart: range.start,
    blockEnd: range.end,
    nextRange: { start: range.start, end: range.start + nextSource.split('\n').length },
  }
}

/**
 * 点击代码块第 lineIndex 个逻辑正文行时，展开编辑器里的光标偏移。
 * source 是完整 fence 文本：第 0 行是开围栏，最后一行是闭围栏。
 * 行号越界时夹到最后一行正文；空代码块落在两围栏之间。
 */
export function caretOffsetForCodeLine(source: string, lineIndex: number): number {
  const lines = source.split('\n')
  if (lines.length <= 1) return 0
  const lastCodeLine = lines.length - 2
  if (lastCodeLine < 1) return lines[0].length + 1
  const sourceLine = Math.min(Math.max(lineIndex, 0), lastCodeLine - 1) + 1
  let offset = 0
  for (let i = 0; i < sourceLine; i++) offset += lines[i].length + 1
  return offset + lines[sourceLine].length
}
