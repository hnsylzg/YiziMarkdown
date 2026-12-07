import { useState, useEffect, useRef, useMemo, useCallback } from 'react'
import { useSettingsStore } from '../stores/settingsStore'
import { useEditorStore } from '../stores/editorStore'
import { useI18n, translate, getCurrentLang } from '../i18n'
import { renderMarkdown } from '../lib/markdownRenderer'
import { sanitizeUserHtml } from '../lib/htmlSanitize'
import { defuseIframesHtml } from '../lib/exportSanitize'
import { extendMarkdownIt, getMarkdownPluginIds, postRender as pluginPostRender } from '../plugins/registry'
import { postRenderCore } from '../renderers/index'
import { invokeTauri } from '../lib/tauri'
import { resolveLocalImageSrc } from '../lib/localImages'
import { toggleTaskAtLine, isTaskLine } from '../lib/taskList'
import { LINE_NUMBERS_ICON, withCodeLineNumbers } from '../lib/codeBlockLines'
import { createVisualEditor, type VisualCommit, type VisualEditorHandle } from '../lib/visualEditorController'
import { createVisualUndo, type VisualSnapshot } from '../lib/visualUndo'
import { blockLineOffsets, normalizeLineEndings, parseBlockRange, type PreviewBlockRange } from '../lib/previewSourceMap'
import { applyCodeSourcePrefix, codeSourceAt, planCodeSourceEdit, splitCodeSourcePrefix } from '../lib/codeSourceEditor'
import { createCodeSourceEditor } from '../lib/visualCodeSourceEditor'

interface PreviewPaneProps {
  content: string
  currentTheme: string
  onContentChange?: (content: string) => void
  /** 可视化栏的块编辑提交：Editor 负责写回权威的源码视图 */
  onVisualCommit?: (change: VisualCommit) => void
  /** 可视化撤销/重做恢复整篇内容（Editor 写入源码视图） */
  onVisualRestore?: (content: string, blockStart: number) => void
  enabledPlugins?: string[]
  pluginConfigs?: Record<string, Record<string, unknown>>
  onToast?: (message: string) => void
  themeRevision?: number
  /**
   * 隐藏导出预览用：把 iframe 换成 about:blank（导出时还原 src）。
   * 常驻挂载的隐藏预览如果加载真实播放器，会在屏幕外自动播放 ——
   * 用户听到关不掉的声音；display:none 并不能阻止 iframe 加载运行。
   */
  inertEmbeds?: boolean
}

/**
 * 预览代码块「点击改语言」的写回：把 content 中第 sourceLine 行（1 基）开栏
 * info 串的首个 token（语言）替换为 newLang，其余 info 保留。
 * 用 expectedCode 校验目标 fence 的代码体与预览中一致，防止源码已改、
 * 预览未刷新（防抖窗口）时按旧行号误改到别的代码块。
 * 返回新内容；无法安全定位时返回 null。
 */
