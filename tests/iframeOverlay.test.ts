/**
 * iframeOverlay.ts 的纯函数测试。
 *
 * 背景：CodeMirror 回收视口外的 widget 时会销毁其 DOM；iframe 一旦离开
 * 文档（移出再插回、甚至只是换父节点）就会重新加载播放器 —— 用户看到
 * 「视频停了，滚回去又自动播放」。修复方式是把 iframe 常驻在一个随滚动
 * 容器一起滚动的覆盖层里，widget 里只留占位槽。
 *
 * 这里钉住坐标换算：槽的视口矩形 → 覆盖层内坐标（含滚动偏移）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { iframeOverlayKey, slotToLayerRect } from '../src/lib/iframeOverlay.ts'

test('slotToLayerRect：未滚动时等于相对滚动容器的偏移', () => {
  const slot = { left: 120, top: 300, width: 480, height: 270 }
  const scroller = { left: 20, top: 50, width: 800, height: 600 }
  assert.deepEqual(slotToLayerRect(slot, scroller, 0), {
    left: 100,
    top: 250,
    width: 480,
    height: 270,
  })
})

test('slotToLayerRect：纵向坐标加上 scrollTop（覆盖层随内容滚动）', () => {
  const slot = { left: 120, top: 300, width: 480, height: 270 }
  const scroller = { left: 20, top: 50, width: 800, height: 600 }
  assert.deepEqual(slotToLayerRect(slot, scroller, 1200), {
    left: 100,
    top: 1450,
    width: 480,
    height: 270,
  })
})

test('slotToLayerRect：横向坐标加上 scrollLeft', () => {
  const slot = { left: 120, top: 300, width: 480, height: 270 }
  const scroller = { left: 20, top: 50, width: 800, height: 600 }
  assert.equal(slotToLayerRect(slot, scroller, 0, 40).left, 140)
})

test('iframeOverlayKey：同 src 不同位置 / 序号必须是不同的 key（各自独立的播放器）', () => {
  const a = iframeOverlayKey('inline', 10, 0, 'https://player.bilibili.com/x')
  const b = iframeOverlayKey('inline', 20, 0, 'https://player.bilibili.com/x')
  const c = iframeOverlayKey('block', 10, 0, 'https://player.bilibili.com/x')
  const d = iframeOverlayKey('block', 10, 1, 'https://player.bilibili.com/x')
  assert.equal(new Set([a, b, c, d]).size, 4)
  assert.equal(a, iframeOverlayKey('inline', 10, 0, 'https://player.bilibili.com/x'), '相同输入必须稳定')
})