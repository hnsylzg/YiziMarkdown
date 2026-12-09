/**
 * markmap.ts — Markmap 思维导图渲染器。
 *
 * 与 Mermaid 并列：```markmap 代码块里的 Markdown 大纲渲染成可折叠的思维导图。
 * 模块按需加载（只有页面真的出现 .markmap 时才 import），首屏包体不受影响。
 *
 * 为什么不用 Mermaid 的 mindmap：两者语法完全不同 —— Markmap 吃的是普通
 * Markdown 标题 / 列表，Mermaid mindmap 是自己的缩进语法。
 */
import type MarkdownIt from 'markdown-it'
import { readThemePalette, type ThemePalette } from '../lib/themePalette.ts'
import { readDiagramSource, rememberDiagramSource } from '../lib/diagramSource.ts'

let lib: any = null
let view: any = null
let transformer: any = null
let loadPromise: Promise<boolean> | null = null

export function ensureMarkmap(): Promise<boolean> {
  if (loadPromise) return loadPromise
  loadPromise = Promise.all([import('markmap-lib'), import('markmap-view')])
    .then(([l, v]) => {
      lib = l
      view = v
      transformer = new l.Transformer()
      return true
    })
    .catch((e) => {
      console.error('[markmap] load failed:', e)
      loadPromise = null
      return false
    })
  return loadPromise
}

export function isMarkmapReady(): boolean {
  return !!lib && !!view
}

/** ```markmap 围栏 → 占位 div；真正 SVG 由 postRender / 实时 widget 生成。 */
export function extendMarkmapMarkdownIt(md: MarkdownIt): void {
  const defaultFence = md.renderer.rules.fence || function (tokens, idx, options, _env, self) {
    return self.renderToken(tokens, idx, options)
  }

  md.renderer.rules.fence = function (tokens, idx, options, env, self) {
    const token = tokens[idx]
    const lang = token.info.trim().split(/\s+/)[0].toLowerCase()
    if (lang === 'markmap') {
      const code = token.content || ''
      const source = '```markmap\n' + code.replace(/\n$/, '') + '\n```'
      const ranges = ['data-source-line', 'data-source-line-end', 'data-md-start', 'data-md-end', 'data-md-block-id']
        .map((name) => {
          const value = token.attrGet(name)
          return value ? ` ${name}="${escapeHtml(value)}"` : ''
        })
        .join('')
      return `<div class="markmap" data-source="${escapeHtml(code)}" data-md-source="${escapeHtml(source)}"${ranges}>${escapeHtml(code)}</div>`
    }
    return defaultFence(tokens, idx, options, env, self)
  }
}

/** 让导出的 SVG 自带主题色（Markmap 的默认色写死在它自己的 CSS 里）。 */
function applyPalette(svg: SVGSVGElement, palette: ThemePalette): void {
  const set = (name: string, value: string) => svg.style.setProperty(name, value)
  set('--markmap-text-color', palette.text)
  set('--markmap-a-color', palette.accent)
  set('--markmap-a-hover-color', palette.accent)
  set('--markmap-code-bg', palette.surface)
  set('--markmap-code-color', palette.text)
  set('--markmap-circle-open-bg', palette.bg)
  set('--markmap-highlight-bg', palette.accent)
}

function markmapOptions() {
  return {
    // 行为与 Mermaid 块一致：固定大小、不可缩放/拖拽，点击整个块进入源码编辑。
    // fit 只在渲染和容器尺寸变化时由代码显式执行。
    autoFit: false,
    zoom: false,
    pan: false,
    duration: 0,
    embedGlobalCSS: true,
    maxWidth: 320,
  }
}

type DiagramAlign = 'left' | 'center'

/**
 * markmap 的尺寸规则（实时栏与 HTML/PDF 导出共用）：
 *  · 宽度放得下时不放大；
 *  · 超宽时等比缩到容器宽度；
 *  · 高度随内容自然增长（不压进固定视口）。
 * 返回的 x/y 是内容左上角在视口里的落点。
 */
