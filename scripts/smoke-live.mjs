/**
 * smoke-live.mjs — 实时模式的浏览器冒烟测试。
 *
 * 检查两件曾经出过问题的事：
 *  1. 打开文档即整篇渲染：所有标题都有 heading 装饰、所有表格 widget 都生成；
 *  2. iframe 播放器常驻：滚动、在文档上方插入文字都不会重建播放器元素
 *     （重建 = 视频重载）。
 *
 * 用法：
 *   npm run smoke:live
 *   CHROME_PATH="C:/path/to/chrome.exe" npm run smoke:live
 *
 * 找不到 Chromium 系浏览器时跳过（exit 0），不阻塞开发机。
 * 需要系统已安装 Chrome / Edge / Chromium，不下载浏览器。
 */
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const port = Number(process.env.SMOKE_PORT || 5237)
const base = `http://localhost:${port}`

function findChromium() {
  const candidates = [
    process.env.CHROME_PATH,
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/usr/bin/microsoft-edge',
  ]
  return candidates.find((p) => p && existsSync(p)) || null
}

const executablePath = findChromium()
if (!executablePath) {
  console.log('[smoke] 未找到 Chrome/Edge/Chromium，跳过（可设置 CHROME_PATH）')
  process.exit(0)
}

const viteBin = path.join(root, 'node_modules', 'vite', 'bin', 'vite.js')
const server = spawn(process.execPath, [viteBin, '--port', String(port), '--strictPort'], {
  cwd: root,
  stdio: 'ignore',
})

let browser = null

function cleanup() {
  try { server.kill() } catch { /* noop */ }
}

async function waitForServer(url, timeoutMs = 60000) {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url)
      if (res.ok) return
    } catch { /* not ready */ }
    await new Promise((r) => setTimeout(r, 300))
  }
  throw new Error(`Vite 未在 ${timeoutMs}ms 内就绪：${url}`)
}

function assert(cond, message) {
  if (!cond) throw new Error(message)
}

