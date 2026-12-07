/**
 * iframeOverlay.ts — 文档内嵌 iframe 的常驻覆盖层。
 *
 * CodeMirror 回收视口外的 widget 时会销毁其 DOM。iframe 一旦离开文档
 * （移出再插回，甚至只是换一个父节点）就会被销毁并重新加载 —— 用户看到
 * 「视频停了，滚回去又自动播放」。所以 iframe 元素必须**永远不离开文档**：
 *
 *   · widget 里只渲染一个与 iframe 同尺寸的占位槽（slot）；
 *   · iframe 本体挂在覆盖层里（滚动容器的绝对定位子元素，随内容滚动）；
 *   · widget 被回收时 iframe 只是隐藏，滚回来时复用同一个元素，不重新加载；
 *   · 文档改动时把记录的位置跟着 ChangeSet 一起映射，编辑上方文字不会
 *     让播放器重新加载。
 *
 * 覆盖层坐标 = 槽的视口坐标 − 滚动容器原点 + 滚动偏移（纯函数，已测试）。
 */
import { ViewPlugin, type EditorView, type ViewUpdate } from '@codemirror/view'
import type { ChangeSet } from '@codemirror/state'
import { isEmbeddableIframeSrc, normalizeEmbedIframeSrc } from './liveSyntax.ts'

export const IFRAME_SLOT_CLASS = 'cm-md-iframe-slot'
export const IFRAME_LAYER_CLASS = 'cm-md-iframe-layer'
export const IFRAME_OVERLAY_CLASS = 'cm-md-iframe-overlay'

export interface RectLike {
  left: number
  top: number
  width: number
  height: number
}

/** 槽的视口矩形 → 覆盖层坐标（覆盖层随滚动容器一起滚动）。 */
export function slotToLayerRect(
  slot: RectLike,
  scroller: RectLike,
  scrollTop: number,
  scrollLeft = 0,
): RectLike {
  return {
    left: slot.left - scroller.left + scrollLeft,
    top: slot.top - scroller.top + scrollTop,
    width: slot.width,
    height: slot.height,
  }
}

/** 覆盖层条目的稳定标识：同 src 的不同位置 / 序号是各自独立的播放器。 */
export function iframeOverlayKey(kind: string, pos: number, index: number, src: string): string {
  return `${kind}:${pos}:${index}:${src}`
}

export interface IframeSlotOptions {
  kind: 'inline' | 'block'
  src: string
  pos: number
  index?: number
  /** 源码里的 width 属性（仅行内 iframe 使用） */
  width?: string
  /** 显示高度（声明 height，或按声明宽度 16:9 推出） */
  height?: number
}

/** 创建 widget 内的占位槽；iframe 本体由覆盖层渲染。 */
export function createIframeSlot(opts: IframeSlotOptions): HTMLSpanElement {
  const slot = document.createElement('span')
  slot.className = `${IFRAME_SLOT_CLASS} cm-md-iframe-slot--${opts.kind}`
  slot.dataset.iframeKind = opts.kind
  slot.dataset.iframeSrc = opts.src
  slot.dataset.iframePos = String(opts.pos)
  slot.dataset.iframeIndex = String(opts.index ?? 0)
  if (opts.width && /^\d+$/.test(opts.width)) {
    slot.style.width = `${opts.width}px`
  }
  if (opts.height && opts.height > 0) {
    slot.style.height = `${opts.height}px`
  }
  return slot
}

interface OverlayEntry {
  iframe: HTMLIFrameElement
  kind: 'inline' | 'block'
  pos: number
  index: number
  src: string
}

export class IframeOverlay {
  readonly view: EditorView
  private readonly layer: HTMLDivElement
  private entries = new Map<string, OverlayEntry>()

  constructor(view: EditorView) {
    this.view = view
    this.layer = document.createElement('div')
    this.layer.className = IFRAME_LAYER_CLASS
    view.scrollDOM.appendChild(this.layer)
  }

  /** 文档改动：条目位置跟着文本一起移动，避免编辑上方文字导致播放器重载。 */
  mapPositions(changes: ChangeSet): void {
    const next = new Map<string, OverlayEntry>()
    for (const entry of this.entries.values()) {
      entry.pos = changes.mapPos(entry.pos, 1)
      const key = iframeOverlayKey(entry.kind, entry.pos, entry.index, entry.src)
      entry.iframe.dataset.iframeKey = key
      next.set(key, entry)
    }
    this.entries = next
  }