export function fitMarkmapToWidth(
  contentWidth: number,
  contentHeight: number,
  viewportWidth: number,
  align: DiagramAlign = 'left',
  pad = 8,
): { scale: number; height: number; x: number; y: number } {
  const cw = Math.max(1, contentWidth)
  const ch = Math.max(1, contentHeight)
  const vw = Math.max(1, viewportWidth)
  const scale = Math.min(1, (vw - pad * 2) / cw)
  const height = Math.max(80, Math.round(ch * scale + pad * 2))
  const x = align === 'left' ? pad : Math.max(pad, (vw - cw * scale) / 2)
  return { scale, height, x, y: pad }
}

/** 读取当前图表对齐设置；未设置时回到原有行为（左对齐）。 */
function readDiagramAlign(el?: Element | null): DiagramAlign {
  if (typeof document === 'undefined') return 'left'
  const target = el ?? document.documentElement
  const v = getComputedStyle(target).getPropertyValue('--diagram-align').trim()
  return v === 'center' ? 'center' : 'left'
}

/** 左对齐时只改水平位置，垂直仍用 fit 的结果。 */
function applyHorizontalAlign(mm: any, svg: SVGSVGElement, align: DiagramAlign): void {
  if (align !== 'left' || !mm?.g?.attr) return
  const rect = mm.state?.rect
  if (!rect) return
  const sr = svg.getBoundingClientRect()
  const k = currentMarkmapScale(mm)
  const contentH = Math.max(1, rect.y2 - rect.y1)
  const pad = 8
  const y = Math.max(0, (sr.height - contentH * k) / 2)
  mm.g.attr('transform', `translate(${pad - rect.x1 * k},${y - rect.y1 * k}) scale(${k})`)
}

async function drawMarkmap(
  svg: SVGSVGElement,
  code: string,
  palette?: ThemePalette,
  align: DiagramAlign = 'center',
): Promise<any> {
  if (!(await ensureMarkmap()) || !view || !transformer) {
    throw new Error('Markmap not loaded')
  }
  if (palette) applyPalette(svg, palette)
  // Markmap 内部的 zoom.extent 读取 SVG 的 width/height 属性（SVGLength）：
  // 只有 CSS 的 100% 时 baseVal 无法解析成像素，会抛 NotSupportedError。
  // 在 create 之前写死当前像素尺寸；容器尺寸变化时 Markmap 自己的 observer 会重排。
  const rect = svg.getBoundingClientRect()
  const width = Math.max(1, Math.round(rect.width || svg.parentElement?.clientWidth || 640))
  const height = Math.max(1, Math.round(rect.height || svg.parentElement?.clientHeight || 360))
  svg.setAttribute('width', String(width))
  svg.setAttribute('height', String(height))
  svg.style.width = `${width}px`
  svg.style.height = `${height}px`
  const { root } = transformer.transform(code)
  // 不用 Markmap.create：它在 setData 完成前就返回，此时 state.rect 还是旧值，
  // 立刻 fit 会按错误的内容尺寸缩放（典型现象是图缩得很小、右侧还溢出）。
  // 先 setData 等布局完成，再 fit。
  const mm = new view.Markmap(svg, markmapOptions())
  await mm.setData(root)
  await mm.fit()
  await nextFrame()
  applyHorizontalAlign(mm, svg, align)
  return mm
}

const nextFrame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))

/** 当前缩放：从主 <g> 的 transform 读。 */
export function currentMarkmapScale(mm: any): number {
  const t = String(mm?.g?.attr?.('transform') || '')
  const m = /scale\(([-\d.eE+]+)\)/.exec(t)
  const k = m ? Number(m[1]) : NaN
  return Number.isFinite(k) && k > 0 ? k : 1
}

/** 把 Markmap 设到指定绝对缩放（rescale 的参数是相对倍数）。 */
export async function setMarkmapScale(mm: any, scale: number): Promise<void> {
  const k = currentMarkmapScale(mm)
  if (Math.abs(k - scale) > 0.01) await mm.rescale(scale / k)
  await nextFrame()
}

