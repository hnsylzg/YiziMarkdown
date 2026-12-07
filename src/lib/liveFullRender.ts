/**
 * liveFullRender.ts — 实时模式整篇渲染（对齐官方预览的行为）。
 *
 * CodeMirror 默认只渲染视口附近的行，视口外的 widget 会被销毁：
 *   · 滚回来时 Mermaid / 代码高亮 / 图片等重新渲染（用户看到「重新加载」）；
 *   · 未渲染内容的高度靠估算，估算与实测差几百像素 → 滚动时 CM 反复锚定
 *     （用户看到「回弹」），测量循环超限后还会留下空白视口。
 * 官方 main 的视觉/预览模式用 PreviewPane 整篇渲染，所以没有这些问题。
 *
 * CM 的打印模式（ViewState.printing）正是「按整篇文档渲染」：打印时需要
 * 完整内容。这里在实时编辑器里常开它 —— 所有行、widget、iframe 从打开文档
 * 起就真实存在于 DOM 中，不再有懒加载 / 重载 / 高度估算。
 *
 * 文档过大时（超过 FULL_RENDER_MAX_LINES 行）自动退回虚拟化渲染，避免
 * 一次性渲染上万行导致卡顿；此时仍由既有缓存机制兜底。
 *
 * ⚠️ `viewState.printing` 是 CodeMirror 的内部字段（@codemirror/view 6.43），
 * 这里做了存在性检查；字段不存在时静默退回默认虚拟化，不影响功能。
 */
import { ensureSyntaxTree } from '@codemirror/language'
import { ViewPlugin, type EditorView, type ViewUpdate } from '@codemirror/view'

/** 超过这个行数退回虚拟化渲染（性能兜底）。 */
export const FULL_RENDER_MAX_LINES = 4000

export const liveFullRender = ViewPlugin.fromClass(
  class {
    private timer: ReturnType<typeof setTimeout> | null = null
    private raf = 0
    constructor(view: EditorView) {
      this.apply(view)
      // 启动后强制完成一轮收敛：首帧的 decoration 可能只按局部可见范围
      // 构建（文档刚装入时），需要一次同选区事务让插件按整篇范围重建。
      this.converge(view, 0)
    }
    update(u: ViewUpdate) {
      this.apply(u.view)
      // 文档变化后如果可见范围没有覆盖全篇，继续收敛（正常整篇渲染下
      // covered 为 true，不会做任何额外事务）。
      if (u.docChanged && !this.covered(u.view)) this.converge(u.view, 1)
    }
    private apply(view: EditorView): void {
      const viewState = (view as unknown as { viewState?: { printing?: boolean } }).viewState
      if (!viewState || typeof viewState.printing !== 'boolean') return
      const want = view.state.doc.lines <= FULL_RENDER_MAX_LINES
      if (viewState.printing === want) return
      viewState.printing = want
      view.requestMeasure()
    }
    /** 可见范围是否已覆盖整篇文档（装饰按它构建）。 */
    private covered(view: EditorView): boolean {
      const ranges = view.visibleRanges
      return ranges.length > 0 &&
        ranges[0].from === 0 &&
        ranges[ranges.length - 1].to === view.state.doc.length
    }
    /**
     * 收敛到「整篇可见 + 装饰按整篇构建」。
     *
     * 注意：不能用 view.viewport 判断 —— 打印模式下 viewport 会先变成整篇，
     * 但 visibleRanges 要等像素视口测量完成才扩开；而 decoration 是按
     * visibleRanges 构建的。启动时先重测，再派发一次同选区的事务
     * （等价于用户点一下，不改文档 / 光标），没覆盖就稍后重试。
     */
    private converge(view: EditorView, attempt: number): void {
      if (this.timer) { clearTimeout(this.timer); this.timer = null }
      if (this.raf) { cancelAnimationFrame(this.raf); this.raf = 0 }
      if (view.state.doc.lines > FULL_RENDER_MAX_LINES) return
      view.requestMeasure()
      this.raf = requestAnimationFrame(() => {
        this.raf = 0
        if (!view.dom.isConnected) return
        // 语法解析是按需分片的：首帧的 syntaxTree 可能只覆盖文档前一部分，
        // 装饰（标题/行内样式）会因此只出现在上半篇（表现为「点一下才渲染」）。
        // 这里强制同步解析整篇（带时间预算），随后的事务会让装饰按完整语法树重建。
        ensureSyntaxTree(view.state, view.state.doc.length, 120)
        const sel = view.state.selection.main
        view.dispatch({ selection: { anchor: sel.anchor, head: sel.head } })
        if (!this.covered(view) && attempt < 5) {
          this.timer = setTimeout(() => this.converge(view, attempt + 1), 150)
        }
      })
    }
    destroy() {
      if (this.timer) clearTimeout(this.timer)
      if (this.raf) cancelAnimationFrame(this.raf)
    }
  },
)
