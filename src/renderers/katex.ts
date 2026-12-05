/**
 * katex.ts — 数学公式核心渲染器（不再是可关闭插件）。
 *
 * 公式是 Markdown 文档内容的一部分，默认必须渲染；这里只保留「懒加载模块 +
 * markdown-it 扩展 + postRender 兜底」三件事。模块由 App 启动时预热，
 * 预览/实时/演示/阅读/导出都直接使用同一份实现。
 */
import type MarkdownIt from 'markdown-it'

let mkPlugin: any = null
let katexModule: any = null
let loadPromise: Promise<boolean> | null = null

/** 动态加载 KaTeX 与 markdown-it 扩展（只执行一次）。 */
export function ensureKatex(): Promise<boolean> {
  if (loadPromise) return loadPromise
  loadPromise = Promise.all([
    import('@traptitech/markdown-it-katex'),
    import('katex'),
    // 动态导入 CSS，Vite 会将其作为独立 CSS chunk 按需加载。
    // CSS 加载失败不应阻塞公式渲染（Node 测试环境没有 CSS loader）。
    import('katex/dist/katex.min.css').catch(() => null),
  ]).then(([mkMod, ktMod]) => {
    mkPlugin = (mkMod as any).default || (mkMod as any).i || mkMod
    katexModule = (ktMod as any).default || ktMod
    return true
  }).catch((e) => {
    console.error('[katex] load failed:', e)
    loadPromise = null
    return false
  })
  return loadPromise
}

export function isKatexReady(): boolean {
  return !!mkPlugin && !!katexModule
}

const escapeAttr = (value: string): string =>
  value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

/** markdown-it 实例创建时安装；必须在 ensureKatex 成功之后调用，否则本轮先降级为源码。 */
export function extendKatexMarkdownIt(md: MarkdownIt): void {
  if (!mkPlugin) return
  md.use(mkPlugin)
  // 可视化栏编辑时要把公式原样写回：把原始 TeX 来源挂在最外层节点上。
  const inline = md.renderer.rules.math_inline
  const block = md.renderer.rules.math_block
  if (inline) {
    md.renderer.rules.math_inline = function (tokens, idx, options, env, self) {
      const html = inline.call(this, tokens, idx, options, env, self)
      const tex = String(tokens[idx].content ?? '').trim()
      const source = escapeAttr(`$${tex}$`)
      return html.replace(/^<span\b/, () => `<span data-md-source="${source}"`)
    }
  }
  if (block) {
    md.renderer.rules.math_block = function (tokens, idx, options, env, self) {
      const html = block.call(this, tokens, idx, options, env, self)
      const tex = String(tokens[idx].content ?? '').trim()
      const source = escapeAttr(`$$\n${tex}\n$$`)
      return html.replace(/^<p\b/, () => `<p data-md-source="${source}"`)
    }
  }
}

/** 渲染兜底：markdown-it-katex 已生成完整 HTML 时通常无需执行。 */
export async function postRenderKatex(container: HTMLElement): Promise<void> {
  await ensureKatex()
  if (!katexModule) return
  const katexEls = container.querySelectorAll('.katex, .katex-display, .katex-inline')
  for (const el of Array.from(katexEls)) {
    if (el.querySelector('.katex-mathml')) continue
    const tex = el.getAttribute('data-tex') || el.textContent || ''
    if (!tex) continue
    try {
      const displayMode = el.classList.contains('katex-display')
      katexModule.render(tex, el, { displayMode, throwOnError: false })
    } catch {
      el.textContent = tex
    }
  }
}

/** 实时模式复用同一个 KaTeX 实例。 */
export async function renderKatexToString(tex: string, displayMode: boolean): Promise<string> {
  await ensureKatex()
  if (!katexModule) throw new Error('KaTeX not loaded')
  return katexModule.renderToString(tex, { displayMode, throwOnError: false })
}
