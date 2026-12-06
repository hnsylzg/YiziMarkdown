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
  // 只选围栏生成的占位块：渲染后的 <svg class="markmap"> 没有 data-source，
  // 不能把它当成新的占位块再渲染一次。
  const els = Array.from(container.querySelectorAll<HTMLElement>('.markmap[data-source]'))
    .filter((el) => !el.dataset.markmapRendered)
  if (!els.length) return
  for (const el of els) {
    const code = el.getAttribute('data-source') || el.textContent || ''
    if (!code.trim()) continue
    el.dataset.markmapRendered = '1'
    const sourceText = code
    el.textContent = ''
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg') as SVGSVGElement
    svg.setAttribute('class', 'markmap')
    el.appendChild(svg)
    try {
      await drawMarkmap(svg, sourceText, palette ?? readThemePalette(el), readDiagramAlign(el))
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
  const width = Math.max(1, Math.round(el.clientWidth))
  if (Number(svg.getAttribute('width')) !== width) {
    svg.setAttribute('width', String(width))
    svg.style.width = `${width}px`
  }
  const contentW = Math.max(1, rect.x2 - rect.x1)
  const contentH = Math.max(1, rect.y2 - rect.y1)
  const pad = 8
  const scale = Math.min(1, (width - pad * 2) / contentW)
  const height = Math.max(80, Math.round(contentH * scale + pad * 2))
  el.style.height = `${height}px`
  svg.setAttribute('height', String(height))
  svg.style.height = `${height}px`
  // 水平对齐由设置决定：left 贴左，center 居中；垂直始终从顶部开始（高度已自适应）。
  const align = readDiagramAlign(el)
  const x = align === 'left' ? pad : Math.max(pad, (width - contentW * scale) / 2)
  mm.g?.attr?.(
    'transform',
    `translate(${x - rect.x1 * scale},${pad - rect.y1 * scale}) scale(${scale})`,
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
 * Markmap 的节点用 foreignObject 排版，HTML/PDF 可用；DOCX/PPTX（resvg）
 * 不支持 foreignObject，走普通代码块回退。
 */
export async function renderMarkmapSvgForHtml(code: string, palette: ThemePalette): Promise<string | null> {
  if (!(await ensureMarkmap()) || !view || !transformer) return null
  const host = document.createElement('div')
  host.style.cssText = 'position:fixed;left:-10000px;top:0;width:900px;height:360px;overflow:hidden;pointer-events:none'
  document.body.appendChild(host)
  try {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg') as SVGSVGElement
    svg.setAttribute('class', 'markmap')
    svg.style.width = '900px'
    svg.style.height = '360px'
    host.appendChild(svg)
    await drawMarkmap(svg, code, palette, readDiagramAlign(host))
    return svg.outerHTML
  } catch (e) {
    console.error('[markmap] export failed:', e)
    return null
  } finally {
    host.remove()
  }
}

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}