  /** 扫描当前渲染出的占位槽，同步覆盖层位置（与浏览器一致：打开即加载）。 */
  sync(): void {
    const view = this.view
    if (!view.dom.isConnected) return
    const scroller = view.scrollDOM
    const sRect = scroller.getBoundingClientRect()
    const scrollTop = scroller.scrollTop
    const scrollLeft = scroller.scrollLeft
    const seen = new Set<string>()

    for (const slot of view.contentDOM.querySelectorAll<HTMLElement>(`.${IFRAME_SLOT_CLASS}`)) {
      const src = slot.dataset.iframeSrc || ''
      if (!isEmbeddableIframeSrc(src)) continue
      const kind: 'inline' | 'block' = slot.dataset.iframeKind === 'block' ? 'block' : 'inline'
      const pos = Number(slot.dataset.iframePos || 0)
      const index = Number(slot.dataset.iframeIndex || 0)
      const key = iframeOverlayKey(kind, pos, index, src)
      seen.add(key)

      let entry = this.entries.get(key)
      if (!entry) {
        // 标准 iframe 语义：DOM 里存在就加载（是否播放由播放器/自动播放策略决定）。
        // 播放器只有这一个实例；滚到它面前时可以正常操作播放。
        const iframe = document.createElement('iframe')
        iframe.className = IFRAME_OVERLAY_CLASS
        iframe.dataset.iframeKey = key
        iframe.src = normalizeEmbedIframeSrc(src)
        iframe.referrerPolicy = 'no-referrer'
        iframe.allowFullscreen = true
        this.layer.appendChild(iframe)
        entry = { iframe, kind, pos, index, src }
        this.entries.set(key, entry)
      }

      const r = slotToLayerRect(slot.getBoundingClientRect(), sRect, scrollTop, scrollLeft)
      const st = entry.iframe.style
      st.display = 'block'
      st.left = `${Math.round(r.left)}px`
      st.top = `${Math.round(r.top)}px`
      st.width = `${Math.round(r.width)}px`
      st.height = `${Math.round(r.height)}px`
      st.visibility = 'visible'
      st.pointerEvents = 'auto'
    }

    // 占位槽暂时不存在（大文档退回虚拟化时 widget 被回收）：隐藏但保持挂载，
    // 滚回来直接复用，不重新加载。
    for (const [key, entry] of this.entries) {
      if (seen.has(key)) continue
      entry.iframe.style.visibility = 'hidden'
      entry.iframe.style.pointerEvents = 'none'
    }
  }

  /** 文档改动后清掉已经不存在的 iframe（被删除的播放器不能继续出声）。 */
  prune(): void {
    const doc = this.view.state.doc
    for (const [key, entry] of this.entries) {
      const from = Math.max(0, Math.min(entry.pos, doc.length))
      const text = doc.sliceString(from, Math.min(doc.length, from + (entry.kind === 'inline' ? 512 : 20000)))
      // 块内 iframe 的 src 在清洗时被规范成 https:；源码里可能是协议相对形式
      const bare = entry.src.replace(/^https:/i, '')
      if (text.includes(entry.src) || text.includes(bare)) continue
      entry.iframe.remove()
      this.entries.delete(key)
    }
  }

  destroy(): void {
    for (const entry of this.entries.values()) entry.iframe.remove()
    this.entries.clear()
    this.layer.remove()
  }
}

/**
 * 实时模式的 iframe 覆盖层插件：widget 回收不影响播放器。
 * 覆盖层是滚动容器的子元素，会随内容一起滚动 —— 纯滚动不需要同步，
 * 只有「文档 / 视口 / 尺寸」变化时才重新定位。
 */
export const iframeOverlayPlugin = ViewPlugin.fromClass(
  class {
    private readonly overlay: IframeOverlay
    private scheduled = 0
    constructor(view: EditorView) {
      this.overlay = new IframeOverlay(view)
      this.schedule()
    }
    update(u: ViewUpdate) {
      if (u.docChanged) this.overlay.mapPositions(u.changes)
      if (u.docChanged || u.viewportChanged || u.geometryChanged) this.schedule()
    }
    private schedule(): void {
      if (this.scheduled) return
      this.scheduled = requestAnimationFrame(() => {
        this.scheduled = 0
        this.overlay.sync()
        this.overlay.prune()
      })
    }
    destroy() {
      if (this.scheduled) cancelAnimationFrame(this.scheduled)
      this.overlay.destroy()
    }
  },
)