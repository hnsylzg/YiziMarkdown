import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  zenAllowedForLayout,
  zenEdgeRegionAt,
  pointInRect,
  shouldExitZenOnEscape,
  zenScrollbarRight,
  pickScrollPaneIndex,
  shouldSwitchScrollTarget,
  ZEN_TIMING,
  zenEnterTotalMs,
  zenExitTotalMs,
} from '../src/lib/zenMode.ts'

test('禅模式只服务单栏：源码/可视化可用，并列与旧值不可用', () => {
  assert.equal(zenAllowedForLayout('source'), true)
  assert.equal(zenAllowedForLayout('visual'), true)
  assert.equal(zenAllowedForLayout('split'), false)
  assert.equal(zenAllowedForLayout('preview'), false)
  assert.equal(zenAllowedForLayout(undefined), false)
  assert.equal(zenAllowedForLayout('unknown'), false)
})

test('边缘命中：四边都在热区内才唤醒，且角落按上下优先', () => {
  const W = 1200
  const H = 800
  assert.equal(zenEdgeRegionAt(600, 3, W, H), 'top')
  assert.equal(zenEdgeRegionAt(600, H - 3, W, H), 'bottom')
  assert.equal(zenEdgeRegionAt(3, 400, W, H), 'left')
  assert.equal(zenEdgeRegionAt(W - 3, 400, W, H), 'right')
  assert.equal(zenEdgeRegionAt(600, 400, W, H), null)
  // 左上角：先判 top（避免贴顶边时误判成侧栏）
  assert.equal(zenEdgeRegionAt(2, 2, W, H), 'top')
  // 右下角：先判 bottom
  assert.equal(zenEdgeRegionAt(W - 2, H - 2, W, H), 'bottom')
  // 越界输入不应抛出
  assert.equal(zenEdgeRegionAt(Number.NaN, 10, W, H), null)
})

test('已在唤回区内穿梭时保持（带容差）', () => {
  const rect = { top: 0, left: 0, right: 260, bottom: 800 }
  assert.equal(pointInRect(130, 400, rect), true)
  assert.equal(pointInRect(264, 400, rect), true)   // 4px 容差
  assert.equal(pointInRect(300, 400, rect), false)
  assert.equal(pointInRect(130, -2, rect), true)    // 顶边出发时的小抖动
})

test('Esc 优先级：输入法组合与浮层都会拦住退出', () => {
  assert.equal(shouldExitZenOnEscape({ imeComposing: false, overlayOpen: false }), true)
  assert.equal(shouldExitZenOnEscape({ imeComposing: true, overlayOpen: false }), false)
  assert.equal(shouldExitZenOnEscape({ imeComposing: false, overlayOpen: true }), false)
  assert.equal(shouldExitZenOnEscape({ imeComposing: true, overlayOpen: true }), false)
})

test('动画时序：消失顺序为 面板 → 工具栏 → Tab 栏 → 状态栏，回归反向', () => {
  assert.ok(ZEN_TIMING.fold > 0)
  // 进入禅（消失）
  assert.equal(ZEN_TIMING.enterPanelDelay, 0)
  assert.ok(ZEN_TIMING.enterToolbarDelay > ZEN_TIMING.enterPanelDelay)
  assert.ok(ZEN_TIMING.enterTabbarDelay > ZEN_TIMING.enterToolbarDelay)
  assert.ok(ZEN_TIMING.enterStatusDelay > ZEN_TIMING.enterTabbarDelay)
  // 退出禅（回归）—— 与消失反向
  assert.equal(ZEN_TIMING.exitStatusDelay, 0)
  assert.ok(ZEN_TIMING.exitTabbarDelay > ZEN_TIMING.exitStatusDelay)
  assert.ok(ZEN_TIMING.exitToolbarDelay > ZEN_TIMING.exitTabbarDelay)
  assert.ok(ZEN_TIMING.exitPanelDelay > ZEN_TIMING.exitToolbarDelay)
  // 唤回比收回快；光晕与滚动条收回都有明确时长
  assert.ok(ZEN_TIMING.awakeIn < ZEN_TIMING.awakeOut)
  assert.ok(ZEN_TIMING.halo >= ZEN_TIMING.fold * 2)
  assert.ok(ZEN_TIMING.scrollLinger < ZEN_TIMING.idleCursor)
  assert.ok(ZEN_TIMING.edge > 0 && ZEN_TIMING.edge < 20)
})

