/**
 * htmlSanitize.ts — 文档内原始 HTML 的安全清洗。
 *
 * Markdown 允许内嵌 HTML（`html: true`）。实时栏的 HTML block、预览、阅读、
 * 演示都会把这段 HTML 插进 DOM；如果不做清洗，`<iframe src="javascript:...">`
 * 或 `srcdoc` 会直接执行脚本（用户实测会连续弹 alert）。
 *
 * 用 DOMPurify 做白名单清洗：
 *  · 移除 script / style / object / embed / form 等危险标签；
 *  · 移除 onclick 等事件属性、srcdoc / javascript: URL；
 *  · iframe 只允许 http(s) / 协议相对（//）src，并由 CSS 统一成 16:9；
 *  · 保留 data-*（行号、源码映射、任务列表等依赖它们）。
 */
import DOMPurify from 'dompurify'
import { isEmbeddableIframeSrc, normalizeEmbedIframeSrc } from './liveSyntax.ts'

let hookInstalled = false
let purifierInstance: any = null

function purifier(): any | null {
  if (purifierInstance) return purifierInstance
  if (typeof window === 'undefined') return null
  let dp = DOMPurify as any
  // Node（单元测试）里 dompurify 默认导出是工厂函数：必须显式传入 window
  // 才会得到带 sanitize 的实例。
  if (typeof dp.sanitize !== 'function' && typeof dp === 'function') {
    try {
      dp = dp(window)
    } catch {
      return null
    }
  }
  if (typeof dp.sanitize !== 'function') return null
  if (!hookInstalled) {
    dp.addHook('uponSanitizeElement', (node: Element, data: { tagName?: string }) => {
      if (data.tagName !== 'iframe') return
      const src = (node.getAttribute('src') || '').trim()
      // http(s) 与协议相对（//host/…，B 站等嵌入代码的常见写法）都允许；
      // javascript: / data: 等仍然移除。
      if (!isEmbeddableIframeSrc(src)) {
        node.remove()
        return
      }
      // 协议相对 src 补 https:（Tauri 自定义协议下 // 会解析成 tauri:// 而失败）
      node.setAttribute('src', normalizeEmbedIframeSrc(src))
      // ⚠️ 不要加 loading="lazy"：应用始终挂载一份隐藏的 PreviewPane（导出用），
      // 它在屏幕外；lazy iframe 永远不会加载，视频也就不会在打开文档时播放。
      // 官方主线没有 lazy，打开即加载/播放 —— 这里保持一致。
      node.setAttribute('referrerpolicy', 'no-referrer')
    })
    hookInstalled = true
  }
  purifierInstance = dp
  return dp
}

const PURIFY_CONFIG = {
  ADD_TAGS: [
    'iframe', 'input',
    // 文档里常见的语义 / 旧式标签，避免清洗时误删合法结构
    'center', 'figure', 'figcaption', 'details', 'summary', 'section',
    'mark', 'kbd', 'u', 'sub', 'sup',
  ],
  ADD_ATTR: [
    'allow', 'allowfullscreen', 'frameborder', 'scrolling', 'loading',
    'referrerpolicy', 'target', 'rel', 'checked', 'disabled',
  ],
  FORBID_TAGS: ['script', 'style', 'object', 'embed', 'form', 'select', 'textarea', 'meta', 'link', 'base'],
  FORBID_ATTR: ['srcdoc', 'formaction'],
  ALLOW_DATA_ATTR: true,
  ALLOW_ARIA_ATTR: true,
}

/**
 * 把用户 HTML 清洗后写入容器（innerHTML）。任何把渲染结果直接插进 DOM 的
 * 入口都应走这里 —— 包括 PPTX 导出帧：它虽然是隐藏 iframe，但与主页面同源
 * （父页面要读 contentDocument 做测量），未清洗的 `<script>` 会在应用上下文执行。
 */
export function setSanitizedHtml(el: Element, html: string): void {
  el.innerHTML = sanitizeUserHtml(html)
}

/** 清洗一段用户 HTML；浏览器外原样返回（不会被插入 DOM）。 */
export function sanitizeUserHtml(html: string): string {
  const dp = purifier()
  if (!dp) return html
  try {
    return dp.sanitize(html, PURIFY_CONFIG)
  } catch {
    return ''
  }
}
