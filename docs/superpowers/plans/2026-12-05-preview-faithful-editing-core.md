# Preview-Faithful Editor — Plan 2: Editable Preview Core

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make the visual pane directly editable in place, using the real preview DOM as the editing surface, and write each edited block back to the authoritative source document as Markdown.

**Architecture:** `PreviewPane` becomes a `contentEditable` surface over the existing markdown-it HTML. A DOM adapter turns the edited top-level block into a `VisualNode` tree; a serializer emits Markdown; the source CodeMirror receives the replacement and remains authoritative. Visual-origin edits commit immediately (after IME composition), so save/export/close always see them, and the visual DOM is not re-rendered while typing. A small visual undo stack restores snapshots across re-renders. Source-origin edits re-render the visual pane.

**Tech Stack:** React 18, TypeScript, CodeMirror 6, markdown-it, Zustand, Node's built-in test runner.

**Spec:** `docs/superpowers/specs/2026-12-05-preview-faithful-editor-design.md`

**Plan series:** Plan 1 (two-pane foundation) is complete. Plan 2 (this plan) covers the editable preview core: serializer, contentEditable, commit, IME, undo, structural paragraphs/headings, lists/quotes/tables/code, empty document, inline formatting, export sanitization. Plan 3 covers complex-node source overlays (math/Mermaid/TOC/HTML/plugins), rich/image paste, slash menu, and polish.

## Global Constraints

- No new runtime dependencies. Tests: `node --disable-warning=ExperimentalWarning --experimental-transform-types --test`.
- The visual pane must keep using the same `renderMarkdown()` / markdown-it pipeline, theme CSS, postRender, and plugin output. Do not fork the renderer.
- Source blank lines are never rendered in the visual pane; do not add blank-line hiding code.
- The source pane (CodeMirror) remains authoritative and always mounted. Visual edits dispatch into it with `Transaction.addToHistory.of(false)`; visual undo is owned by the visual pane.
- **Commit immediately** on every `input` after composition ends (not only on blur). This is how save/export/close/tab-switch/reading/slideshow avoid a flush race. Never commit during `compositionstart`…`compositionend`.
- Visual-origin content updates must not re-render the contentEditable DOM. External (source-pane) updates must re-render it.
- Visual pane has no line numbers. Source pane keeps line numbers.
- Do not modify export/reader/slideshow/cloud/theme-file/image-save rules, except the export sanitizer that strips editing-only attributes/chrome.
- i18n `check-i18n --strict` must pass; zh/en label values may change.

## Review Focus

1. **Save/export/close see visual edits**: typing in the visual pane must update the store before any save/export/close reads it; IME composition end must commit.
2. **IME safety**: compositionstart → compositionend must not commit, re-render, or move the caret; after compositionend exactly one commit occurs.
3. **Serialization fidelity**: edited blocks preserve inline/blocks/custom syntax; unmodified blocks keep their original Markdown bytes.
4. **No sync loop / no caret loss**: visual edits do not re-render the visual DOM; source edits do, without overwriting a focused visual edit.
5. **Structural edits and undo**: Enter/Backspace/Delete update block ranges and caret; Ctrl+Z/Ctrl+Shift+Z restore content and caret across re-renders.

---

### Task 1: VisualNode tree and chrome filtering

**Files:**
- Create: `src/lib/visualTree.ts`
- Test: `tests/visualTree.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export type VisualNode =
    | { type: 'text'; text: string }
    | { type: 'element'; tag: string; attrs: Record<string, string>; children: VisualNode[] }
  export const CHROME_CLASSES: readonly string[]
  export function isChromeClassName(className: string): boolean
  export function fromDom(node: Node): VisualNode | null
  ```

- [ ] **Step 1: Write the failing test**

```ts
import test from 'node:test'
import assert from 'node:assert/strict'
import { CHROME_CLASSES, isChromeClassName } from '../src/lib/visualTree.ts'

test('chrome classes are recognized', () => {
  for (const cls of CHROME_CLASSES) assert.equal(isChromeClassName(cls), true)
  assert.equal(isChromeClassName('code-block-actions'), true)
  assert.equal(isChromeClassName('code-block-lang'), true)
  assert.equal(isChromeClassName('code-line-number'), true)
  assert.equal(isChromeClassName('foo bar'), false)
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --disable-warning=ExperimentalWarning --experimental-transform-types --test tests/visualTree.test.ts`
Expected: FAIL — module missing.

