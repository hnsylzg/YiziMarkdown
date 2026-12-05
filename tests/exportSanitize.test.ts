import test from 'node:test'
import assert from 'node:assert/strict'

// 导出清洗的正文路径依赖 DOM（document.createElement('template')），
// 由浏览器布局验证；这里只钉住不再导出纯字符串正则清洗的约定。
test('export sanitize module exposes the DOM entry point', async () => {
  const mod = await import('../src/lib/exportSanitize.ts')
  assert.equal(typeof mod.sanitizeExportedPreview, 'function')
  assert.equal(typeof mod.sanitizeExportedPreviewHtml, 'function')
  assert.equal('stripEditingAttributes' in mod, false)
})
