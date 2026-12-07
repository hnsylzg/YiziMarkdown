/**
 * contentCache.ts — 按内容缓存纯函数的计算结果（LRU，有上限）。
 *
 * 实时模式每次滚动让 HTML 块重新进入视口时，widget 都会重新执行
 * markdown-it 二次渲染 + DOMPurify 清洗。这两步只取决于输入内容，
 * 缓存后滚动时不必重复解析/清洗 —— 主线程少做无谓工作，CodeMirror
 * 的测量循环更不容易超限（超限的表现就是回弹 / 空白）。
 */
export interface ContentCache<T> {
  /** 命中就直接返回缓存；未命中时调用 factory 并写入缓存。 */
  get(key: string, factory: () => T): T
  /** 只读取，不计算；未命中返回 undefined。 */
  peek(key: string): T | undefined
  /** 直接写入（用于异步渲染完成后回填）。 */
  set(key: string, value: T): void
  clear(): void
  readonly size: number
}

/** 创建容量有限（默认 40 条）的 LRU 缓存。 */
export function createContentCache<T>(limit = 40): ContentCache<T> {
  const map = new Map<string, T>()
  return {
    get(key: string, factory: () => T): T {
      if (map.has(key)) {
        // Map 的插入顺序即 LRU 顺序：命中后重新插入到末尾
        const hit = map.get(key) as T
        map.delete(key)
        map.set(key, hit)
        return hit
      }
      const value = factory()
      this.set(key, value)
      return value
    },
    peek(key: string): T | undefined {
      return map.get(key)
    },
    set(key: string, value: T): void {
      map.delete(key)
      map.set(key, value)
      if (map.size > limit) {
        const oldest = map.keys().next().value
        if (oldest !== undefined) map.delete(oldest)
      }
    },
    clear(): void {
      map.clear()
    },
    get size(): number {
      return map.size
    },
  }
}