- [ ] **Step 3: Implement `visualTree.ts`**

`CHROME_CLASSES` covers: `code-block-actions`, `code-block-lang`, `code-block-lang-input`, `code-line-number`, `fn-preview-popover`, `toc-frame-toggle`, `toc-frame-btn`. `isChromeClassName` splits on whitespace and returns true if any token is in the set. `fromDom` maps Text nodes (`nodeValue`), and Elements (lower-case tag, attributes, children), skipping elements whose class list contains chrome, and mapping `contenteditable="false"` elements as normal elements (the serializer decides). Browser-only; manual.

- [ ] **Step 4: Run test to verify it passes**, add `tests/visualTree.test.ts` to `package.json`'s test script, commit.

---

### Task 2: Inline DOM → Markdown serializer

**Files:**
- Create: `src/lib/visualMarkdownSerializer.ts`
- Test: `tests/visualMarkdownSerializer.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export function serializeInline(nodes: VisualNode[]): string
  export function serializeVisualBlock(node: VisualNode): string
  ```
- Inline rules: text escapes `\ * _ [ ] ( ) # > - + . ! | ` and line-start markers; `strong`/`b` → `**`; `em`/`i` → `*`; `del`/`s`/`strike` → `~~`; `code` → backticks sized to the content; `a[href]` → `[text](href)`; `img[src][alt]` → `![alt](src)`; `br` → `  \n`; `sup` → `^text^` unless it has `data-md-source`; `sub` → `~text~`; `mark` → `==text==`; a node with `data-md-source` → that source verbatim.

- [ ] **Step 1: Write failing tests** for: plain text escaping, strong/em/del/code nesting, link/image/br, sup/sub/mark, and `data-md-source` passthrough. Example:
  ```ts
  const t = (text: string): VisualNode => ({ type: 'text', text })
  const el = (tag: string, children: VisualNode[], attrs: Record<string,string> = {}): VisualNode =>
    ({ type: 'element', tag, attrs, children })
  assert.equal(serializeInline([el('strong', [t('a')])]), '**a**')
  assert.equal(serializeInline([t('a *b*')]), 'a \\*b\\*')
  assert.equal(serializeInline([el('span', [t('x')], { 'data-md-source': '^x^' })]), '^x^')
  ```

- [ ] **Step 2: Run to verify RED**, implement, run GREEN, commit.

---

### Task 3: Block serializer

**Files:**
- Modify: `src/lib/visualMarkdownSerializer.ts`
- Test: `tests/visualMarkdownSerializer.test.ts`

**Interfaces:**
- `serializeVisualBlock(node)` handles:
  - `p` → inline + trailing newline;
  - `h1`..`h6` → `#`…;
  - `ul`/`ol` → nested list items, task lists (`input[type=checkbox][checked]`) → `- [x]` / `- [ ]`;
  - `blockquote` → `> ` prefix per line;
  - `pre` → fenced code; language from `data-lang` or `code.language-*`; code text excludes chrome;
  - `table` → GFM table from `thead`/`tbody` rows;
  - `hr` → `---`;
  - `.markdown-alert` → `> [!TYPE]` + title/content;
  - elements with `data-md-source` → source verbatim.

- [ ] **Step 1: Write failing tests** for each block type, including a task list and an alert. Use VisualNode fixtures mirroring the renderer's HTML classes (`class="task-list-item"`, `class="markdown-alert markdown-alert-note"`, etc.).
- [ ] **Step 2: Run RED, implement, run GREEN, commit.**

---

### Task 4: Preserve complex nodes through source metadata

**Files:**
- Modify: `src/lib/markdownRenderer.ts`, `src/renderers/katex.ts`, `src/renderers/mermaid.ts`, `src/lib/toc.ts`, plugin renderers as needed.
- Test: `tests/markdownRenderer.test.ts`

