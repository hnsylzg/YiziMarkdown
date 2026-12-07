/**
 * ZenScrollIndicator — 禅模式下的自绘滚动条。
 *
 * 为什么不用原生滚动条：
 *   · Linux 的 WebKitGTK 用 overlay 滚动条，只在滚动瞬间闪一下，**鼠标移动不唤出**；
 *   · 改成经典滚动条会占 8px 宽度 —— 一旦隐藏就会出现「正文横向位移」，违背禅模式的铁律。
 *   所以这里画一条**固定定位的细条**：不占布局、不推动正文，显隐完全由我们控制：
 *   鼠标动（App 的 zenScrollVisible）/ 正在滚动 / 悬停或拖动时出现，其余时间完全隐形。
 *
 * 交互：可以直接拖动细条滚动（触摸板用户也能用）；不抢编辑器焦点。
 */
import { useEffect, useRef, useState } from 'react'
import {
  zenScrollbarRight,
  pickScrollPaneIndex,
  shouldSwitchScrollTarget,
  type ScrollPaneCandidate,
} from '../lib/zenMode'

interface Geometry {
  /** 细条左边缘（视口坐标） */
  left: number
  /** 细条上边缘（视口坐标） */
  top: number
  /** 细条高度 */
  height: number
  /** 轨道上下端 */
  trackTop: number
  trackHeight: number
  /** 可滚动距离 */
  maxScroll: number
}

interface ZenScrollIndicatorProps {
  /** 鼠标刚动过（禅模式里由 App 维护的 1.4s 窗口） */
  active: boolean
  /** 进出场动画期间：完全不渲染（动画全程隐藏滚动条） */
  suppressed?: boolean
  /**
   * 右侧 AI 面板被禅模式「消隐」但仍占布局：细条改贴窗口右缘，
   * 不再悬在编辑器与窗口之间的空白里（面板被边缘唤回时传 false）。
   */
  stickRight?: boolean
}

