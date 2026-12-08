/**
 * liveThemeTokens.ts — 把当前主题的排版 token 同步给实时编辑栏。
 *
 * 实时栏的 Markdown `# 标题` 是 CodeMirror 行（`.cm-md-heading-line-N`），
 * 不是真正的 `<h1>…<h6>`；`**粗体**` 也不是 `<strong>`。所以外置主题里的
 * `.editor-content.theme-x h1 { text-align: center }`、
 * `strong { font-weight: 600 }` 只作用于预览。
 *
 * 这里用当前主题类挂一组隐藏探针，读 computed 样式，写到 :root 的
 * `--live-heading-align-N` / `--live-heading-weight-N` / `--live-strong-weight`，
 * 实时标题行与粗体标记消费这些变量。
 */

export function syncLiveThemeTokens(themeName: string): void {
  if (typeof document === 'undefined' || !document.body) return
  const host = document.createElement('div')
  host.className = `editor-content theme-${themeName}`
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
  } finally {
    host.remove()
  }
}