function setFenceLanguage(
  content: string,
  sourceLine: number,
  newLang: string,
  expectedCode?: string
): string | null {
  const lines = content.split('\n')
  const idx = sourceLine - 1
  const m = lines[idx]?.match(/^(\s{0,3})(`{3,}|~{3,})(.*)$/)
  if (!m) return null
  const fence = m[2]
  const char = fence[0]
  const minLen = fence.length

  if (expectedCode != null) {
    const closing = new RegExp(`^ {0,3}\\${char}{${minLen},}\\s*$`)
    const body: string[] = []
    for (let i = idx + 1; i < lines.length; i++) {
      if (closing.test(lines[i])) break
      body.push(lines[i])
    }
    if (body.join('\n').replace(/\n$/, '') !== expectedCode.replace(/\n$/, '')) return null
  }

  const rest = m[3].trim().split(/\s+/).filter(Boolean).slice(1).join(' ')
  const info = [newLang.trim(), rest].filter(Boolean).join(' ')
  lines[idx] = `${m[1]}${fence}${info ? ' ' + info : ''}`
  return lines.join('\n')
}

/**
 * 代码块可编辑的源码范围：顶层代码块用 data-md-start/end，
 * 引用 / 列表里的嵌套代码块没有顶层映射，退回自己的 data-source-line/end。
 */
function sourceEditRange(el: Element): PreviewBlockRange | null {
  return parseBlockRange(el.getAttribute('data-md-start'), el.getAttribute('data-md-end'))
    ?? parseBlockRange(el.getAttribute('data-source-line'), el.getAttribute('data-source-line-end'))
}

function PreviewPane({ content, currentTheme, onContentChange, onVisualCommit, onVisualRestore, enabledPlugins = [], pluginConfigs = {}, onToast, themeRevision = 0, inertEmbeds = false }: PreviewPaneProps) {
  const { t } = useI18n()
  const isDark = useSettingsStore((s) => s.isDark)
  const spellCheck = useSettingsStore((s) => s.spellCheck)
  // 核心渲染器 + 插件就绪状态：变化时触发 markdown 重新渲染
  const pluginsReady = useEditorStore((s: any) => s._pluginsReady)

  // 当前文档所在目录：相对路径图片按它解析（云端文档解析到本地镜像里已下载的图片）。
  // 必须作为图片 effect 的依赖 —— 否则切换 tab 而未重渲染时，
  // 会拿上一个文档的目录去解析，图片指向错误位置。
  const docBaseDir = useEditorStore((s) => {
    const tab = s.tabs.find((t) => t.id === s.activeTabId)
    if (!tab?.filePath) return null
    const sep = Math.max(tab.filePath.lastIndexOf('\\'), tab.filePath.lastIndexOf('/'))
    return sep > 0 ? tab.filePath.substring(0, sep) : null
  })

  // CodeMirror 的文档行尾始终是 LF；预览的偏移计算必须用同一套字符串。
  const normalizedContent = normalizeLineEndings(content)
  // 防抖渲染：150ms 内不重复触发 markdown-it
  const [debouncedContent, setDebouncedContent] = useState(normalizedContent)
  const debounceTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const surfaceRef = useRef<HTMLDivElement>(null)
  const contentRef = useRef(normalizedContent)
  contentRef.current = normalizedContent
  const commitRef = useRef(onVisualCommit)
  commitRef.current = onVisualCommit
  // 可视化栏自己刚提交的内容：不回灌到 debouncedContent，避免重建正在编辑的 DOM。
  // forceVisualRenderRef 用于结构变化/撤销：同样来自可视化栏，但必须重建 DOM。
  const lastVisualContentRef = useRef<string | null>(null)
  const forceVisualRenderRef = useRef(false)
  // IME 合成期间不能重建 contentEditable：会把正在合成的文字连同候选框一起销毁。
  const composingRef = useRef(false)
  const deferredContentRef = useRef<string | null>(null)
  const controllerRef = useRef<VisualEditorHandle | null>(null)
  const undoRef = useRef(createVisualUndo())
  const activeBlockRef = useRef<{ start: number; end: number } | null>(null)
  interface PendingCaret {
    blockStart: number
    /** 块渲染文本里的字符偏移；合并操作要落在接缝处 */
    textOffset?: number
  }
  const pendingCaretRef = useRef<PendingCaret | null>(null)
  const restoreRef = useRef(onVisualRestore)
  restoreRef.current = onVisualRestore
  const undoActionRef = useRef<() => void>(() => {})
  const redoActionRef = useRef<() => void>(() => {})
  // 强制重建可视化 DOM（撤销/重做/结构变化）。key 变化会重挂载 contentEditable 节点，
  // 因为恢复后的 HTML 可能与 debouncedContent 相同，React 会跳过属性更新。
  const [renderEpoch, setRenderEpoch] = useState(0)

  // 代码块 / Mermaid 的「点击展开源码」：在渲染块原位置挂一个带语法高亮的
  // 轻量 CodeMirror；编辑时持续写回源码（保存/自动保存永远看到最新内容），
  // 失焦或 Ctrl+Enter 收起，Esc 取消。
  interface CodeSourceEditState {
    index: number
    lineIndex: number
    /** 打开时的原始源码：Esc 取消时用它回滚 */
    originalSource: string
    /** 打开前的撤销栈深度：取消时把本次会话压入的快照全部丢掉 */
    undoMark: number
  }
  interface CodeSourceSession {
    index: number
    range: PreviewBlockRange
    originalSource: string
    lastSource: string
    /** 引用 / 列表的结构前缀（如 `> `）；顶层代码块为空 */
    prefix: string
    changed: boolean
    undoMark: number
  }
  const [codeSourceEdit, setCodeSourceEdit] = useState<CodeSourceEditState | null>(null)
  const codeSourceSessionRef = useRef<CodeSourceSession | null>(null)
  const codeSourceOverlayRef = useRef<HTMLElement | null>(null)

  /** 可视化栏的提交统一入口：撤销快照、内容前进、是否重建 DOM 都在这里决定。 */
  const applyVisualChange = useCallback((
    change: VisualCommit,
    options: { pushUndo?: boolean; force?: boolean } = {},
  ) => {
    if (options.pushUndo !== false) {
      undoRef.current.push({
        content: contentRef.current,
        blockStart: change.blockStart,
        blockEnd: change.blockEnd,
        caretTextOffset: 0,
      })
    }
    const next = contentRef.current.slice(0, change.from) + change.insert + contentRef.current.slice(change.to)
    contentRef.current = next
    lastVisualContentRef.current = next
    if (options.force ?? change.structural) {
      forceVisualRenderRef.current = true
      if (change.caretBlock != null) {
        pendingCaretRef.current = {
          blockStart: change.caretBlock,
          textOffset: change.caretTextOffset ?? 0,
        }
      }
    }
    activeBlockRef.current = { start: change.blockStart, end: change.blockEnd }
    commitRef.current?.(change)
  }, [])

  /** 立即用最新源码重建可视化 DOM（展开编辑器收起后恢复渲染块）。 */
  const rerenderVisualNow = useCallback(() => {
    setDebouncedContent(contentRef.current)
    setRenderEpoch((epoch) => epoch + 1)
  }, [])

  useEffect(() => {
    const visual = normalizedContent === lastVisualContentRef.current
    lastVisualContentRef.current = null
    const force = forceVisualRenderRef.current
    forceVisualRenderRef.current = false
    if (visual && !force) return
    // 外部更新撞上 IME 合成：先记下，compositionend 后再重建。
    if (!visual && composingRef.current) {
      deferredContentRef.current = normalizedContent
      return
    }
    // 外部（源码栏）修改：可视化撤销栈失效，避免撤销时覆盖外部内容
    if (!visual) undoRef.current.clear()
    if (visual && force) {
      // 可视化栏自己的结构变化/撤销：立即重渲染，并重挂载 DOM
      setDebouncedContent(normalizedContent)
      setRenderEpoch((epoch) => epoch + 1)
      return
    }
    if (debounceTimer.current) clearTimeout(debounceTimer.current)
    debounceTimer.current = setTimeout(() => setDebouncedContent(normalizedContent), 150)
    return () => { if (debounceTimer.current) clearTimeout(debounceTimer.current) }
  }, [normalizedContent])
  // 首次立即渲染（不等防抖）
  const isFirstRender = useRef(true)
  if (isFirstRender.current) {
    isFirstRender.current = false
    if (debouncedContent !== normalizedContent) setDebouncedContent(normalizedContent)
  }
  // IME 合成状态（capture：任务 checkbox、代码语言输入框的合成也算在容器内）
  useEffect(() => {
    const root = containerRef.current
    if (!root) return
    const onStart = () => { composingRef.current = true }
    const onEnd = () => {
      composingRef.current = false
      const deferred = deferredContentRef.current
      if (deferred == null) return
      deferredContentRef.current = null
      undoRef.current.clear()
      setDebouncedContent(deferred)
      setRenderEpoch((epoch) => epoch + 1)
    }
    root.addEventListener('compositionstart', onStart, true)
    root.addEventListener('compositionend', onEnd, true)
    return () => {
      root.removeEventListener('compositionstart', onStart, true)
      root.removeEventListener('compositionend', onEnd, true)
    }
  }, [])

  // 所有插件只注入一次：旧实现每个插件 push 一个同样的“全部插件”扩展，
  // N 个插件会把扩展重复注入 N 次。
  const pluginExtenders = useMemo(() => {
    const ids = getMarkdownPluginIds(enabledPlugins)
    if (ids.length === 0) return []
    return [(md: any) => extendMarkdownIt(md, ids, pluginConfigs || {})]
  }, [enabledPlugins, pluginConfigs])
  // 核心渲染器（数学公式）未就绪时跳过渲染，避免把公式先渲染成源码。
  const renderedHtml = useMemo(() => {
    if (!pluginsReady) return ''
    // Markdown 允许原始 HTML；插 DOM 前统一清洗，避免 iframe/on* 执行脚本。
    const safe = sanitizeUserHtml(renderMarkdown(debouncedContent, pluginExtenders))
    // 隐藏导出预览不加载真实播放器（见 inertEmbeds 注释），导出时还原 src。
    return inertEmbeds ? defuseIframesHtml(safe) : safe
  }, [debouncedContent, pluginExtenders, pluginsReady, inertEmbeds])
  const containerRef = useRef<HTMLDivElement>(null)

  const currentSnapshot = (): VisualSnapshot => ({
    content: contentRef.current,
    blockStart: activeBlockRef.current?.start ?? 1,
    blockEnd: activeBlockRef.current?.end ?? 2,
    caretTextOffset: 0,
  })

  const applyRestore = (snapshot: VisualSnapshot): void => {
    contentRef.current = snapshot.content
    lastVisualContentRef.current = snapshot.content
    forceVisualRenderRef.current = true
    pendingCaretRef.current = {
      blockStart: snapshot.blockStart,
      textOffset: snapshot.caretTextOffset,
    }
    restoreRef.current?.(snapshot.content, snapshot.blockStart)
  }

  undoActionRef.current = () => {
    const prev = undoRef.current.undo(currentSnapshot())
    if (prev) applyRestore(prev)
  }
  redoActionRef.current = () => {
    const next = undoRef.current.redo(currentSnapshot())
    if (next) applyRestore(next)
  }

  // contentEditable 控制器：挂在稳定外层容器上，预览 HTML 重建后仍然有效。
  useEffect(() => {
    const root = containerRef.current
    if (!root || !onVisualCommit) return
    const controller = createVisualEditor({
      root,
      getContent: () => contentRef.current,
      commit: (change) => applyVisualChange(change),
      onUndo: () => undoActionRef.current(),
      onRedo: () => redoActionRef.current(),
    })
    controller.attach()
    controllerRef.current = controller
    return () => {
      controller.destroy()
      controllerRef.current = null
    }
  }, [onVisualCommit, applyVisualChange])

  // 点击渲染后的代码块 / Mermaid：在原位置展开 ``` 源码编辑（恢复旧实时视图的行为）。
  // 代码块内部的语言标签、复制按钮、行内输入框不触发展开。
  useEffect(() => {
    const container = containerRef.current
    if (!container || !onVisualCommit) return
    const handleCodeClick = (e: MouseEvent) => {
      if (e.button !== 0) return
      const target = e.target as Element | null
      if (!target?.closest) return
      if (target.closest('.code-block-actions, .code-block-lang, .code-block-lang-input, .visual-code-source, a, input, textarea, button')) return
      const block = target.closest<HTMLElement>('pre, .mermaid')
      const surface = surfaceRef.current
      if (!block || !surface || !surface.contains(block)) return
      const range = sourceEditRange(block)
      if (!range) return
      const view = codeSourceAt(contentRef.current, range)
      if (!view) return
      const blocks = Array.from(surface.querySelectorAll<HTMLElement>('pre, .mermaid'))
        .filter((el) => sourceEditRange(el))
      const index = blocks.indexOf(block)
      if (index < 0) return
      let lineIndex = -1
      if (block.tagName === 'PRE') {
        const line = target.closest('.code-line')
        if (line) lineIndex = Array.from(block.querySelectorAll('.code-line')).indexOf(line)
      }
      e.preventDefault()
      setCodeSourceEdit({
        index,
        lineIndex,
        originalSource: view.source,
        undoMark: undoRef.current.length,
      })
    }
    container.addEventListener('click', handleCodeClick)
    return () => container.removeEventListener('click', handleCodeClick)
  }, [onVisualCommit])

  // 展开编辑器本体：textarea 直接显示原始 fence 文本，输入即时写回源码。
  // 挂在 surface 内部、渲染块之后；块本身用类隐藏（导出 sanitizer 会移除这个类）。
  useEffect(() => {
    const surface = surfaceRef.current
    if (!surface || !codeSourceEdit || !onVisualCommit) return
    const blocks = Array.from(surface.querySelectorAll<HTMLElement>('pre, .mermaid'))
      .filter((el) => sourceEditRange(el))
    const block = blocks[codeSourceEdit.index]
    if (!block) return
    const range = sourceEditRange(block)
    if (!range) return
    const view = codeSourceAt(contentRef.current, range)
    if (!view) return

    // 顶层代码块保留原始源码；引用 / 列表里的代码块剥掉每行的结构前缀，
    // 展开后看起来与顶层代码块一致，写回时统一加回。
    const nested = !parseBlockRange(
      block.getAttribute('data-md-start'),
      block.getAttribute('data-md-end'),
    )
    const split = nested ? splitCodeSourcePrefix(view.source) : { prefix: '', body: view.source }

    const session: CodeSourceSession = {
      index: codeSourceEdit.index,
      range,
      originalSource: codeSourceEdit.originalSource,
      lastSource: view.source,
      prefix: split.prefix,
      changed: false,
      undoMark: codeSourceEdit.undoMark,
    }
    codeSourceSessionRef.current = session
    block.classList.add('visual-code-source-hidden')

    const wrap = document.createElement('div')
    wrap.className = 'visual-code-source'
    wrap.setAttribute('data-visual-code-source', '')
    wrap.setAttribute('contenteditable', 'false')
    block.after(wrap)
    codeSourceOverlayRef.current = wrap

    let closed = false
    const close = (reason: 'blur' | 'commit' | 'cancel') => {
      if (closed) return
      closed = true
      const current = codeSourceSessionRef.current
      if (current && reason === 'cancel' && current.changed) {
        // 输入已经即时写进源码了：取消 = 把这段范围恢复成打开时的原文
        const offsets = blockLineOffsets(contentRef.current, current.range)
        if (offsets) {
          applyVisualChange({
            from: offsets.from,
            to: offsets.to,
            insert: current.originalSource,
            blockStart: current.range.start,
            blockEnd: current.range.end,
            structural: false,
          }, { pushUndo: false, force: false })
        }
        undoRef.current.truncate(current.undoMark)
      }
      if (current && reason !== 'blur') {
        pendingCaretRef.current = { blockStart: current.range.start, textOffset: 0 }
      }
      codeSourceSessionRef.current = null
      setCodeSourceEdit(null)
      if (current?.changed) {
        rerenderVisualNow()
      } else {
        // 没有输入过：直接收起，不必重建整个预览
        block.classList.remove('visual-code-source-hidden')
        wrap.remove()
        if (codeSourceOverlayRef.current === wrap) codeSourceOverlayRef.current = null
      }
    }

    const onDocChanged = (value: string) => {
      const current = codeSourceSessionRef.current
      if (!current || closed) return
      const raw = applyCodeSourcePrefix(value, current.prefix)
      if (raw === current.lastSource) return
      const plan = planCodeSourceEdit(contentRef.current, current.range, raw)
      if (!plan) return
      applyVisualChange({
        from: plan.from,
        to: plan.to,
        insert: plan.insert,
        blockStart: plan.blockStart,
        blockEnd: plan.blockEnd,
        structural: false,
      }, { pushUndo: !current.changed, force: false })
      current.range = plan.nextRange
      current.lastSource = raw
      current.changed = true
    }

    const editor = createCodeSourceEditor({
      parent: wrap,
      doc: split.body,
      lineIndex: codeSourceEdit.lineIndex,
      onDocChanged,
      onClose: close,
    })

    return () => {
      editor.destroy()
      wrap.remove()
      block.classList.remove('visual-code-source-hidden')
      if (codeSourceOverlayRef.current === wrap) codeSourceOverlayRef.current = null
      if (codeSourceSessionRef.current === session) codeSourceSessionRef.current = null
    }
  }, [codeSourceEdit, renderedHtml, renderEpoch, onVisualCommit, applyVisualChange, rerenderVisualNow])

  // 核心后处理始终执行（公式 / Mermaid）；主题或明暗变化时重渲染 Mermaid。
  useEffect(() => {
    const container = containerRef.current
    if (!container || !pluginsReady) return
    postRenderCore(container).catch(() => {})
    if (enabledPlugins.length > 0) {
      pluginPostRender(container, enabledPlugins, pluginConfigs || {}).catch(() => {})
    }
  }, [renderedHtml, renderEpoch, currentTheme, isDark, themeRevision, enabledPlugins, pluginConfigs, pluginsReady])

  // 任务项的 <label> 默认会把点击转发给 checkbox：正文无法编辑，点一下还会改勾选状态。
  // 可视化栏里拦截 label 的默认行为，手动把光标放进任务文本。
  useEffect(() => {
    const container = containerRef.current
    if (!container || !onVisualCommit) return
    const handleTaskLabel = (e: MouseEvent) => {
      const surface = surfaceRef.current
      const target = e.target as Element | null
      if (!surface || !target?.closest) return
      if ((target as HTMLInputElement).type === 'checkbox') return
      if (target.closest('a, input, textarea')) return
      const label = target.closest('.task-list-item > label')
      if (!label || !surface.contains(label)) return
      e.preventDefault()
      if (e.detail > 1) return
      surface.focus()
      const doc = document as Document & {
        caretRangeFromPoint?: (x: number, y: number) => Range | null
        caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null
      }
      let range = doc.caretRangeFromPoint?.(e.clientX, e.clientY) ?? null
      if (!range && doc.caretPositionFromPoint) {
        const pos = doc.caretPositionFromPoint(e.clientX, e.clientY)
        if (pos) {
          range = document.createRange()
          range.setStart(pos.offsetNode, pos.offset)
          range.collapse(true)
        }
      }
      if (!range || !surface.contains(range.startContainer)) {
        range = document.createRange()
        range.selectNodeContents(label)
        range.collapse(false)
      }
      const sel = window.getSelection()
      sel?.removeAllRanges()
      sel?.addRange(range)
    }
    container.addEventListener('click', handleTaskLabel, true)
    return () => container.removeEventListener('click', handleTaskLabel, true)
  }, [onVisualCommit])

  // 监听任务列表 checkbox 点击，同步回源码
  useEffect(() => {
    const container = containerRef.current
    if (!container || !onContentChange) return

    const handleClick = (e: Event) => {
      const target = e.target as HTMLInputElement
      if (target.type !== 'checkbox' || !target.closest('.task-list-item')) return

      const li = target.closest('li')
      if (!li) return
      const isChecked = target.checked

      // 首选 data-source-line：渲染器已经把源码行号写在 <li> 上。
      // 不再用 textContent 全等匹配 —— 行内公式经 KaTeX 渲染后文本已经变了，
      // 行内标签/HTML、重复文案、嵌套任务都会匹配失败或串行。
      const hinted = Number(li.getAttribute('data-source-line'))
      let next = hinted > 0 ? toggleTaskAtLine(normalizedContent, hinted, isChecked) : null
      if (next == null) {
        // 兜底：按任务项在预览中的顺序号，对应源码里的第 N 个任务行
        const items = Array.from(container.querySelectorAll('li.task-list-item'))
        const index = items.indexOf(li)
        if (index >= 0) {
          const taskLines = normalizedContent.split('\n')
            .map((line, i) => (isTaskLine(line) ? i + 1 : 0))
            .filter((n) => n > 0)
          if (taskLines[index]) next = toggleTaskAtLine(normalizedContent, taskLines[index], isChecked)
        }
      }
      if (next != null && next !== normalizedContent) onContentChange(next)
    }

    container.addEventListener('click', handleClick)
    return () => container.removeEventListener('click', handleClick)
  }, [normalizedContent, onContentChange])

  // 拦截预览中的超链接点击：强制用系统默认浏览器打开，
  // 避免点击后应用内导航变成"无头浏览器"、用户不知道怎么返回。
  useEffect(() => {
    const container = containerRef.current
    if (!container) return
    const handleLinkClick = (e: MouseEvent) => {
      const anchor = (e.target as HTMLElement).closest('a')
      if (!anchor) return
      const href = anchor.getAttribute('href')
      if (!href || href.startsWith('#')) return
      e.preventDefault()
      e.stopPropagation()
      // 解析相对路径为绝对路径
      let url = href
      if (!href.startsWith('http://') && !href.startsWith('https://') && !href.startsWith('file://') && !href.startsWith('mailto:')) {
        const currentFilePath = useEditorStore.getState().currentFilePath()
        if (currentFilePath) {
          // 获取当前文件所在目录
          const lastSep = Math.max(currentFilePath.lastIndexOf('\\'), currentFilePath.lastIndexOf('/'))
          if (lastSep > 0) {
            const dir = currentFilePath.substring(0, lastSep)
            // 处理 ./ 和 ../ 相对路径
            if (href.startsWith('./')) {
              url = dir + '\\' + href.substring(2).replace(/\//g, '\\')
            } else if (href.startsWith('../')) {
              // 逐级向上查找
              const parts = href.split('/')
              let resolvedDir = dir
              for (const part of parts) {
                if (part === '..') {
                  const parentSep = Math.max(resolvedDir.lastIndexOf('\\'), resolvedDir.lastIndexOf('/'))
                  if (parentSep > 0) resolvedDir = resolvedDir.substring(0, parentSep)
                } else if (part !== '.') {
                  resolvedDir = resolvedDir + '\\' + part
                }
              }
              url = resolvedDir
            } else {
              // 直接相对路径（如 docs/readme.md）
              url = dir + '\\' + href.replace(/\//g, '\\')
            }
          }
        }
      }
      invokeTauri('open_url', { url })
    }
    container.addEventListener('click', handleLinkClick)
    return () => container.removeEventListener('click', handleLinkClick)
  }, [])

  // 解析本地图片路径为 data URL（Tauri 环境下）；任何加载失败都回退成 alt 文本
  useEffect(() => {
    const container = containerRef.current
    if (!container) return

    const tauri = (window as any).__TAURI_INTERNALS__
    const canInvoke = !!tauri && typeof tauri.invoke === 'function'

    // 段落里只有图片（没有文字）时按块级排版；css 的 :only-child 不数文本节点，
    // 所以这里显式打标，避免把「文字 + 行内图 + 文字」也当成独占一行。
    container.querySelectorAll('p').forEach((p) => {
      if (!p.querySelector('img')) return
      if ((p.textContent || '').trim()) p.classList.remove('img-para')
      else p.classList.add('img-para')
    })

    const imgs = container.querySelectorAll('img')
    imgs.forEach((img) => {
      const src = img.getAttribute('src') || ''

      const bindFallback = () => {
        if (img.dataset.brokenBound) return
        img.dataset.brokenBound = '1'
        img.addEventListener('error', () => replaceBrokenImage(img), { once: true })
        // 绑定之前就已经失败（缓存命中的破图）也补一次
        if (img.complete && img.naturalWidth === 0) replaceBrokenImage(img)
      }

      const isLocal = !!src && !src.startsWith('http') && !src.startsWith('data:') &&
        !src.startsWith('asset://') && !src.startsWith('blob:')

      if (!canInvoke || !isLocal) {
        bindFallback()
        return
      }

      resolveLocalImageSrc(src, docBaseDir).then((path) => {
        if (!path) { replaceBrokenImage(img); return }
        return tauri.invoke('read_image_base64', { path })
          .then((dataUrl: string) => {
            img.setAttribute('src', dataUrl)
            bindFallback()
          })
      }).catch(() => replaceBrokenImage(img))
    })
  }, [renderedHtml, docBaseDir])

  // 代码块增强：右上角悬浮「换行 / 复制」，右下角可点击编辑的语言标签（Typora 风格）
  useEffect(() => {
    const container = containerRef.current
    if (!container) return

    const codeBlocks = container.querySelectorAll('pre.hljs')
    codeBlocks.forEach((pre) => {
      // 避免重复处理
      if (pre.querySelector('.code-block-actions')) return

      const code = pre.querySelector('code')
      const lang = pre.getAttribute('data-lang') || ''
      // fence 令牌注入的源码行号（1 基），用于把语言修改写回源文档
      const sourceLine = Number(pre.getAttribute('data-source-line') || '0')
      const codeText = code?.textContent || ''
      // 先拆成逻辑行并写行号；行号显隐由根类控制，无需重新渲染
      if (code) code.innerHTML = withCodeLineNumbers(code.innerHTML)

      // 右上角操作区：悬浮显示，不占文档布局
      const actions = document.createElement('div')
      actions.className = 'code-block-actions'
      actions.innerHTML = `
        <button class="code-block-wrap-btn" title="${t('live.toggleWrap')}">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <path d="M3 6h18M3 12h12M3 18h6"/>
          </svg>
        </button>
        <button class="code-block-lines-btn" title="${t('live.toggleLineNumbers')}">${LINE_NUMBERS_ICON}</button>
        <button class="code-block-copy-btn" title="${t('live.copyCode')}">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <rect x="9" y="9" width="13" height="13" rx="2" ry="2"/>
            <path d="M5 15H4a2 2 0 01-2-2V4a2 2 0 012-2h9a2 2 0 012 2v1"/>
          </svg>
        </button>
      `
      pre.appendChild(actions)

      // 复制按钮功能
      const copyBtn = actions.querySelector('.code-block-copy-btn')
      copyBtn?.addEventListener('click', async () => {
        try {
          await navigator.clipboard.writeText(codeText)
          onToast?.(t('editor.copied'))
          copyBtn.innerHTML = `
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <polyline points="20 6 9 17 4 12"/>
            </svg>
          `
          setTimeout(() => {
            copyBtn.innerHTML = `
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                <rect x="9" y="9" width="13" height="13" rx="2" ry="2"/>
                <path d="M5 15H4a2 2 0 01-2-2V4a2 2 0 012-2h9a2 2 0 012 2v1"/>
              </svg>
            `
          }, 1500)
        } catch (err) {
          console.error('复制失败:', err)
        }
      })

      // 换行控制按钮：持久化到全局设置，预览 / 实时 / 下次启动都沿用同一次选择
      const wrapBtn = actions.querySelector('.code-block-wrap-btn')
      wrapBtn?.addEventListener('click', () => {
        const next = !useSettingsStore.getState().codeBlockWrap
        useSettingsStore.getState().setField('codeBlockWrap', next)
      })

      // 行号控制按钮：同样持久化，显隐由根类控制（DOM 已预生成行号）
      const linesBtn = actions.querySelector('.code-block-lines-btn')
      linesBtn?.addEventListener('click', () => {
        const next = !useSettingsStore.getState().codeBlockLineNumbers
        useSettingsStore.getState().setField('codeBlockLineNumbers', next)
      })

      // 右下角语言标签：悬停显现，点击进入行内编辑
      const langLabel = document.createElement('div')
      langLabel.className = 'code-block-lang'
      const langText = lang && lang !== 'auto' ? lang : ''
      // 未标注语言的 fence 走 hljs 自动检测，标签显示 auto
      langLabel.textContent = langText || 'auto'
      if (!langText) langLabel.setAttribute('data-auto', '')
      pre.appendChild(langLabel)

      langLabel.addEventListener('click', () => {
        if (langLabel.querySelector('input')) return
        langLabel.classList.add('editing')
        const input = document.createElement('input')
        input.className = 'code-block-lang-input'
        input.value = langText
        input.setAttribute('spellcheck', 'false')
        langLabel.textContent = ''
        langLabel.appendChild(input)
        input.focus()
        input.select()

        let done = false
        // save=false 为 Esc 取消；提交走 onContentChange，渲染器随后重建整个 pre
        const finish = (save: boolean) => {
          if (done) return
          done = true
          langLabel.classList.remove('editing')
          langLabel.textContent = langText || 'auto'
          if (!langText) langLabel.setAttribute('data-auto', '')
          if (!save || !sourceLine) return
          // 闭包捕获的 content/sourceLine 可能已过期：改语言前始终读当前源码
          const current = contentRef.current
          const next = setFenceLanguage(current, sourceLine, input.value.trim(), codeText)
          if (next != null && next !== current) onContentChange?.(next)
        }
        input.addEventListener('keydown', (e) => {
          if (e.key === 'Enter') finish(true)
          else if (e.key === 'Escape') finish(false)
        })
        input.addEventListener('blur', () => finish(true))
      })
    })
  }, [renderedHtml, normalizedContent, onContentChange])

  // 标记全空表格：部分主题会把 max-content / auto 的空表格缩成几个字的宽度，
  // 实时模式却是满宽。标在 DOM 上比 CSS :has 更兼容旧 WebKit（同时会带进 HTML/PDF 导出）。
  useEffect(() => {
    const container = containerRef.current
    if (!container) return
    container.querySelectorAll<HTMLTableElement>('table').forEach((table) => {
      const hasContent = Array.from(table.querySelectorAll('th, td'))
        .some((cell) => (cell.innerHTML || '').trim() !== '')
      table.classList.toggle('markdown-empty-table', !hasContent)
    })
  }, [renderedHtml])

  // ===== 脚注引用悬浮预览：hover 上标 → 浮窗显示文末定义（免跳转）；点击仍走锚点跳转 =====
  // 取材：直接克隆文末定义 <li>（预览 DOM 里必然存在），去掉返回链与 id 后注入浮窗。
  const [fnPreview, setFnPreview] = useState<null | { x: number; y: number; html: string; placeAbove: boolean }>(null)
  const fnHideTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => {
    const container = containerRef.current
    if (!container) return
    const show = (a: HTMLAnchorElement) => {
      const hash = a.getAttribute('href') || ''
      if (!hash.startsWith('#fn')) return
      const li = container.querySelector<HTMLElement>(hash)
      if (!li) return
      const clone = li.cloneNode(true) as HTMLElement
      clone.querySelector('.footnote-backref')?.remove()  // 返回链在浮窗里无意义
      clone.removeAttribute('id')                          // 防锚点 id 重复
      const r = a.getBoundingClientRect()
      const placeAbove = r.bottom + 170 > window.innerHeight && r.top > 170
      const x = Math.max(8, Math.min(r.left, window.innerWidth - 396))
      setFnPreview({ x, y: placeAbove ? r.top - 6 : r.bottom + 6, html: clone.innerHTML, placeAbove })
    }
    const onOver = (e: MouseEvent) => {
      const a = (e.target as HTMLElement).closest?.('.footnote-ref a') as HTMLAnchorElement | null
      if (!a) return  // 非脚注目标：不取消宽限定时器（否则移开后 mouseover 会把收起定时清掉，浮窗永不关）
      if (fnHideTimer.current) { clearTimeout(fnHideTimer.current); fnHideTimer.current = null }
      show(a)
    }
    const onOut = (e: MouseEvent) => {
      const a = (e.target as HTMLElement).closest?.('.footnote-ref a')
      const to = e.relatedTarget as HTMLElement | null
      if (!a || (to && a.contains(to))) return
      // 移入浮窗由浮窗自身 onMouseEnter 取消宽限；移开即收
      fnHideTimer.current = setTimeout(() => setFnPreview(null), 120)
    }
    container.addEventListener('mouseover', onOver)
    container.addEventListener('mouseout', onOut)
    // 滚动 / 内容重渲染时浮窗位置即刻过期：直接收
    const onScroll = () => setFnPreview(null)
    window.addEventListener('scroll', onScroll, true)
    return () => {
      container.removeEventListener('mouseover', onOver)
      container.removeEventListener('mouseout', onOut)
      window.removeEventListener('scroll', onScroll, true)
    }
  }, [])
  useEffect(() => { setFnPreview(null) }, [renderedHtml])

  // 预览里的交互 chrome / 复杂节点不参与正文编辑：
  // 代码块、表格、目录、脚注区、公式、Mermaid、图片、checkbox 全部标为不可编辑。
  useEffect(() => {
    const surface = surfaceRef.current
    if (!surface) return
    surface
      .querySelectorAll(
        '.mermaid, .markdown-toc, .footnotes, .katex, .katex-block, .katex-display, [data-md-source], img, svg, input, .footnote-ref, .code-block-actions, .code-block-lang, .code-line-number, pre, .visual-code-source',
      )
      .forEach((el) => el.setAttribute('contenteditable', 'false'))
    // 顶层没有 data-md-start 的节点（原始 HTML 块、插件节点等）暂不支持可视化编辑：
    // 允许输入只会让内容被下一次渲染静默丢弃，直接标成不可编辑。
    Array.from(surface.children).forEach((el) => {
      if (!el.hasAttribute('data-md-start')) el.setAttribute('contenteditable', 'false')
    })

    // 空文档：预览没有任何可点击的块。补一个可聚焦的空段落（CSS 画一个「＋」提示），
    // 用户点进去输入后，控制器会把第一行写回源码。
    if (contentRef.current.trim() === '' && !surface.querySelector('[data-md-start]')) {
      const empty = document.createElement('p')
      empty.className = 'visual-empty-placeholder'
      empty.setAttribute('data-md-start', '1')
      empty.setAttribute('data-md-end', '2')
      surface.appendChild(empty)
    }
  }, [renderedHtml, renderEpoch, currentTheme, isDark, themeRevision, enabledPlugins, pluginConfigs, pluginsReady])

  // 行内代码：光标进入时显示反引号（旧实时视图的显形方式）；只加类，不动 DOM 文本。
  useEffect(() => {
    const surface = surfaceRef.current
    if (!surface || !onVisualCommit) return
    const clear = () => surface
      .querySelectorAll<HTMLElement>('code.visual-inline-code-active')
      .forEach((el) => el.classList.remove('visual-inline-code-active'))
    const onSelectionChange = () => {
      const sel = window.getSelection()
      const anchor = sel?.anchorNode ?? null
      const el = anchor
        ? anchor.nodeType === 1 ? anchor as Element : anchor.parentElement
        : null
      const code = el?.closest('code') ?? null
      const active = code && surface.contains(code) && !code.closest('pre') ? code : null
      surface.querySelectorAll<HTMLElement>('code.visual-inline-code-active').forEach((node) => {
        if (node !== active) node.classList.remove('visual-inline-code-active')
      })
      if (active) active.classList.add('visual-inline-code-active')
    }
    document.addEventListener('selectionchange', onSelectionChange)
    return () => {
      document.removeEventListener('selectionchange', onSelectionChange)
      clear()
    }
  }, [onVisualCommit, renderedHtml, renderEpoch])

  // 撤销/重做或结构编辑重建 DOM 后，把光标放回快照里的块（可带文本偏移）
  useEffect(() => {
    const pending = pendingCaretRef.current
    if (!pending) return
    pendingCaretRef.current = null
    const surface = surfaceRef.current
    if (!surface) return
    const block = surface.querySelector<HTMLElement>(`[data-md-start="${pending.blockStart}"]`)
    if (!block) return
    surface.focus()
    const range = document.createRange()
    let remaining = pending.textOffset ?? 0
    let placed = false
    if (remaining > 0) {
      const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT)
      let node: Node | null
      while ((node = walker.nextNode())) {
        const len = node.nodeValue?.length ?? 0
        if (remaining <= len) {
          range.setStart(node, remaining)
          range.collapse(true)
          placed = true
          break
        }
        remaining -= len
      }
    }
    if (!placed) {
      range.selectNodeContents(block)
      range.collapse((pending.textOffset ?? 0) > 0 ? false : true)
    }
    const sel = window.getSelection()
    sel?.removeAllRanges()
    sel?.addRange(range)
  }, [renderedHtml, renderEpoch])

  return (
    <div className="min-h-full bg-[var(--editor-bg)]" ref={containerRef}>
      <div
        key={renderEpoch}
        ref={surfaceRef}
        className={`editor-content prose prose-lg max-w-none theme-${currentTheme}`}
        contentEditable={!!onVisualCommit}
        suppressContentEditableWarning
        spellCheck={spellCheck}
        data-visual-surface={onVisualCommit ? '' : undefined}
        // maxWidth 用内联样式是**有意为之**：各主题文件里都有
        // `.editor-content.theme-x { max-width: 800px }`（特异性 0,2,0），
        // 会盖掉 globals.css 里同名的低特异性规则；内联样式优先级更高且无需 !important，
        // 所以用户拖拽出来的宽度才能压过主题自带的固定值。
        style={{ fontFamily: 'var(--font-preview)', fontSize: 'var(--preview-font-size, var(--font-size-base))', lineHeight: 'var(--preview-line-height, var(--line-height))', maxWidth: 'var(--content-max-width, 900px)' }}
        dangerouslySetInnerHTML={{ __html: renderedHtml }}
      />
      {fnPreview && (
        <div
          className={`fn-preview-popover ${fnPreview.placeAbove ? 'place-above' : ''}`}
          style={{ left: fnPreview.x, top: fnPreview.y }}
          onMouseEnter={() => { if (fnHideTimer.current) { clearTimeout(fnHideTimer.current); fnHideTimer.current = null } }}
          onMouseLeave={() => setFnPreview(null)}
          dangerouslySetInnerHTML={{ __html: fnPreview.html }}
        />
      )}
    </div>
  )
}

/**
 * 图片加载失败时用 alt 文本替换 <img>。
 * 预览里直接显示浏览器破图标会撑高行距、还会在表格里把列宽顶开；
 * 用 inline span（`.img-broken`）保持与原图片相同的位置感。
 */
function replaceBrokenImage(img: HTMLImageElement): void {
  if (!img.isConnected) return
  const alt = (img.getAttribute('alt') || '').trim()
  const span = document.createElement('span')
  span.className = 'img-broken'
  span.textContent = alt || `[${translate(getCurrentLang(), 'live.imageLoadFailed')}]`
  span.title = img.getAttribute('src') || ''
  // 保留原始 Markdown：后续编辑所在段落时不会把图片引用丢掉
  const source = img.getAttribute('data-md-source')
  if (source) span.setAttribute('data-md-source', source)
  img.replaceWith(span)
}

export default PreviewPane
