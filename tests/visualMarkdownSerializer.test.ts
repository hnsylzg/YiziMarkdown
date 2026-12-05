import test from 'node:test'
import assert from 'node:assert/strict'
import { serializeInline } from '../src/lib/visualMarkdownSerializer.ts'
import type { VisualNode } from '../src/lib/visualTree.ts'

const t = (text: string): VisualNode => ({ type: 'text', text })
const el = (
  tag: string,
  children: VisualNode[],
  attrs: Record<string, string> = {},
): VisualNode => ({ type: 'element', tag, attrs, children })

test('plain text escapes Markdown punctuation', () => {
  assert.equal(serializeInline([t('a *b* [c]')]), 'a \\*b\\* \\[c\\]')
})

test('strong/em/del/code serialize with Markdown markers', () => {
  assert.equal(serializeInline([el('strong', [t('a')])]), '**a**')
  assert.equal(serializeInline([el('em', [t('b')])]), '*b*')
  assert.equal(serializeInline([el('del', [t('c')])]), '~~c~~')
  assert.equal(serializeInline([el('code', [t('x ` y')])]), '``x ` y``')
})

test('links, images, and hard breaks serialize', () => {
  assert.equal(
    serializeInline([el('a', [t('label')], { href: 'https://x.y' })]),
    '[label](https://x.y)',
  )
  assert.equal(
    serializeInline([el('img', [], { src: 'a.png', alt: 'pic' })]),
    '![pic](a.png)',
  )
  assert.equal(serializeInline([t('a'), el('br', []), t('b')]), 'a  \nb')
})

test('sup/sub/mark serialize to custom inline syntax', () => {
  assert.equal(serializeInline([el('sup', [t('2')])]), '^2^')
  assert.equal(serializeInline([el('sub', [t('n')])]), '~n~')
  assert.equal(serializeInline([el('mark', [t('hi')])]), '==hi==')
})

test('nodes with data-md-source keep the original Markdown', () => {
  assert.equal(
    serializeInline([el('span', [t('rendered')], { 'data-md-source': '^x^' })]),
    '^x^',
  )
})

// ---------- block serializer ----------

import { serializeVisualBlock } from '../src/lib/visualMarkdownSerializer.ts'

test('paragraphs and headings serialize', () => {
  assert.equal(serializeVisualBlock(el('p', [t('hello')])), 'hello')
  assert.equal(serializeVisualBlock(el('h2', [t('Title')])), '## Title')
})

test('unordered and ordered lists serialize', () => {
  const ul = el('ul', [
    el('li', [el('p', [t('a')])]),
    el('li', [el('p', [t('b')])]),
  ])
  assert.equal(serializeVisualBlock(ul), '- a\n- b')
  const ol = el('ol', [
    el('li', [t('one')]),
    el('li', [t('two')]),
  ])
  assert.equal(serializeVisualBlock(ol), '1. one\n2. two')
})

test('task lists preserve checked state', () => {
  const item = (checked: boolean, text: string) => el('li', [
    el('p', [el('label', [
      el('input', [], { type: 'checkbox', class: 'task-list-item-checkbox', ...(checked ? { checked: '' } : {}) }),
      t(` ${text}`),
    ])]),
  ], { class: 'task-list-item enabled' })
  const ul = el('ul', [item(false, 'todo'), item(true, 'done')], { class: 'contains-task-list' })
  assert.equal(serializeVisualBlock(ul), '- [ ] todo\n- [x] done')
})

test('blockquotes and alerts serialize', () => {
  const quote = el('blockquote', [
    el('p', [t('quote'), el('br', []), t('second')]),
  ])
  assert.equal(serializeVisualBlock(quote), '> quote\n> second')

  const alert = el('blockquote', [
    el('p', [t('Note')], { class: 'md-alert-title' }),
    el('p', [t('body')]),
  ], { class: 'md-alert md-alert-note' })
  assert.equal(serializeVisualBlock(alert), '> [!NOTE]\n> body')

  const multi = el('blockquote', [
    t('\n'), el('p', [t('a')]), t('\n'), el('p', [t('b')]), t('\n'),
  ])
  assert.equal(serializeVisualBlock(multi), '> a\n> \n> b')
})

test('code fences keep language and text', () => {
  const pre = el('pre', [
    el('code', [
      el('span', [t('const')], { class: 'hljs-keyword' }),
      t(' x = 1'),
    ]),
  ], { class: 'hljs', 'data-lang': 'js' })
  assert.equal(serializeVisualBlock(pre), '```js\nconst x = 1\n```')
})

test('tables serialize to GFM', () => {
  const table = el('table', [
    el('thead', [el('tr', [el('th', [t('a')]), el('th', [t('b')])])]),
    el('tbody', [el('tr', [el('td', [t('1')]), el('td', [t('2')])])]),
  ])
  assert.equal(serializeVisualBlock(table), '| a | b |\n| --- | --- |\n| 1 | 2 |')
})

test('horizontal rules serialize', () => {
  assert.equal(serializeVisualBlock(el('hr', [])), '---')
})
