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
  assert.equal(serializeInline([t('wow!')]), 'wow!')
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

test('unknown inline HTML is re-emitted instead of flattened', () => {
  assert.equal(serializeInline([el('u', [t('under')])]), '<u>under</u>')
  assert.equal(
    serializeInline([el('kbd', [t('Ctrl')], { style: 'color: red' })]),
    '<kbd style="color: red">Ctrl</kbd>',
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

test('code line wrappers serialize back to multiple lines without ZWSP', () => {
  const line = (number: string, text: string) => el('span', [
    el('span', [t(number)], { class: 'code-line-number' }),
    el('span', [t(text)], { class: 'code-line-content' }),
  ], { class: 'code-line' })
  const pre = el('pre', [
    el('code', [
      line('1', 'const a = 1'),
      line('2', ''),
      line('3', '​'),
      line('4', 'const b = 2'),
    ]),
  ], { class: 'hljs', 'data-lang': 'js' })
  assert.equal(serializeVisualBlock(pre), '```js\nconst a = 1\n\n\nconst b = 2\n```')
})

test('unlabeled code fences do not gain an "auto" language', () => {
  const pre = el('pre', [
    el('code', [el('span', [t('plain')], { class: 'code-line-content' })]),
  ], { class: 'hljs', 'data-lang': 'auto' })
  assert.equal(serializeVisualBlock(pre), '```\nplain\n```')
})

test('code fences grow when the content contains a backtick fence', () => {
  const pre = el('pre', [
    el('code', [
      el('span', [el('span', [t('```')], { class: 'code-line-content' })], { class: 'code-line' }),
      el('span', [el('span', [t('x')], { class: 'code-line-content' })], { class: 'code-line' }),
    ]),
  ], { class: 'hljs', lang: 'text' })
  assert.equal(serializeVisualBlock(pre), '````\n```\nx\n````')
})

test('blockquotes recurse into nested block structures', () => {
  const quote = el('blockquote', [
    el('p', [t('intro')]),
    el('ul', [
      el('li', [el('p', [t('a')])]),
      el('li', [el('p', [t('b')])]),
    ]),
  ])
  assert.equal(serializeVisualBlock(quote), '> intro\n> \n> - a\n> - b')
})

test('alerts recurse into nested block structures', () => {
  const alert = el('blockquote', [
    el('p', [t('Note')], { class: 'md-alert-title' }),
    el('p', [t('body')]),
    el('ul', [el('li', [el('p', [t('a')])])]),
  ], { class: 'md-alert md-alert-note' })
  assert.equal(serializeVisualBlock(alert), '> [!NOTE]\n> body\n> \n> - a')
})

test('nested lists keep structure and correct indentation', () => {
  const nestedUl = el('ul', [el('li', [el('p', [t('child')])])])
  const ul = el('ul', [el('li', [el('p', [t('parent')]), nestedUl])])
  assert.equal(serializeVisualBlock(ul), '- parent\n  - child')

  const nestedOl = el('ol', [el('li', [el('p', [t('child')])])])
  const ol = el('ol', [el('li', [el('p', [t('parent')]), nestedOl])])
  assert.equal(serializeVisualBlock(ol), '1. parent\n   1. child')
})

test('task list items keep nested lists', () => {
  const nested = el('ul', [el('li', [el('p', [t('child')])])])
  const li = el('li', [
    el('p', [el('label', [
      el('input', [], { type: 'checkbox', class: 'task-list-item-checkbox' }),
      t(' parent'),
    ])]),
    nested,
  ], { class: 'task-list-item enabled' })
  const ul = el('ul', [li], { class: 'contains-task-list' })
  assert.equal(serializeVisualBlock(ul), '- [ ] parent\n  - child')
})

test('tables serialize to GFM and preserve alignment', () => {
  const table = el('table', [
    el('thead', [el('tr', [
      el('th', [t('a')], { style: 'text-align: center' }),
      el('th', [t('b')], { style: 'text-align: right' }),
      el('th', [t('c')]),
    ])]),
    el('tbody', [el('tr', [el('td', [t('1')]), el('td', [t('2')]), el('td', [t('3')])])]),
  ])
  assert.equal(
    serializeVisualBlock(table),
    '| a | b | c |\n| :---: | ---: | --- |\n| 1 | 2 | 3 |',
  )
})

test('table cells escape pipes inside code spans', () => {
  const table = el('table', [
    el('thead', [el('tr', [el('th', [t('a')])])]),
    el('tbody', [el('tr', [el('td', [el('code', [t('x|y')])])])]),
  ])
  assert.equal(serializeVisualBlock(table), '| a |\n| --- |\n| `x\\|y` |')
})

test('horizontal rules serialize', () => {
  assert.equal(serializeVisualBlock(el('hr', [])), '---')
})
