import { useState, useEffect, useRef, useCallback, forwardRef, useImperativeHandle } from 'react'
import { EditorView, keymap, lineNumbers, drawSelection, highlightActiveLine } from '@codemirror/view'
import { EditorState, Compartment, Extension, Transaction, Prec } from '@codemirror/state'
import { markdown, markdownLanguage, insertNewlineContinueMarkup } from '@codemirror/lang-markdown'
import { defaultHighlightStyle, syntaxHighlighting, indentOnInput, bracketMatching, codeFolding, foldKeymap } from '@codemirror/language'
import { defaultKeymap, history, historyKeymap, indentWithTab, undo, redo } from '@codemirror/commands'
import { search, searchKeymap, highlightSelectionMatches, closeSearchPanel } from '@codemirror/search'
import { autocompletion, completionKeymap } from '@codemirror/autocomplete'
import { Search, X, Replace as ReplaceIcon, ChevronUp, ChevronDown } from 'lucide-react'
import { languages } from '@codemirror/language-data'
import { useSettingsStore } from '../stores/settingsStore'
import { useEditorStore } from '../stores/editorStore'
import { type EditorLayout } from '../lib/editorLayout'
import { findOutlineByLine, computeOutlineItems } from '../lib/headingId'
import { numberOrderedLines } from '../lib/listFormat'
import { findMarkerNbspOffsets } from '../lib/markdownMarkerNbsp'
import { toggleTaskAtLine, taskEnterAction } from '../lib/taskList'
import { completeTaskContinuation } from '../lib/taskListEnter'
import { decideClipboardPaste, imageMarkdownRef, LOCAL_IMAGE_PREFIX, materializePastedImages, planPasteInsert } from '../lib/clipboardMarkdown'
import { collectClipboardImages, imageAltFromFile, readFileAsBase64 } from '../lib/clipboardImages'
import {
  importImageFile,
  isImageTooLargeError,
  PASTED_IMAGE_MAX_BYTES,
  savePastedImage,
} from '../lib/docAssets'
import { planHorizontalRule } from '../lib/horizontalRule'
import { frontMatterField, frontMatterLines } from '../lib/cm-frontmatter'
import { headingFoldExtension } from '../lib/cm-heading-fold'
import { slashMenuExtension, slashMenuState, showSlashMenu, hideSlashMenu, slashMenuAction } from '../lib/cm-slash-menu'
import { COLUMN_REGION_SNIPPET, COLUMN_REGION_CURSOR } from '../lib/slides'
import { selectionToolbarExtension, type SelectionToolbarInfo } from '../lib/cm-selection-toolbar'
import type { VisualCommit } from '../lib/visualEditorController'
import SlashMenu from './SlashMenu'
import SelectionToolbar from './SelectionToolbar'
import PreviewPane from './PreviewPane'
import ContentWidthHandles from './ContentWidthHandles'
import { getCurrentLang, translate, useI18n } from '../i18n'

// const markdownHighlight = HighlightStyle.define([
//   // 标题
//   { tag: tags.heading1, fontSize: '1.8em', fontWeight: 'bold', color: 'var(--editor-accent)' },
//   { tag: tags.heading2, fontSize: '1.5em', fontWeight: 'bold', color: 'var(--editor-accent)' },
//   { tag: tags.heading3, fontSize: '1.3em', fontWeight: 'bold', color: 'var(--editor-accent)' },
//   { tag: tags.heading4, fontWeight: 'bold', color: 'var(--editor-accent)' },
//   { tag: tags.heading5, fontWeight: 'bold', color: 'var(--editor-accent)' },
//   { tag: tags.heading6, fontWeight: 'bold', color: 'var(--editor-accent)' },
//   // 行内格式
//   { tag: tags.emphasis, fontStyle: 'italic' },
//   { tag: tags.strong, fontWeight: 'bold' },
//   { tag: tags.strikethrough, textDecoration: 'line-through' },
//   { tag: tags.monospace, fontFamily: 'var(--font-mono)', fontSize: '0.9em', background: 'var(--editor-surface)', padding: '2px 4px', borderRadius: '3px' },
//   // 链接与引用
//   { tag: tags.link, color: 'var(--editor-accent)', textDecoration: 'underline' },
//   { tag: tags.url, color: 'var(--editor-accent)', textDecoration: 'underline' },
//   { tag: tags.quote, color: 'var(--editor-text)', fontStyle: 'italic' },
//   // 结构
//   { tag: tags.contentSeparator, color: 'var(--editor-border)', fontWeight: 'bold' },
//   { tag: tags.list, color: 'var(--editor-text)' },
//   // 代码与关键字
//   { tag: tags.keyword, color: 'var(--editor-accent)' },
//   { tag: tags.atom, color: 'var(--editor-accent)' },
//   { tag: tags.bool, color: 'var(--editor-accent)' },
//   { tag: tags.null, color: 'var(--editor-accent)' },
//   { tag: tags.string, color: 'var(--editor-accent)' },
//   { tag: tags.special(tags.string), color: 'var(--editor-accent)' },
//   { tag: tags.number, color: 'var(--editor-accent)' },
//   { tag: tags.regexp, color: 'var(--editor-accent)' },
//   { tag: tags.escape, color: 'var(--editor-accent)' },
//   { tag: tags.variableName, color: 'var(--editor-text)' },
//   { tag: tags.definition(tags.variableName), color: 'var(--editor-accent)' },
//   { tag: tags.function(tags.variableName), color: 'var(--editor-accent)' },
//   { tag: tags.special(tags.variableName), color: 'var(--editor-accent)' },
//   // 注释
//   { tag: tags.comment, color: 'var(--editor-border)', fontStyle: 'italic' },
//   { tag: tags.lineComment, color: 'var(--editor-border)', fontStyle: 'italic' },
//   { tag: tags.blockComment, color: 'var(--editor-border)', fontStyle: 'italic' },
//   // HTML / 标签
//   { tag: tags.tagName, color: 'var(--editor-accent)' },
//   { tag: tags.attributeName, color: 'var(--editor-accent)' },
//   { tag: tags.attributeValue, color: 'var(--editor-accent)' },
//   // 类型与属性
//   { tag: tags.typeName, color: 'var(--editor-accent)' },
//   { tag: tags.className, color: 'var(--editor-accent)' },
//   { tag: tags.propertyName, color: 'var(--editor-accent)' },
//   { tag: tags.labelName, color: 'var(--editor-accent)' },
//   { tag: tags.namespace, color: 'var(--editor-accent)' },
//   { tag: tags.macroName, color: 'var(--editor-accent)' },
//   // 其他
//   { tag: tags.meta, color: 'var(--editor-accent)' },
//   { tag: tags.processingInstruction, color: 'var(--editor-accent)' },
//   { tag: tags.operator, color: 'var(--editor-text)' },
//   { tag: tags.punctuation, color: 'var(--editor-text)' },
//   { tag: tags.separator, color: 'var(--editor-text)' },
//   { tag: tags.content, color: 'var(--editor-text)' },
//   { tag: tags.self, color: 'var(--editor-accent)' },
//   { tag: tags.special(tags.brace), color: 'var(--editor-text)' },
//   { tag: tags.invalid, color: '#ff0000' },
// ])

/** 脚注插入（学术引用流）：正文光标/选区末尾插 `[^n]`（选中文本保留），文末确保 `[^n]: ` 定义行，
 *  光标落到定义行尾 —— 点击后直接开始写文献条目。n 取现有 [^n] 最大编号 +1。
 *  间隔：文末已是定义行 → 单换行（脚注区成块，条目间不空行）；否则空一行与正文分隔。
 *  边界：光标落在文档末尾空白区时引用贴正文末尾、定义吸掉尾随空白紧跟正文（避免重叠变更）。 */
export function insertFootnoteAtView(view: EditorView): void {
  const doc = view.state.doc.toString()
  const nums = [...doc.matchAll(/\[\^(\d+)\]/g)].map((m) => parseInt(m[1], 10))
  const n = (nums.length ? Math.max(...nums) : 0) + 1
  const ref = `[^${n}]`
  const def = `[^${n}]: `
  const trimmedLen = doc.replace(/\s+$/, '').length
  const docEnd = view.state.doc.length
  const trimmedLines = doc.slice(0, trimmedLen).split('\n')
  const lastTrimmedLine = trimmedLines[trimmedLines.length - 1] || ''
  const gap = /^\[\^[^\]]+\]:/.test(lastTrimmedLine) ? '\n' : '\n\n'
  const at = Math.min(view.state.selection.main.to, trimmedLen)
  const atTail = at === trimmedLen
  // 两种文档尾形态：有尾随空白 → 定义替换尾随空白；无 → 定义紧跟正文（at 与定义同点时合并为单变更）
  const changes = docEnd > trimmedLen
    ? (atTail
        ? [{ from: trimmedLen, to: docEnd, insert: `${ref}${gap}${def}` }]
        : [{ from: at, insert: ref }, { from: trimmedLen, to: docEnd, insert: `${gap}${def}` }])
    : (atTail
        ? [{ from: at, insert: `${ref}${gap}${def}` }]
        : [{ from: at, insert: ref }, { from: docEnd, insert: `${gap}${def}` }])
  view.dispatch({
    changes,
    selection: { anchor: trimmedLen + ref.length + gap.length + def.length },
  })
  view.focus()
}

