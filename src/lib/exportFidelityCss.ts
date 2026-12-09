/**
 * exportFidelityCss.ts — HTML / PDF / EPUB 共用的「导出成品外观」规则。
 *
 * 导出读的是始终挂载的隐藏 PreviewPane（旧预览）的 DOM，而主题 CSS 里的
 * `.editor-content.theme-x pre { … }` 是旧预览的代码块外观：主题外框、玻璃
 * 阴影、pre + code 双层内边距……与可视化栏不是同一套。可视化栏的代码块走
 * `--code-*` 令牌（见 globals.css 的 .cm-live-block--code），所以这里把成品
 * 拉回同一套令牌：底色 --code-block-bg、圆角 --radius-md、无边框/阴影、
 * code 内边距 0.8em 1em、字号 0.9em；行内代码用 --code-inline-*。
 *
 * 规则必须放在主题 / 用户 CSS **之后**，且带 !important —— 主题选择器
 * （`.editor-content.theme-x pre`、`.dark …`）特异性高于这里，只有后置的
 * !important 才能保证所有预设主题与用户导入主题都一致。
 */
export const EXPORT_CODE_CSS = [
  '.editor-content pre{background:var(--code-block-bg)!important;border:0!important;box-shadow:none!important;border-radius:var(--radius-md)!important;padding:2px 0!important;overflow:hidden!important;font-size:1em!important}',
  '.editor-content pre code{display:block;font-family:var(--font-mono)!important;font-style:normal!important;background:transparent!important;border:0!important;box-shadow:none!important;border-radius:0!important;padding:0.8em 1em!important;font-size:0.9em!important;line-height:1.4!important;color:var(--editor-text)!important;overflow-x:auto!important}',
  '.editor-content :not(pre) > code{font-family:var(--font-mono)!important;background:var(--code-inline-bg)!important;color:var(--code-inline-fg)!important;border:0!important;box-shadow:none!important;border-radius:3px!important;padding:0 0.2em!important;font-size:1em!important}',
].join('')

/**
 * 导出 markmap：高度随内容自然增长，宽度跟随正文列等比缩放。
 * 全局的 `.markmap { height:360px }` 是预览占位盒的固定高度，导出时必须解开，
 * 否则高图会被裁在 360px 里；打印版没有 export-reader.css，规则要一起带上。
 */
export const EXPORT_MARKMAP_CSS = [
  '.editor-content .markmap{height:auto!important}',
  '.editor-content .markmap svg{max-width:100%!important;height:auto!important}',
].join('')
