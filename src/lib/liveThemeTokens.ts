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
  // 引用内的标题会继承 blockquote 的 font-style / 颜色上下文，单独探针取样。
  // （例如 github 的 blockquote 是斜体、标题没有自己的 font-style，引用里就是斜体；
  //   forest 的 h1 显式 normal，引用里也应保持 normal。）
  for (let level = 1; level <= 6; level++) {
    const h = document.createElement(`h${level}`)
    h.textContent = 'x'
    bq.appendChild(h)
  }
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
    // 主题只定义单层 blockquote 的 padding/margin，没有「每级嵌套缩进」这个
    // token。实时栏统一用 18px 的逐级步长：首层和嵌套层都按同一个步长排，
    // 不再让主题 padding 在首层单算一次、之后逐级叠加。
    const LIVE_QUOTE_STEP_PX = Math.max(18, borderL + 6)
    // 首层文本至少要让开主题 margin / 竖条，避免文本压到竖条上。
    const leftUnit = Math.max(LIVE_QUOTE_STEP_PX, marginL + borderL)
    const rightUnit = marginR + borderR + px(bqCs.paddingRight)
    root.setProperty('--live-quote-step', `${LIVE_QUOTE_STEP_PX}px`)
    root.setProperty('--live-quote-right-unit', `${rightUnit}px`)
    root.setProperty('--live-quote-margin-right', `${marginR}px`)
    root.setProperty('--live-quote-bar-offset', `${marginL}px`)
    root.setProperty('--live-quote-bar-w', `${borderL}px`)
    root.setProperty('--live-quote-bar', borderL > 0 ? bqCs.borderLeftColor : 'transparent')
    root.setProperty('--live-quote-fg', bqCs.color)
    root.setProperty('--live-quote-bg', bqCs.backgroundColor)
    root.setProperty('--live-quote-font-style', bqCs.fontStyle)
    root.setProperty('--live-quote-weight', bqCs.fontWeight)
    root.setProperty('--live-quote-align', bqCs.textAlign)
    for (let level = 1; level <= 6; level++) {
      const el = bq.querySelector(`h${level}`)
      root.setProperty(`--live-quote-heading-font-style-${level}`,
        el ? getComputedStyle(el).fontStyle : 'normal')
    }
    // 覆盖层用真实块级盒绘制，四角直接用主题的计算值。
    root.setProperty('--live-quote-radius-tl', bqCs.borderTopLeftRadius)
    root.setProperty('--live-quote-radius-tr', bqCs.borderTopRightRadius)
    root.setProperty('--live-quote-radius-bl', bqCs.borderBottomLeftRadius)
    root.setProperty('--live-quote-radius-br', bqCs.borderBottomRightRadius)
    for (let depth = 1; depth <= 4; depth++) {
      // 首层已按统一步长算；之后每级再累加同一个步长。
      root.setProperty(`--live-quote-pad-${depth}`, `${leftUnit + (depth - 1) * LIVE_QUOTE_STEP_PX}px`)
      root.setProperty(`--live-quote-right-${depth}`, `${rightUnit * depth}px`)
    }
  } finally {
    host.remove()
  }
}
