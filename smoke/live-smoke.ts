/**
 * live-smoke.ts — 实时模式整篇渲染的浏览器冒烟夹具。
 *
 * 覆盖最近的两次修复：
 *  1. 打开即整篇渲染，装饰必须覆盖全篇（标题 100% 带 heading 类、表格
 *     widget 全部生成），不能再出现「点一下才渲染」；
 *  2. iframe 播放器常驻覆盖层，滚动 / 在文档上方插入文字都不能重建元素
 *     （重建会导致视频重载）。
 *
 * 由 scripts/smoke-live.mjs 驱动，不进入正式构建。
 */
import { EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { basicSetup } from 'codemirror'
import { markdown, markdownLanguage } from '@codemirror/lang-markdown'
import { languages } from '@codemirror/language-data'
import { liveEditExtension } from '../src/lib/cm-live-render.ts'

const parts: string[] = ['# 实时渲染冒烟测试', '']
let headingCount = 1
let tableCount = 0

for (let i = 1; i <= 10; i++) {
  const level = i % 3 === 0 ? '###' : '##'
  const title = `第 ${i} 节`
  parts.push(`${level} ${title}`, '', `这是第 ${i} 节的正文，用来验证打开即整篇渲染。`, '')
  headingCount++

  if (i % 3 === 1) {
    parts.push('| 列 A | 列 B |', '| --- | --- |', `| ${i} | 值 |`, '')
    tableCount++
  }
}

const iframeSrc = `${location.origin}/smoke/frame.html`
parts.push('## 嵌入测试', '', `<iframe src="${iframeSrc}" width="480" height="270"></iframe>`, '')
headingCount++

// 列表里的行内标记：回归用。列表行用负 text-indent 做悬挂缩进，
// 展开态标记不能被它拽偏（见 smoke-live.mjs 的对齐断言）。
parts.push(
  '- 列表项 **粗体** 文字',
  '- 第二项普通文字',
  '  - 嵌套 **粗体** 文字',
  '',
  '普通段落 **粗体** 文字',
  '',
)

const doc = parts.join('\n')

const view = new EditorView({
  state: EditorState.create({
    doc,
    extensions: [
      basicSetup,
      markdown({ base: markdownLanguage, codeLanguages: languages }),
      EditorView.lineWrapping,
      liveEditExtension(),
    ],
  }),
  parent: document.getElementById('app')!,
})

;(window as any).view = view
;(window as any).expected = { headings: headingCount, tables: tableCount, iframes: 1 }
;(window as any).docLineCount = view.state.doc.lines
;(window as any).ready = true