try {
  await waitForServer(`${base}/smoke/live-smoke.html`)
  browser = await chromium.launch({ executablePath, headless: true })
  const page = await browser.newPage({ viewport: { width: 1200, height: 800 } })
  const pageErrors = []
  page.on('pageerror', (err) => pageErrors.push(String(err)))

  await page.goto(`${base}/smoke/live-smoke.html`, { waitUntil: 'load', timeout: 30000 })
  await page.waitForFunction('window.ready === true', null, { timeout: 15000 })

  // 等收敛：标题装饰与表格 widget 必须覆盖全篇。
  await page.waitForFunction(() => {
    const el = document.querySelector('.cm-editor')
    const headings = Array.from(el.querySelectorAll('.cm-line'))
      .filter((l) => /^#/.test(l.textContent || '')).length
    return headings === window.expected.headings &&
      el.querySelectorAll('.cm-md-heading-line').length === window.expected.headings &&
      el.querySelectorAll('.cm-live-block--table').length === window.expected.tables &&
      el.querySelectorAll('.cm-md-iframe-overlay').length === window.expected.iframes
  }, null, { timeout: 20000 })

  const initial = await page.evaluate(() => {
    const el = document.querySelector('.cm-editor')
    const headings = Array.from(el.querySelectorAll('.cm-line'))
      .filter((l) => /^#/.test(l.textContent || '')).length
    return {
      headings,
      decorated: el.querySelectorAll('.cm-md-heading-line').length,
      tables: el.querySelectorAll('.cm-live-block--table').length,
      overlays: el.querySelectorAll('.cm-md-iframe-overlay').length,
      slots: el.querySelectorAll('.cm-md-iframe-slot').length,
      printing: window.view?.viewState?.printing === true,
    }
  })
  assert(initial.printing, '整篇渲染未生效（viewState.printing !== true）')
  assert(initial.decorated === initial.headings, `标题装饰不完整：${initial.decorated}/${initial.headings}`)
  assert(initial.tables === 4, `表格 widget 数量不对：${initial.tables}`)
  assert(initial.overlays === 1 && initial.slots >= 1, `iframe 覆盖层/槽不对：overlay=${initial.overlays} slot=${initial.slots}`)
  console.log(`[smoke] 打开：标题 ${initial.decorated}/${initial.headings}，表格 ${initial.tables}，iframe ${initial.overlays}`)

  // 列表行的行内标记：展开态必须与标记槽对齐。
  // 回归背景：列表行用负 text-indent 做悬挂缩进，inline-block 标记槽会继承它，
  // 展开 `**` / 链接等标记时内容被向左拽走（嵌套越深偏得越多），叠在前面的文字上。
  const markerLayout = await page.evaluate(() => new Promise((resolve) => {
    const view = window.view
    const lines = view.state.doc.toString().split('\n')
    const lineNo = lines.findIndex((t) => t.includes('列表项 **粗体**')) + 1
    view.dispatch({ selection: { anchor: view.state.doc.line(lineNo).to } })
    setTimeout(() => {
      const lineEl = Array.from(document.querySelectorAll('.cm-line'))
        .find((el) => (el.textContent || '').includes('列表项'))
      const spans = lineEl ? Array.from(lineEl.querySelectorAll('.cm-md-hiding-span')) : []
      resolve(spans.map((s) => {
        const box = s.getBoundingClientRect()
        const range = document.createRange()
        range.selectNodeContents(s)
        const text = range.getBoundingClientRect()
        return {
          text: s.textContent,
          textIndent: getComputedStyle(s).textIndent,
          boxWidth: box.width,
          delta: Math.round(text.left - box.left),
        }
      }))
    }, 300)
  }))
  assert(markerLayout.length === 2, `列表标记 span 数量不对：${markerLayout.length}`)
  for (const m of markerLayout) {
    assert(m.textIndent === '0px', `列表标记继承了悬挂缩进：text-indent=${m.textIndent}（${m.text}）`)
    assert(m.boxWidth > 0, `列表标记槽宽度为 0（${m.text}）`)
    assert(Math.abs(m.delta) <= 1, `列表标记错位 ${m.delta}px（${m.text}）`)
  }
  console.log(`[smoke] 列表标记对齐：${markerLayout.map((m) => `${m.text} Δ${m.delta}px`).join('，')}`)

  // 等本地 fixture 加载完成，再挂标记与 load 监听（区分「元素重建」和「reload」）。
  await page.waitForTimeout(800)
  await page.evaluate(() => {
    window.__smokeReloads = 0
    const frames = Array.from(document.querySelectorAll('.cm-md-iframe-overlay'))
    for (const f of frames) {
      f.__smokeMark = true
      f.addEventListener('load', () => { window.__smokeReloads += 1 })
    }
  })

  // 滚动到底再回顶：整篇渲染下内容不应被销毁，播放器元素必须原样保留。
  await page.evaluate(() => {
    const sc = document.querySelector('.cm-scroller')
    sc.scrollTop = sc.scrollHeight
  })
  await page.waitForTimeout(600)
  await page.evaluate(() => {
    const sc = document.querySelector('.cm-scroller')
    sc.scrollTop = 0
  })
  await page.waitForTimeout(600)

  const afterScroll = await page.evaluate(() => {
    const el = document.querySelector('.cm-editor')
    const frames = Array.from(document.querySelectorAll('.cm-md-iframe-overlay'))
    return {
      headings: Array.from(el.querySelectorAll('.cm-line')).filter((l) => /^#/.test(l.textContent || '')).length,
      decorated: el.querySelectorAll('.cm-md-heading-line').length,
      tables: el.querySelectorAll('.cm-live-block--table').length,
      overlays: frames.length,
      marks: frames.filter((f) => f.__smokeMark === true).length,
      reloads: window.__smokeReloads,
    }
  })
  assert(afterScroll.decorated === afterScroll.headings, `滚动后标题装饰丢失：${afterScroll.decorated}/${afterScroll.headings}`)
  assert(afterScroll.tables === 4, `滚动后表格 widget 丢失：${afterScroll.tables}`)
  assert(afterScroll.overlays === 1 && afterScroll.marks === 1, '滚动后 iframe 元素被重建（视频会重载）')
  assert(afterScroll.reloads === 0, `滚动导致 iframe reload ${afterScroll.reloads} 次`)
  console.log(`[smoke] 滚动：标题 ${afterScroll.decorated}/${afterScroll.headings}，iframe 保留，reload ${afterScroll.reloads}`)

  // 在文档最上方插入文字：位置映射不能让播放器重建。
  await page.evaluate(() => {
    window.view.dispatch({ changes: { from: 0, insert: '\n' } })
  })
  await page.waitForTimeout(800)

  const afterEdit = await page.evaluate(() => {
    const el = document.querySelector('.cm-editor')
    const frames = Array.from(document.querySelectorAll('.cm-md-iframe-overlay'))
    return {
      headings: Array.from(el.querySelectorAll('.cm-line')).filter((l) => /^#/.test(l.textContent || '')).length,
      decorated: el.querySelectorAll('.cm-md-heading-line').length,
      tables: el.querySelectorAll('.cm-live-block--table').length,
      overlays: frames.length,
      marks: frames.filter((f) => f.__smokeMark === true).length,
      reloads: window.__smokeReloads,
    }
  })
  assert(afterEdit.decorated === afterEdit.headings, `编辑后标题装饰丢失：${afterEdit.decorated}/${afterEdit.headings}`)
  assert(afterEdit.tables === 4, `编辑后表格 widget 丢失：${afterEdit.tables}`)
  assert(afterEdit.overlays === 1 && afterEdit.marks === 1, '编辑上方文字导致 iframe 重建（视频会重载）')
  assert(afterEdit.reloads === 0, `编辑导致 iframe reload ${afterEdit.reloads} 次`)
  console.log(`[smoke] 编辑上方：标题 ${afterEdit.decorated}/${afterEdit.headings}，iframe 保留，reload ${afterEdit.reloads}`)

  assert(pageErrors.length === 0, `页面报错：${pageErrors.join(' | ')}`)
  console.log('[smoke] PASS')
} catch (err) {
  console.error('[smoke] FAIL:', err instanceof Error ? err.message : err)
  process.exitCode = 1
} finally {
  if (browser) await browser.close().catch(() => {})
  cleanup()
}
