/**
 * visualUndo.ts — 可视化栏自己的撤销/重做栈。
 *
 * 可视化栏的编辑不进 CodeMirror 历史（源码栏 Ctrl+Z 只撤销源码栏编辑）。
 * 结构变化会重建预览 DOM，浏览器原生 undo 因此不可靠；这里用快照保证
 * Ctrl+Z / Ctrl+Shift+Z 在重建前后都能恢复内容与光标所在的块。
 */
export interface VisualSnapshot {
  content: string
  /** 1 基块起始行，用于恢复光标 */
  blockStart: number
  blockEnd: number
  caretTextOffset: number
}

export interface VisualUndo {
  push(snapshot: VisualSnapshot): void
  undo(current: VisualSnapshot): VisualSnapshot | null
  redo(current: VisualSnapshot): VisualSnapshot | null
  clear(): void
  /** 取消一次展开编辑时，把本次会话压入的快照全部丢掉 */
  truncate(length: number): void
  readonly length: number
  readonly canUndo: boolean
  readonly canRedo: boolean
}

export function createVisualUndo(limit = 100): VisualUndo {
  const undoStack: VisualSnapshot[] = []
  const redoStack: VisualSnapshot[] = []
  return {
    get length() { return undoStack.length },
    get canUndo() { return undoStack.length > 0 },
    get canRedo() { return redoStack.length > 0 },
    push(snapshot) {
      undoStack.push(snapshot)
      if (undoStack.length > limit) undoStack.shift()
      redoStack.length = 0
    },
    undo(current) {
      const prev = undoStack.pop()
      if (!prev) return null
      redoStack.push(current)
      return prev
    },
    redo(current) {
      const next = redoStack.pop()
      if (!next) return null
      undoStack.push(current)
      return next
    },
    truncate(length) {
      undoStack.length = Math.max(0, Math.min(length, undoStack.length))
      redoStack.length = 0
    },
    clear() {
      undoStack.length = 0
      redoStack.length = 0
    },
  }
}
