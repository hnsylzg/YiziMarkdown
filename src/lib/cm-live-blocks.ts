/**
 * cm-live-blocks.ts — Editable block-level widgets for YiziMarkdown live mode
 *
 * Images: Rendered as <img>, cursor enters line → reveal source.
 * Tables: Rendered as real HTML <table>, click any cell to edit inline
 *         via contentEditable. Changes sync back to markdown on blur/Enter.
 *         Cursor stays outside table range so the widget remains visible.
 */

import { syntaxTree } from '@codemirror/language'
// 带 .ts 扩展名：本模块要能被 `node --test` 直接加载（tests/liveBlocks.test.ts），
// 而 Node 的 ESM 解析器不做扩展名补全（见 lib/remotePath.ts 的同类说明）。
import { useEditorStore } from '../stores/editorStore.ts'
import { getCurrentLang, translate } from '../i18n/index.ts'
import { resolveLocalImageSrc } from './localImages.ts'
import { LINE_NUMBERS_ICON, withCodeLineNumbers } from './codeBlockLines.ts'
import { invokeTauri } from './tauri.ts'
import { readClipboardText, writeClipboardText } from './clipboard.ts'
import { getMarkdownIt } from './markdownRenderer.ts'
import { useSettingsStore } from '../stores/settingsStore.ts'
import { renderMermaidInto } from '../renderers/mermaid.ts'
import { fitLiveMarkmapHeight, renderMarkmapInto } from '../renderers/markmap.ts'
import { sanitizeUserHtml } from './htmlSanitize.ts'
import { createIframeSlot } from './iframeOverlay.ts'
import { blockEditPad } from './cm-live-edit-pad.ts'
import { LIVE_BLOCK_GAP } from './liveBlockGaps.ts'
import { createContentCache, type ContentCache } from './contentCache.ts'
import { renderKatexToString } from '../renderers/katex.ts'
import { readThemePalette } from './themePalette.ts'
import {
  addTableColumn,
  addTableRow,
  analyzeFootnotes,
  collectHeadings,
  extendHtmlContainerBlock,
  extractFencedCode,
  deleteTableColumns,
  deleteTableRows,
  insertTableColumn,
  insertTableRow,
  isEmbeddableIframeSrc,
  moveTableColumn,
  moveTableRow,
  parseImageMarkdown,
  parseReferenceDefinition,
  parseTableAlignments,
  parseTableRow,
  quotePrefixOf,
  QUOTE_PAD_PX,
  setTableColumnAlign,
  sortTableRows,
  splitInlineMath,
  stripQuotePrefix,
  TOC_LINE_RE,
  type FootnoteAnalysis,
  type TableAlign,
  type TocHeading,
} from './liveSyntax.ts'
import {
  arrowTarget,
  caretAtEdgeWithProbe,
  enterTarget,
  tabTarget,
  type CellTarget,
} from './tableCells.ts'
import {
  probeCaretEdge,
  readShadowRange,
  readShadowSelectedText,
  setShadowCaret,
  setShadowCaretInElement,
  setShadowRange,
} from './shadowSelection.ts'
import { inlinePairOf, toggleWrap } from './inlineWrap.ts'
import hljs from './highlightCore.ts'
import { StateField, StateEffect } from '@codemirror/state'
import type { EditorState, Text as CMText } from '@codemirror/state'
import type { Range } from '@codemirror/state'
import { syntaxTreeAdvanced } from './liveParseSync.ts'
import {
  Decoration,
  EditorView,
  WidgetType,
} from '@codemirror/view'
// DecorationSet 是**类型导出**：写在值导入里 Vite/esbuild 能丢弃，
// 但 Node 的类型剥离器（tests/liveBlocks.test.ts 要加载本模块）不能。
import type { DecorationSet } from '@codemirror/view'

/* ------------------------------------------------------------------ */
/*  i18n                                                              */
/* ------------------------------------------------------------------ */

/** 表格右键菜单文案：每次打开时按当前语言取，切换语言后无需重开文档。 */
const tTable = (key: string): string => translate(getCurrentLang(), `tableMenu.${key}`)
/** 实时模式内的悬浮按钮 / 空状态文案。 */
const tLive = (key: string): string => translate(getCurrentLang(), `live.${key}`)

/* ------------------------------------------------------------------ */
/*  Data types                                                        */
/* ------------------------------------------------------------------ */

interface CellData {
  text: string   // trimmed display text
  from: number   // document position (raw, includes padding)
  to: number
}

interface TableData {
  cells: Array<CellData | null>
  colCount: number
  aligns: TableAlign[]
  /** 表格在文档中的范围（用于整块替换：加行 / 加列） */
  from: number
  to: number
  /** 表格源码（不含前后空行） */
  source: string
}

/* ------------------------------------------------------------------ */
/*  Height estimation helpers (fed to CodeMirror's height map)        */
/* ------------------------------------------------------------------ */

// HTML 块的 markdown-it 二次渲染结果按内容缓存（LRU）。
// 渲染器实例可能因 KaTeX 就绪而重建，所以缓存挂在实例上（WeakMap），
// 换实例自然换缓存，不会拿到旧实例的渲染结果。
const htmlRenderCaches = new WeakMap<object, ContentCache<string>>()
function renderExtendedHtml(html: string): string {
  const md = getMarkdownIt()
  let cache = htmlRenderCaches.get(md)
  if (!cache) {
    cache = createContentCache<string>(40)
    htmlRenderCaches.set(md, cache)
  }
  return cache.get(html, () => md.render(html))
}

// 清洗结果同样按内容缓存。
const sanitizedHtmlCache = createContentCache<string>(60)
function sanitizeCached(html: string): string {
  return sanitizedHtmlCache.get(html, () => sanitizeUserHtml(html))
}

// 渲染结果缓存：文档编辑会让下方 widget 重建 DOM（widget 身份含文档位置）。
// 异步重渲染（Mermaid 300ms 防抖 / KaTeX / 代码高亮 / 本地图片 IPC）在编辑时
// 会让用户看到组件重新加载；缓存结果后重建时直接同步复用。
const mermaidHtmlCache = createContentCache<string>(30)
const markmapHtmlCache = createContentCache<{ html: string; height: string }>(20)
const katexHtmlCache = createContentCache<string>(40)
const inlineRichHtmlCache = createContentCache<string>(40)
const codeHtmlCache = createContentCache<string>(60)
const localImageDataCache = createContentCache<string>(80)

/* ------------------------------------------------------------------ */
/*  Mermaid Widget (live mode SVG rendering)                          */
/* ------------------------------------------------------------------ */

/**
 * 点击块级 widget 时把光标放回源码起点。
 *
 * 这些块用 `Decoration.replace` 把整段源码换成了 widget；默认点击不会落到文档里，
 * 于是注释块 / 引用定义 / 公式块在实时模式下“点不进去”，只能靠键盘挪光标。
 * 注意：按钮、链接、表格单元格要保持自己的交互，不抢事件。
 */
/**
 * HTMLBlock 位于引用里、且首行本身就是一个完整的 HTML 元素（如
 * `> <center>文字</center>`）：Lezer 会把后面的 `>` 行也吞进 HTMLBlock。
 * 这种内容在预览里是引用内的行内 HTML，不能整块替换成 widget，否则后面的
 * 引用内容会变成原始 `>` 文本并跑出引用。
 */
export function isQuotedInlineHtmlBlock(
  state: EditorState,
  node: { from: number; node?: any },
): boolean {
  let parent = node.node?.parent
  let inQuote = false
  while (parent) {
    if (parent.name === 'Blockquote') { inQuote = true; break }
    parent = parent.parent
  }
  if (!inQuote) return false
  const line = state.doc.lineAt(node.from)
  const first = state.doc.sliceString(node.from, line.to).trim()
  return /^<([a-zA-Z][a-zA-Z0-9:-]*)(?:\s[^<>]*)?>[\s\S]*<\/\1>$/.test(first)
}

function revealSourceOnClick(el: HTMLElement, view: EditorView, pos: number, capture = false): void {
  el.addEventListener('mousedown', (e) => {
    const target = e.target as Element | null
    if (target && target.closest('a, button, input, textarea, select, label')) return
    e.preventDefault()
    e.stopPropagation()
    const anchor = Math.max(0, Math.min(pos, view.state.doc.length))
    const clickX = e.clientX
    const clickY = e.clientY

    // 先找出这个 widget 覆盖的源码范围。块级 widget 可能比视口还高，
    // 点击中部时不能把光标硬放到块首再 scrollIntoView —— 那会把块整体
    // 滚到视口顶部（用户看到的是“点开后不在原地”）。先原地展开，
    // 下一帧再按点击位置把光标映射到源码里，整个过程中不滚动视口。
    let srcTo = anchor
    const decos = view.state.field(blockDecorField, false)
    decos?.between(anchor, Math.min(anchor + 1, view.state.doc.length), (from, to, value) => {
      if (from <= anchor && to >= anchor && value.spec?.block && to > srcTo) srcTo = to
    })

    view.dispatch({ selection: { anchor } })
    view.focus()
    if (srcTo <= anchor) return

    requestAnimationFrame(() => {
      // 视图已销毁，或用户在这一帧内又挪了光标：不要覆盖用户操作。
      if (!view.dom.isConnected || view.state.selection.main.head !== anchor) return
      const at = view.posAtCoords({ x: clickX, y: clickY })
      // 块收缩后点击位置可能落到后面的正文上；越界就保持块首光标，
      // 不为此再滚动一次。
      if (at == null || at < anchor || at > srcTo) return
      if (at !== view.state.selection.main.head) view.dispatch({ selection: { anchor: at } })
    })
  }, capture)
}

class MermaidWidget extends WidgetType {
  private _code: string
  constructor(
    code: string,
    private readonly pos: number,
    /** 主题/明暗版本：变化时让 widget 不等价，重建并重新读取主题色 */
    private readonly themeKey: string,
  ) {
    super()
    this._code = code
  }
  eq(other: MermaidWidget): boolean {
    return other._code === this._code && other.pos === this.pos && other.themeKey === this.themeKey
  }
  private _timer: ReturnType<typeof setTimeout> | null = null
  private _view: EditorView | null = null
  private get htmlCacheKey(): string {
    // 主题色烘进 SVG，缓存 key 必须带主题版本
    return `${this.themeKey}\n${this._code}`
  }
  toDOM(view: EditorView): HTMLElement {
    this._view = view
    const wrap = document.createElement('div')
    wrap.className = 'cm-live-block cm-live-block--mermaid'
    wrap.textContent = this._code
    revealSourceOnClick(wrap, view, this.pos)
    // 渲染过的图表直接同步复用：滚出视口再滚回来时不会「重新加载」
    const cached = mermaidHtmlCache.peek(this.htmlCacheKey)
    if (cached) {
      wrap.innerHTML = cached
      return wrap
    }
    // 防抖渲染 mermaid（300ms内不重复触发）
    if (this._timer) clearTimeout(this._timer)
    this._timer = setTimeout(() => this.renderMermaid(wrap), 300)
    return wrap
  }
  private async renderMermaid(el: HTMLElement): Promise<void> {
    try {
      // 主题从编辑器当前容器读取；renderMermaidInto 内部串行 initialize + render。
      await renderMermaidInto(el, this._code, readThemePalette(el))
      mermaidHtmlCache.set(this.htmlCacheKey, el.innerHTML)
    } catch {
      el.textContent = this._code
      el.className += ' cm-live-block--mermaid-error'
    }
    // 渲染在测量之后完成并改变高度：通知 CM 重新测量。
    this._view?.requestMeasure()
  }
  ignoreEvent(): boolean { return true }
}

class MarkmapWidget extends WidgetType {
  private _code: string
  constructor(
    code: string,
    private readonly pos: number,
    /** 主题/明暗版本：变化时重建，让 Markmap 的节点颜色跟上主题 */
    private readonly themeKey: string,
  ) {
    super()
    this._code = code
  }
  eq(other: MarkmapWidget): boolean {
    return other._code === this._code && other.pos === this.pos && other.themeKey === this.themeKey
  }
  // Markmap 渲染较重（布局 + 高度拟合），且 zoom 关闭、无交互状态；
  // 按「主题 + 宽度档位 + 源码」缓存渲染结果，重建时直接复用。
  private get htmlCacheKey(): string {
    const width = this._view?.contentDOM.clientWidth ?? 0
    return `${this.themeKey}\n${Math.round(width / 50)}\n${this._code}`
  }
  private _timer: ReturnType<typeof setTimeout> | null = null
  private _resize: ResizeObserver | null = null
  private _view: EditorView | null = null
  toDOM(view: EditorView): HTMLElement {
    this._view = view
    const wrap = document.createElement('div')
    wrap.className = 'cm-live-block cm-live-block--markmap'
    const frame = document.createElement('div')
    frame.className = 'cm-live-block--markmap-frame'
    wrap.appendChild(frame)
    // 与 Mermaid 一致：点击整块进入源码编辑。用捕获阶段，
    // 否则 Markmap 节点自己的 mousedown 会 stopPropagation，点节点没反应。
    revealSourceOnClick(wrap, view, this.pos, true)
    const cached = markmapHtmlCache.peek(this.htmlCacheKey)
    if (cached) {
      frame.innerHTML = cached.html
      frame.style.height = cached.height
      return wrap
    }
    if (this._timer) clearTimeout(this._timer)
    this._timer = setTimeout(() => this.render(frame), 300)
    return wrap
  }
  private async render(frame: HTMLElement): Promise<void> {
    try {
      const mm = await renderMarkmapInto(frame, this._code, readThemePalette(frame))
      markmapHtmlCache.set(this.htmlCacheKey, { html: frame.innerHTML, height: frame.style.height })
      this._view?.requestMeasure()
      const svg = frame.querySelector<SVGSVGElement>('svg.markmap')
      if (!svg || typeof ResizeObserver === 'undefined') return
      // 分栏拖动 / 开关侧栏改变宽度后，重新按固定比例 1 排一次并重算高度。
      // 只响应宽度变化，避免更新高度时 observer 自己再次触发。
      this._resize?.disconnect()
      let lastWidth = 0
      this._resize = new ResizeObserver(() => {
        const w = Math.max(1, Math.round(frame.clientWidth))
        if (w === lastWidth) return
        lastWidth = w
        requestAnimationFrame(() => {
          void fitLiveMarkmapHeight(frame, svg, mm)
            .catch(() => {})
            .finally(() => this._view?.requestMeasure())
        })
      })
      this._resize.observe(frame)
    } catch {
      frame.textContent = this._code
      frame.className += ' cm-live-block--markmap-error'
      this._view?.requestMeasure()
    }
  }
  destroy(): void {
    if (this._timer) clearTimeout(this._timer)
    this._resize?.disconnect()
  }
  ignoreEvent(): boolean { return true }
}


/* ------------------------------------------------------------------ */
/*  KaTeX Block Widget (live mode $$...$$ rendering)                 */
/* ------------------------------------------------------------------ */

class KatexBlockWidget extends WidgetType {
  private _tex: string
  constructor(tex: string, private readonly pos: number) {
    super()
    this._tex = tex
  }
  eq(other: KatexBlockWidget): boolean { return other._tex === this._tex && other.pos === this.pos }
  private _view: EditorView | null = null
  toDOM(view: EditorView): HTMLElement {
    this._view = view
    const wrap = document.createElement('div')
    wrap.className = 'cm-live-block cm-live-block--katex'
    revealSourceOnClick(wrap, view, this.pos)
    const cached = katexHtmlCache.peek(this._tex)
    if (cached) wrap.innerHTML = cached
    else this.renderKatex(wrap)
    return wrap
  }
  private async renderKatex(el: HTMLElement): Promise<void> {
    try {
      const html = await renderKatexToString(this._tex, true)
      katexHtmlCache.set(this._tex, html)
      el.innerHTML = html
    } catch {
      el.textContent = this._tex
      el.className += ' cm-live-block--katex-error'
    }
    this._view?.requestMeasure()
  }
  ignoreEvent(): boolean { return true }
}

/**
 * 块级公式处于「源码编辑态」时追加在闭合 `$$` 下方的预览。
 * 它不是替换装饰，光标可以留在公式块内任意一行继续修改。
 */
