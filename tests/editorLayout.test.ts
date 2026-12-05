import test from 'node:test'
import assert from 'node:assert/strict'
import {
  DEFAULT_EDITOR_LAYOUT, layoutFromPersisted, migrateViewMode,
  toggleSourcePane, toggleVisualPane, zenAllowedForLayout,
} from '../src/lib/editorLayout.ts'

test('migrateViewMode maps legacy and current values', () => {
  assert.equal(migrateViewMode('edit'), 'source')
  assert.equal(migrateViewMode('live'), 'visual')
  assert.equal(migrateViewMode('preview'), 'visual')
  assert.equal(migrateViewMode('split'), 'split')
  assert.equal(migrateViewMode('source'), 'source')
  assert.equal(migrateViewMode('visual'), 'visual')
  assert.equal(migrateViewMode(undefined), 'visual')
  assert.equal(migrateViewMode('nonsense'), 'visual')
  assert.equal(DEFAULT_EDITOR_LAYOUT, 'visual')
})

test('layoutFromPersisted migrates persisted tab records', () => {
  assert.equal(layoutFromPersisted({ layout: 'split' }), 'split')
  assert.equal(layoutFromPersisted({ viewMode: 'edit' }), 'source')
  assert.equal(layoutFromPersisted({ viewMode: 'preview' }), 'visual')
  assert.equal(layoutFromPersisted({}), 'visual')
})

test('source toggle never hides both panes', () => {
  assert.equal(toggleSourcePane('split'), 'visual')
  assert.equal(toggleSourcePane('visual'), 'split')
  assert.equal(toggleSourcePane('source'), 'source')
})

test('visual toggle never hides both panes', () => {
  assert.equal(toggleVisualPane('split'), 'source')
  assert.equal(toggleVisualPane('source'), 'split')
  assert.equal(toggleVisualPane('visual'), 'visual')
})

test('zen only allows single panes', () => {
  assert.equal(zenAllowedForLayout('source'), true)
  assert.equal(zenAllowedForLayout('visual'), true)
  assert.equal(zenAllowedForLayout('split'), false)
  assert.equal(zenAllowedForLayout('edit'), false)
  assert.equal(zenAllowedForLayout(undefined), false)
})
