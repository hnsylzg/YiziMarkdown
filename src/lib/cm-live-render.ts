/**
 * cm-live-render.ts — WYSIWYG "live edit" CM6 extension for YiziMarkdown
 *
 * Ported from SoloMD's cm-live-render.ts v2.3.
 * Caret reveal model: when the cursor is on the same line as a marker,
 * the raw markdown is shown so it stays editable.
 *
 * Inline decorations handled here.
 * Block-level (tables, images) handled in cm-live-blocks.ts
 */

import { syntaxTree, HighlightStyle, syntaxHighlighting } from '@codemirror/language'
import type { Range } from '@codemirror/state'
import {
  Decoration,
  type DecorationSet,
  EditorView,
  ViewPlugin,
  type ViewUpdate,
  WidgetType,
} from '@codemirror/view'
import { tags as t } from '@lezer/highlight'
import { blockDecorField, isQuotedInlineHtmlBlock, liveBlocksBundle } from './cm-live-blocks'
import { collectTopLevelBlocks, placeBlockGap, LIVE_BLOCK_GAP } from './liveBlockGaps.ts'
import { collectListBodyLines, collectNestedLists, listContentIndentEm } from './liveListLayout.ts'
import { createIframeSlot, iframeOverlayPlugin } from './iframeOverlay.ts'
import { liveFullRender } from './liveFullRender.ts'
import { syntaxTreeAdvanced } from './liveParseSync.ts'
import { blockEditPad } from './cm-live-edit-pad.ts'
import { frontMatterField } from './cm-frontmatter'
import { propertiesPanel } from './cm-properties'
import { liveAnimThemeEntries } from './liveAnimKeyframes.ts'
import { resolveLocalImageSrc } from './localImages.ts'
import { useEditorStore } from '../stores/editorStore.ts'
import { invokeTauri } from './tauri.ts'
import {
  analyzeFootnotes,
  decodeHtmlEntity,
  extendHtmlContainerBlock,
  inSpans,
  inlineCodeSpans,
  inlineIframeSpan,
  isEmbeddableIframeSrc,
  isStandaloneImageLine,
  parseHtmlTag,
  parseImageMarkdown,
  parseReferenceDefinition,
  parseReferenceImage,
  planListLine,
  sanitizeInlineStyle,
  VOID_HTML_TAGS,
  type ReferenceDefinition,
} from './liveSyntax.ts'

// 引用标记单独处理：中文输入法下逐字符隐藏会在 `> > ` 之间留下可见空格，
// 嵌套引用还会缩进错位。改为整段前缀一次性隐藏（见 Blockquote 分支）。
const HIDDEN_MARK_NODES = new Set<string>([
  'HeaderMark', 'EmphasisMark', 'StrikethroughMark',
  'CodeMark', 'LinkMark', 'LinkTitle', 'CodeInfo',
])

const headingClass = (level: number) =>
  Decoration.mark({ class: `cm-md-h cm-md-h${level}`, inclusive: false })
const strongMark = Decoration.mark({ class: 'cm-md-strong' })
const emMark = Decoration.mark({ class: 'cm-md-em' })
const strikeMark = Decoration.mark({ class: 'cm-md-strike' })
// `^上标^` / `~下标~` / `==高亮==`：与 HTML `<sup>/<sub>/<mark>` 复用同一套样式
const liveSupMark = Decoration.mark({ class: 'cm-md-html-sup' })
const liveSubMark = Decoration.mark({ class: 'cm-md-html-sub' })
const liveHighlightMark = Decoration.mark({ class: 'cm-md-html-mark' })
const codeMark = Decoration.mark({ class: 'cm-md-code' })
const linkMark = Decoration.mark({ class: 'cm-md-link' })

const lineClass = (cls: string) => Decoration.line({ class: cls })

// 预览里的 GitHub 风格提示块：实时模式把 `> [!NOTE]` 这一行换成图标 + 标题，
// 正文行继续沿用引用行样式；光标进入该行时仍显示源码，保持可编辑。
// `]` 后同一行的内容作为自定义标题；未填写时退回英文类型名。
const ALERT_RE = /^\s*>\s*\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*(.*?)\s*$/i
const ALERT_LABEL: Record<string, string> = {
  note: 'Note',
  tip: 'Tip',
  important: 'Important',
  warning: 'Warning',
  caution: 'Caution',
}
interface AlertInfo {
  type: string
  title: string
}
function alertInfoOf(text: string): AlertInfo | null {
  const m = ALERT_RE.exec(text)
  if (!m) return null
  const type = m[1].toLowerCase()
  return { type, title: (m[2] ?? '').trim() || ALERT_LABEL[type] || type }
}
class AlertTitleWidget extends WidgetType {
  constructor(
    readonly type: string,
    readonly title: string,
    readonly view: EditorView,
    readonly pos: number,
  ) { super() }
  eq(other: AlertTitleWidget): boolean {
    return other.type === this.type && other.title === this.title && other.pos === this.pos
  }
  // 默认 WidgetType 会吞掉鼠标事件；显式把点击映射到标记行行首，
  // 这样点标题就能直接进入编辑，不需要点到行尾。
  ignoreEvent(): boolean { return false }
  toDOM(): HTMLElement {
    const span = document.createElement('span')
    span.className = `cm-md-alert-title cm-md-alert-title-${this.type}`
    span.textContent = this.title
    span.addEventListener('mousedown', (e) => {
      e.preventDefault()
      this.view.dispatch({ selection: { anchor: this.pos } })
      this.view.focus()
    })
    return span
  }
}
const taskItemLine = lineClass('cm-md-task-item')
const taskItemLineChecked = lineClass('cm-md-task-item-checked')
// 同级列表项之间的行距：只贴在「上一行也是同一级列表内容」的行上，
// 续行、列表首项、嵌套列表边界都不会重复加。
const listItemGapLine = lineClass('cm-md-list-item-gap')
const hrLine = lineClass('cm-md-hr-line')

/**
 * 无序列表圆点：替换源码里的 `- ` 本身，而不是用行首绝对定位的 ::before。
 * 这样圆点跟着行首缩进一起排，嵌套列表不会全都贴在左边；
 * 圆点是行内元素，也自然跟随当前行高，不会因为字号/行高变化而偏离文字基线。
 */
class BulletWidget extends WidgetType {
  toDOM() {
    const span = document.createElement('span')
    span.className = 'cm-md-bullet-widget'
    span.textContent = '•'
    return span
  }
  eq() { return true }
  ignoreEvent() { return true }
}

function bulletWidget() {
  return Decoration.replace({ widget: new BulletWidget() })
}

/**
 * 有序列表编号：换成固定 1.2em 的编号槽（右对齐）。
 * 与圆点 / checkbox 占同样宽度，`1.` 与 `10.` 切换时正文不再左右跳动。
 * 光标行不替换，仍显示源码编号。
 */
class OrderedNumberWidget extends WidgetType {
  constructor(readonly text: string) { super() }
  toDOM() {
    const span = document.createElement('span')
    span.className = 'cm-md-ordered-widget'
    span.textContent = this.text
    return span
  }
  eq(other: OrderedNumberWidget) { return other.text === this.text }
  ignoreEvent() { return true }
}

function orderedNumberWidget(text: string) {
  return Decoration.replace({ widget: new OrderedNumberWidget(text) })
}

/** 标记行的悬挂缩进：首行按源码排版，自动换行后的视觉行挂到正文起点。 */
const listHangByDepth = new Map<number, Decoration>()
function listHangLine(depth: number): Decoration {
  let deco = listHangByDepth.get(depth)
  if (!deco) {
    deco = Decoration.line({
      class: 'cm-md-list-hang',
      attributes: { style: `--list-indent: ${listContentIndentEm(depth)}em` },
    })
    listHangByDepth.set(depth, deco)
  }
  return deco
}

/** 列表项正文行（续行 / 松散子段落）：整行缩进到正文起点。 */
const listBodyByDepth = new Map<number, Decoration>()
function listBodyLine(depth: number): Decoration {
  let deco = listBodyByDepth.get(depth)
  if (!deco) {
    deco = Decoration.line({
      class: 'cm-md-list-body',
      attributes: { style: `--list-indent: ${listContentIndentEm(depth)}em` },
    })
    listBodyByDepth.set(depth, deco)
  }
  return deco
}

/**
 * 列表层级缩进：替换（或插入）行首 spacer。
 * 第一级也给 0.8em 基准缩进（圆点/编号本身再占约 1.2em，文字约落在 2em 处），
 * 之后每嵌套一级再加 2em，与预览的列表左内边距一致。
 * 直接保留源码空格时，2 格空格只有约 8px，嵌套层级看起来像只缩进了一个字符。
 */
class ListIndentWidget extends WidgetType {
  constructor(readonly level: number) { super() }
  toDOM() {
    const span = document.createElement('span')
    span.className = 'cm-md-list-indent'
    span.style.width = `${0.8 + this.level * 2}em`
    return span
  }
  eq(other: ListIndentWidget) { return other.level === this.level }
  ignoreEvent() { return true }
}

function listIndentWidget(level: number, pos: number, indent: number) {
  const widget = new ListIndentWidget(level)
  return indent > 0
    ? Decoration.replace({ widget }).range(pos, pos + indent)
    : Decoration.widget({ widget, side: -1 }).range(pos)
}

/** 创建任务列表 checkbox widget，和预览模式使用同样的 appearance:auto 样式 */
class TaskCheckboxWidget extends WidgetType {
  constructor(readonly checked: boolean, readonly pos: number) { super() }
  toDOM() {
    // 固定 1.2em 的标记槽：勾选框与圆点/编号同宽，正文才对得齐。
    const slot = document.createElement('span')
    slot.className = 'cm-md-task-slot'
    const cb = document.createElement('input')
    cb.type = 'checkbox'
    cb.checked = this.checked
    cb.className = 'cm-md-task-checkbox'
    // 记录行首位置：Editor 里用事件委托回写源码（与预览同一套 toggleTaskAtLine）
    cb.dataset.taskPos = String(this.pos)
    cb.style.cssText = 'appearance:auto;width:1em;height:1em;margin:0;cursor:pointer;accent-color:var(--editor-accent);pointer-events:auto'
    slot.appendChild(cb)
    return slot
  }
  eq(other: TaskCheckboxWidget) { return other.checked === this.checked && other.pos === this.pos }
  ignoreEvent() { return true }
}

function taskCheckboxWidget(checked: boolean, pos: number) {
  return Decoration.widget({
    widget: new TaskCheckboxWidget(checked, pos),
    side: -1,
    block: false,
  })
}

const fencedLine = lineClass('cm-md-fenced-line')
const headingLine = (level: number) => lineClass(`cm-md-heading-line cm-md-heading-line-${level}`)
// 引用块首/末行：承担主题 blockquote 的上下 padding。
// 每一级引用给一个 level class，CSS 把各层的变量相加（见 liveEditTheme）；
// 这样同一行是多级引用的首/末行时按层叠加，且每层可以用不同 padding
// （第 1 层主题值，嵌套层按 NoteMark 的递减值）。
const quoteFirstByLevel = new Map<number, Decoration>()
const quoteLastByLevel = new Map<number, Decoration>()
function quoteFirstLine(level: number): Decoration {
  const n = Math.min(4, Math.max(1, level))
  let deco = quoteFirstByLevel.get(n)
  if (!deco) {
    deco = Decoration.line({ class: `cm-md-quote-first cm-md-quote-first-${n}` })
    quoteFirstByLevel.set(n, deco)
  }
  return deco
}
function quoteLastLine(level: number): Decoration {
  const n = Math.min(4, Math.max(1, level))
  let deco = quoteLastByLevel.get(n)
  if (!deco) {
    deco = Decoration.line({ class: `cm-md-quote-last cm-md-quote-last-${n}` })
    quoteLastByLevel.set(n, deco)
  }
  return deco
}
// 嵌套引用前面有兄弟块时增加一次引入间距（NoteMark 的
// `blockquote > * + blockquote { margin-block-start: .5em }`）。
// 用透明 border-top 实现：它在 padding box 外，覆盖层会把它排除在外，
// 所以间距由外层引用的底色承担，而不是内层背景。
const quoteIntroGapLine = lineClass('cm-md-quote-intro-gap')

// 脚注装饰：编号与预览全面对齐 —— markdown-it-footnote 按「引用首次出现顺序」重编号
// （字面标签 [^abc] 也渲染为 [1]），live 用同款全文编号映射 + widget 渲染，两模式同号同观感。
class FnRefWidget extends WidgetType {
  constructor(readonly num: number) { super() }
  toDOM() {
    const sup = document.createElement('sup')
    sup.className = 'cm-md-footnote-ref'
    sup.textContent = `[${this.num}]`
    return sup
  }
  eq(other: FnRefWidget) { return other.num === this.num }
  ignoreEvent() { return true }
}

class FnDefMarkWidget extends WidgetType {
  constructor(readonly num: number) { super() }
  toDOM() {
    const el = document.createElement('span')
    el.className = 'cm-md-footnote-def-mark'
    el.textContent = `${this.num}.`
    return el
  }
  eq(other: FnDefMarkWidget) { return other.num === this.num }
  ignoreEvent() { return true }
}

const fnDefLine = lineClass('cm-md-footnote-def')
const fnSepLine = lineClass('cm-md-footnote-sep')
// 脚注续行在 lezer 里是缩进代码块（整行被标成 monospace + 底色）。
// 这个类只负责把「代码块外观」还原成正文，语义上它不是代码。
const fnBodyLine = lineClass('cm-md-fn-body')

// ---- 行内 HTML 配对标签（<sup>1</sup> 等）：与预览 html:true 行为对齐 ----
// 白名单 = 预览里有视觉语义的常用行内标签；白名单外标签保持原文（不猜渲染）。
const HTML_INLINE_TAGS = new Set([
  'sup', 'sub', 'u', 'mark', 'kbd', 'small', 'del', 'ins', 'b', 'strong',
  'i', 'em', 's', 'strike', 'cite', 'q', 'abbr', 'dfn', 'var', 'samp',
  'code', 'tt', 'big', 'label', 'span', 'font', 'br', 'img', 'a', 'center',
])

