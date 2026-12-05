import test from 'node:test'
import assert from 'node:assert/strict'
import {
  applyCodeSourcePrefix, caretOffsetForCodeLine, codeSourceAt, planCodeSourceEdit, splitCodeSourcePrefix,
} from '../src/lib/codeSourceEditor.ts'

const content = '# Title\n\n```ts\nconst a = 1\n```\n\nAfter'

test('codeSourceAt returns the exact fenced source for a block range', () => {
  const view = codeSourceAt(content, { start: 3, end: 6 })
  assert.equal(view?.source, '```ts\nconst a = 1\n```')
  assert.equal(view?.from, 9)
  assert.equal(view?.to, 30)
})

test('codeSourceAt rejects missing and out-of-range blocks', () => {
  assert.equal(codeSourceAt(content, null), null)
  assert.equal(codeSourceAt(content, { start: 0, end: 2 }), null)
  assert.equal(codeSourceAt(content, { start: 3, end: 99 }), null)
})

test('planCodeSourceEdit replaces the block and tracks its new line range', () => {
  const plan = planCodeSourceEdit(content, { start: 3, end: 6 }, '```ts\nconst a = 2\nconst b = 3\n```')
  assert.ok(plan)
  assert.equal(plan.from, 9)
  assert.equal(plan.to, 30)
  assert.equal(plan.insert, '```ts\nconst a = 2\nconst b = 3\n```')
  assert.equal(plan.blockStart, 3)
  assert.equal(plan.blockEnd, 6)
  assert.deepEqual(plan.nextRange, { start: 3, end: 7 })
})

test('planCodeSourceEdit returns null when the source is unchanged or the range is invalid', () => {
  assert.equal(planCodeSourceEdit(content, { start: 3, end: 6 }, '```ts\nconst a = 1\n```'), null)
  assert.equal(planCodeSourceEdit(content, { start: 3, end: 99 }, 'x'), null)
})

test('caretOffsetForCodeLine lands at the end of the clicked code line', () => {
  const source = '```js\nlet a = 1\nlet b = 2\n```'
  assert.equal(caretOffsetForCodeLine(source, 0), 15)
  assert.equal(caretOffsetForCodeLine(source, 1), 25)
  // 越界的行号夹到最后一行正文
  assert.equal(caretOffsetForCodeLine(source, 99), 25)
})

test('caretOffsetForCodeLine handles an empty body between the fences', () => {
  assert.equal(caretOffsetForCodeLine('```\n```', 0), 4)
  assert.equal(caretOffsetForCodeLine('```js\n\n```', 0), 6)
})

test('caretOffsetForCodeLine without a fence returns the start', () => {
  assert.equal(caretOffsetForCodeLine('plain', 0), 0)
})

test('nested code source prefixes round-trip', () => {
  const quote = splitCodeSourcePrefix('> ```js\n> const x = 1\n> ```')
  assert.equal(quote.prefix, '> ')
  assert.equal(quote.body, '```js\nconst x = 1\n```')
  assert.equal(applyCodeSourcePrefix(quote.body, quote.prefix), '> ```js\n> const x = 1\n> ```')

  const list = splitCodeSourcePrefix('  ```js\n  const x = 1\n  ```')
  assert.equal(list.prefix, '  ')
  assert.equal(list.body, '```js\nconst x = 1\n```')

  const top = splitCodeSourcePrefix('```js\nconst x = 1\n```')
  assert.equal(top.prefix, '')
  assert.equal(top.body, '```js\nconst x = 1\n```')
})