export default function ZenScrollIndicator({ active, suppressed = false, stickRight = false }: ZenScrollIndicatorProps) {
  const [geom, setGeom] = useState<Geometry | null>(null)
  const [dragging, setDragging] = useState(false)
  const [hovering, setHovering] = useState(false)
  const [scrolling, setScrolling] = useState(false)
  /** 指针贴近滚动条区域（像原生 overlay 那样，靠近即显形） */
  const [nearEdge, setNearEdge] = useState(false)
  const scrollerRef = useRef<HTMLElement | null>(null)
  /** 最近一次指针位置：用于区分「用户滚动」和并排联动的程序化滚动 */
  const pointerRef = useRef<{ x: number; y: number } | null>(null)
  const geomRef = useRef<Geometry | null>(null)
  const dragRef = useRef<{ startY: number; startScroll: number } | null>(null)
  const scrollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const nearTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  /** 最新测量函数：让「贴边开关」切换时立刻重排，不必等 resize */
  const measureRef = useRef<() => void>(() => {})
  const stickRightRef = useRef(stickRight)
  stickRightRef.current = stickRight

  // 找到编辑器滚动容器并持续测量（滚动 / 窗口尺寸 / 内容高度变化都会影响细条位置）
  useEffect(() => {
    const measure = () => {
      const el = scrollerRef.current
      if (!el) {
        setGeom(null)
        return
      }
      const rect = el.getBoundingClientRect()
      if (rect.height < 40 || rect.width < 80) {
        setGeom(null)
        return
      }
      const maxScroll = Math.max(0, el.scrollHeight - el.clientHeight)
      const trackTop = rect.top + 8
      const trackHeight = Math.max(40, rect.height - 16)
      const thumbHeight = Math.max(
        28,
        Math.round(trackHeight * (el.clientHeight / Math.max(1, el.scrollHeight))),
      )
      const ratio = maxScroll > 0 ? el.scrollTop / maxScroll : 0
      const right = zenScrollbarRight(rect.right, window.innerWidth, stickRightRef.current)
      const next: Geometry = {
        left: right - 6,
        top: trackTop + ratio * (trackHeight - thumbHeight),
        height: thumbHeight,
        trackTop,
        trackHeight,
        maxScroll,
      }
      geomRef.current = next
      setGeom(next)
    }
    measureRef.current = measure

    let ro: ResizeObserver | null = null
    let boundEls: HTMLElement[] = []

    const describe = (el: HTMLElement): ScrollPaneCandidate => {
      const rect = el.getBoundingClientRect()
      const pane = el.closest('.editor-pane')
      return {
        width: rect.width,
        height: rect.height,
        open: !pane || !pane.classList.contains('editor-pane--collapsed'),
        hasFocus: el.contains(document.activeElement),
      }
    }

    const pointedAt = (el: HTMLElement): boolean => {
      const p = pointerRef.current
      if (!p) return false
      const rect = el.getBoundingClientRect()
      return p.x >= rect.left && p.x <= rect.right && p.y >= rect.top && p.y <= rect.bottom
    }

    /**
     * 编辑器可能同时挂载两个 .cm-scroller：收起的源码栏（0×0）排在可视化栏前面，
     * 直接拿第一个会导致测量失败、细条完全不渲染。这里只在可见栏里挑。
     */
    const repick = () => {
      if (scrollerRef.current && boundEls.includes(scrollerRef.current)) {
        const d = describe(scrollerRef.current)
        if (d.open && d.width >= 80 && d.height >= 40) return
      }
      const idx = pickScrollPaneIndex(boundEls.map(describe), -1)
      scrollerRef.current = idx >= 0 ? boundEls[idx] : null
    }

    const onScroll = (e: Event) => {
      const el = e.currentTarget as HTMLElement
      // 并排模式下两栏滚动是联动的：滚动可视化栏会程序化滚动源码栏，
      // 后者也会发 scroll 事件。只有指针/焦点确实在该栏内时才接管细条，
      // 否则滚动到底部会被另一栏的同步滚动抢走。
      const d = describe(el)
      const owns = shouldSwitchScrollTarget({
        pointerInside: pointedAt(el),
        hasFocus: el.contains(document.activeElement),
        dragging: dragRef.current != null,
      })
      if (owns && d.open && d.width >= 80 && d.height >= 40) scrollerRef.current = el
      measure()
      setScrolling(true)
      if (scrollTimerRef.current) clearTimeout(scrollTimerRef.current)
      scrollTimerRef.current = setTimeout(() => setScrolling(false), 900)
    }
    /** 点击/聚焦哪一栏，细条就回到哪一栏 */
    const onFocusIn = (e: Event) => {
      const el = e.currentTarget as HTMLElement
      if (scrollerRef.current === el) return
      const d = describe(el)
      if (!d.open || d.width < 80 || d.height < 40) return
      scrollerRef.current = el
      measure()
    }
    const bind = () => {
      const els = Array.from(document.querySelectorAll<HTMLElement>('.cm-scroller'))
      if (els.length !== boundEls.length || els.some((el, i) => el !== boundEls[i])) {
        for (const el of boundEls) {
          el.removeEventListener('scroll', onScroll)
          el.removeEventListener('focusin', onFocusIn)
        }
        ro?.disconnect()
        ro = new ResizeObserver(() => {
          repick()
          measure()
        })
        for (const el of els) {
          el.addEventListener('scroll', onScroll, { passive: true })
          el.addEventListener('focusin', onFocusIn)
          // 内容增减（打字、插图、折叠）后滚动范围会变；**滚动容器自身**的尺寸变化
          // （拖动 AI 面板、折叠侧栏、窗口缩放）会移动右边缘 —— 不观察它，细条会留在
          // 旧位置，变成一根孤立的滚动条，直到下一次滚动才归位。
          ro.observe(el)
          const content = el.querySelector<HTMLElement>('.cm-content')
          if (content) ro.observe(content)
        }
        boundEls = els
      }
      repick()
      measure()
    }

    // 组件在 App 启动时就挂载，此时编辑器可能还不存在 —— 用 MutationObserver
    // 等 .cm-scroller 出现/被替换（切换文档、切视图都会重建）再绑定。
    let raf = 0
    const sync = () => {
      if (raf) return
      raf = requestAnimationFrame(() => {
        raf = 0
        bind()
      })
    }
    sync()
    const mo = new MutationObserver(sync)
    mo.observe(document.body, { childList: true, subtree: true })
    window.addEventListener('resize', sync)

    return () => {
      mo.disconnect()
      if (raf) cancelAnimationFrame(raf)
      for (const el of boundEls) {
        el.removeEventListener('scroll', onScroll)
        el.removeEventListener('focusin', onFocusIn)
      }
      window.removeEventListener('resize', sync)
      ro?.disconnect()
      if (scrollTimerRef.current) clearTimeout(scrollTimerRef.current)
    }
  }, [])

  // 指针贴近编辑区右缘 → 显形（离开 1s 后消失）；这样"跟随鼠标动作"的感觉和原生一致
  useEffect(() => {
    const onMove = (e: PointerEvent) => {
      pointerRef.current = { x: e.clientX, y: e.clientY }
      const el = scrollerRef.current
      if (!el) return
      const r = el.getBoundingClientRect()
      // 贴边模式（右侧面板被消隐）下细条在窗口右缘，命中区也要跟过去
      const edge = zenScrollbarRight(r.right, window.innerWidth, stickRightRef.current)
      const near = e.clientX >= edge - 56 && e.clientY >= r.top && e.clientY <= r.bottom
      if (!near) return
      setNearEdge(true)
      if (nearTimerRef.current) clearTimeout(nearTimerRef.current)
      nearTimerRef.current = setTimeout(() => setNearEdge(false), 1000)
    }
    window.addEventListener('pointermove', onMove, { passive: true })
    return () => {
      window.removeEventListener('pointermove', onMove)
      if (nearTimerRef.current) clearTimeout(nearTimerRef.current)
    }
  }, [])

  // 面板消隐 / 唤回的切换要立即重排细条：等 resize / 滚动会先悬在错误位置一瞬
  useEffect(() => {
    measureRef.current()
  }, [stickRight])

  // 拖动：按比例改 scrollTop，松手结束（不抢焦点，避免打断输入）
  useEffect(() => {
    if (!dragging) return
    const onMove = (e: PointerEvent) => {
      const g = geomRef.current
      const drag = dragRef.current
      const el = scrollerRef.current
      if (!g || !drag || !el) return
      const span = Math.max(1, g.trackHeight - g.height)
      const delta = (e.clientY - drag.startY) / span
      el.scrollTop = drag.startScroll + delta * g.maxScroll
    }
    const onUp = () => {
      dragRef.current = null
      setDragging(false)
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    return () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
    }
  }, [dragging])

  // 进出场动画期间整体隐藏；没有可滚动距离（短文档）也不画
  if (suppressed || !geom || geom.maxScroll <= 2) return null

  const visible = active || dragging || hovering || scrolling || nearEdge

  return (
    <div
      className={`zen-scroll-indicator${visible ? ' is-visible' : ''}${dragging ? ' is-dragging' : ''}`}
      style={{ left: geom.left, top: geom.top, height: geom.height }}
      onMouseEnter={() => setHovering(true)}
      onMouseLeave={() => setHovering(false)}
      onPointerDown={(e) => {
        e.preventDefault()
        const el = scrollerRef.current
        if (!el) return
        // 点在轨道空白处：先跳过去，再开始拖
        const g = geomRef.current
        if (g && e.clientY < g.top - 4) {
          const span = Math.max(1, g.trackHeight - g.height)
          el.scrollTop = ((e.clientY - g.trackTop) / span) * g.maxScroll
        }
        dragRef.current = { startY: e.clientY, startScroll: el.scrollTop }
        setDragging(true)
      }}
      aria-hidden="true"
    />
  )
}
