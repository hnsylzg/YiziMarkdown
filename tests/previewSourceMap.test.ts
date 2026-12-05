import test from 'node:test'
import assert from 'node:assert/strict'
import {
  normalizeLineEndings, parseBlockRange, replaceBlockSource,
} from '../src/lib/previewSourceMap.ts'

test('replaceBlockSource replaces only the target block', () => {
  const src = '# T\n\nold\n\nkeep\n'
  assert.equal(replaceBlockSource(src, { start: 3, end: 4 }, 'new'), '# T\n\nnew\n\nkeep\n')
})

test('replaceBlockSource supports a multi-line block expansion', () => {
  const src = 'a\n\nold\n\nb\n'
  assert.equal(replaceBlockSource(src, { start: 3, end: 4 }, 'x\ny'), 'a\n\nx\ny\n\nb\n')
})

test('replaceBlockSource preserves the trailing newline', () => {
  assert.equal(replaceBlockSource('a\n\nold', { start: 3, end: 4 }, 'new'), 'a\n\nnew')
  assert.equal(replaceBlockSource('a\n\nold\n', { start: 3, end: 4 }, 'new'), 'a\n\nnew\n')
})

test('replaceBlockSource rejects out-of-range ranges', () => {
  assert.equal(replaceBlockSource('a\n', { start: 0, end: 1 }, 'x'), 'a\n')
  assert.equal(replaceBlockSource('a\n', { start: 3, end: 4 }, 'x'), 'a\n')
  assert.equal(replaceBlockSource('a\n', { start: 2, end: 1 }, 'x'), 'a\n')
})

test('parseBlockRange parses and validates attributes', () => {
  assert.deepEqual(parseBlockRange('4', '6'), { start: 4, end: 6 })
  assert.equal(parseBlockRange(null, '6'), null)
  assert.equal(parseBlockRange('4', null), null)
  assert.equal(parseBlockRange('0', '2'), null)
  assert.equal(parseBlockRange('5', '4'), null)
  assert.equal(parseBlockRange('x', '6'), null)
})

import { blockLineOffsets } from '../src/lib/previewSourceMap.ts'

test('normalizeLineEndings makes CRLF offsets match CodeMirror LF offsets', () => {
  const crlf = '# T\r\n\r\nHello\r\n'
  const lf = normalizeLineEndings(crlf)
  assert.equal(lf, '# T\n\nHello\n')
  assert.deepEqual(blockLineOffsets(lf, { start: 3, end: 4 }), { from: 5, to: 10 })
})

test('blockLineOffsets maps 1-based block ranges to character offsets', () => {
  const content = '# T\n\nold\n\nkeep\n'
  assert.deepEqual(blockLineOffsets(content, { start: 3, end: 4 }), { from: 5, to: 8 })
  assert.deepEqual(blockLineOffsets(content, { start: 5, end: 6 }), { from: 10, to: 14 })
  assert.equal(blockLineOffsets(content, { start: 0, end: 1 }), null)
  assert.equal(blockLineOffsets(content, { start: 4, end: 3 }), null)
})