class KatexPreviewWidget extends WidgetType {
  constructor(private readonly tex: string) { super() }
  eq(other: KatexPreviewWidget): boolean { return other.tex === this.tex }
  private _view: EditorView | null = null
  toDOM(view: EditorView): HTMLElement {
    this._view = view
    const wrap = document.createElement('div')
    wrap.className = 'cm-live-block cm-live-block--katex-preview'
    this.renderKatex(wrap)
    return wrap
  }
  private async renderKatex(el: HTMLElement): Promise<void> {
    try {
      el.innerHTML = await renderKatexToString(this.tex, true)
    } catch {
      el.textContent = this.tex
      el.className += ' cm-live-block--katex-error'
    }
    this._view?.requestMeasure()
  }
  ignoreEvent(): boolean { return true }
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

let katexModulePromise: Promise<any> | null = null
function loadKatex(): Promise<any> {
  if (!katexModulePromise) {
    katexModulePromise = import('katex').then((mod: any) => mod.default || mod)
  }
  return katexModulePromise
}

let katexCssPromise: Promise<string> | null = null
/** Shadow DOM 里不会继承全局 KaTeX 样式，需要把 CSS 文本单独塞进 shadow root */
function loadKatexCss(): Promise<string> {
  if (!katexCssPromise) {
    katexCssPromise = import('katex/dist/katex.min.css?inline')
      .then((mod: any) => mod.default || '')
      .catch(() => '')
  }
  return katexCssPromise
}

/**
 * 行内富文本：Markdown 行内语法交给 markdown-it（加粗 / 代码 / 链接 / 删除线…），
 * `$…$` 单独走 KaTeX。这样「一行里有公式 + 其它行内语法」时不会像旧实现那样
 * 整行只剩公式、其它标记全部裸露。
 */
async function renderInlineRich(text: string): Promise<string> {
  const segments = splitInlineMath(text)
  const md = getMarkdownIt()
  if (!segments) return md.renderInline(text)

  const katex = await loadKatex()
  let html = ''
  for (const seg of segments) {
    if (seg.type === 'text') {
      html += md.renderInline(seg.value)
      continue
    }
    try {
      html += katex.renderToString(seg.value, { displayMode: false, throwOnError: false })
    } catch {
      html += `<span class="cm-live-katex-error">${escapeHtml(seg.value)}</span>`
    }
  }
  return html
}

class KatexInlineLineWidget extends WidgetType {
  private _lineText: string
  private _content: string
  constructor(
    lineText: string,
    private readonly pos: number,
    /** 引用层数（0 = 普通行）：整行被替换后仍要保留引用样式 */
    private readonly quoteDepth: number = 0,
  ) {
    super()
    this._lineText = lineText
    // 引用行只渲染 `> ` 之后的内容；否则 `>` 会作为普通字符显示在正文里。
    this._content = quoteDepth > 0 ? stripQuotePrefix(lineText) : lineText
  }
  eq(other: KatexInlineLineWidget): boolean {
    return other._lineText === this._lineText && other.pos === this.pos &&
      other.quoteDepth === this.quoteDepth
  }
  private _view: EditorView | null = null
  toDOM(view: EditorView): HTMLElement {
    this._view = view
    const wrap = document.createElement('div')
    wrap.className = 'cm-live-block cm-live-block--katex-inline-line'
    if (this.quoteDepth > 0) {
      wrap.classList.add('cm-md-quote-line', `cm-md-quote-d${this.quoteDepth}`)
      const pad = QUOTE_PAD_PX[this.quoteDepth]
      wrap.style.paddingLeft = `var(--live-quote-pad-${this.quoteDepth}, ${pad}px)`
      wrap.style.paddingRight = `var(--live-quote-right-${this.quoteDepth}, 0px)`
    }
    revealSourceOnClick(wrap, view, this.pos)
    const cached = inlineRichHtmlCache.peek(this._lineText)
    if (cached) wrap.innerHTML = cached
    else this.renderLine(wrap)
    return wrap
  }
  private async renderLine(el: HTMLElement): Promise<void> {
    try {
      const html = await renderInlineRich(this._content)
      inlineRichHtmlCache.set(this._lineText, html)
      el.innerHTML = html
    } catch (e) {
      el.textContent = this._content
    }
    this._view?.requestMeasure()
  }
  ignoreEvent(): boolean { return true }
}

/* ------------------------------------------------------------------ */
/*  Image Widget                                                       */
/* ------------------------------------------------------------------ */

class ImageWidget extends WidgetType {
  constructor(
    private readonly src: string,
    private readonly alt: string,
    private readonly title = '',
  ) { super() }
  eq(other: ImageWidget): boolean { return other.src === this.src && other.alt === this.alt && other.title === this.title }
  toDOM(view: EditorView): HTMLElement {
    const wrap = document.createElement('div')
    wrap.className = 'cm-live-block cm-live-block--image'
    const img = document.createElement('img')
    img.alt = this.alt
    if (this.title) img.title = this.title
    img.loading = 'lazy'
    img.draggable = false
    // 图片加载完成（或失败换成占位文字）后高度才确定：通知 CM 重新测量。
    img.addEventListener('load', () => view.requestMeasure(), { once: true })
    const fail = () => {
      wrap.classList.add('cm-live-block--broken')
      wrap.textContent = '[image: ' + (this.alt || this.src) + ']'
      view.requestMeasure()
    }
    img.onerror = fail
    wrap.appendChild(img)
    if (/^(https?:|data:|blob:)/i.test(this.src)) {
      img.src = this.src
    } else {
      // 本地路径：先解析为 dataURL、**解析成功后才第一次赋 src**。
      // ⚠️ 绝不能先把原始本地路径赋给 src：WebView 会把它当相对 URL 请求 → 立即 404 触发
      // onerror → 占位逻辑 textContent=… 把 img 从 DOM 里销毁 → 之后异步拿到 dataURL 再赋也无效
      //（真实竞态：mock 瞬间返回时能抢赢，真实 Tauri IPC 几十毫秒必输）。
      const store = useEditorStore.getState()
      const tab = store.tabs.find((t) => t.id === store.activeTabId)
      let baseDir: string | null = null
      if (tab?.filePath) {
        const sep = Math.max(tab.filePath.lastIndexOf('\\'), tab.filePath.lastIndexOf('/'))
        baseDir = sep > 0 ? tab.filePath.substring(0, sep) : null
      }
      // 本地图片转 dataURL 走 Tauri IPC，较慢；按「目录 + 路径」缓存，
      // 滚出视口再滚回来直接复用（不再 IPC / 不再闪烁）。
      const cacheKey = `${baseDir ?? ''}\n${this.src}`
      const cachedUrl = localImageDataCache.peek(cacheKey)
      if (cachedUrl) {
        img.src = cachedUrl
      } else {
        resolveLocalImageSrc(this.src, baseDir)
          .then((resolved) => resolved ? invokeTauri<string>('read_image_base64', { path: resolved }) : null)
          .then((dataUrl) => {
            if (dataUrl) {
              localImageDataCache.set(cacheKey, dataUrl)
              img.src = dataUrl
            } else {
              fail()
            }
          })
          .catch(fail)
      }
    }
    return wrap
  }
  ignoreEvent(): boolean { return false }
}

/* ------------------------------------------------------------------ */
/*  Raw HTML Block Widget                                              */
/* ------------------------------------------------------------------ */

class HtmlBlockWidget extends WidgetType {
  constructor(
    private readonly html: string,
    private readonly pos: number,
    /** 当前主题名：和预览一致，HTML 内容走 .editor-content.theme-X 的排版 */
    private readonly themeName: string,
    /** 是否跨空行补齐过容器：补齐后中间的空行段落需要按 Markdown 渲染才能和预览一致 */
    private readonly extended: boolean,
  ) { super() }

  eq(other: HtmlBlockWidget): boolean {
    return other.html === this.html && other.pos === this.pos &&
      other.themeName === this.themeName && other.extended === this.extended
  }


  toDOM(view: EditorView): HTMLElement {
    const wrap = document.createElement('div')
    wrap.className = 'cm-live-block cm-live-block--html'
    // 原始 HTML 必须清洗后再插 DOM：iframe 的 javascript:/srcdoc 会直接执行脚本。
    // 跨空行补齐的块交给 markdown-it 再渲染一次：预览里空行后的文字/列表是
    // Markdown（会生成 <p>），直接按 HTML 插入会把它们当成连续空白合并成一行。
    // 渲染 / 清洗结果按内容缓存：滚动时 widget 反复进出视口，不必重复解析。
    const html = this.extended ? renderExtendedHtml(this.html) : this.html
    const safe = sanitizeCached(html)

    // 复用预览的排版链（prose + editor-content + 主题类），这样 HTML 里的
    // 列表、标题、引用、段落等和 Markdown 预览使用同一套主题样式。
    // 预览根节点的布局属性（padding / max-width / height / 主题面板背景）不能带进来，
    // 否则一个 HTML 块会变成一个 900px 居中的整页容器，所以这里用内联样式覆盖。
    const body = document.createElement('div')
    body.className = `editor-content prose prose-lg max-w-none theme-${this.themeName}`
    body.style.cssText = [
      'padding:0',
      'margin:0',
      'max-width:none',
      'width:auto',
      'height:auto',
      'background:transparent',
      'box-shadow:none',
      'border-radius:0',
      // CodeMirror 的 .cm-content 是 pre-wrap；不关掉会把 HTML 源码里的换行都渲染出来
      'white-space:normal',
      'font-size:inherit',
      'line-height:var(--live-line-height, var(--line-height, 1.6))',
      'color:var(--editor-text)',
    ].join(';')
    body.innerHTML = safe
    // iframe 换成占位槽，本体交给常驻覆盖层（见 iframeOverlay.ts）：
    // 块 widget 被视口回收时播放器不会被销毁，滚回来不重新加载。
    // sanitize 已过滤掉不可嵌入的 src，这里再兜一层。
    Array.from(body.querySelectorAll('iframe')).forEach((iframe, index) => {
      const src = (iframe.getAttribute('src') || '').trim()
      if (!isEmbeddableIframeSrc(src)) {
        iframe.remove()
        return
      }
      // 宽度占满内容列，高度用声明值（没有 height 时按声明宽度 16:9，
      // 再没有就按内容列宽 16:9）—— 与之前的显示行为一致。
      const wAttr = parseInt(iframe.getAttribute('width') || '', 10)
      const hAttr = parseInt(iframe.getAttribute('height') || '', 10)
      const height = hAttr > 0
        ? hAttr
        : Math.round((wAttr > 0 ? wAttr : (view.contentDOM.clientWidth > 0 ? view.contentDOM.clientWidth : 720)) * 9 / 16)
      iframe.replaceWith(createIframeSlot({ kind: 'block', src, pos: this.pos, index, height }))
    })
    // 块内图片 / 折叠面板在测量之后才改变高度：通知 CM 重新测量。
    for (const img of Array.from(body.querySelectorAll('img'))) {
      if (img.complete) continue
      img.addEventListener('load', () => view.requestMeasure(), { once: true })
      img.addEventListener('error', () => view.requestMeasure(), { once: true })
    }
    for (const details of Array.from(body.querySelectorAll('details'))) {
      details.addEventListener('toggle', () => view.requestMeasure())
    }
    wrap.appendChild(body)

    // 整段都是危险内容（script / javascript: iframe / srcdoc）时不留空块占位。
    if (!safe.trim()) wrap.classList.add('cm-live-block--html-empty')
    revealSourceOnClick(wrap, view, this.pos)
    return wrap
  }
  ignoreEvent(): boolean { return true }
}

/* ------------------------------------------------------------------ */
/*  Fenced / indented code block (highlight + copy)                    */
/* ------------------------------------------------------------------ */

const COPY_ICON = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"/><path d="M5 15H4a2 2 0 01-2-2V4a2 2 0 012-2h9a2 2 0 012 2v1"/></svg>'
const WRAP_ICON = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 6h18M3 12h12M3 18h6"/></svg>'
const CHECK_ICON = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="20 6 9 17 4 12"/></svg>'

function highlightCode(code: string, lang: string): string {
  if (lang && hljs.getLanguage(lang)) {
    try {
      return hljs.highlight(code, { language: lang, ignoreIllegals: true }).value
    } catch {
      // 落到转义输出
    }
  }
  return escapeHtml(code)
}

class CodeBlockWidget extends WidgetType {
  constructor(
    private readonly code: string,
    private readonly lang: string,
    private readonly pos: number,
    /** 点击后光标落点：围栏代码块用第一条代码行，避免头尾 ``` 被一起显形 */
    private readonly contentPos: number,
    /** 引用层数（0 = 普通代码块）：渲染时保留引用竖条 / 底色 */
    private readonly quoteDepth: number = 0,
    /** 所在列表的嵌套深度（0 = 不在列表里）：正文缩进 2em × depth */
    private readonly listDepth: number = 0,
    /** 上下紧贴非空行时自带外留白（容器块内部拿不到顶层块段距） */
    private readonly padTop: boolean = false,
    private readonly padBottom: boolean = false,
  ) { super() }

  eq(other: CodeBlockWidget): boolean {
    return other.code === this.code && other.lang === this.lang &&
      other.pos === this.pos && other.contentPos === this.contentPos &&
      other.quoteDepth === this.quoteDepth && other.listDepth === this.listDepth &&
      other.padTop === this.padTop && other.padBottom === this.padBottom
  }

  toDOM(view: EditorView): HTMLElement {
    const wrap = document.createElement('div')
    wrap.className = 'cm-live-block cm-live-block--code'
    // 列表里的代码块缩进到列表正文起点（与列表文字对齐）。
    if (this.listDepth > 0) wrap.style.marginLeft = `${this.listDepth * 2}em`
    // 紧邻内容的留白交给外层（见下方 code-space）：
    // 不能再给灰底本身加透明边框 —— 0.5em 边框大于圆角半径，
    // background-clip: padding-box 会把对应的两个圆角削成直角。

    const pre = document.createElement('pre')
    pre.className = 'hljs'
    if (this.lang) pre.dataset.lang = this.lang
    const codeEl = document.createElement('code')
    // 预生成逻辑行 + 行号；显隐由根类 code-block-line-numbers 控制。
    // 高亮结果按内容缓存：滚出视口再滚回来不必重新高亮。
    codeEl.innerHTML = codeHtmlCache.get(
      `${this.lang}\n${this.code}`,
      () => withCodeLineNumbers(highlightCode(this.code, this.lang)),
    )
    pre.appendChild(codeEl)
    wrap.appendChild(pre)

    const actions = document.createElement('div')
    actions.className = 'code-block-actions'
    // 换行开关：与预览模式右上角的按钮保持一致（默认横向滚动，点一下变自动换行）
    const wrapBtn = document.createElement('button')
    wrapBtn.className = 'code-block-wrap-btn'
    wrapBtn.title = tLive('toggleWrap')
    wrapBtn.innerHTML = WRAP_ICON
    wrapBtn.addEventListener('click', (e) => {
      e.preventDefault()
      e.stopPropagation()
      const next = !useSettingsStore.getState().codeBlockWrap
      useSettingsStore.getState().setField('codeBlockWrap', next)
    })
    const linesBtn = document.createElement('button')
    linesBtn.className = 'code-block-lines-btn'
    linesBtn.title = tLive('toggleLineNumbers')
    linesBtn.innerHTML = LINE_NUMBERS_ICON
    linesBtn.addEventListener('click', (e) => {
      e.preventDefault()
      e.stopPropagation()
      const next = !useSettingsStore.getState().codeBlockLineNumbers
      useSettingsStore.getState().setField('codeBlockLineNumbers', next)
    })
    const copyBtn = document.createElement('button')
    copyBtn.className = 'code-block-copy-btn'
    copyBtn.title = tLive('copyCode')
    copyBtn.innerHTML = COPY_ICON
    copyBtn.addEventListener('click', async (e) => {
      e.preventDefault()
      e.stopPropagation()
      try {
        const ok = await writeClipboardText(this.code)
        if (!ok) throw new Error('copy failed')
        copyBtn.innerHTML = CHECK_ICON
        setTimeout(() => { copyBtn.innerHTML = COPY_ICON }, 1500)
      } catch {
        copyBtn.title = tLive('copyFailed')
      }
    })
    actions.appendChild(wrapBtn)
    actions.appendChild(linesBtn)
    actions.appendChild(copyBtn)
    wrap.appendChild(actions)

    if (this.lang) {
      const label = document.createElement('span')
      label.className = 'code-block-lang'
      label.textContent = this.lang
      wrap.appendChild(label)
    }
    // 紧邻内容时的外留白放在独立外层：灰底（含圆角）始终完整绘制，
    // 不会因为透明边框裁剪掉某两个角。
    let root: HTMLElement = wrap
    if (this.padTop || this.padBottom) {
      const spacer = document.createElement('div')
      spacer.className = 'cm-live-block--code-space'
      if (this.padTop) spacer.style.borderTop = '0.5em solid transparent'
      if (this.padBottom) spacer.style.borderBottom = '0.5em solid transparent'
      spacer.appendChild(wrap)
      root = spacer
    }
    if (this.quoteDepth > 0) {
      // 引用里的代码块：外层补引用底色 / 竖条与左缩进，代码框仍保持自己的灰底。
      const host = document.createElement('div')
      host.className = `cm-live-block--quote-code cm-md-quote-line cm-md-quote-d${this.quoteDepth}`
      const pad = QUOTE_PAD_PX[this.quoteDepth]
      host.style.paddingLeft = `var(--live-quote-pad-${this.quoteDepth}, ${pad}px)`
      host.style.paddingRight = `var(--live-quote-right-${this.quoteDepth}, 0px)`
      host.appendChild(root)
      revealSourceOnClick(host, view, this.contentPos)
      return host
    }
    revealSourceOnClick(root, view, this.contentPos)
    return root
  }

