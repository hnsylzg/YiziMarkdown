/**
 * exportFidelityCss.ts — HTML / PDF / EPUB 共用的「导出成品外观」规则。
 *
 * 导出读的是始终挂载的隐藏 PreviewPane（旧预览）的 DOM，而主题 CSS 里的
 * `.editor-content.theme-x pre { … }` 是旧预览的代码块外观：主题外框、玻璃
 * 阴影、pre + code 双层内边距……与可视化栏不是同一套。可视化栏的代码块走
 * `--code-*` 令牌（见 globals.css 的 .cm-live-block--code），所以这里把成品
 * 拉回同一套令牌：底色 --code-block-bg、圆角 --radius-md、无边框/阴影、
 * code 内边距 0.8em 1em；行内代码用 --code-inline-*。
 *
 * **字号跟随「设置 → 预览字号」**：正文（.editor-content）用的是设置值，
 * 这里把 pre / code 都锁到 1em —— 不引入主题自定义的代码字号，也不按
 * 可视化栏的 0.9 比例缩小；换主题、改字号时导出只跟随设置本身。
 *
 * **代码文字颜色不在这里强制**：有的主题（如 forest）亮色模式下代码块就是
 * 深青底 + 浅色字（`pre { color: … }`），统一写成 `var(--editor-text)` 会让
 * 深灰字压在深色底上、导出的 PDF 看不清。背景仍锁定 `--code-block-bg`，
 * 文字色留给主题的 `pre / pre code` 规则（缺失时由 hljs-theme 的
 * `.hljs { color: var(--editor-text) }` 兜底，浅底主题仍是深色字）。
 *
 * 规则必须放在主题 / 用户 CSS **之后**，且带 !important —— 主题选择器
 * （`.editor-content.theme-x pre`、`.dark …`）特异性高于普通类选择器，只有
 * 后置的 !important 才能保证所有预设主题与用户导入主题都一致。
 *
 * 作用域使用导出文档专用的 ID（`#yizi-export-doc`，见 buildExportDocumentHtml
 * 与 EPUB 的 xhtmlPage）：主题里针对预览的规则常带 !important（例如 GitHub
 * 主题照搬 `pre code { padding: 0 !important }`，把内边距放在 pre 上），
 * 但无论主题叠加多少个类，ID 选择器在同等 !important 下都按特异性胜出，
 * 导出 PDF / EPUB 才不会丢掉代码块的左内边距。
 */
/** 导出文档根节点的约定 ID：HTML 的 <body> 与 EPUB 章节的 <body> 都挂它。 */
export const EXPORT_DOC_ID = 'yizi-export-doc'

const SCOPE = `#${EXPORT_DOC_ID}`

export const EXPORT_CODE_CSS = [
  `${SCOPE} pre{background:var(--code-block-bg)!important;border:0!important;box-shadow:none!important;border-radius:var(--radius-md)!important;padding:2px 0!important;overflow:hidden!important;font-size:1em!important}`,
  `${SCOPE} pre code{display:block;font-family:var(--font-mono)!important;font-style:normal!important;background:transparent!important;border:0!important;box-shadow:none!important;border-radius:0!important;padding:0.8em 1em!important;font-size:1em!important;line-height:1.4!important;overflow-x:auto!important}`,
  `${SCOPE} :not(pre) > code{font-family:var(--font-mono)!important;background:var(--code-inline-bg)!important;color:var(--code-inline-fg)!important;border:0!important;box-shadow:none!important;border-radius:3px!important;padding:0 0.2em!important;font-size:1em!important}`,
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
