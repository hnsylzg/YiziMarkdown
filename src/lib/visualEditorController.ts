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
import { mergeBlockMarkdown, splitBlockMarkdown } from './visualEditModel.ts'

export interface VisualCommit {
  from: number
  to: number
  insert: string
  blockStart: number
  blockEnd: number
  /** 提交后块的源码行数变了：可视化 DOM 需要重建（属性/行号会整体位移） */
  structural: boolean
  /** 结构编辑后光标应落到的 1 基源码行（不填则保持原块） */
  caretBlock?: number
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

  const isTextBlock = (el: Element | null): el is HTMLElement =>
    !!el && /^(P|H[1-6])$/.test(el.tagName)

  const adjacentTextBlock = (block: HTMLElement, dir: 'prev' | 'next'): HTMLElement | null => {
    let el = dir === 'prev' ? block.previousElementSibling : block.nextElementSibling
    while (el) {
      if (isTextBlock(el) && el.hasAttribute('data-md-start')) return el
      el = dir === 'prev' ? el.previousElementSibling : el.nextElementSibling
    }
    return null
  }

  const selectionText = (fromBlock: HTMLElement, toSelection: boolean): number => {
    const sel = window.getSelection()
    if (!sel || sel.rangeCount === 0 || !sel.anchorNode) return 0
    const range = document.createRange()
    range.selectNodeContents(fromBlock)
    if (toSelection) range.setEnd(sel.anchorNode, sel.anchorOffset)
    else range.setStart(sel.anchorNode, sel.anchorOffset)
    return range.toString().length
  }

  /**
   * 单行段落/标题的 Enter/Backspace/Delete。列表、引用、表格、代码块不在这里处理：
   * 它们的顶层块不是 P/H*，交给后续任务或浏览器默认行为。
   */
  /** 引用块里回车：在光标处把段落拆成两个 <p>，由序列化器写成两个引用段。 */
  const handleQuoteEnter = (quote: HTMLElement, e: InputEvent): boolean => {
    const sel = window.getSelection()
    if (!sel || !sel.anchorNode) return false
    const anchorEl = sel.anchorNode.nodeType === 1
      ? sel.anchorNode as Element
      : sel.anchorNode.parentElement
    const p = anchorEl?.closest('p')
    if (!p || !quote.contains(p)) {
      // 光标落在引用块与 p 之间的空白节点：不接管，也绝不能放给浏览器默认行为
      // （它会把引用块拆成大量空行）。
      e.preventDefault()
      return true
    }
    e.preventDefault()
    const range = document.createRange()
    range.setStart(sel.anchorNode, sel.anchorOffset)
    range.setEnd(p, p.childNodes.length)
    const fragment = range.extractContents()
    const nextP = document.createElement('p')
    nextP.appendChild(fragment)
    if (!(nextP.textContent || '').trim()) nextP.appendChild(document.createElement('br'))
    p.after(nextP)

    const blockRange = readBlockRange(quote)
    const tree = fromDom(quote)
    if (!blockRange || !tree || tree.type !== 'element') return false
    const md = serializeVisualBlock(tree)
    // 新建的段落在引用块的最后一行（常见追加场景）
    const caretBlock = blockRange.start + md.split('\n').length - 1
    commitBlock(quote, caretBlock)
    return true
  }