  ignoreEvent(): boolean { return true }
}

/* ------------------------------------------------------------------ */
/*  HTML comment / presentation directive block                        */
/* ------------------------------------------------------------------ */

class CommentBlockWidget extends WidgetType {
  constructor(private readonly raw: string, private readonly pos: number) { super() }
  eq(other: CommentBlockWidget): boolean { return other.raw === this.raw && other.pos === this.pos }
  toDOM(view: EditorView): HTMLElement {
    const wrap = document.createElement('div')
    wrap.className = 'cm-live-block cm-live-block--comment'
    const chip = document.createElement('span')
    chip.className = 'cm-live-comment-chip'
    const trimmed = this.raw.trim()
    if (/[\r\n]/.test(trimmed)) {
      // 多行注释保留原始换行：实时模式应和点进去后的源码态看到同样的多行结构，
      // 而不是被压平成 `<!-- line one line two -->` 一行。
      chip.classList.add('cm-live-comment-chip--multi')
      chip.textContent = trimmed
    } else {
      chip.textContent = trimmed.length > 60 ? `${trimmed.slice(0, 58)}…` : trimmed
      chip.title = this.raw
    }
    wrap.appendChild(chip)
    revealSourceOnClick(wrap, view, this.pos)
    return wrap
  }
  ignoreEvent(): boolean { return true }
}

/* ------------------------------------------------------------------ */
/*  Reference link definition `[label]: url`                           */
/* ------------------------------------------------------------------ */

class LinkDefinitionWidget extends WidgetType {
  constructor(
    private readonly label: string,
    private readonly dest: string,
    private readonly title: string,
    private readonly pos: number,
  ) { super() }
  eq(other: LinkDefinitionWidget): boolean {
    return other.label === this.label && other.dest === this.dest &&
      other.title === this.title && other.pos === this.pos
  }
  toDOM(view: EditorView): HTMLElement {
    const wrap = document.createElement('div')
    wrap.className = 'cm-live-block cm-live-block--link-def'
    const label = document.createElement('span')
    label.className = 'cm-live-link-def-label'
    label.textContent = `[${this.label}]`
    const arrow = document.createElement('span')
    arrow.className = 'cm-live-link-def-arrow'
    arrow.textContent = '→'
    const dest = document.createElement('span')
    dest.className = 'cm-live-link-def-dest'
    dest.textContent = this.dest || '(empty)'
    wrap.append(label, arrow, dest)
    if (this.title) {
      const title = document.createElement('span')
      title.className = 'cm-live-link-def-title'
      title.textContent = `“${this.title}”`
      wrap.appendChild(title)
    }
    revealSourceOnClick(wrap, view, this.pos)
    return wrap
  }
  ignoreEvent(): boolean { return true }
}

/* ------------------------------------------------------------------ */
/*  Footnote continuation line (multi-line / multi-paragraph)          */
/* ------------------------------------------------------------------ */

/**
 * 脚注续行在 lezer 里被解析成缩进代码块，但预览里它是普通段落。
 * 光标不在该行时用 widget 渲染行内 Markdown（加粗 / 代码 / 公式…），
 * 光标进入后恢复源码 —— 与其它块级 widget 一致。
 */
class FnBodyWidget extends WidgetType {
  constructor(
    private readonly text: string,
    private readonly pos: number,
  ) { super() }
  eq(other: FnBodyWidget): boolean {
    return other.text === this.text && other.pos === this.pos
  }
  toDOM(view: EditorView): HTMLElement {
    const wrap = document.createElement('div')
    wrap.className = 'cm-live-block cm-live-block--fn-body'
    revealSourceOnClick(wrap, view, this.pos)
    renderInlineRich(this.text)
      .then((html) => { wrap.innerHTML = html })
      .catch(() => { wrap.textContent = this.text })
    return wrap
  }
  ignoreEvent(): boolean { return true }
}

/* ------------------------------------------------------------------ */
/*  [toc] widget                                                       */
/* ------------------------------------------------------------------ */

class TocWidget extends WidgetType {
  constructor(private readonly headings: TocHeading[], private readonly pos: number) { super() }
  eq(other: TocWidget): boolean {
    if (other.pos !== this.pos) return false
    if (other.headings.length !== this.headings.length) return false
    for (let i = 0; i < this.headings.length; i++) {
      const a = this.headings[i]
      const b = other.headings[i]
      if (a.level !== b.level || a.text !== b.text || a.line !== b.line) return false
    }
    return true
  }
  toDOM(view: EditorView): HTMLElement {
    const nav = document.createElement('div')
    nav.className = 'cm-live-block cm-live-block--toc markdown-toc'
    // 点目录条目 = 滚动；点目录空白处 = 回到源码（让 [toc] 可编辑）
    revealSourceOnClick(nav, view, this.pos)
    if (this.headings.length === 0) {
      nav.textContent = tLive('tocEmpty')
      return nav
    }

    interface LiveTocNode { heading: TocHeading; children: LiveTocNode[] }
    const root: LiveTocNode[] = []
    const stack: LiveTocNode[] = []
    for (const heading of this.headings) {
      const node: LiveTocNode = { heading, children: [] }
      while (stack.length && stack[stack.length - 1].heading.level >= heading.level) stack.pop()
      if (stack.length) stack[stack.length - 1].children.push(node)
      else root.push(node)
      stack.push(node)
    }

    const linkFor = (heading: TocHeading): HTMLAnchorElement => {
      const a = document.createElement('a')
      a.className = 'markdown-toc__link'
      a.href = '#'
      a.textContent = heading.text
      a.dataset.line = String(heading.line)
      a.addEventListener('click', (e) => {
        e.preventDefault()
        e.stopPropagation()
        const total = view.state.doc.lines
        const lineNo = Math.max(1, Math.min(total, heading.line))
        const pos = view.state.doc.line(lineNo).from
        // 只滚动，不改选区：光标移动会让该行进入 caret-reveal（源码态），目录反而闪一下
        view.dispatch({ effects: EditorView.scrollIntoView(pos, { y: 'start', yMargin: 16 }) })
      })
      return a
    }

    const renderNodes = (nodes: LiveTocNode[], parent: HTMLElement): void => {
      const ul = document.createElement('ul')
      for (const node of nodes) {
        const li = document.createElement('li')
        li.className = 'markdown-toc__entry'
        li.appendChild(linkFor(node.heading))
        if (node.children.length) renderNodes(node.children, li)
        ul.appendChild(li)
      }
      parent.appendChild(ul)
    }

    renderNodes(root, nav)
    return nav
  }
  ignoreEvent(): boolean { return true }
}


const TABLE_HANDLE_ICON = '<svg width="10" height="14" viewBox="0 0 10 14" aria-hidden="true" fill="currentColor"><circle cx="3" cy="2.5" r="1.2"/><circle cx="7" cy="2.5" r="1.2"/><circle cx="3" cy="7" r="1.2"/><circle cx="7" cy="7" r="1.2"/><circle cx="3" cy="11.5" r="1.2"/><circle cx="7" cy="11.5" r="1.2"/></svg>'

/** 最近一次经由表格菜单复制/剪切的内容：剪贴板 API 不可用时的后备 */
let lastTableClipboard = ''

/** 右键菜单图标：Lucide 风格的线性图标（Obsidian 的表格菜单同样使用 Lucide） */
const menuIcon = (body: string) =>
  `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`

const TABLE_MENU_ICONS = {
  cut: menuIcon('<circle cx="6" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><path d="M20 4 8.12 15.88M14.47 14.48 20 20M8.12 8.12 12 12"/>'),
  copy: menuIcon('<rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>'),
  paste: menuIcon('<path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"/><rect x="8" y="2" width="8" height="4" rx="1"/>'),
  format: menuIcon('<path d="M4 7V4h16v3M9 20h6M12 4v16"/>'),
  alignLeft: menuIcon('<path d="M3 6h18M3 12h12M3 18h15"/>'),
  alignCenter: menuIcon('<path d="M3 6h18M6 12h12M4 18h16"/>'),
  alignRight: menuIcon('<path d="M3 6h18M9 12h12M6 18h15"/>'),
  eraser: menuIcon('<path d="m7 21-4.3-4.3a2 2 0 0 1 0-2.8l9.6-9.6a2 2 0 0 1 2.8 0l4.3 4.3a2 2 0 0 1 0 2.8L14 21"/><path d="M22 21H7"/>'),
  trash: menuIcon('<path d="M3 6h18M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6M10 11v6M14 11v6"/>'),
  rowAbove: menuIcon('<path d="M5 3h14M4 9l8-6 8 6M12 21V9"/>'),
  rowBelow: menuIcon('<path d="M5 21h14M4 15l8 6 8-6M12 3v12"/>'),
  colLeft: menuIcon('<path d="M3 5v14M9 4l6 8-6 8M21 12H9"/>'),
  colRight: menuIcon('<path d="M21 5v14M15 4l-8 8 8 8M3 12h12"/>'),
  up: menuIcon('<path d="M12 19V5M5 12l7-7 7 7"/>'),
  down: menuIcon('<path d="M12 5v14M19 12l-7 7-7-7"/>'),
  left: menuIcon('<path d="M19 12H5M12 19l-7-7 7-7"/>'),
  right: menuIcon('<path d="M5 12h14M12 5l7 7-7 7"/>'),
  sortAsc: menuIcon('<path d="m3 8 4-4 4 4M7 4v16M21 12h-6M21 16h-4M21 20h-2"/>'),
  sortDesc: menuIcon('<path d="m3 16 4 4 4-4M7 20V4M21 12h-6M21 16h-4M21 20h-2"/>'),
} as const

/**
 * 实时模式表格：单元格内联编辑 + Obsidian 风格的表格交互。
 *
 * · 列顶 / 行左的六点 handle：点击选中整列 / 整行
 * · 最右列 / 最下行边缘的窄条：点击追加列 / 行
 * · 行 hover 底色、按住拖动跨单元格矩形扩选、Ctrl+C 复制为 TSV
 *
 * 【为什么需要 pendingCellState】
 * 整张表是 `Decoration.replace` 的 widget：任何一次提交都会改变文档 ⇒ 装饰重建 ⇒
 * 整个 DOM 被销毁。于是「提交旧格 + 聚焦新格」不可能在同一个 DOM 里完成，
 * 焦点/选区必须记在模块级状态里，由新建出来的 widget 在下一帧恢复。
 */

/** 表格重建后要恢复的光标位置 */
type PendingCaret = 'start' | 'end' | { ratio: number } | { offset: number }

interface PendingCellState {
  /** 归属的表格起始位置；表格内部的编辑不会改变它 */
  tableFrom: number
  /** 过期时间：目标行可能要多等一次 dispatch（例如先提交再追加行） */
  expiresAt: number
  focus?: {
    r: number
    c: number
    caret: PendingCaret
    /** 恢复后要重新选中的文本范围（单元格内格式化后继续编辑） */
    selectFrom?: number
    selectTo?: number
  }
  /** 恢复矩形框选（整行/整列格式化后选中态不能丢） */
  select?: { r1: number; c1: number; r2: number; c2: number }
}

let pendingCellState: PendingCellState | null = null

/** 当前获得焦点的单元格（工具栏格式化、点击换格都依赖它） */
interface ActiveCellRef {
  view: EditorView
  shadow: ShadowRoot
  host: HTMLElement
  td: HTMLElement
  r: number
  c: number
  cell: CellData
  tableFrom: number
}

let activeTableCell: ActiveCellRef | null = null

/** 当前表格的「整行/整列框选」格式化入口，由 widget 在产生框选时挂上 */
let activeTableSelection: { tableFrom: number; apply: (open: string, close: string) => void } | null = null

/** 工具栏按钮在 mousedown 时用它决定是否 preventDefault（保住单元格焦点与选区） */
export function hasActiveTableCell(): boolean {
  return !!activeTableCell && activeTableCell.td.isConnected
}

/** 表格改写前后锁住滚动位置（widget 重建会把焦点甩回顶部） */
function keepViewportStable(view: EditorView, action: () => void): void {
  const scroller = view.scrollDOM
  const top = scroller.scrollTop
  const winTop = window.scrollY
  action()
  const restore = (): void => {
    if (Math.abs(scroller.scrollTop - top) > 2) scroller.scrollTop = top
    if (Math.abs(window.scrollY - winTop) > 2) window.scrollTo(window.scrollX, winTop)
  }
  requestAnimationFrame(() => {
    restore()
    requestAnimationFrame(restore)
  })
}

/**
 * 工具栏格式化入口：表格内选中文本 / 选中整行整列时接管。
 *
 * 返回 true 表示已经处理（Editor.insertMarkdown 应立即返回）；
 * false 表示不在表格场景，交回原有的 CodeMirror 选区逻辑。
 */
export function tryFormatInTable(
  markdown: string,
  mode?: 'wrap' | 'prefix' | 'ordered' | 'link' | 'tag' | 'block',
): boolean {
  const pair = inlinePairOf(markdown, mode)
  if (!pair) {
    // 标题 / 列表 / 链接等前缀型格式对单元格没有意义，但也绝不能落到表格外的
    // CM 光标处（那会在表格外面插入一串语法）。有表格上下文时直接吞掉。
    const inTable = (!!activeTableCell && activeTableCell.td.isConnected) || !!activeTableSelection
    return !!mode && inTable
  }

  // 整行/整列框选优先于「聚焦的单个单元格」：点行/列 handle 时 mousedown 会
  // preventDefault（焦点仍留在原来的单元格里），若先看单元格，加粗就只会加到那一格。
  // 登记表只在「真的有框选」时存在（见 setCellSelection / clearCellSelection）。
  if (activeTableSelection) {
    activeTableSelection.apply(pair.open, pair.close)
    return true
  }

  const act = activeTableCell
  if (act && act.td.isConnected) {
    // 空单元格 / 无变化也要吞掉：否则标记会插到 CM 光标处（表格外）
    formatActiveCell(act, pair.open, pair.close)
    return true
  }
  return false
}

/** 把焦点单元格里的文本选区变成源码标记（重建后恢复焦点与选区） */
function formatActiveCell(act: ActiveCellRef, open: string, close: string): boolean {
  const td = act.td
  // 聚焦态下 td 显示的就是原始 Markdown，DOM 偏移可以直接映射到 cell.text
  const text = td.textContent ?? ''
  let start = 0
  let end = 0
  const snap = readShadowRange(act.shadow)
  if (snap && !snap.collapsed) {
    if (td.contains(snap.startContainer) && td.contains(snap.endContainer)) {
      const a = textOffsetWithin(td, snap.startContainer, snap.startOffset)
      const b = textOffsetWithin(td, snap.endContainer, snap.endOffset)
      start = Math.min(a, b)
      end = Math.max(a, b)
    }
  } else if (!snap && act.shadow.activeElement === td) {
    // 旧 WebKit（macOS 12 实测）读不到 Range，但 toString() 能拿到真实的选中文字：
    // 在格内找它的位置来还原选区。单元格文本很短、命中重复的概率极低；
    // 找不到就退回「整格包裹」，至少不会把标记插到格首空转。
    const selected = readShadowSelectedText()
    if (selected) {
      const at = text.indexOf(selected)
      if (at >= 0) {
        start = at
        end = at + selected.length
      }
    }
  }

  const res = toggleWrap(text, start, end, open, close)
  if (res.text === text) return false

  const raw = act.view.state.doc.sliceString(act.cell.from, act.cell.to)
  const head = raw.match(/^\s*/)?.[0] ?? ''
  const tail = raw.match(/\s*$/)?.[0] ?? ''

  pendingCellState = {
    tableFrom: act.tableFrom,
    expiresAt: Date.now() + 3000,
    focus: {
      r: act.r,
      c: act.c,
      caret: { offset: res.selFrom },
      selectFrom: res.selFrom,
      selectTo: res.selTo,
    },
  }

  keepViewportStable(act.view, () => {
    act.view.dispatch({
      changes: { from: act.cell.from, to: act.cell.to, insert: head + res.text + tail },
    })
  })
  return true
}

/** 某个 Shadow DOM 文本位置在单元格纯文本里的偏移 */
function textOffsetWithin(root: Node, node: Node, offset: number): number {
  const range = document.createRange()
  range.selectNodeContents(root)
  try {
    range.setEnd(node, offset)
  } catch {
    return 0
  }
  return range.toString().length
}

class EditableTableWidget extends WidgetType {
  private _view: EditorView | null = null
  private _cleanup: Array<() => void> = []
  private _ro: ResizeObserver | null = null
  private _raf = 0

  constructor(private readonly data: TableData) { super() }


  eq(other: EditableTableWidget): boolean {
    // 位置也要比：文档前面的内容增删后，闭包里缓存的 cell.from/to 会失效
    if (this.data.from !== other.data.from || this.data.to !== other.data.to) return false
    if (this.data.cells.length !== other.data.cells.length) return false
    if (this.data.colCount !== other.data.colCount) return false
    for (let i = 0; i < this.data.cells.length; i++) {
      if ((this.data.cells[i]?.text ?? '') !== (other.data.cells[i]?.text ?? '')) return false
    }
    for (let i = 0; i < this.data.aligns.length; i++) {
      if (this.data.aligns[i] !== other.data.aligns[i]) return false
    }
    return true
  }

  destroy(): void {
    this.cleanup()
    this._view = null
  }

  private cleanup(): void {
    for (const fn of this._cleanup) {
      try { fn() } catch { /* ignore */ }
    }
    this._cleanup = []
    if (this._raf) { cancelAnimationFrame(this._raf); this._raf = 0 }
    this._ro?.disconnect()
    this._ro = null
  }

