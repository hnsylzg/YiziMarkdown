/**
 * zenMode.ts — 禅模式的纯逻辑与常量（无 DOM 依赖，可单测）。
 *
 * 口径（见 README「禅模式」）：
 *   · 禅 = **消隐**，不是塌陷：所有界面构件原地淡出，不改变任何 width/height/grid/
 *     transform，正文列的矩形全程逐像素不变；退出后原样淡回。
 *   · 只适用于**源码 / 实时**编辑；预览、分栏、阅读、演示都不进禅境。
 *   · 边缘唤回：鼠标贴哪条边，哪个区域原地淡回；离开 1.2s 再淡出。
 *   · 错峰 + 淡辉光：面板 → 工具栏 → Tab 栏 → 状态栏（回归时反向），配合一层极淡光晕。
 *
 * 这里只放能被单测的判定：视图白名单、边缘命中、Esc 优先级、动画时序。
 * 真正的淡入淡出在 App.tsx 的状态机与 globals.css。
 */

/** 禅模式只服务单栏（源码或可视化）；判定在 editorLayout.ts 里与布局类型同源 */
export { zenAllowedForLayout } from './editorLayout.ts'

/** 可被边缘唤回的四个区域 */
export type ZenRegion = 'top' | 'left' | 'right' | 'bottom'

/** 边缘命中：先判上下再判左右（角落按上下优先，避免贴着顶边时被判定成侧栏） */
export function zenEdgeRegionAt(
  x: number,
  y: number,
  width: number,
  height: number,
  edge = 8,
): ZenRegion | null {
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null
  if (y <= edge) return 'top'
  if (y >= height - edge) return 'bottom'
  if (x <= edge) return 'left'
  if (x >= width - edge) return 'right'
  return null
}

export interface ZenRect {
  top: number
  left: number
  right: number
  bottom: number
}

/** 指针是否落在某区域矩形内（pad 用来容忍边缘出发后的 1~2px 抖动） */
export function pointInRect(x: number, y: number, rect: ZenRect, pad = 4): boolean {
  return (
    x >= rect.left - pad &&
    x <= rect.right + pad &&
    y >= rect.top - pad &&
    y <= rect.bottom + pad
  )
}

/** Esc 是否该退出禅模式：输入法组合、任何浮层打开时都让位 */
export interface ZenEscapeContext {
  imeComposing: boolean
  overlayOpen: boolean
}

export function shouldExitZenOnEscape(ctx: ZenEscapeContext): boolean {
  if (ctx.imeComposing) return false
  if (ctx.overlayOpen) return false
  return true
}

/**
 * 动画时序（毫秒）。
 *
 * 收折（消失）不是渐隐，而是每个布局块**朝最近的屏幕边收折**（clip-path + 轻微位移，
 * 纯视觉、不改布局），并按"一块一块"的节奏错开：
 *   面板 0 → 工具栏 260 → Tab 栏 520 → 状态栏 760（每块约 360~380ms）
 * 回归是严格的反向：状态栏 0 → Tab 栏 260 → 工具栏 520 → 面板 780。
 */
export const ZEN_TIMING = {
  /** 边缘判定宽度（px）：屏幕四边的热区 */
  edge: 8,
  /** 单个区块的收折 / 展开时长 */
  fold: 380,
  /** 收折（进入禅）的起始延迟 */
  enterPanelDelay: 0,
  enterToolbarDelay: 260,
  enterTabbarDelay: 520,
  enterStatusDelay: 760,
  /** 展开（退出禅）的反向延迟 */
  exitStatusDelay: 0,
  exitTabbarDelay: 260,
  exitToolbarDelay: 520,
  exitPanelDelay: 780,
  /** 面板朝屏幕外滑动的视觉位移（px，transform 不影响布局） */
  foldShift: 18,
  /** 边缘唤回的淡入 / 离开后的淡出 */
  awakeIn: 160,
  awakeOut: 240,
  /** 指针离开唤回区后多久收回 */
  awakeLinger: 1200,
  /** 指针静止多久隐藏 */
  idleCursor: 2000,
  /** 鼠标静止后滚动条重新隐藏 */
  scrollLinger: 1400,
  /** 暗角淡入淡出 */
  vignette: 700,
  /** 进出场的那一层淡光晕（比旧版更明显一档） */
  halo: 1100,
  /** 拖动阈值（与 Toolbar 一致：超过才真正 startDragging，保留双击最大化） */
  dragThreshold: 4,
} as const