/** 语义标签 → CSS 类（span/font 走行内 style，不额外上类） */
const HTML_TAG_CLASS: Record<string, string> = {
  sup: 'cm-md-html-sup',
  sub: 'cm-md-html-sub',
  u: 'cm-md-html-u',
  ins: 'cm-md-html-ins',
  s: 'cm-md-html-s',
  del: 'cm-md-html-del',
  strike: 'cm-md-html-strike',
  b: 'cm-md-html-b',
  strong: 'cm-md-html-strong',
  i: 'cm-md-html-i',
  em: 'cm-md-html-em',
  small: 'cm-md-html-small',
  mark: 'cm-md-html-mark',
  kbd: 'cm-md-html-kbd',
  cite: 'cm-md-html-cite',
  q: 'cm-md-html-q',
  abbr: 'cm-md-html-abbr',
  dfn: 'cm-md-html-abbr',
  var: 'cm-md-html-var',
  samp: 'cm-md-html-mono',
  tt: 'cm-md-html-mono',
  big: 'cm-md-html-big',
  code: 'cm-md-code',
  a: 'cm-md-link',
  span: 'cm-md-html-span',
  font: 'cm-md-html-span',
  center: 'cm-md-html-center',
}

const HTML_TAG_TOKEN_RE = /<\/?[a-zA-Z][a-zA-Z0-9:-]*(?:"[^"]*"|'[^']*'|[^>"'])*>/g

/** mark decoration 按 (class, style) 缓存：同一行里重复标签不重复建对象 */
const htmlMarkCache = new Map<string, Decoration>()
function htmlMark(cls: string, style: string): Decoration {
  const key = `${cls}\u0000${style}`
  const cached = htmlMarkCache.get(key)
  if (cached) return cached
  const deco = Decoration.mark({
    class: cls || undefined,
    attributes: style ? { style } : undefined,
    inclusive: false,
  })
  htmlMarkCache.set(key, deco)
  return deco
}

const hideDeco = Decoration.mark({ class: 'cm-md-hiding-span' })

/** 与 markdown-it / DOCX 同口径：中文上下标允许，`1~5`、`64K~512K` 这类区间排除。 */
function validLiveMarker(content: string, marker: string): boolean {
  if (!content.trim() || content !== content.trim()) return false
  if (marker === '==') return true
  if (marker === '^') return content.length <= 32
  if (/\s/.test(content) || content.length > 8) return false
  return !/^\d+[A-Za-z]+$/.test(content)
}

/** 把 `^上标^` / `~下标~` / `==高亮==` 的记号隐藏，并给内容套语义类。 */
function pushInlineMarkerDecorations(
  text: string,
  base: number,
  codeSpans: Array<[number, number]>,
  htmlTags: Array<[number, number]>,
  ranges: Array<{ from: number; to: number; value: Decoration }>,
): void {
  const inside = (i: number, spans: Array<[number, number]>) =>
    spans.some(([a, b]) => i >= a && i < b)
  let i = 0
  while (i < text.length) {
    if (inside(i, codeSpans) || inside(i, htmlTags)) {
      i++
      continue
    }
    const c = text[i]
    if (c === '\\') {
      i += 2
      continue
    }
    // `~~删除线~~` 交给 Lezer 的 Strikethrough
    if (text.startsWith('~~', i)) {
      i += 2
      continue
    }
    let marker = ''
    let deco: Decoration | null = null
    if (text.startsWith('==', i)) {
      marker = '=='
      deco = liveHighlightMark
    } else if (c === '^') {
      marker = '^'
      deco = liveSupMark
    } else if (c === '~' && !/[0-9]/.test(text[i - 1] ?? '')) {
      marker = '~'
      deco = liveSubMark
    }
    if (!marker || !deco) {
      i++
      continue
    }
    const close = text.indexOf(marker, i + marker.length)
    if (close < 0) {
      i++
      continue
    }
    const content = text.slice(i + marker.length, close)
    if (!validLiveMarker(content, marker)) {
      i++
      continue
    }
    ranges.push(hideDeco.range(base + i, base + i + marker.length))
    ranges.push(deco.range(base + i + marker.length, base + close))
    ranges.push(hideDeco.range(base + close, base + close + marker.length))
    i = close + marker.length
  }
}

/** 实体解码后的可见文字（如 &copy; → ©） */
class EntityWidget extends WidgetType {
  constructor(readonly text: string) { super() }
  toDOM() {
    const s = document.createElement('span')
    s.className = 'cm-md-entity'
    s.textContent = this.text
    return s
  }
  eq(other: EntityWidget) { return other.text === this.text }
  ignoreEvent() { return true }
}

/** HTML/演示指令注释：光标不在该行时折叠成一枚淡淡的 chip */
class CommentChipWidget extends WidgetType {
  constructor(readonly raw: string) { super() }
  toDOM() {
    const el = document.createElement('span')
    el.className = 'cm-md-comment-chip'
    const oneLine = this.raw.replace(/\s+/g, ' ').trim()
    el.textContent = oneLine.length > 32 ? `${oneLine.slice(0, 30)}…` : oneLine
    el.title = this.raw
    return el
  }
  eq(other: CommentChipWidget) { return other.raw === this.raw }
  ignoreEvent() { return true }
}

/** 行内 <br>：直接插入一个 br 元素（预览里就是一个换行） */
class BrWidget extends WidgetType {
  toDOM(): HTMLElement { return document.createElement('br') }
  eq() { return true }
  ignoreEvent() { return true }
}

/**
 * 行内 iframe（如 B 站播放器）：文字中间的 `<iframe …></iframe>` 直接嵌入。
 * 只渲染占位槽，iframe 本体由 iframeOverlay 常驻渲染 —— widget 被视口回收时
 * 播放器不会被销毁重载（见 iframeOverlay.ts）。
 */
class InlineIframeWidget extends WidgetType {
  constructor(
    private readonly src: string,
    private readonly width: string,
    private readonly height: string,
    private readonly pos: number,
  ) { super() }

  eq(other: InlineIframeWidget) {
    return other.src === this.src && other.width === this.width &&
      other.height === this.height && other.pos === this.pos
  }

  toDOM(): HTMLElement {
    // 宽度取声明 width（默认 480）；高度用声明 height（没有时按宽度 16:9）。
    const h = parseInt(this.height, 10)
    const w = parseInt(this.width, 10)
    const height = h > 0 ? h : Math.round((w > 0 ? w : 480) * 9 / 16)
    const wrap = document.createElement('span')
    wrap.className = 'cm-md-inline-iframe'
    wrap.appendChild(createIframeSlot({
      kind: 'inline', src: this.src, pos: this.pos, width: this.width, height,
    }))
    return wrap
  }
  ignoreEvent() { return true }
}

/** 行内图片：文字中间 `![alt](src)` 渲染为小图，光标进入该行后恢复源码 */
class InlineImageWidget extends WidgetType {
  constructor(
    private readonly src: string,
    private readonly alt: string,
    private readonly title: string,
  ) { super() }

  eq(other: InlineImageWidget) {
    return other.src === this.src && other.alt === this.alt && other.title === this.title
  }

  toDOM(): HTMLElement {
    const wrap = document.createElement('span')
    wrap.className = 'cm-md-inline-image'
    const img = document.createElement('img')
    img.alt = this.alt
    if (this.title) img.title = this.title
    img.loading = 'lazy'
    img.draggable = false
    const fail = () => {
      wrap.classList.add('cm-md-inline-image--broken')
      wrap.textContent = this.alt || this.src
    }
    img.onerror = fail
    wrap.appendChild(img)

    if (/^(https?:|data:|blob:)/i.test(this.src)) {
      img.src = this.src
    } else {
      const store = useEditorStore.getState()
      const tab = store.tabs.find((t) => t.id === store.activeTabId)
      let baseDir: string | null = null
      if (tab?.filePath) {
        const sep = Math.max(tab.filePath.lastIndexOf('\\'), tab.filePath.lastIndexOf('/'))
        baseDir = sep > 0 ? tab.filePath.substring(0, sep) : null
      }
      resolveLocalImageSrc(this.src, baseDir)
        .then((resolved) => resolved ? invokeTauri<string>('read_image_base64', { path: resolved }) : null)
        .then((dataUrl) => { if (dataUrl) img.src = dataUrl; else fail() })
        .catch(fail)
    }
    return wrap
  }
  ignoreEvent() { return false }
}

const HEADING_LEVELS: Record<string, number> = {
  ATXHeading1: 1, ATXHeading2: 2, ATXHeading3: 3,
  ATXHeading4: 4, ATXHeading5: 5, ATXHeading6: 6,
  SetextHeading1: 1, SetextHeading2: 2,
}

/** 节点是否有某个祖先（表格单元格里的行内标记交给表格 widget 渲染） */
function hasAncestor(node: { parent: any }, name: string): boolean {
  let cur = node.parent
  while (cur) {
    if (cur.name === name) return true
    cur = cur.parent
  }
  return false
}

/** 引用行：行首（可带空白）至少一个 `>` */
function isQuoteLineText(text: string): boolean {
  return /^[ \t]*>/.test(text)
}

/** 只由引用标记组成的空行，如 `>`、`> >`、`>   ` */
function isQuoteOnlyText(text: string): boolean {
  return /^[ \t]*(?:>[ \t]*)+$/.test(text)
}

/** 引用前缀长度（含末尾那个空格）；无引用前缀返回 0 */
function quotePrefixLength(text: string): number {
  const m = /^[ \t]*(?:>[ \t]?)+/.exec(text)
  return m ? m[0].length : 0
}

/** 引用层级（`> > x` = 2）；非引用行按 1 处理 */
function quoteDepthOf(text: string): number {
  const m = /^[ \t]*(?:>[ \t]?)+/.exec(text)
  if (!m) return 1
  return Math.min(4, (m[0].match(/>/g) || []).length || 1)
}

const EMPTY_LINE_SET: ReadonlySet<number> = new Set()
/** 块装饰集 → 被块级 replace 隐藏的行号（装饰集不可变，可按对象缓存）。 */
const hiddenLinesByDeco = new WeakMap<DecorationSet, Set<number>>()

/**
 * 被块级 replace 替换掉、不再渲染的源码行。
 *
 * 段距必须贴在「看得见」的一侧：贴在被替换的源码行上，行 DOM 不存在，
 * 装饰不会生效（行内公式行后面的段距此前就是这样丢的）。
 * 直接读 cm-live-blocks 的块装饰字段，与实际 widget 保持同一份事实。
 */
function hiddenBlockLines(view: EditorView): ReadonlySet<number> {
  const decos = view.state.field(blockDecorField, false)
  if (!decos) return EMPTY_LINE_SET
  const cached = hiddenLinesByDeco.get(decos)
  if (cached) return cached
  const doc = view.state.doc
  const lines = new Set<number>()
  decos.between(0, doc.length, (from, to, value) => {
    const spec = (value as { spec?: { block?: boolean; widget?: unknown } }).spec
    // 只认整块 replace；编辑态在源码下方追加的预览是点装饰（from === to），源码仍可见。
    if (!spec?.block || !spec.widget || to <= from) return
    const start = doc.lineAt(from).number
    const end = doc.lineAt(Math.max(from, to - 1)).number
    for (let ln = start; ln <= end; ln++) lines.add(ln)
  })
  hiddenLinesByDeco.set(decos, lines)
  return lines
}

