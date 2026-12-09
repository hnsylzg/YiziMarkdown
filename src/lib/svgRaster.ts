/**
 * SVG → PNG data URL（浏览器端栅格化）。
 *
 * 为什么 DOCX 需要它：
 *   · Word 对 Mermaid 生成的复杂 SVG（内嵌 <style>、CSS 变量、选择器）支持不稳定，
 *     预览正常、Word 里却可能空白；而 Rust 侧 resvg 的 PNG 回退图在某些内容上
 *     又拿不到 HTML 标签。
 *   · 用浏览器自己把最终 SVG 画到 canvas，得到的 PNG 与预览观感一致，
 *     Word / WPS / LibreOffice 都能稳定显示。
 *
 * 失败时返回 null（调用方回退到 SVG data URL）：
 *   · SVG 含 foreignObject 时 canvas 会被污染，toDataURL 会抛错；
 *   · 图片加载失败（非法 XML / 外部资源被拦截）。
 */

export interface RasterizedSvg {
  dataUrl: string
  /** 逻辑尺寸（px @96dpi）：DOCX 用它作为图片的显示宽度，不会被放大。 */
  width: number
  height: number
}

interface RasterOptions {
  /** 显示宽度的上限（px）。只缩小、不放大。 */
  maxWidth?: number
  /** 显示高度的上限（px）。只缩小、不放大。 */
  maxHeight?: number
  /** 位图倍率：逻辑 1px 画成 scale 个像素，保证打印清晰。默认 2。 */
  scale?: number
  /** 位图边长的硬上限，防止超大图表生成巨型 canvas。默认 4096。 */
  maxPx?: number
}

async function rasterizeSvg(
  svg: string,
  options: RasterOptions,
): Promise<RasterizedSvg | null> {
  if (typeof document === 'undefined' || typeof Image === 'undefined' || typeof URL === 'undefined') return null
  const maxPx = options.maxPx ?? 4096

  // 先用 HTML 解析：markmap 的 outerHTML 不是合法 XML（foreignObject 内的
  // <br> 等空元素不会自闭合），直接当图片加载会失败；HTML 解析后再序列化。
  const holder = document.createElement('div')
  holder.style.cssText = 'position:fixed;left:-10000px;top:0;width:0;height:0;overflow:hidden'
  holder.innerHTML = svg
  const el = holder.querySelector('svg')
  if (!el) { holder.remove(); return null }
  document.body.appendChild(holder)

  let blobUrl: string | null = null
  try {
    const viewBox = (el.getAttribute('viewBox') || '').split(/[\s,]+/).map(Number)
    const widthAttr = el.getAttribute('width') || ''
    let intrinsicW = /%/.test(widthAttr) ? 0 : Number.parseFloat(widthAttr) || 0
    let intrinsicH = Number.parseFloat(el.getAttribute('height') || '') || 0
    if (!(intrinsicW > 0) && viewBox.length === 4) intrinsicW = viewBox[2]
    if (!(intrinsicH > 0) && viewBox.length === 4) intrinsicH = viewBox[3]
    if (!(intrinsicW > 0)) intrinsicW = 900
    if (!(intrinsicH > 0)) intrinsicH = 500

    // 与 CSS `max-width:100%; height:auto` 一致：只缩小、不放大。
    const fit = Math.min(
      1,
      options.maxWidth && options.maxWidth > 0 ? options.maxWidth / intrinsicW : 1,
      options.maxHeight && options.maxHeight > 0 ? options.maxHeight / intrinsicH : 1,
    )
    const width = Math.max(1, Math.round(intrinsicW * fit))
    const height = Math.max(1, Math.round(intrinsicH * fit))
    const rasterScale = Math.min(options.scale ?? 2, maxPx / width, maxPx / height)
    const canvasW = Math.max(1, Math.round(width * rasterScale))
    const canvasH = Math.max(1, Math.round(height * rasterScale))

    el.setAttribute('width', String(intrinsicW))
    el.setAttribute('height', String(intrinsicH))
    const xml = new XMLSerializer().serializeToString(el)
    blobUrl = URL.createObjectURL(new Blob([xml], { type: 'image/svg+xml;charset=utf-8' }))

    const img = new Image()
    img.decoding = 'async'
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve()
      img.onerror = () => reject(new Error('svg image load failed'))
      img.src = blobUrl as string
    })

    const canvas = document.createElement('canvas')
    canvas.width = canvasW
    canvas.height = canvasH
    const ctx = canvas.getContext('2d')
    if (!ctx) return null
    // Word 纸面是白的：先铺白底，SVG 的透明区域不会变成黑块。
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(0, 0, canvasW, canvasH)
    ctx.drawImage(img, 0, 0, canvasW, canvasH)
    return { dataUrl: canvas.toDataURL('image/png'), width, height }
  } catch {
    return null
  } finally {
    if (blobUrl) URL.revokeObjectURL(blobUrl)
    holder.remove()
  }
}

/** 普通栅格化：返回 PNG data URL，调用方按原图像素尺寸嵌入。 */
export async function svgToPngDataUrl(
  svg: string,
  options: { scale?: number; maxPx?: number } = {},
): Promise<string | null> {
  const raster = await rasterizeSvg(svg, options)
  return raster?.dataUrl ?? null
}

/**
 * 按 NoteMark 的图片尺寸策略栅格化：
 *   · 逻辑宽高 = SVG 固有尺寸，按 maxWidth / maxHeight **只缩不放**；
 *   · 位图按 scale 倍绘制（默认 4×），打印清晰；
 *   · 返回逻辑宽高，DOCX 用 `<img width>` 精确控制显示尺寸。
 */
export async function svgToPngDataUrlSized(
  svg: string,
  options: RasterOptions = {},
): Promise<RasterizedSvg | null> {
  return rasterizeSvg(svg, { scale: 4, ...options })
}
