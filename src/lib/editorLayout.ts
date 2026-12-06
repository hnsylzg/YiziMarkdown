/**
 * editorLayout.ts — 编辑器双栏布局的纯逻辑（无 DOM 依赖，可单测）。
 *
 * 只有两条编辑栏：
 *   · source — 源码栏（原始 Markdown + 行号）
 *   · visual — 可视化栏（旧实时编辑内核）
 *
 * 三种布局：
 *   source（仅源码）、visual（仅可视化）、split（并排，等宽，可拖动分隔条）。
 * 两栏不分主次：各自随时收起 / 展开；收起的一栏仍留一条窄边可重新打开。
 * 任何操作都不能让两栏同时消失。
 */

export type EditorLayout = 'source' | 'visual' | 'split'

export const DEFAULT_EDITOR_LAYOUT: EditorLayout = 'visual'

/** 源码栏是否可见。 */
export function isSourceOpen(layout: EditorLayout): boolean {
  return layout !== 'visual'
}

/** 可视化栏是否可见。 */
export function isVisualOpen(layout: EditorLayout): boolean {
  return layout !== 'source'
}

/** 收起 / 展开源码栏。只剩这一栏时保持打开。 */
export function toggleSourcePane(layout: EditorLayout): EditorLayout {
  if (layout === 'split') return 'visual'
  if (layout === 'visual') return 'split'
  return 'source'
}

/** 收起 / 展开可视化栏。只剩这一栏时保持打开。 */
export function toggleVisualPane(layout: EditorLayout): EditorLayout {
  if (layout === 'split') return 'source'
  if (layout === 'source') return 'split'
  return 'visual'
}

/** 旧版本的 viewMode 落到新布局。 */
export function migrateViewMode(value: unknown): EditorLayout {
  switch (value) {
    case 'source':
    case 'edit':
      return 'source'
    case 'visual':
    case 'live':
    case 'preview':
      return 'visual'
    // 上一版的主栏 + 侧栏：两栏都开着，迁移成对称并排
    case 'split':
    case 'source-sidebar':
    case 'visual-sidebar':
      return 'split'
    default:
      return DEFAULT_EDITOR_LAYOUT
  }
}

/** 持久化记录的布局迁移（兼容旧 viewMode 字段）。 */
export function layoutFromPersisted(tab: { layout?: unknown; viewMode?: unknown }): EditorLayout {
  return migrateViewMode(tab.layout ?? tab.viewMode)
}

/** 禅模式只服务单栏；并排时不可进入。 */
export function zenAllowedForLayout(layout: string | null | undefined): boolean {
  return layout === 'source' || layout === 'visual'
}