function buildDecorations(view: EditorView): DecorationSet {
  const sel = view.state.selection.main
  const fromLine = view.state.doc.lineAt(sel.from).number
  const toLine = view.state.doc.lineAt(sel.to).number
  const tree = syntaxTree(view.state)
  const ranges: Range<Decoration>[] = []
  const seenQuoteLines = new Set<number>()
  // 行 → 在这一行开始/结束的引用层级集合（同一行可有多级）
  const quoteStartLevels = new Map<number, Set<number>>()
  const quoteEndLevels = new Map<number, Set<number>>()
  // 需要「引入间距」的嵌套引用首行（前面有兄弟块）
  const quoteIntroLines = new Set<number>()
  // 同一 Blockquote 节点可能被相邻的可见区间各扫一次，只计一次
  const seenQuoteNodes = new Set<unknown>()
  const addQuoteLevel = (map: Map<number, Set<number>>, from: number, level: number) => {
    let set = map.get(from)
    if (!set) { set = new Set(); map.set(from, set) }
    set.add(Math.min(4, Math.max(1, level)))
  }
  const seenFencedLines = new Set<number>()
  const seenHeadingLines = new Set<number>()
  const seenHrLines = new Set<number>()
  // 嵌套列表的外层 BulletList / OrderedList 会把子列表的行也扫一遍，
  // 子列表节点自己又扫一遍 ⇒ 同一行被插两个 checkbox。这里按行去重。
  const seenTaskLines = new Set<number>()
  // 同上：行装饰（圆点 / 记号隐藏）也必须按行去重。重复的 mark 会生成嵌套的
  // `cm-md-hiding-span`，每次输入都让 CodeMirror 重排这层 DOM —— 中文输入法
  // 正在合成的文本节点被拆掉，候选词就上不了屏。
  const seenListLines = new Set<number>()

  const doc = view.state.doc
  const docText = doc.toString()
  const allLines = docText.split('\n')

  /**
   * 光标 / 选区是否覆盖到某一行。
   *
   * ⚠️ 列表在 lezer 里是**一个节点覆盖整个列表**（BulletList / OrderedList），
   * 所以列表的显隐必须逐行判断；用下面那个节点级的 `caretTouches` 会让
   * 「点一行」变成「整个列表都显示源码」。
   */
  const caretOnLine = (ln: number) => ln >= fromLine && ln <= toLine

  /**
   * 列表项的层级（1 起）= 祖先里 BulletList / OrderedList 的个数。
   *
   * 不能再用「行首空格数 ÷ 2」：有序列表的规范缩进取决于父级编号宽度
   * （`1. ` 是 3 格、`10. ` 是 4 格），与无序列表的 2 格不同，
   * 同一层的有序项会被算深一级，和上面的无序项错开。
   */
  const listDepthAt = (pos: number): number => {
    let node: any = syntaxTree(view.state).resolveInner(Math.min(pos, doc.length), 1)
    let depth = 0
    while (node) {
      if (node.name === 'BulletList' || node.name === 'OrderedList') depth++
      node = node.parent
    }
    return depth
  }

  /**
   * 某一行的列表深度。行首位置（空格前）经常落在嵌套列表节点之外，
   * 必须推进到缩进之后的标记位置再 resolve —— 否则嵌套行会被当成外层。
   */
  const listDepthOnLine = (lineObj: { from: number; text: string }): number => {
    const plan = planListLine(lineObj.text, false)
    const base = plan
      ? plan.indentFrom + plan.indent
      : (/^[ \t]*/.exec(lineObj.text)?.[0].length ?? 0)
    return listDepthAt(lineObj.from + base)
  }

  /**
   * 光标是否落在某个围栏代码块内（用块节点范围判断，而不是只看当前行）。
   * 用于让头尾 ``` 与语言标签在进入块时一起显形：块内任意一行都可直接编辑。
   */
  const caretInsideFenceBlock = (start: any): boolean => {
    let cur: any = start
    while (cur) {
      if (cur.name === 'FencedCode' || cur.name === 'CodeBlock') {
        const s = doc.lineAt(cur.from).number
        const e = doc.lineAt(Math.min(cur.to, doc.length)).number
        return fromLine <= e && toLine >= s
      }
      cur = cur.parent
    }
    return false
  }

  // 脚注全文分析：引用编号 + 定义块（含缩进续行）。lezer-markdown 的 GFM 扩展集
  // 不含 footnote，所以只能行扫描；顺带把「续行」从缩进代码块里排除。
  const footnoteAnalysis = analyzeFootnotes(allLines)
  // 引用式链接/图片的定义表（label → 目标）。用于把 `![alt][ref]` 也渲染成图片，
  // 与预览的 markdown-it 行为对齐；定义缺失时保留源码（预览此时也当普通文本）。
  const refDefs = new Map<string, ReferenceDefinition>()
  for (const lineText of allLines) {
    const def = parseReferenceDefinition(lineText)
    if (def && def.dest) refDefs.set(def.label.toLowerCase(), def)
  }
  // 代码块行（围栏 + 缩进）：行内实体/HTML/脚注扫描必须跳过，否则会把代码内容也渲染掉。
  // 脚注续行在 lezer 里是 CodeBlock，但语义上不是代码，排除掉。
  const codeLines = new Set<number>()
  // 点开 HTML 块编辑时，源码行同样需要内边距（见 cm-live-edit-pad.ts）。
  const htmlEditBlocks: Array<{ sL: number; eL: number }> = []
  let htmlConsumedTo = -1
  tree.iterate({
    enter(node) {
      if (node.name === 'Table') return
      if (node.name === 'HTMLBlock') {
        if (node.from < htmlConsumedTo) return
        if (isQuotedInlineHtmlBlock(view.state, node)) return
        const sL = doc.lineAt(node.from).number
        // 与 cm-live-blocks 的 raw HTML widget 保持一致：跨空行的容器按
        // 闭合标签补齐，编辑态的内边距也要覆盖整段。
        const end = extendHtmlContainerBlock(docText, node.from, node.to)
        htmlConsumedTo = end
        const eL = doc.lineAt(Math.min(end, doc.length)).number
        htmlEditBlocks.push({ sL, eL })
        return
      }
      if (node.name !== 'FencedCode' && node.name !== 'CodeBlock') return
      const sL = doc.lineAt(node.from).number
      const eL = doc.lineAt(Math.min(node.to, doc.length)).number
      for (let ln = sL; ln <= eL; ln++) {
        if (!footnoteAnalysis.continuationLines.has(ln - 1)) codeLines.add(ln)
      }
    },
  })

  // HTML 块的源码行：渲染态 widget 自带内边距，光标进入后源码不能贴边。
  // 行装饰在 widget 显示时不可见，展开编辑时才生效。
  for (const { sL, eL } of htmlEditBlocks) {
    for (let ln = sL; ln <= eL; ln++) {
      const lineFrom = doc.line(ln).from
      ranges.push(...blockEditPad(lineFrom, ln === sL, ln === eL))
    }
  }

  // 标记光标所在行，用于CSS过渡动画
  const caretLineClass = Decoration.line({ class: 'cm-md-caret-line' })
  // 获取动画模式
  const container = view.dom.closest('[data-animation]')
  const animMode = container?.getAttribute('data-animation') || 'blur'
  const animLineClass = Decoration.line({ class: `cm-md-anim-${animMode}` })
  for (let cl = fromLine; cl <= toLine; cl++) {
    const clObj = view.state.doc.line(cl)
    ranges.push(caretLineClass.range(clObj.from))
    ranges.push(animLineClass.range(clObj.from))
  }

  // 元信息块区间：块内一律不生成 Markdown 装饰（见下方 enter 里的说明）
  const fm = view.state.field(frontMatterField, false)

  // ====== 统一块间距 ======
  // 任意两个相邻的顶层 Markdown 块之间只留一份 --live-block-gap。
  // 落脚点优先选可见的一侧（见 liveBlockGaps.ts）；段距不再由各类 widget
  // 各自的内边距拼出来，因此标题/代码/公式/表格/图片之间的空隙与段落一致。
  const hiddenLines = hiddenBlockLines(view)
  const blockGapClass = Decoration.line({ class: 'cm-md-block-gap' })
  const gapTopClass = Decoration.line({ class: 'cm-md-block-gap-top' })
  // 两侧都是块级 widget 时，段距落在空行上：这一行保留一份高度，不参与折叠。
  const gapLineClass = Decoration.line({ class: 'cm-md-blank-line cm-md-block-gap-line' })
  // 嵌套列表层级留白只占半份块间距（见下方「嵌套列表留白」）。
  const nestedGapTopClass = Decoration.line({ class: 'cm-md-list-nested-gap-top' })
  const nestedGapBottomClass = Decoration.line({ class: 'cm-md-list-nested-gap' })
  const gapBlankLines = new Set<number>()
  // 同一行可能同时被顶层块间距、列表内部间距、嵌套列表留白命中；
  // 用集合去重，保证一行上同样方向的段距只加一次。
  const gapTopLines = new Set<number>()
  const gapBottomLines = new Set<number>()
  const addGapTop = (line: number) => {
    if (gapTopLines.has(line)) return
    gapTopLines.add(line)
    ranges.push(gapTopClass.range(doc.line(line).from))
  }
  const addGapBottom = (line: number) => {
    if (gapBottomLines.has(line)) return
    gapBottomLines.add(line)
    ranges.push(blockGapClass.range(doc.line(line).from))
  }
  const addGap = (prevLine: number, nextLine: number) => {
    const gap = placeBlockGap(prevLine, nextLine, hiddenLines)
    if (!gap) return
    if (gap.kind === 'top') addGapTop(gap.line)
    else if (gap.kind === 'bottom') addGapBottom(gap.line)
    else gapBlankLines.add(gap.line)
  }
  const topBlocks = collectTopLevelBlocks(view.state, fm ?? null)
  for (let i = 1; i < topBlocks.length; i++) {
    addGap(topBlocks[i - 1].endLine, topBlocks[i].startLine)
  }

  // ====== 列表层级 ======
  // 列表项正文行（续行 / 松散子段落）：隐藏行首源码缩进，按层级缩进到正文起点。
  const seenListBodyLines = new Set<number>()
  for (const body of collectListBodyLines(view.state)) {
    if (body.line < 1 || body.line > doc.lines) continue
    if (seenListBodyLines.has(body.line)) continue
    seenListBodyLines.add(body.line)
    const lo = doc.line(body.line)
    ranges.push(listBodyLine(body.depth).range(lo.from))
    const contentFrom = lo.from + body.prefixLength
    const lead = /^[ \t]*/.exec(lo.text.slice(body.prefixLength))?.[0].length ?? 0
    if (lead > 0) {
      ranges.push(Decoration.replace({}).range(contentFrom, contentFrom + lead))
    }
  }
  const topBlockOfLine = new Map<number, number>()
  topBlocks.forEach((block, index) => {
    for (let ln = block.startLine; ln <= block.endLine; ln++) topBlockOfLine.set(ln, index)
  })

  // ====== 空行折叠 ======
  // Markdown 渲染里空行只是块分隔符，不占可见高度、也不是可编辑行。
  // 顶层块之间的段距由上面的 addGap 提供，空行本身压成 0 高。
  // 空行本身不可点击 / 编辑：blankCaretGuard 会把落到空行上的光标弹回
  // 最近的非空行；只有刚输入产生的新空行（docChanged）暂时允许继续输入。
  // 代码块与 front matter 内的空行是内容，不参与折叠。
  const blankLineClass = Decoration.line({ class: 'cm-md-blank-line' })
  // 只有引用标记的空行：`>` 在非编辑行折叠掉，编辑时才展开显示。
  const quoteBlankLineClass = Decoration.line({ class: 'cm-md-quote-blank-line' })
  // 引用内部两段之间的空行：保留一份引用底色 + 竖条，作为段间距
  // （渲染结果里它只是一段间距，不是一整行空行）。
  const quoteBlankGapClass = Decoration.line({ class: 'cm-md-quote-blank-line cm-md-quote-blank-gap' })
  const seenGapLines = new Set<number>()
  for (const { from, to } of view.visibleRanges) {
    const lastBlankScanLn = doc.lineAt(Math.min(to, doc.length)).number
    let prevNonBlankFrom: number | null = null
    let prevBlank = false
    for (let ln = doc.lineAt(from).number; ln <= lastBlankScanLn; ln++) {
      const lo = doc.line(ln)
      // front matter：整块不参与，段距由属性面板自己处理
      if (fm && lo.from >= fm.from && lo.to <= fm.to) {
        prevBlank = false
        continue
      }
      if (codeLines.has(ln)) {
        // 代码块内部不折叠（空行是内容），但代码块本身是「上一块」：
        // 不更新 prevNonBlankFrom 会让它后面的空行误以为更早的正文行已经
        // 处理过（seenGapLines），从而跳过段距 —— 表现为代码块下面贴着下一段。
        prevNonBlankFrom = lo.from
        prevBlank = false
        continue
      }
      const quoteOnly = isQuoteOnlyText(lo.text)
      // 光标正在这一行：不折叠，展开成可编辑行（显示 `>` 源码）。
      if (quoteOnly && caretOnLine(ln)) {
        prevBlank = false
        continue
      }
      if (lo.text.trim() !== '' && !quoteOnly) {
        prevNonBlankFrom = lo.from
        prevBlank = false
        continue
      }
      if (quoteOnly) {
        // 引用内两段之间的空行：找到后面第一个真正的引用内容行，决定是否留段距。
        let nextContentLn = ln + 1
        while (
          nextContentLn <= doc.lines &&
          (doc.line(nextContentLn).text.trim() === '' || isQuoteOnlyText(doc.line(nextContentLn).text))
        ) nextContentLn++
        const nextIsQuote = nextContentLn <= doc.lines && isQuoteLineText(doc.line(nextContentLn).text)
        ranges.push((!prevBlank && nextIsQuote ? quoteBlankGapClass : quoteBlankLineClass).range(lo.from))
        prevBlank = true
        continue
      }
      // 两侧都是块级 widget 的段距落在空行上：保留一份高度，不折叠。
      let isGapBlank = gapBlankLines.has(ln)
      // 同一个顶层块内部的空行（典型：松散列表项之间）仍补一份段距；
      // 跨顶层块的空行已由 addGap 统一处理，这里不能再加一份。
      if (!isGapBlank && prevNonBlankFrom != null && !seenGapLines.has(prevNonBlankFrom)) {
        let nextNonBlankLn = ln + 1
        while (nextNonBlankLn <= doc.lines && doc.line(nextNonBlankLn).text.trim() === '') nextNonBlankLn++
        if (nextNonBlankLn <= doc.lines) {
          const prevLineNo = doc.lineAt(prevNonBlankFrom).number
          const block = topBlockOfLine.get(prevLineNo)
          if (block != null && block === topBlockOfLine.get(nextNonBlankLn)) {
            seenGapLines.add(prevNonBlankFrom)
            addGap(prevLineNo, nextNonBlankLn)
            isGapBlank = gapBlankLines.has(ln)
          }
        }
      }
      ranges.push((isGapBlank ? gapLineClass : blankLineClass).range(lo.from))
      prevBlank = true
    }
  }

  // ====== 嵌套列表留白 ======
  // 放在空行段距之后：有空行分隔（松散列表）时上面已经补了整份段距，
  // 这里只填空行没覆盖到的紧邻边界，并且只用半份 —— 整份会让列表层级
  // 比正文段落还松。引用里的嵌套列表不加：透明段距会在引用底色上开洞。
  const nestedGapTopLines = new Set<number>()
  const nestedGapBottomLines = new Set<number>()
  for (const nested of collectNestedLists(view.state)) {
    if (nested.quoted) continue
    if (!gapTopLines.has(nested.startLine) && !nestedGapTopLines.has(nested.startLine)) {
      nestedGapTopLines.add(nested.startLine)
      ranges.push(nestedGapTopClass.range(doc.line(nested.startLine).from))
    }
    let nextLn = nested.endLine + 1
    while (nextLn <= doc.lines && doc.line(nextLn).text.trim() === '') nextLn++
    if (nextLn <= doc.lines && !hiddenLines.has(nextLn)) {
      if (!gapTopLines.has(nextLn) && !nestedGapTopLines.has(nextLn)) {
        nestedGapTopLines.add(nextLn)
        ranges.push(nestedGapTopClass.range(doc.line(nextLn).from))
      }
    } else if (!gapBottomLines.has(nested.endLine) && !nestedGapBottomLines.has(nested.endLine)) {
      nestedGapBottomLines.add(nested.endLine)
      ranges.push(nestedGapBottomClass.range(doc.line(nested.endLine).from))
    }
  }

  for (const { from, to } of view.visibleRanges) {
    tree.iterate({
      from, to,
      enter: (node) => {
        // 元信息块内不参与 Markdown 渲染。解析器（lezer）不认识 front matter，
        // 会把第 1 行 --- 当分隔线、把 title 那行当成 setext H2 ⇒ 这里整块跳过，
        // 只留 cm-frontmatter.ts 给的"元信息块"外观。返回 false 连子节点一起跳过。
        if (fm && node.from >= fm.from && node.to <= fm.to) return false
        const name = node.name
        const nFrom = node.from
        const nTo = node.to
        const lineAtNode = view.state.doc.lineAt(nFrom).number
        const lineEndAtNode = view.state.doc.lineAt(Math.min(nTo, view.state.doc.length)).number
        const caretTouches = lineEndAtNode >= fromLine && lineAtNode <= toLine

        // 表格里的行内内容由表格 widget 统一渲染（整表被 replace），不要在这里重复装饰。
        if (name === 'Image' || name === 'Comment' || name === 'Entity' || name === 'Escape') {
          if (hasAncestor(node.node, 'Table')) return false
        }

        // 转义：\* → 显示 *（只隐藏反斜杠；光标进入该行时 CSS 让它重新出现，保持可编辑）
        if (name === 'Escape') {
          if (nTo - nFrom >= 2) ranges.push(hideDeco.range(nFrom, nFrom + 1))
          return
        }

        // HTML 实体：&copy; → ©（光标所在行保持源码）
        if (name === 'Entity') {
          if (caretTouches) return
          const raw = view.state.doc.sliceString(nFrom, nTo)
          const decoded = decodeHtmlEntity(raw)
          if (decoded !== raw) {
            ranges.push(Decoration.replace({ widget: new EntityWidget(decoded) }).range(nFrom, nTo))
          }
          return
        }

        // 行内注释：<!-- … -->（演示指令也走这里）。折叠成 chip，光标进入该行显示源码。
        if (name === 'Comment') {
          if (caretTouches) return
          const raw = view.state.doc.sliceString(nFrom, nTo)
          ranges.push(Decoration.replace({ widget: new CommentChipWidget(raw) }).range(nFrom, nTo))
          return
        }

        // 行内图片：![alt](src) / ![alt][ref] 出现在文字中间
        // （独占一行的交给块级 ImageWidget）
        if (name === 'Image') {
          if (caretTouches) return
          const raw = view.state.doc.sliceString(nFrom, nTo)
          if (isStandaloneImageLine(view.state.doc.lineAt(nFrom).text)) return
          const parsed = parseImageMarkdown(raw) ?? parseReferenceImage(raw, refDefs)
          // 引用式但定义缺失：保留完整源码（预览此时也显示原始文本）
          if (!parsed) return
          ranges.push(Decoration.replace({
            widget: new InlineImageWidget(parsed.src, parsed.alt, parsed.title),
          }).range(nFrom, nTo))
          return
        }

        // 引用式链接的 label 部分：`[foo][bar]` / `[baz][]` 里 `[bar]` / `[]` 只是定位用的，
        // 预览里完全不显示。LinkReference（定义行）的 LinkLabel 不能隐藏 —— 那是行首的 `[label]`；
        // Image 的 label 也不隐藏（未解析成功的引用式图片会整段保留源码）。
        if (name === 'LinkLabel') {
          const parent = node.node.parent
          if (parent && parent.name === 'Link' && nTo > nFrom) ranges.push(hideDeco.range(nFrom, nTo))
          return
        }

        if (HIDDEN_MARK_NODES.has(name)) {
          // 围栏块处于编辑态时，``` 围栏与语言标签必须可见（与代码行一样可编辑）
          if ((name === 'CodeMark' || name === 'CodeInfo') && caretInsideFenceBlock(node.node)) return
          // 图片自身的 `![` / `]` 不隐藏：解析成功的图片整节点已被 widget 替换；
          // 解析失败（引用式定义缺失）时要让用户看到完整源码。
          if (hasAncestor(node.node, 'Image')) return
          if (nTo > nFrom) {
            let hideTo = nTo
            if (name === 'HeaderMark' && nTo - nFrom <= 6) {
              // 标题标记后面紧跟的空格也要一起藏掉。之前要求标记在行首
              // （line.from === nFrom），引用里的 `> # 标题` 不满足条件，空格
              // 留在正文前，所有标题都会比正文多缩进一个字宽。
              const after = view.state.doc.sliceString(nTo, Math.min(nTo + 1, view.state.doc.length))
              if (after === ' ') hideTo = nTo + 1
            }
            // 始终添加隐藏标记
            ranges.push(hideDeco.range(nFrom, hideTo))
          }
          return
        }

        if (name === 'URL') {
          const parent = node.node.parent
          if (parent && parent.name === 'Link' && nTo > nFrom) {
            ranges.push(hideDeco.range(nFrom, nTo))
          }
          return
        }

        if (HEADING_LEVELS[name]) {
          const level = HEADING_LEVELS[name]
          const lineObj = view.state.doc.lineAt(nFrom)
          if (!seenHeadingLines.has(lineObj.from)) {
            seenHeadingLines.add(lineObj.from)
            ranges.push(headingLine(level).range(lineObj.from))
          }
          if (nFrom < nTo) ranges.push(headingClass(level).range(nFrom, Math.min(nTo, view.state.doc.length)))
          return
        }

        if (name === 'StrongEmphasis' && nFrom < nTo) { ranges.push(strongMark.range(nFrom, nTo)); return }
        if (name === 'Emphasis' && nFrom < nTo) { ranges.push(emMark.range(nFrom, nTo)); return }
        if (name === 'Strikethrough' && nFrom < nTo) { ranges.push(strikeMark.range(nFrom, nTo)); return }
        if (name === 'InlineCode' && nFrom < nTo) { ranges.push(codeMark.range(nFrom, nTo)); return }
        if (name === 'Link' && nFrom < nTo) { ranges.push(linkMark.range(nFrom, nTo)); return }

        if (name === 'Blockquote') {
          const sL = view.state.doc.lineAt(nFrom).number
          const eL = view.state.doc.lineAt(Math.min(nTo, view.state.doc.length)).number
          const first = view.state.doc.line(sL)
          const alert = alertInfoOf(first.text)
          const quoteCls = alert
            ? `cm-md-quote-line cm-md-alert-line cm-md-alert-${alert.type}`
            : 'cm-md-quote-line'
          // 主题 blockquote 的上下 padding 落在引用块首/末行。lezer 的
          // Blockquote 范围可能把结束后的外层 `>` 行也算进来，先按引用深度裁掉。
          let quoteLevel = 0
          for (let p: any = node.node; p; p = p.parent) {
            if (p.name === 'Blockquote') quoteLevel++
          }
          quoteLevel = Math.min(4, quoteLevel)
          let firstLn = sL
          let lastLn = eL
          while (firstLn < lastLn && quoteDepthOf(view.state.doc.line(firstLn).text) < quoteLevel) firstLn++
          while (lastLn > firstLn && quoteDepthOf(view.state.doc.line(lastLn).text) < quoteLevel) lastLn--
          const firstFrom = view.state.doc.line(firstLn).from
          const lastFrom = view.state.doc.line(lastLn).from
          if (!seenQuoteNodes.has(node.node)) {
            seenQuoteNodes.add(node.node)
            addQuoteLevel(quoteStartLevels, firstFrom, quoteLevel)
            addQuoteLevel(quoteEndLevels, lastFrom, quoteLevel)
            // NoteMark：嵌套引用前面有任意兄弟块时只加一次引入间距；
            // 提示块（.md-alert）不参与这条规则。
            if (quoteLevel >= 2 && !alert && node.node.prevSibling) {
              quoteIntroLines.add(firstFrom)
            }
          }
          for (let ln = sL; ln <= eL; ln++) {
            const lo = view.state.doc.line(ln)
            if (seenQuoteLines.has(lo.from)) continue
            seenQuoteLines.add(lo.from)
            const depth = quoteDepthOf(lo.text)
            const caretHere = caretOnLine(ln)
            const isAlertTitleLine = !!alert && ln === sL
            const prefixLen = quotePrefixLength(lo.text)
            // 引用前缀整段隐藏（而不是逐个 `>`）：`> > text` 里标记之间的空格
            // 也要一起收起，否则嵌套引用会留下错位的空白缩进。
            const hidePrefix = !caretHere && !isAlertTitleLine && prefixLen > 0
            // 光标行显示 `> ` 源码时也要保留内边距：竖条按固定 x 画在行首，
            // 源码从 0 起排会让 `>` 压到竖条上（嵌套引用第二根竖条尤其明显）。
            const padCls = hidePrefix || isAlertTitleLine || caretHere
              ? ` cm-md-quote-line-pad-${depth}`
              : ''
            ranges.push(lineClass(`${quoteCls} cm-md-quote-d${depth}${padCls}`).range(lo.from))
            if (hidePrefix) ranges.push(hideDeco.range(lo.from, lo.from + prefixLen))
            // 标记行本身换成「图标 + 类型名」；光标在该行时保留源码，便于编辑。
            if (isAlertTitleLine && !caretHere) {
              ranges.push(Decoration.replace({ widget: new AlertTitleWidget(alert!.type, alert!.title, view, lo.from) }).range(lo.from, lo.to))
            }
          }
          return
        }

        if (name === 'HorizontalRule') {
          const lo = view.state.doc.lineAt(nFrom)
          if (!seenHrLines.has(lo.from)) {
            seenHrLines.add(lo.from)
            // 光标/选区在本行时必须显示源码 `---`，并且**不画预览线**：
            // 以前两者同时生效（线 + 被 max-width 揭示的源码），点击分割线会看到
            // 「一条长线压着 `---`」；编辑旁边内容时还会在线/源码之间来回闪。
            if (!caretOnLine(lo.number)) {
              // 整行源码用 replace 覆盖成空（而不是 0 宽度 mark）：
              //  · 不再有任何源码字符与预览线共存；
              //  · 点击该行时空行仍然存在，光标落点稳定。
              ranges.push(Decoration.replace({}).range(lo.from, lo.to))
              ranges.push(hrLine.range(lo.from))
            }
          }
          return
        }

        if (name === 'BulletList') {
          const sL = view.state.doc.lineAt(nFrom).number
          const eL = view.state.doc.lineAt(Math.min(nTo, view.state.doc.length)).number
          for (let ln = sL; ln <= eL; ln++) {
            const lo = view.state.doc.line(ln)
            const caret = caretOnLine(ln)
            // ⚠️ 必须按行判断（caretOnLine），不能用节点级 caretTouches：
            // BulletList 覆盖整个列表，节点级判断会让点一行时整个列表显示源码。
            const plan = planListLine(lo.text, caret)
            // 外层列表会把嵌套的有序子列表行也扫一遍 —— 交给 OrderedList 分支处理
            if (!plan || plan.kind === 'ordered' || plan.kind === 'task-ordered') continue
            // 同一行可能被父、子两层列表节点各扫一次；只装饰一次
            if (seenListLines.has(lo.from)) continue
            seenListLines.add(lo.from)
            // 第一级也给基准缩进，之后每级 +2em；层级按语法树算，
            // 不按空格数（有序列表的规范缩进比无序多一格）。
            const depth = Math.max(1, listDepthAt(lo.from + plan.indentFrom + plan.indent))
            ranges.push(listIndentWidget(depth - 1, lo.from + plan.indentFrom, plan.indent))
            // 自动换行后的视觉行挂到正文起点（见 .cm-md-list-hang）。
            ranges.push(listHangLine(depth).range(lo.from))
            // 同级列表项之间补一点行距；续行/列表首项/嵌套边界不加。
            if (ln > 1) {
              const prev = doc.line(ln - 1)
              if (prev.text.trim() !== '' && listDepthOnLine(prev) === depth) {
                ranges.push(listItemGapLine.range(lo.from))
              }
            }
            if (plan.kind === 'task-bullet') {
              // 任务项仍按原逻辑隐藏 `- [ ] `，光标行由 CSS 还原源码
              if (plan.marker) {
                ranges.push(hideDeco.range(lo.from + plan.marker.from, lo.from + plan.marker.to))
              }
              if (!seenTaskLines.has(lo.from)) {
                seenTaskLines.add(lo.from)
                // 光标在本行时不渲染 checkbox（checkbox 在本行应为源码 `- [ ]`）
                if (plan.checkbox != null) {
                  ranges.push(taskCheckboxWidget(plan.checked, lo.from).range(lo.from + plan.checkbox))
                }
              }
              ranges.push(plan.checked ? taskItemLineChecked.range(lo.from) : taskItemLine.range(lo.from))
            } else if (!caret && plan.marker) {
              // 普通无序项：把 `- ` 整个换成行内圆点。
              // 行首缩进（嵌套列表的空格）保留在替换范围之前，圆点于是跟着缩进走。
              ranges.push(bulletWidget().range(
                lo.from + plan.marker.from,
                lo.from + plan.marker.to,
              ))
            }
            // 光标行不替换：直接显示源码 `- `，便于编辑
          }
          return
        }

        if (name === 'OrderedList') {
          const sL = view.state.doc.lineAt(nFrom).number
          const eL = view.state.doc.lineAt(Math.min(nTo, view.state.doc.length)).number
          for (let ln = sL; ln <= eL; ln++) {
            const lo = view.state.doc.line(ln)
            const caret = caretOnLine(ln)
            // 同上：有序列表也是整块一个节点，必须逐行判断
            const plan = planListLine(lo.text, caret)
            if (!plan || plan.kind === 'bullet' || plan.kind === 'task-bullet') continue
            // 同上：嵌套列表节点会重复扫同一行
            if (seenListLines.has(lo.from)) continue
            seenListLines.add(lo.from)
            // 第一级也给基准缩进，之后每级 +2em（与无序列表一致）；
            // 层级同样按语法树算，避免有序列表的 3/4 格缩进被多算一级。
            const depth = Math.max(1, listDepthAt(lo.from + plan.indentFrom + plan.indent))
            ranges.push(listIndentWidget(depth - 1, lo.from + plan.indentFrom, plan.indent))
            ranges.push(listHangLine(depth).range(lo.from))
            // 同级列表项之间补一点行距（与无序列表一致）
            if (ln > 1) {
              const prev = doc.line(ln - 1)
              if (prev.text.trim() !== '' && listDepthOnLine(prev) === depth) {
                ranges.push(listItemGapLine.range(lo.from))
              }
            }
            if (plan.kind === 'task-ordered') {
              if (plan.marker) {
                ranges.push(hideDeco.range(lo.from + plan.marker.from, lo.from + plan.marker.to))
              }
              if (!seenTaskLines.has(lo.from)) {
                seenTaskLines.add(lo.from)
                if (plan.checkbox != null) {
                  ranges.push(taskCheckboxWidget(plan.checked, lo.from).range(lo.from + plan.checkbox))
                }
              }
              ranges.push(plan.checked ? taskItemLineChecked.range(lo.from) : taskItemLine.range(lo.from))
            } else if (!caret && plan.marker) {
              // 普通有序项：编号换成固定 1.2em 的编号槽，正文与圆点列表对齐；
              // 光标行保留源码编号，便于直接改序号。
              const markerText = lo.text.slice(plan.marker.from, plan.marker.to)
              ranges.push(orderedNumberWidget(markerText).range(
                lo.from + plan.marker.from,
                lo.from + plan.marker.to,
              ))
            }
          }
          return
        }

        if (name === 'FencedCode' || name === 'CodeBlock') {
          const sL = view.state.doc.lineAt(nFrom).number
          const eL = view.state.doc.lineAt(Math.min(nTo, view.state.doc.length)).number
          for (let ln = sL; ln <= eL; ln++) {
            if (footnoteAnalysis.continuationLines.has(ln - 1)) continue
            const lo = view.state.doc.line(ln)
            if (!seenFencedLines.has(lo.from)) {
              seenFencedLines.add(lo.from)
              ranges.push(fencedLine.range(lo.from))
              // 渲染态由代码块 widget 提供内边距；展开源码后由行装饰补上。
              ranges.push(...blockEditPad(lo.from, ln === sL, ln === eL))
            }
          }
          return
        }
      },
    })
  }
  // 引用块首/末行：按「这一行开始/结束的层级」叠加对应 padding
  for (const [from, levels] of quoteStartLevels) {
    for (const level of levels) ranges.push(quoteFirstLine(level).range(from))
  }
  for (const [from, levels] of quoteEndLevels) {
    for (const level of levels) ranges.push(quoteLastLine(level).range(from))
  }
  for (const from of quoteIntroLines) ranges.push(quoteIntroGapLine.range(from))
  // 脚注：引用编号与定义块（含多行/多段续行）来自 liveSyntax.analyzeFootnotes。
  // 与 caret-reveal 模型一致：光标所在行显示原始语法（保持可编辑）。
  const firstDefLineIdx = footnoteAnalysis.firstDefinitionLine
  for (const range of view.visibleRanges) {
    let pos = range.from
    while (pos <= range.to) {
      const line = view.state.doc.lineAt(pos)
      pos = line.to + 1
      const lineIdx = line.number - 1
      const caretTouches = line.number >= fromLine && line.number <= toLine
      const text = line.text
      const def = footnoteAnalysis.byMarkerLine.get(lineIdx)
      // 定义行的行类/分隔线**恒定**（不随 caret 进出）：字号行距稳定 ⇒ 无高度跳变，
      // 光标进出定义区时下方内容不再位移（否则点按瞬间的坐标映射会失准）
      if (def) {
        ranges.push(fnDefLine.range(line.from))
        if (lineIdx === firstDefLineIdx) ranges.push(fnSepLine.range(line.from))
        if (!caretTouches) {
          // 「[^n]: 」记号替换为与预览一致的序号「n.」；caret 行显示原始语法（可编辑）
          const num = footnoteAnalysis.order.get(def.label) ?? 0
          ranges.push(Decoration.replace({ widget: new FnDefMarkWidget(num) })
            .range(line.from + def.markerStart, line.from + def.markerEnd))
        }
      }
      // 缩进续行（多行 / 多段定义）：套用脚注定义样式，并隐藏 4 格缩进 ——
      // 预览里续行与首行同一左边界，实时如果保留缩进会再叠一层 padding。
      if (footnoteAnalysis.continuationLines.has(lineIdx)) {
        ranges.push(fnDefLine.range(line.from))
        ranges.push(fnBodyLine.range(line.from))
        const indent = /^[ \t]{1,4}/.exec(text)
        if (indent && !caretTouches) ranges.push(hideDeco.range(line.from, line.from + indent[0].length))
      }
      if (caretTouches) continue
      // 代码块内容不参与行内扫描（否则 ``` 里的 &amp;/$x$/<sup> 都会被渲染）
      if (codeLines.has(line.number)) continue
      const codeSpans = inlineCodeSpans(text)
      let m: RegExpExecArray | null

      // 脚注引用 [^n] → 上标 [1]，编号按全文首次出现顺序（与 markdown-it-footnote 同款）
      const refRe = /\[\^([^\]\s]+)\]/g
      refRe.lastIndex = def ? def.markerEnd : 0
      while ((m = refRe.exec(text))) {
        if (inSpans(codeSpans, m.index)) continue
        const num = footnoteAnalysis.order.get(m[1]) ?? 0
        const s = line.from + m.index
        ranges.push(Decoration.replace({ widget: new FnRefWidget(num) }).range(s, s + m[0].length))
      }

      // 行内 HTML：按白名单解析标签，隐藏记号、给内容套语义类（style 只保留文字视觉属性）
      const opens: Array<{ start: number; end: number; name: string; cls: string; style: string }> = []
      const htmlTagRanges: Array<[number, number]> = []
      HTML_TAG_TOKEN_RE.lastIndex = 0
      let hm: RegExpExecArray | null
      while ((hm = HTML_TAG_TOKEN_RE.exec(text))) {
        if (inSpans(codeSpans, hm.index)) continue
        htmlTagRanges.push([hm.index, hm.index + hm[0].length])
        const parsed = parseHtmlTag(hm[0])
        if (!parsed) continue
        const tag = parsed.name

        // 行内 iframe（例如文字中间的 B 站播放器）：把整个
        // `<iframe …></iframe>`（或自闭合 `<iframe … />`）替换成一个 widget，
        // 前后文字保持原样。范围计算在 liveSyntax.inlineIframeSpan（有测试）。
        if (tag === 'iframe' && !parsed.closing) {
          const span = inlineIframeSpan(text, hm.index, hm.index + hm[0].length, parsed.selfClosing)
          if (span) {
            const openStart = line.from + span.start
            const spanEnd = line.from + span.end
            const src = (parsed.attrs.src || '').trim()
            if (isEmbeddableIframeSrc(src)) {
              ranges.push(Decoration.replace({
                widget: new InlineIframeWidget(src, parsed.attrs.width || '', parsed.attrs.height || '', openStart),
              }).range(openStart, spanEnd))
            } else {
              // 和 HTML block / 预览的清洗策略一致：不可嵌入的 src 不渲染。
              ranges.push(hideDeco.range(openStart, spanEnd))
            }
            if (span.end > hm.index + hm[0].length) {
              htmlTagRanges.push([hm.index, span.end])
            }
            HTML_TAG_TOKEN_RE.lastIndex = span.end
          }
          continue
        }

        if (!HTML_INLINE_TAGS.has(tag)) continue
        const startAbs = line.from + hm.index
        const endAbs = startAbs + hm[0].length

        if (parsed.closing) {
          let idx = -1
          for (let k = opens.length - 1; k >= 0; k--) {
            if (opens[k].name === tag) { idx = k; break }
          }
          if (idx < 0) { ranges.push(hideDeco.range(startAbs, endAbs)); continue }
          const open = opens[idx]
          opens.splice(idx, 1)
          ranges.push(hideDeco.range(open.start, open.end))
          ranges.push(hideDeco.range(startAbs, endAbs))
          if (startAbs > open.end) {
            ranges.push(htmlMark(open.cls, open.style).range(open.end, startAbs))
          }
          continue
        }

        if (parsed.selfClosing || VOID_HTML_TAGS.has(tag)) {
          if (tag === 'br') {
            ranges.push(Decoration.replace({ widget: new BrWidget() }).range(startAbs, endAbs))
          } else if (tag === 'img') {
            const src = (parsed.attrs.src || '').trim()
            if (src) {
              ranges.push(Decoration.replace({
                widget: new InlineImageWidget(src, parsed.attrs.alt || '', parsed.attrs.title || ''),
              }).range(startAbs, endAbs))
            } else {
              ranges.push(hideDeco.range(startAbs, endAbs))
            }
          } else {
            ranges.push(hideDeco.range(startAbs, endAbs))
          }
          continue
        }

        const style = sanitizeInlineStyle(parsed.attrs.style || '')
        const fontColor = parsed.attrs.color || ''
        const safeColor = fontColor && !/url\s*\(|expression|javascript:/i.test(fontColor) ? fontColor : ''
        const mergedStyle = [style, safeColor ? `color: ${safeColor}` : ''].filter(Boolean).join('; ')
        opens.push({
          start: startAbs,
          end: endAbs,
          name: tag,
          cls: HTML_TAG_CLASS[tag] || '',
          style: mergedStyle,
        })
      }
      // 本行内没等到闭合标签的开记号：预览里同样不可见，这里直接隐藏
      for (const open of opens) ranges.push(hideDeco.range(open.start, open.end))

      // `^上标^` / `~下标~` / `==高亮==`（HTML 标签范围与行内代码已排除）
      pushInlineMarkerDecorations(text, line.from, codeSpans, htmlTagRanges, ranges)
    }
  }
  // 按 from 排序，同 from 时 line decoration (side < 0) 排在 mark decoration (side >= 0) 之前
  ranges.sort((a, b) => a.from - b.from || a.value.startSide - b.value.startSide)
  return Decoration.set(ranges)
}

