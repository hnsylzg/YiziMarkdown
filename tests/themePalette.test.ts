/**
 * 代码块底色明暗判断（`src/lib/themePalette.ts` 的纯函数部分）。
 *
 * 代码块内的选区 / 当前行要按**代码块自己**的底色选浅色还是深色：
 * forest 亮色模式下代码块是深青底，而整体页面是浅色。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { isDarkBackground } from '../src/lib/themePalette.ts'

test('深色代码块底色判定为深色（forest 亮色模式的深青底）', () => {
  assert.equal(isDarkBackground('#003444'), true)
  assert.equal(isDarkBackground('#0a252b'), true)
  assert.equal(isDarkBackground('#1e1e1e'), true)
})

test('浅色代码块底色判定为浅色', () => {
  assert.equal(isDarkBackground('#ffffff'), false)
  assert.equal(isDarkBackground('#f4f8f7'), false)
  assert.equal(isDarkBackground('#f5f5f5'), false)
})

test('半透明代码底先合成到页面底色再判断', () => {
  // 浅色主题：一层很淡的黑叠在白底上，仍是浅色
  assert.equal(isDarkBackground('rgba(0, 0, 0, 0.06)', '#ffffff'), false)
  // 暗色主题：一层很淡的白叠在深底上，仍是深色
  assert.equal(isDarkBackground('rgba(255, 255, 255, 0.06)', '#1e1e1e'), true)
})

test('无法解析的颜色不误判为深色', () => {
  assert.equal(isDarkBackground('color-mix(in srgb, red 10%, blue)'), false)
})
