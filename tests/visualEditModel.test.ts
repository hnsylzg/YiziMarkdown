import test from 'node:test'
import assert from 'node:assert/strict'
import { mergeBlockMarkdown, mergeJoinGap } from '../src/lib/visualEditModel.ts'

test('merges adjacent block markdown without doubling whitespace', () => {
  assert.equal(mergeBlockMarkdown('Hello', ' world'), 'Hello world')
  assert.equal(mergeBlockMarkdown('Hello\n', '\nworld'), 'Hello world')
  assert.equal(mergeBlockMarkdown('', 'world'), 'world')
  assert.equal(mergeBlockMarkdown('hello', ''), 'hello')
})

test('merging a heading into the previous block drops its line-start prefix', () => {
  assert.equal(mergeBlockMarkdown('prev', '## Heading'), 'prev Heading')
  assert.equal(mergeBlockMarkdown('prev', '## Heading', 0), 'prevHeading')
})

test('mergeJoinGap adds a space only between ASCII word characters', () => {
  assert.equal(mergeJoinGap('Hello', 'world'), 1)
  assert.equal(mergeJoinGap('你好', '世界'), 0)
  assert.equal(mergeJoinGap('hello', '，世界'), 0)
  assert.equal(mergeJoinGap('hello ', 'world'), 1)
  assert.equal(mergeJoinGap('', 'world'), 0)
})