const liveRenderPlugin = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet
    constructor(view: EditorView) { this.decorations = buildDecorations(view) }
    update(u: ViewUpdate) {
      // 中文/日文输入法合成期间不要重建装饰：重算会让 CodeMirror 重新同步这一行的
      // DOM，正在合成的文本节点被替换后输入法会丢失合成状态（表现为候选词上不了屏）。
      // 合成结束后 compositionend 会带来一次正常 update，届时再刷新。
      //
      // ⚠️ 但**必须自己把旧装饰 map 到新文档**：ViewPlugin 的 decorations 不会被
      // CodeMirror 自动映射。合成期间文档已经变化而装饰仍停在旧坐标时，行装饰
      // （task-item / caret-line）与 checkbox widget 会整行错位 —— 表现为
      // 「后面的任务方块跳到上一行行尾，行首露出 `- [ ] ` 源码」。
      if (u.view.composing) {
        if (u.docChanged) this.decorations = this.decorations.map(u.changes)
        return
      }
      // 语法解析是后台分片进行的：解析推进后 CM 会派发只带
      // Language.setState effect（或 forceParsing 的空事务）的事务，
      // 它不满足 docChanged / viewportChanged / selectionSet。
      // 整篇渲染下滚动不产生 viewportChanged，若不在这里重建，
      // 后半篇装饰会一直缺失，直到用户点一下（selectionSet）。
      if (
        u.docChanged ||
        u.viewportChanged ||
        u.selectionSet ||
        u.transactions.some(syntaxTreeAdvanced)
      ) {
        this.decorations = buildDecorations(u.view)
      }
    }
  },
  { decorations: (v) => v.decorations }
)

