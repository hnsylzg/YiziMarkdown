import test from 'node:test'
import assert from 'node:assert/strict'
import { mergeBlockMarkdown, splitBlockMarkdown } from '../src/lib/visualEditModel.ts'

test('splits a paragraph at a plain-text offset', () => {
  assert.deepEqual(splitBlockMarkdown('Hello world', 5), ['Hello', ' world'])
  assert.deepEqual(splitBlockMarkdown('Hello', 0), ['', 'Hello'])
  assert.deepEqual(splitBlockMarkdown('Hello', 5), ['Hello', ''])
})

test('splitting a heading keeps the prefix on the first part only', () => {
  assert.deepEqual(splitBlockMarkdown('# Title', 7), ['# Title', ''])
  assert.deepEqual(splitBlockMarkdown('## Hello world', 9), ['## Hello', ' world'])
  assert.deepEqual(splitBlockMarkdown('# Title', 0), ['', '# Title'] as unknown as [string, string])
})

test('merges adjacent block markdown without doubling whitespace', () => {
  assert.equal(mergeBlockMarkdown('Hello', ' world'), 'Hello world')
  assert.equal(mergeBlockMarkdown('Hello\n', '\nworld'), 'Hello world')
  assert.equal(mergeBlockMarkdown('', 'world'), 'world')
  assert.equal(mergeBlockMarkdown('hello', ''), 'hello')
})
