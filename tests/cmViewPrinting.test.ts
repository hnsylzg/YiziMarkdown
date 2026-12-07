/**
 * @codemirror/view 的内部字段 canary。
 *
 * liveFullRender.ts 依赖 ViewState.printing 实现整篇渲染。该字段没有出现在
 * 公开类型定义里，CM 升级可能改名或移除；届时存在性检查会让整篇渲染
 * 静默失效、退回虚拟化（懒加载/重载/滚动跳动会回来）。
 *
 * 这里做两道保险：
 *  1. 依赖必须锁定精确版本（不能用 ^），升级只能人工验证；
 *  2. 断言当前安装包的 dist 里仍有 printing 字段及其视口分支。
 * 任何一条被破坏，测试先红，而不是等用户发现渲染退化。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const rootPkg = JSON.parse(
  readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
) as { dependencies: Record<string, string> }

test('@codemirror/view 锁定精确版本（printing 属内部字段）', () => {
  assert.match(
    rootPkg.dependencies['@codemirror/view'],
    /^\d+\.\d+\.\d+$/,
    '必须写精确版本，不能用 ^ ~ 或范围 —— 升级前需要人工验证 printing 字段',
  )
})

test('当前 @codemirror/view 仍提供 ViewState.printing 与整篇视口分支', () => {
  const entry = import.meta.resolve('@codemirror/view')
  const dist = readFileSync(new URL(entry), 'utf8')
  assert.match(
    dist,
    /this\.printing\s*=\s*false/,
    'ViewState.printing 字段已变化：liveFullRender 需要重新适配',
  )
  assert.match(
    dist,
    /this\.printing\s*\?\s*fullPixelRange\s*:\s*visiblePixelRange/,
    'printing 不再切换整篇视口：整篇渲染会失效',
  )
})
