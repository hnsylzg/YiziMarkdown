import test from 'node:test'
import assert from 'node:assert/strict'
import { createVisualUndo, type VisualSnapshot } from '../src/lib/visualUndo.ts'

const snap = (content: string, blockStart = 1): VisualSnapshot => ({
  content,
  blockStart,
  blockEnd: blockStart + 1,
  caretTextOffset: 0,
})

test('undo restores pushed snapshots and redo replays them', () => {
  const u = createVisualUndo()
  u.push(snap('a', 1))
  u.push(snap('ab', 1))
  assert.equal(u.canUndo, true)
  const prev = u.undo(snap('abc', 1))
  assert.equal(prev?.content, 'ab')
  assert.equal(u.canRedo, true)
  const next = u.redo(snap('ab', 1))
  assert.equal(next?.content, 'abc')
})

test('new edits clear the redo stack', () => {
  const u = createVisualUndo()
  u.push(snap('a'))
  u.undo(snap('ab'))
  assert.equal(u.canRedo, true)
  u.push(snap('x'))
  assert.equal(u.canRedo, false)
})

test('undo on empty stack returns null and limit drops oldest', () => {
  const u = createVisualUndo(2)
  assert.equal(u.undo(snap('x')), null)
  u.push(snap('a'))
  u.push(snap('ab'))
  u.push(snap('abc'))
  assert.equal(u.undo(snap('abcd'))?.content, 'abc')
  assert.equal(u.undo(snap('abc'))?.content, 'ab')
  assert.equal(u.undo(snap('ab')), null)
})

test('length reports the undo depth and truncate drops a session\'s snapshots', () => {
  const u = createVisualUndo()
  u.push(snap('a'))
  const mark = u.length
  u.push(snap('ab'))
  u.push(snap('abc'))
  assert.equal(u.length, 3)
  u.truncate(mark)
  assert.equal(u.length, 1)
  assert.equal(u.undo(snap('x'))?.content, 'a')
})

test('truncate clears redo history', () => {
  const u = createVisualUndo()
  u.push(snap('a'))
  u.undo(snap('ab'))
  assert.equal(u.canRedo, true)
  u.truncate(0)
  assert.equal(u.canRedo, false)
})

test('clear removes both stacks', () => {
  const u = createVisualUndo()
  u.push(snap('a'))
  u.undo(snap('ab'))
  u.clear()
  assert.equal(u.canUndo, false)
  assert.equal(u.canRedo, false)
})
