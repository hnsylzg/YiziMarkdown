/**
 * diagramSizing.ts — 导出时统一图表尺寸（所有 Mermaid 类型共用）。
 *
 * Mermaid 的每种图（flowchart / sequence / class / state / er / gantt / pie /
 * mindmap / timeline / kanban / architecture / ishikawa / block / sankey …）
 * 都输出同一种根 SVG：
 *   <svg width="100%" viewBox="…" style="max-width: <自然宽度>px">
 * 自然宽度是 Mermaid 按图内容算出的像素宽度。导出容器里的通用规则
 * `svg { max-width:100% !important }`（HTML 导出的 .mermaid-pair、EPUB）
 * 会覆盖这条内联上限：小图被拉伸到页面宽度、高度同比暴涨（鱼骨图、
 * architecture 这类近方/高图最明显）。
 *
 * 把自然宽度固化成 width/height 属性后：容器够宽时保持自然尺寸，
 * 页宽不足时再由 max-width 等比缩小——即「只缩不放」。
 */

/** 自然宽度：Mermaid 写在根 SVG 的内联 max-width 上（px）。 */
export function mermaidNaturalWidth(svg: Element): number {
  const style = svg.getAttribute('style') || ''
  return Number(/max-width:\s*([\d.]+)px/.exec(style)?.[1]) || 0
}

/**
 * venn-beta 的标题画在 SVG 最顶部：y = font-size，dominant-baseline: middle，
 * 但字体行框会顶到 viewBox 上边缘之外（实测 bbox.y ≈ -0.5 × font-size）。
 * 浏览器里字形通常还看得见，严格的 EPUB 阅读器 / SVG 渲染器会按 viewBox
 * 裁切，标题上半截被切掉。导出时把 viewBox 上边扩出半个多字号的余量，
 * 内容整体下移，标题就完整落在视口内。
 */
export function padVennTitleViewBox(svg: Element): void {
  const title = svg.querySelector('.venn-title')
  if (!title) return
  const vb = (svg.getAttribute('viewBox') || '').split(/[\s,]+/).map(Number)
  if (vb.length !== 4 || !(vb[2] > 0) || !(vb[3] > 0)) return
  const fs = Number.parseFloat(title.getAttribute('font-size') || '') || 0
  if (!(fs > 0)) return
  const pad = Math.max(4, Math.ceil(fs * 0.6))
  // 只扩上边：min-y 下移 pad、高度加 pad，底边保持不变。
  svg.setAttribute('viewBox', `${vb[0]} ${vb[1] - pad} ${vb[2]} ${vb[3] + pad}`)
}

/** 单张 Mermaid SVG：width="100%" → 自然宽度，height 按 viewBox 比例。 */
export function normalizeMermaidSvgSize(svg: Element): void {
  padVennTitleViewBox(svg)
  const natural = mermaidNaturalWidth(svg)
  const vb = (svg.getAttribute('viewBox') || '').split(/[\s,]+/).map(Number)
  if (!(natural > 0) || vb.length !== 4 || !(vb[2] > 0) || !(vb[3] > 0)) return
  svg.setAttribute('width', String(Math.round(natural)))
  svg.setAttribute('height', String(Math.round((natural * vb[3]) / vb[2])))
}

/** 容器内所有 Mermaid 图（HTML / PDF / EPUB 导出前调用）。 */
export function normalizeMermaidSvgSizes(root: ParentNode): void {
  root.querySelectorAll('.mermaid svg').forEach(normalizeMermaidSvgSize)
}