test('进出场总时长：滚动条等"最后才动"的元素按它对齐', () => {
  assert.equal(zenEnterTotalMs, ZEN_TIMING.enterStatusDelay + ZEN_TIMING.fold)
  assert.equal(zenExitTotalMs, ZEN_TIMING.exitPanelDelay + ZEN_TIMING.fold)
  assert.ok(zenEnterTotalMs > ZEN_TIMING.enterToolbarDelay)
  assert.ok(zenExitTotalMs > ZEN_TIMING.exitToolbarDelay)
})

test('滚动条右缘：面板收起时贴窗口右缘，面板可见时回到编辑器右缘', () => {
  // 右侧 AI 面板消隐但占布局：编辑器右缘 1100，窗口 1440
  assert.equal(zenScrollbarRight(1100, 1440, true), 1440)
  // 面板被边缘唤回（可见）：细条回到编辑器右缘，不压在面板上
  assert.equal(zenScrollbarRight(1100, 1440, false), 1100)
  // 面板没开时两者本来就相等，贴边开关不影响结果
  assert.equal(zenScrollbarRight(1440, 1440, true), 1440)
})

test('禅模式下实时模式「页面工作区」一并消隐：只留内容、背景统一', () => {
  const css = readFileSync('src/styles/globals.css', 'utf8')
  // 工作区容器：底色换成正文底色，不再是衍生的 --live-workspace-bg
  const container = /\.app-container\.zen-mode \.cm-editor-container\[data-workspace='true'\]\s*\{([^}]*)\}/.exec(css)
  assert.ok(container, '缺少「zen + workspace」的容器覆盖规则')
  assert.match(container[1], /background:\s*var\(--editor-bg\)/)

  // 纸张页：底色 / 边框 / 圆角全部去掉（只留内容）
  const card = /\.app-container\.zen-mode \.cm-editor-container\[data-workspace='true'\] \.cm-content::before\s*\{([^}]*)\}/.exec(css)
  assert.ok(card, '缺少「zen + workspace」的纸张页覆盖规则')
  assert.match(card[1], /background:\s*transparent/)
  assert.match(card[1], /border-color:\s*transparent/)
  assert.match(card[1], /border-radius:\s*0/)
})

test('自绘滚动条选择可见的编辑栏：收起栏(0 宽)不参与，并排时跟随焦点/当前栏', () => {
  const collapsed = { width: 0, height: 0, open: false, hasFocus: false }
  const source = { width: 600, height: 800, open: true, hasFocus: false }
  const visual = { width: 600, height: 800, open: true, hasFocus: false }

  // 默认可视化单栏：第一个 .cm-scroller 是收起的源码栏，必须跳过
  assert.equal(pickScrollPaneIndex([collapsed, visual]), 1)
  // 源码单栏
  assert.equal(pickScrollPaneIndex([source, collapsed]), 0)
  // 并排且无焦点信息：默认选靠右的可视化栏
  assert.equal(pickScrollPaneIndex([source, visual]), 1)
  // 并排：焦点在源码栏
  assert.equal(pickScrollPaneIndex([{ ...source, hasFocus: true }, visual]), 0)
  // 当前跟踪的目标仍有效时保持不变（用户正在滚动的那一栏）
  assert.equal(pickScrollPaneIndex([source, visual], 0), 0)
  // 当前目标失效（被收起）时重新挑
  assert.equal(pickScrollPaneIndex([collapsed, visual], 0), 1)
  // 尺寸不足 / 未展开的一律不可用
  assert.equal(pickScrollPaneIndex([{ width: 20, height: 800, open: true, hasFocus: false }, collapsed]), -1)
  assert.equal(pickScrollPaneIndex([{ width: 600, height: 800, open: false, hasFocus: false }]), -1)
})

test('并排滚动同步：只有用户真正操作的那一栏才接管滚动条', () => {
  // 指针在栏内（滚轮 / 点滚动条）
  assert.equal(shouldSwitchScrollTarget({ pointerInside: true, hasFocus: false, dragging: false }), true)
  // 键盘滚动：焦点在栏内
  assert.equal(shouldSwitchScrollTarget({ pointerInside: false, hasFocus: true, dragging: false }), true)
  // 另一栏由联动逻辑程序化滚动：指针和焦点都不在它里面，不能抢走滚动条
  assert.equal(shouldSwitchScrollTarget({ pointerInside: false, hasFocus: false, dragging: false }), false)
  // 拖拽细条期间目标锁定，联动滚动不能改变它
  assert.equal(shouldSwitchScrollTarget({ pointerInside: true, hasFocus: true, dragging: true }), false)
})
