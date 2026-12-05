import test from 'node:test'
import assert from 'node:assert/strict'
import { CHROME_CLASSES, isChromeClassName } from '../src/lib/visualTree.ts'

test('chrome classes are recognized', () => {
  for (const cls of CHROME_CLASSES) assert.equal(isChromeClassName(cls), true)
  assert.equal(isChromeClassName('code-block-actions'), true)
  assert.equal(isChromeClassName('code-block-lang'), true)
  assert.equal(isChromeClassName('code-line-number'), true)
  assert.equal(isChromeClassName('foo bar'), false)
  assert.equal(isChromeClassName('prose code-block-lang'), true)
})