  toDOM(view: EditorView): HTMLElement {
    this._view = view
    this.cleanup()

    const host = document.createElement('div')
    host.className = 'cm-live-block cm-live-block--table'

    // Shadow DOM: CM6 的 input/beforeinput 监听器在 light DOM，
    // 看不到 shadow root 内部的事件，避免 CM6 抢占输入
    const shadow = host.attachShadow({ mode: 'open' })

    const style = document.createElement('style')
    style.textContent = `
      .table-wrap {
        position: relative;
        /* 上下留与文本行内边距一致的 2px；左右不再预留手柄/加号的空间 ——
           行/列手柄与本页「+」窄条都浮在表格外侧的正文边距里，
           表格本身和段落左对齐（此前左右各留 24/20px，表格整体看起来缩进）。 */
        padding: 2px 0;
      }
      table { border-collapse: collapse; width: 100%; margin: 0; table-layout: auto; }
      th, td {
        padding: 0.6em 1em;
        border: 1px solid var(--editor-border, #ddd);
        text-align: left;
        cursor: text;
        min-width: 2em;
        outline: none;
      }
      th { background: var(--table-head-bg, var(--editor-surface, #f5f5f5)); font-weight: 600; }
      /* hover 底色不能盖住选中底色：table tr:hover > td 的特异性 (0,1,3)
         高于 td.cell-selected (0,1,1)，会让鼠标所在行看起来没被选中 —— 表现就是
         纵向拖选时「要先越过整行进入下一行才变色」。这里用 :not() 把选中单元格排除，
         并给选中规则同级的特异性。 */
      table tr:hover > th:not(.cell-selected),
      table tr:hover > td:not(.cell-selected) {
        background: color-mix(in srgb, var(--editor-text, #000) 4%, transparent);
      }
      table tr > td.cell-selected,
      table tr > th.cell-selected {
        background: color-mix(in srgb, var(--editor-accent, #4a9eff) 18%, transparent);
      }
      /* 拖选期间只显示选中底色，hover 不再额外染色 */
      .table-wrap.is-selecting table tr:hover > td:not(.cell-selected),
      .table-wrap.is-selecting table tr:hover > th:not(.cell-selected) {
        background: transparent;
      }
      td.cell-placeholder { cursor: default; }
      /* Shadow DOM 里的文本选区不继承宿主页面的 ::selection 规则
         （globals.css 的 *:not(.cm-editor)::selection 穿不过 shadow 边界），
         不写这一段就会退回浏览器默认高亮色，和主题完全无关。 */
      ::selection {
        background-color: var(--editor-selection-bg, rgba(0, 102, 204, 0.35));
        color: var(--editor-text, inherit);
      }
      td:focus, th:focus {
        box-shadow: inset 0 0 0 2px var(--editor-accent, #4a9eff);
      }
      .table-wrap.is-selecting { user-select: none; }
      .table-wrap.is-selecting td, .table-wrap.is-selecting th { cursor: cell; }
      td code, th code {
        font-family: var(--font-mono, monospace);
        background: var(--code-inline-bg, rgba(0,0,0,.06));
        padding: 0.15em 0.35em;
        border-radius: 4px;
      }
      td a, th a { color: var(--code-link, #4a9eff); text-decoration: underline; }
      td img, th img { max-width: 100%; height: auto; vertical-align: middle; }
      td .katex, th .katex { font-size: 1em; }
      td strong, th strong { font-weight: 700; }
      td em, th em { font-style: italic; }
      td s, th s, td del, th del { text-decoration: line-through; }
      .row-handle, .col-handle {
        position: absolute;
        width: 16px;
        height: 16px;
        padding: 0;
        margin: 0;
        display: flex;
        align-items: center;
        justify-content: center;
        border: 1px solid transparent;
        background: transparent;
        color: var(--editor-text, #333);
        border-radius: 4px;
        opacity: 0;
        cursor: pointer;
        z-index: 3;
      }
      .row-handle:hover, .col-handle:hover,
      .row-handle.is-visible, .col-handle.is-visible {
        opacity: 1;
        background: var(--editor-surface, #f5f5f5);
        border-color: var(--editor-border, #ddd);
      }
      .col-handle svg { transform: rotate(90deg); }
      .add-col, .add-row {
        position: absolute;
        padding: 0;
        margin: 0;
        border: 0;
        background: transparent;
        z-index: 4;
        cursor: pointer;
        display: flex;
        align-items: center;
        justify-content: center;
      }
      .add-col { width: 12px; border-radius: 4px; }
      .add-row { height: 12px; border-radius: 4px; }
      .add-col:hover, .add-row:hover {
        background: color-mix(in srgb, var(--editor-accent, #4a9eff) 34%, transparent);
      }
      .add-plus {
        width: 18px;
        height: 18px;
        flex: 0 0 18px;
        display: flex;
        align-items: center;
        justify-content: center;
        font: 600 15px/1 var(--font-mono, monospace);
        color: var(--editor-bg, #fff);
        background: var(--editor-accent, #4a9eff);
        border-radius: 50%;
        opacity: 0;
        transform: scale(0.6);
        box-shadow: 0 1px 5px rgba(0, 0, 0, 0.25);
        pointer-events: none;
      }
      .add-col:hover .add-plus, .add-row:hover .add-plus {
        opacity: 1;
        transform: scale(1);
      }
      /* 右键菜单（对齐 Obsidian 表格菜单的分组与图标） */
      .table-menu {
        position: absolute;
        min-width: 196px;
        padding: 4px;
        background: var(--editor-surface, #fff);
        border: 1px solid var(--editor-border, #ddd);
        border-radius: 6px;
        box-shadow: 0 6px 20px rgba(0, 0, 0, 0.18);
        font-size: 13px;
        color: var(--editor-text, #333);
        z-index: 30;
        user-select: none;
      }
      .menu-item {
        position: relative;
        display: flex;
        align-items: center;
        gap: 8px;
        width: 100%;
        padding: 5px 10px;
        border: 0;
        background: transparent;
        color: inherit;
        font: inherit;
        text-align: left;
        border-radius: 4px;
        cursor: pointer;
        white-space: nowrap;
      }
      .menu-item:hover {
        background: color-mix(in srgb, var(--editor-accent, #4a9eff) 14%, transparent);
      }
      .menu-item svg { width: 15px; height: 15px; opacity: 0.75; flex: 0 0 15px; }
      .menu-item .menu-label { flex: 1; }
      .menu-item .menu-arrow { opacity: 0.6; font-size: 11px; }
      .menu-sep { height: 1px; margin: 4px 6px; background: var(--editor-border, #ddd); opacity: 0.7; }
      .menu-item.has-sub > .submenu {
        position: absolute;
        left: calc(100% - 2px);
        top: -5px;
        min-width: 150px;
        padding: 4px;
        background: var(--editor-surface, #fff);
        border: 1px solid var(--editor-border, #ddd);
        border-radius: 6px;
        box-shadow: 0 6px 20px rgba(0, 0, 0, 0.18);
        display: none;
        z-index: 31;
      }
      .menu-item.has-sub:hover > .submenu { display: block; }
      /* ---- 不支持 color-mix 的引擎（macOS 12 的 WKWebView 实测是 WebKit 15.6）----
         ⚠️ 不能用「先写一条 rgba、再写一条 color-mix」的层叠兜底：color-mix 里带了
         var()，属于「计算后才无效」，按 CSS 变量规范该属性会被重置为初始值，
         反而把前面的兜底一起吃掉。只能用 @supports 整块替换。 */
      @supports not (color: color-mix(in srgb, red, blue)) {
        table tr:hover > th:not(.cell-selected),
        table tr:hover > td:not(.cell-selected) {
          background: var(--compat-text-8, rgba(128, 128, 128, 0.08));
        }
        /* 拖选本身算得对，但底色失效 ⇒ 单元格毫无变化，看起来像「拖不动」 */
        table tr > td.cell-selected,
        table tr > th.cell-selected {
          background: var(--editor-selection-bg, rgba(0, 102, 204, 0.35));
        }
        .add-col:hover, .add-row:hover { background: var(--compat-accent-28, rgba(74, 158, 255, 0.28)); }
        .menu-item:hover { background: var(--compat-accent-14, rgba(74, 158, 255, 0.14)); }
      }
    `

    const wrapper = document.createElement('div')
    wrapper.className = 'table-wrap'
    const table = document.createElement('table')

    const { cells, colCount, aligns } = this.data
    const rowCount = Math.max(1, Math.ceil(cells.length / Math.max(1, colCount)))
    const rows: HTMLTableRowElement[] = []
    const cellMatrix: Array<Array<{ td: HTMLElement; cell: CellData | null }>> = []
    /** td → 坐标/数据：焦点切换、脏数据判断、pending 恢复都靠它 */
    const tds = new WeakMap<HTMLElement, { r: number; c: number; cell: CellData | null }>()
    const cellEl = (r: number, c: number): HTMLElement | null => cellMatrix[r]?.[c]?.td ?? null
    let idx = 0

    const schedule = () => {
      if (this._raf) return
      this._raf = requestAnimationFrame(() => {
        this._raf = 0
        positionOverlays()
      })
    }

    const renderCell = (td: HTMLElement, text: string): void => {
      renderInlineRich(text)
        .then((html) => {
          if (shadow.activeElement !== td) {
            td.innerHTML = html
            schedule()
          }
        })
        .catch(() => { td.textContent = text })
    }

    // 拖选时按需读取单元格矩形：表格会随编辑器滚动，缓存 rect 会立刻过期
    const cellAtPoint = (x: number, y: number): { r: number; c: number } | null => {
      for (let r = 0; r < cellMatrix.length; r++) {
        const row = cellMatrix[r]
        for (let c = 0; c < row.length; c++) {
          const rect = row[c]?.td.getBoundingClientRect()
          if (!rect) continue
          if (x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom) return { r, c }
        }
      }
      return null
    }

    // 单元格扩选状态（矩形，包含首尾）
    let selection: { r1: number; c1: number; r2: number; c2: number } | null = null
    let tableSelectionApi: { tableFrom: number; apply: (open: string, close: string) => void } | null = null
    const clearCellSelection = (): void => {
      if (!selection) return
      selection = null
      for (const row of cellMatrix) {
        for (const item of row) item.td.classList.remove('cell-selected')
      }
      if (activeTableSelection === tableSelectionApi) activeTableSelection = null
    }
    const setCellSelection = (ar: number, ac: number, br: number, bc: number): void => {
      clearCellSelection()
      const r1 = Math.max(0, Math.min(ar, br))
      const r2 = Math.min(rowCount - 1, Math.max(ar, br))
      const c1 = Math.max(0, Math.min(ac, bc))
      const c2 = Math.min(colCount - 1, Math.max(ac, bc))
      selection = { r1, c1, r2, c2 }
      for (let r = r1; r <= r2; r++) {
        const row = cellMatrix[r]
        if (!row) continue
        for (let c = c1; c <= c2; c++) row[c]?.td.classList.add('cell-selected')
      }
      // 只有真的存在框选时才登记：多表格文档里最后挂载的那张不能抢走别人的选区
      if (tableSelectionApi) activeTableSelection = tableSelectionApi
    }

    // 整行/整列格式化的实现放在下方（依赖 readCurrentTable / dispatchCellEdits），
    // 这里先建好登记对象，供 setCellSelection 引用。
    let applyCellSelectionWrap = (_open: string, _close: string): void => { /* 见下方赋值 */ }
    tableSelectionApi = {
      tableFrom: this.data.from,
      apply: (open: string, close: string) => applyCellSelectionWrap(open, close),
    }

    const placeCaret = (td: HTMLElement, x: number, y: number): void => {
      td.focus()
      const node = td.firstChild
      if (!node || node.nodeType !== Node.TEXT_NODE) return
      const textNode = node as Text
      const range = document.createRange()
      let best = textNode.length
      let bestScore = Infinity
      for (let i = 0; i <= textNode.length; i++) {
        range.setStart(textNode, i)
        range.setEnd(textNode, i)
        const rect = range.getClientRects()[0] ?? range.getBoundingClientRect()
        if (!rect || (!rect.width && !rect.height)) continue
        const dy = y < rect.top ? rect.top - y : y > rect.bottom ? y - rect.bottom : 0
        const dx = Math.abs(x - rect.left)
        const score = dy * 10 + dx
        if (score < bestScore) { bestScore = score; best = i }
      }
      setShadowCaret(shadow, textNode, best)
    }

    for (let r = 0; r < rowCount; r++) {
      const tr = document.createElement('tr')
      rows.push(tr)
      const rowItems: Array<{ td: HTMLElement; cell: CellData | null }> = []

      for (let c = 0; c < colCount; c++) {
        const cell = idx < cells.length ? cells[idx] : null
        idx++
        const td: HTMLElement = r === 0 ? document.createElement('th') : document.createElement('td')
        td.style.textAlign = aligns[c] || 'left'
        rowItems.push({ td, cell })
        tds.set(td, { r, c, cell })

        if (!cell) {
          td.className = 'cell-placeholder'
          tr.appendChild(td)
          continue
        }

        td.textContent = cell.text
        td.contentEditable = 'true'

        // 不 preventDefault，让浏览器自然处理光标定位
        td.addEventListener('mousedown', (e: MouseEvent) => {
          e.stopPropagation()
          if (e.button !== 0) return
          // 已经处于编辑态的单元格也要能拖选：只在确定是「拖动」后才退出编辑，
          // 单击仍保留原来的插入光标 / 文本选择（Obsidian 的行为）。
          const wasActive = shadow.activeElement === td
          if (!wasActive) e.preventDefault()
          clearCellSelection()

          const startX = e.clientX
          const startY = e.clientY
          let moved = false

          const onMove = (ev: MouseEvent) => {
            const hit = cellAtPoint(ev.clientX, ev.clientY)
            if (!hit) return
            if (!moved && (Math.hypot(ev.clientX - startX, ev.clientY - startY) > 5 ||
              hit.r !== r || hit.c !== c)) {
              moved = true
              wrapper.classList.add('is-selecting')
              if (wasActive) {
                // 拖动扩选优先于单元格内文本选择
                window.getSelection()?.removeAllRanges()
                td.blur()
              }
            }
            if (moved) {
              ev.preventDefault()
              setCellSelection(r, c, hit.r, hit.c)
            }
          }
          const onUp = (ev: MouseEvent) => {
            window.removeEventListener('mousemove', onMove)
            window.removeEventListener('mouseup', onUp)
            wrapper.classList.remove('is-selecting')
            if (!moved && !wasActive) {
              // 另一格正在编辑且有未提交改动时，「直接聚焦新格」会先触发旧格 blur →
              // 提交文档 → 整张表重建 → 刚聚焦的 DOM 被销毁，于是第一次点击看起来只是
              // 让旧格失焦（用户必须点第二次）。这里先记下目标格与点击位置，
              // 提交后由新 widget 在下一帧恢复焦点。
              const act = shadow.activeElement as HTMLElement | null
              const info = act ? tds.get(act) : undefined
              const dirty = !!act && !!info?.cell && (act.textContent ?? '').trim() !== info.cell.text
              if (act && act !== td && dirty) {
                const rect = td.getBoundingClientRect()
                const ratio = rect.width > 0
                  ? Math.min(1, Math.max(0, (ev.clientX - rect.left) / rect.width))
                  : 1
                pendingCellState = {
                  tableFrom: this.data.from,
                  expiresAt: Date.now() + 3000,
                  focus: { r, c, caret: { ratio } },
                }
                act.blur()
              } else {
                // 单击 = 进入编辑；手动放置光标，避免伸出表格选中其它行
                placeCaret(td, ev.clientX, ev.clientY)
              }
            }
          }
          window.addEventListener('mousemove', onMove)
          window.addEventListener('mouseup', onUp)
        })

        // 进入单元格时切成源码文本：否则 contentEditable 编辑的是渲染后的 HTML，
        // 回写时 `**加粗**`、反引号这些标记会被一并丢掉。
        td.addEventListener('focus', () => {
          activeTableCell = { view, shadow, host, td, r, c, cell, tableFrom: this.data.from }
          if (td.textContent !== cell.text) {
            td.textContent = cell.text
            setShadowCaretInElement(shadow, td, 'end')
          }
        })

        // 拦截所有输入事件，防止穿透到 CM6
        td.addEventListener('beforeinput', (e) => { e.stopPropagation() })
        td.addEventListener('input', (e) => { e.stopPropagation(); schedule() })
        // 渲染后的链接只是展示用：不要让点击跳出应用的 "无头浏览器" 导航
        td.addEventListener('click', (e) => {
          if ((e.target as Element | null)?.closest?.('a')) e.preventDefault()
        })

        td.addEventListener('keydown', (e: KeyboardEvent) => {
          e.stopPropagation()
          // 输入法组字期间不拦截：Enter / 方向键属于候选词操作，
          // 拦下来会直接增行 / 跳格（中文输入时最容易踩到）。
          if (e.isComposing || e.keyCode === 229) return
          if (e.key === 'Escape') {
            e.preventDefault()
            td.textContent = cell.text
            td.blur()
            return
          }
          if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault()
            const t = resolveEditable({ r, c }, (rr) => enterTarget(rr, c, rowCount), true)
            if (!t) return
            if (t.addRow) appendRowAndFocus(t.c)
            else focusCell(t.r, t.c, 'end')
            return
          }
          if (e.key === 'Tab') {
            e.preventDefault()
            const dir = e.shiftKey ? -1 : 1
            const t = resolveEditable(
              { r, c },
              (rr, cc) => tabTarget(rr, cc, rowCount, colCount, dir),
              dir > 0,
            )
            if (!t) return
            if (t.addRow) appendRowAndFocus(t.c)
            else focusCell(t.r, t.c, e.shiftKey ? 'start' : 'end')
            return
          }
          if (e.key === 'ArrowUp' || e.key === 'ArrowDown' ||
              e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
            // 只在文本边界切格：单元格内还需要能正常移动光标
            if (!caretAtEdge(td, e.key)) return
            const t = resolveEditable(
              { r, c },
              (rr, cc) => arrowTarget(rr, cc, rowCount, colCount, e.key as 'ArrowUp' | 'ArrowDown' | 'ArrowLeft' | 'ArrowRight'),
              false,
            )
            if (!t) return
            e.preventDefault()
            focusCell(t.r, t.c, 'end')
          }
        })

        // blur 时提交修改
        td.addEventListener('blur', () => {
          if (activeTableCell?.td === td) activeTableCell = null
          const newText = (td.textContent ?? '').trim()
          if (newText !== cell.text) {
            withStableViewport(() => {
              const raw = this.view.state.doc.sliceString(cell.from, cell.to)
              const head = raw.match(/^(\s*)/)?.[1] ?? ''
              const tail = raw.match(/(\s*)$/)?.[1] ?? ''
              this.view.dispatch({
                changes: { from: cell.from, to: cell.to, insert: head + newText + tail },
              })
            })
          } else {
            renderCell(td, cell.text)
          }
        })

        tr.appendChild(td)
      }

      table.appendChild(tr)
      cellMatrix.push(rowItems)
    }

