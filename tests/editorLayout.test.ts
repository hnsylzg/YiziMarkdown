import test from 'node:test'
import assert from 'node:assert/strict'
import {
  DEFAULT_EDITOR_LAYOUT, isSourceOpen, isVisualOpen, layoutFromPersisted,
  migrateViewMode, toggleSourcePane, toggleVisualPane, zenAllowedForLayout,
} from '../src/lib/editorLayout.ts'

test('migrateViewMode maps legacy and current values', () => {
  assert.equal(migrateViewMode('edit'), 'source')
  assert.equal(migrateViewMode('live'), 'visual')
  assert.equal(migrateViewMode('preview'), 'visual')
  assert.equal(migrateViewMode('split'), 'split')
  assert.equal(migrateViewMode('source'), 'source')
  assert.equal(migrateViewMode('visual'), 'visual')
  // 上一版的主栏 + 侧栏：两栏都开着，迁移成对称并排
  assert.equal(migrateViewMode('source-sidebar'), 'split')
  assert.equal(migrateViewMode('visual-sidebar'), 'split')
  assert.equal(migrateViewMode(undefined), 'visual')
  assert.equal(migrateViewMode('nonsense'), 'visual')
  assert.equal(DEFAULT_EDITOR_LAYOUT, 'visual')
})

test('layoutFromPersisted migrates persisted tab records', () => {
  assert.equal(layoutFromPersisted({ layout: 'split' }), 'split')
  assert.equal(layoutFromPersisted({ layout: 'visual-sidebar' }), 'split')
  assert.equal(layoutFromPersisted({ viewMode: 'edit' }), 'source')
  assert.equal(layoutFromPersisted({ viewMode: 'preview' }), 'visual')
  assert.equal(layoutFromPersisted({}), 'visual')
})

test('both panes open and close independently, never hiding both', () => {
  assert.equal(isSourceOpen('source'), true)
  assert.equal(isSourceOpen('split'), true)
  assert.equal(isSourceOpen('visual'), false)
  assert.equal(isVisualOpen('visual'), true)
  assert.equal(isVisualOpen('split'), true)
  assert.equal(isVisualOpen('source'), false)

  assert.equal(toggleSourcePane('visual'), 'split')
  assert.equal(toggleSourcePane('split'), 'visual')
  assert.equal(toggleSourcePane('source'), 'source')
  assert.equal(toggleVisualPane('source'), 'split')
  assert.equal(toggleVisualPane('split'), 'source')
  assert.equal(toggleVisualPane('visual'), 'visual')
})

test('zen only allows single panes', () => {
  assert.equal(zenAllowedForLayout('source'), true)
  assert.equal(zenAllowedForLayout('visual'), true)
  assert.equal(zenAllowedForLayout('split'), false)
  assert.equal(zenAllowedForLayout('edit'), false)
  assert.equal(zenAllowedForLayout(undefined), false)
})