/** 进入禅模式的整体时长（最后一块 = 状态栏收起） */
export const zenEnterTotalMs = ZEN_TIMING.enterStatusDelay + ZEN_TIMING.fold
/** 退出禅模式的整体时长（最后一块 = 面板展开） */
export const zenExitTotalMs = ZEN_TIMING.exitPanelDelay + ZEN_TIMING.fold

/**
 * 禅模式滚动条的右缘（视口坐标）。
 *
 * 禅模式是「消隐」而不是「塌陷」：右侧 AI 面板视觉上被 clip 掉，但**布局宽度不变**
 * （正文列全程不动）。此时细条若继续贴编辑器右缘，会悬在屏幕中间、离窗口右边一截。
 * 所以面板处于收起态时把细条贴到窗口右缘；面板被边缘唤回（可见）时回到编辑器右缘，
 * 避免压在面板自己的滚动区域上。
 */
export function zenScrollbarRight(editorRight: number, viewportWidth: number, panelFolded: boolean): number {
  return panelFolded ? viewportWidth : editorRight
}

/** 一个候选滚动容器（编辑器栏）的可见性描述 */
export interface ScrollPaneCandidate {
  width: number
  height: number
  /** 所属栏是否展开（收起的栏仍挂着 DOM，但宽高为 0） */
  open: boolean
  /** 容器内是否包含当前焦点 */
  hasFocus: boolean
}

/**
 * 自绘滚动条应该跟踪哪一栏。
 *
 * 编辑器可能同时挂载两个 `.cm-scroller`（收起的源码栏 + 可视化栏）。收起的栏
 * 宽高为 0，直接测量会失败、细条完全不渲染。优先顺序：
 *  1. 当前正在跟踪且仍可用的栏（用户正在滚动/点击的那一栏）；
 *  2. 包含焦点的栏；
 *  3. 最后一个可用栏（并排时可视化栏在右）。
 * 全部不可用返回 -1。
 */
export function pickScrollPaneIndex(
  candidates: readonly ScrollPaneCandidate[],
  currentIndex = -1,
): number {
  const usable = (c: ScrollPaneCandidate) => c.open && c.width >= 80 && c.height >= 40
  if (currentIndex >= 0 && currentIndex < candidates.length && usable(candidates[currentIndex])) {
    return currentIndex
  }
  const focused = candidates.findIndex((c) => usable(c) && c.hasFocus)
  if (focused >= 0) return focused
  for (let i = candidates.length - 1; i >= 0; i--) {
    if (usable(candidates[i])) return i
  }
  return -1
}

/** 判断某个 scroll 事件是否代表「用户正在操作这一栏」 */
export interface ScrollTargetSwitchContext {
  /** 指针当前是否在该栏矩形内 */
  pointerInside: boolean
  /** 该栏是否包含焦点（键盘滚动） */
  hasFocus: boolean
  /** 是否正在拖拽细条（拖动期间目标锁定） */
  dragging: boolean
}

/**
 * 并排模式下两栏的滚动是联动的：滚动可视化栏会程序化滚动源码栏，源码栏也会
 * 触发 scroll 事件。不能把联动产生的滚动当成用户意图，否则滚动条会中途跳到
 * 另一栏。只有指针在栏内、或焦点在栏内（键盘）的滚动才接管；拖拽期间目标固定。
 */
export function shouldSwitchScrollTarget(ctx: ScrollTargetSwitchContext): boolean {
  if (ctx.dragging) return false
  return ctx.pointerInside || ctx.hasFocus
}

/** 缓动：easeInOutCubic（收折/展开都用它：起步柔和、中段利落、收尾缓缓落定） */
export function easeInOutCubic(t: number): number {
  const x = Math.min(1, Math.max(0, t))
  return x < 0.5 ? 4 * x * x * x / 2 : 1 - Math.pow(-2 * x + 2, 3) / 2
}
