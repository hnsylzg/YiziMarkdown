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
import { mergeBlockMarkdown, mergeJoinGap } from './visualEditModel.ts'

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
  /** 光标在 caretBlock 渲染文本中的字符偏移（用于合并后的接缝处） */
  caretTextOffset?: number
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

  /**
   * 表单控件 / 展开的源码编辑器会冒泡 input、keydown 等事件，但它们不改变
   * contentEditable 的文档内容。不能拿 window.getSelection()（仍停在旧位置）
   * 去提交块，否则改代码块语言或勾选任务框会顺手重写一个无关的块。
   */
  const isControlTarget = (target: EventTarget | null): boolean =>
    target instanceof Element && !!target.closest('input, textarea, select, [data-visual-code-source]')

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
   * 在光标处把段落/标题拆成两个 DOM 块。之后分别序列化两半，
   * 不再拿「渲染文本偏移」去切 Markdown —— 两套坐标在加粗、链接、
   * 转义字符和标题前缀上完全不同。
   */
  const splitDomBlock = (block: HTMLElement): { before: HTMLElement; after: HTMLElement } | null => {
    const sel = window.getSelection()
    if (!sel || sel.rangeCount === 0 || !sel.anchorNode) return null
    const range = sel.getRangeAt(0)
    if (!block.contains(range.startContainer) || !block.contains(range.endContainer)) return null
    const before = block.cloneNode(false) as HTMLElement
    // 克隆节点会带上 data-md-* 等编辑属性；序列化只关心标签与子节点，
    // 清掉避免后续 fromDom/serializer 把它们误当源码。
    before.removeAttribute('data-md-start')
    before.removeAttribute('data-md-end')
    before.removeAttribute('data-md-block-id')
    const beforeRange = document.createRange()
    beforeRange.selectNodeContents(block)
    beforeRange.setEnd(range.startContainer, range.startOffset)
    before.appendChild(beforeRange.cloneContents())

    const after = document.createElement('p')
    const afterRange = document.createRange()
    afterRange.selectNodeContents(block)
    afterRange.setStart(range.endContainer, range.endOffset)
    after.appendChild(afterRange.cloneContents())
    return { before, after }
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
    if (!blockRange) return false
    // 引用内部的段落没有 data-md-start；用引用块本身 + 渲染文本末尾定位新段落
    commitBlock(quote, {
      blockStart: blockRange.start,
      textOffset: (quote.textContent || '').length,
    })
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
      const split = splitDomBlock(block)
      if (!split) return false
      const beforeTree = fromDom(split.before)
      const afterTree = fromDom(split.after)
      if (!beforeTree || beforeTree.type !== 'element' || !afterTree || afterTree.type !== 'element') return false
      const before = serializeVisualBlock(beforeTree)
      const after = serializeVisualBlock(afterTree)
      if (!before.trim() && !after.trim()) return false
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
        caretTextOffset: 0,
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
      const prevText = (prev.textContent || '').replace(/\s+$/, '')
      const currentText = block.textContent || ''
      const gap = mergeJoinGap(prevText, currentText)
      opts.commit({
        from: combined.from,
        to: combined.to,
        insert: mergeBlockMarkdown(serializeVisualBlock(prevTree), markdown, gap),
        blockStart: prevRange.start,
        blockEnd: range.end,
        structural: true,
        caretBlock: prevRange.start,
        caretTextOffset: prevText.length + gap,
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
      const currentText = block.textContent || ''
      const nextText = next.textContent || ''
      const gap = mergeJoinGap(currentText, nextText)
      opts.commit({
        from: combined.from,
        to: combined.to,
        insert: mergeBlockMarkdown(markdown, serializeVisualBlock(nextTree), gap),
        blockStart: range.start,
        blockEnd: nextRange.end,
        structural: true,
        caretBlock: range.start,
        caretTextOffset: currentText.replace(/\s+$/, '').length + gap,
      })
      return true
    }

    return false
  }

  interface CaretTarget {
    blockStart: number
    textOffset?: number
  }

  const commitBlock = (block = currentBlock(), caret?: CaretTarget | number): boolean => {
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

    const structural = insert.split('\n').length !== range.end - range.start
    let caretBlock = typeof caret === 'number' ? caret : caret?.blockStart
    let caretTextOffset = typeof caret === 'object' ? caret.textOffset ?? 0 : 0
    // 浏览器默认结构操作（列表回车等）没有显式光标目标：结构重建后按
    // 当前光标在块内的渲染文本偏移恢复，避免焦点掉到 body。
    if (structural && caretBlock == null) {
      const sel = window.getSelection()
      if (sel?.anchorNode && block.contains(sel.anchorNode)) {
        const caretRange = document.createRange()
        caretRange.selectNodeContents(block)
        caretRange.setEnd(sel.anchorNode, sel.anchorOffset)
        caretBlock = range.start
        caretTextOffset = caretRange.toString().length
      }
    }
    opts.commit({
      from: offsets.from,
      to: offsets.to,
      insert,
      blockStart: range.start,
      blockEnd: range.end,
      structural,
      ...(caretBlock != null ? { caretBlock, caretTextOffset } : {}),
    })
    return true
  }

  const onInput = (e: Event): void => {
    if (isControlTarget(e.target)) return
    if (composing || (e as InputEvent).isComposing) return
    commitBlock()
  }

  const onBeforeInput = (e: Event): void => {
    if (isControlTarget(e.target)) return
    if (composing) return
    const input = e as InputEvent
    if (
      input.inputType !== 'insertParagraph' &&
      input.inputType !== 'deleteContentBackward' &&
      input.inputType !== 'deleteContentForward'
    ) return
    handleStructuralInput(input)
  }

  const onCompositionStart = (e: Event): void => {
    if (isControlTarget(e.target)) return
    composing = true
  }

  const onCompositionEnd = (e: Event): void => {
    if (isControlTarget(e.target)) return
    composing = false
    commitBlock()
  }

  /** 表格里 Tab / Shift+Tab 在单元格之间移动（不把焦点带出编辑器） */
  const handleTableTab = (e: KeyboardEvent): boolean => {
    const sel = window.getSelection()
    if (!sel || !sel.anchorNode) return false
    const anchor = sel.anchorNode.nodeType === 1
      ? sel.anchorNode as Element
      : sel.anchorNode.parentElement
    const cell = anchor?.closest('td, th')
    const table = cell?.closest('table')
    if (!cell || !table) return false
    const cells = Array.from(table.querySelectorAll('th, td'))
    const index = cells.indexOf(cell)
    const next = cells[index + (e.shiftKey ? -1 : 1)]
    if (!next) return false
    e.preventDefault()
    const range = document.createRange()
    range.selectNodeContents(next)
    range.collapse(false)
    sel.removeAllRanges()
    sel.addRange(range)
    surface()?.focus()
    return true
  }

  const onKeyDown = (e: KeyboardEvent): void => {
    if (isControlTarget(e.target)) return
    if (!(e.ctrlKey || e.metaKey)) {
      if (e.key === 'Tab' && handleTableTab(e)) return
      return
    }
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
      opts.root.addEventListener('keydown', onKeyDown)
    },
    destroy() {
      if (!attached) return
      attached = false
      opts.root.removeEventListener('input', onInput)
      opts.root.removeEventListener('beforeinput', onBeforeInput)
      opts.root.removeEventListener('compositionstart', onCompositionStart)
      opts.root.removeEventListener('compositionend', onCompositionEnd)
      opts.root.removeEventListener('keydown', onKeyDown)
    },
    flush() {
      commitBlock()
    },
  }
}