/**
 * 把「行首块标记 + NBSP」里的 NBSP 换成 ASCII 空格（等长替换，光标/选区不跳）。
 *
 * 为什么不在 updateListener 里直接 dispatch：CodeMirror 不允许在 update 进行中再 dispatch。
 * 延到下一个宏任务；若正在输入法组合（composing）则等下一次输入再修。
 */
function scheduleMarkerNbspFix(view: EditorView): void {
  if (!findMarkerNbspOffsets(view.state.doc.toString()).length) return
  setTimeout(() => {
    if (!view.dom.isConnected || view.composing) return
    const text = view.state.doc.toString()
    const offsets = findMarkerNbspOffsets(text)
    if (!offsets.length) return
    view.dispatch({
      changes: offsets.map(i => ({ from: i, to: i + 1, insert: ' ' })),
    })
  }, 0)
}

export interface EditorRef {
  insertMarkdown: (markdown: string, mode?: 'wrap' | 'prefix' | 'ordered' | 'link' | 'tag' | 'block') => void
  /** 整体替换正文（聚焦时也强制生效）：保存时图片路径被重写后需要立刻同步视图 */
  replaceContent: (markdown: string) => void
  /** 按行插入分割线（见 lib/horizontalRule.ts）：不制造多余空段、不把上一行变成标题 */
  insertHorizontalRule: () => void
  insertCodeBlock: () => void
  insertFootnote: () => void
  toggleSearch: () => void
  navigateToLine: (target: { id: string; line: number }) => void
  getScrollDoms: () => { editor: HTMLElement | null; preview: HTMLElement | null }
  undo: () => void
  redo: () => void
  /** 聚焦编辑器（退出禅模式后把焦点还给正文） */
  focus: () => void
}

interface EditorProps {
  content: string
  onChange: (content: string) => void
  onSearchToggle?: () => void
  isSearchOpen?: boolean
  layout?: EditorLayout
  onCursorChange?: (pos: { line: number; column: number }) => void
  onToast?: (message: string) => void
  /** App 主题 CSS 异步注入完成的版本号；用于重渲染 Mermaid 等取主题色的内容 */
  themeRevision?: number
}



function buildEditorTheme(fontFamily: string, fontSize: string, lineHeight: string, cursorStyle: 'text' | 'bold'): Extension {
  // 源码栏使用「编辑器字体」；可视化栏是 PreviewPane 的预览渲染，用「预览字体」。
  // 两者都由 App.tsx 从设置写入；这里保留设置值作为回退，避免变量缺失时字体塌掉。
  const contentFont = `var(--font-editor, ${fontFamily})`
  return EditorView.theme({
    '&.cm-editor': {
      height: '100%',
    },
    '.cm-scroller': {
      overflow: 'auto',
    },
    '&': {
      fontSize: `var(--font-size-base, ${fontSize})`,
      fontFamily: contentFont,
      lineHeight: `var(--line-height, ${lineHeight})`,
    },
    '.cm-content': {
      padding: '40px 60px',
      // 正文列宽度由设置驱动（拖拽手柄改写 --content-max-width）。
      // 这里用变量而不是固定值，源码模式与实时模式才会一起跟随；
      // 默认 900px 与改动前一致。
      maxWidth: 'var(--content-max-width, 900px)',
      margin: '0 auto',
      caretColor: 'var(--editor-cursor)',
      color: 'var(--editor-text)',
      fontFamily: contentFont,
    },
    // 原生档：CodeMirror 默认细线光标（1.2px，跟随主题正文色，暗色主题也可见）；
    // 加粗档：块状主题色光标，宽度从 0.6ch 收窄到 0.45ch。
    '.cm-cursor': cursorStyle === 'bold'
      ? {
        borderLeft: 'none',
        width: '0.45ch',
        background: 'color-mix(in srgb, var(--editor-cursor) 45%, transparent)',
        marginLeft: '0',
      }
      : {
        borderLeft: '1.2px solid var(--editor-text)',
        marginLeft: '-0.6px',
      },
    '.cm-line': {
      padding: '2px 0',
      lineHeight: 'var(--line-height, 1.8)',
    },
    // 行号 gutter 的高度由 CodeMirror 按行块同步，但文字默认从顶部起排；
    // `.cm-line` 有 2px 上内边距，行号不补同样的 padding 就会整体高 2px。
    '.cm-lineNumbers .cm-gutterElement': {
      paddingTop: '2px',
      lineHeight: 'var(--line-height, 1.8)',
    },
    '&.cm-focused': {
      outline: 'none',
    },
    // 选区层只负责绘制，不能拦截鼠标：点击选区内应让正文收到 mousedown，
    // 从而由 CodeMirror 收拢选区并把光标放到点击处。
    '.cm-selectionLayer': {
      pointerEvents: 'none',
    },
    '.cm-selectionBackground': {
      backgroundColor: 'var(--code-selection-bg) !important',
      pointerEvents: 'none',
    },
    '.cm-activeLine': {
      backgroundColor: 'var(--code-active-line)',
    },
    '.cm-gutters': {
      backgroundColor: 'var(--editor-bg)',
      color: 'var(--editor-border)',
      border: 'none',
      borderRight: '1px solid var(--editor-border)',
    },
    '.cm-activeLineGutter': {
      backgroundColor: 'var(--code-active-line)',
    },
    '.cm-foldPlaceholder': {
      backgroundColor: 'var(--editor-hover)',
      color: 'var(--editor-text)',
      border: '1px solid var(--editor-border)',
      borderRadius: '3px',
      padding: '0 4px',
    },
    '.cm-heading-fold-marker': {
      display: 'inline-flex',
      alignItems: 'center',
      justifyContent: 'center',
      width: '16px',
      height: '16px',
      cursor: 'pointer',
      color: 'var(--editor-border)',
      borderRadius: '3px',
      transition: 'color 0.15s, background-color 0.15s',
      flexShrink: '0',
      verticalAlign: 'middle',
      marginRight: '2px',
    },
    '.cm-heading-fold-marker:hover': {
      color: 'var(--editor-accent)',
      backgroundColor: 'var(--editor-hover)',
    },
    '.cm-searchMatch': {
      backgroundColor: 'var(--code-search-match)',
      outline: '1px solid var(--code-search-match-border)',
    },
    '.cm-searchMatch.cm-searchMatch-selected': {
      backgroundColor: 'var(--code-search-active)',
    },
    '.cm-tooltip': {
      backgroundColor: 'var(--editor-surface)',
      border: '1px solid var(--editor-border)',
      color: 'var(--editor-text)',
    },
    '.cm-tooltip-autocomplete': {
      '& > ul > li': {
        padding: '4px 8px',
      },
      '& > ul > li[aria-selected]': {
        backgroundColor: 'var(--editor-hover)',
        color: 'var(--editor-text)',
      },
    },
  })
}


/**
 * 回车续写任务列表：CodeMirror 的 `markdownKeymap` 只会续写 `- `，
 * 不会补 `[ ] `，任务项回车后会退化成普通无序列表。
 * 这里先让 CM 完成续行（保留缩进、有序列表重编号与非紧凑列表空行），
 * 再在新行的列表标记后插入一个空的 checkbox。
 */
function taskListEnter(view: EditorView): boolean {
  const { state } = view
  // 只处理单光标、无选区的普通回车；多光标 / 选区交给默认逻辑
  if (state.selection.ranges.length !== 1 || !state.selection.main.empty) return false
  const line = state.doc.lineAt(state.selection.main.head)
  if (taskEnterAction(line.text, state.selection.main.head - line.from) !== 'continue') return false

  let tr: Transaction | undefined
  const handled = insertNewlineContinueMarkup({
    state,
    dispatch: (t) => { tr = t },
  })
  if (!handled || !tr) return false

  // 把 CM 的续行事务与 checkbox 插入合成**同一个**事务（基于当前 state）：
  // 分两次 dispatch 会让两次变更落在不同事务里，撤销也要按两次走。
  view.dispatch(completeTaskContinuation(state, tr))
  return true
}