    wrapper.appendChild(table)

    // --- 行 / 列 handle ---
    const rowHandles: HTMLButtonElement[] = []
    const colHandles: HTMLButtonElement[] = []

    for (let r = 0; r < rowCount; r++) {
      const handle = document.createElement('button')
      handle.type = 'button'
      handle.className = 'row-handle'
      handle.title = tTable('selectRow')
      handle.innerHTML = TABLE_HANDLE_ICON
      handle.addEventListener('mousedown', (e) => { e.preventDefault(); e.stopPropagation() })
      handle.addEventListener('click', (e) => {
        e.preventDefault()
        e.stopPropagation()
        setCellSelection(r, 0, r, colCount - 1)
      })
      wrapper.appendChild(handle)
      rowHandles.push(handle)
    }

    for (let c = 0; c < colCount; c++) {
      const handle = document.createElement('button')
      handle.type = 'button'
      handle.className = 'col-handle'
      handle.title = tTable('selectColumn')
      handle.innerHTML = TABLE_HANDLE_ICON
      handle.addEventListener('mousedown', (e) => { e.preventDefault(); e.stopPropagation() })
      handle.addEventListener('click', (e) => {
        e.preventDefault()
        e.stopPropagation()
        setCellSelection(0, c, rowCount - 1, c)
      })
      wrapper.appendChild(handle)
      colHandles.push(handle)
    }

    // --- 边缘「+」窄条 ---
    const addCol = document.createElement('button')
    addCol.type = 'button'
    addCol.className = 'add-col'
    addCol.title = tTable('addColumn')
    const addColPlus = document.createElement('span')
    addColPlus.className = 'add-plus'
    addColPlus.textContent = '+'
    addCol.appendChild(addColPlus)
    addCol.addEventListener('mousedown', (e) => { e.preventDefault(); e.stopPropagation() })
    addCol.addEventListener('click', (e) => {
      e.preventDefault()
      e.stopPropagation()
      commitAndInsert(addTableColumn)
    })

    const addRow = document.createElement('button')
    addRow.type = 'button'
    addRow.className = 'add-row'
    addRow.title = tTable('addRow')
    const addRowPlus = document.createElement('span')
    addRowPlus.className = 'add-plus'
    addRowPlus.textContent = '+'
    addRow.appendChild(addRowPlus)
    addRow.addEventListener('mousedown', (e) => { e.preventDefault(); e.stopPropagation() })
    addRow.addEventListener('click', (e) => {
      e.preventDefault()
      e.stopPropagation()
      commitAndInsert(addTableRow)
    })

    wrapper.appendChild(addCol)
    wrapper.appendChild(addRow)

    // 行 / 列 handle 的显隐：用 mousemove + 缓存的单元格矩形判断，比 tr 的
    // mouseenter 在 Shadow DOM / 虚拟滚动下更可靠。
    const hideHandles = (): void => {
      for (const h of rowHandles) h.classList.remove('is-visible')
      for (const h of colHandles) h.classList.remove('is-visible')
    }
    wrapper.addEventListener('mousemove', (e) => {
      const hit = cellAtPoint(e.clientX, e.clientY)
      for (let r = 0; r < rowHandles.length; r++) {
        rowHandles[r].classList.toggle('is-visible', !!hit && hit.r === r)
      }
      for (let c = 0; c < colHandles.length; c++) {
        colHandles[c].classList.toggle('is-visible', !!hit && hit.r === 0 && hit.c === c)
      }
    })
    wrapper.addEventListener('mouseleave', hideHandles)

    /**
     * 点「+」时如果还有单元格在编辑，先 blur 提交，再按最新文档长度取表格源码，
     * 否则第二次 dispatch 会基于旧位置把内容改错。
     */
    const commitAndInsert = (transform: (source: string) => string): void => {
      withStableViewport(() => {
        const active = shadow.activeElement as HTMLElement | null
        const before = view.state.doc.length
        if (active && table.contains(active) && active.isContentEditable) active.blur()
        const delta = view.state.doc.length - before
        const source = view.state.doc.sliceString(this.data.from, this.data.to + delta)
        const next = transform(source)
        view.dispatch({
          changes: { from: this.data.from, to: this.data.to + delta, insert: next },
        })
      })
    }

    /* ---------------- 右键菜单 ---------------- */

    let activeMenu: HTMLElement | null = null
    const closeTableMenu = (): void => {
      activeMenu?.remove()
      activeMenu = null
    }

    /** 先提交正在编辑的单元格，再返回最新的表格源码与各行绝对起点 */
    const readCurrentTable = () => {
      const active = shadow.activeElement as HTMLElement | null
      const before = view.state.doc.length
      if (active && table.contains(active) && active.isContentEditable) active.blur()
      const end = this.data.to + (view.state.doc.length - before)
      const text = view.state.doc.sliceString(this.data.from, end)
      const lines: Array<{ text: string; from: number }> = []
      let offset = this.data.from
      for (const lineText of text.replace(/\r\n?/g, '\n').split('\n')) {
        lines.push({ text: lineText, from: offset })
        offset += lineText.length + 1
      }
      return { from: this.data.from, to: end, text, lines }
    }

    /**
     * 表格改写前后锁住滚动位置。
     *
     * 整张表是 `Decoration.replace` 的 widget，任何一次改动都会把整块 DOM 重建；
     * 如果此时焦点正落在被移除的单元格 / 菜单按钮上，WebView（Tauri 的 WebView2
     * 尤其明显）会把 `.cm-scroller` 甩回顶部，长文档下用户就得重新找位置。
     * CM 的重新测量发生在 rAF 里，所以连续校正两帧。
     */
    const withStableViewport = (action: () => void): void => {
      keepViewportStable(view, action)
    }

    /* ---------------- 键盘 / 点击换格 ---------------- */

    /** 把光标放进指定单元格（caret 可以是文本边界，也可以是近似位置） */
    const placeCaretAt = (td: HTMLElement, caret: PendingCaret): void => {
      td.focus()
      const text = td.textContent ?? ''
      let offset: number
      if (typeof caret === 'object' && 'ratio' in caret) offset = Math.round(caret.ratio * text.length)
      else if (typeof caret === 'object') offset = caret.offset
      else offset = caret === 'start' ? 0 : text.length
      offset = Math.max(0, Math.min(offset, text.length))
      // 空单元格没有文本节点，光标只能挂在元素本身；setShadowCaret 负责区分引擎写法。
      const node = td.firstChild
      if (node && node.nodeType === Node.TEXT_NODE) setShadowCaret(shadow, node as Text, offset)
      else setShadowCaret(shadow, td, 0)
    }

    /** 光标是否位于单元格文本边界（方向键只在此时切格，否则单元格内没法编辑） */
    const caretAtEdge = (td: HTMLElement, key: string): boolean => {
      // ⚠️ 选区必须从 shadow 作用域读：Chrome 要走非标准的 shadowRoot.getSelection()，
      // 较新的 WebKit 只能走 getComposedRanges —— 两者的 window.getSelection() 都只会
      // 返回锚在宿主上的假 Range，读不到真实偏移（详见 shadowSelection.ts）。
      const snap = readShadowRange(shadow)
      const len = (td.textContent ?? '').length
      const info = snap && {
        offset: textOffsetWithin(td, snap.startContainer, snap.startOffset),
        collapsed: snap.collapsed,
        inside: td.contains(snap.startContainer),
      }
      // 旧 WebKit（实测 macOS 12 WKWebView）两样都没有：用 modify + toString 探测一次。
      // 只有真的读不到时才探测，Chrome / 新 WebKit 上不会走到这里。
      const probe = info
        ? 'unknown'
        : probeCaretEdge(key === 'ArrowLeft' ? 'backward' : 'forward')
      return caretAtEdgeWithProbe(
        info,
        probe,
        key as 'ArrowUp' | 'ArrowDown' | 'ArrowLeft' | 'ArrowRight',
        len,
      )
    }

    /**
     * 沿某个方向找到「可编辑」的单元格。
     *
     * 表格行比表头短时，缺的列是 `cell-placeholder`（无 contentEditable），
     * 直接聚焦会失败、Tab 就卡住。这里按同一方向继续找（最多绕一圈）。
     */
    const resolveEditable = (
      start: { r: number; c: number },
      step: (r: number, c: number) => CellTarget | null,
      allowAddRow: boolean,
    ): CellTarget | null => {
      let cur = start
      for (let guard = 0; guard <= rowCount * colCount; guard++) {
        const t = step(cur.r, cur.c)
        if (!t) return null
        if (t.addRow) return allowAddRow ? t : null
        if (cellEl(t.r, t.c)?.isContentEditable) return t
        cur = { r: t.r, c: t.c }
      }
      return null
    }

    /**
     * 切到目标单元格。
     *
     * 若当前格有未提交改动，先记 pending 再 blur：blur 触发的提交会让整表重建，
     * 目标格只能由新建出来的 DOM 恢复（这也是「点两次才换格」的根因）。
     */
    const focusCell = (r: number, c: number, caret: PendingCaret): void => {
      const target = cellEl(r, c)
      if (!target || !target.isContentEditable) return
      const active = shadow.activeElement as HTMLElement | null
      if (active === target) {
        placeCaretAt(target, caret)
        return
      }
      const info = active ? tds.get(active) : undefined
      const dirty = !!active && !!info?.cell && (active.textContent ?? '').trim() !== info.cell.text
      if (active && dirty) {
        pendingCellState = {
          tableFrom: this.data.from,
          expiresAt: Date.now() + 3000,
          focus: { r, c, caret },
        }
        active.blur()
        return
      }
      if (active) active.blur()
      placeCaretAt(target, caret)
    }

    /** Enter / Tab 在末行触发：提交当前格并追加一行，再聚焦新行的目标列 */
    const appendRowAndFocus = (c: number): void => {
      pendingCellState = {
        tableFrom: this.data.from,
        expiresAt: Date.now() + 3000,
        focus: { r: rowCount, c, caret: 'start' },
      }
      commitAndInsert(addTableRow)
    }

    const cellSpanAt = (
      cur: ReturnType<typeof readCurrentTable>,
      r: number,
      c: number,
    ) => {
      // 表头是第 0 行；正文行 r 对应源码第 r+1 行（第 1 行是分隔行）
      const line = cur.lines[r === 0 ? 0 : r + 1]
      if (!line) return null
      return parseTableRow(line.text, line.from)[c] ?? null
    }

    const selectionToTsv = (): string => {
      if (!selection) return ''
      const cur = readCurrentTable()
      const out: string[] = []
      for (let r = selection.r1; r <= selection.r2; r++) {
        const parts: string[] = []
        for (let c = selection.c1; c <= selection.c2; c++) {
          parts.push(cellSpanAt(cur, r, c)?.text ?? '')
        }
        out.push(parts.join('\t'))
      }
      return out.join('\n')
    }

    const writeClipboard = async (text: string): Promise<void> => {
      // 进程内副本只作为兜底：正常情况下原生插件会直接写系统剪贴板
      lastTableClipboard = text
      await writeClipboardText(text)
    }

    const readClipboard = async (): Promise<string> => {
      // 原生路径通常立即返回；浏览器开发模式下 readText() 在无权限时可能一直挂起，
      // 保留超时避免右键菜单卡在「等待剪贴板」，超时后退回进程内副本。
      try {
        const text = await Promise.race([
          readClipboardText(),
          new Promise<null>((resolve) => setTimeout(() => resolve(null), 400)),
        ])
        if (text) return text
      } catch { /* 无权限 / 非安全上下文 */ }
      return lastTableClipboard
    }

    const dispatchCellEdits = (edits: Array<{ from: number; to: number; insert: string }>): void => {
      if (edits.length === 0) return
      closeTableMenu()
      clearCellSelection()
      view.dispatch({ changes: [...edits].sort((a, b) => a.from - b.from) })
    }

    /** 只清内容、保留单元格与表格结构（缩进空格也保留） */
    const clearSelectedCells = (): void => {
      if (!selection) return
      const sel = selection
      withStableViewport(() => {
        const cur = readCurrentTable()
        const edits: Array<{ from: number; to: number; insert: string }> = []
        for (let r = sel.r1; r <= sel.r2; r++) {
          for (let c = sel.c1; c <= sel.c2; c++) {
            const span = cellSpanAt(cur, r, c)
            if (!span) continue
            const raw = view.state.doc.sliceString(span.from, span.to)
            const head = raw.match(/^\s*/)?.[0] ?? ''
            const tail = raw.match(/\s*$/)?.[0] ?? ''
            edits.push({ from: span.from, to: span.to, insert: head + tail })
          }
        }
        dispatchCellEdits(edits)
      })
    }

    const pasteIntoSelection = (text: string): void => {
      if (!selection) return
      const sel = selection
      withStableViewport(() => {
        const cur = readCurrentTable()
        const matrix = text
          .replace(/\r\n?/g, '\n')
          .replace(/\n+$/, '')
          .split('\n')
          .map((line) => line.split('\t'))
        const edits: Array<{ from: number; to: number; insert: string }> = []
        for (let i = 0; i < matrix.length; i++) {
          const r = sel.r1 + i
          if (r > rowCount - 1) break
          for (let j = 0; j < matrix[i].length; j++) {
            const c = sel.c1 + j
            if (c > colCount - 1) break
            const span = cellSpanAt(cur, r, c)
            if (!span) continue
            const raw = view.state.doc.sliceString(span.from, span.to)
            const head = raw.match(/^\s*/)?.[0] ?? ''
            const tail = raw.match(/\s*$/)?.[0] ?? ''
            edits.push({ from: span.from, to: span.to, insert: head + matrix[i][j] + tail })
          }
        }
        dispatchCellEdits(edits)
      })
    }

    /** 整表源码级改写（插入/删除/移动/对齐/排序） */
    const applyTableSource = (transform: (source: string) => string): void => {
      withStableViewport(() => {
        const cur = readCurrentTable()
        const next = transform(cur.text)
        closeTableMenu()
        if (next === cur.text) return
        clearCellSelection()
        view.dispatch({ changes: { from: cur.from, to: cur.to, insert: next } })
      })
    }

    const applyAlign = (align: TableAlign): void => {
      if (!selection) return
      const cols: number[] = []
      for (let c = selection.c1; c <= selection.c2; c++) cols.push(c)
      applyTableSource((source) => cols.reduce((acc, c) => setTableColumnAlign(acc, c, align), source))
    }

    /**
     * 对矩形框选内的每个单元格做行内标记 toggle（整行/整列统一加粗等）。
     * 空单元格跳过：写入 `****` 只会留下无意义标记。
     */
    applyCellSelectionWrap = (open: string, close: string): void => {
      if (!selection) return
      const sel = { ...selection }
      withStableViewport(() => {
        const cur = readCurrentTable()
        const edits: Array<{ from: number; to: number; insert: string }> = []
        for (let r = sel.r1; r <= sel.r2; r++) {
          for (let c = sel.c1; c <= sel.c2; c++) {
            const span = cellSpanAt(cur, r, c)
            if (!span) continue
            const raw = view.state.doc.sliceString(span.from, span.to)
            const head = raw.match(/^\s*/)?.[0] ?? ''
            const tail = raw.match(/\s*$/)?.[0] ?? ''
            const inner = raw.trim()
            if (!inner) continue
            const res = toggleWrap(inner, 0, 0, open, close)
            if (res.text === inner) continue
            edits.push({ from: span.from, to: span.to, insert: head + res.text + tail })
          }
        }
        if (edits.length === 0) return
        // 重建后恢复框选：dispatchCellEdits 会清掉当前选中态
        pendingCellState = {
          tableFrom: this.data.from,
          expiresAt: Date.now() + 3000,
          select: sel,
        }
        dispatchCellEdits(edits)
      })
    }

    const deleteSelection = (): void => {
      if (!selection) return
      const { r1, c1, r2, c2 } = selection
      const wholeRows = c1 === 0 && c2 === colCount - 1
      const wholeCols = r1 === 0 && r2 === rowCount - 1
      if (wholeRows) {
        const indices: number[] = []
        // 表头行不能删；只选表头时退化为清空
        for (let r = Math.max(1, r1); r <= r2; r++) indices.push(r + 1)
        if (indices.length > 0) {
          applyTableSource((source) => deleteTableRows(source, indices))
          return
        }
        clearSelectedCells()
        return
      }
      if (wholeCols) {
        const indices: number[] = []
        for (let c = c1; c <= c2; c++) indices.push(c)
        if (indices.length < colCount) {
          applyTableSource((source) => deleteTableColumns(source, indices))
          return
        }
        // 全部列都选中时至少留一列，否则表格语法失效
        clearSelectedCells()
        return
      }
      clearSelectedCells()
    }

    const separator = (): HTMLElement => {
      const sep = document.createElement('div')
      sep.className = 'menu-sep'
      return sep
    }

    const buildMenuItem = (icon: string, label: string, onClick: () => void): HTMLButtonElement => {
      const item = document.createElement('button')
      item.type = 'button'
      item.className = 'menu-item'
      item.setAttribute('role', 'menuitem')
      item.innerHTML = icon
      const text = document.createElement('span')
      text.className = 'menu-label'
      text.textContent = label
      item.appendChild(text)
      item.addEventListener('click', (e) => {
        e.preventDefault()
        e.stopPropagation()
        onClick()
      })
      return item
    }

