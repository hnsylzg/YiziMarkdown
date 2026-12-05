/**
 * editorLayout.ts — 编辑器双栏布局的纯逻辑（无 DOM 依赖，可单测）。
 *
 * 编辑器只有两条编辑栏：
 *   · source — 源码栏（原始 Markdown + 行号）
 *   · visual — 可视化栏（旧实时编辑内核，接近成品排版，可原位编辑）
 *
 * 三种布局：
 *   source（仅源码）、visual（仅可视化）、split（并列，等宽）。
 * 任意切换都不能让两栏同时消失。
 */

export type EditorLayout = 'source' | 'visual' | 'split'

export const DEFAULT_EDITOR_LAYOUT: EditorLayout = 'visual'

/**
 * 旧版本的四种 viewMode 落到新布局。
 * `live` 与 `preview` 都落到可视化栏（当前是实时编辑内核）；
 * 无法识别的值退回默认的可视化栏。
 */
export function migrateViewMode(value: unknown): EditorLayout {
  switch (value) {
    case 'source':
    case 'edit':
      return 'source'
    case 'visual':
    case 'live':
    case 'preview':
      return 'visual'
    case 'split':
      return 'split'
    default:
      return DEFAULT_EDITOR_LAYOUT
  }
}

/**
 * 持久化记录的布局迁移。`splitFrontMatter` 的 range 假定内容没有 BOM，
 * 这里只处理布局字段；渲染层的 BOM 在 markdownRenderer 里统一剥掉。
 */
export function layoutFromPersisted(tab: { layout?: unknown; viewMode?: unknown }): EditorLayout {
  return migrateViewMode(tab.layout ?? tab.viewMode)
}

/** 标签栏「源码」开关：只控制源码栏的显隐。 */
export function toggleSourcePane(layout: EditorLayout): EditorLayout {
  if (layout === 'split') return 'visual'
  if (layout === 'visual') return 'split'
  return 'source'
}

/** 标签栏「可视化」开关：只控制可视化栏的显隐。 */
export function toggleVisualPane(layout: EditorLayout): EditorLayout {
  if (layout === 'split') return 'source'
  if (layout === 'source') return 'split'
  return 'visual'
}

/** 禅模式只服务单栏；并列时不可进入。 */
export function zenAllowedForLayout(layout: string | null | undefined): boolean {
  return layout === 'source' || layout === 'visual'
}
