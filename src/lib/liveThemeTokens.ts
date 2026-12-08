/**
 * liveThemeTokens.ts — 把当前主题的排版 token 同步给实时编辑栏。
 *
 * 实时栏的 Markdown `# 标题` 是 CodeMirror 行（`.cm-md-heading-line-N`），
 * 不是真正的 `<h1>…<h6>`；`**粗体**` 不是 `<strong>`，引用也不是 `<blockquote>`。
 * 所以外置主题里的 `.editor-content.theme-x h1 { text-align: center }`、
 * `strong { font-weight: 600 }`、`blockquote { border-left: … }` 只作用于预览。
 *
 * 这里用当前主题类挂一组隐藏探针（同时带 prose 类，和预览的排版上下文一致），
 * 读 computed 样式，写到 :root 的 `--live-*` 变量，实时栏消费这些变量。
 */

export function syncLiveThemeTokens(themeName: string): void {
  if (typeof document === 'undefined' || !document.body) return
  const host = document.createElement('div')
  // 和预览容器同构：prose / prose-lg / max-w-none 都会影响 blockquote 的默认
  // padding、font-style 等 computed 值，少一个类读到的就不是用户实际看到的样式。
  host.className = `editor-content prose prose-lg max-w-none theme-${themeName}`
  host.style.cssText = [
    'position:fixed',
    'left:-10000px',
    'top:0',
    'width:400px',
    'visibility:hidden',
    'pointer-events:none',
  ].join(';')
  for (let level = 1; level <= 6; level++) {
    const h = document.createElement(`h${level}`)
    h.textContent = 'x'
    host.appendChild(h)
  }
  const p = document.createElement('p')
  const strong = document.createElement('strong')
  strong.textContent = 'x'
  p.appendChild(strong)
  host.appendChild(p)
  const bq = document.createElement('blockquote')
  const bqP = document.createElement('p')
  bqP.textContent = 'x'
  bq.appendChild(bqP)
  host.appendChild(bq)
  document.body.appendChild(host)
  try {
    const root = document.documentElement.style
    for (let level = 1; level <= 6; level++) {
      const el = host.querySelector(`h${level}`)
      const cs = el ? getComputedStyle(el) : null
      root.setProperty(`--live-heading-align-${level}`, cs?.textAlign || 'start')
      root.setProperty(`--live-heading-weight-${level}`, cs?.fontWeight || '700')
    }
    const cs = getComputedStyle(strong)
    root.setProperty('--live-strong-weight', cs.fontWeight || '700')

    // 引用：把主题 blockquote 的“盒子几何”折算成实时引用的变量。
    // 预览的每一层引用贡献 (margin-left + border-left + padding-left) 的缩进，
    // 左侧竖条画在该层 margin 之后；右侧只影响换行宽度。
    const bqCs = getComputedStyle(bq)
    const px = (v: string) => {
      const n = Number.parseFloat(v)
      return Number.isFinite(n) ? n : 0
    }
    const borderL = bqCs.borderLeftStyle === 'none' || bqCs.borderLeftStyle === 'hidden'
      ? 0 : px(bqCs.borderLeftWidth)
    const borderR = bqCs.borderRightStyle === 'none' || bqCs.borderRightStyle === 'hidden'
      ? 0 : px(bqCs.borderRightWidth)
    const marginL = px(bqCs.marginLeft)
    const marginR = px(bqCs.marginRight)
    const leftUnit = marginL + borderL + px(bqCs.paddingLeft)
    const rightUnit = marginR + borderR + px(bqCs.paddingRight)
    root.setProperty('--live-quote-left-unit', `${leftUnit}px`)
    root.setProperty('--live-quote-bar-offset', `${marginL}px`)
    root.setProperty('--live-quote-bar-w', `${borderL}px`)
    root.setProperty('--live-quote-bar', borderL > 0 ? bqCs.borderLeftColor : 'transparent')
    root.setProperty('--live-quote-fg', bqCs.color)
    root.setProperty('--live-quote-bg', bqCs.backgroundColor)
    root.setProperty('--live-quote-font-style', bqCs.fontStyle)
    root.setProperty('--live-quote-weight', bqCs.fontWeight)
    root.setProperty('--live-quote-align', bqCs.textAlign)
    for (let depth = 1; depth <= 4; depth++) {
      root.setProperty(`--live-quote-pad-${depth}`, `${leftUnit * depth}px`)
      root.setProperty(`--live-quote-right-${depth}`, `${rightUnit * depth}px`)
    }
  } finally {
    host.remove()
  }
}
