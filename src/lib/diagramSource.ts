/**
 * 图表（Mermaid / Markmap）源码的读取与保存。
 *
 * 为什么不能只靠 `data-source`：
 *   sanitizeUserHtml 走 DOMPurify，其 SAFE_FOR_XML 检查会丢掉**属性值里含
 *   `-->` 的属性** —— Mermaid 的 `A --> B` 几乎必然命中，所以预览 DOM 里
 *   `.mermaid` 元素的 data-source 会被清洗掉。
 *
 *   首次渲染还能用 textContent 兜底（此时里面就是源码），但渲染完成后
 *   innerHTML 换成了 SVG，textContent 变成 SVG 里的 <style>/文本。此时
 *   再读 data-source || textContent 拿到的是 `#mmd-…{font-family:…}`，
 *   Mermaid 会报 “No diagram type detected…”，导出随之失败（真实 bug）。
 *
 * 约定：
 *   · 读取：data-source → textContent（覆盖首次渲染前的场景）；
 *   · 渲染器在清空/替换元素内容**之前**调用 rememberDiagramSource，把源码
 *     写回 data-source（DOM API 写入不受 SAFE_FOR_XML 影响），供主题切换、
 *     重新渲染与导出使用。
 */
export function readDiagramSource(el: Element): string {
  return el.getAttribute('data-source') || el.textContent || ''
}

/** 源码写回 data-source；已有值时不覆盖（未清洗路径的原始属性优先）。 */
export function rememberDiagramSource(el: Element, code: string): void {
  if (code && !el.hasAttribute('data-source')) el.setAttribute('data-source', code)
}
