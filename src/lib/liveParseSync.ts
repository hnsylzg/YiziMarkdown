/**
 * liveParseSync.ts — 识别「语法树前进」的事务，让实时装饰跟随解析进度重建。
 *
 * CodeMirror 的语法解析是后台分片进行的。首帧只解析文档前约 3000 字符，
 * 之后由后台 worker 继续；解析推进后，CM 会派发一个只携带
 * Language.setState effect 的事务，`forceParsing` 用的则是空事务。
 *
 * 实时装饰插件（cm-live-render.ts 的 liveRenderPlugin）原来只在
 * docChanged / viewportChanged / selectionSet 时重建。上面这类事务
 * 一条都不满足 —— 在整篇渲染模式下（printing 把视口固定为整篇，滚动
 * 不再产生 viewportChanged），后半篇的标题/行内装饰就会一直缺失，
 * 直到用户点一下（触发 selectionSet）。
 *
 * 这里不依赖 CM 内部的 effect 类型名，只用公开的 syntaxTree() 比较
 * 事务前后状态的语法树引用：引用变了，说明解析推进了（或整篇强制解析
 * 完成后的第一次事务），装饰需要重建。
 */
import { syntaxTree } from '@codemirror/language'
import type { Transaction } from '@codemirror/state'

/**
 * 事务是否让语法树前进（且文档本身没有变化）。
 *
 * - 文档变化由调用方的 docChanged 分支负责重建，这里返回 false 避免重复；
 * - 选区 / 几何等普通事务的语法树引用不变，返回 false；
 * - 后台解析完成、`forceParsing` 空事务等会让引用的树对象更新，返回 true。
 */
export function syntaxTreeAdvanced(tr: Transaction): boolean {
  if (tr.docChanged) return false
  return syntaxTree(tr.state) !== syntaxTree(tr.startState)
}
