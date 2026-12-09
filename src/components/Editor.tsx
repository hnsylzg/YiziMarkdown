import { useState, useEffect, useRef, useCallback, forwardRef, useImperativeHandle } from 'react'
import { EditorView, keymap, lineNumbers, drawSelection, highlightActiveLine, highlightActiveLineGutter } from '@codemirror/view'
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
import { type EditorLayout, isSourceOpen, isVisualOpen } from '../lib/editorLayout'
import { findOutlineByLine, computeOutlineItems } from '../lib/headingId'
import { numberOrderedLines } from '../lib/listFormat'
import { listIndentMore, listIndentLess } from '../lib/listIndent'
import { sourceMonoExtension } from '../lib/cm-source-mono'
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
import type { SelectionFormatAction, SelectionFormatId } from '../lib/selectionFormats'
import { detectSelectionFormats } from '../lib/selectionFormatState'
import { isRangeStillValid, type DiffLine } from '../lib/inlineAI'
import { findUniqueRange, pruneHistory, resolveDocKey, withHistory, type InlineAIHistoryRecord } from '../lib/inlineAIHistory'
import { inlineDiffField, setInlineDiff } from '../lib/cm-inline-diff'
import { frontMatterField, frontMatterLines } from '../lib/cm-frontmatter'
import { headingFoldExtension } from '../lib/cm-heading-fold'
import { slashMenuExtension, slashMenuState, showSlashMenu, hideSlashMenu, slashMenuAction } from '../lib/cm-slash-menu'
import { liveEditExtension } from '../lib/cm-live-render'
import { liveThemeChanged } from '../lib/cm-live-blocks'
import { COLUMN_REGION_SNIPPET, COLUMN_REGION_CURSOR } from '../lib/slides'
import { selectionToolbarExtension, type SelectionToolbarInfo } from '../lib/cm-selection-toolbar'
import SlashMenu from './SlashMenu'
import SelectionToolbar from './SelectionToolbar'
import InlineAIPanel from './InlineAIPanel'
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
  /** 在光标处打开文档内 AI 创作浮层（工具栏按钮 / 双击 Ctrl） */
  openAIWrite: () => void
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
  /** App 级浮层（设置 / 快捷键 / 演示 / 阅读 / 导出等）打开时，收起划词浮栏 */
  suppressSelectionToolbar?: boolean
}