    const buildSubmenuItem = (
      icon: string,
      label: string,
      entries: Array<[string, string, () => void]>,
    ): HTMLElement => {
      const item = document.createElement('div')
      item.className = 'menu-item has-sub'
      item.innerHTML = icon
      const text = document.createElement('span')
      text.className = 'menu-label'
      text.textContent = label
      item.appendChild(text)
      const arrow = document.createElement('span')
      arrow.className = 'menu-arrow'
      arrow.textContent = '▸'
      item.appendChild(arrow)
      const submenu = document.createElement('div')
      submenu.className = 'submenu'
      for (const [subIcon, subLabel, action] of entries) {
        submenu.appendChild(buildMenuItem(subIcon, subLabel, action))
      }
      item.appendChild(submenu)
      return item
    }

    const openTableMenu = (clientX: number, clientY: number): void => {
      closeTableMenu()
      if (!selection) return
      const { r1, c1, r2, c2 } = selection
      const singleRow = r1 === r2
      const singleCol = c1 === c2
      const wholeRows = c1 === 0 && c2 === colCount - 1
      const wholeCols = r1 === 0 && r2 === rowCount - 1

      const menu = document.createElement('div')
      menu.className = 'table-menu'
      menu.setAttribute('role', 'menu')

      menu.appendChild(buildMenuItem(TABLE_MENU_ICONS.cut, tTable('cut'), () => {
        void writeClipboard(selectionToTsv()).then(() => clearSelectedCells())
      }))
      menu.appendChild(buildMenuItem(TABLE_MENU_ICONS.copy, tTable('copy'), () => {
        void writeClipboard(selectionToTsv())
        closeTableMenu()
      }))
      menu.appendChild(buildMenuItem(TABLE_MENU_ICONS.paste, tTable('paste'), () => {
        void readClipboard().then((text) => {
          if (text) pasteIntoSelection(text)
          else closeTableMenu()
        })
      }))
      menu.appendChild(separator())
      menu.appendChild(buildSubmenuItem(TABLE_MENU_ICONS.format, tTable('format'), [
        [TABLE_MENU_ICONS.alignLeft, tTable('alignLeft'), () => applyAlign('left')],
        [TABLE_MENU_ICONS.alignCenter, tTable('alignCenter'), () => applyAlign('center')],
        [TABLE_MENU_ICONS.alignRight, tTable('alignRight'), () => applyAlign('right')],
      ]))

      const insertItems: HTMLElement[] = []
      if (singleRow) {
        // 表头（r1=0）没有「上方」行，插到分隔行之后作为第一条正文行
        insertItems.push(buildMenuItem(TABLE_MENU_ICONS.rowAbove, tTable('insertRowAbove'), () =>
          applyTableSource((source) => insertTableRow(source, r1 === 0 ? 2 : r1 + 1))))
        insertItems.push(buildMenuItem(TABLE_MENU_ICONS.rowBelow, tTable('insertRowBelow'), () =>
          applyTableSource((source) => insertTableRow(source, r2 + 2))))
      }
      if (singleCol) {
        insertItems.push(buildMenuItem(TABLE_MENU_ICONS.colLeft, tTable('insertColumnLeft'), () =>
          applyTableSource((source) => insertTableColumn(source, c1))))
        insertItems.push(buildMenuItem(TABLE_MENU_ICONS.colRight, tTable('insertColumnRight'), () =>
          applyTableSource((source) => insertTableColumn(source, c2 + 1))))
      }
      if (insertItems.length > 0) {
        menu.appendChild(separator())
        for (const item of insertItems) menu.appendChild(item)
      }

      const moveItems: HTMLElement[] = []
      if (singleRow && r1 > 0) {
        moveItems.push(buildMenuItem(TABLE_MENU_ICONS.up, tTable('moveRowUp'), () =>
          applyTableSource((source) => moveTableRow(source, r1 + 1, -1))))
        moveItems.push(buildMenuItem(TABLE_MENU_ICONS.down, tTable('moveRowDown'), () =>
          applyTableSource((source) => moveTableRow(source, r1 + 1, 1))))
      }
      if (singleCol) {
        moveItems.push(buildMenuItem(TABLE_MENU_ICONS.left, tTable('moveColumnLeft'), () =>
          applyTableSource((source) => moveTableColumn(source, c1, -1))))
        moveItems.push(buildMenuItem(TABLE_MENU_ICONS.right, tTable('moveColumnRight'), () =>
          applyTableSource((source) => moveTableColumn(source, c1, 1))))
      }
      if (moveItems.length > 0) {
        menu.appendChild(separator())
        for (const item of moveItems) menu.appendChild(item)
      }

      if (singleCol) {
        menu.appendChild(separator())
        menu.appendChild(buildMenuItem(TABLE_MENU_ICONS.sortAsc, tTable('sortAscending'), () =>
          applyTableSource((source) => sortTableRows(source, c1, 'asc'))))
        menu.appendChild(buildMenuItem(TABLE_MENU_ICONS.sortDesc, tTable('sortDescending'), () =>
          applyTableSource((source) => sortTableRows(source, c1, 'desc'))))
      }

      menu.appendChild(separator())
      menu.appendChild(buildMenuItem(TABLE_MENU_ICONS.eraser, tTable('clearCells'), () => clearSelectedCells()))
      menu.appendChild(buildMenuItem(
        TABLE_MENU_ICONS.trash,
        wholeRows ? tTable('deleteRows') : wholeCols ? tTable('deleteColumns') : tTable('deleteCells'),
        () => deleteSelection(),
      ))

      wrapper.appendChild(menu)
      const wrapRect = wrapper.getBoundingClientRect()
      const menuRect = menu.getBoundingClientRect()
      let left = clientX - wrapRect.left
      let top = clientY - wrapRect.top
      if (clientX + menuRect.width > window.innerWidth - 8) {
        left = clientX - wrapRect.left - menuRect.width
      }
      if (clientY + menuRect.height > window.innerHeight - 8) {
        top = clientY - wrapRect.top - menuRect.height
      }
      menu.style.left = `${Math.max(4, Math.round(left))}px`
      menu.style.top = `${Math.max(4, Math.round(top))}px`
      activeMenu = menu
    }

    wrapper.addEventListener('contextmenu', (e) => {
      const target = e.target as Element | null
      const handle = target?.closest?.('.row-handle, .col-handle') as HTMLElement | null
      if (handle) {
        const r = rowHandles.indexOf(handle as HTMLButtonElement)
        if (r >= 0) setCellSelection(r, 0, r, colCount - 1)
        const c = colHandles.indexOf(handle as HTMLButtonElement)
        if (c >= 0) setCellSelection(0, c, rowCount - 1, c)
      } else {
        const hit = cellAtPoint(e.clientX, e.clientY)
        if (!hit) return
        const inside = selection &&
          hit.r >= selection.r1 && hit.r <= selection.r2 &&
          hit.c >= selection.c1 && hit.c <= selection.c2
        if (!inside) setCellSelection(hit.r, hit.c, hit.r, hit.c)
      }
      e.preventDefault()
      e.stopPropagation()
      openTableMenu(e.clientX, e.clientY)
    })

    const onMenuKeyDown = (e: KeyboardEvent): void => {
      if (e.key === 'Escape' && activeMenu) {
        e.preventDefault()
        closeTableMenu()
      }
    }
    window.addEventListener('keydown', onMenuKeyDown, true)
    this._cleanup.push(() => window.removeEventListener('keydown', onMenuKeyDown, true))
    this._cleanup.push(closeTableMenu)

    // --- 定位 handle / 窄条（表格异步渲染会改变列宽，用 ResizeObserver 跟随） ---
    let positionOverlays = (): void => { /* 在下方赋值 */ }

    positionOverlays = (): void => {
      const wrapRect = wrapper.getBoundingClientRect()
      const tableRect = table.getBoundingClientRect()

      for (let r = 0; r < rowCount; r++) {
        const rect = rows[r].getBoundingClientRect()
        const handle = rowHandles[r]
        if (!handle) continue
        handle.style.left = `${tableRect.left - wrapRect.left - 16}px`
        handle.style.top = `${rect.top - wrapRect.top + rect.height / 2 - 8}px`
      }

      const headerCells = rows[0]?.children
      for (let c = 0; c < colCount; c++) {
        const cellEl = headerCells?.[c] as HTMLElement | undefined
        const handle = colHandles[c]
        if (!cellEl || !handle) continue
        const rect = cellEl.getBoundingClientRect()
        handle.style.left = `${rect.left - wrapRect.left + rect.width / 2 - 8}px`
        handle.style.top = `${tableRect.top - wrapRect.top - 16}px`
      }

      addCol.style.left = `${tableRect.right - wrapRect.left + 2}px`
      addCol.style.top = `${tableRect.top - wrapRect.top}px`
      addCol.style.height = `${tableRect.height}px`

      addRow.style.left = `${tableRect.left - wrapRect.left}px`
      addRow.style.top = `${tableRect.bottom - wrapRect.top + 2}px`
      addRow.style.width = `${tableRect.width}px`
    }

    // 点击表格外部时清掉扩选 / 关闭菜单，避免离开表格后仍留着蓝色单元格。
    // 但点工具栏（顶部格式条 / 划词助手）不能清：用户正是在「选好整行整列 → 点加粗」
    // 这条路径上，清掉选中态就会表现为「设置格式无反应」。
    const isToolbarChrome = (path: EventTarget[]): boolean =>
      path.some((node) => {
        const el = node as Element | null
        if (!el || !(el as any).classList) return false
        return el.classList.contains('toolbar') || el.classList.contains('selection-toolbar')
      })

    const onOutsideMouseDown = (e: MouseEvent) => {
      const path = typeof e.composedPath === 'function' ? e.composedPath() : []
      const insideHost = path.includes(host)
      if (!activeMenu || !path.includes(activeMenu)) closeTableMenu()
      if (!insideHost && !isToolbarChrome(path) && selection) clearCellSelection()
    }
    window.addEventListener('mousedown', onOutsideMouseDown, true)
    this._cleanup.push(() => window.removeEventListener('mousedown', onOutsideMouseDown, true))

    // 拖动扩选时复制成 TSV（与 Obsidian / Excel 一致）
    host.addEventListener('copy', (e) => {
      if (!selection) return
      const active = shadow.activeElement as HTMLElement | null
      if (active && table.contains(active) && active.isContentEditable) return
      e.clipboardData?.setData('text/plain', selectionToTsv())
      e.preventDefault()
    })

    shadow.appendChild(style)
    shadow.appendChild(wrapper)

    // 单元格内容按行内 Markdown 渲染（加粗 / 行内代码 / 链接 / 公式）
    for (const row of cellMatrix) {
      for (const { td, cell } of row) {
        if (cell) renderCell(td, cell.text)
      }
    }

    // KaTeX 的 CSS 不穿透 Shadow DOM，单元格含公式时单独注入一份
    if (this.data.cells.some((c) => c?.text.includes('$'))) {
      loadKatexCss().then((css) => {
        if (!css) return
        const katexStyle = document.createElement('style')
        katexStyle.setAttribute('data-katex', '')
        katexStyle.textContent = css
        shadow.appendChild(katexStyle)
        schedule()
      })
    }

    /* ---------------- 重建后的焦点 / 框选恢复 ---------------- */

    const consumePendingCell = (): void => {
      const p = pendingCellState
      if (!p) return
      if (Date.now() > p.expiresAt) { pendingCellState = null; return }
      if (p.tableFrom !== this.data.from) return
      // 目标行可能要在第二次 dispatch 后才存在（例如「先提交再追加一行」），
      // 此时保留 pending，交给下一个 widget 处理。
      if (p.focus && !cellEl(p.focus.r, p.focus.c)) return
      pendingCellState = null
      if (p.select) setCellSelection(p.select.r1, p.select.c1, p.select.r2, p.select.c2)
      if (!p.focus) return
      const td = cellEl(p.focus.r, p.focus.c)
      if (!td) return
      placeCaretAt(td, p.focus.caret)
      if (p.focus.selectFrom == null || p.focus.selectTo == null) return
      const node = td.firstChild
      if (!node || node.nodeType !== Node.TEXT_NODE) return
      const text = node as Text
      const from = Math.min(p.focus.selectFrom, text.length)
      const to = Math.min(p.focus.selectTo, text.length)
      setShadowRange(shadow, text, from, text, to)
    }

    // 两个时机都试：
    // · queueMicrotask：dispatch 返回后 DOM 已经插入，能立刻恢复焦点（后台标签页里
    //   rAF 会被节流到 1s，只靠 rAF 会让「点完加粗后单元格要等一下才回来」）
    // · rAF：兜住 DOM 尚未插入 / 需要等一帧测量的情况
    const consumeIfConnected = (): void => {
      if (host.isConnected) consumePendingCell()
    }
    queueMicrotask(consumeIfConnected)
    const pendingRaf = requestAnimationFrame(consumeIfConnected)
    this._cleanup.push(() => cancelAnimationFrame(pendingRaf))

    this._cleanup.push(() => {
      // 整表被外部改动销毁时 blur 可能不会触发，这里兜住
      if (activeTableCell?.host === host) activeTableCell = null
      if (activeTableSelection === tableSelectionApi) activeTableSelection = null
    })

    this._ro = new ResizeObserver(schedule)
    this._ro.observe(table)
    this._cleanup.push(() => this._ro?.disconnect())
    schedule()

    return host
  }

  private get view(): EditorView {
    if (!this._view) throw new Error('Widget not mounted')
    return this._view
  }

  ignoreEvent(): boolean { return true }
}
/* ------------------------------------------------------------------ */
/*  Extract table data from syntax tree                                 */
/* ------------------------------------------------------------------ */

function extractTableData(state: EditorState, tableNode: any): TableData | null {
  const startLine = state.doc.lineAt(tableNode.from).number
  const endLine = state.doc.lineAt(Math.min(tableNode.to, state.doc.length)).number
  if (endLine < startLine + 1) return null

  const headerLine = state.doc.line(startLine)
  const headerCells = parseTableRow(headerLine.text, headerLine.from)
  const colCount = headerCells.length
  if (colCount === 0) return null

  // 第 2 行是分隔行；从第 3 行起是正文。空单元格保留为 null（见 parseTableRow 的说明）。
  const cells: Array<CellData | null> = headerCells.map((c) => ({ ...c }))
  for (let ln = startLine + 2; ln <= endLine; ln++) {
    const line = state.doc.line(ln)
    if (!line.text.trim()) {
      for (let c = 0; c < colCount; c++) cells.push(null)
      continue
    }
    const row = parseTableRow(line.text, line.from)
    for (let c = 0; c < colCount; c++) {
      const cell = row[c]
      cells.push(cell ? { ...cell } : null)
    }
  }

  return {
    cells,
    colCount,
    aligns: tableAligns(state, tableNode),
    from: tableNode.from,
    to: tableNode.to,
    source: state.doc.sliceString(tableNode.from, tableNode.to),
  }
}

/** 表格分隔行（第二行）的对齐方式；列数按表头补齐 */
function tableAligns(state: EditorState, tableNode: any): TableAlign[] {
  const startLine = state.doc.lineAt(tableNode.from).number
  const delimLine = startLine + 1
  if (delimLine > state.doc.lines) return []
  const colCount = parseTableRow(state.doc.line(startLine).text).length
  return parseTableAlignments(state.doc.line(delimLine).text, Math.max(1, colCount))
}

/* ------------------------------------------------------------------ */
/*  Doc-level analysis cache                                           */
/* ------------------------------------------------------------------ */

export interface DocAnalysis {
  docText: string
  allLines: string[]
  fn: FootnoteAnalysis
}

const docAnalysisCache = new WeakMap<CMText, DocAnalysis>()

/**
 * 文档内容级分析：全文文本、逐行数组、脚注。
 *
 * 这些结果只依赖文档文本，与语法树 / 选区无关。CodeMirror 的 Text 是不可变
 * 对象，同一版本文档在多次事务间共享同一个 Text 实例，因此可以安全缓存。
 * 大文档（两万行）下，选区移动、解析推进都不再重复做
 * `toString()` / `split('\n')` / 全文脚注扫描。
 */
export function docAnalysis(doc: CMText): DocAnalysis {
  const cached = docAnalysisCache.get(doc)
  if (cached) return cached
  const docText = doc.toString()
  const allLines = docText.split('\n')
  const value: DocAnalysis = { docText, allLines, fn: analyzeFootnotes(allLines) }
  docAnalysisCache.set(doc, value)
  return value
}

/* ------------------------------------------------------------------ */
/*  Selection-sensitive block index                                    */
/* ------------------------------------------------------------------ */

/**
 * 「光标所在行会改变其装饰」的块候选：
 *  · 光标进入块内时要展开源码（代码块、表格、公式块、图片行……）；
 *  · 光标移出后要恢复 widget。
 * 候选必须包含**当前被抑制**的块，否则光标从块内移出时无法判断需要重建。
 */
export interface BlockSelectionIndex {
  /** 单行候选（1 基行号，升序去重） */
  lines: number[]
  /** 多行候选区间（1 基闭区间，按起点升序） */
  intervals: Array<[number, number]>
}

/** 选区行范围 [startLine, endLine] 是否命中任何候选块。 */
export function selectionTouchesBlock(
  index: BlockSelectionIndex,
  startLine: number,
  endLine: number,
): boolean {
  if (startLine > endLine) [startLine, endLine] = [endLine, startLine]
  for (const [from, to] of index.intervals) {
    if (from > endLine) break
    if (to >= startLine) return true
  }
  let lo = 0
  let hi = index.lines.length - 1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    const line = index.lines[mid]
    if (line < startLine) lo = mid + 1
    else if (line > endLine) hi = mid - 1
    else return true
  }
  return false
}

