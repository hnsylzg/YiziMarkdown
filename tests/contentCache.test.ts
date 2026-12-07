/**
 * contentCache.ts 的测试。
 *
 * 实时模式每次滚动让 HTML 块重新进入视口时，都会重新执行 markdown-it
 * 二次渲染 + DOMPurify 清洗。这两步是纯函数，结果只取决于输入内容，
 * 按内容缓存可以显著减少滚动时的主线程工作（卡顿会让 CM 的测量循环
 * 更容易超限，表现为回弹 / 空白）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createContentCache } from '../src/lib/contentCache.ts'

test('同一个 key 只计算一次', () => {
  const cache = createContentCache<number>(10)
  let calls = 0
  const factory = () => { calls++; return 42 }
  assert.equal(cache.get('a', factory), 42)
  assert.equal(cache.get('a', factory), 42)
  assert.equal(calls, 1)
})

test('不同 key 各自缓存', () => {
  const cache = createContentCache<string>(10)
  assert.equal(cache.get('a', () => 'A'), 'A')
  assert.equal(cache.get('b', () => 'B'), 'B')
  assert.equal(cache.get('a', () => 'X'), 'A')
  assert.equal(cache.size, 2)
})

test('超过上限时淘汰最久未使用的条目', () => {
  const cache = createContentCache<number>(2)
  cache.get('a', () => 1)
  cache.get('b', () => 2)
  cache.get('c', () => 3) // 淘汰 a
  assert.equal(cache.size, 2)
  let recomputed = false
  assert.equal(cache.get('a', () => { recomputed = true; return 9 }), 9)
  assert.equal(recomputed, true, 'a 已被淘汰，应重新计算')
  assert.equal(cache.get('c', () => 0), 3, 'c 仍在缓存中')
})

test('重新访问会刷新使用顺序（LRU）', () => {
  const cache = createContentCache<number>(2)
  cache.get('a', () => 1)
  cache.get('b', () => 2)
  cache.get('a', () => 0) // a 变为最近使用
  cache.get('c', () => 3) // 应淘汰 b
  assert.equal(cache.get('a', () => -1), 1, 'a 还在（最近使用过）')
  let bRecomputed = false
  cache.get('b', () => { bRecomputed = true; return 2 })
  assert.equal(bRecomputed, true, 'b 已被淘汰，应重新计算')
})

test('clear 清空缓存', () => {
  const cache = createContentCache<number>(10)
  cache.get('a', () => 1)
  cache.clear()
  assert.equal(cache.size, 0)
  assert.equal(cache.get('a', () => 2), 2)
})

test('peek：只读取不计算；未命中返回 undefined', () => {
  const cache = createContentCache<number>(10)
  assert.equal(cache.peek('a'), undefined)
  cache.get('a', () => 1)
  assert.equal(cache.peek('a'), 1)
  assert.equal(cache.size, 1, 'peek 不应写入')
})

test('set：直接写入，之后 get 不再调用 factory', () => {
  const cache = createContentCache<number>(10)
  cache.set('a', 7)
  let called = false
  assert.equal(cache.get('a', () => { called = true; return 1 }), 7)
  assert.equal(called, false)
  assert.equal(cache.size, 1)
})