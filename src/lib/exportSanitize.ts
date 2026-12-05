/**
 * exportSanitize.ts — 导出前剥掉可视化栏的编辑痕迹。
 *
 * 可视化栏把预览 DOM 变成 contentEditable，并注入代码块按钮/行号等交互 chrome。
 * HTML/PDF/插件导出读的是这份 DOM；导出前必须去掉这些只服务于编辑的属性和节点，
 * 否则成品里会出现不可编辑的按钮、行号和 contenteditable 属性。
 */

/** DOM 版：移除编辑 chrome，并剥掉编辑属性。 */
export function sanitizeExportedPreview(root: ParentNode): void {
  root.querySelectorAll(
    '.code-block-actions, .code-block-lang, .code-line-number, .fn-preview-popover, .visual-empty-placeholder, .visual-code-source',
  ).forEach((el) => el.remove())
  // 导出时若代码块正展开为源码编辑器，原渲染块被这个类隐藏；成品里必须恢复显示。
  root.querySelectorAll('.visual-code-source-hidden').forEach((el) => {
    el.classList.remove('visual-code-source-hidden')
  })
  root.querySelectorAll('[contenteditable], [spellcheck], [data-visual-surface], [data-visual-empty]')
    .forEach((el) => {
      el.removeAttribute('contenteditable')
      el.removeAttribute('spellcheck')
      el.removeAttribute('data-visual-surface')
      el.removeAttribute('data-visual-empty')
    })
}

/** 浏览器入口：克隆一段 HTML，清洗后返回。 */
export function sanitizeExportedPreviewHtml(html: string): string {
  const template = document.createElement('template')
  template.innerHTML = html
  sanitizeExportedPreview(template.content)
  // 只做 DOM 清洗。不要再用正则扫字符串：它会把代码示例/正文里的
  // "contenteditable"/"spellcheck" 单词和同前缀属性名一起吃掉。
  return template.innerHTML
}