export const liveEditHighlightStyle = HighlightStyle.define([
  // 标题 / 粗体不在这里写 font-weight：高亮样式会落在行内生成的 span 上，
  // 权重写死会盖掉行的主题字重（--live-heading-weight-N / --live-strong-weight）。
  // 字重由 .cm-md-heading-line-N / .cm-md-strong 统一提供，文本 span 继承。
  { tag: t.heading1, color: 'var(--code-heading)' },
  { tag: t.heading2, color: 'var(--code-heading)' },
  { tag: t.heading3, color: 'var(--code-heading)' },
  { tag: t.heading4, color: 'var(--code-heading)' },
  { tag: t.heading5, color: 'var(--code-heading)' },
  { tag: t.heading6, color: 'var(--code-heading)' },
  { tag: t.strong, color: 'var(--code-strong)' },
  { tag: t.emphasis, fontStyle: 'italic', color: 'var(--code-emphasis)' },
  { tag: t.strikethrough, textDecoration: 'line-through', color: 'var(--code-emphasis)' },
  { tag: t.link, color: 'var(--code-link)' },
  { tag: t.url, color: 'var(--code-link)' },
  // 行内代码的底色 / 内边距由外层 `.cm-md-code` 统一提供；
  // 这里若再给一层，内外两层 padding 会叠加，行内代码会明显变胖。
  { tag: t.monospace, fontFamily: 'var(--font-mono)', color: 'var(--code-inline-fg)' },
  { tag: t.quote, color: 'var(--code-quote-fg)', fontStyle: 'italic' },
  // t.list: removed color to prevent CSS cascade conflict with .cm-md-code inside lists
  { tag: t.contentSeparator, color: 'var(--code-comment)' },
  { tag: t.processingInstruction, color: 'var(--code-punct)' },
  { tag: t.keyword, color: 'var(--code-keyword)' },
  { tag: t.string, color: 'var(--code-string)' },
  { tag: t.number, color: 'var(--code-number)' },
  { tag: t.comment, color: 'var(--code-comment)', fontStyle: 'italic' },
  { tag: t.function(t.variableName), color: 'var(--code-function)' },
  { tag: t.variableName, color: 'var(--code-variable)' },
  { tag: t.typeName, color: 'var(--code-type)' },
  { tag: t.className, color: 'var(--code-type)' },
  { tag: t.propertyName, color: 'var(--code-variable)' },
  { tag: t.operator, color: 'var(--code-operator)' },
  { tag: t.punctuation, color: 'var(--code-punct)' },
  { tag: t.bracket, color: 'var(--code-punct)' },
  { tag: t.bool, color: 'var(--code-constant)' },
  { tag: t.null, color: 'var(--code-constant)' },
  { tag: t.tagName, color: 'var(--code-tag)' },
  { tag: t.attributeName, color: 'var(--code-attr)' },
  { tag: t.attributeValue, color: 'var(--code-string)' },
])

interface QuoteOverlayBox {
  /** 0 = 最外层引用，1 = 二级引用…… */
  level: number
  top: number
  height: number
  left: number
  width: number
  /** 实际首/末行（1 基），用于判断与父级是否共享边 */
  startLine: number
  endLine: number
  /** 与父级共享首/末行时累积的覆盖层内缩（只影响背景盒，不影响行高） */
  edgeInsetTop: number
  edgeInsetBottom: number
  /** 提示块类型（note/tip/…）；普通引用为 null */
  alert: string | null
}