**Interfaces:**
- Rendered complex nodes carry `data-md-source` with the original Markdown:
  - block math (`$$…$$`) and inline math (`$…$`);
  - Mermaid blocks;
  - TOC (`[toc]` / `[[toc]]`);
  - raw HTML blocks;
  - images (`![alt](src)` original, not the resolved data URL);
  - footnote refs carry `data-md-label` (original `[^label]`).
- Add a renderer test asserting `data-md-source` / `data-md-label` appears for each.

- [ ] **Step 1: Write the failing renderer test**
- [ ] **Step 2: Run RED, implement the attribute injection at the renderer rules (not by post-processing the final HTML), run GREEN, commit.**

---

### Task 5: Editable surface + immediate commit (paragraph/heading vertical slice)

**Files:**
- Create: `src/lib/visualEditorController.ts`
- Modify: `src/components/PreviewPane.tsx`, `src/components/Editor.tsx`, `src/lib/previewSourceMap.ts`, `src/styles/globals.css`
- Test: `tests/previewSourceMap.test.ts` (offset helper), browser verification.

**Interfaces:**
- `PreviewPane` props add:
  ```ts
  onVisualCommit?: (change: { from: number; to: number; insert: string; blockStart: number; blockEnd: number }) => void
  ```
- `previewSourceMap.ts` adds:
  ```ts
  export function blockLineOffsets(content: string, range: PreviewBlockRange): { from: number; to: number } | null
  ```
  (1-based line range → character offsets; tested.)
- `visualEditorController.ts`:
  ```ts
  export interface VisualEditorHandle {
    attach(root: HTMLElement): void
    destroy(): void
    flush(): void
  }
  export function createVisualEditor(opts: {
    root: HTMLElement
    getContent: () => string
    commit: (change: { from: number; to: number; insert: string; blockStart: number; blockEnd: number }) => void
    onActiveBlock?: (start: number, end: number) => void
  }): VisualEditorHandle
  ```
- Controller behavior:
  - On `input`, if not composing, find the closest `[data-md-start]` block, serialize its top-level element, compute the line range, and if the line count matches, call `commit` immediately; if it differs, call `commit` and signal a structural re-render (Task 7).
  - On `compositionstart` set composing; `compositionend` clear and commit once.
  - `flush()` commits the current block synchronously (used on blur/visibility).
- `PreviewPane`:
  - content root gets `contentEditable`, `suppressContentEditableWarning`, `spellCheck` from settings, and `data-visual-surface`.
  - after render, mark chrome/complex nodes `contenteditable="false"` (`.code-block-actions`, `.code-block-lang`, `.code-line-number`, `input`, `.katex`, `.mermaid`, `.toc`, `img`, `svg`, footnote section).
  - keep a `lastVisualContentRef`; when `content` prop equals it, do not update `debouncedContent`/re-render.
  - controller attaches to the stable outer container, not the inner HTML div.
- `Editor` passes `onVisualCommit`:
  - dispatch to the source CM: `{ changes: { from, to, insert }, annotations: Transaction.addToHistory.of(false) }`;
  - if the source CM is absent, call `onChange` with the reconstructed content.
- CSS: `.editor-content[contenteditable]` cursor/outline rules; non-editable nodes keep their cursor.

- [ ] **Step 1: Write the failing `blockLineOffsets` tests.**
- [ ] **Step 2: Run RED, implement the helper, run GREEN.**
- [ ] **Step 3: Implement the controller + PreviewPane wiring.**
- [ ] **Step 4: Browser verification** (serve `dist`, headless Chrome): edit a paragraph in visual-only; the source store updates; save payload contains the edit; the visual DOM is not re-rendered; type in split and confirm no loop.
- [ ] **Step 5: Commit.**

---

### Task 6: Visual undo/redo

**Files:**
- Create: `src/lib/visualUndo.ts`, test `tests/visualUndo.test.ts`
- Modify: `src/components/PreviewPane.tsx`, `src/components/Editor.tsx`