function buildEditorTheme(
  fontFamily: string,
  fontSize: string,
  lineHeight: string,
  cursorStyle: 'text' | 'bold',
  liveContent = false,
): Extension {
  // 源码栏用「编辑器字体 / 字号 / 行高」，实时编辑栏用「预览字体 / 字号 / 行高」；
  // 两者都由 App.tsx 写变量。实时栏与预览保持同一套正文规格，才是所见即所得。
  const contentFont = `var(--font-${liveContent ? 'preview' : 'editor'}, ${fontFamily})`
  const contentFontSize = liveContent
    ? `var(--preview-font-size, ${fontSize})`
    : `var(--font-size-base, ${fontSize})`
  const contentLineHeight = liveContent
    ? `var(--preview-line-height, ${lineHeight})`
    : `var(--line-height, ${lineHeight})`
  // 实时栏内的 widget（公式行 / HTML 块等）也要跟随同一行高；
  // 它们不能直接读 --line-height（那是源码栏的设置）。
  const liveLineHeightVar = { '--live-line-height': contentLineHeight }
  return EditorView.theme({
    '&.cm-editor': {
      height: '100%',
    },
    '.cm-scroller': {
      overflow: 'auto',
    },
    '&': {
      fontSize: contentFontSize,
      fontFamily: contentFont,
      lineHeight: contentLineHeight,
      ...(liveContent ? liveLineHeightVar : {}),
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
      lineHeight: liveContent
        ? 'var(--live-line-height, var(--line-height, 1.8))'
        : 'var(--line-height, 1.8)',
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

const Editor = forwardRef<EditorRef, EditorProps>(({ content, onChange, onSearchToggle, isSearchOpen: externalSearchOpen, layout: externalLayout, onCursorChange, onToast, themeRevision = 0, suppressSelectionToolbar = false }, ref) => {
  const { t } = useI18n()

  const workspaceRef = useRef<HTMLDivElement>(null)
  const sourcePaneRef = useRef<HTMLDivElement>(null)
  const livePaneRef = useRef<HTMLDivElement>(null)
  const [splitRatio, setSplitRatio] = useState(0.5)
  const [splitterDragging, setSplitterDragging] = useState(false)
  /** 中间分隔线的宽度：两栏和分栏比例都按它计算 */
  const SPLITTER_PX = 7
  const editorRef = useRef<HTMLDivElement>(null)
  const viewRef = useRef<EditorView | null>(null)
  // 可视化栏 = 旧实时编辑器（CodeMirror + live widgets）；源码栏与它各一份 EditorView。
  const liveEditorRef = useRef<HTMLDivElement>(null)
  const liveViewRef = useRef<EditorView | null>(null)
  const liveReadyRef = useRef(false)
  const [liveReady, setLiveReady] = useState(false)
  const exportPreviewRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (exportPreviewRef.current) {
      (exportPreviewRef.current as HTMLElement & { inert: boolean }).inert = true
    }
  }, [])
  const liveThemeCompartment = useRef(new Compartment()).current
  const liveWrapCompartment = useRef(new Compartment()).current
  const liveSpellCompartment = useRef(new Compartment()).current
  // 外部内容同步到某个视图时，压住它的 onChange，避免把同步当成用户输入。
  const applyingExternalRef = useRef(false)
  // 分栏时工具栏/搜索/撤销应该作用在最后聚焦的那一栏。
  const activePaneRef = useRef<'source' | 'visual'>('visual')
  const [internalSearchOpen, setInternalSearchOpen] = useState(false)
  const isSearchOpen = externalSearchOpen !== undefined ? externalSearchOpen : internalSearchOpen
  const [searchTerm, setSearchTerm] = useState('')
  const [replaceTerm, setReplaceTerm] = useState('')
  const [isReplaceOpen, setIsReplaceOpen] = useState(false)
  const searchInputRef = useRef<HTMLInputElement>(null)
  const [searchMatches, setSearchMatches] = useState<number>(0)
  const [searchIndex, setSearchIndex] = useState<number>(-1)
  const { fontFamily, previewFontFamily, fontSize, previewFontSize, lineHeight, previewLineHeight, currentTheme, showLineNumbers, wordWrap, spellCheck, liveAnimationMode, cursorStyle, mouseSpotlight, enabledPlugins, pluginConfigs, inlineAIShortcut, diagramAlign } = useSettingsStore()
  const layout = externalLayout ?? 'visual'
  const sourceOpen = isSourceOpen(layout)
  const visualOpen = isVisualOpen(layout)
  // 长生命周期的闭包（初始化 effect / 无依赖 useCallback）读 ref，避免拿到初始布局。
  const layoutRef = useRef<EditorLayout>('visual')
  layoutRef.current = layout
  const [slashMenuVisible, setSlashMenuVisible] = useState(false)
  const [slashMenuCoords, setSlashMenuCoords] = useState({ left: 0, top: 0, bottom: 0 })
  const [slashMenuQuery, setSlashMenuQuery] = useState('')
  const [selToolbar, setSelToolbar] = useState<SelectionToolbarInfo & { visible: boolean; formats: SelectionFormatId[] }>({
    visible: false, x: 0, y: 0, text: '', from: 0, to: 0, source: 'editor', formats: [],
  })
  /** 浮栏最近一次显示的毫秒时间戳：用于忽略松手后紧跟着的收尾滚动 */
  const lastShowAtRef = useRef(0)
  /** 格式条动作的时间戳：这类选区/文档变化不应该把浮栏收起来 */
  const formatActionAtRef = useRef(0)
  /** 供只创建一次的 CM updateListener 读取浮栏可见性 */
  const selToolbarVisibleRef = useRef(false)

  /** 文档内 AI：当前要改写的选区快照（null = 浮层关闭）；create 模式没有选区 */
  const [inlineAI, setInlineAI] = useState<{
    text: string
    from: number
    to: number
    x: number
    y: number
    baseY: number
    boundLeft: number
    boundRight: number
    mode: 'rewrite' | 'create'
    /** 划词技能直通：技能名 / 提示词 / 自动执行 */
    skillName?: string
    skillPrompt?: string
    initialInstruction?: string
    autoRun?: boolean
  } | null>(null)

  // 文档键：AI 会话历史按它归档（remote > path > tab，与编辑器去重同一套约定）
  const docKey = useEditorStore((s) => resolveDocKey(s.tabs.find((t) => t.id === s.activeTabId)))

  // 启动后裁剪一次历史（TTL / 单文档与全局上限 / 孤儿 tab 键）
  const historyPrunedRef = useRef(false)
  useEffect(() => {
    if (historyPrunedRef.current) return
    historyPrunedRef.current = true
    const ids = new Set(useEditorStore.getState().tabs.map((t) => t.id))
    withHistory((s) => pruneHistory(s, { activeTabIds: ids }))
  }, [])

  useEffect(() => {
    selToolbarVisibleRef.current = selToolbar.visible
  }, [selToolbar.visible])

  /** 滚动 / 尺寸变化 / 点外 / 浮层打开时自动收起划词浮栏 */
  useEffect(() => {
    if (!selToolbar.visible) return
    const hide = () => setSelToolbar((prev) => (prev.visible ? { ...prev, visible: false } : prev))

    // 松手瞬间 CodeMirror 可能还在做收尾滚动，短暂忽略，避免刚出现就被收起
    const onScroll = () => {
      if (Date.now() - lastShowAtRef.current < 150) return
      hide()
    }
    const onResize = () => hide()
    // 浮栏自身的按钮、编辑器正文、预览正文都算「在选区内」
    const inSelectionSurface = (target: EventTarget | null) =>
      !!(target as Element | null)?.closest?.(
        '.selection-toolbar, .cm-editor, .inline-ai-panel',
      )
    const onPointerDown = (e: PointerEvent) => {
      if (!inSelectionSurface(e.target)) hide()
    }
    const onFocusIn = (e: FocusEvent) => {
      if (!inSelectionSurface(e.target)) hide()
    }
    window.addEventListener('scroll', onScroll, true)
    window.addEventListener('resize', onResize)
    document.addEventListener('pointerdown', onPointerDown, true)
    document.addEventListener('focusin', onFocusIn, true)
    return () => {
      window.removeEventListener('scroll', onScroll, true)
      window.removeEventListener('resize', onResize)
      document.removeEventListener('pointerdown', onPointerDown, true)
      document.removeEventListener('focusin', onFocusIn, true)
    }
  }, [selToolbar.visible])

  // 打开搜索面板 / 斜杠菜单 / App 级弹窗时收起浮栏（快捷键打开的弹窗不产生 pointerdown）
  useEffect(() => {
    if (!(suppressSelectionToolbar || isSearchOpen || slashMenuVisible)) return
    setSelToolbar((prev) => (prev.visible ? { ...prev, visible: false } : prev))
  }, [suppressSelectionToolbar, isSearchOpen, slashMenuVisible])
  const lineNumbersCompartment = useRef(new Compartment()).current
  const lineWrappingCompartment = useRef(new Compartment()).current
  const themeCompartment = useRef(new Compartment()).current
  const spellCheckCompartment = useRef(new Compartment()).current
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

  // ---- 两栏同步滚动 / 大纲跟随（source CM ↔ live CM） ----
  // 两栏都是同一份文档的 CodeMirror：用「视口顶部行」对齐。
  // 直接写 scrollTop（而不是 scrollIntoView）避免两栏行高不同时的反馈漂移。
  const topLineOf = useCallback((view: EditorView): number => {
    const block = view.lineBlockAtHeight(view.scrollDOM.scrollTop + 1)
    return view.state.doc.lineAt(block.from).number
  }, [])

  const scrollViewToLine = useCallback((view: EditorView, line: number): void => {
    const safe = Math.max(1, Math.min(line, view.state.doc.lines))
    const block = view.lineBlockAt(view.state.doc.line(safe).from)
    view.scrollDOM.scrollTop = block.top
  }, [])

  const reportOutlineAt = useCallback((view: EditorView, line: number) => {
    const item = findOutlineByLine(getOutlineItems(view.state.doc.toString()), line)
    useEditorStore.getState().setActiveHeadingId(item?.id ?? null)
  }, [getOutlineItems])

  // 并排：滚一栏带动另一栏；两栏都是 CodeMirror，行号一一对应。
  useEffect(() => {
    scrollCleanupRef.current?.()
    if (layout !== 'split' || !liveReady) {
      scrollCleanupRef.current = null
      return
    }
    const source = viewRef.current
    const live = liveViewRef.current
    if (!source || !live) { scrollCleanupRef.current = null; return }
    const sourceScroll = source.scrollDOM
    const liveScroll = live.scrollDOM

    const intentEvents = ['wheel', 'pointerdown', 'touchstart', 'keydown'] as const
    const markActive = (which: 'editor' | 'preview') => {
      activeScrollPaneRef.current = which
      spySuppressUntilRef.current = 0
      if (activeScrollTimerRef.current) clearTimeout(activeScrollTimerRef.current)
      activeScrollTimerRef.current = setTimeout(() => { activeScrollPaneRef.current = null }, 250)
    }
    const onSourceIntent = () => markActive('editor')
    const onLiveIntent = () => markActive('preview')
    for (const ev of intentEvents) {
      sourceScroll.addEventListener(ev, onSourceIntent, { passive: true })
      liveScroll.addEventListener(ev, onLiveIntent, { passive: true })
    }

    const onSourceScroll = () => {
      if (syncGuardRef.current || activeScrollPaneRef.current === 'preview') return
      if (Date.now() < spySuppressUntilRef.current) return
      const line = topLineOf(source)
      reportOutlineAt(source, line)
      syncGuardRef.current = true
      scrollViewToLine(live, line)
      requestAnimationFrame(() => { syncGuardRef.current = false })
    }
    const onLiveScroll = () => {
      if (syncGuardRef.current || activeScrollPaneRef.current === 'editor') return
      if (Date.now() < spySuppressUntilRef.current) return
      const line = topLineOf(live)
      reportOutlineAt(live, line)
      syncGuardRef.current = true
      scrollViewToLine(source, line)
      requestAnimationFrame(() => { syncGuardRef.current = false })
    }
    sourceScroll.addEventListener('scroll', onSourceScroll, { passive: true })
    liveScroll.addEventListener('scroll', onLiveScroll, { passive: true })

    scrollCleanupRef.current = () => {
      sourceScroll.removeEventListener('scroll', onSourceScroll)
      liveScroll.removeEventListener('scroll', onLiveScroll)
      for (const ev of intentEvents) {
        sourceScroll.removeEventListener(ev, onSourceIntent)
        liveScroll.removeEventListener(ev, onLiveIntent)
      }
      if (activeScrollTimerRef.current) clearTimeout(activeScrollTimerRef.current)
    }
  }, [layout, liveReady, topLineOf, scrollViewToLine, reportOutlineAt])

  // 单栏：大纲跟随当前栏滚动
  useEffect(() => {
    if (layout === 'split') return
    const view = layout === 'visual' ? liveViewRef.current : viewRef.current
    if (!view) return
    const scroller = view.scrollDOM
    const onScroll = () => {
      if (syncGuardRef.current) return
      if (Date.now() < spySuppressUntilRef.current) return
      reportOutlineAt(view, topLineOf(view))
    }
    scroller.addEventListener('scroll', onScroll, { passive: true })
    return () => scroller.removeEventListener('scroll', onScroll)
  }, [layout, liveReady, reportOutlineAt, topLineOf])

  // 布局切换：把新出现的栏对齐到当前阅读行。
  const prevLayoutRef = useRef(layout)
  useEffect(() => {
    const prev = prevLayoutRef.current
    prevLayoutRef.current = layout
    if (prev === layout || !liveReady) return
    const source = viewRef.current
    const live = liveViewRef.current
    const prevView = prev === 'visual'
      ? live
      : prev === 'source'
        ? source
        : activePaneRef.current === 'visual' ? live : source
    if (!prevView) return
    const atTop = prevView.scrollDOM.scrollTop <= 1
    const savedLine = atTop ? 1 : topLineOf(prevView)

    // 只定位**新显示**的栏；收起一栏时另一栏本来就在原位，不能再滚一次。
    const sourceWasVisible = prev !== 'visual'
    const liveWasVisible = prev !== 'source'
    const sourceVisible = layout !== 'visual'
    const liveVisible = layout !== 'source'
    const applyTo = (view: EditorView | null) => {
      if (!view) return
      if (atTop) view.scrollDOM.scrollTop = 0
      else scrollViewToLine(view, savedLine)
    }
    syncGuardRef.current = true
    if (sourceVisible && !sourceWasVisible) applyTo(source)
    if (liveVisible && !liveWasVisible) applyTo(live)
    requestAnimationFrame(() => { syncGuardRef.current = false })
  }, [layout, liveReady, topLineOf, scrollViewToLine])

  // 布局切换后 CodeMirror 的宽度从 0 恢复到可见：下一帧重测一次，避免点击坐标/滚动沿用隐藏时的尺寸。
  useEffect(() => {
    const views = [viewRef.current, liveViewRef.current].filter((v): v is EditorView => !!v)
    const ids = views.map((v) => requestAnimationFrame(() => v.requestMeasure()))
    return () => ids.forEach((id) => cancelAnimationFrame(id))
  }, [layout])

  // 收起的栏必须彻底退出键盘/辅助技术可达性：
  // 只改宽度和 display 不够 —— 隐藏的 CodeMirror 仍可被 view.focus() 聚焦，
  // 用户会在看不见光标的情况下继续改文档。inert 加在编辑器容器上，
  // 而不是整栏上：收起后那条窄边的「展开」按钮必须仍然可以点。
  useEffect(() => {
    const source = editorRef.current
    const live = liveEditorRef.current
    if (source) (source as HTMLElement & { inert: boolean }).inert = !sourceOpen
    if (live) (live as HTMLElement & { inert: boolean }).inert = !visualOpen
    const active = document.activeElement as HTMLElement | null
    if (!sourceOpen && source && active && source.contains(active)) active.blur()
    if (!visualOpen && live && active && live.contains(active)) active.blur()
    if (layout !== 'split') activePaneRef.current = sourceOpen ? 'source' : 'visual'
  }, [layout, sourceOpen, visualOpen])

  /** 当前应该接收工具栏 / 搜索 / 撤销的视图（并排时看最后聚焦的一栏）。 */
  const activeView = useCallback((): EditorView | null => {
    const currentLayout = layoutRef.current
    if (currentLayout === 'source') return viewRef.current
    if (currentLayout === 'visual') return liveViewRef.current ?? viewRef.current
    return activePaneRef.current === 'visual'
      ? (liveViewRef.current ?? viewRef.current)
      : (viewRef.current ?? liveViewRef.current)
  }, [])

  /* ---------- 文档内 AI（划词改写 / 光标处创作） ---------- */

  /** 星芒点击：收起划词工具栏，打开改写浮层 */
  const handleAskAI = useCallback((selection: { text: string; from: number; to: number }) => {
    const view = activeView()
    if (!view) return
    setSelToolbar((prev) => ({ ...prev, visible: false }))
    // 坐标直接从 CodeMirror 取，保证与当前选区一致（不依赖工具栏上一次的落点）。
    const start = view.coordsAtPos(selection.from)
    const end = view.coordsAtPos(selection.to)
    const content = view.contentDOM.getBoundingClientRect()
    const anchorY = end?.bottom ?? start?.bottom ?? content.top + 40
    setInlineAI({
      ...selection,
      mode: 'rewrite',
      x: start?.left ?? content.left + 16,
      // 锚在选区末尾下方，避免默认盖住刚选中的第一行
      y: anchorY,
      baseY: anchorY,
      boundLeft: content.left,
      boundRight: content.right,
    })
  }, [activeView])

  /** 划词技能（delivery = inline）：带上技能提示词直接打开改写浮层并自动执行 */
  const handleInlineSkill = useCallback((payload: { text: string; from: number; to: number; name: string; prompt: string }) => {
    const view = activeView()
    if (!view) return
    setSelToolbar((prev) => ({ ...prev, visible: false }))
    const start = view.coordsAtPos(payload.from)
    const end = view.coordsAtPos(payload.to)
    const content = view.contentDOM.getBoundingClientRect()
    const anchorY = end?.bottom ?? start?.bottom ?? content.top + 40
    setInlineAI({
      text: payload.text,
      from: payload.from,
      to: payload.to,
      mode: 'rewrite',
      x: start?.left ?? content.left + 16,
      y: anchorY,
      baseY: anchorY,
      boundLeft: content.left,
      boundRight: content.right,
      skillName: payload.name,
      skillPrompt: payload.prompt,
      initialInstruction: payload.prompt,
      autoRun: true,
    })
  }, [activeView])

  /** 双击 Ctrl / 工具栏按钮：在光标处按指令创作（无选区模式） */
  const openInlineAICreate = useCallback(() => {
    const view = activeView()
    if (!view) return
    const head = view.state.selection.main.head
    const coords = view.coordsAtPos(head)
    const content = view.contentDOM.getBoundingClientRect()
    const anchorY = coords?.bottom ?? content.top + 40
    setSelToolbar((prev) => ({ ...prev, visible: false }))
    setInlineAI({
      mode: 'create',
      text: '',
      from: head,
      to: head,
      x: coords?.left ?? content.left + 16,
      y: anchorY,
      baseY: anchorY,
      boundLeft: content.left,
      boundRight: content.right,
    })
  }, [activeView])

  const clearInlineDiff = useCallback(() => {
    for (const view of [viewRef.current, liveViewRef.current]) {
      if (view) view.dispatch({ effects: setInlineDiff.of(null) })
    }
  }, [])

  const closeInlineAI = useCallback(() => {
    clearInlineDiff()
    setInlineAI(null)
    // 关掉浮层后把焦点还给正文，避免下一次快捷键落在已卸载的输入框上
    activeView()?.focus()
  }, [clearInlineDiff, activeView])

  // 文档内 AI 的快捷键：双击 Ctrl 打开 / 收起（设置里可关）。
  // 快捷键是 toggle：浮层没开就打开；已经打开就收起 —— 不要求用户先去按 Esc。
  // 浮层打开时焦点在浮层输入框里，所以「焦点在正文」的限制只对打开时生效。
  useEffect(() => {
    if (inlineAIShortcut === 'off') return
    const inlineAIOpen = inlineAI !== null
    let lastCtrl = 0
    const toggleInlineAI = () => {
      if (inlineAIOpen) closeInlineAI()
      else openInlineAICreate()
    }
    const onKeyDown = (e: KeyboardEvent) => {
      const views = [viewRef.current, liveViewRef.current].filter((v): v is EditorView => !!v)
      if (!views.length) return
      // 打开时要求焦点在正文；收起时允许焦点在正文或浮层输入框里（浮层是 portal 到 body 的）
      const active = document.activeElement
      const focusInEditor = !!active && views.some((v) => v.dom.contains(active))
      const focusInPanel = !!active && (active as Element).closest?.('.inline-ai-panel') != null
      if (!focusInEditor && !(inlineAIOpen && focusInPanel)) { lastCtrl = 0; return }

      // 双击 Ctrl：只认单独的 Ctrl 连按，任何其他按键都会打断（避免和 Ctrl+C 等组合冲突）
      if (e.key !== 'Control' || e.repeat) { lastCtrl = 0; return }
      const now = Date.now()
      if (now - lastCtrl <= 420) {
        lastCtrl = 0
        toggleInlineAI()
      } else {
        lastCtrl = now
      }
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [inlineAIShortcut, inlineAI, openInlineAICreate, closeInlineAI])

  /** 对比原文：把 diff 交给编辑器在正文里就地展示；面板下移到 diff 卡片下方 */
  const handleInlineDiff = useCallback((lines: DiffLine[] | null) => {
    const view = activeView()
    if (!view) return
    if (!lines || !inlineAI) {
      view.dispatch({ effects: setInlineDiff.of(null) })
      if (inlineAI) setInlineAI((prev) => (prev ? { ...prev, y: prev.baseY } : prev))
      return
    }
    view.dispatch({ effects: setInlineDiff.of({ from: inlineAI.from, to: inlineAI.to, lines }) })
    requestAnimationFrame(() => {
      const rect = view.dom.querySelector('.cm-inline-diff')?.getBoundingClientRect()
      if (!rect) return
      setInlineAI((prev) => (prev ? { ...prev, y: rect.bottom + 8 } : prev))
    })
  }, [inlineAI, activeView])

  /**
   * 把 AI 结果写回正文。
   * - 替换：先校验选区内容没被改动；改动过则降级为「插入到选区末尾」，避免错位覆盖
   * - 插入：落到选区末尾，按块级补空行
   * 返回是否真的写入了文档。
   */
  const applyInlineAI = useCallback((kind: 'replace' | 'insert', text: string): boolean => {
    const view = activeView()
    const sel = inlineAI
    if (!view || !sel) return false
    const doc = view.state.doc.toString()
    const current = doc.slice(sel.from, sel.to)

    if (sel.mode === 'create') {
      // 光标处创作：直接插到快照里的光标位置
      const pos = Math.min(sel.to, doc.length)
      view.dispatch({
        changes: { from: pos, to: pos, insert: text },
        selection: { anchor: pos + text.length },
        scrollIntoView: true,
      })
      view.focus()
      clearInlineDiff()
      setInlineAI(null)
      const lang = getCurrentLang()
      onToast?.(`${translate(lang, 'aiInline.applied')} · ${translate(lang, 'aiInline.undoHint')}`)
      return true
    }

    if (kind === 'replace' && isRangeStillValid(sel.text, current)) {
      view.dispatch({
        changes: { from: sel.from, to: sel.to, insert: text },
        selection: { anchor: sel.from + text.length },
        scrollIntoView: true,
      })
    } else {
      // 插入到「选区末尾所在行」的下一段，避免从句子中间把原文劈开
      const lineEnd = doc.indexOf('\n', sel.to)
      const pos = lineEnd === -1 ? doc.length : lineEnd
      const prefix = lineEnd === -1
        ? (doc.endsWith('\n') ? '\n' : '\n\n')
        : '\n\n'
      const insert = `${prefix}${text}`
      view.dispatch({
        changes: { from: pos, to: pos, insert },
        selection: { anchor: pos + insert.length },
        scrollIntoView: true,
      })
    }
    view.focus()
    clearInlineDiff()
    // 浮层正好压在写回位置上方，不关掉会挡住结果，也让人误以为撤销无效
    setInlineAI(null)
    const lang = getCurrentLang()
    onToast?.(`${translate(lang, 'aiInline.applied')} · ${translate(lang, 'aiInline.undoHint')}`)
    return true
  }, [clearInlineDiff, inlineAI, onToast, activeView])

  /**
   * 把会话历史里的结果写回正文。存储的 from/to 不可信（文档可能已被外部修改），
   * 一律按「选区原文在全文里唯一命中」判定：
   * - 唯一命中 → 替换该处（最符合直觉：原文还在，用新结果换掉）；
   * - 多处 / 未命中 / 创作记录 → 插到光标所在行的下一段，并提示降级。
   */
  const applyInlineAIHistory = useCallback((record: InlineAIHistoryRecord): boolean => {
    const view = activeView()
    if (!view || !record.result) return false
    const doc = view.state.doc.toString()
    const lang = getCurrentLang()
    const range = record.originalSelection ? findUniqueRange(doc, record.originalSelection) : null

    if (range) {
      view.dispatch({
        changes: { from: range.from, to: range.to, insert: record.result },
        selection: { anchor: range.from + record.result.length },
        scrollIntoView: true,
      })
      view.focus()
      onToast?.(`${translate(lang, 'aiInline.applied')} · ${translate(lang, 'aiInline.undoHint')}`)
      return true
    }

    // 降级：插到光标所在行的下一段（与「插入到下方」同一落点约定）
    const pos = Math.min(view.state.selection.main.head, doc.length)
    const lineEnd = doc.indexOf('\n', pos)
    const at = lineEnd === -1 ? doc.length : lineEnd
    const prefix = pos === 0
      ? ''
      : lineEnd === -1
        ? (doc.endsWith('\n') ? '\n' : '\n\n')
        : '\n\n'
    const insert = `${prefix}${record.result}`
    view.dispatch({
      changes: { from: at, to: at, insert },
      selection: { anchor: at + insert.length },
      scrollIntoView: true,
    })
    view.focus()
    onToast?.(
      record.originalSelection
        ? translate(lang, 'aiInline.historyApplyFallback')
        : `${translate(lang, 'aiInline.applied')} · ${translate(lang, 'aiInline.undoHint')}`,
    )
    return true
  }, [onToast, activeView])

  // 切换布局后浮层失去锚点，直接关闭（生成中的请求由浮层卸载时取消）
  useEffect(() => {
    clearInlineDiff()
    setInlineAI(null)
  }, [layout, clearInlineDiff])

  /** 划词格式条动作 → 编辑器命令（与主格式工具栏共用 insertMarkdown） */
  const applySelectionFormat = useCallback((action: SelectionFormatAction) => {
    formatActionAtRef.current = Date.now()
    if (action.kind === 'link') {
      // 链接：把选中文字包成 `[文字](url)` 并选中 url
      const view = activeView()
      if (!view) return
      const { from, to } = view.state.selection.main
      const text = view.state.sliceDoc(from, to)
      const insert = `[${text}](url)`
      const urlStart = from + insert.indexOf('](') + 2
      view.dispatch({
        changes: { from, to, insert },
        selection: { anchor: urlStart, head: urlStart + 3 },
      })
      view.focus()
      return
    }
    if (action.markdown === '\n```\n\n```\n') {
      const view = activeView()
      if (!view) return
      const { from, to } = view.state.selection.main
      if (to > from) {
        const txt = view.state.sliceDoc(from, to)
        const insert = `\`\`\`\n${txt}\n\`\`\``
        view.dispatch({
          changes: { from, to, insert },
          selection: { anchor: from + 4, head: from + 4 + txt.length },
        })
      } else {
        const insert = '\n```\n\n```\n'
        view.dispatch({
          changes: { from, to, insert },
          selection: { anchor: from + 4, head: from + 4 },
        })
      }
      view.focus()
      return
    }
    // insertMarkdown 由 ref 暴露，用 ref 自身调用会因闭包拿到旧实现；这里直接走同一个视图。
    const view = activeView()
    if (!view) return
    const { from, to } = view.state.selection.main
    const selectedText = view.state.sliceDoc(from, to)
    const markdown = action.markdown
    const mode = action.mode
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
        const prefixed = lines.map((l) => `${markdown}${l}`).join('\n')
        insertText = prefixed
        newFrom = from + markdown.length
        newTo = from + prefixed.length
      } else {
        insertText = markdown
        newFrom = from + markdown.length
        newTo = from + markdown.length
      }
    } else if (mode === 'ordered') {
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
    } else {
      insertText = markdown
      newFrom = from + markdown.length
      newTo = from + markdown.length
    }
    view.dispatch({
      changes: { from, to, insert: insertText },
      selection: { anchor: newFrom, head: newTo },
    })
    view.focus()
  }, [activeView])

  useImperativeHandle(ref, () => ({
    replaceContent: (markdown: string) => {
      for (const target of [viewRef.current, liveViewRef.current]) {
        if (target) syncViewToContent(target, markdown)
      }
    },
    insertMarkdown: (markdown: string, mode?: 'wrap' | 'prefix' | 'ordered' | 'link' | 'tag' | 'block') => {
      formatActionAtRef.current = Date.now()
      const view = activeView()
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
      const view = activeView()
      if (!view) return
      // 按行计算（而不是往光标处硬塞 '\n---\n'），避免多出空段 / 把上一行变成 setext 标题
      const edit = planHorizontalRule(view.state.doc.toString(), view.state.selection.main.head)
      view.dispatch({
        changes: { from: edit.from, to: edit.to, insert: edit.insert },
        selection: { anchor: edit.caret },
        scrollIntoView: true,
      })
      view.focus()
    },
    insertCodeBlock: () => {
      const view = activeView()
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
      view.focus()
    },
    insertFootnote: () => {
      const view = activeView()
      if (!view) return
      insertFootnoteAtView(view)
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
      syncGuardRef.current = true
      const scrollToLine = (target: EditorView, select: boolean) => {
        const doc = target.state.doc
        const lineNum = Math.max(1, Math.min(line, doc.lines))
        const lineObj = doc.line(lineNum)
        target.dispatch({
          ...(select ? { selection: { anchor: lineObj.from } } : {}),
          effects: EditorView.scrollIntoView(lineObj.from, { y: 'center' }),
        })
      }
      const target = activeView()
      if (target) {
        scrollToLine(target, true)
        target.focus()
      }
      // 并排时另一栏也滚到同一行；单栏布局下另一栏是收起的，不必动
      if (layout === 'split') {
        const other = target === viewRef.current ? liveViewRef.current : viewRef.current
        if (other) scrollToLine(other, false)
      }
      requestAnimationFrame(() => { syncGuardRef.current = false })
      useEditorStore.getState().setActiveHeadingId(id)
    },
    getScrollDoms: () => ({
      editor: viewRef.current?.scrollDOM ?? null,
      preview: liveViewRef.current?.scrollDOM ?? null,
    }),
    undo: () => {
      const view = activeView()
      if (view) {
        undo({ state: view.state, dispatch: view.dispatch })
        view.focus()
      }
    },
    redo: () => {
      const view = activeView()
      if (view) {
        redo({ state: view.state, dispatch: view.dispatch })
        view.focus()
      }
    },
    focus: () => {
      activeView()?.focus()
    },
    openAIWrite: () => {
      openInlineAICreate()
    },
  }))

  /**
   * 富文本 / 图片粘贴：源码栏与实时栏共用同一套转换。
   * 捕获阶段执行；普通纯文本交给 CodeMirror 自己处理。
   */
  const handleEditorPaste = useCallback((view: EditorView, e: ClipboardEvent) => {
    const cd = e.clipboardData
    if (!cd) return
    const target = e.target as Node | null
    if (target && !view.contentDOM.contains(target)) return

    const insertAtCursor = (markdown: string) => {
      const { from, to } = view.state.selection.main
      const insertAt = Math.min(from, view.state.doc.length)
      const removeTo = Math.min(to, view.state.doc.length)
      const insert = planPasteInsert(view.state.doc.toString(), insertAt, removeTo, markdown)
      if (!insert) return
      const trailingNewlines = insert.length - insert.replace(/\n+$/g, '').length
      const caret = insertAt + insert.length - trailingNewlines
      view.dispatch({
        changes: { from: insertAt, to: removeTo, insert },
        selection: { anchor: caret },
        userEvent: 'input.paste',
        scrollIntoView: true,
      })
      view.focus()
    }

    const pasteImageFiles = async (files: File[]) => {
      const tab = useEditorStore.getState().currentTab()
      const docPath = tab?.filePath ?? null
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

    e.preventDefault()
    e.stopPropagation()

    const run = async (text: string) => {
      let md = text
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
  }, [onToast])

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
        // 源码栏：行首空白与 Markdown 标记用等宽（正文保持编辑器字体，像 Typora）
        sourceMonoExtension(),
        drawSelection(),
        indentOnInput(),
        bracketMatching(),
        autocompletion(),
        spellCheckCompartment.of(EditorView.contentAttributes.of({ spellcheck: spellCheck ? 'true' : 'false' })),
        highlightActiveLine(),
        highlightActiveLineGutter(),
        highlightSelectionMatches(),
        codeFolding(),
        keymap.of(foldKeymap),
        headingFoldExtension,
        search(),
        slashMenuExtension(),
        inlineDiffField,
        selectionToolbarExtension(
          (info) => {
            lastShowAtRef.current = Date.now()
            const v = viewRef.current
            const formats = v && info.source === 'editor'
              ? detectSelectionFormats(v.state.doc.toString(), info.from, info.to)
              : []
            setSelToolbar({ ...info, visible: true, formats })
          },
          () => setSelToolbar((prev) => (prev.visible ? { ...prev, visible: false } : prev)),
          // 点格式条会改动正文与选区，但浮栏要留在原地（否则会闪一下再弹回来）
          () => Date.now() - formatActionAtRef.current < 500,
        ),
        EditorView.updateListener.of((update) => {
          if (!update.docChanged && !update.selectionSet && update.transactions.length === 0) return
          // 浮栏可见时，正文/选区一变就重新推导「已应用格式」（点格式条、撤销、手改标记都覆盖）
          if (selToolbarVisibleRef.current) {
            const { from, to } = update.state.selection.main
            if (to > from) {
              const next = detectSelectionFormats(update.state.doc.toString(), from, to)
              setSelToolbar((prev) =>
                prev.formats.length === next.length && prev.formats.every((id, i) => id === next[i])
                  ? prev
                  : { ...prev, formats: next },
              )
            }
          }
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
        // 列表 Tab 缩进放到 indentWithTab 前面：非列表行命令返回 false，仍由默认绑定处理
        { key: 'Tab', run: listIndentMore, shift: listIndentLess },
        ...defaultKeymap, ...historyKeymap, ...searchKeymap.filter(k => !(k.key === 'Mod-f' && 'run' in k)), ...completionKeymap, indentWithTab,

      ]),
        EditorView.updateListener.of((update) => {
          if (update.docChanged) {
            // 外部同步（切换Tab/打开文件/另一栏输入）触发的dispatch，跳过onChange
            if (applyingExternalRef.current) return
            const newContent = update.state.doc.toString()
            onChange(newContent)
            // 输入法可能把「## 后的空格」写成 U+00A0（NBSP）：等这次 update 结束后修成 ASCII 空格，
            // 否则标题/列表在预览与实时模式下都不渲染（CommonMark 只认空格/制表符）
            scheduleMarkerNbspFix(update.view)
          }
          if (
            update.selectionSet && onCursorChange &&
            (layoutRef.current === 'source' ||
              (layoutRef.current === 'split' && activePaneRef.current === 'source'))
          ) {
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
    const onSourceFocus = () => { activePaneRef.current = 'source' }
    view.dom.addEventListener('focusin', onSourceFocus)
    scheduleMarkerNbspFix(view)

    const onPaste = (e: ClipboardEvent) => handleEditorPaste(view, e)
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
      view.dom.removeEventListener('focusin', onSourceFocus)
      editorRef.current?.removeEventListener('slash-menu-update', onSlashMenuUpdate)
      editorRef.current?.removeEventListener('slash-menu-close', onSlashMenuClose)
      view.destroy()
      viewReadyRef.current = false
      viewRef.current = null
    }
  }, [])

  /**
   * 把 store 的权威正文同步到一个 EditorView。
   * 只替换真正变化的公共前后缀，避免整篇替换导致另一栏滚动/选区跳动；
   * 外部同步不进入该视图的撤销历史，也不触发 onChange 形成回环。
   */
  const syncViewToContent = useCallback((view: EditorView, next: string) => {
    if (view.composing) return
    const current = view.state.doc.toString()
    if (current === next) return
    let from = 0
    const max = Math.min(current.length, next.length)
    while (from < max && current.charCodeAt(from) === next.charCodeAt(from)) from++
    let endCurrent = current.length
    let endNext = next.length
    while (
      endCurrent > from && endNext > from &&
      current.charCodeAt(endCurrent - 1) === next.charCodeAt(endNext - 1)
    ) {
      endCurrent--
      endNext--
    }
    const head = Math.min(view.state.selection.main.head, next.length)
    applyingExternalRef.current = true
    try {
      view.dispatch({
        changes: { from, to: endCurrent, insert: next.slice(from, endNext) },
        selection: { anchor: head },
        annotations: Transaction.addToHistory.of(false),
      })
    } finally {
      applyingExternalRef.current = false
    }
    scheduleMarkerNbspFix(view)
  }, [])

  // 可视化栏：旧实时编辑内核（live widgets / 标记显形 / 代码块展开等全部回来）。
  useEffect(() => {
    if (!liveEditorRef.current) return

    const state = EditorState.create({
      doc: content,
      extensions: [
        history(),
        liveWrapCompartment.of(wordWrap ? EditorView.lineWrapping : []),
        liveThemeCompartment.of(
          buildEditorTheme(previewFontFamily, String(previewFontSize), String(previewLineHeight), cursorStyle, true),
        ),
        drawSelection(),
        indentOnInput(),
        bracketMatching(),
        autocompletion(),
        liveSpellCompartment.of(EditorView.contentAttributes.of({ spellcheck: spellCheck ? 'true' : 'false' })),
        highlightActiveLine(),
        highlightSelectionMatches(),
        codeFolding(),
        keymap.of(foldKeymap),
        headingFoldExtension,
        search(),
        slashMenuExtension(),
        inlineDiffField,
        selectionToolbarExtension(
          (info) => {
            lastShowAtRef.current = Date.now()
            const v = liveViewRef.current
            const formats = v && info.source === 'editor'
              ? detectSelectionFormats(v.state.doc.toString(), info.from, info.to)
              : []
            setSelToolbar({ ...info, visible: true, formats })
          },
          () => setSelToolbar((prev) => (prev.visible ? { ...prev, visible: false } : prev)),
          () => Date.now() - formatActionAtRef.current < 500,
        ),
        EditorView.updateListener.of((update) => {
          if (selToolbarVisibleRef.current) {
            const { from, to } = update.state.selection.main
            if (to > from) {
              const next = detectSelectionFormats(update.state.doc.toString(), from, to)
              setSelToolbar((prev) =>
                prev.formats.length === next.length && prev.formats.every((id, i) => id === next[i])
                  ? prev
                  : { ...prev, formats: next },
              )
            }
          }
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
          if (update.docChanged && !applyingExternalRef.current) {
            onChange(update.state.doc.toString())
            scheduleMarkerNbspFix(update.view)
          }
          if (
            update.selectionSet && onCursorChange &&
            (layoutRef.current === 'visual' ||
              (layoutRef.current === 'split' && activePaneRef.current === 'visual'))
          ) {
            const pos = update.state.selection.main.head
            const line = update.state.doc.lineAt(pos)
            onCursorChange({ line: line.number, column: pos - line.from + 1 })
          }
        }),
        markdown({ base: markdownLanguage, codeLanguages: languages }),
        frontMatterField,
        frontMatterLines,
        Prec.highest(keymap.of([{ key: 'Enter', run: taskListEnter }])),
        keymap.of([
          // 列表 Tab 缩进放到 indentWithTab 前面：非列表行命令返回 false，仍由默认绑定处理
          { key: 'Tab', run: listIndentMore, shift: listIndentLess },
          ...defaultKeymap,
          ...historyKeymap,
          ...searchKeymap.filter((k) => !(k.key === 'Mod-f' && 'run' in k)),
          ...completionKeymap,
          indentWithTab,
        ]),
        liveEditExtension(),
      ],
    })

    const view = new EditorView({ state, parent: liveEditorRef.current })
    liveViewRef.current = view
    liveReadyRef.current = true
    setLiveReady(true)

    const onFocus = () => { activePaneRef.current = 'visual' }
    view.dom.addEventListener('focusin', onFocus)
    const onPaste = (e: ClipboardEvent) => handleEditorPaste(view, e)
    view.dom.addEventListener('paste', onPaste, true)

    // 任务列表 checkbox：实时 widget 的勾选写回源码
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

    // 斜杠菜单：菜单 UI 在 Editor 里，事件源可能来自这一栏
    const onSlashMenuClose = () => setSlashMenuVisible(false)
    const onSlashMenuUpdate = (e: Event) => {
      const detail = (e as CustomEvent).detail
      const smState = view.state.field(slashMenuState, false)
      if (smState && !smState.active) {
        setSlashMenuVisible(false)
        return
      }
      if (detail.coords) setSlashMenuCoords(detail.coords)
    }
    liveEditorRef.current.addEventListener('slash-menu-update', onSlashMenuUpdate)
    liveEditorRef.current.addEventListener('slash-menu-close', onSlashMenuClose)

    return () => {
      view.dom.removeEventListener('focusin', onFocus)
      view.dom.removeEventListener('paste', onPaste, true)
      view.dom.removeEventListener('click', onTaskClick)
      liveEditorRef.current?.removeEventListener('slash-menu-update', onSlashMenuUpdate)
      liveEditorRef.current?.removeEventListener('slash-menu-close', onSlashMenuClose)
      view.destroy()
      liveViewRef.current = null
      liveReadyRef.current = false
      setLiveReady(false)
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

  // 主题 CSS 异步注入 / 图表对齐变化后，让实时栏的公式、Mermaid、Markmap widget 重建
  useEffect(() => {
    liveViewRef.current?.dispatch({ effects: liveThemeChanged.of(themeRevision) })
  }, [themeRevision, diagramAlign])

  // 实时栏的主题 / 换行 / 拼写检查动态更新
  useEffect(() => {
    const view = liveViewRef.current
    if (!view) return
    view.dispatch({
      effects: liveThemeCompartment.reconfigure(
        buildEditorTheme(previewFontFamily, String(previewFontSize), String(previewLineHeight), cursorStyle, true),
      ),
    })
  }, [previewFontFamily, previewFontSize, previewLineHeight, cursorStyle, liveThemeCompartment])

  useEffect(() => {
    const view = liveViewRef.current
    if (!view) return
    view.dispatch({
      effects: liveWrapCompartment.reconfigure(wordWrap ? EditorView.lineWrapping : []),
    })
  }, [wordWrap, liveWrapCompartment])

  useEffect(() => {
    const view = liveViewRef.current
    if (!view) return
    view.dispatch({
      effects: liveSpellCompartment.reconfigure(
        EditorView.contentAttributes.of({ spellcheck: spellCheck ? 'true' : 'false' }),
      ),
    })
  }, [spellCheck, liveSpellCompartment])

  // ---- 点击涟漪：点击编辑区时在点击处扩散三圈细线（sonar 效果） ----
  useEffect(() => {
    if (!mouseSpotlight) return
    const container = layout === 'visual' ? liveEditorRef.current : editorRef.current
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







  // 外部正文同步到两栏（切换 Tab、打开文件、另一栏编辑、AI/保存回写）。
  // 用户自己输入时视图文档与 content 已经相同，不会触发 dispatch。
  useEffect(() => {
    const view = viewRef.current
    if (view) syncViewToContent(view, content)
  }, [content, syncViewToContent])

  useEffect(() => {
    const view = liveViewRef.current
    if (view) syncViewToContent(view, content)
  }, [content, syncViewToContent])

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
    const view = activeView()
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
    const view = activeView()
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
    const view = activeView()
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
    const view = activeView()
    if (!view || !searchTerm || !replaceTerm) return

    const content = view.state.doc.toString()
    const newContent = content.split(searchTerm).join(replaceTerm)
    
    view.dispatch({
      changes: { from: 0, to: content.length, insert: newContent },
    })
  }, [searchTerm, replaceTerm])

  // ---- 斜杠菜单处理 ----
  const handleSlashMenuSelect = useCallback((id: string) => {
    const view = activeView()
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

    view.focus()
  }, [])

  const handleSlashMenuClose = useCallback(() => {
    const view = activeView()
    if (view) {
      view.dispatch({ effects: hideSlashMenu.of(undefined) })
    }
    setSlashMenuVisible(false)
  }, [])

  /** 划词助手的「粘贴」：用剪贴板内容替换当前编辑栏的选区。 */
  const handleSelectionPaste = useCallback(async () => {
    try {
      const clipboard = await navigator.clipboard.readText()
      const view = activeView()
      if (!view || !clipboard) return
      const { from, to } = view.state.selection.main
      if (from === to) return
      view.dispatch({
        changes: { from, to, insert: clipboard },
        selection: { anchor: from + clipboard.length },
        scrollIntoView: true,
      })
      view.focus()
      setSelToolbar((prev) => ({ ...prev, visible: false }))
    } catch (e) {
      console.error('[selection-toolbar] paste failed:', e)
      onToast?.(translate(getCurrentLang(), 'editor.selectionPasteFailed'))
    }
  }, [onToast])

  // 分栏拖动：经典两栏编辑器用一条可拖拽分隔条调整比例，双击回到 50/50。
  const handleSplitterPointerDown = (e: React.PointerEvent) => {
    e.preventDefault()
    const workspace = workspaceRef.current
    if (!workspace) return
    setSplitterDragging(true)
    document.body.style.cursor = 'col-resize'
    document.body.style.userSelect = 'none'

    const onMove = (ev: PointerEvent) => {
      const rect = workspace.getBoundingClientRect()
      const available = Math.max(1, rect.width - SPLITTER_PX)
      const ratio = (ev.clientX - rect.left - SPLITTER_PX / 2) / available
      setSplitRatio(Math.min(0.8, Math.max(0.2, ratio)))
    }
    const finish = () => {
      setSplitterDragging(false)
      document.body.style.cursor = ''
      document.body.style.userSelect = ''
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', finish)
      window.removeEventListener('pointercancel', finish)
      requestAnimationFrame(() => {
        viewRef.current?.requestMeasure()
        liveViewRef.current?.requestMeasure()
      })
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', finish)
    window.addEventListener('pointercancel', finish)
  }

  // 比例变化后重测两栏（拖动期间不做宽度过渡，见 .editor-panes--resizing）。
  useEffect(() => {
    const id = requestAnimationFrame(() => {
      viewRef.current?.requestMeasure()
      liveViewRef.current?.requestMeasure()
    })
    return () => cancelAnimationFrame(id)
  }, [splitRatio])

  const sourceFlex = !sourceOpen
    ? '0 0 0px'
    : layout === 'split'
      ? `0 0 calc(${splitRatio * 100}% - ${splitRatio * SPLITTER_PX}px)`
      : '1 1 0%'
  const visualFlex = visualOpen ? '1 1 0%' : '0 0 0px'

  return (
    <div className="editor-container h-full flex flex-col">
      <div
        ref={workspaceRef}
        className={`flex-1 overflow-hidden flex relative ${splitterDragging ? 'editor-panes--resizing' : ''}`}
      >
        {/* 源码栏：永远挂载（收起时只隐藏编辑器，不销毁）——撤销、搜索、块编辑都依赖它 */}
        <div
          ref={sourcePaneRef}
          className={`editor-pane editor-pane--source ${sourceOpen ? 'editor-pane--open' : 'editor-pane--collapsed'}`}
          style={{ flex: sourceFlex }}
        >
          <div
            ref={editorRef}
            data-animation={liveAnimationMode}
            data-cursor={cursorStyle}
            className="cm-editor-container"
            style={{ flex: '1 1 0%', minHeight: 0, width: '100%' }}
          />
        </div>

        {/* 两栏都开着时中间只有一条细线：可拖动调比例，双击回 50/50 */}
        {layout === 'split' && (
          <div
            className={`editor-splitter ${splitterDragging ? 'is-dragging' : ''}`}
            role="separator"
            aria-orientation="vertical"
            onPointerDown={handleSplitterPointerDown}
            onDoubleClick={() => setSplitRatio(0.5)}
            title={t('tabbar.splitTitle')}
          />
        )}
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
          from={selToolbar.from}
          to={selToolbar.to}
          source={selToolbar.source}
          activeFormats={selToolbar.formats}
          onPasteSelected={selToolbar.source === 'editor' ? handleSelectionPaste : undefined}
          onFormat={selToolbar.source === 'editor' ? applySelectionFormat : undefined}
          onAskAI={selToolbar.source === 'editor' ? handleAskAI : undefined}
          onInlineSkill={selToolbar.source === 'editor' ? handleInlineSkill : undefined}
        />

        {/* 文档内 AI：对选中内容改写 / 插入 */}
        {inlineAI && (
          <InlineAIPanel
            anchor={{ x: inlineAI.x, y: inlineAI.y, boundLeft: inlineAI.boundLeft, boundRight: inlineAI.boundRight }}
            mode={inlineAI.mode}
            originalText={inlineAI.text}
            documentText={content}
            selectionOffset={inlineAI.from}
            skillName={inlineAI.skillName}
            skillPrompt={inlineAI.skillPrompt}
            initialInstruction={inlineAI.initialInstruction}
            autoRun={inlineAI.autoRun}
            onApply={applyInlineAI}
            docKey={docKey}
            onApplyHistory={applyInlineAIHistory}
            onDiff={handleInlineDiff}
            onClose={closeInlineAI}
          />
        )}

        {/* 可视化栏：旧实时编辑器（CodeMirror + live widgets）。永远挂载，收起只隐藏编辑器。 */}
        <div
          ref={livePaneRef}
          className={`editor-pane editor-pane--visual ${visualOpen ? 'editor-pane--open' : 'editor-pane--collapsed'}`}
          style={{ flex: visualFlex }}
        >
          <div
            ref={liveEditorRef}
            data-animation={liveAnimationMode}
            data-cursor={cursorStyle}
            className="cm-editor-container"
            style={{ flex: '1 1 0%', minHeight: 0, width: '100%' }}
          />
        </div>

        {/* 导出 / DOCX 高亮仍读预览渲染：保留一份不可见的 PreviewPane。 */}
        <div
          ref={exportPreviewRef}
          className="editor-export-preview"
          aria-hidden="true"
          style={{
            position: 'absolute',
            left: '-100000px',
            top: 0,
            width: 900,
            height: 1,
            overflow: 'hidden',
            pointerEvents: 'none',
          }}
        >
          <PreviewPane
            content={content}
            currentTheme={currentTheme}
            enabledPlugins={enabledPlugins}
            pluginConfigs={pluginConfigs}
            themeRevision={themeRevision}
            inertEmbeds
          />
        </div>

        {/* 正文列宽度拖拽手柄：单栏时显示；并排时两列各有各的居中列，一个手柄对不齐两处，隐藏。 */}
        <ContentWidthHandles
          visible={layout !== 'split'}
          mode={layout}
          getContentEl={() => {
            const host = layout === 'visual' ? liveEditorRef.current : editorRef.current
            return host?.querySelector<HTMLElement>('.cm-content') ?? null
          }}
          getScrollEl={() => {
            const host = layout === 'visual' ? liveEditorRef.current : editorRef.current
            return host?.querySelector<HTMLElement>('.cm-scroller') ?? null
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