const Editor = forwardRef<EditorRef, EditorProps>(({ content, onChange, onSearchToggle, isSearchOpen: externalSearchOpen, layout: externalLayout, onCursorChange, onToast, themeRevision = 0 }, ref) => {
  const { t } = useI18n()

  const editorRef = useRef<HTMLDivElement>(null)
  const viewRef = useRef<EditorView | null>(null)
  const [internalSearchOpen, setInternalSearchOpen] = useState(false)
  const isSearchOpen = externalSearchOpen !== undefined ? externalSearchOpen : internalSearchOpen
  const [searchTerm, setSearchTerm] = useState('')
  const [replaceTerm, setReplaceTerm] = useState('')
  const [isReplaceOpen, setIsReplaceOpen] = useState(false)
  const searchInputRef = useRef<HTMLInputElement>(null)
  const [searchMatches, setSearchMatches] = useState<number>(0)
  const [searchIndex, setSearchIndex] = useState<number>(-1)
  const { fontFamily, fontSize, lineHeight, currentTheme, showLineNumbers, wordWrap, spellCheck, liveAnimationMode, cursorStyle, mouseSpotlight, enabledPlugins, pluginConfigs } = useSettingsStore()
  const layout = externalLayout ?? 'visual'
  // 长生命周期的闭包（初始化 effect / 无依赖 useCallback）读 ref，避免拿到初始布局。
  const layoutRef = useRef<EditorLayout>('visual')
  layoutRef.current = layout
  const [slashMenuVisible, setSlashMenuVisible] = useState(false)
  const [slashMenuCoords, setSlashMenuCoords] = useState({ left: 0, bottom: 0 })
  const [slashMenuQuery, setSlashMenuQuery] = useState('')
  const [selToolbar, setSelToolbar] = useState<SelectionToolbarInfo & { visible: boolean }>({ visible: false, x: 0, y: 0, text: '', source: 'editor' })
  const lineNumbersCompartment = useRef(new Compartment()).current
  const lineWrappingCompartment = useRef(new Compartment()).current
  const themeCompartment = useRef(new Compartment()).current
  const spellCheckCompartment = useRef(new Compartment()).current
  const previewScrollRef = useRef<HTMLDivElement>(null)
  const viewReadyRef = useRef(false)
  // 同步滚动：driver lock + guard
  const syncGuardRef = useRef(false)
  // 大纲跳转后的 scroll spy 抑制窗口。
  // 跳转会把目标滚到视口中央，而 scroll spy 以视口 1/3 判定"当前标题" ——
  // 滚动事件会把高亮改回目标的上一条，表现为"第一次点击落在上一条，点两次才准"。
  const spySuppressUntilRef = useRef(0)
  const activeScrollPaneRef = useRef<'editor' | 'preview' | null>(null)
  const activeScrollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  // 同步滚动 cleanup holders
  const scrollCleanupRef = useRef<(() => void) | null>(null)
  const lastSyncedFromEditorRef = useRef('')
  const syncingFromExternalRef = useRef(false)
  // 缓存大纲 items，仅在 content 变化时重算
  const outlineCacheRef = useRef<{ content: string; items: ReturnType<typeof computeOutlineItems> }>({ content: '', items: [] })
  const getOutlineItems = (text: string) => {
    const cache = outlineCacheRef.current
    if (cache.content !== text) {
      cache.content = text
      cache.items = computeOutlineItems(text)
    }
    return cache.items
  }

  // ---- 同步滚动辅助 ----
  /** 获取预览面板中所有带 data-source-line 的元素，按行号排序 */
  const getPreviewLines = useCallback((container: HTMLElement) => {
    const nodes = container.querySelectorAll<HTMLElement>('[data-source-line]')
    const list: Array<{ line: number; el: HTMLElement }> = []
    for (const el of Array.from(nodes)) {
      const n = Number(el.getAttribute('data-source-line') || '0')
      if (n > 0) list.push({ line: n, el })
    }
    list.sort((a, b) => a.line - b.line)
    return list
  }, [])

  /** 二分查找：找到 list 中 line <= target 的最大项 */
  const findNearestLine = useCallback((list: Array<{ line: number; el?: HTMLElement }>, target: number) => {
    if (!list.length) return null
    let lo = 0, hi = list.length - 1, best = list[0]
    while (lo <= hi) {
      const mid = (lo + hi) >> 1
      if (list[mid].line <= target) { best = list[mid]; lo = mid + 1 }
      else hi = mid - 1
    }
    return best
  }, [])

  // ---- 统一同步滚动（借鉴 SoloMD driver-lock + data-source-line 方案） ----
  // 绑定/解绑 scroll 事件，仅在 split 模式下激活
  useEffect(() => {
    // 先清理旧的
    scrollCleanupRef.current?.()

    if (layout !== 'split') {
      scrollCleanupRef.current = null
      return
    }

    const view = viewRef.current
    const editor = view?.scrollDOM ?? null
    const preview = previewScrollRef.current
    if (!editor || !preview) { scrollCleanupRef.current = null; return }

    // ---- Driver lock：区分用户主动滚动 vs 程序同步 ----
    const intentEvents = ['wheel', 'pointerdown', 'touchstart', 'keydown'] as const
    const markActive = (which: 'editor' | 'preview') => {
      activeScrollPaneRef.current = which
      // 用户主动滚动优先于大纲跳转的抑制窗口
      spySuppressUntilRef.current = 0
      if (activeScrollTimerRef.current) clearTimeout(activeScrollTimerRef.current)
      activeScrollTimerRef.current = setTimeout(() => { activeScrollPaneRef.current = null }, 250)
    }
    const onEditorIntent = () => markActive('editor')
    const onPreviewIntent = () => markActive('preview')
    for (const ev of intentEvents) {
      editor.addEventListener(ev, onEditorIntent, { passive: true })
      preview.addEventListener(ev, onPreviewIntent, { passive: true })
    }

    // ---- 编辑器 → 预览 ----
    const onEditorScroll = () => {
      if (syncGuardRef.current || activeScrollPaneRef.current === 'preview') return
      if (Date.now() < spySuppressUntilRef.current) return
      const v = viewRef.current
      if (!v) return
      // 获取编辑器视口顶部 1/3 处的行号
      const top = v.scrollDOM.scrollTop + v.scrollDOM.clientHeight / 3
      const block = v.lineBlockAtHeight(top)
      const currentLine = v.state.doc.lineAt(block.from).number
      // 更新大纲高亮
      const items = getOutlineItems(v.state.doc.toString())
      const item = findOutlineByLine(items, currentLine)
      useEditorStore.getState().setActiveHeadingId(item?.id ?? null)
      // 同步预览
      const previewLines = getPreviewLines(preview)
      const entry = findNearestLine(previewLines, currentLine)
      if (!entry) return
      const elRect = entry.el!.getBoundingClientRect()
      const wrapRect = preview.getBoundingClientRect()
      syncGuardRef.current = true
      preview.scrollTop += elRect.top - wrapRect.top - preview.clientHeight / 3
      requestAnimationFrame(() => { syncGuardRef.current = false })
    }

    // ---- 预览 → 编辑器 ----
    const onPreviewScroll = () => {
      if (syncGuardRef.current || activeScrollPaneRef.current === 'editor') return
      if (Date.now() < spySuppressUntilRef.current) return
      const v = viewRef.current
      if (!v) return
      const wrapTop = preview.getBoundingClientRect().top
      const threshold = wrapTop + preview.clientHeight / 3
      // 找到预览视口 1/3 处对应的 source line
      const previewLines = getPreviewLines(preview)
      let targetLine: number | null = null
      for (const { line, el } of previewLines) {
        if (el.getBoundingClientRect().bottom >= threshold) { targetLine = line; break }
      }
      if (targetLine == null) return
      // 更新大纲高亮
      const items = getOutlineItems(v.state.doc.toString())
      const item = findOutlineByLine(items, targetLine)
      useEditorStore.getState().setActiveHeadingId(item?.id ?? null)
      // 同步编辑器
      const safe = Math.max(1, Math.min(targetLine, v.state.doc.lines))
      const lineObj = v.state.doc.line(safe)
      syncGuardRef.current = true
      v.dispatch({
        effects: EditorView.scrollIntoView(lineObj.from, { y: 'start', yMargin: v.scrollDOM.clientHeight / 3 }),
      })
      requestAnimationFrame(() => { syncGuardRef.current = false })
    }

    editor.addEventListener('scroll', onEditorScroll, { passive: true })
    preview.addEventListener('scroll', onPreviewScroll, { passive: true })

    // cleanup
    scrollCleanupRef.current = () => {
      editor.removeEventListener('scroll', onEditorScroll)
      preview.removeEventListener('scroll', onPreviewScroll)
      for (const ev of intentEvents) {
        editor.removeEventListener(ev, onEditorIntent)
        preview.removeEventListener(ev, onPreviewIntent)
      }
      if (activeScrollTimerRef.current) clearTimeout(activeScrollTimerRef.current)
    }
  }, [layout, viewReadyRef.current, getPreviewLines, findNearestLine, getOutlineItems])

  // ---- 单面板模式下的 scroll spy（大纲高亮） ----
  useEffect(() => {
    if (layout === 'split') return
    // 源码栏：监听编辑器滚动
    if (layout === 'source') {
      const view = viewRef.current
      if (!view) return
      const scroller = view.scrollDOM
      const onScroll = () => {
        if (syncGuardRef.current) return
        if (Date.now() < spySuppressUntilRef.current) return
        const top = scroller.scrollTop + scroller.clientHeight / 3
        const lineObj = view.lineBlockAtHeight(top)
        const line = view.state.doc.lineAt(lineObj.from).number
        const items = getOutlineItems(view.state.doc.toString())
        const item = findOutlineByLine(items, line)
        useEditorStore.getState().setActiveHeadingId(item?.id ?? null)
      }
      scroller.addEventListener('scroll', onScroll, { passive: true })
      return () => scroller.removeEventListener('scroll', onScroll)
    }
    // 可视化栏：监听预览滚动
    if (layout === 'visual') {
      const container = previewScrollRef.current
      if (!container) return
      const onScroll = () => {
        if (syncGuardRef.current) return
        if (Date.now() < spySuppressUntilRef.current) return
        const wrapTop = container.getBoundingClientRect().top
        const threshold = wrapTop + container.clientHeight / 3
        const headings = container.querySelectorAll('h1, h2, h3, h4, h5, h6')
        let activeId: string | null = null
        for (const el of headings) {
          if (el.getBoundingClientRect().top <= threshold) { activeId = el.id } else break
        }
        useEditorStore.getState().setActiveHeadingId(activeId)
      }
      container.addEventListener('scroll', onScroll, { passive: true })
      return () => container.removeEventListener('scroll', onScroll)
    }
  }, [layout, getOutlineItems])

  // ---- 布局切换定位（借鉴 SoloMD：保存 top line，恢复到同一行） ----
  const prevLayoutRef = useRef(layout)
  useEffect(() => {
    const prev = prevLayoutRef.current
    prevLayoutRef.current = layout
    if (prev === layout) return

    const view = viewRef.current
    const pvDom = previewScrollRef.current
    if (!view) return

    // 1. 从旧模式快照当前 top line
    //
    // 同时记录「是否本来就在顶部」—— 这一条很关键：
    // 锚点补偿会把"顶部"换算成"某一行停在视口 1/3 处"，而两种模式的**顶部留白并不相同**
    // （预览有 .editor-content 的 margin/padding，源码/实时里元信息还占着几行），
    // 于是同一 source line 在两边的 y 不同 ⇒ 切模式后被被动下滚一段。
    // 表现就是：明明在顶部，切过去元信息显示不全、预览专门设计的顶部留白被吃掉。
    // 已经在顶部时**不做任何补偿**（新模式本身就从顶部开始）。
    let savedLine: number | null = null
    let atTop = false
    if (prev === 'visual') {
      // 从预览快照：找视口顶部 1/3 处的 source-line
      if (pvDom) {
        atTop = pvDom.scrollTop <= 1
        const wrapTop = pvDom.getBoundingClientRect().top
        const threshold = wrapTop + pvDom.clientHeight / 3
        const list = getPreviewLines(pvDom)
        for (const { line, el } of list) {
          if (el.getBoundingClientRect().bottom >= threshold) { savedLine = line; break }
        }
      }
    } else {
      // 从编辑器快照：视口顶部 1/3 处的行号
      atTop = view.scrollDOM.scrollTop <= 1
      const top = view.scrollDOM.scrollTop + view.scrollDOM.clientHeight / 3
      const block = view.lineBlockAtHeight(top)
      savedLine = view.state.doc.lineAt(block.from).number
    }
    if (savedLine == null) return

    // 2. 本来就在顶部：新显示的栏也回到顶部，否则它会保留隐藏前的旧滚动位置。
    //    已在位的那一栏不动（它本来就在顶部）。
    if (atTop) {
      syncGuardRef.current = true
      const v = viewRef.current
      const pv = previewScrollRef.current
      if (prev === 'visual' && layout !== 'visual' && v) v.scrollDOM.scrollTop = 0
      if (prev === 'source' && layout !== 'source' && pv) pv.scrollTop = 0
      requestAnimationFrame(() => { syncGuardRef.current = false })
      return
    }

    setTimeout(() => {
      const v = viewRef.current
      const pv = previewScrollRef.current
      if (!v) return

      syncGuardRef.current = true

      // 恢复到源码栏
      if (layout !== 'visual') {
        const safe = Math.max(1, Math.min(savedLine, v.state.doc.lines))
        const lineObj = v.state.doc.line(safe)
        v.dispatch({
          effects: EditorView.scrollIntoView(lineObj.from, { y: 'start', yMargin: v.scrollDOM.clientHeight / 3 }),
        })
      }
      // 恢复到可视化栏
      if (layout !== 'source') {
        if (pv) {
          const list = getPreviewLines(pv)
          const entry = findNearestLine(list, savedLine)
          if (entry) {
            const elRect = entry.el!.getBoundingClientRect()
            const wrapRect = pv.getBoundingClientRect()
            pv.scrollTop += elRect.top - wrapRect.top - pv.clientHeight / 3
          }
        }
      }

      requestAnimationFrame(() => { syncGuardRef.current = false })
    }, 100)
  }, [layout, getPreviewLines, findNearestLine])

  // 可视化栏的块编辑提交：写回权威源码视图（不进入 CM 历史；可视化栏自己负责撤销）。
  const handleVisualCommit = useCallback((change: VisualCommit) => {
    const view = viewRef.current
    if (!view) return
    const len = view.state.doc.length
    const from = Math.max(0, Math.min(change.from, len))
    const to = Math.max(from, Math.min(change.to, len))
    if (from === to && change.insert === '') return
    view.dispatch({
      changes: { from, to, insert: change.insert },
      annotations: Transaction.addToHistory.of(false),
    })
  }, [])

  // 可视化撤销/重做：整篇恢复（不进入 CM 历史；可视化栏自己的栈负责顺序）。
  const handleVisualRestore = useCallback((nextContent: string) => {
    const view = viewRef.current
    if (!view) return
    view.dispatch({
      changes: { from: 0, to: view.state.doc.length, insert: nextContent },
      annotations: Transaction.addToHistory.of(false),
    })
  }, [])

  // 布局切换后 CodeMirror 的宽度从 0 恢复到可见：下一帧重测一次，避免点击坐标/滚动沿用隐藏时的尺寸。
  useEffect(() => {
    const view = viewRef.current
    if (!view) return
    const id = requestAnimationFrame(() => view.requestMeasure())
    return () => cancelAnimationFrame(id)
  }, [layout])

  // 隐藏栏必须彻底退出键盘/辅助技术可达性：
  // 只改宽度和 pointer-events 不够 —— 隐藏的 CodeMirror 仍可被 view.focus() 聚焦，
  // 用户会在看不见光标的情况下继续改文档；隐藏预览里的 checkbox/链接也仍可 Tab 到。
  useEffect(() => {
    const source = editorRef.current
    const preview = previewScrollRef.current
    if (source) (source as HTMLElement & { inert: boolean }).inert = layout === 'visual'
    if (preview) (preview as HTMLElement & { inert: boolean }).inert = layout === 'source'
    const hidden = layout === 'visual' ? source : layout === 'source' ? preview : null
    const active = document.activeElement as HTMLElement | null
    if (hidden && active && hidden.contains(active)) active.blur()
  }, [layout])

  useImperativeHandle(ref, () => ({
    replaceContent: (markdown: string) => {
      const view = viewRef.current
      if (!view) return
      const current = view.state.doc.toString()
      if (current === markdown) return
      const head = Math.min(view.state.selection.main.head, markdown.length)
      lastSyncedFromEditorRef.current = markdown
      syncingFromExternalRef.current = true
      view.dispatch({
        changes: { from: 0, to: current.length, insert: markdown },
        selection: { anchor: head },
        // 路径重写是保存流程的副作用，不应进入撤销历史（否则撤销后会退回绝对路径）
        annotations: Transaction.addToHistory.of(false),
      })
      syncingFromExternalRef.current = false
    },
    insertMarkdown: (markdown: string, mode?: 'wrap' | 'prefix' | 'ordered' | 'link' | 'tag' | 'block') => {
      // 可视化栏有选区时，行内格式直接作用在渲染 DOM 上，再由控制器写回 Markdown；
      // 块级格式（标题/列表/引用等）仍走源码栏。
      const surface = document.querySelector<HTMLElement>('.editor-content[data-visual-surface]')
      const sel = window.getSelection()
      const anchor = sel?.anchorNode ?? null
      if (mode === 'wrap' && surface && sel && !sel.isCollapsed && anchor && surface.contains(anchor)) {
        if (markdown === '`') {
          const range = sel.getRangeAt(0)
          const code = document.createElement('code')
          code.appendChild(range.extractContents())
          range.insertNode(code)
          sel.removeAllRanges()
          const next = document.createRange()
          next.selectNodeContents(code)
          sel.addRange(next)
          surface.dispatchEvent(new InputEvent('input', { bubbles: true }))
          return
        }
        const command = markdown === '**' ? 'bold' : markdown === '*' ? 'italic' : markdown === '~~' ? 'strikeThrough' : null
        if (command) {
          document.execCommand(command)
          surface.dispatchEvent(new InputEvent('input', { bubbles: true }))
          return
        }
      }
      const view = viewRef.current
      if (!view) return
      const { from, to } = view.state.selection.main
      const selectedText = view.state.sliceDoc(from, to)

      let insertText: string
      let newFrom: number
      let newTo: number

      if (mode === 'wrap') {
        if (selectedText) {
          insertText = `${markdown}${selectedText}${markdown}`
          newFrom = from + markdown.length
          newTo = to + markdown.length
        } else {
          insertText = `${markdown}${markdown}`
          newFrom = from + markdown.length
          newTo = from + markdown.length
        }
      } else if (mode === 'prefix') {
        if (selectedText) {
          const lines = selectedText.split('\n')
          const prefixed = lines.map(l => `${markdown}${l}`).join('\n')
          insertText = prefixed
          newFrom = from + markdown.length
          newTo = from + prefixed.length
        } else {
          insertText = markdown
          newFrom = from + markdown.length
          newTo = from + markdown.length
        }
      } else if (mode === 'ordered') {
        // 多行选区按行号递增（1. 2. 3.…），不再每行都写 `1. `。
        // 空行跳过编号；已有编号会被重新排，避免连点两次叠加。
        if (selectedText) {
          const numbered = numberOrderedLines(selectedText)
          insertText = numbered
          newFrom = from + (numbered.match(/^\s*\d+[.)]\s+/)?.[0].length ?? 0)
          newTo = from + numbered.length
        } else {
          insertText = '1. '
          newFrom = from + insertText.length
          newTo = from + insertText.length
        }
      } else if (mode === 'tag') {
        // HTML 标签对包裹（如 <sup></sup>）：按第一个 >< 边界拆成开/闭标签。
        // 无选中：插入完整标签对，光标落在标签中间；有选中：包住选中内容并保持选中（与粗体等同款）。
        const cut = markdown.indexOf('><') + 1
        const open = cut > 0 ? markdown.slice(0, cut) : markdown
        const close = cut > 0 ? markdown.slice(cut) : ''
        if (selectedText) {
          insertText = `${open}${selectedText}${close}`
          newFrom = from + open.length
          newTo = newFrom + selectedText.length
        } else {
          insertText = markdown
          newFrom = from + open.length
          newTo = newFrom
        }
      } else if (mode === 'link') {
        if (selectedText) {
          insertText = markdown.replace('text', selectedText).replace('alt', selectedText)
          newFrom = insertText.indexOf('](') + from + 2
          newTo = newFrom + 3
        } else {
          insertText = markdown
          const bracketPos = markdown.indexOf('](')
          newFrom = from + (bracketPos >= 0 ? bracketPos + 2 : markdown.length)
          newTo = newFrom + 3
        }
      } else if (mode === 'block') {
        // 多行块片段：原样插入，光标落在片段里**第一个空行**上 —— 那是"该你填了"的位置。
        // 例：分栏区间 `\n***\n\n***\n\n***\n` → 光标落在第一个 `***` 之后的空行（左栏）；
        //     用户填完左栏，下面那个空档自然就是右栏，不必先理解语法。
        insertText = markdown
        const blank = /\n\s*\n/.exec(markdown)
        newFrom = from + (blank ? blank.index + 1 : markdown.length)
        newTo = newFrom
      } else {
        insertText = markdown
        newFrom = from + markdown.length
        newTo = from + markdown.length
      }

      view.dispatch({
        changes: { from, to, insert: insertText },
        selection: { anchor: newFrom, head: newTo },
      })
      if (layoutRef.current !== 'visual') view.focus()
    },
    insertHorizontalRule: () => {
      const view = viewRef.current
      if (!view) return
      // 按行计算（而不是往光标处硬塞 '\n---\n'），避免多出空段 / 把上一行变成 setext 标题
      const edit = planHorizontalRule(view.state.doc.toString(), view.state.selection.main.head)
      view.dispatch({
        changes: { from: edit.from, to: edit.to, insert: edit.insert },
        selection: { anchor: edit.caret },
        scrollIntoView: true,
      })
      if (layoutRef.current !== 'visual') view.focus()
    },
    insertCodeBlock: () => {
      const view = viewRef.current
      if (!view) return
      const { from, to } = view.state.selection.main
      // 有选中内容：用代码块包裹（而不是替换掉）。
      // ⚠️ 插入串首尾各带一个 \n，会把选中文字前后的换行"顶"出来 ⇒ 多出空行。
      // 所以包裹时用不带首尾换行的 ``` 围栏，前后换行交给原文档里已有的。
      if (to > from) {
        const txt = view.state.sliceDoc(from, to)
        const insert = `\`\`\`\n${txt}\n\`\`\``
        view.dispatch({
          changes: { from, to, insert },
          selection: { anchor: from + 4, head: from + 4 + txt.length },
        })
      } else {
        const insertText = '\n```\n\n```\n'
        // 光标定位到两个 ``` 之间（第3个字符位置）
        const cursorOffset = 4
        view.dispatch({
          changes: { from, to, insert: insertText },
          selection: { anchor: from + cursorOffset, head: from + cursorOffset },
        })
      }
      if (layoutRef.current !== 'visual') view.focus()
    },
    insertFootnote: () => {
      const view = viewRef.current
      if (!view) return
      insertFootnoteAtView(view)
      // 源码栏隐藏时，插入函数内部的 focus 不能把光标留在不可见的编辑器里。
      if (layoutRef.current === 'visual') (document.activeElement as HTMLElement | null)?.blur()
    },
    toggleSearch: () => {
      setInternalSearchOpen(prev => !prev)
    },
    navigateToLine: ({ id, line }: { id: string; line: number }) => {
      // 抑制随后的 scroll spy：程序化跳转的滚动事件不应把高亮改回上一条标题。
      // 同时直接点亮被点击的标题 —— 跳转把目标放在视口中央，而 spy 以 1/3 处判定，
      // 若只靠 scroll 事件，高亮会停在目标的上一条（本次要修的就是这个）。
      spySuppressUntilRef.current = Date.now() + 700
      useEditorStore.getState().setActiveHeadingId(id)
      const view = viewRef.current
      syncGuardRef.current = true
      // 源码栏跳到对应行；可视化单栏时不抢焦点（源码栏是隐藏的）
      if (view) {
        const doc = view.state.doc
        const lineNum = Math.max(1, Math.min(line, doc.lines))
        const lineObj = doc.line(lineNum)
        view.dispatch({
          selection: { anchor: lineObj.from },
          effects: EditorView.scrollIntoView(lineObj.from, { y: 'center' }),
        })
        if (layout !== 'visual') view.focus()
      }
      // 可视化栏同时滚到对应标题
      if (layout !== 'source') {
        const el = document.getElementById(id)
        const pvDom = previewScrollRef.current
        if (el && pvDom) {
          const pvRect = pvDom.getBoundingClientRect()
          const elRect = el.getBoundingClientRect()
          const offset = elRect.top - pvRect.top + pvDom.scrollTop - pvDom.clientHeight / 2 + elRect.height / 2
          pvDom.scrollTo({ top: Math.max(0, offset) })
        }
      }
      requestAnimationFrame(() => { syncGuardRef.current = false })
      // 更新大纲高亮
      useEditorStore.getState().setActiveHeadingId(id)
    },
    getScrollDoms: () => {
      const view = viewRef.current
      return {
        editor: view?.scrollDOM ?? null,
        preview: previewScrollRef.current ?? null,
      }
    },
    undo: () => {
      const view = viewRef.current
      if (view) {
        undo({ state: view.state, dispatch: view.dispatch })
        if (layoutRef.current !== 'visual') view.focus()
      }
    },
    redo: () => {
      const view = viewRef.current
      if (view) {
        redo({ state: view.state, dispatch: view.dispatch })
        if (layoutRef.current !== 'visual') view.focus()
      }
    },
    focus: () => {
      if (layoutRef.current !== 'visual') viewRef.current?.focus()
    }
  }))

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.ctrlKey && e.key === 'f') {
        e.preventDefault()
        setInternalSearchOpen(prev => !prev)
      }
      if (e.key === 'Escape') {
        setInternalSearchOpen(false)
      }
    }

    document.addEventListener('keydown', handleKeyDown)
    return () => document.removeEventListener('keydown', handleKeyDown)
  }, [])

  useEffect(() => {
    if (isSearchOpen && searchInputRef.current) {
      searchInputRef.current.focus()
    }
  }, [isSearchOpen])

  useEffect(() => {
    if (!editorRef.current) return

    const state = EditorState.create({
      doc: content,
      extensions: [
        lineNumbersCompartment.of([]),
        history(),
        lineWrappingCompartment.of(wordWrap ? EditorView.lineWrapping : []),
        themeCompartment.of(buildEditorTheme(fontFamily, String(fontSize), String(lineHeight), cursorStyle)),
        syntaxHighlighting(defaultHighlightStyle, { fallback: true }),
        drawSelection(),
        indentOnInput(),
        bracketMatching(),
        autocompletion(),
        spellCheckCompartment.of(EditorView.contentAttributes.of({ spellcheck: spellCheck ? 'true' : 'false' })),
        highlightActiveLine(),
        highlightSelectionMatches(),
        codeFolding(),
        keymap.of(foldKeymap),
        headingFoldExtension,
        search(),
        slashMenuExtension(),
        selectionToolbarExtension(
          (info) => setSelToolbar({ ...info, visible: true }),
          () => setSelToolbar((prev) => ({ ...prev, visible: false })),
        ),
        EditorView.updateListener.of((update) => {
          if (!update.docChanged && !update.selectionSet && update.transactions.length === 0) return
          for (const tr of update.transactions) {
            for (const effect of tr.effects) {
              if (effect.is(showSlashMenu)) {
                setSlashMenuVisible(true)
                setSlashMenuCoords(effect.value.coords)
                setSlashMenuQuery('')
              }
              if (effect.is(hideSlashMenu) || effect.is(slashMenuAction)) {
                setSlashMenuVisible(false)
              }
            }
          }
        }),
        markdown({ base: markdownLanguage, codeLanguages: languages }),
        // 元信息块：解析器不认识 front matter（会被当成分隔线 + setext H2），
        // 这里用 StateField 判定区间、并给区间内每行套类；源码与实时模式共用。
        frontMatterField,
        frontMatterLines,
        // 任务列表回车续写：必须压过 markdownKeymap 自带的 Enter（只补 `- `）
        Prec.highest(keymap.of([{ key: 'Enter', run: taskListEnter }])),
        keymap.of([
        ...defaultKeymap, ...historyKeymap, ...searchKeymap.filter(k => !(k.key === 'Mod-f' && 'run' in k)), ...completionKeymap, indentWithTab,
        
      ]),
        EditorView.updateListener.of((update) => {
          if (update.docChanged) {
            // 外部同步（切换Tab/打开文件）触发的dispatch，跳过onChange避免误标为未保存
            if (syncingFromExternalRef.current) return
            const newContent = update.state.doc.toString()
            lastSyncedFromEditorRef.current = newContent
            onChange(newContent)
            // 输入法可能把「## 后的空格」写成 U+00A0（NBSP）：等这次 update 结束后修成 ASCII 空格，
            // 否则标题/列表在预览与实时模式下都不渲染（CommonMark 只认空格/制表符）
            scheduleMarkerNbspFix(update.view)
          }
          if (update.selectionSet && onCursorChange) {
            const pos = update.state.selection.main.head
            const line = update.state.doc.lineAt(pos)
            onCursorChange({ line: line.number, column: pos - line.from + 1 })
          }
        }),
      ],
    })

    const view = new EditorView({
      state,
      parent: editorRef.current,
    })

    viewRef.current = view
    viewReadyRef.current = true
    lastSyncedFromEditorRef.current = content
    scheduleMarkerNbspFix(view)

    // DOM paste（**捕获阶段**）：富文本来源（网页 / Word / Google Docs…）统一在内存里转成 Markdown。
    // 必须是捕获阶段：CodeMirror 的 paste 观察器绑在 contentDOM 上，先执行会先把 text/plain
    // 原样插进去；在冒泡阶段再 preventDefault 已经晚了，结果就是「纯文本 + Markdown」两段粘连。
    // 原始图片（截图 / 资源管理器复制的图片文件）优先级最高：落盘成文件后插入相对路径。
    const insertAtCursor = (markdown: string) => {
      const { from, to } = view.state.selection.main
      const insertAt = Math.min(from, view.state.doc.length)
      const removeTo = Math.min(to, view.state.doc.length)
      const insert = planPasteInsert(view.state.doc.toString(), insertAt, removeTo, markdown)
      if (!insert) return
      // 光标落在插入内容的末尾，但不越过末尾自动补出的空行
      const trailingNewlines = insert.length - insert.replace(/\n+$/g, '').length
      const caret = insertAt + insert.length - trailingNewlines
      view.dispatch({
        changes: { from: insertAt, to: removeTo, insert },
        selection: { anchor: caret },
        userEvent: 'input.paste',
        scrollIntoView: true,
      })
      if (layoutRef.current !== 'visual') view.focus()
    }

    /** 剪贴板原始图片：本地文档进用户资源目录，云端文档进 <WebDAV 根>/assets/ */
    const pasteImageFiles = async (files: File[]) => {
      const tab = useEditorStore.getState().currentTab()
      const docPath = tab?.filePath ?? null
      // 本地文档统一写 ~/Documents/yizimarkdown/assets/（绝对路径，不侵入项目目录）；
      // 云端文档统一写 <WebDAV 根>/assets/（相对引用，所有云端文档共享一个目录）
      const settings = useSettingsStore.getState()
      const saveMode = tab?.remote ? 'cloud' : 'assets'
      const cloud = tab?.remote
        ? { baseUrl: settings.webdavBaseUrl, remotePath: tab.remote.path, remoteRoot: settings.webdavRootPath }
        : undefined
      const parts: string[] = []
      let failed = 0
      let tooLarge = false

      for (const file of files.slice(0, 20)) {
        if (file.size > PASTED_IMAGE_MAX_BYTES) {
          tooLarge = true
          continue
        }
        try {
          const base64 = await readFileAsBase64(file)
          const saved = await savePastedImage(docPath, base64, saveMode, cloud)
          parts.push(imageMarkdownRef(saved.markdownRef, imageAltFromFile(file)))
        } catch (err) {
          if (isImageTooLargeError(err)) tooLarge = true
          else failed++
          console.error('[paste-image] failed:', err)
        }
      }

      if (parts.length) insertAtCursor(parts.join('\n\n'))
      if (tooLarge) {
        onToast?.(translate(getCurrentLang(), 'editor.imageTooLarge', { mb: PASTED_IMAGE_MAX_BYTES / 1024 / 1024 }))
      } else if (failed) {
        onToast?.(translate(getCurrentLang(), 'editor.imagePasteFailed'))
      }
    }

    const onPaste = (e: ClipboardEvent) => {
      const cd = e.clipboardData
      if (!cd) return
      const target = e.target as Node | null
      if (target && !view.contentDOM.contains(target)) return

      // 原始图片优先：截图 / 复制的图片文件。此时 HTML/纯文本里通常只有临时 blob，
      // 先落盘才能保证文档里是可长期访问的本地文件。
      const imageFiles = collectClipboardImages(cd)
      if (imageFiles.length) {
        e.preventDefault()
        e.stopPropagation()
        void pasteImageFiles(imageFiles)
        return
      }

      let html = ''
      let plain = ''
      try {
        html = cd.getData('text/html') || ''
        plain = cd.getData('text/plain') || ''
      } catch {
        return
      }

      const decision = decideClipboardPaste(html, plain)
      if (!decision.intercept) return

      // 同步阻止默认粘贴：CM 的 paste 观察器不能再插入 text/plain。
      e.preventDefault()
      e.stopPropagation()

      const run = async (text: string) => {
        let md = text
        // 富文本里的图片也要落盘：
        //   · Word / WPS 的 file:// 临时图
        //   · 网页 / HTML 里的 data:image 内嵌图（避免文档里塞巨大 base64）
        if (md.includes(LOCAL_IMAGE_PREFIX) || /data:image\//i.test(md)) {
          const tab = useEditorStore.getState().currentTab()
          const docPath = tab?.filePath ?? null
          const settings = useSettingsStore.getState()
          const saveMode = tab?.remote ? 'cloud' : 'assets'
          const cloud = tab?.remote
            ? { baseUrl: settings.webdavBaseUrl, remotePath: tab.remote.path, remoteRoot: settings.webdavRootPath }
            : undefined
          md = await materializePastedImages(md, {
            importLocalFile: async (fileUrl) => (await importImageFile(docPath, fileUrl, saveMode, cloud)).markdownRef,
            saveDataImage: async (base64) => (await savePastedImage(docPath, base64, saveMode, cloud)).markdownRef,
          })
        }
        insertAtCursor(md)
      }

      void run(decision.text).catch(() => {
        /* 读取本地图片失败或视图已销毁：静默放弃这次转换，不弹错误 */
      })
    }
    view.dom.addEventListener('paste', onPaste, true)

    // StateField 自动关闭菜单 → 同步 React state
    const onSlashMenuClose = () => {
      setSlashMenuVisible(false)
    }
    // 监听 slash-menu-update 事件（坐标更新）
    const onSlashMenuUpdate = (e: Event) => {
      const detail = (e as CustomEvent).detail
      const smState = view.state.field(slashMenuState, false)
      if (smState && !smState.active) {
        setSlashMenuVisible(false)
        return
      }
      if (detail.coords) setSlashMenuCoords(detail.coords)
    }
    editorRef.current!.addEventListener('slash-menu-update', onSlashMenuUpdate)
    editorRef.current!.addEventListener('slash-menu-close', onSlashMenuClose)

    return () => {
      view.dom.removeEventListener('paste', onPaste, true)
      editorRef.current?.removeEventListener('slash-menu-update', onSlashMenuUpdate)
      editorRef.current?.removeEventListener('slash-menu-close', onSlashMenuClose)
      view.destroy()
      viewReadyRef.current = false
      viewRef.current = null
    }
  }, [])

  // 主题设置变更时动态 reconfigure（不重建编辑器）
  // Live mode: click task checkbox to write back to source (same line-based logic as preview).
  useEffect(() => {
    const view = viewRef.current
    if (!view) return
    const onTaskClick = (e: MouseEvent) => {
      const target = e.target as HTMLInputElement | null
      if (!target || target.type !== 'checkbox' || !target.classList.contains('cm-md-task-checkbox')) return
      e.preventDefault()
      e.stopPropagation()
      const pos = Number(target.dataset.taskPos)
      if (!Number.isFinite(pos)) return
      const line = view.state.doc.lineAt(pos)
      const next = toggleTaskAtLine(view.state.doc.toString(), line.number, target.checked)
      if (next == null) return
      const nextLine = next.split('\n')[line.number - 1]
      if (nextLine !== line.text) {
        view.dispatch({ changes: { from: line.from, to: line.to, insert: nextLine } })
      }
    }
    view.dom.addEventListener('click', onTaskClick)
    return () => view.dom.removeEventListener('click', onTaskClick)
  }, [])

  useEffect(() => {
    const view = viewRef.current
    if (!view) return
    view.dispatch({
      effects: themeCompartment.reconfigure(buildEditorTheme(fontFamily, String(fontSize), String(lineHeight), cursorStyle))
    })
  }, [fontFamily, fontSize, lineHeight, cursorStyle, themeCompartment])

  // spellCheck 设置变更时动态 reconfigure
  useEffect(() => {
    const view = viewRef.current
    if (!view) return
    view.dispatch({
      effects: spellCheckCompartment.reconfigure(EditorView.contentAttributes.of({ spellcheck: spellCheck ? 'true' : 'false' }))
    })
  }, [spellCheck, spellCheckCompartment])

  // ---- 点击涟漪：点击编辑区时在点击处扩散三圈细线（sonar 效果） ----
  useEffect(() => {
    if (!mouseSpotlight || layout === 'visual') return
    const container = editorRef.current
    if (!container) return

    const ripples: HTMLDivElement[] = []
    const onPointerDown = (e: PointerEvent) => {
      for (let i = 1; i <= 3; i++) {
        const ripple = document.createElement('div')
        ripple.className = `editor-click-ripple r${i}`
        ripple.style.left = `${e.clientX}px`
        ripple.style.top = `${e.clientY}px`
        document.body.appendChild(ripple)
        ripples.push(ripple)
        ripple.addEventListener('animationend', () => {
          ripple.remove()
          const idx = ripples.indexOf(ripple)
          if (idx >= 0) ripples.splice(idx, 1)
        })
      }
    }

    container.addEventListener('pointerdown', onPointerDown)
    return () => {
      container.removeEventListener('pointerdown', onPointerDown)
      for (const r of ripples) r.remove()
    }
  }, [mouseSpotlight, layout])

  // Toggle line numbers based on settings
  useEffect(() => {
    const view = viewRef.current
    if (!view) return
    view.dispatch({
      effects: lineNumbersCompartment.reconfigure(showLineNumbers ? [lineNumbers()] : [])
    })
  }, [showLineNumbers, lineNumbersCompartment])







  // 同步外部content到编辑器（切换Tab、打开文件时）
  // 通过记录"最近一次onChange同步的内容"来区分：用户编辑 vs 外部变更
  // 用户编辑：content由onChange同步，和view一致，无需回写
  // 外部变更：content来自store但不是当前view写入的，需要同步
  useEffect(() => {
    const view = viewRef.current
    if (!view || view.composing) return
    if (content === lastSyncedFromEditorRef.current) return
    // 编辑器有焦点时跳过dispatch，避免打断IME composition
    const cmContent = view.dom.querySelector('.cm-content')
    if (cmContent && document.activeElement === cmContent) {
      lastSyncedFromEditorRef.current = content
      return
    }
    lastSyncedFromEditorRef.current = content
    const currentContent = view.state.doc.toString()
    if (currentContent !== content) {
      syncingFromExternalRef.current = true
      view.dispatch({
        changes: { from: 0, to: currentContent.length, insert: content },
      })
      syncingFromExternalRef.current = false
      scheduleMarkerNbspFix(view)
    }
  }, [content])

  const findAllMatches = useCallback((text: string, term: string): number[] => {
    if (!term) return []
    const positions: number[] = []
    let pos = 0
    while (true) {
      const idx = text.indexOf(term, pos)
      if (idx === -1) break
      positions.push(idx)
      pos = idx + 1
    }
    return positions
  }, [])

  const handleSearch = useCallback(() => {
    const view = viewRef.current
    if (!view || !searchTerm) return

    const text = view.state.doc.toString()
    const matches = findAllMatches(text, searchTerm)
    setSearchMatches(matches.length)
    if (matches.length === 0) return

    // 默认选中下一个（当前index+1，循环）
    const nextIdx = (searchIndex + 1) % matches.length
    setSearchIndex(nextIdx)
    const pos = matches[nextIdx]
    closeSearchPanel(view)
    view.dispatch({
      selection: { anchor: pos, head: pos + searchTerm.length },
      effects: EditorView.scrollIntoView(pos),
    })
  }, [searchTerm, searchIndex, findAllMatches])

  const handleSearchPrev = useCallback(() => {
    const view = viewRef.current
    if (!view || !searchTerm) return
    closeSearchPanel(view)
    const text = view.state.doc.toString()
    const matches = findAllMatches(text, searchTerm)
    setSearchMatches(matches.length)
    if (matches.length === 0) return
    const prevIdx = searchIndex <= 0 ? matches.length - 1 : searchIndex - 1
    setSearchIndex(prevIdx)
    const pos = matches[prevIdx]
    view.dispatch({
      selection: { anchor: pos, head: pos + searchTerm.length },
      effects: EditorView.scrollIntoView(pos),
    })
  }, [searchTerm, searchIndex, findAllMatches])

  const handleSearchNext = useCallback(() => {
    handleSearch()
  }, [handleSearch])

  // 搜索词变化时重置匹配
  const prevSearchTermRef = useRef(searchTerm)
  if (searchTerm !== prevSearchTermRef.current) {
    prevSearchTermRef.current = searchTerm
    setSearchMatches(0)
    setSearchIndex(-1)
  }

  const handleReplace = useCallback(() => {
    const view = viewRef.current
    if (!view || !searchTerm || !replaceTerm) return

    const { from, to } = view.state.selection.main
    const selectedText = view.state.sliceDoc(from, to)
    
    if (selectedText === searchTerm) {
      view.dispatch({
        changes: { from, to, insert: replaceTerm },
        selection: { anchor: from, head: from + replaceTerm.length },
      })
    }
  }, [searchTerm, replaceTerm])

  const handleReplaceAll = useCallback(() => {
    const view = viewRef.current
    if (!view || !searchTerm || !replaceTerm) return

    const content = view.state.doc.toString()
    const newContent = content.split(searchTerm).join(replaceTerm)
    
    view.dispatch({
      changes: { from: 0, to: content.length, insert: newContent },
    })
  }, [searchTerm, replaceTerm])

  // ---- 斜杠菜单处理 ----
  const handleSlashMenuSelect = useCallback((id: string) => {
    const view = viewRef.current
    if (!view) return
    const state = view.state.field(slashMenuState)

    // 计算要删除的范围（触发字符 + 搜索词）
    const cursor = view.state.selection.main.head
    const deleteFrom = state.from
    const deleteTo = cursor > state.from ? cursor : state.from

    // 执行删除触发字符+搜索词
    view.dispatch({
      changes: { from: deleteFrom, to: deleteTo, insert: '' },
      effects: slashMenuAction.of({ id, from: deleteFrom, to: deleteTo }),
    })

    setSlashMenuVisible(false)

    // 执行格式操作
    const { from: newFrom, to: newTo } = view.state.selection.main
    const selectedText = view.state.sliceDoc(newFrom, newTo)

    switch (id) {
      case 'bold': {
        const txt = selectedText || ''
        const insert = `**${txt}**`
        view.dispatch({ changes: { from: newFrom, to: newTo, insert }, selection: { anchor: newFrom + 2, head: newFrom + 2 + txt.length } }); break
      }
      case 'italic': {
        const txt = selectedText || ''
        const insert = `*${txt}*`
        view.dispatch({ changes: { from: newFrom, to: newTo, insert }, selection: { anchor: newFrom + 1, head: newFrom + 1 + txt.length } }); break
      }
      case 'strikethrough': {
        const txt = selectedText || ''
        const insert = `~~${txt}~~`
        view.dispatch({ changes: { from: newFrom, to: newTo, insert }, selection: { anchor: newFrom + 2, head: newFrom + 2 + txt.length } }); break
      }
      case 'inlineCode': {
        const txt = selectedText || ''
        const insert = `\`${txt}\``
        view.dispatch({ changes: { from: newFrom, to: newTo, insert }, selection: { anchor: newFrom + 1, head: newFrom + 1 + txt.length } }); break
      }
      case 'blockquote': view.dispatch({ changes: { from: newFrom, to: newTo, insert: '> ' }, selection: { anchor: newFrom + 2, head: newFrom + 2 } }); break
      case 'orderedList': view.dispatch({ changes: { from: newFrom, to: newTo, insert: '1. ' }, selection: { anchor: newFrom + 3, head: newFrom + 3 } }); break
      case 'unorderedList': view.dispatch({ changes: { from: newFrom, to: newTo, insert: '- ' }, selection: { anchor: newFrom + 2, head: newFrom + 2 } }); break
      case 'taskList': view.dispatch({ changes: { from: newFrom, to: newTo, insert: '- [ ] ' }, selection: { anchor: newFrom + 6, head: newFrom + 6 } }); break
      case 'heading1': view.dispatch({ changes: { from: newFrom, to: newTo, insert: '# ' }, selection: { anchor: newFrom + 2, head: newFrom + 2 } }); break
      case 'heading2': view.dispatch({ changes: { from: newFrom, to: newTo, insert: '## ' }, selection: { anchor: newFrom + 3, head: newFrom + 3 } }); break
      case 'heading3': view.dispatch({ changes: { from: newFrom, to: newTo, insert: '### ' }, selection: { anchor: newFrom + 4, head: newFrom + 4 } }); break
      case 'table': {
        // 只给表格骨架，不预填「列1/列2/列3」等占位内容
        view.dispatch({ changes: { from: newFrom, to: newTo, insert: '|  |  |  |\n| --- | --- | --- |\n|  |  |  |\n' }, selection: { anchor: newFrom + 2, head: newFrom + 2 } }); break
      }
      case 'link': view.dispatch({ changes: { from: newFrom, to: newTo, insert: '[]()' }, selection: { anchor: newFrom + 1, head: newFrom + 1 } }); break
      case 'image': view.dispatch({ changes: { from: newFrom, to: newTo, insert: '![]()' }, selection: { anchor: newFrom + 2, head: newFrom + 2 } }); break
      case 'codeBlock': {
        // 有选中内容：用代码块包裹（而不是替换掉）；无选中：插入空代码块。
        // ⚠️ 包裹时插入串不带首尾换行（会把原文档的换行顶出来 ⇒ 多出空行）。
        if (newTo > newFrom) {
          const txt = selectedText
          view.dispatch({ changes: { from: newFrom, to: newTo, insert: `\`\`\`\n${txt}\n\`\`\`` }, selection: { anchor: newFrom + 4, head: newFrom + 4 + txt.length } })
        } else {
          view.dispatch({ changes: { from: newFrom, to: newTo, insert: '\n```\n\n```\n' }, selection: { anchor: newFrom + 4, head: newFrom + 4 } })
        }
        break
      }
      case 'horizontalRule': {
        const edit = planHorizontalRule(view.state.doc.toString(), newFrom)
        view.dispatch({
          changes: { from: edit.from, to: edit.to, insert: edit.insert },
          selection: { anchor: edit.caret },
          scrollIntoView: true,
        })
        break
      }
      case 'columnBreak': {
        // 插入**分栏区间**（三条 *** = 2 栏的形状），光标落在第一个空档（左栏）。
        // 详见 lib/slides.ts 的 COLUMN_REGION_SNIPPET / COLUMN_REGION_CURSOR。
        const caret = newFrom + COLUMN_REGION_CURSOR
        view.dispatch({ changes: { from: newFrom, to: newTo, insert: COLUMN_REGION_SNIPPET }, selection: { anchor: caret, head: caret } })
        break
      }
      case 'footnote': insertFootnoteAtView(view); break
    }

    if (layoutRef.current !== 'visual') view.focus()
  }, [])

  const handleSlashMenuClose = useCallback(() => {
    const view = viewRef.current
    if (view) {
      view.dispatch({ effects: hideSlashMenu.of(undefined) })
    }
    setSlashMenuVisible(false)
  }, [])

  // 预览区划词监听：在 preview 或 split 模式下监听 selectionchange
  useEffect(() => {
    if (layout === 'source') return
    const container = previewScrollRef.current
    if (!container) return

    let pendingRaf = 0
    const onSelectionChange = () => {
      const sel = window.getSelection()
      if (!sel || sel.isCollapsed || !sel.rangeCount) {
        setSelToolbar((prev) => ({ ...prev, visible: false }))
        return
      }
      const range = sel.getRangeAt(0)
      // 检查选区是否在预览容器内
      if (!container.contains(range.commonAncestorContainer)) return
      const text = sel.toString()
      if (text.trim().length < 2) {
        setSelToolbar((prev) => ({ ...prev, visible: false }))
        return
      }
      if (pendingRaf) cancelAnimationFrame(pendingRaf)
      pendingRaf = requestAnimationFrame(() => {
        const rect = range.getBoundingClientRect()
        setSelToolbar({ visible: true, x: rect.left, y: rect.top, text, source: 'preview' })
      })
    }

    document.addEventListener('selectionchange', onSelectionChange)
    return () => {
      document.removeEventListener('selectionchange', onSelectionChange)
      if (pendingRaf) cancelAnimationFrame(pendingRaf)
    }
  }, [layout])

  /** 划词助手的「粘贴」：用剪贴板内容替换 CodeMirror 当前选区。 */
  const handleSelectionPaste = useCallback(async () => {
    try {
      const clipboard = await navigator.clipboard.readText()
      const view = viewRef.current
      if (!view || !clipboard) return
      const { from, to } = view.state.selection.main
      if (from === to) return
      view.dispatch({
        changes: { from, to, insert: clipboard },
        selection: { anchor: from + clipboard.length },
        scrollIntoView: true,
      })
      if (layoutRef.current !== 'visual') view.focus()
      setSelToolbar((prev) => ({ ...prev, visible: false }))
    } catch (e) {
      console.error('[selection-toolbar] paste failed:', e)
      onToast?.(translate(getCurrentLang(), 'editor.selectionPasteFailed'))
    }
  }, [onToast])

  return (
    <div className="editor-container h-full flex flex-col">
      <div className="flex-1 overflow-hidden flex relative">
        {/* 源码栏：永远挂载（折叠时只隐藏，不销毁）——撤销、搜索、块编辑都依赖它 */}
        <div
          ref={editorRef}
          data-animation={liveAnimationMode}
          data-cursor={cursorStyle}
          className="cm-editor-container"
          style={{
            flex: layout === 'split' ? '1 1 0%' : layout === 'source' ? '1 1 100%' : '0 0 0%',
            minHeight: 0,
            overflow: layout === 'visual' ? 'hidden' : 'visible',
            width: layout === 'visual' ? 0 : undefined,
            pointerEvents: layout === 'visual' ? 'none' : 'auto',
          }}
        />
        {/* 分割线 */}
        {layout === 'split' && <div style={{ width: 1, flexShrink: 0, background: 'var(--editor-border)' }} />}
        {/* 斜杠菜单 */}
        {slashMenuVisible && (
          <SlashMenu
            visible={slashMenuVisible}
            coords={slashMenuCoords}
            query={slashMenuQuery}
            onSelect={handleSlashMenuSelect}
            onClose={handleSlashMenuClose}
          />
        )}

        {/* 划词助手浮动工具栏 */}
        <SelectionToolbar
          visible={selToolbar.visible}
          x={selToolbar.x}
          y={selToolbar.y}
          text={selToolbar.text}
          source={selToolbar.source}
          onPasteSelected={selToolbar.source === 'editor' ? handleSelectionPaste : undefined}
        />

        {/* 可视化栏：永远挂载（导出/DOCX 高亮都读这份 .editor-content） */}
        <div
          ref={previewScrollRef}
          style={{
            flex: layout === 'split' ? '1 1 0%' : layout === 'visual' ? '1 1 100%' : '0 0 0%',
            minHeight: 0,
            overflow: 'auto',
            width: layout === 'source' ? 0 : undefined,
            pointerEvents: layout === 'source' ? 'none' : 'auto',
          }}
        >
          <PreviewPane content={content} currentTheme={currentTheme} onContentChange={onChange} onVisualCommit={handleVisualCommit} onVisualRestore={handleVisualRestore} enabledPlugins={enabledPlugins} pluginConfigs={pluginConfigs} onToast={onToast} themeRevision={themeRevision} />
        </div>

        {/* 正文列宽度拖拽手柄：默认隐藏，鼠标移到正文列边缘才渐显（见组件内注释）。
            并排（split）时两列各有各的居中列，一个手柄对不齐两处，故隐藏。 */}
        <ContentWidthHandles
          visible={layout !== 'split'}
          mode={layout}
          getContentEl={() => {
            // 源码栏走 CodeMirror 的 .cm-content；可视化栏走 PreviewPane 的 .editor-content。
            // 两者都常驻挂载（另一半只是 flex 0 隐藏），所以必须按当前布局挑。
            const host = layout === 'visual' ? previewScrollRef.current : editorRef.current
            return host?.querySelector<HTMLElement>(
              layout === 'visual' ? '.editor-content' : '.cm-content'
            ) ?? null
          }}
          getScrollEl={() => {
            // 源码栏的滚动条长在 .cm-scroller 上；可视化栏的滚动容器就是 previewScrollRef。
            if (layout === 'visual') return previewScrollRef.current
            return editorRef.current?.querySelector<HTMLElement>('.cm-scroller') ?? null
          }}
        />
      </div>

      {isSearchOpen && (
        <div className="flex items-center gap-2 px-4 py-2 bg-[var(--editor-surface)] border-t border-[var(--editor-border)]">
          <div className="flex items-center gap-2 flex-1">
            <Search size={14} className="text-[var(--sidebar-text)]" />
            <input
              ref={searchInputRef}
              type="text"
              placeholder={t('editor.searchPlaceholder')}
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') handleSearch()
                if (e.key === 'Escape') {
                  onSearchToggle?.()
                  setSearchTerm('')
                  setReplaceTerm('')
                }
              }}
              className="flex-1 px-2 py-1 bg-[var(--editor-bg)] border border-[var(--editor-border)] rounded text-sm text-[var(--editor-text)] outline-none focus:border-[var(--editor-accent)]"
            />
          </div>
          
          <button
            onClick={() => setIsReplaceOpen(!isReplaceOpen)}
            className={`p-1 rounded hover:bg-[var(--editor-hover)] ${isReplaceOpen ? 'bg-[var(--editor-hover)]' : ''}`}
            title={t('editor.replace')}
          >
            <ReplaceIcon size={14} />
          </button>
          
          <button onClick={handleSearchPrev} className="p-1 rounded hover:bg-[var(--editor-hover)]" title={t('editor.prev')}>
            <ChevronUp size={14} />
          </button>
          <button onClick={handleSearchNext} className="p-1 rounded hover:bg-[var(--editor-hover)]" title={t('editor.next')}>
            <ChevronDown size={14} />
          </button>
          <span className="text-xs text-[var(--sidebar-text)] tabular-nums min-w-[3em] text-center">
            {searchMatches > 0 ? `${searchIndex + 1}/${searchMatches}` : searchTerm ? '0/0' : ''}
          </span>
          
          <button
            onClick={() => {
              onSearchToggle?.()
              setSearchTerm('')
              setReplaceTerm('')
            }}
            className="p-1 rounded hover:bg-[var(--editor-hover)]"
          >
            <X size={14} />
          </button>
        </div>
      )}

      {isSearchOpen && isReplaceOpen && (
        <div className="flex items-center gap-2 px-4 py-2 bg-[var(--editor-surface)] border-t border-[var(--editor-border)]">
          <div className="flex items-center gap-2 flex-1">
            <Search size={14} className="text-[var(--sidebar-text)] opacity-0" />
            <input
              type="text"
              placeholder={t('editor.replacePlaceholder')}
              value={replaceTerm}
              onChange={(e) => setReplaceTerm(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') handleReplace()
                if (e.key === 'Escape') {
                  setIsReplaceOpen(false)
                  setReplaceTerm('')
                }
              }}
              className="flex-1 px-2 py-1 bg-[var(--editor-bg)] border border-[var(--editor-border)] rounded text-sm text-[var(--editor-text)] outline-none focus:border-[var(--editor-accent)]"
            />
          </div>
          
          <button
            onClick={handleReplace}
            className="px-3 py-1 text-sm bg-[var(--editor-surface)] border border-[var(--editor-border)] rounded hover:bg-[var(--editor-hover)]"
          >
            {t('editor.replaceOne')}
          </button>
          
          <button
            onClick={handleReplaceAll}
            className="px-3 py-1 text-sm bg-[var(--editor-surface)] border border-[var(--editor-border)] rounded hover:bg-[var(--editor-hover)]"
          >
            {t('editor.replaceAll')}
          </button>
        </div>
      )}
    </div>
  )
})

export default Editor
