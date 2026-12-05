import { useState, useEffect, useRef, useMemo } from 'react'
import { useSettingsStore } from '../stores/settingsStore'
import { useEditorStore } from '../stores/editorStore'
import { useI18n, translate, getCurrentLang } from '../i18n'
import { renderMarkdown } from '../lib/markdownRenderer'
import { extendMarkdownIt, getMarkdownPluginIds, postRender as pluginPostRender } from '../plugins/registry'
import { postRenderCore } from '../renderers/index'
import { invokeTauri } from '../lib/tauri'
import { resolveLocalImageSrc } from '../lib/localImages'
import { toggleTaskAtLine, isTaskLine } from '../lib/taskList'
import { LINE_NUMBERS_ICON, withCodeLineNumbers } from '../lib/codeBlockLines'
import { createVisualEditor, type VisualCommit, type VisualEditorHandle } from '../lib/visualEditorController'
import { createVisualUndo, type VisualSnapshot } from '../lib/visualUndo'

interface PreviewPaneProps {
  content: string
  currentTheme: string
  onContentChange?: (content: string) => void
  /** 可视化栏的块编辑提交：Editor 负责写回权威的源码视图 */
  onVisualCommit?: (change: VisualCommit) => void
  /** 可视化撤销/重做恢复整篇内容（Editor 写入源码视图） */
  onVisualRestore?: (content: string, blockStart: number) => void
  enabledPlugins?: string[]
  pluginConfigs?: Record<string, Record<string, unknown>>
  onToast?: (message: string) => void
  themeRevision?: number
}

/**
 * 预览代码块「点击改语言」的写回：把 content 中第 sourceLine 行（1 基）开栏
 * info 串的首个 token（语言）替换为 newLang，其余 info 保留。
 * 用 expectedCode 校验目标 fence 的代码体与预览中一致，防止源码已改、
 * 预览未刷新（防抖窗口）时按旧行号误改到别的代码块。
 * 返回新内容；无法安全定位时返回 null。
 */
