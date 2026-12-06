/**
 * mermaidSource.test.ts — Mermaid 源码兼容预处理。
 *
 * Mermaid 11 的 architecture-beta 词法器只接受 `[\w ]+` 或带引号的标题；
 * 未加引号的中文 / 连字符标题会直接 Lexer error。这里把标题补成双引号，
 * 文档源码保持不变，只影响送去 render 的字符串。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { normalizeMermaidSource } from '../src/lib/mermaidSource.ts'

const ARCH = [
  'architecture-beta',
  '    group api(cloud)[API]',
  '',
  '    service db(database)[数据库] in api',
  '    service disk1(disk)[存储] in api',
  '    service server(server)[服务器] in api',
  '',
  '    db:L -- R:server',
].join('\n')

test('architecture-beta: 未加引号的中文标题自动补引号', () => {
  const out = normalizeMermaidSource(ARCH)
  assert.ok(out.includes('service db(database)["数据库"] in api'), out)
  assert.ok(out.includes('service disk1(disk)["存储"] in api'), out)
  assert.ok(out.includes('service server(server)["服务器"] in api'), out)
})

test('architecture-beta: 中文 group 标题同样补引号', () => {
  const src = ['architecture-beta', '    group api(cloud)[云端]', '    service db(database)[DB] in api'].join('\n')
  const out = normalizeMermaidSource(src)
  assert.ok(out.includes('group api(cloud)["云端"]'), out)
  // 纯 ASCII 标题保持原样，不加多余引号
  assert.ok(out.includes('service db(database)[DB] in api'), out)
})

test('architecture-beta: 已带引号的标题不重复包裹', () => {
  const src = [
    'architecture-beta',
    '    service db(database)["数据库"] in api',
    "    service web(server)['网页'] in api",
  ].join('\n')
  assert.equal(normalizeMermaidSource(src), src)
})

test('architecture-beta: 带空格与 ASCII 符号的标题保持原样', () => {
  const src = [
    'architecture-beta',
    '    service db(database)[Main Database] in api',
    '    service api(server)[API_2]',
  ].join('\n')
  assert.equal(normalizeMermaidSource(src), src)
})

test('architecture-beta: 连字符等词法器不接受的标题也会补引号', () => {
  const src = ['architecture-beta', '    service db(database)[my-db] in api'].join('\n')
  assert.ok(normalizeMermaidSource(src).includes('service db(database)["my-db"] in api'))
})

test('architecture-beta: 行尾注释与缩进保留', () => {
  const src = ['architecture-beta', '  service db(database)[数据库] in api %% 主库'].join('\n')
  const out = normalizeMermaidSource(src)
  assert.ok(out.includes('  service db(database)["数据库"] in api %% 主库'), out)
})

test('非 architecture-beta 图表原样返回', () => {
  const src = ['flowchart TD', '    A[开始] --> B[结束]'].join('\n')
  assert.equal(normalizeMermaidSource(src), src)
})

test('标题里的双引号与反斜杠会被转义', () => {
  const src = ['architecture-beta', '    service q(disk)["a"b\\c] in api'].join('\n')
  const out = normalizeMermaidSource(src)
  assert.ok(out.includes('["\\"a\\"b\\\\c"]'), out)
})