/** 预览 / 阅读 / 演示：把容器里所有 .markmap 占位块渲染成 SVG。 */
export async function postRenderMarkmap(container: HTMLElement, palette?: ThemePalette): Promise<void> {
  // 不按 data-source 选：DOMPurify 的 SAFE_FOR_XML 会丢掉含 `-->` 的属性，
  // 但围栏生成的占位 div 仍在（渲染后的 svg.markmap 用 :not(svg) 排除，
  // 已渲染过的块靠 data-markmap-rendered 跳过）。
  const els = Array.from(container.querySelectorAll<HTMLElement>('.markmap:not(svg)'))
    .filter((el) => !el.dataset.markmapRendered)
  if (!els.length) return
  for (const el of els) {
    const code = readDiagramSource(el)
    if (!code.trim()) continue
    // 清空 textContent 之前先记住源码，供重新渲染 / 导出使用。
    rememberDiagramSource(el, code)
    el.dataset.markmapRendered = '1'
    const sourceText = code
    el.textContent = ''
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg') as SVGSVGElement
    svg.setAttribute('class', 'markmap')
    el.appendChild(svg)
    // 预览 DOM 会被整篇序列化为 EPUB：先按占位盒的像素尺寸建立视口。
    // 不设置时 SVG 处于默认的 300×150，drawMarkmap 会按它量测并把图缩得很小。
    const width = Math.max(1, Math.round(el.clientWidth || el.parentElement?.clientWidth || 640))
    const height = Math.max(1, Math.round(el.clientHeight || 360))
    svg.setAttribute('width', String(width))
    svg.setAttribute('height', String(height))
    svg.style.width = `${width}px`
    svg.style.height = `${height}px`
    try {
      const mm = await drawMarkmap(svg, sourceText, palette ?? readThemePalette(el), readDiagramAlign(el))
      // 与实时栏一致：只按宽度适配、高度随内容增长，不压进固定 360px 视口。
      await fitLiveMarkmapHeight(el, svg, mm)
      // viewBox 让 EPUB / 阅读器按页面宽度缩放 SVG 时内容等比缩放。
      const w = Number(svg.getAttribute('width')) || width
      const h = Number(svg.getAttribute('height')) || height
      if (!svg.hasAttribute('viewBox')) svg.setAttribute('viewBox', `0 0 ${w} ${h}`)
    } catch (e) {
      el.textContent = sourceText
      el.classList.add('markmap-error')
      console.error('[markmap] render failed:', e)
    }
  }
}

/**
 * 实时栏：按 Mermaid 的规则缩放并排布。
 *  · 不超过 1 倍（窄图不放大）；
 *  · 超宽时缩到容器宽度（等价于 Mermaid SVG 的 max-width:100%）；
 *  · 高度按缩放后的内容自适应，超长时容器跟着变高，不裁切；
 *  · 内容从左上角开始排，不做特意居中。
 */
export async function fitLiveMarkmapHeight(el: HTMLElement, svg: SVGSVGElement, mm: any): Promise<void> {
  const rect = mm?.state?.rect
  if (!rect) return
  // 容器尚未挂载（clientWidth 为 0）时退回 SVG 上已写入的宽度，避免按 1px 视口计算负缩放。
  const width = Math.max(1, Math.round(el.clientWidth || Number(svg.getAttribute('width')) || 640))
  if (Number(svg.getAttribute('width')) !== width) {
    svg.setAttribute('width', String(width))
    svg.style.width = `${width}px`
  }
  const fit = fitMarkmapToWidth(rect.x2 - rect.x1, rect.y2 - rect.y1, width, readDiagramAlign(el))
  el.style.height = `${fit.height}px`
  svg.setAttribute('height', String(fit.height))
  svg.style.height = `${fit.height}px`
  // 水平对齐由设置决定：left 贴左，center 居中；垂直始终从顶部开始（高度已自适应）。
  mm.g?.attr?.(
    'transform',
    `translate(${fit.x - rect.x1 * fit.scale},${fit.y - rect.y1 * fit.scale}) scale(${fit.scale})`,
  )
  await nextFrame()
}

/** 实时模式：按固定比例 1 渲染 markmap，容器高度自适应。 */
export async function renderMarkmapInto(el: HTMLElement, code: string, palette?: ThemePalette): Promise<any> {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg') as SVGSVGElement
  svg.setAttribute('class', 'markmap')
  el.textContent = ''
  el.appendChild(svg)
  const width = Math.max(1, Math.round(el.clientWidth || 640))
  svg.setAttribute('width', String(width))
  svg.style.width = `${width}px`
  const mm = await drawMarkmap(svg, code, palette ?? readThemePalette(el))
  await fitLiveMarkmapHeight(el, svg, mm)
  return mm
}

