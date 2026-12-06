/**
 * mermaidSource.ts — 送去 Mermaid 渲染前的源码兼容处理。
 *
 * Mermaid 11 的 architecture-beta 词法器把标题写成：
 *     ARCH_TITLE: /\[(?:"..."|'...'|[\w ]+)\]/
 * 未加引号时只接受 ASCII 单词字符与空格。中文、连字符等标题会直接报
 *     Lexer error ... unexpected character: ->[<-
 * 这是词法器的限制，不是文档写错了。这里在**不修改用户文档**的前提下，
 * 把这类标题补成双引号形式，再交给 Mermaid。
 */

/** `service id(icon)[标题] in group` / `group id(icon)[标题]`。
 *  只匹配 architecture-beta 图里带方括号标题的行；行尾 `%% 注释` 原样保留。 */
const ARCH_TITLE_LINE =
  /^([ \t]*(?:service|group)[ \t]+[A-Za-z0-9_-]+(?:[ \t]*\([^)\n]*\))?[ \t]*)\[([^\]\n]+)\]([ \t]+in[ \t]+[A-Za-z0-9_-]+)?([ \t]*%%.*)?[ \t]*$/gm

/** 词法器不加引号时能接受的标题（`[\w ]+`，JS 的 \w 仅 ASCII） */
const UNQUOTED_TITLE_OK = /^[A-Za-z0-9_ ]+$/

function quoteTitle(title: string): string {
  return `"${title.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
}

/**
 * 给 architecture-beta 中词法器无法识别的标题补引号。
 * 其他图表类型、已加引号的标题、纯 ASCII 标题一律原样返回。
 */
export function normalizeMermaidSource(source: string): string {
  if (!/(^|\n)[ \t]*architecture-beta\b/.test(source)) return source
  return source.replace(ARCH_TITLE_LINE, (full, head: string, title: string, inGroup = '', comment = '') => {
    const alreadyQuoted =
      (title.startsWith('"') && title.endsWith('"')) ||
      (title.startsWith("'") && title.endsWith("'"))
    if (alreadyQuoted || UNQUOTED_TITLE_OK.test(title)) return full
    return `${head}[${quoteTitle(title)}]${inGroup}${comment}`
  })
}