**Interfaces:**
- `createVisualUndo(limit = 100)` → `{ push(snapshot), undo(), redo(), clear(), canUndo, canRedo }`; snapshot `{ content: string; blockStart: number; blockEnd: number; caretTextOffset: number }`.
- Controller intercepts Ctrl+Z / Ctrl+Shift+Z / Ctrl+Y while the visual pane has focus, `preventDefault`, calls `onUndo`/`onRedo`.
- `PreviewPane` on undo/redo calls `onVisualRestore(snapshot)`: Editor sets the source CM content with `addToHistory:false`, and PreviewPane forces a re-render + restores the caret in the block identified by `blockStart`.
- External content changes clear the visual undo stack.

- [ ] **Step 1: Write failing stack tests** (push/undo/redo/limit/clear).
- [ ] **Step 2: Run RED, implement, run GREEN.**
- [ ] **Step 3: Wire undo/redo; browser verify:** type, Ctrl+Z restores text and caret; Ctrl+Shift+Z redoes; source pane Ctrl+Z still uses CM history.
- [ ] **Step 4: Commit.**

---

### Task 7: Structural editing — Enter / Backspace / Delete for paragraphs and headings

**Files:**
- Create: `src/lib/visualEditModel.ts`, test `tests/visualEditModel.test.ts`
- Modify: `src/lib/visualEditorController.ts`, `src/components/PreviewPane.tsx`

**Interfaces:**
- Pure helpers:
  ```ts
  export function splitBlockMarkdown(markdown: string, textOffset: number): [string, string]
  export function mergeBlockMarkdown(prev: string, next: string): string
  ```
  Paragraph/heading markdown assumed single-line for v1; `textOffset` is the caret offset in the block's plain text. Tests for split at start/middle/end, headings keep their `#` prefix on the first part only, and merge trims boundary whitespace.
- Controller `beforeinput`:
  - `insertParagraph`: preventDefault; split the serialized block at the caret's text offset; commit the two-block replacement; create/remove DOM nodes or trigger a structural re-render with caret restoration.
  - `deleteContentBackward` at block start: merge with the previous top-level block; commit; restore caret at the join.
  - `deleteContentForward` at block end: merge the next block.
- After a structural change, re-render the visual pane from the new content, restore the caret to the join position, and update block attributes. The custom undo stack (Task 6) covers undo.
- Do not intercept Enter inside list items, table cells, or code blocks (Tasks 8–9 own those).

- [ ] **Step 1: Write failing split/merge tests.**
- [ ] **Step 2: Run RED, implement helpers, run GREEN.**
- [ ] **Step 3: Wire beforeinput; browser verify:** Enter splits a paragraph; Backspace at start merges; Delete at end merges; undo restores; no double newlines.
- [ ] **Step 4: Commit.**

---

### Task 8: Lists and blockquotes

**Files:**
- Modify: `src/lib/visualMarkdownSerializer.ts`, `src/lib/visualEditorController.ts`, `src/components/PreviewPane.tsx`
- Test: `tests/visualMarkdownSerializer.test.ts`, browser.

**Interfaces:**
- Serializer: nested `ul`/`ol`, task items, loose-list blank lines? (v1 keep items tight; preserve existing blank lines only via unmodified blocks), blockquote multiline.
- Controller: Enter inside `li` creates a sibling `li` with the same list type/indent; Enter on an empty `li` exits the list (split to a paragraph). Backspace at the start of a list item merges/outdents per Markdown semantics. Blockquote Enter continues `> `; empty quote line exits.
- Re-render after structural changes; custom undo covers.

- [ ] **Step 1: Add failing serializer tests for nested/task lists and multi-paragraph quotes.**
- [ ] **Step 2: Implement serializer, run GREEN.**
- [ ] **Step 3: Implement controller list/quote Enter/Backspace; browser verify; commit.**

---

### Task 9: Tables and code blocks

**Files:**
- Modify: `src/lib/visualMarkdownSerializer.ts`, `src/lib/visualEditorController.ts`, `src/components/PreviewPane.tsx`
- Test: `tests/visualMarkdownSerializer.test.ts`, browser.