function setFenceLanguage(
  content: string,
  sourceLine: number,
  newLang: string,
  expectedCode?: string
): string | null {
  const lines = content.split('\n')
  const idx = sourceLine - 1
  const m = lines[idx]?.match(/^(\s{0,3})(`{3,}|~{3,})(.*)$/)
  if (!m) return null
  const fence = m[2]
  const char = fence[0]
  const minLen = fence.length

  if (expectedCode != null) {
    const closing = new RegExp(`^ {0,3}\\${char}{${minLen},}\\s*$`)
    const body: string[] = []
    for (let i = idx + 1; i < lines.length; i++) {
      if (closing.test(lines[i])) break
      body.push(lines[i])
    }
    if (body.join('\n').replace(/\n$/, '') !== expectedCode.replace(/\n$/, '')) return null
  }

  const rest = m[3].trim().split(/\s+/).filter(Boolean).slice(1).join(' ')
  const info = [newLang.trim(), rest].filter(Boolean).join(' ')
  lines[idx] = `${m[1]}${fence}${info ? ' ' + info : ''}`
  return lines.join('\n')
}

function PreviewPane({ content, currentTheme, onContentChange, onVisualCommit, onVisualRestore, enabledPlugins = [], pluginConfigs = {}, onToast, themeRevision = 0 }: PreviewPaneProps) {
  const { t } = useI18n()
  const isDark = useSettingsStore((s) => s.isDark)
  const spellCheck = useSettingsStore((s) => s.spellCheck)
  // 核心渲染器 + 插件就绪状态：变化时触发 markdown 重新渲染
  const pluginsReady = useEditorStore((s: any) => s._pluginsReady)

  // 当前文档所在目录：相对路径图片按它解析（云端文档解析到本地镜像里已下载的图片）。
  // 必须作为图片 effect 的依赖 —— 否则切换 tab 而未重渲染时，
  // 会拿上一个文档的目录去解析，图片指向错误位置。
  const docBaseDir = useEditorStore((s) => {
    const tab = s.tabs.find((t) => t.id === s.activeTabId)
    if (!tab?.filePath) return null
    const sep = Math.max(tab.filePath.lastIndexOf('\\'), tab.filePath.lastIndexOf('/'))
    return sep > 0 ? tab.filePath.substring(0, sep) : null
  })

  // 防抖渲染：150ms 内不重复触发 markdown-it
  const [debouncedContent, setDebouncedContent] = useState(content)
  const debounceTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const surfaceRef = useRef<HTMLDivElement>(null)
  const contentRef = useRef(content)
  contentRef.current = content
  const commitRef = useRef(onVisualCommit)
  commitRef.current = onVisualCommit
  // 可视化栏自己刚提交的内容：不回灌到 debouncedContent，避免重建正在编辑的 DOM。
  // forceVisualRenderRef 用于结构变化/撤销：同样来自可视化栏，但必须重建 DOM。
  const lastVisualContentRef = useRef<string | null>(null)
  const forceVisualRenderRef = useRef(false)
  const controllerRef = useRef<VisualEditorHandle | null>(null)
  const undoRef = useRef(createVisualUndo())
  const activeBlockRef = useRef<{ start: number; end: number } | null>(null)
  const pendingCaretRef = useRef<number | null>(null)
  const restoreRef = useRef(onVisualRestore)
  restoreRef.current = onVisualRestore
  const undoActionRef = useRef<() => void>(() => {})
  const redoActionRef = useRef<() => void>(() => {})
  // 强制重建可视化 DOM（撤销/重做/结构变化）。key 变化会重挂载 contentEditable 节点，
  // 因为恢复后的 HTML 可能与 debouncedContent 相同，React 会跳过属性更新。
  const [renderEpoch, setRenderEpoch] = useState(0)

  useEffect(() => {
    const visual = content === lastVisualContentRef.current
    lastVisualContentRef.current = null
    const force = forceVisualRenderRef.current
    forceVisualRenderRef.current = false
    if (visual && !force) return
    // 外部（源码栏）修改：可视化撤销栈失效，避免撤销时覆盖外部内容
    if (!visual) undoRef.current.clear()
    if (visual && force) {
      // 可视化栏自己的结构变化/撤销：立即重渲染，并重挂载 DOM
      setDebouncedContent(content)
      setRenderEpoch((epoch) => epoch + 1)
      return
    }
    if (debounceTimer.current) clearTimeout(debounceTimer.current)
    debounceTimer.current = setTimeout(() => setDebouncedContent(content), 150)
    return () => { if (debounceTimer.current) clearTimeout(debounceTimer.current) }
  }, [content])
  // 首次立即渲染（不等防抖）
  const isFirstRender = useRef(true)
  if (isFirstRender.current) {
    isFirstRender.current = false
    if (debouncedContent !== content) setDebouncedContent(content)
  }
  // 所有插件只注入一次：旧实现每个插件 push 一个同样的“全部插件”扩展，
  // N 个插件会把扩展重复注入 N 次。
  const pluginExtenders = useMemo(() => {
    const ids = getMarkdownPluginIds(enabledPlugins)
    if (ids.length === 0) return []
    return [(md: any) => extendMarkdownIt(md, ids, pluginConfigs || {})]
  }, [enabledPlugins, pluginConfigs])
  // 核心渲染器（数学公式）未就绪时跳过渲染，避免把公式先渲染成源码。
  const renderedHtml = useMemo(() => {
    if (!pluginsReady) return ''
    return renderMarkdown(debouncedContent, pluginExtenders)
  }, [debouncedContent, pluginExtenders, pluginsReady])
  const containerRef = useRef<HTMLDivElement>(null)

  const currentSnapshot = (): VisualSnapshot => ({
    content: contentRef.current,
    blockStart: activeBlockRef.current?.start ?? 1,
    blockEnd: activeBlockRef.current?.end ?? 2,
    caretTextOffset: 0,
  })

  const applyRestore = (snapshot: VisualSnapshot): void => {
    contentRef.current = snapshot.content
    lastVisualContentRef.current = snapshot.content
    forceVisualRenderRef.current = true
    pendingCaretRef.current = snapshot.blockStart
    restoreRef.current?.(snapshot.content, snapshot.blockStart)
  }

  undoActionRef.current = () => {
    const prev = undoRef.current.undo(currentSnapshot())
    if (prev) applyRestore(prev)
  }
  redoActionRef.current = () => {
    const next = undoRef.current.redo(currentSnapshot())
    if (next) applyRestore(next)
  }

  // contentEditable 控制器：挂在稳定外层容器上，预览 HTML 重建后仍然有效。
  useEffect(() => {
    const root = containerRef.current
    if (!root || !onVisualCommit) return
    const controller = createVisualEditor({
      root,
      getContent: () => contentRef.current,
      commit: (change) => {
        undoRef.current.push({
          content: contentRef.current,
          blockStart: change.blockStart,
          blockEnd: change.blockEnd,
          caretTextOffset: 0,
        })
        const next = contentRef.current.slice(0, change.from) + change.insert + contentRef.current.slice(change.to)
        contentRef.current = next
        lastVisualContentRef.current = next
        if (change.structural) {
          forceVisualRenderRef.current = true
          if (change.caretBlock != null) pendingCaretRef.current = change.caretBlock
        }
        activeBlockRef.current = { start: change.blockStart, end: change.blockEnd }
        commitRef.current?.(change)
      },
      onUndo: () => undoActionRef.current(),
      onRedo: () => redoActionRef.current(),
    })
    controller.attach()
    controllerRef.current = controller
    return () => {
      controller.destroy()
      controllerRef.current = null
    }
  }, [onVisualCommit])

  // 核心后处理始终执行（公式 / Mermaid）；主题或明暗变化时重渲染 Mermaid。
  useEffect(() => {
    const container = containerRef.current
    if (!container || !pluginsReady) return
    postRenderCore(container).catch(() => {})
    if (enabledPlugins.length > 0) {
      pluginPostRender(container, enabledPlugins, pluginConfigs || {}).catch(() => {})
    }
  }, [renderedHtml, renderEpoch, currentTheme, isDark, themeRevision, enabledPlugins, pluginConfigs, pluginsReady])

  // 监听任务列表 checkbox 点击，同步回源码
  useEffect(() => {
    const container = containerRef.current
    if (!container || !onContentChange) return

    const handleClick = (e: Event) => {
      const target = e.target as HTMLInputElement
      if (target.type !== 'checkbox' || !target.closest('.task-list-item')) return

      const li = target.closest('li')
      if (!li) return
      const isChecked = target.checked

      // 首选 data-source-line：渲染器已经把源码行号写在 <li> 上。
      // 不再用 textContent 全等匹配 —— 行内公式经 KaTeX 渲染后文本已经变了，
      // 行内标签/HTML、重复文案、嵌套任务都会匹配失败或串行。
      const hinted = Number(li.getAttribute('data-source-line'))
      let next = hinted > 0 ? toggleTaskAtLine(content, hinted, isChecked) : null
      if (next == null) {
        // 兜底：按任务项在预览中的顺序号，对应源码里的第 N 个任务行
        const items = Array.from(container.querySelectorAll('li.task-list-item'))
        const index = items.indexOf(li)
        if (index >= 0) {
          const taskLines = content.split('\n')
            .map((line, i) => (isTaskLine(line) ? i + 1 : 0))
            .filter((n) => n > 0)
          if (taskLines[index]) next = toggleTaskAtLine(content, taskLines[index], isChecked)
        }
      }
      if (next != null && next !== content) onContentChange(next)
    }

    container.addEventListener('click', handleClick)
    return () => container.removeEventListener('click', handleClick)
  }, [content, onContentChange])

  // 拦截预览中的超链接点击：强制用系统默认浏览器打开，
  // 避免点击后应用内导航变成"无头浏览器"、用户不知道怎么返回。
  useEffect(() => {
    const container = containerRef.current
    if (!container) return
    const handleLinkClick = (e: MouseEvent) => {
      const anchor = (e.target as HTMLElement).closest('a')
      if (!anchor) return
      const href = anchor.getAttribute('href')
      if (!href || href.startsWith('#')) return
      e.preventDefault()
      e.stopPropagation()
      // 解析相对路径为绝对路径
      let url = href
      if (!href.startsWith('http://') && !href.startsWith('https://') && !href.startsWith('file://') && !href.startsWith('mailto:')) {
        const currentFilePath = useEditorStore.getState().currentFilePath()
        if (currentFilePath) {
          // 获取当前文件所在目录
          const lastSep = Math.max(currentFilePath.lastIndexOf('\\'), currentFilePath.lastIndexOf('/'))
          if (lastSep > 0) {
            const dir = currentFilePath.substring(0, lastSep)
            // 处理 ./ 和 ../ 相对路径
            if (href.startsWith('./')) {
              url = dir + '\\' + href.substring(2).replace(/\//g, '\\')
            } else if (href.startsWith('../')) {
              // 逐级向上查找
              const parts = href.split('/')
              let resolvedDir = dir
              for (const part of parts) {
                if (part === '..') {
                  const parentSep = Math.max(resolvedDir.lastIndexOf('\\'), resolvedDir.lastIndexOf('/'))
                  if (parentSep > 0) resolvedDir = resolvedDir.substring(0, parentSep)
                } else if (part !== '.') {
                  resolvedDir = resolvedDir + '\\' + part
                }
              }
              url = resolvedDir
            } else {
              // 直接相对路径（如 docs/readme.md）
              url = dir + '\\' + href.replace(/\//g, '\\')
            }
          }
        }
      }
      invokeTauri('open_url', { url })
    }
    container.addEventListener('click', handleLinkClick)
    return () => container.removeEventListener('click', handleLinkClick)
  }, [])

  // 解析本地图片路径为 data URL（Tauri 环境下）；任何加载失败都回退成 alt 文本
  useEffect(() => {
    const container = containerRef.current
    if (!container) return

    const tauri = (window as any).__TAURI_INTERNALS__
    const canInvoke = !!tauri && typeof tauri.invoke === 'function'

    // 段落里只有图片（没有文字）时按块级排版；css 的 :only-child 不数文本节点，
    // 所以这里显式打标，避免把「文字 + 行内图 + 文字」也当成独占一行。
    container.querySelectorAll('p').forEach((p) => {
      if (!p.querySelector('img')) return
      if ((p.textContent || '').trim()) p.classList.remove('img-para')
      else p.classList.add('img-para')
    })

    const imgs = container.querySelectorAll('img')
    imgs.forEach((img) => {
      const src = img.getAttribute('src') || ''

      const bindFallback = () => {
        if (img.dataset.brokenBound) return
        img.dataset.brokenBound = '1'
        img.addEventListener('error', () => replaceBrokenImage(img), { once: true })
        // 绑定之前就已经失败（缓存命中的破图）也补一次
        if (img.complete && img.naturalWidth === 0) replaceBrokenImage(img)
      }

      const isLocal = !!src && !src.startsWith('http') && !src.startsWith('data:') &&
        !src.startsWith('asset://') && !src.startsWith('blob:')

      if (!canInvoke || !isLocal) {
        bindFallback()
        return
      }

      resolveLocalImageSrc(src, docBaseDir).then((path) => {
        if (!path) { replaceBrokenImage(img); return }
        return tauri.invoke('read_image_base64', { path })
          .then((dataUrl: string) => {
            img.setAttribute('src', dataUrl)
            bindFallback()
          })
      }).catch(() => replaceBrokenImage(img))
    })
  }, [renderedHtml, docBaseDir])

  // 代码块增强：右上角悬浮「换行 / 复制」，右下角可点击编辑的语言标签（Typora 风格）
  useEffect(() => {
    const container = containerRef.current
    if (!container) return

    const codeBlocks = container.querySelectorAll('pre.hljs')
    codeBlocks.forEach((pre) => {
      // 避免重复处理
      if (pre.querySelector('.code-block-actions')) return

      const code = pre.querySelector('code')
      const lang = pre.getAttribute('data-lang') || ''
      // fence 令牌注入的源码行号（1 基），用于把语言修改写回源文档
      const sourceLine = Number(pre.getAttribute('data-source-line') || '0')
      const codeText = code?.textContent || ''
      // 先拆成逻辑行并写行号；行号显隐由根类控制，无需重新渲染
      if (code) code.innerHTML = withCodeLineNumbers(code.innerHTML)

      // 右上角操作区：悬浮显示，不占文档布局
      const actions = document.createElement('div')
      actions.className = 'code-block-actions'
      actions.innerHTML = `
        <button class="code-block-wrap-btn" title="${t('live.toggleWrap')}">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <path d="M3 6h18M3 12h12M3 18h6"/>
          </svg>
        </button>
        <button class="code-block-lines-btn" title="${t('live.toggleLineNumbers')}">${LINE_NUMBERS_ICON}</button>
        <button class="code-block-copy-btn" title="${t('live.copyCode')}">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <rect x="9" y="9" width="13" height="13" rx="2" ry="2"/>
            <path d="M5 15H4a2 2 0 01-2-2V4a2 2 0 012-2h9a2 2 0 012 2v1"/>
          </svg>
        </button>
      `
      pre.appendChild(actions)

      // 复制按钮功能
      const copyBtn = actions.querySelector('.code-block-copy-btn')
      copyBtn?.addEventListener('click', async () => {
        try {
          await navigator.clipboard.writeText(codeText)
          onToast?.(t('editor.copied'))
          copyBtn.innerHTML = `
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <polyline points="20 6 9 17 4 12"/>
            </svg>
          `
          setTimeout(() => {
            copyBtn.innerHTML = `
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                <rect x="9" y="9" width="13" height="13" rx="2" ry="2"/>
                <path d="M5 15H4a2 2 0 01-2-2V4a2 2 0 012-2h9a2 2 0 012 2v1"/>
              </svg>
            `
          }, 1500)
        } catch (err) {
          console.error('复制失败:', err)
        }
      })

      // 换行控制按钮：持久化到全局设置，预览 / 实时 / 下次启动都沿用同一次选择
      const wrapBtn = actions.querySelector('.code-block-wrap-btn')
      wrapBtn?.addEventListener('click', () => {
        const next = !useSettingsStore.getState().codeBlockWrap
        useSettingsStore.getState().setField('codeBlockWrap', next)
      })

      // 行号控制按钮：同样持久化，显隐由根类控制（DOM 已预生成行号）
      const linesBtn = actions.querySelector('.code-block-lines-btn')
      linesBtn?.addEventListener('click', () => {
        const next = !useSettingsStore.getState().codeBlockLineNumbers
        useSettingsStore.getState().setField('codeBlockLineNumbers', next)
      })

      // 右下角语言标签：悬停显现，点击进入行内编辑
      const langLabel = document.createElement('div')
      langLabel.className = 'code-block-lang'
      const langText = lang && lang !== 'auto' ? lang : ''
      // 未标注语言的 fence 走 hljs 自动检测，标签显示 auto
      langLabel.textContent = langText || 'auto'
      if (!langText) langLabel.setAttribute('data-auto', '')
      pre.appendChild(langLabel)

      langLabel.addEventListener('click', () => {
        if (langLabel.querySelector('input')) return
        langLabel.classList.add('editing')
        const input = document.createElement('input')
        input.className = 'code-block-lang-input'
        input.value = langText
        input.setAttribute('spellcheck', 'false')
        langLabel.textContent = ''
        langLabel.appendChild(input)
        input.focus()
        input.select()

        let done = false
        // save=false 为 Esc 取消；提交走 onContentChange，渲染器随后重建整个 pre
        const finish = (save: boolean) => {
          if (done) return
          done = true
          langLabel.classList.remove('editing')
          langLabel.textContent = langText || 'auto'
          if (!langText) langLabel.setAttribute('data-auto', '')
          if (!save || !sourceLine) return
          const next = setFenceLanguage(content, sourceLine, input.value.trim(), codeText)
          if (next != null && next !== content) onContentChange?.(next)
        }
        input.addEventListener('keydown', (e) => {
          if (e.key === 'Enter') finish(true)
          else if (e.key === 'Escape') finish(false)
        })
        input.addEventListener('blur', () => finish(true))
      })
    })
  }, [renderedHtml, content, onContentChange])

  // 标记全空表格：部分主题会把 max-content / auto 的空表格缩成几个字的宽度，
  // 实时模式却是满宽。标在 DOM 上比 CSS :has 更兼容旧 WebKit（同时会带进 HTML/PDF 导出）。
  useEffect(() => {
    const container = containerRef.current
    if (!container) return
    container.querySelectorAll<HTMLTableElement>('table').forEach((table) => {
      const hasContent = Array.from(table.querySelectorAll('th, td'))
        .some((cell) => (cell.innerHTML || '').trim() !== '')
      table.classList.toggle('markdown-empty-table', !hasContent)
    })
  }, [renderedHtml])

  // ===== 脚注引用悬浮预览：hover 上标 → 浮窗显示文末定义（免跳转）；点击仍走锚点跳转 =====
  // 取材：直接克隆文末定义 <li>（预览 DOM 里必然存在），去掉返回链与 id 后注入浮窗。
  const [fnPreview, setFnPreview] = useState<null | { x: number; y: number; html: string; placeAbove: boolean }>(null)
  const fnHideTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => {
    const container = containerRef.current
    if (!container) return
    const show = (a: HTMLAnchorElement) => {
      const hash = a.getAttribute('href') || ''
      if (!hash.startsWith('#fn')) return
      const li = container.querySelector<HTMLElement>(hash)
      if (!li) return
      const clone = li.cloneNode(true) as HTMLElement
      clone.querySelector('.footnote-backref')?.remove()  // 返回链在浮窗里无意义
      clone.removeAttribute('id')                          // 防锚点 id 重复
      const r = a.getBoundingClientRect()
      const placeAbove = r.bottom + 170 > window.innerHeight && r.top > 170
      const x = Math.max(8, Math.min(r.left, window.innerWidth - 396))
      setFnPreview({ x, y: placeAbove ? r.top - 6 : r.bottom + 6, html: clone.innerHTML, placeAbove })
    }
    const onOver = (e: MouseEvent) => {
      const a = (e.target as HTMLElement).closest?.('.footnote-ref a') as HTMLAnchorElement | null
      if (!a) return  // 非脚注目标：不取消宽限定时器（否则移开后 mouseover 会把收起定时清掉，浮窗永不关）
      if (fnHideTimer.current) { clearTimeout(fnHideTimer.current); fnHideTimer.current = null }
      show(a)
    }
    const onOut = (e: MouseEvent) => {
      const a = (e.target as HTMLElement).closest?.('.footnote-ref a')
      const to = e.relatedTarget as HTMLElement | null
      if (!a || (to && a.contains(to))) return
      // 移入浮窗由浮窗自身 onMouseEnter 取消宽限；移开即收
      fnHideTimer.current = setTimeout(() => setFnPreview(null), 120)
    }
    container.addEventListener('mouseover', onOver)
    container.addEventListener('mouseout', onOut)
    // 滚动 / 内容重渲染时浮窗位置即刻过期：直接收
    const onScroll = () => setFnPreview(null)
    window.addEventListener('scroll', onScroll, true)
    return () => {
      container.removeEventListener('mouseover', onOver)
      container.removeEventListener('mouseout', onOut)
      window.removeEventListener('scroll', onScroll, true)
    }
  }, [])
  useEffect(() => { setFnPreview(null) }, [renderedHtml])

  // 预览里的交互 chrome / 复杂节点不参与正文编辑：
  // 代码块、表格、目录、脚注区、公式、Mermaid、图片、checkbox 全部标为不可编辑。
  useEffect(() => {
    const surface = surfaceRef.current
    if (!surface) return
    surface
      .querySelectorAll(
        '.mermaid, .markdown-toc, .footnotes, .katex, .katex-display, img, svg, input, .footnote-ref, .code-block-actions, .code-block-lang, .code-line-number',
      )
      .forEach((el) => el.setAttribute('contenteditable', 'false'))

    // 空文档：预览没有任何可点击的块。补一个可聚焦的空段落（CSS 画一个「＋」提示），
    // 用户点进去输入后，控制器会把第一行写回源码。
    if (contentRef.current.trim() === '' && !surface.querySelector('[data-md-start]')) {
      const empty = document.createElement('p')
      empty.className = 'visual-empty-placeholder'
      empty.setAttribute('data-md-start', '1')
      empty.setAttribute('data-md-end', '2')
      surface.appendChild(empty)
    }
  }, [renderedHtml, renderEpoch, currentTheme, isDark, themeRevision, enabledPlugins, pluginConfigs, pluginsReady])

  // 撤销/重做重建 DOM 后，把光标放回快照里的块首
  useEffect(() => {
    const blockStart = pendingCaretRef.current
    if (blockStart == null) return
    pendingCaretRef.current = null
    const surface = surfaceRef.current
    if (!surface) return
    const block = surface.querySelector<HTMLElement>(`[data-md-start="${blockStart}"]`)
    if (!block) return
    surface.focus()
    const range = document.createRange()
    range.selectNodeContents(block)
    range.collapse(true)
    const sel = window.getSelection()
    sel?.removeAllRanges()
    sel?.addRange(range)
  }, [renderedHtml, renderEpoch])

  return (
    <div className="min-h-full bg-[var(--editor-bg)]" ref={containerRef}>
      <div
        key={renderEpoch}
        ref={surfaceRef}
        className={`editor-content prose prose-lg max-w-none theme-${currentTheme}`}
        contentEditable={!!onVisualCommit}
        suppressContentEditableWarning
        spellCheck={spellCheck}
        data-visual-surface={onVisualCommit ? '' : undefined}
        // maxWidth 用内联样式是**有意为之**：各主题文件里都有
        // `.editor-content.theme-x { max-width: 800px }`（特异性 0,2,0），
        // 会盖掉 globals.css 里同名的低特异性规则；内联样式优先级更高且无需 !important，
        // 所以用户拖拽出来的宽度才能压过主题自带的固定值。
        style={{ fontFamily: 'var(--font-preview)', fontSize: 'var(--preview-font-size, var(--font-size-base))', lineHeight: 'var(--preview-line-height, var(--line-height))', maxWidth: 'var(--content-max-width, 900px)' }}
        dangerouslySetInnerHTML={{ __html: renderedHtml }}
      />
      {fnPreview && (
        <div
          className={`fn-preview-popover ${fnPreview.placeAbove ? 'place-above' : ''}`}
          style={{ left: fnPreview.x, top: fnPreview.y }}
          onMouseEnter={() => { if (fnHideTimer.current) { clearTimeout(fnHideTimer.current); fnHideTimer.current = null } }}
          onMouseLeave={() => setFnPreview(null)}
          dangerouslySetInnerHTML={{ __html: fnPreview.html }}
        />
      )}
    </div>
  )
}

/**
 * 图片加载失败时用 alt 文本替换 <img>。
 * 预览里直接显示浏览器破图标会撑高行距、还会在表格里把列宽顶开；
 * 用 inline span（`.img-broken`）保持与原图片相同的位置感。
 */
function replaceBrokenImage(img: HTMLImageElement): void {
  if (!img.isConnected) return
  const alt = (img.getAttribute('alt') || '').trim()
  const span = document.createElement('span')
  span.className = 'img-broken'
  span.textContent = alt || `[${translate(getCurrentLang(), 'live.imageLoadFailed')}]`
  span.title = img.getAttribute('src') || ''
  img.replaceWith(span)
}

export default PreviewPane