/**
 * HTML / PDF 导出：返回自带样式与主题变量的 SVG 字符串。
 * Markmap 的节点用 foreignObject 排版，浏览器可以正常显示。
 */
export async function renderMarkmapSvgForHtml(code: string, palette: ThemePalette): Promise<string | null> {
  if (!(await ensureMarkmap()) || !view || !transformer) return null
  const width = 900
  const host = document.createElement('div')
  host.style.cssText = `position:fixed;left:-10000px;top:0;width:${width}px;height:360px;overflow:hidden;pointer-events:none`
  document.body.appendChild(host)
  try {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg') as SVGSVGElement
    svg.setAttribute('class', 'markmap')
    svg.style.width = `${width}px`
    svg.style.height = '360px'
    host.appendChild(svg)
    const align = readDiagramAlign(host)
    const mm = await drawMarkmap(svg, code, palette, align)
    // drawMarkmap 的 fit() 会同时受宽度和高度约束：高图被压进 360px，导出后
    // 比可视化栏小一大截。导出与实时栏用同一套规则：只按宽度适配、高度随内容
    // 增长；viewBox 让导出页按容器宽度等比缩放（否则窄容器会裁切而不是缩放）。
    const rect = mm?.state?.rect
    if (rect) {
      const fit = fitMarkmapToWidth(rect.x2 - rect.x1, rect.y2 - rect.y1, width, align)
      svg.setAttribute('width', String(width))
      svg.setAttribute('height', String(fit.height))
      svg.style.width = `${width}px`
      svg.style.height = `${fit.height}px`
      svg.setAttribute('viewBox', `0 0 ${width} ${fit.height}`)
      mm.g?.attr?.(
        'transform',
        `translate(${fit.x - rect.x1 * fit.scale},${fit.y - rect.y1 * fit.scale}) scale(${fit.scale})`,
      )
      await nextFrame()
    }
    return svg.outerHTML
  } catch (e) {
    console.error('[markmap] export failed:', e)
    return null
  } finally {
    host.remove()
  }
}

/** NoteMark 式 DOCX 主题：经典布局 + 白纸 palette 的颜色 token。 */
export function markmapThemeTokens(
  baseTokens: Record<string, string>,
  palette: ThemePalette,
): Record<string, string> {
  return {
    ...baseTokens,
    'mm-text': palette.text,
    'mm-bg': '#ffffff',
    'mm-toggle-bg': '#ffffff',
    'mm-link': palette.accent,
    'mm-code-bg': palette.surface,
    'mm-code-text': palette.text,
    'mm-mark-bg': palette.surface,
  }
}

/**
 * DOCX 导出（参考 NoteMark）：@markmap/parse + @markmap/render 生成**纯文本 SVG**
 * （节点用 <text>，没有 foreignObject），配色写进主题 token。
 * 调用方再按正文宽度栅格化成 PNG 嵌入 Word（见 lib/svgRaster.ts）。
 */
export async function renderMarkmapSvgForDocx(
  code: string,
  palette: ThemePalette,
): Promise<string | null> {
  if (!code.trim()) return null
  try {
    const [parseModule, render] = await Promise.all([
      import('@markmap/parse'),
      import('@markmap/render'),
    ])
    const parsed = parseModule.parse(code)
    const baseTheme = render.createClassicTheme()
    const ctx = document.createElement('canvas').getContext('2d')
    const theme = {
      ...baseTheme,
      tokens: markmapThemeTokens(baseTheme.tokens, palette),
      font: {
        ...baseTheme.font,
        family: palette.fontFamily || baseTheme.font.family,
        size: 16,
        lineHeight: 20,
      },
      codeFontFamily: palette.fontMono || baseTheme.codeFontFamily,
    }
    const resolved = render.resolveRenderOptions(
      {
        measurer: ctx ? render.createCanvasMeasurer(ctx) : render.approximateMeasurer,
        theme,
        layout: render.treeLayout,
        plugins: render.defaultContentPlugins,
      },
      {},
    )
    const result = await render.renderTreeAsync(parsed.root, resolved.options)
    // 白底由栅格化时铺；这里输出透明背景，避免 Word 里多出一块主题底色。
    return render.toSVGString(result, { background: false, colorScheme: 'light' })
  } catch (e) {
    console.error('[markmap] DOCX render failed:', e)
    return null
  }
}

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}
