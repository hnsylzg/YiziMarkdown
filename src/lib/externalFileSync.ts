/**
 * externalFileSync.ts — 本地文件被外部程序修改后自动重载。
 *
 * 每 2 秒通过 `file_stat` 只读一次元信息（mtime + 大小），变化时才读正文：
 *  · 正文与内存一致（自己刚保存 / 仅 touch）→ 只刷新基线；
 *  · 有未保存修改 → 保留本地内容，提示一次，不覆盖；
 *  · 干净的标签页 → 原地重载（不标未保存、不进撤销历史）。
 * 远程文档走自己的 ETag 冲突流程，这里不处理。
 */
import { invokeTauriOrThrow } from './tauri.ts'
import { useEditorStore, type FileTab } from '../stores/editorStore.ts'
import { normalizeLineEndings } from './previewSourceMap.ts'

export interface FileStat {
  mtimeMs: number
  size: number
}

/** 一次磁盘变化对同路径标签页的处理结果。 */
export interface ExternalReloadPlan {
  /** 可以静默重载的标签页 id */
  reload: string[]
  /** 存在未保存修改：保留本地内容并提示 */
  conflict: boolean
}

/**
 * 纯判断：同路径（且已排除远程 / 待恢复）的标签页里，这次磁盘变化该怎么处理。
 * 内容没变时什么都不做（自己保存触发的 mtime 变化会走到这里）。
 */
export function planExternalReload(
  tabs: Array<Pick<FileTab, 'id' | 'filePath' | 'content' | 'isSaved'>>,
  path: string,
  diskContent: string,
): ExternalReloadPlan {
  const same = tabs.filter((t) => t.filePath === path)
  if (!same.length) return { reload: [], conflict: false }
  const normalized = normalizeLineEndings(diskContent)
  if (same.every((t) => normalizeLineEndings(t.content) === normalized)) {
    return { reload: [], conflict: false }
  }
  if (same.some((t) => !t.isSaved)) return { reload: [], conflict: true }
  return { reload: same.map((t) => t.id), conflict: false }
}

export const EXTERNAL_SYNC_INTERVAL_MS = 2000

/**
 * 启动轮询。返回停止函数。
 * @param onConflict 有未保存修改时的提示回调（参数：第一个同路径标签页名）
 */
export function startExternalFileSync(onConflict: (name: string) => void): () => void {
  const baselines = new Map<string, FileStat>()
  const firstSeen = new Set<string>()
  let stopped = false
  let running = false
  let timer: ReturnType<typeof setInterval> | null = null

  const eligibleTabs = () => {
    const state = useEditorStore.getState()
    const pending = new Set(state.pendingContentLoads.map((p) => p.id))
    return state.tabs.filter((t) => !!t.filePath && !t.remote && !pending.has(t.id))
  }

  const tick = async () => {
    if (stopped || running) return
    running = true
    try {
      const tabs = eligibleTabs()
      const paths = new Set(tabs.map((t) => t.filePath as string))
      for (const path of [...baselines.keys()]) {
        if (!paths.has(path)) {
          baselines.delete(path)
          firstSeen.delete(path)
        }
      }
      for (const path of paths) {
        if (stopped) return
        let stat: FileStat
        try {
          stat = await invokeTauriOrThrow<FileStat>('file_stat', { path })
        } catch {
          // 文件被删除 / 暂时占用：保持旧基线，下一轮再试（不刷错误日志）
          continue
        }
        if (!stat || stopped) continue
        const prev = baselines.get(path)
        const seen = firstSeen.has(path)
        // 已经观察过且元信息没变：不读正文。
        if (seen && prev && prev.mtimeMs === stat.mtimeMs && prev.size === stat.size) continue
        // 首次观察也读一次：应用启动前发生的修改同样要生效。
        let read: { content: string; path: string }
        try {
          read = await invokeTauriOrThrow<{ content: string; path: string }>('read_file', { path })
        } catch {
          continue
        }
        if (!read || stopped) continue
        baselines.set(path, stat)
        firstSeen.add(path)
        const current = useEditorStore.getState()
        const pending = new Set(current.pendingContentLoads.map((p) => p.id))
        const plan = planExternalReload(
          current.tabs.filter((t) => !t.remote && !pending.has(t.id)),
          path,
          read.content,
        )
        if (plan.conflict) {
          const name = current.tabs.find((t) => t.filePath === path)?.name ?? path
          onConflict(name)
          continue
        }
        for (const id of plan.reload) {
          useEditorStore.getState().setTabContent(id, read.content)
        }
      }
    } finally {
      running = false
    }
  }

  timer = setInterval(() => { void tick() }, EXTERNAL_SYNC_INTERVAL_MS)
  void tick()
  return () => {
    stopped = true
    if (timer) clearInterval(timer)
  }
}