/** 找到位置所在的行元素；虚拟化/未渲染时返回 null，避免拿到邻近行的错误几何。 */
function lineElementAt(view: EditorView, pos: number): HTMLElement | null {
  let node: Node | null
  try { node = view.domAtPos(pos).node } catch { return null }
  while (node) {
    if (node instanceof HTMLElement && node.classList.contains('cm-line')) {
      try {
        if (view.posAtDOM(node) === pos) return node
      } catch { /* fall through */ }
      return null
    }
    node = node.parentNode
  }
  return null
}

/**
 * 收集每个 Blockquote 节点对应的块级盒子。
 *
 * 这里用的是**真实块级盒模型**：一个引用层级一个盒子，盒子的左边框就是主题
 * blockquote 的左边框，盒子高度从该引用首行覆盖到末行。圆角由浏览器沿盒子
 * 连续绘制 —— 外层引用圆角、嵌套引用的内层也各自圆角，不再需要逐行拼背景。
 */
function collectQuoteOverlayBoxes(view: EditorView): QuoteOverlayBox[] {
  const doc = view.state.doc
  const scroller = view.scrollDOM
  const scrollerRect = scroller.getBoundingClientRect()
  const scrollLeft = scroller.scrollLeft
  const scrollTop = scroller.scrollTop
  const rootStyle = getComputedStyle(document.documentElement)
  const px = (name: string, fallback: number) => {
    const n = Number.parseFloat(rootStyle.getPropertyValue(name))
    return Number.isFinite(n) ? n : fallback
  }
  const barOffset = px('--live-quote-bar-offset', 0)
  const marginRight = px('--live-quote-margin-right', 0)
  // 每级引用的左右内边距：与普通引用一致（主题 border + padding），
  // 逐层累加（NoteMark 的最新规则：左右不递减，只压缩上下）。
  // level 是 0 基盒子层级，对应文本深度 level + 1。
  const padForLevel = (level: number) => level <= 0
    ? barOffset
    : px(`--live-quote-pad-${Math.min(4, level)}`, barOffset)
  const rightForLevel = (level: number) => level <= 0
    ? marginRight
    : px(`--live-quote-right-${Math.min(4, level)}`, marginRight)
  // 父级（深度 = 子盒子 level）的上下 padding：第 1 层主题值，
  // 第 2 层 0.375rem，第 3 层及更深 0.25rem。
  const padTopForLevel = (level: number) => level <= 1
    ? px('--live-quote-pad-top-1', 0)
    : level === 2
      ? px('--live-quote-pad-top-2', 0)
      : px('--live-quote-pad-top-3', 0)
  const padBottomForLevel = (level: number) => level <= 1
    ? px('--live-quote-pad-bottom-1', 0)
    : level === 2
      ? px('--live-quote-pad-bottom-2', 0)
      : px('--live-quote-pad-bottom-3', 0)
  const contentRect = view.contentDOM.getBoundingClientRect()
  const contentPaddingTop = Number.parseFloat(getComputedStyle(view.contentDOM).paddingTop) || 0
  // lineBlock 坐标以内容 border box 为原点且不含 content padding；换算成
  // scroller 内容坐标后，才能和覆盖层的绝对定位对齐。
  const contentTop = contentRect.top - scrollerRect.top + scrollTop + contentPaddingTop

  const boxes: QuoteOverlayBox[] = []
  syntaxTree(view.state).iterate({
    enter(node) {
      if (node.name !== 'Blockquote') return
      let level = 0
      for (let p = node.node.parent; p; p = p.parent) {
        if (p.name === 'Blockquote') level++
      }
      // lezer 的 Blockquote 节点可能把下一行的外层 `>` 也算进范围（嵌套引用
      // 结束时尤其明显）。按行的实际引用层级裁掉首尾不属于本层的行。
      const requiredDepth = level + 1
      const rawStartLn = doc.lineAt(node.from).number
      const rawEndLn = doc.lineAt(Math.min(node.to, doc.length)).number
      let endLn = rawEndLn
      while (endLn > rawStartLn && quoteDepthOf(doc.line(endLn).text) < requiredDepth) endLn--
      let startLn = rawStartLn
      while (startLn < endLn && quoteDepthOf(doc.line(startLn).text) < requiredDepth) startLn++
      const startLine = doc.line(startLn)
      const endLine = doc.line(endLn)
      const startEl = lineElementAt(view, startLine.from)
      const endEl = lineElementAt(view, endLine.from)
      // 围栏代码/公式等整块被 widget 替换的行没有 .cm-line：用行块几何兜底，
      // 否则「引用里带代码块」的整个引用盒子会消失。
      const geomEl = startEl ?? endEl
      if (!geomEl) return
      // 行盒可能带透明段距边框（.cm-md-block-gap*）：那属于块与块之间的留白，
      // 不应画进引用盒子的背景/竖条里。从行盒几何里扣掉。
      let top: number
      if (startEl) {
        const sr = startEl.getBoundingClientRect()
        const startBorder = Number.parseFloat(getComputedStyle(startEl).borderTopWidth) || 0
        top = sr.top + startBorder - scrollerRect.top + scrollTop
      } else {
        top = contentTop + view.lineBlockAt(startLine.from).top
      }
      let bottom: number
      if (endEl) {
        const er = endEl.getBoundingClientRect()
        const endBorder = Number.parseFloat(getComputedStyle(endEl).borderBottomWidth) || 0
        bottom = er.bottom - endBorder - scrollerRect.top + scrollTop
      } else {
        bottom = contentTop + view.lineBlockAt(endLine.from).bottom
      }
      if (!(bottom > top)) return
      const gr = geomEl.getBoundingClientRect()
      const lineLeft = gr.left - scrollerRect.left + scrollLeft
      const lineWidth = gr.width
      // 每层用与普通引用一致的左右内边距累计偏移
      const leftPad = padForLevel(level)
      const rightPad = rightForLevel(level)
      const left = lineLeft + leftPad
      const width = lineWidth - leftPad - rightPad
      if (!(width > 0)) return
      boxes.push({
        level, top, height: bottom - top, left, width,
        startLine: startLn, endLine: endLn,
        edgeInsetTop: 0, edgeInsetBottom: 0,
        alert: alertInfoOf(startLine.text)?.type ?? null,
      })
    },
  })

  // 嵌套引用的覆盖层：与父级共享首/末行时，按父级 padding 完整内缩
  // （和 Typora 嵌套 blockquote 一致：每层盒子的边缘都在父级 content box 内）。
  // 行上的 padding 已按层数叠加，所以内缩不会盖到文字。
  for (let i = 0; i < boxes.length; i++) {
    const box = boxes[i]
    if (box.level === 0) continue
    // 父级 = 前面最近的、层级少一且范围包含当前盒子的盒子（树遍历顺序保证父在前）
    let parent: QuoteOverlayBox | null = null
    for (let j = i - 1; j >= 0; j--) {
      const cand = boxes[j]
      if (cand.level !== box.level - 1) continue
      if (cand.startLine <= box.startLine && cand.endLine >= box.endLine) {
        parent = cand
        break
      }
    }
    if (!parent) continue
    if (box.startLine === parent.startLine) {
      box.edgeInsetTop = parent.edgeInsetTop + padTopForLevel(box.level)
      box.top += box.edgeInsetTop
    }
    if (box.endLine === parent.endLine) {
      box.edgeInsetBottom = parent.edgeInsetBottom + padBottomForLevel(box.level)
    }
    box.height = Math.max(0, box.height - box.edgeInsetTop - box.edgeInsetBottom)
  }
  return boxes
}

function renderQuoteOverlayBoxes(layer: HTMLElement, boxes: QuoteOverlayBox[]): void {
  while (layer.childElementCount > boxes.length) layer.lastElementChild?.remove()
  for (let i = 0; i < boxes.length; i++) {
    let box = layer.children[i] as HTMLElement | undefined
    if (!box) {
      box = document.createElement('div')
      box.className = 'cm-md-quote-overlay'
      layer.appendChild(box)
    }
    const b = boxes[i]
    if (b.alert) box.dataset.alert = b.alert
    else delete box.dataset.alert
    box.style.top = `${b.top}px`
    box.style.left = `${b.left}px`
    box.style.width = `${b.width}px`
    box.style.height = `${b.height}px`
  }
}

/**
 * 引用覆盖层：盒子在文本下方，逐行文本仍由 CodeMirror 渲染和编辑。
 * 盒子只负责背景 + 左边框 + 圆角，因此浏览器按真实块级盒子绘制连续圆角。
 */
const quoteOverlayPlugin = ViewPlugin.fromClass(class {
  private readonly layer: HTMLDivElement
  private pending = false
  private readonly onThemeReady = () => this.schedule()

  constructor(private readonly view: EditorView) {
    this.layer = document.createElement('div')
    this.layer.className = 'cm-md-quote-overlay-layer'
    this.layer.setAttribute('aria-hidden', 'true')
    view.scrollDOM.appendChild(this.layer)
    window.addEventListener('yizi-theme-css-ready', this.onThemeReady)
    this.schedule()
  }

  update(_update: ViewUpdate) {
    // 文档/选区/视口/行高变化都可能改变盒子几何；requestMeasure 会合并到一帧。
    this.schedule()
  }

  private schedule() {
    if (this.pending) return
    this.pending = true
    this.view.requestMeasure({
      read: (view) => collectQuoteOverlayBoxes(view),
      write: (boxes) => {
        this.pending = false
        renderQuoteOverlayBoxes(this.layer, boxes)
      },
    })
  }

  destroy() {
    window.removeEventListener('yizi-theme-css-ready', this.onThemeReady)
    this.layer.remove()
  }
})