**Interfaces:**
- Table: cells are editable text; serialize the whole table to GFM; Enter in a cell is prevented (no multi-line cells in GFM); Tab moves to the next cell.
- Code: `<pre><code>` text editable; chrome spans excluded; Enter inserts `\n`; Tab inserts two spaces; serialize as a fenced block with the language from `data-lang`.
- Editing a code block commits the whole block; no re-render on inline edits; re-render only on structural changes.

- [ ] **Step 1: Add failing serializer tests for a table and a code block with chrome/line numbers.**
- [ ] **Step 2: Implement, run GREEN.**
- [ ] **Step 3: Wire table/code input handling; browser verify; commit.**

---

### Task 10: Empty document entry + inline formatting

**Files:**
- Modify: `src/components/PreviewPane.tsx`, `src/lib/visualEditorController.ts`, `src/components/Editor.tsx`, `src/components/Toolbar.tsx` (routing only if needed)
- Test: browser.

**Interfaces:**
- When the rendered content has no top-level block, show a clickable placeholder (`[data-visual-empty]`) inside the content root. Click/focus creates a paragraph: commit an empty-block insertion (`\n` or `\n\n` as needed), re-render, place the caret.
- Inline formatting from the toolbar while the visual pane is focused: `bold`/`italic`/`strikethrough`/`inlineCode` apply to the DOM selection (`document.execCommand` or manual Range wrapping), then commit the block. Block-level format actions (heading/list/quote) route to the source CM and re-render.

- [ ] **Step 1: Implement the empty placeholder + create-first-block path.**
- [ ] **Step 2: Wire inline formatting from the toolbar to the visual selection; browser verify.**
- [ ] **Step 3: Commit.**

---

### Task 11: Export sanitization

**Files:**
- Create: `src/lib/exportSanitize.ts`, test `tests/exportSanitize.test.ts`
- Modify: `src/App.tsx` export paths.

**Interfaces:**
- `sanitizeExportedPreviewHtml(html: string): string` removes:
  - `contenteditable` / `spellcheck` / `data-visual-*` attributes;
  - `.code-block-actions`, `.code-block-lang`, `.code-line-number`, `.fn-preview-popover`, `.toc-frame-*` nodes;
  - visual empty placeholder;
  - leaves `data-md-*` / `data-source-line` (non-visual, already exported today).
- App's HTML/PDF/DOCX export path applies it to the cloned `.editor-content` HTML.
- Test with a fixture string/HTML; if using string regex, assert the attributes/chrome are gone and content remains.

- [ ] **Step 1: Write the failing sanitizer test.**
- [ ] **Step 2: Run RED, implement, run GREEN.**
- [ ] **Step 3: Wire into App export; run `tests/exportHtml.test.ts`; commit.**

---

### Task 12: Docs, final verification

**Files:**
- Modify: `help.md`, `README.md`, `welcome.md`, and the `src-tauri` mirrors.
- All files touched in Plan 2.

**Interfaces:**
- Docs change from "visual pane read-only" to "visual pane editable in place" and describe the current editing scope (paragraphs/headings/lists/quotes/tables/code; complex nodes edited via the source pane until Plan 3).
- Mirror root docs to `src-tauri/help.md`, `src-tauri/welcome.md`, `src-tauri/readme.md`.

- [ ] **Step 1: Update docs.**
- [ ] **Step 2: Run `npm test`, `npx tsc --noEmit`, `npm run build`.**
- [ ] **Step 3: Manual/browser acceptance:**
  - type/edit in visual-only; switch to source; content matches;
  - save/export while 300ms after typing (immediate commit);
  - IME Chinese/Japanese in a paragraph, a list item, and a table cell;
  - Enter/Backspace/undo/redo; source edits re-render the visual pane; no loops;
  - split scroll sync still works; visual pane has no line numbers;
  - code copy buttons/task checkboxes still work.
- [ ] **Step 4: Commit.**

---

## Next plan (do not implement here)

- **Plan 3:** complex-node source overlays (KaTeX/Mermaid/TOC/HTML/plugin/images), rich/HTML/image paste, slash-menu routing, complex table operations, cross-block selection, and final acceptance/polish.