/** 每次构建的候选索引，按装饰集对象缓存（装饰集不可变）。 */
const selectionIndexByDeco = new WeakMap<DecorationSet, BlockSelectionIndex>()

/* ------------------------------------------------------------------ */
/*  Build decorations                                                  */
/* ------------------------------------------------------------------ */

function buildBlockDecorations(state: EditorState): DecorationSet {
  const sel = state.selection.main
  const curLineStart = state.doc.lineAt(sel.from).number
  const curLineEnd = state.doc.lineAt(sel.to).number
  const doc = state.doc
  const tree = syntaxTree(state)
  const ranges: Range<Decoration>[] = []

  // 数学公式 / Mermaid 是核心能力，永远可用；Mermaid 模块本身仍按需加载。
  const settings = useSettingsStore.getState()
  const themeName = settings.currentTheme
  // 对齐方式也会影响 Markmap 的 JS 变换，必须进 key 让 widget 重建。
  const themeKey = `${settings.currentTheme}:${settings.isDark ? 'dark' : 'light'}:${liveThemeEpoch}:${settings.diagramAlign}`

  // 脚注全文分析：续行在 lezer 里是 CodeBlock，但不能当代码块渲染（也不该跳过行内扫描）
  const { docText, allLines, fn } = docAnalysis(doc)

  // 选区敏感候选：光标进入时展开源码、移出时恢复 widget 的块。
  // 只用于判断「选区变化是否需要重建」，不参与装饰本身。
  const selIndex: BlockSelectionIndex = { lines: [], intervals: [] }
  const markLine = (line: number) => { selIndex.lines.push(line) }
  const markRange = (from: number, to: number) => { selIndex.intervals.push([from, to]) }

  // 收集 HTMLBlock 覆盖的行号，供下方 mermaid/公式/图片行扫描跳过，
  // 避免块内文本（如表格单元格里的 ```mermaid）被误判并导致装饰重叠。
  //
  // Lezer 会在空行处截断 HTMLBlock（CommonMark 的 HTML block type 6），
  // 但预览的 markdown-it 输出保留了开标签，空行后的段落仍落在 <blockquote>/<div>
  // 内。实时模式必须把未闭合容器补齐到闭合标签，否则引用会被拆开、内容跑到外面。
  const htmlBlockLines = new Set<number>()
  /** HTMLBlock 首位置 → 补齐容器后的结束位置（只记录没被前一个扩展范围吞掉的节点） */
  const htmlBlockEnds = new Map<number, number>()
  let htmlConsumedTo = -1
  tree.iterate({
    enter(node) {
      if (node.name !== 'HTMLBlock') return
      if (node.from < htmlConsumedTo) return
      if (isQuotedInlineHtmlBlock(state, node)) {
        // 只标记首行，防止“独占一行 HTML”扫描再把它做成块 widget；
        // 后面的引用行继续按普通 Markdown 引用渲染。
        htmlBlockLines.add(doc.lineAt(node.from).number)
        return
      }
      const end = extendHtmlContainerBlock(docText, node.from, node.to)
      htmlBlockEnds.set(node.from, end)
      htmlConsumedTo = end
      const sL = doc.lineAt(node.from).number
      const eL = doc.lineAt(Math.min(end, doc.length)).number
      for (let ln = sL; ln <= eL; ln++) htmlBlockLines.add(ln)
    },
  })

  // 表格覆盖行：表格整体由 widget 渲染，行级公式/图片不应再叠加
  const tableLines = new Set<number>()
  tree.iterate({
    enter(node) {
      if (node.name !== 'Table') return
      const sL = doc.lineAt(node.from).number
      const eL = doc.lineAt(Math.min(node.to, doc.length)).number
      for (let ln = sL; ln <= eL; ln++) tableLines.add(ln)
    },
  })

  // --- 代码块（围栏 + 缩进）：收集一次，供 mermaid / 高亮 widget / 其它扫描共用 ---
  interface LiveCodeBlock {
    start: number
    end: number
    lang: string
    code: string
    fenced: boolean
    /** 引用层数（0 = 普通代码块） */
    quoteDepth: number
    /** 所在列表的嵌套深度（0 = 不在列表里）；正文缩进 = 2em × depth */
    listDepth: number
    /** 上方/下方紧贴非空行（没有空行分隔）：需要自带外留白 */
    padTop: boolean
    padBottom: boolean
  }
  const codeBlocks: LiveCodeBlock[] = []
  const codeLines = new Set<number>()
  const isCaretInside = (start: number, end: number) => curLineStart <= end && curLineEnd >= start

  tree.iterate({
    enter(node) {
      if (node.name !== 'FencedCode' && node.name !== 'CodeBlock') return
      const start = doc.lineAt(node.from).number
      const end = doc.lineAt(Math.min(node.to, doc.length)).number
      // 脚注续行被 lezer 当成缩进代码块 —— 语义上是正文，跳过
      let allContinuation = true
      for (let ln = start; ln <= end; ln++) {
        if (!fn.continuationLines.has(ln - 1)) { allContinuation = false; break }
      }
      if (allContinuation) return
      for (let ln = start; ln <= end; ln++) {
        if (!fn.continuationLines.has(ln - 1)) codeLines.add(ln)
      }
      if (htmlBlockLines.has(start)) return

      const fenced = node.name === 'FencedCode'
      // 引用里的围栏代码：每行都带 `> ` 前缀，提取内容 / 识别围栏 / 语言
      // 都必须先剥掉，否则代码里会原样出现 `> `，闭合围栏还会被当成代码。
      const quoteDepth = quotePrefixOf(doc.line(start).text).depth
      // 代码块在列表项里：正文缩进到 2em × 嵌套深度（与列表正文对齐）。
      // 列表/引用是「容器块」，内部边界拿不到顶层块段距 —— 上下紧贴内容时
      // 由代码块自己的透明边框补一份留白。
      let listDepth = 0
      for (let p = node.node.parent; p; p = p.parent) {
        if (p.name === 'BulletList' || p.name === 'OrderedList') listDepth++
      }
      const isBlankish = (ln: number) => stripQuotePrefix(doc.line(ln).text).trim() === ''
      const padTop = (listDepth > 0 || quoteDepth > 0) && start > 1 && !isBlankish(start - 1)
      const padBottom = (listDepth > 0 || quoteDepth > 0) && end < doc.lines && !isBlankish(end + 1)
      let lang = ''
      let code = ''
      if (fenced) {
        // 原始围栏行（含引用前缀）；内容提取统一交给 extractFencedCode，
        // 避免「引用里的代码带着 > 、闭合围栏被当代码」再次出现。
        const rawLines: string[] = [doc.line(start).text]
        for (let ln = start + 1; ln <= end; ln++) {
          if (ln !== end && fn.continuationLines.has(ln - 1)) continue
          rawLines.push(doc.line(ln).text)
        }
        const extracted = extractFencedCode(rawLines, quoteDepth > 0)
        lang = extracted.lang
        code = extracted.code
      } else {
        const parts: string[] = []
        for (let ln = start; ln <= end; ln++) {
          if (fn.continuationLines.has(ln - 1)) continue
          const raw = doc.line(ln).text
          const line = quoteDepth > 0 ? stripQuotePrefix(raw) : raw
          parts.push(line.replace(/^(?: {1,4}|\t)/, ''))
        }
        code = parts.join('\n')
      }
      codeBlocks.push({
        start,
        end,
        lang: lang.split(/[\s{]/)[0],
        code,
        fenced,
        quoteDepth,
        listDepth,
        padTop,
        padBottom,
      })
    },
  })

  // 代码块（含 mermaid / markmap）都是选区敏感块：光标进入时展开源码
  for (const block of codeBlocks) markRange(block.start, block.end)

  // --- Mermaid blocks ---
  for (const block of codeBlocks) {
    if (!block.fenced || block.lang.toLowerCase() !== 'mermaid') continue
    if (isCaretInside(block.start, block.end)) continue
    ranges.push(Decoration.replace({
      widget: new MermaidWidget(block.code, doc.line(block.start).from, themeKey),
      block: true,
    }).range(doc.line(block.start).from, doc.line(block.end).to))
  }

  // --- Markmap blocks（```markmap：Markdown 大纲 → 思维导图） ---
  for (const block of codeBlocks) {
    if (!block.fenced || block.lang.toLowerCase() !== 'markmap') continue
    if (isCaretInside(block.start, block.end)) continue
    ranges.push(Decoration.replace({
      widget: new MarkmapWidget(block.code, doc.line(block.start).from, themeKey),
      block: true,
    }).range(doc.line(block.start).from, doc.line(block.end).to))
  }

  // --- 普通代码块：高亮 + 语言标签 + 复制按钮（光标进入块内恢复源码） ---
  for (const block of codeBlocks) {
    if (block.fenced && ['mermaid', 'markmap'].includes(block.lang.toLowerCase())) continue
    if (isCaretInside(block.start, block.end)) continue
    const contentLine = block.fenced && block.start < block.end ? block.start + 1 : block.start
    ranges.push(Decoration.replace({
      widget: new CodeBlockWidget(
        block.code,
        block.lang,
        doc.line(block.start).from,
        doc.line(contentLine).from,
        block.quoteDepth,
        block.listDepth,
        block.padTop,
        block.padBottom,
      ),
      block: true,
    }).range(doc.line(block.start).from, doc.line(block.end).to))
  }

  // --- HTML 注释 / 演示指令块（<!-- layout: center -->） ---
  tree.iterate({
    enter(node) {
      if (node.name !== 'CommentBlock') return
      const start = doc.lineAt(node.from).number
      const end = doc.lineAt(Math.min(node.to, doc.length)).number
      const raw = doc.sliceString(node.from, node.to)
      if (!raw.trim()) return
      markRange(start, end)
      if (isCaretInside(start, end)) return
      ranges.push(Decoration.replace({
        widget: new CommentBlockWidget(raw, doc.line(start).from),
        block: true,
      }).range(doc.line(start).from, doc.line(end).to))
    },
  })

  // --- 脚注续行（多行 / 多段定义）：按行内 Markdown 渲染，光标进入该行恢复源码 ---
  for (const lineIdx of fn.continuationLines) {
    const lineNo = lineIdx + 1
    if (lineNo < 1 || lineNo > doc.lines) continue
    if (codeLines.has(lineNo)) continue
    const line = doc.line(lineNo)
    const text = line.text.replace(/^[ \t]{1,4}/, '')
    if (!text.trim()) continue
    markLine(lineNo)
    if (lineNo >= curLineStart && lineNo <= curLineEnd) continue
    ranges.push(Decoration.replace({
      widget: new FnBodyWidget(text, line.from),
      block: true,
    }).range(line.from, line.to))
  }

  // --- KaTeX block math ($$...$$) ---
  // 编辑态（光标落在公式块内任意一行）不替换源码，只在闭合 `$$` 下方追加预览；
  // 这样光标可以从第一行自由移到第二行、第三行继续改，不会一挪就弹回渲染态。
  const consumed = new Set<number>()
  for (let i = 1; i <= doc.lines; i++) {
    if (consumed.has(i)) continue
    if (htmlBlockLines.has(i)) continue
    if (codeLines.has(i)) continue
    if (tableLines.has(i)) continue
    if (fn.continuationLines.has(i - 1)) continue
    const line = doc.line(i)
    // 单行块级公式: $$formula$$（允许行首有列表标记 -/1. 等）
    const singleMatch = line.text.match(/^(?:\s*(?:[-*+]|\d+\.\s))?\s*\$\$(.+?)\$\$\s*$/)
    if (singleMatch) {
      markLine(i)
      consumed.add(i)
      if (isCaretInside(i, i)) {
        // 编辑态源码可见：与渲染态公式块一样的左右/上下内边距。
        ranges.push(...blockEditPad(line.from, true, true))
        ranges.push(Decoration.widget({
          widget: new KatexPreviewWidget(singleMatch[1].trim()),
          block: true,
          side: 1,
        }).range(line.to))
      } else {
        ranges.push(Decoration.replace({
          widget: new KatexBlockWidget(singleMatch[1], line.from),
          block: true,
        }).range(line.from, line.to))
      }
      continue
    }
    // 多行块级公式: $$\nformula\n$$
    if (!/^(?:\s*(?:[-*+]|\d+\.\s))?\s*\$\$\s*$/.test(line.text)) continue
    // 闭合行 = 「整行是 $$」或「行尾是 $$」（`\sqrt{\pi}$$` 这种写法也要认）。
    // 找不到闭合就**不生成替换** —— 早先这里有个 `endLine = j` 兜底，会让 endLine
    // 一路推到文档最后一行，把公式之后的全部内容都盖掉（就是"公式后面没渲染出来"）。
    let endLine = -1
    for (let j = i + 1; j <= doc.lines; j++) {
      if (codeLines.has(j)) break
      if (/\$\$\s*$/.test(doc.line(j).text)) { endLine = j; break }
    }
    if (endLine <= i) continue
    for (let j = i; j <= endLine; j++) consumed.add(j)
    markRange(i, endLine)
    const endDocLine = doc.line(endLine)
    const tex = doc.sliceString(line.from, endDocLine.to)
      // 去掉开头 `$$`（含列表标记）与结尾 `$$`，中间换行原样保留给 KaTeX
      .replace(/^\s*(?:[-*+]|\d+\.\s)?\s*\$\$\s*\n?/, '')
      .replace(/\n?\s*\$\$\s*$/, '')
      .trim()
    if (isCaretInside(i, endLine)) {
      // 编辑态源码可见：首/末行补上下内边距，每行补左右内边距。
      for (let j = i; j <= endLine; j++) {
        ranges.push(...blockEditPad(doc.line(j).from, j === i, j === endLine))
      }
      ranges.push(Decoration.widget({
        widget: new KatexPreviewWidget(tex),
        block: true,
        side: 1,
      }).range(endDocLine.to))
    } else {
      ranges.push(Decoration.replace({
        widget: new KatexBlockWidget(tex, line.from),
        block: true,
      }).range(line.from, endDocLine.to))
    }
  }

  // --- KaTeX inline math ($...$) ---
  // 行级渲染：整行换成 HTML，但非公式片段交给 markdown-it inline 渲染 ——
  // 同一行的 **加粗**、`代码`、链接、删除线都保留（旧实现只转义成纯文本）。
  for (let i = 1; i <= doc.lines; i++) {
    if (htmlBlockLines.has(i)) continue
    if (codeLines.has(i)) continue
    if (tableLines.has(i)) continue
    if (fn.continuationLines.has(i - 1)) continue
    const line = doc.line(i)
    const text = line.text
    // 引用行只按 `> ` 之后的内容判断公式；渲染时也要把前缀剥掉，
    // 否则整行 widget 会把 `>` 当正文显示、并丢掉引用竖条。
    const quote = quotePrefixOf(text)
    const content = quote.depth > 0 ? text.slice(quote.length) : text
    // 跳过块级公式占用的行（由上面的 $$ 检测处理）。
    // 不能只按「行内含 $$」判断：`$a$$b$` 是两个紧邻的行内公式，
    // 中间的 `$$` 不是块级标记，按整行含 `$$` 跳过会让这一行始终不渲染。
    if (consumed.has(i)) continue
    // 独占一行的图片由 ImageWidget 处理
    if (parseImageMarkdown(content)) continue
    if (!splitInlineMath(content)) continue
    markLine(i)
    if (i >= curLineStart && i <= curLineEnd) continue
    ranges.push(Decoration.replace({
      widget: new KatexInlineLineWidget(text, line.from, quote.depth),
      block: true,
    }).range(line.from, line.to))
  }

  // --- Images ---
  for (let i = 1; i <= doc.lines; i++) {
    if (htmlBlockLines.has(i)) continue
    if (codeLines.has(i)) continue
    if (tableLines.has(i)) continue
    if (fn.continuationLines.has(i - 1)) continue
    const line = doc.line(i)
    const img = parseImageMarkdown(line.text)
    if (!img) continue
    markLine(i)
    if (i >= curLineStart && i <= curLineEnd) continue
    ranges.push(Decoration.replace({
      widget: new ImageWidget(img.src, img.alt, img.title),
      block: true,
    }).range(line.from, line.to))
  }

  // --- 引用式链接定义行：`[label]: url` 折叠成 chip（光标进入恢复源码） ---
  for (let i = 1; i <= doc.lines; i++) {
    if (htmlBlockLines.has(i)) continue
    if (codeLines.has(i)) continue
    if (tableLines.has(i)) continue
    if (fn.definitionLines.has(i - 1)) continue
    if (fn.continuationLines.has(i - 1)) continue
    const line = doc.line(i)
    const def = parseReferenceDefinition(line.text)
    if (!def || !def.dest) continue
    markLine(i)
    if (i >= curLineStart && i <= curLineEnd) continue
    ranges.push(Decoration.replace({
      widget: new LinkDefinitionWidget(def.label, def.dest, def.title, line.from),
      block: true,
    }).range(line.from, line.to))
  }

  // --- [toc] / [[toc]] ---
  // 标题列表只在真的存在占位行时才算（collectHeadings 是全文扫描）
  const tocLines: number[] = []
  for (let i = 1; i <= doc.lines; i++) {
    if (codeLines.has(i)) continue
    if (htmlBlockLines.has(i)) continue
    if (fn.continuationLines.has(i - 1)) continue
    if (!TOC_LINE_RE.test(doc.line(i).text)) continue
    markLine(i)
    if (i >= curLineStart && i <= curLineEnd) continue
    tocLines.push(i)
  }
  if (tocLines.length > 0) {
    const headings = collectHeadings(allLines)
    for (const i of tocLines) {
      const line = doc.line(i)
      ranges.push(Decoration.replace({
        widget: new TocWidget(headings, line.from),
        block: true,
      }).range(line.from, line.to))
    }
  }

  // --- Raw HTML blocks (block-level HTML such as <table>) ---
  tree.iterate({
    enter(node) {
      if (node.name !== 'HTMLBlock') return
      const end = htmlBlockEnds.get(node.from)
      if (end == null) return
      const startLine = doc.lineAt(node.from).number
      const endLine = doc.lineAt(Math.min(end, doc.length)).number
      const html = doc.sliceString(node.from, end)
      if (!html.trim()) return
      markRange(startLine, endLine)
      if (curLineStart >= startLine && curLineStart <= endLine) return
      // 补齐范围里出现空行，说明中间夹着原 HTMLBlock 之外的 Markdown 段落；
      // 这种块要再走 markdown-it 才能生成预览里的 <p>/列表。
      const extended = end > node.to && /\n[ \t]*\n/.test(docText.slice(node.to, end))
      ranges.push(Decoration.replace({
        widget: new HtmlBlockWidget(html, node.from, themeName, extended),
        block: true,
      }).range(node.from, end))
    },
  })

  // --- Standalone inline HTML lines (single element on its own line, e.g. <span>…) ---
  for (let i = 1; i <= doc.lines; i++) {
    if (htmlBlockLines.has(i)) continue
    if (codeLines.has(i)) continue
    if (tableLines.has(i)) continue
    if (fn.continuationLines.has(i - 1)) continue
    const line = doc.line(i)
    const t = line.text.trim()
    if (!t) continue
    // 整行是一个完整的成对元素：<tag …>…</tag>
    const m = t.match(/^<([a-zA-Z][a-zA-Z0-9-]*)(?:\s[^>]*)?>[\s\S]*<\/\1>\s*$/)
    if (!m) continue
    markLine(i)
    if (i >= curLineStart && i <= curLineEnd) continue
    ranges.push(Decoration.replace({
      widget: new HtmlBlockWidget(t, line.from, themeName, false),
      block: true,
    }).range(line.from, line.to))
  }

  // --- Tables ---
  tree.iterate({
    enter(node) {
      if (node.name !== 'Table') return
      const startLine = doc.lineAt(node.from).number
      const endLine = doc.lineAt(Math.min(node.to, doc.length)).number
      if (htmlBlockLines.has(startLine)) return

      const data = extractTableData(state, node.node)
      if (!data) return
      markRange(startLine, endLine)
      if (curLineStart >= startLine && curLineStart <= endLine) return
      ranges.push(Decoration.replace({
        widget: new EditableTableWidget(data),
        block: true,
      }).range(node.from, node.to))
    },
  })

  ranges.sort((a, b) => a.from - b.from || a.value.startSide - b.value.startSide)
  const decorations = Decoration.set(ranges)

  // 索引只用于后续选区变化的快速判断：排序去重后按装饰集缓存。
  selIndex.lines.sort((a, b) => a - b)
  if (selIndex.lines.length > 1) {
    let w = 1
    for (let i = 1; i < selIndex.lines.length; i++) {
      if (selIndex.lines[i] !== selIndex.lines[i - 1]) selIndex.lines[w++] = selIndex.lines[i]
    }
    selIndex.lines.length = w
  }
  selIndex.intervals.sort((a, b) => a[0] - b[0])
  selectionIndexByDeco.set(decorations, selIndex)
  return decorations
}

/* ------------------------------------------------------------------ */
/*  StateField                                                         */
/* ------------------------------------------------------------------ */

/** 主题/明暗/CSS 版本变化时由 Editor dispatch，强制重建 Mermaid widget。 */
export const liveThemeChanged = StateEffect.define<number>()
let liveThemeEpoch = 0

/** 供 cm-live-render 判断哪些源码行被块级 widget 替换（段距不能贴在这些行上）。 */
export const blockDecorField = StateField.define<DecorationSet>({
  create(state) { return buildBlockDecorations(state) },
  update(deco, tr) {
    const themeEffect = tr.effects.find((e) => e.is(liveThemeChanged))
    if (themeEffect) liveThemeEpoch = themeEffect.value
    if (tr.docChanged || themeEffect) return buildBlockDecorations(tr.state)

    if (tr.selection) {
      // 光标只在普通正文之间移动时，块装饰不会变化：直接复用旧装饰，
      // 避免大文档下每次方向键/点击都做一次全文扫描。
      const index = selectionIndexByDeco.get(deco)
      if (index && !syntaxTreeAdvanced(tr)) {
        const prev = tr.startState.selection.main
        const next = tr.state.selection.main
        const prevStart = tr.startState.doc.lineAt(prev.from).number
        const prevEnd = tr.startState.doc.lineAt(prev.to).number
        const nextStart = tr.state.doc.lineAt(next.from).number
        const nextEnd = tr.state.doc.lineAt(next.to).number
        if (
          !selectionTouchesBlock(index, prevStart, prevEnd) &&
          !selectionTouchesBlock(index, nextStart, nextEnd)
        ) {
          return deco.map(tr.changes)
        }
      }
      return buildBlockDecorations(tr.state)
    }

    // 虚拟化模式下语法树是后台分片解析的：解析推进事务必须重建，
    // 否则后面才解析到的表格 / 代码块 / HTML 块永远不会变成 widget。
    if (syntaxTreeAdvanced(tr)) return buildBlockDecorations(tr.state)
    return deco.map(tr.changes)
  },
  provide: (f) => [
    EditorView.decorations.from(f),
    // 把 block replace 范围注册为「原子区间」：点击 widget 中间时
    // skipAtomsForSelection 会把光标推到范围边界（from），而不是走
    // posAtCoords 对非 Text block 的 PosAssoc(block.to, -1) 分支 ——
    // 那条路径在被替换行 DOM 不存在时会把光标重映射到上一行（点击错位的次因）。
    EditorView.atomicRanges.of((view) => view.state.field(f, false) ?? Decoration.none),
  ],
})

/* ------------------------------------------------------------------ */
/*  Theme                                                              */
/* ------------------------------------------------------------------ */

const liveBlocksTheme = EditorView.theme({
  // ⚠️ 间距必须用 **padding**，不能用 margin：CM6 的高度测量只取
  // getBoundingClientRect().height（不含 margin，见 @codemirror/view
  // measureVisibleLineHeights），margin 会让 heightMap 与视觉逐 widget 累积偏移
  // ⇒ 实时模式点击内容时焦点错位一行（点击第一行、激活第二行）。
  // padding 在 rect 内 ⇒ 间距进入高度图，posAtCoords 命中准确。
  '.cm-live-block': {
    margin: '0',
    // 上下 2px 与 .cm-line 的行内边距对齐（块间距由 cm-live-render 统一提供），
    // 这样 widget 与文本行之间的空隙和段落之间完全一致。
    padding: '2px 0',
    cursor: 'var(--cursor-text, text)',
  },
  // 元信息属性面板（widget 本体在 cm-properties.ts，内部样式走 Shadow DOM）。
  // 宿主只负责占位与下方间距：面板的底色 / 左侧强调线放在 Shadow DOM 的 .panel 上，
  // 这样底部 0.75em（与段落间距一致）是**透明**的 —— 若把这段距离做成宿主的 padding，
  // 底色会跟着延伸，标题看起来仍然贴着面板。
  // 同上：margin 改 padding（间距进入高度图，点击命中不错位）。
  '.cm-live-block--properties': {
    margin: '0',
    padding: `0 0 ${LIVE_BLOCK_GAP}`,
    cursor: 'default',
  },
  '.cm-live-block--image img': {
    maxWidth: '100%',
    height: 'auto',
    borderRadius: '6px',
    display: 'block',
    // 图片有独立对齐设置：img 是块级元素，用左右 margin 控制。
    marginInline: 'var(--image-margin-inline)',
  },
  '.cm-live-block--broken': {
    color: 'var(--editor-text)',
    opacity: '0.5',
    fontStyle: 'italic',
    fontSize: '0.9em',
  },
  // Raw HTML blocks (table 等) — matches preview mode styles
  '.cm-live-block--html': {
    overflow: 'auto',
  },
  // 清洗后什么都不剩的 HTML 块（script / javascript: iframe）：不再占一行高度
  '.cm-live-block--html-empty': {
    display: 'none',
  },
  // HTML 块内的引用 / 段落内边距：
  //  · 块首/块尾不要再叠加主题的 1em 外边距（宿主本身已有 0.6em 间距）；
  //  · 引用内部的段落间距和实时模式的 Markdown 引用统一为 0.5em，
  //    否则两个 <p> 之间会空出整整一行，看起来像引用被拆开。
  '.cm-live-block--html .editor-content.editor-content > :first-child': {
    marginTop: '0',
  },
  '.cm-live-block--html .editor-content.editor-content > :last-child': {
    marginBottom: '0',
  },
  '.cm-live-block--html .editor-content.editor-content blockquote p': {
    marginBottom: '0.5em',
  },
  '.cm-live-block--html .editor-content.editor-content blockquote > :last-child': {
    marginBottom: '0',
  },
  '.cm-live-block--html table': {
    borderCollapse: 'collapse',
    width: '100%',
    margin: '0',
  },
  '.cm-live-block--html th, .cm-live-block--html td': {
    padding: '0.6em 1em',
    border: '1px solid var(--editor-border)',
    textAlign: 'left',
    verticalAlign: 'top',
  },
  '.cm-live-block--html th': {
    background: 'var(--editor-surface)',
    fontWeight: '600',
  },
  // Table — matches preview mode styles
  // 表格宿主留 2px（与文本行内边距一致）；Shadow DOM 的 .table-wrap 也只保留
  // 同样的上下 2px。左右不再预留手柄空间 —— 行/列手柄与「+」窄条浮在
  // 正文左右边距里，表格本身与段落左对齐。
  '.cm-live-block--table': {
    padding: '2px 0',
  },
  '.cm-live-block--table table': {
    borderCollapse: 'collapse',
    width: '100%',
    margin: '0',
  },
  '.cm-live-block--table th, .cm-live-block--table td': {
    padding: '0.6em 1em',
    border: '1px solid var(--editor-border)',
    textAlign: 'left',
  },
  '.cm-live-block--table th': {
    background: 'var(--editor-surface)',
    fontWeight: '600',
  },
  // Mermaid：只在设置/主题给出 --diagram-align 时覆盖；未设置时保留原有排版。
  '.cm-live-block--mermaid': {
    textAlign: 'var(--diagram-align)',
    padding: '2px 0.5em',
    overflow: 'auto',
  },
  '.cm-live-block--mermaid svg': {
    maxWidth: '100%',
    height: 'auto',
    // SVG 是块级元素，text-align 管不到；对齐靠左右 margin。
    marginInline: 'var(--diagram-margin-inline)',
  },
  '.cm-live-block--katex': {
    padding: '2px 1em',
    textAlign: 'var(--diagram-align, center)',
    overflow: 'visible',
  },
  // 公式编辑态下方的小预览：与正式渲染区分开（更淡、更紧凑）
  '.cm-live-block--katex-preview': {
    padding: '0.35em 1em 0.6em',
    textAlign: 'var(--diagram-align, center)',
    overflow: 'visible',
    opacity: '0.8',
    borderTop: '1px dashed var(--editor-border)',
  },
  '.cm-live-block--katex-error': {
    color: 'var(--editor-accent)',
    fontStyle: 'italic',
    fontSize: '0.85em',
  },
  // 行内公式行按普通文本行的行盒与内边距渲染：同一段里的下一行前面
  // 不能多出块间距（它与普通行的差别此前是 17px 前 / 5px 后）。
  '.cm-live-block--katex-inline-line': {
    padding: '2px 0',
    lineHeight: 'var(--live-line-height, var(--line-height, 1.8))',
    overflow: 'visible',
    '& .katex': {
      fontSize: '1em',
    },
  },
  '.cm-live-inline-katex': {
    overflow: 'visible',
    verticalAlign: 'middle',
  },
  '.cm-live-block--mermaid-error': {
    color: 'var(--editor-accent)',
    fontStyle: 'italic',
    fontSize: '0.85em',
  },
  '.cm-live-katex-error': {
    color: 'var(--editor-accent)',
    fontStyle: 'italic',
  },
  // 引用里的代码块：外层只负责引用底色 / 竖条与左缩进，代码框保持自己的灰底。
  // 引用样式带斜体，代码必须拉回正体。
  '.cm-live-block--quote-code.cm-live-block--quote-code': {
    margin: '0',
    fontStyle: 'normal',
    cursor: 'var(--cursor-text, text)',
  },
  // 代码块紧邻内容时的外留白外壳：只放透明边框，灰底在里面的 .cm-live-block--code。
  '.cm-live-block--code-space': {
    margin: '0',
    padding: '0',
  },
  // 代码块：高亮 + 复制按钮（复用预览那套 .hljs / .code-block-* 全局样式）
  '.cm-live-block--code': {
    position: 'relative',
    // 上下 2px 与文本行内边距对齐；块间距（--live-block-gap）由
    // cm-live-render 统一提供，这里不再自带透明外间距，避免叠加。
    padding: '2px 0',
    overflow: 'hidden',
    borderRadius: 'var(--radius-md)',
    backgroundColor: 'var(--code-block-bg)',
  },
  '.cm-live-block--code:hover .code-block-actions': {
    opacity: '1',
    pointerEvents: 'auto',
  },
  '.cm-live-block--code:hover .code-block-lang': {
    opacity: '1',
  },
  '.cm-live-block--code pre': {
    margin: '0',
    // 内边距只由全局 `.cm-live-block--code pre code { padding: 1em }` 提供，
    // 与预览一致；这里再加一层会让代码块上下内外边距翻倍。
    padding: '0',
    backgroundColor: 'transparent',
    overflowX: 'auto',
  },
  '.cm-live-block--code code': {
    fontFamily: 'var(--font-mono)',
    fontSize: '0.9em',
  },
  // 注释 / 演示指令
  '.cm-live-block--comment': {
    padding: '0.15em 0',
    opacity: '0.9',
  },
  '.cm-live-comment-chip': {
    fontFamily: 'var(--font-mono)',
    fontSize: '0.8em',
    color: 'var(--code-comment)',
    backgroundColor: 'var(--code-inline-bg)',
    padding: '0.1em 0.5em',
    borderRadius: '4px',
    whiteSpace: 'nowrap',
  },
  // 多行注释：保留原始换行，块状显示
  '.cm-live-comment-chip--multi': {
    display: 'block',
    whiteSpace: 'pre-wrap',
    lineHeight: '1.5',
    padding: '0.45em 0.7em',
    overflowX: 'auto',
    tabSize: '4',
  },
  // 脚注续行：与 .cm-md-footnote-def 保持同一套字号 / 左边距
  '.cm-live-block--fn-body': {
    paddingLeft: '1.8em',
    fontSize: '0.85em',
    lineHeight: '1.55',
    opacity: '0.9',
  },
  // 引用式链接定义
  '.cm-live-block--link-def': {
    display: 'flex',
    alignItems: 'baseline',
    gap: '0.5em',
    padding: '0.1em 0',
    fontFamily: 'var(--font-mono)',
    fontSize: '0.82em',
    color: 'var(--code-comment)',
    whiteSpace: 'nowrap',
    overflow: 'hidden',
  },
  '.cm-live-link-def-label': {
    color: 'var(--code-link)',
    flexShrink: '0',
  },
  '.cm-live-link-def-arrow': {
    opacity: '0.6',
    flexShrink: '0',
  },
  '.cm-live-link-def-dest': {
    color: 'var(--code-string)',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
  },
  '.cm-live-link-def-title': {
    opacity: '0.8',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
  },
  // [toc] widget：实时模式里也复刻预览目录的独立边框区块。
  // 必须消费 --toc-* 令牌而不是写死颜色/边线：否则用户自定义 CSS
  // （如 :root { --toc-bg: transparent; --toc-border: none; }）只在预览生效。
  // 间距仍用 padding（见 .cm-live-block 的说明，margin 会破坏 CM6 高度测量）。
  '.cm-live-block--toc': {
    margin: '0',
    padding: 'var(--toc-padding)',
    border: 'var(--toc-border)',
    borderRadius: 'var(--toc-radius)',
    background: 'var(--toc-bg)',
    lineHeight: '1.6',
  },
  // 目录条目不显示列表装饰（与预览一致）：层级只靠 padding 缩进。
  '.cm-live-block--toc ul': {
    margin: '0',
    paddingLeft: '1.1em',
    listStyle: 'none',
  },
  '.cm-live-block--toc ul ul': {
    paddingLeft: '1.1em',
    listStyle: 'none',
  },
  '.cm-live-block--toc li': {
    margin: '0.22em 0',
  },
  '.cm-live-block--toc a': {
    color: 'var(--editor-text)',
    textDecoration: 'none',
    cursor: 'pointer',
  },
  '.cm-live-block--toc a:hover': {
    color: 'var(--editor-accent)',
  },
  // Active cell highlight while editing
  '.cm-live-cell-editing': {
    outline: '2px solid var(--editor-accent)',
    outlineOffset: '-2px',
  },
})

/* ------------------------------------------------------------------ */
/*  Export                                                              */
/* ------------------------------------------------------------------ */

export function liveBlocksBundle() {
  return [blockDecorField, liveBlocksTheme]
}
