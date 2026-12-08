/**
 * 外部文件变更 → 自动重载的纯判断测试。
 *
 * 关键约束：
 *  · 内容没变（自己保存 / touch）时不重载；
 *  · 同一路径的干净标签页全部重载；
 *  · 只要有一个标签页有未保存修改，就整体保留本地并提示（绝不静默覆盖）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { planExternalReload } from '../src/lib/externalFileSync.ts'

const clean = (id: string, content = 'old') => ({
  id, filePath: 'C:/notes/a.md', content, isSaved: true,
})

test('planExternalReload：内容未变时什么都不做（自己保存触发的 mtime 变化）', () => {
  assert.deepEqual(planExternalReload([clean('a')], 'C:/notes/a.md', 'old'), {
    reload: [],
    conflict: false,
  })
  // 行尾差异不算修改
  assert.deepEqual(
    planExternalReload([{ ...clean('a'), content: 'a\nb' }], 'C:/notes/a.md', 'a\r\nb'),
    { reload: [], conflict: false },
  )
})

test('planExternalReload：同一路径的干净标签页全部原地重载', () => {
  assert.deepEqual(
    planExternalReload([clean('a'), clean('b')], 'C:/notes/a.md', 'new'),
    { reload: ['a', 'b'], conflict: false },
  )
})

test('planExternalReload：路径不匹配的标签页不受影响', () => {
  assert.deepEqual(planExternalReload([clean('a')], 'C:/notes/other.md', 'new'), {
    reload: [],
    conflict: false,
  })
})

test('planExternalReload：有未保存修改时保留本地并提示，不重载任何标签页', () => {
  assert.deepEqual(
    planExternalReload([clean('a'), { ...clean('b'), isSaved: false }], 'C:/notes/a.md', 'new'),
    { reload: [], conflict: true },
  )
})

test('planExternalReload：空标签页列表', () => {
  assert.deepEqual(planExternalReload([], 'C:/notes/a.md', 'new'), {
    reload: [],
    conflict: false,
  })
})
