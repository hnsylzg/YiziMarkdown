/**
 * visualEditorController.ts — 可视化栏的 contentEditable 编辑控制器。
 *
 * 事件委托挂在稳定的外层容器上（预览 HTML 每次外部更新会重建，但外层不重建）。
 * 输入时找到光标所在的顶层块（data-md-start），序列化为 Markdown，算出行范围对应的
 * 字符区间，立即提交给源码栏。提交后不重建可视化 DOM；源码栏是权威文档。
 *
 * 这个控制器只负责“把变化写回 Markdown”。结构编辑（Enter/Backspace）与撤销在
 * 后续任务里通过 opts 扩展。
 */
import { blockLineOffsets, readBlockRange } from './previewSourceMap.ts'
import { fromDom } from './visualTree.ts'
import { serializeVisualBlock } from './visualMarkdownSerializer.ts'

export interface VisualCommit {
  from: number
  to: number
  insert: string
  blockStart: number
  blockEnd: number
  /** 提交后块的源码行数变了：可视化 DOM 需要重建（属性/行号会整体位移） */
  structural: boolean
}

export interface VisualEditorOptions {
  root: HTMLElement
  getContent: () => string
  commit: (change: VisualCommit) => void
  onUndo?: () => void
  onRedo?: () => void
}

export interface VisualEditorHandle {
  attach(): void
  destroy(): void
  /** 兜底提交（保存/失焦等入口） */
  flush(): void
}

export function createVisualEditor(opts: VisualEditorOptions): VisualEditorHandle {
  let attached = false
  let composing = false
  let lastCommitted: { from: number; to: number; insert: string } | null = null

  const surface = (): HTMLElement | null =>
    opts.root.querySelector<HTMLElement>('[data-visual-surface]')

  const blockFromNode = (node: Node | null): HTMLElement | null => {
    if (!node) return null
    const el = node.nodeType === 1 ? node as Element : node.parentElement
    const block = el?.closest<HTMLElement>('[data-md-start]') ?? null
    if (!block) return null
    return surface()?.contains(block) ? block : null
  }

  const currentBlock = (): HTMLElement | null => {
    const sel = window.getSelection()
    if (!sel || !sel.anchorNode) return null
    return blockFromNode(sel.anchorNode)
  }

  const commitBlock = (block = currentBlock()): boolean => {
    if (!block) return false
    const range = readBlockRange(block)
    if (!range) return false
    const tree = fromDom(block)
    if (!tree || tree.type !== 'element') return false

    const content = opts.getContent()
    const offsets = blockLineOffsets(content, range)
    if (!offsets) return false
    const insert = serializeVisualBlock(tree)

    // 与源码里这一块完全相同：compositionend + input 可能连续触发，不重复提交。
    if (content.slice(offsets.from, offsets.to) === insert) {
      lastCommitted = null
      return false
    }
    if (
      lastCommitted &&
      lastCommitted.from === offsets.from &&
      lastCommitted.to === offsets.to &&
      lastCommitted.insert === insert
    ) {
      return false
    }
    lastCommitted = { from: offsets.from, to: offsets.to, insert }

    opts.commit({
      from: offsets.from,
      to: offsets.to,
      insert,
      blockStart: range.start,
      blockEnd: range.end,
      structural: insert.split('\n').length !== range.end - range.start,
    })
    return true
  }

  const onInput = (e: Event): void => {
    if (composing || (e as InputEvent).isComposing) return
    commitBlock()
  }

  const onCompositionStart = (): void => {
    composing = true
  }

  const onCompositionEnd = (): void => {
    composing = false
    commitBlock()
  }

  const onFocusOut = (e: FocusEvent): void => {
    const to = e.relatedTarget as Node | null
    if (to && surface()?.contains(to)) return
    commitBlock()
  }

  const onKeyDown = (e: KeyboardEvent): void => {
    if (!(e.ctrlKey || e.metaKey)) return
    // Task 6 接入可视化撤销栈之前，不拦截浏览器原生 Ctrl+Z。
    if (!opts.onUndo && !opts.onRedo) return
    const key = e.key.toLowerCase()
    if (key === 'z') {
      e.preventDefault()
      if (e.shiftKey) opts.onRedo?.()
      else opts.onUndo?.()
    } else if (key === 'y') {
      e.preventDefault()
      opts.onRedo?.()
    }
  }

  return {
    attach() {
      if (attached) return
      attached = true
      opts.root.addEventListener('input', onInput)
      opts.root.addEventListener('compositionstart', onCompositionStart)
      opts.root.addEventListener('compositionend', onCompositionEnd)
      opts.root.addEventListener('focusout', onFocusOut)
      opts.root.addEventListener('keydown', onKeyDown)
    },
    destroy() {
      if (!attached) return
      attached = false
      opts.root.removeEventListener('input', onInput)
      opts.root.removeEventListener('compositionstart', onCompositionStart)
      opts.root.removeEventListener('compositionend', onCompositionEnd)
      opts.root.removeEventListener('focusout', onFocusOut)
      opts.root.removeEventListener('keydown', onKeyDown)
    },
    flush() {
      commitBlock()
    },
  }
}
