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
  // 提示块按类型取色：Typora/GitHub 的 alert 有自己的边框与背景色，
  // 不能只看普通 blockquote（否则实时栏所有提示块都是引用绿）。
  const ALERT_TYPES = ['note', 'tip', 'important', 'warning', 'caution'] as const
  const alertProbes = ALERT_TYPES.map((type) => {
    const alert = document.createElement('blockquote')
    alert.className = `md-alert md-alert-${type}`
    const ap = document.createElement('p')
    ap.textContent = 'x'
    alert.appendChild(ap)
    host.appendChild(alert)
    return { type, el: alert }
  })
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
    // 上下 padding：实时栏的引用没有真正的 <blockquote> 盒子，改由引用块
    // 首行/末行承担（cm-live-render 的 .cm-md-quote-first/last），覆盖层
    // 跟随行盒几何，所以背景/边框也会一起带上这段留白。
    const padTop = px(bqCs.paddingTop)
    const padBottom = px(bqCs.paddingBottom)
    // 嵌套引用：参考 NoteMark 的最新规则（base.css）——
    // 左右内边距与普通引用一致；只压缩上下 padding（第 2 层 0.375rem、
    // 第 3 层及更深 0.25rem），并清除上下 margin，避免纵向逐层累加。
    const rem = Number.parseFloat(getComputedStyle(document.documentElement).fontSize) || 16
    const NESTED_BLOCK = 0.375 * rem
    const DEEP_BLOCK = 0.25 * rem
    const padL = px(bqCs.paddingLeft)
    const padR = px(bqCs.paddingRight)
    root.setProperty('--live-quote-margin-right', `${marginR}px`)
    root.setProperty('--live-quote-bar-offset', `${marginL}px`)
    root.setProperty('--live-quote-bar-w', `${borderL}px`)
    root.setProperty('--live-quote-bar', borderL > 0 ? bqCs.borderLeftColor : 'transparent')
    root.setProperty('--live-quote-fg', bqCs.color)
    root.setProperty('--live-quote-bg', bqCs.backgroundColor)
    // 上下 padding：第 1 层用主题 blockquote，嵌套层用 NoteMark 的递减值
    root.setProperty('--live-quote-pad-top-1', `${padTop}px`)
    root.setProperty('--live-quote-pad-bottom-1', `${padBottom}px`)
    root.setProperty('--live-quote-pad-top-2', `${NESTED_BLOCK}px`)
    root.setProperty('--live-quote-pad-bottom-2', `${NESTED_BLOCK}px`)
    for (let depth = 3; depth <= 4; depth++) {
      root.setProperty(`--live-quote-pad-top-${depth}`, `${DEEP_BLOCK}px`)
      root.setProperty(`--live-quote-pad-bottom-${depth}`, `${DEEP_BLOCK}px`)
    }
    // 各类型提示块的背景 / 左边框 / 文字色
    for (const { type, el } of alertProbes) {
      const cs = getComputedStyle(el)
      const bg = cs.backgroundColor
      if (bg && bg !== 'rgba(0, 0, 0, 0)' && bg !== 'transparent') {
        root.setProperty(`--live-alert-${type}-bg`, bg)
      } else {
        root.removeProperty(`--live-alert-${type}-bg`)
      }
      if (cs.borderLeftWidth !== '0px') {
        root.setProperty(`--live-alert-${type}-bar`, cs.borderLeftColor)
      } else {
        root.removeProperty(`--live-alert-${type}-bar`)
      }
      root.setProperty(`--live-alert-${type}-fg`, cs.color)
    }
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
    // 水平内边距：每一层都用主题 blockquote 的 border + padding（与普通
    // 引用一致，不再递减）；逐层累加，得到每层正文的左边和右侧留白。
    let left = marginL + borderL + padL
    let right = marginR + borderR + padR
    for (let depth = 1; depth <= 4; depth++) {
      root.setProperty(`--live-quote-pad-${depth}`, `${left}px`)
      root.setProperty(`--live-quote-right-${depth}`, `${right}px`)
      left += borderL + padL
      right += borderR + padR
    }
  } finally {
    host.remove()
  }
}