export const liveEditTheme = EditorView.theme({
  '.cm-line': { fontVariantLigatures: 'none' },
  // 标题不再自带上下 padding：块间距由统一的 .cm-md-block-gap 提供，
  // 否则字号越大段距越大（0.75em 会按标题自己的 font-size 计算）。
  // 对齐/字重跟随主题 h1–h6 的 computed 样式（themeLoader 的 syncLiveThemeTokens
  // 写入 --live-heading-align-N / --live-heading-weight-N）。实时标题不是真 <h1>，
  // 主题的 h1 规则不会命中它。
  '.cm-md-heading-line-1': { fontSize: '1.85em', fontWeight: 'var(--live-heading-weight-1, 700)', textAlign: 'var(--live-heading-align-1, start)' },
  '.cm-md-heading-line-2': { fontSize: '1.5em', fontWeight: 'var(--live-heading-weight-2, 700)', textAlign: 'var(--live-heading-align-2, start)' },
  '.cm-md-heading-line-3': { fontSize: '1.22em', fontWeight: 'var(--live-heading-weight-3, 700)', textAlign: 'var(--live-heading-align-3, start)' },
  '.cm-md-heading-line-4': { fontSize: '1.1em', fontWeight: 'var(--live-heading-weight-4, 700)', textAlign: 'var(--live-heading-align-4, start)' },
  '.cm-md-heading-line-5': { fontWeight: 'var(--live-heading-weight-5, 700)', textAlign: 'var(--live-heading-align-5, start)' },
  '.cm-md-heading-line-6': { fontWeight: 'var(--live-heading-weight-6, 700)', opacity: '0.6', textAlign: 'var(--live-heading-align-6, start)' },
  // 光标进入标题行时显示 `#` 源码，此时回到左对齐：居中会让源码和正文一起漂移，
  // 编辑手感差。光标移走后标题重新按主题对齐。
  '.cm-md-caret-line.cm-md-heading-line-1': { textAlign: 'start' },
  '.cm-md-caret-line.cm-md-heading-line-2': { textAlign: 'start' },
  '.cm-md-caret-line.cm-md-heading-line-3': { textAlign: 'start' },
  '.cm-md-caret-line.cm-md-heading-line-4': { textAlign: 'start' },
  '.cm-md-caret-line.cm-md-heading-line-5': { textAlign: 'start' },
  '.cm-md-caret-line.cm-md-heading-line-6': { textAlign: 'start' },
  // 标题字体与预览对齐：走 --font-heading（主题设了就用主题的，没设回退到内容字体）。
  // 实时模式的定位是"可编辑的预览"，标题字体不能只继承正文字体。
  '.cm-md-h1': { color: 'var(--code-heading)', fontFamily: 'var(--font-heading)' },
  '.cm-md-h2': { color: 'var(--code-heading)', fontFamily: 'var(--font-heading)' },
  '.cm-md-h3': { color: 'var(--code-heading)', fontFamily: 'var(--font-heading)' },
  '.cm-md-h4': { color: 'var(--code-heading)', fontFamily: 'var(--font-heading)' },
  '.cm-md-h5': { color: 'var(--code-heading)', fontFamily: 'var(--font-heading)' },
  '.cm-md-h6': { color: 'var(--code-heading)', fontFamily: 'var(--font-heading)' },
  '.cm-md-strong': { fontWeight: 'var(--live-strong-weight, 700)', color: 'var(--code-strong)' },
  '.cm-md-em': { fontStyle: 'italic', color: 'var(--code-emphasis)' },
  '.cm-md-strike': { textDecoration: 'line-through', color: 'var(--code-emphasis)' },
  '.cm-md-code': {
    fontFamily: 'var(--font-mono)', color: 'var(--code-inline-fg)',
    backgroundColor: 'var(--code-inline-bg)',
    padding: '0 0.2em', borderRadius: '3px',
  },
  '.cm-md-link': { color: 'var(--code-link)', textDecoration: 'underline', textUnderlineOffset: '2px' },
  // 引用背景 / 左边框 / 圆角由 quoteOverlayPlugin 的块级覆盖层绘制。
  // 覆盖层在文本下方（z-index），引用行只负责文字排版，不再画底色或竖条。
  // 文本内边距只在「引用前缀已隐藏」时由 .cm-md-quote-line-pad-N 提供；
  // 光标行保留 `> ` 源码，由源码本身缩进，不再叠加 padding。
  '.cm-md-quote-line': {
    position: 'relative',
    zIndex: '1',
    color: 'var(--live-quote-fg, var(--code-quote-fg))',
    fontStyle: 'var(--live-quote-font-style, italic)',
    fontWeight: 'var(--live-quote-weight, 400)',
    textAlign: 'var(--live-quote-align, start)',
  },
  // 提示块文字颜色：按类型取主题 .md-alert-* 的计算颜色
  '.cm-md-quote-line.cm-md-alert-note': { color: 'var(--live-alert-note-fg, var(--live-quote-fg))' },
  '.cm-md-quote-line.cm-md-alert-tip': { color: 'var(--live-alert-tip-fg, var(--live-quote-fg))' },
  '.cm-md-quote-line.cm-md-alert-important': { color: 'var(--live-alert-important-fg, var(--live-quote-fg))' },
  '.cm-md-quote-line.cm-md-alert-warning': { color: 'var(--live-alert-warning-fg, var(--live-quote-fg))' },
  '.cm-md-quote-line.cm-md-alert-caution': { color: 'var(--live-alert-caution-fg, var(--live-quote-fg))' },
  // 引用块上下 padding：第 1 层用主题 blockquote，嵌套层按 NoteMark 的
  // 递减值（0.375rem / 0.25rem）。同一行是多级引用的首/末行时，各层变量
  // 相加（不是同一份 padding 乘层数）。双写类名压过 .cm-line 的 padding。
  '.cm-md-quote-first-1': { '--quote-pad-top-1': 'var(--live-quote-pad-top-1, 0px)' },
  '.cm-md-quote-first-2': { '--quote-pad-top-2': 'var(--live-quote-pad-top-2, 0px)' },
  '.cm-md-quote-first-3': { '--quote-pad-top-3': 'var(--live-quote-pad-top-3, 0px)' },
  '.cm-md-quote-first-4': { '--quote-pad-top-4': 'var(--live-quote-pad-top-4, 0px)' },
  '.cm-md-quote-first.cm-md-quote-first': {
    paddingTop: 'calc(var(--quote-pad-top-1, 0px) + var(--quote-pad-top-2, 0px) + var(--quote-pad-top-3, 0px) + var(--quote-pad-top-4, 0px))',
  },
  '.cm-md-quote-last-1': { '--quote-pad-bottom-1': 'var(--live-quote-pad-bottom-1, 0px)' },
  '.cm-md-quote-last-2': { '--quote-pad-bottom-2': 'var(--live-quote-pad-bottom-2, 0px)' },
  '.cm-md-quote-last-3': { '--quote-pad-bottom-3': 'var(--live-quote-pad-bottom-3, 0px)' },
  '.cm-md-quote-last-4': { '--quote-pad-bottom-4': 'var(--live-quote-pad-bottom-4, 0px)' },
  '.cm-md-quote-last.cm-md-quote-last': {
    paddingBottom: 'calc(var(--quote-pad-bottom-1, 0px) + var(--quote-pad-bottom-2, 0px) + var(--quote-pad-bottom-3, 0px) + var(--quote-pad-bottom-4, 0px))',
  },
  // 嵌套引用的引入间距（NoteMark: blockquote > * + blockquote { margin-block-start: .5em }）。
  // 用透明 border-top：它在 padding box 外，覆盖层计算 top 时会减掉边框，
  // 所以这段间距显示为外层引用的底色，而不是内层背景。
  '.cm-md-quote-intro-gap.cm-md-quote-intro-gap': {
    borderTop: 'var(--live-quote-intro-gap, 0.5em) solid transparent',
  },
  // 引用里的标题保留标题自己的字重，但**对齐跟随引用正文**：主题的 h1 居中
  // 规则只用于普通标题，引用里如果也居中会让标题离竖条忽远忽近。标题与正文
  // 共用同一条左边线（以及同一套引用缩进）。
  '.cm-md-quote-line.cm-md-heading-line-1': {
    fontWeight: 'var(--live-heading-weight-1, 700)',
    fontStyle: 'var(--live-quote-heading-font-style-1, normal)',
  },
  '.cm-md-quote-line.cm-md-heading-line-2': {
    fontWeight: 'var(--live-heading-weight-2, 700)',
    fontStyle: 'var(--live-quote-heading-font-style-2, normal)',
  },
  '.cm-md-quote-line.cm-md-heading-line-3': {
    fontWeight: 'var(--live-heading-weight-3, 700)',
    fontStyle: 'var(--live-quote-heading-font-style-3, normal)',
  },
  '.cm-md-quote-line.cm-md-heading-line-4': {
    fontWeight: 'var(--live-heading-weight-4, 700)',
    fontStyle: 'var(--live-quote-heading-font-style-4, normal)',
  },
  '.cm-md-quote-line.cm-md-heading-line-5': {
    fontWeight: 'var(--live-heading-weight-5, 700)',
    fontStyle: 'var(--live-quote-heading-font-style-5, normal)',
  },
  '.cm-md-quote-line.cm-md-heading-line-6': {
    fontWeight: 'var(--live-heading-weight-6, 700)',
    fontStyle: 'var(--live-quote-heading-font-style-6, normal)',
  },
  '.cm-md-quote-overlay-layer': {
    position: 'absolute', left: '0', top: '0', width: '0', height: '0',
    pointerEvents: 'none', zIndex: '0',
  },
  '.cm-md-quote-overlay': {
    position: 'absolute', boxSizing: 'border-box',
    borderLeft: 'var(--live-quote-bar-w, 3px) solid var(--live-quote-bar, var(--code-quote-bar))',
    backgroundColor: 'var(--live-quote-bg, var(--code-quote-bg))',
    borderTopLeftRadius: 'var(--live-quote-radius-tl, 0px)',
    borderTopRightRadius: 'var(--live-quote-radius-tr, 0px)',
    borderBottomLeftRadius: 'var(--live-quote-radius-bl, 0px)',
    borderBottomRightRadius: 'var(--live-quote-radius-br, 0px)',
  },
  // 提示块覆盖层：按类型使用主题 .md-alert-* 的背景/左边框色
  '.cm-md-quote-overlay[data-alert="note"]': {
    backgroundColor: 'var(--live-alert-note-bg, var(--live-quote-bg))',
    borderLeftColor: 'var(--live-alert-note-bar, var(--live-quote-bar))',
  },
  '.cm-md-quote-overlay[data-alert="tip"]': {
    backgroundColor: 'var(--live-alert-tip-bg, var(--live-quote-bg))',
    borderLeftColor: 'var(--live-alert-tip-bar, var(--live-quote-bar))',
  },
  '.cm-md-quote-overlay[data-alert="important"]': {
    backgroundColor: 'var(--live-alert-important-bg, var(--live-quote-bg))',
    borderLeftColor: 'var(--live-alert-important-bar, var(--live-quote-bar))',
  },
  '.cm-md-quote-overlay[data-alert="warning"]': {
    backgroundColor: 'var(--live-alert-warning-bg, var(--live-quote-bg))',
    borderLeftColor: 'var(--live-alert-warning-bar, var(--live-quote-bar))',
  },
  '.cm-md-quote-overlay[data-alert="caution"]': {
    backgroundColor: 'var(--live-alert-caution-bg, var(--live-quote-bg))',
    borderLeftColor: 'var(--live-alert-caution-bar, var(--live-quote-bar))',
  },
  // 双写类名提升特异性：CodeMirror 的 `.cm-line` padding 规则会吃掉单类声明。
  // 左/右缩进由主题 blockquote 的 computed 几何算出来（--live-quote-pad/right-N）；
  // `--quote-pad` 供列表悬挂缩进拼接（引用里的列表正文要再加上引用缩进）。
  '.cm-md-quote-line.cm-md-quote-line-pad-1': {
    paddingLeft: 'var(--live-quote-pad-1, 15px)', paddingRight: 'var(--live-quote-right-1, 0px)',
    '--quote-pad': 'var(--live-quote-pad-1, 15px)',
  },
  '.cm-md-quote-line.cm-md-quote-line-pad-2': {
    paddingLeft: 'var(--live-quote-pad-2, 33px)', paddingRight: 'var(--live-quote-right-2, 0px)',
    '--quote-pad': 'var(--live-quote-pad-2, 33px)',
  },
  '.cm-md-quote-line.cm-md-quote-line-pad-3': {
    paddingLeft: 'var(--live-quote-pad-3, 51px)', paddingRight: 'var(--live-quote-right-3, 0px)',
    '--quote-pad': 'var(--live-quote-pad-3, 51px)',
  },
  '.cm-md-quote-line.cm-md-quote-line-pad-4': {
    paddingLeft: 'var(--live-quote-pad-4, 69px)', paddingRight: 'var(--live-quote-right-4, 0px)',
    '--quote-pad': 'var(--live-quote-pad-4, 69px)',
  },
  // 提示块标题：与预览一致，图标由 CSS mask 绘制，标题文字由 widget 写入
  '.cm-md-alert-title': {
    display: 'inline-flex', alignItems: 'center', gap: '0.4em', maxWidth: '100%',
    fontStyle: 'normal', fontWeight: '600', fontSize: '0.92em', lineHeight: '1.4',
    // align-items 只保证图标在标题盒内居中；标题盒本身默认按基线对齐，
    // 在整行里会偏上约 2px。middle 让盒子相对行居中，-0.07em 再抵消
    // 字体上升部/下降部不对称造成的偏差（用 em 而不是 px，字号变化时同步缩放）。
    verticalAlign: 'middle',
    position: 'relative',
    top: '-0.07em',
    color: 'var(--alert-accent)',
  },
  '.cm-md-alert-title::before': {
    content: '""', flex: '0 0 auto', width: '1em', height: '1em',
    backgroundColor: 'currentColor',
    WebkitMask: 'var(--alert-icon) no-repeat center / contain',
    mask: 'var(--alert-icon) no-repeat center / contain',
  },
  '.cm-md-hr-line': {
    // 用背景画线而不是 border：线不参与盒尺寸 ⇒ 光标进出该行时行高不变（45px → 44px
    // 的高度抖动会让 CodeMirror 重新测量整篇），点击也不会因为 1px 边框而偏。
    backgroundImage: 'linear-gradient(to bottom, var(--code-comment) 0, var(--code-comment) 1px, transparent 1px)',
    backgroundRepeat: 'no-repeat',
    backgroundPosition: '0 50%',
    backgroundSize: '100% 1px',
    minHeight: '1px',
    backgroundColor: 'transparent',
  },
  '.cm-md-fenced-line': {
    backgroundColor: 'var(--code-block-bg)',
    fontFamily: 'var(--font-mono)',
  },
  // 当前行落在代码块源码里：默认的 .cm-activeLine 会用页面的
  // --code-active-line 直接**替换**行底色，深色代码块上就变成一条浅色亮带。
  // 这里保留代码块底色，只叠一层与代码块明暗匹配的高亮（--code-block-active-line）。
  '.cm-line.cm-md-fenced-line.cm-activeLine': {
    backgroundColor: 'var(--code-block-bg)',
    backgroundImage: 'linear-gradient(var(--code-block-active-line), var(--code-block-active-line))',
  },
  // 点开编辑后露出的源码：补上与渲染态一致的内边距（见 cm-live-edit-pad.ts）。
  // 双写 `.cm-line` 压过编辑主题的 `.cm-line` padding；引用里的源码要在
  // 引用缩进之上再让出 1em，所以按深度补 calc()。
  '.cm-line.cm-md-block-edit': {
    paddingLeft: '1em',
    paddingRight: '1em',
  },
  '.cm-line.cm-md-block-edit.cm-md-quote-line-pad-1': { paddingLeft: 'calc(var(--live-quote-pad-1, 15px) + 1em)' },
  '.cm-line.cm-md-block-edit.cm-md-quote-line-pad-2': { paddingLeft: 'calc(var(--live-quote-pad-2, 33px) + 1em)' },
  '.cm-line.cm-md-block-edit.cm-md-quote-line-pad-3': { paddingLeft: 'calc(var(--live-quote-pad-3, 51px) + 1em)' },
  '.cm-line.cm-md-block-edit.cm-md-quote-line-pad-4': { paddingLeft: 'calc(var(--live-quote-pad-4, 69px) + 1em)' },
  '.cm-line.cm-md-block-edit-first': { paddingTop: '0.8em' },
  '.cm-line.cm-md-block-edit-last': { paddingBottom: '0.8em' },
  // ====== 统一块间距 / 空行折叠（见 buildDecorations 里的注释） ======
  // 两个顶层块之间只有一份段距：.cm-md-block-gap（上一块底部）或
  // .cm-md-block-gap-top（下一块顶部），长度统一走 --live-block-gap。
  // 用 border 而不是 padding：活动行 / 引用 / 代码块的背景默认只画到
  // padding-box，不会把这段段距也涂上底色（否则看起来仍像一行空行）。
  // ⚠️ 高度不能加过渡：CSS 过渡期间 CodeMirror 读到中间行高并写进高度图，
  // 会导致点击落点整体漂移。选择器带 .cm-line 前缀以压过编辑主题的 .cm-line padding。
  '.cm-line.cm-md-blank-line': {
    height: '0',
    minHeight: '0',
    maxHeight: '0',
    padding: '0',
    overflow: 'hidden',
  },
  '.cm-line.cm-md-block-gap': {
    borderBottom: `${LIVE_BLOCK_GAP} solid transparent`,
    backgroundClip: 'padding-box',
  },
  '.cm-line.cm-md-block-gap-top': {
    borderTop: `${LIVE_BLOCK_GAP} solid transparent`,
    backgroundClip: 'padding-box',
  },
  // 嵌套列表层级留白：半份块间距，区分层级但不至于比段落还松。
  '.cm-line.cm-md-list-nested-gap-top': {
    borderTop: `calc(${LIVE_BLOCK_GAP} * 0.5) solid transparent`,
    backgroundClip: 'padding-box',
  },
  '.cm-line.cm-md-list-nested-gap': {
    borderBottom: `calc(${LIVE_BLOCK_GAP} * 0.5) solid transparent`,
    backgroundClip: 'padding-box',
  },
  // 两侧都是块级 widget 时（没有可见的上一行/下一行可贴），
  // 段距落在中间的空行上，并给这一行保留一份真实高度。
  '.cm-line.cm-md-blank-line.cm-md-block-gap-line': {
    height: LIVE_BLOCK_GAP,
    minHeight: LIVE_BLOCK_GAP,
    maxHeight: LIVE_BLOCK_GAP,
    padding: '0',
    lineHeight: '0',
    overflow: 'hidden',
  },
  // 只含 `>` 的引用空行：非编辑状态折叠。引用底色/竖条由引用行类提供，
  // 高度 0 时不可见；两段之间的那一行保留一份段距。
  '.cm-line.cm-md-quote-blank-line': {
    height: '0',
    minHeight: '0',
    maxHeight: '0',
    padding: '0',
    lineHeight: '0',
    overflow: 'hidden',
  },
  '.cm-line.cm-md-quote-blank-gap': {
    height: LIVE_BLOCK_GAP,
    minHeight: LIVE_BLOCK_GAP,
    maxHeight: LIVE_BLOCK_GAP,
  },
  // 无序列表：`- ` 在非光标行被替换成行内圆点。
  // ⚠️ text-indent 会继承进 inline-block：悬挂缩进的负缩进必须在这里归零，
  // 否则圆点会在槽内再左移一次（视觉上跑到行首左边）。
  '.cm-md-bullet-widget': {
    display: 'inline-block',
    width: '1.2em',
    color: 'var(--editor-text)',
    textIndent: '0',
  },
  // 列表层级缩进：宽度由 widget 按层级写成 level * 2em
  '.cm-md-list-indent': {
    display: 'inline-block',
    textIndent: '0',
  },
  // 有序列表编号槽：与圆点 / 勾选框同宽（1.2em），编号右对齐 ——
  // `1.` 与 `10.` 切换时正文起点不变。超宽的长编号向左溢出（缩进内还有余量）。
  '.cm-md-ordered-widget': {
    display: 'inline-block',
    width: '1.2em',
    textAlign: 'right',
    whiteSpace: 'pre',
    fontVariantNumeric: 'tabular-nums',
    textIndent: '0',
  },
  // 任务勾选框的固定标记槽：与圆点 / 编号同宽
  '.cm-md-task-slot': {
    display: 'inline-flex',
    alignItems: 'center',
    width: '1.2em',
    verticalAlign: 'middle',
    textIndent: '0',
  },
  // 列表标记行的悬挂缩进：首行从行首排（圆点 / 编号由 widget 定位），
  // 自动换行后的视觉行挂到正文起点 --list-indent（引用里再加上 --quote-pad）。
  // 双写类名压过编辑主题的 `.cm-line` padding 与引用缩进类。
  '.cm-line.cm-md-list-hang.cm-md-list-hang': {
    paddingLeft: 'calc(var(--quote-pad, 0px) + var(--list-indent, 0em))',
    textIndent: 'calc(-1 * var(--list-indent, 0em))',
  },
  // 列表项正文行（续行 / 松散子段落）：整行缩进到正文起点。
  '.cm-line.cm-md-list-body.cm-md-list-body': {
    paddingLeft: 'calc(var(--quote-pad, 0px) + var(--list-indent, 0em))',
  },
  // 同级列表项之间的行距（0.4em；只贴在「上一行也是同级列表内容」的行上，
  // 续行、列表首项、嵌套列表边界不会重复加）。
  '.cm-line.cm-md-list-item-gap.cm-md-list-item-gap': {
    paddingTop: '0.4em',
  },
  // 任务列表：隐藏标记，由 widget 插入真实 checkbox
  '.cm-md-task-item': { paddingLeft: '0' },
  '.cm-md-task-item-checked': { paddingLeft: '0' },
  // 脚注：上标引用 [n] 与定义条目 —— 样式与预览全面对齐（链接色、小字号、无下划线）
  '.cm-md-footnote-ref': { verticalAlign: 'super', fontSize: '0.8em', fontWeight: '600', color: 'var(--code-link)', textDecoration: 'none', margin: '0 1px', cursor: 'pointer' },
  // 双写类名压过编辑主题的 `.cm-line { padding / line-height }`：
  // 否则 padding-left 失效，绝对定位的「1.」会直接压在正文第一个字上。
  '.cm-md-footnote-def.cm-md-footnote-def': { fontSize: '0.85em', lineHeight: '1.55', opacity: '0.9', paddingLeft: '1.8em', position: 'relative' },
  '.cm-md-footnote-def-mark': { position: 'absolute', left: '0.4em', color: 'var(--code-link)', fontWeight: '600' },
  // 首个定义行上方的分隔线（对齐预览 footnotes-sep）。
  // 用 padding-top 而非 margin-top：margin 在行盒之外、不属于任何行，
  // 点进间隙时 CM 的 posAtCoords 只能就近吸附 ⇒ 光标定位漂移；padding 属于行盒，点击必命中本行。
  '.cm-md-footnote-sep.cm-md-footnote-sep': { borderTop: '1px solid var(--code-comment)', paddingTop: '0.8em' },
  // 脚注续行：lezer 把它当缩进代码块，token 样式是 monospace + 底色。
  // 这里把「代码外观」还原成正文（续行的可视内容由块级 widget 负责渲染）。
  '.cm-md-fn-body, .cm-md-fn-body span': {
    fontFamily: 'inherit',
    backgroundColor: 'transparent',
    padding: '0',
    borderRadius: '0',
    color: 'var(--editor-text)',
  },
  // 行内 HTML 配对标签的语义渲染（标签记号已隐藏）
  '.cm-md-html-sup': { verticalAlign: 'super', fontSize: '0.8em' },
  '.cm-md-html-sub': { verticalAlign: 'sub', fontSize: '0.8em' },
  '.cm-md-html-u, .cm-md-html-ins': { textDecoration: 'underline' },
  '.cm-md-html-s, .cm-md-html-del, .cm-md-html-strike': { textDecoration: 'line-through' },
  '.cm-md-html-b, .cm-md-html-strong': { fontWeight: 'var(--live-strong-weight, 700)' },
  '.cm-md-html-i, .cm-md-html-em': { fontStyle: 'italic' },
  '.cm-md-html-small': { fontSize: '0.85em' },
  '.cm-md-html-mark': { backgroundColor: 'color-mix(in srgb, #ffd54d 35%, transparent)' },
  '.cm-md-html-kbd': { fontFamily: 'var(--font-mono)', backgroundColor: 'var(--code-inline-bg)', padding: '0.1em 0.35em', borderRadius: '4px', fontSize: '0.85em' },
  '.cm-md-html-cite': { fontStyle: 'italic' },
  '.cm-md-html-abbr': { textDecoration: 'underline dotted', textUnderlineOffset: '3px', cursor: 'help' },
  '.cm-md-html-var': { fontStyle: 'italic', fontFamily: 'var(--font-mono)' },
  '.cm-md-html-mono': { fontFamily: 'var(--font-mono)', fontSize: '0.9em' },
  '.cm-md-html-big': { fontSize: '1.15em' },
  '.cm-md-html-span': {},
  // <center> 在 Markdown 引用里是行内 HTML；用整行宽度的居中盒复刻浏览器 <center>。
  '.cm-md-html-center': { display: 'inline-block', width: '100%', textAlign: 'center' },
  '.cm-md-html-q::before': { content: '"\\201C"' },
  '.cm-md-html-q::after': { content: '"\\201D"' },
  // 行内注释 / 演示指令折叠成的 chip
  '.cm-md-comment-chip': {
    fontFamily: 'var(--font-mono)',
    fontSize: '0.78em',
    color: 'var(--code-comment)',
    backgroundColor: 'var(--code-inline-bg)',
    padding: '0.05em 0.4em',
    borderRadius: '4px',
    opacity: '0.85',
    whiteSpace: 'nowrap',
    cursor: 'var(--cursor-text, text)',
  },
  // 行内图片：限制高度，避免撑破行高与 CodeMirror 的高度测量
  '.cm-md-inline-image': { display: 'inline-block', verticalAlign: 'middle', maxWidth: '100%' },
  '.cm-md-inline-image img': {
    maxWidth: '100%',
    maxHeight: '4em',
    height: 'auto',
    borderRadius: '4px',
    verticalAlign: 'middle',
  },
  '.cm-md-inline-image--broken': {
    color: 'var(--editor-accent)',
    fontSize: '0.85em',
    fontStyle: 'italic',
  },
  // 行内 iframe：和应用其它 iframe 一样按 16:9 显示，宽度取源码 width，
  // max-width 保证窄窗口不横向溢出。这里只放占位槽；iframe 本体在
  // .cm-md-iframe-layer 覆盖层里（见 iframeOverlay.ts）。
  '.cm-md-inline-iframe': {
    display: 'inline-block',
    verticalAlign: 'middle',
    maxWidth: '100%',
    margin: '0 0.15em',
  },
  // 高度由 widget 按声明尺寸写入（见 InlineIframeWidget），与窗口宽度无关；
  // 与 IframeHeightHint 的估计同源，避免滚动时高度图跳动。
  '.cm-md-iframe-slot--inline': {
    display: 'inline-block',
    width: '480px',
    maxWidth: '100%',
    border: '0',
    borderRadius: '6px',
    background: '#000',
    verticalAlign: 'middle',
  },
  // 标记过渡动画：默认隐藏（caret不在行上时）
  // ⚠️ 只允许**不影响布局**的过渡（opacity）。`max-width` 过渡会让标记宽度在
  // 180ms 内逐渐变宽：CodeMirror 会在动画中途读取行高/行宽，把中间状态写进
  // 高度图（标题行的 font-size/padding 过渡同理）⇒ 之后点击的坐标映射整体
  // 偏移，表现为「点行尾却落到前两个字」「要点好几次」。
  '.cm-md-hiding-span': {
    // 列表标记行用负 text-indent 做悬挂缩进，inline-block 会把 text-indent
    // 继承进自己的首行：展开标记（`**` / `[]()` 等）时内容被向左拽走，
    // 嵌套列表越深偏得越多（表现为标记叠在前面的文字上）。与圆点 / 编号 /
    // checkbox 槽一样，在标记槽内归零。
    textIndent: '0',
    opacity: '0',
    maxWidth: '0',
    overflow: 'hidden',
    display: 'inline-block',
    verticalAlign: 'bottom',
    whiteSpace: 'nowrap',
    transition: 'opacity 0.18s ease',
  },
  // caret在行上时：显示标记。`max-width: none` 而不是固定 5em ——
  // 链接 URL 等长标记以前会被裁掉一半，进入编辑态时看不全源码。
  '.cm-md-caret-line .cm-md-hiding-span': {
    opacity: '1',
    maxWidth: 'none',
    // 展开后不能再裁切：引用行是斜体，星号等字形会越过排版宽度（overhang），
    // overflow:hidden 会把末尾的 `*` 切掉一角。
    overflow: 'visible',
  },
  // ====== 四种动画方案（聚焦 blur / 闪光 flash / 辉光 glow / 涟漪 ripple） ======
  // keyframes 是唯一事实源，定义在 liveAnimKeyframes.ts；设置面板的动画预览（AnimationDemo）
  // 消费同一份数据，两处不会再漂移。改动画参数请改那边，不要在这里手写拷贝。
  ...liveAnimThemeEntries(),
  // 标题行过渡：**不再过渡 font-size / padding**。
  // 这两个属性会改变行高，而 CSS 过渡期间 CodeMirror 读到的行高是中间值，
  // 动画结束后也不会自动重新测量 ⇒ 高度图整篇偏移，点击落点错到别的行。
  // 标题的入场动画交给 liveAnimKeyframes（只动颜色/背景等不影响布局的属性）。
  '.cm-md-heading-line': {},
  // z-index 必须在正文之上（否则会被实时模式的块级 widget 背景盖住），
  // 但选区层是纯视觉覆盖层，必须把鼠标事件透传给正文：
  // 否则点击「已选中的文字」会命中 .cm-selectionBackground，CodeMirror 收不到 mousedown，
  // 选区就永远收不回去，光标也无法定位到点击处。
  '.cm-selectionLayer': { zIndex: '2 !important', pointerEvents: 'none' },
  '.cm-selectionBackground': { backgroundColor: 'var(--code-selection-bg) !important', pointerEvents: 'none' },
})

