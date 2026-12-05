import test from 'node:test'
import assert from 'node:assert/strict'
import { stripEditingAttributes } from '../src/lib/exportSanitize.ts'

test('stripEditingAttributes removes editing-only attributes', () => {
  const html = '<p contenteditable="true" spellcheck="false" data-visual-surface="">x</p>'
  assert.equal(stripEditingAttributes(html), '<p>x</p>')
})

test('stripEditingAttributes keeps data-md-* and data-source-line', () => {
  const html = '<p data-md-start="1" data-source-line="1" contenteditable="true">x</p>'
  const out = stripEditingAttributes(html)
  assert.ok(out.includes('data-md-start="1"'))
  assert.ok(out.includes('data-source-line="1"'))
  assert.ok(!out.includes('contenteditable'))
})