  const handleStructuralInput = (e: InputEvent): boolean => {
    const sel = window.getSelection()
    if (!sel || sel.rangeCount === 0 || !sel.isCollapsed || !sel.anchorNode) return false
    const block = blockFromNode(sel.anchorNode)
    if (
      e.inputType === 'insertParagraph' &&
      block &&
      block.tagName === 'BLOCKQUOTE' &&
      !/md-alert/.test(block.className)
    ) {
      return handleQuoteEnter(block, e)
    }
    // GFM 表格单元格不能换行：回车不产生 <div>/<br>
    if (e.inputType === 'insertParagraph' && block?.tagName === 'TABLE') {
      e.preventDefault()
      return true
    }
    if (!isTextBlock(block)) return false
    const range = readBlockRange(block)
    if (!range) return false
    const content = opts.getContent()
    const offsets = blockLineOffsets(content, range)
    if (!offsets) return false
    const tree = fromDom(block)
    if (!tree || tree.type !== 'element') return false
    const markdown = serializeVisualBlock(tree)

    if (e.inputType === 'insertParagraph') {
      const textOffset = selectionText(block, true)
      const [before, after] = splitBlockMarkdown(markdown, textOffset)
      if (!before && !after) return false
      e.preventDefault()

      // 在最后一块末尾回车：源码里新增一个空行，但预览不会渲染空段落。
      // 这里保留 DOM、手动补一个空 <p>，否则重建后没有可写的新段落。
      if (!after.trim() && !block.nextElementSibling) {
        const startLine = range.start + before.split('\n').length
        opts.commit({
          from: offsets.from,
          to: offsets.to,
          insert: `${before}\n\n`,
          blockStart: range.start,
          blockEnd: range.end,
          structural: false,
          caretBlock: startLine,
        })
        const empty = document.createElement('p')
        empty.setAttribute('data-md-start', String(startLine))
        empty.setAttribute('data-md-end', String(startLine + 1))
        empty.appendChild(document.createElement('br'))
        block.after(empty)
        const caret = document.createRange()
        caret.setStart(empty, 0)
        caret.collapse(true)
        const selection = window.getSelection()
        selection?.removeAllRanges()
        selection?.addRange(caret)
        surface()?.focus()
        return true
      }

      opts.commit({
        from: offsets.from,
        to: offsets.to,
        insert: `${before}\n\n${after}`,
        blockStart: range.start,
        blockEnd: range.end,
        structural: true,
        caretBlock: range.start + before.split('\n').length + 1,
      })
      return true
    }

    if (e.inputType === 'deleteContentBackward') {
      if (selectionText(block, true) > 0) return false
      const prev = adjacentTextBlock(block, 'prev')
      if (!prev) return false
      const prevRange = readBlockRange(prev)
      const prevTree = fromDom(prev)
      if (!prevRange || !prevTree || prevTree.type !== 'element') return false
      const combined = blockLineOffsets(content, { start: prevRange.start, end: range.end })
      if (!combined) return false
      e.preventDefault()
      opts.commit({
        from: combined.from,
        to: combined.to,
        insert: mergeBlockMarkdown(serializeVisualBlock(prevTree), markdown),
        blockStart: prevRange.start,
        blockEnd: range.end,
        structural: true,
        caretBlock: prevRange.start,
      })
      return true
    }

    if (e.inputType === 'deleteContentForward') {
      if (selectionText(block, false) > 0) return false
      const next = adjacentTextBlock(block, 'next')
      if (!next) return false
      const nextRange = readBlockRange(next)
      const nextTree = fromDom(next)
      if (!nextRange || !nextTree || nextTree.type !== 'element') return false
      const combined = blockLineOffsets(content, { start: range.start, end: nextRange.end })
      if (!combined) return false
      e.preventDefault()
      opts.commit({
        from: combined.from,
        to: combined.to,
        insert: mergeBlockMarkdown(markdown, serializeVisualBlock(nextTree)),
        blockStart: range.start,
        blockEnd: nextRange.end,
        structural: true,
        caretBlock: range.start,
      })
      return true
    }

    return false
  }

  const commitBlock = (block = currentBlock(), caretBlock?: number): boolean => {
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
      ...(caretBlock != null ? { caretBlock } : {}),
    })
    return true
  }

  const onInput = (e: Event): void => {
    if (composing || (e as InputEvent).isComposing) return
    commitBlock()
  }

  const onBeforeInput = (e: Event): void => {
    if (composing) return
    const input = e as InputEvent
    if (
      input.inputType !== 'insertParagraph' &&
      input.inputType !== 'deleteContentBackward' &&
      input.inputType !== 'deleteContentForward'
    ) return
    handleStructuralInput(input)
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
      opts.root.addEventListener('beforeinput', onBeforeInput)
      opts.root.addEventListener('compositionstart', onCompositionStart)
      opts.root.addEventListener('compositionend', onCompositionEnd)
      opts.root.addEventListener('focusout', onFocusOut)
      opts.root.addEventListener('keydown', onKeyDown)
    },
    destroy() {
      if (!attached) return
      attached = false
      opts.root.removeEventListener('input', onInput)
      opts.root.removeEventListener('beforeinput', onBeforeInput)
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