/** 空行是否属于代码块 / front matter（这些位置的空行是内容，不折叠也不弹光标） */
function isProtectedBlankLine(view: EditorView, pos: number): boolean {
  const fm = view.state.field(frontMatterField, false)
  if (fm && pos >= fm.from && pos <= fm.to) return true
  const tree = syntaxTree(view.state)
  let node: ReturnType<typeof tree.resolveInner> | null = tree.resolveInner(pos, 1)
  while (node) {
    if (node.name === 'FencedCode' || node.name === 'CodeBlock') return true
    node = node.parent
  }
  return false
}

function nearestNonBlankLine(view: EditorView, fromLine: number, dir: -1 | 1) {
  const doc = view.state.doc
  for (let ln = fromLine; ln >= 1 && ln <= doc.lines; ln += dir) {
    const line = doc.line(ln)
    if (line.text.trim() !== '') return line
  }
  return null
}

/**
 * 空行不是可编辑行：鼠标 / 方向键把光标落到空行上时，弹回最近的非空行。
 * 刚由输入产生的空行（docChanged）允许继续输入 —— 否则 Enter 无法新建段落。
 * 代码块 / front matter 里的空行是内容，不弹。
 */
const blankCaretGuard = ViewPlugin.fromClass(class {
  private scheduled = false
  update(u: ViewUpdate) {
    if (!u.selectionSet || u.docChanged || u.view.composing) return
    const sel = u.view.state.selection.main
    if (!sel.empty) return
    const line = u.view.state.doc.lineAt(sel.head)
    if (line.text.trim() !== '') return
    if (isProtectedBlankLine(u.view, line.from)) return
    const prev = nearestNonBlankLine(u.view, line.number - 1, -1)
    const next = nearestNonBlankLine(u.view, line.number + 1, 1)
    const target = next ? next.from : prev ? prev.to : null
    if (target == null || this.scheduled) return
    this.scheduled = true
    requestAnimationFrame(() => {
      this.scheduled = false
      if (!u.view.dom.isConnected) return
      const cur = u.view.state.selection.main
      if (!cur.empty || cur.head !== sel.head) return
      u.view.dispatch({ selection: { anchor: target } })
    })
  }
})

export function liveEditExtension() {
  return [
    syntaxHighlighting(liveEditHighlightStyle),
    liveRenderPlugin,
    liveFullRender,
    quoteOverlayPlugin,
    iframeOverlayPlugin,
    blankCaretGuard,
    liveEditTheme,
    liveBlocksBundle(),
    // 元信息属性面板：只在实时模式挂载（源码模式保持原样显示 YAML）
    propertiesPanel,
  ]
}
