import test from 'node:test'
import assert from 'node:assert/strict'
import { JSDOM } from 'jsdom'

// 导出清洗依赖 DOM（document.createElement('template')），用 jsdom 提供。
const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://example.test/' })
;(globalThis as any).window = dom.window
;(globalThis as any).document = dom.window.document
Object.defineProperty(globalThis, 'navigator', { value: dom.window.navigator, configurable: true })

const {
  defuseIframesHtml,
  sanitizeExportedPreviewHtml,
} = await import('../src/lib/exportSanitize.ts')

test('export sanitize module exposes the DOM entry points', async () => {
  const mod = await import('../src/lib/exportSanitize.ts')
  assert.equal(typeof mod.sanitizeExportedPreview, 'function')
  assert.equal(typeof mod.sanitizeExportedPreviewHtml, 'function')
  assert.equal(typeof mod.defuseIframesHtml, 'function')
  assert.equal('stripEditingAttributes' in mod, false)
})

test('defuseIframesHtml：iframe 改为 about:blank，原 src 存进 data-export-src', () => {
  const out = defuseIframesHtml('<p>x</p><iframe src="https://a.com/e" width="480"></iframe>')
  assert.ok(out.includes('src="about:blank"'), `iframe 不应加载真实播放器：${out}`)
  assert.ok(out.includes('data-export-src="https://a.com/e"'), '原 src 必须保留给导出还原')
  assert.ok(out.includes('width="480"'), '其余属性保留')
})

test('defuseIframesHtml：协议相对 src 与文本内容不受影响', () => {
  const out = defuseIframesHtml('<iframe src="//player.bilibili.com/x"></iframe><p>src=about:blank</p>')
  assert.ok(out.includes('data-export-src="//player.bilibili.com/x"'))
  assert.ok(out.includes('src=about:blank'), '正文文本不能被改写')
})

test('sanitizeExportedPreviewHtml：导出时还原 iframe src，成品里不残留 about:blank', () => {
  const defused = defuseIframesHtml('<iframe src="https://a.com/e" title="t"></iframe>')
  const out = sanitizeExportedPreviewHtml(defused)
  assert.ok(out.includes('src="https://a.com/e"'), `导出必须还原真实 src：${out}`)
  assert.ok(!out.includes('about:blank'), '不能把 about:blank 导出')
  assert.ok(!out.includes('data-export-src'), '临时属性必须清理')
})

test('sanitizeExportedPreviewHtml：普通内容与编辑属性清理保持原行为', () => {
  const out = sanitizeExportedPreviewHtml('<p contenteditable="true" spellcheck="false">hi</p>')
  assert.ok(out.includes('hi'))
  assert.ok(!out.includes('contenteditable'))
  assert.ok(!out.includes('spellcheck'))
})