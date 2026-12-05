# Preview-Faithful Editor — Plan 1: Two-Pane Foundation

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the four editor view modes with a source/visual/split two-pane layout whose visual pane is the real preview renderer, without yet enabling in-place visual editing.

**Architecture:** The source pane stays a CodeMirror instance and remains mounted (hidden when collapsed) as the authoritative document. The visual pane is a read-only extraction of the existing `PreviewPane` (same `renderMarkdown` / markdown-it / theme CSS / postRender pipeline). Tab bar exposes two independent pane toggles; split shows both at 50/50. Preview block source ranges are annotated now so Plan 2 can add contentEditable editing without re-rendering guesswork.

**Tech Stack:** React 18, TypeScript, CodeMirror 6, markdown-it, Zustand, Node's built-in test runner (`--experimental-transform-types`).

**Spec:** `docs/superpowers/specs/2026-12-05-preview-faithful-editor-design.md`

**Plan series:** This is Plan 1 (layout + read-only visual preview + source ranges). Plan 2 adds contentEditable editing, DOM→Markdown serialization, IME, and undo. Plan 3 adds complex-node source overlays, scroll polish, and cleanup/acceptance. Do not implement Plan 2 work here.

## Global Constraints

- Do not add runtime dependencies. Tests use `node --disable-warning=ExperimentalWarning --experimental-transform-types --test`.
- The visual pane must use the same `renderMarkdown()` / markdown-it instance, theme classes, `.editor-content` CSS, KaTeX/Mermaid postRender, and plugin postRender as the preview today. Do not create a second rendering pipeline.
- The source pane's CodeMirror must stay mounted even when the source pane is collapsed; hide it with width/flex/pointer-events, never by destroying the view.
- Visual pane never shows line numbers or a gutter (user decision, spec §8).
- Source blank lines are never rendered in the visual pane; the preview renderer already guarantees this. Do not add blank-line hiding code.
- Do not modify export, reader, slideshow, cloud, AI service, theme-file format, or image-saving rules.
- i18n: `check-i18n --strict` must pass. Reuse existing keys where possible; only zh/en label values change in this plan.
- `docs/superpowers/` must not ship in the installer: add `superpowers` to `DOCS_EXCLUDE` in `scripts/check-docs.mjs` (same treatment as `changelog`).
- Every task ends with `npx tsc --noEmit` (where applicable) and a commit.

## Review Focus

1. **Old persisted layouts**: every legacy `viewMode` (`edit`, `live`, `preview`, `split`, missing, garbage) opens the right pane after restart, with no crash and no empty editor.
2. **Pane toggles**: no sequence of clicks can hide both panes; clicking the already-only pane keeps it visible.
3. **Preview fidelity**: the visual pane's HTML/CSS/plugins are the same as today's preview, including task checkboxes, code-block buttons, TOC, links, images, KaTeX, Mermaid, and selection toolbar.
4. **Hidden source pane still works**: undo/redo, search, block edits (later), and status-bar cursor keep working while the source pane is collapsed.
5. **Layout switches and split scroll**: switching source↔visual↔split does not jump to the top; split scroll sync does not fight itself; visual pane has no line-number column.

---

### Task 1: EditorLayout pure model

**Files:**
- Create: `src/lib/editorLayout.ts`
- Test: `tests/editorLayout.test.ts`
- Modify: `package.json` (add the test file to the `test` script)

**Interfaces:**
- Produces:
  ```ts
  export type EditorLayout = 'source' | 'visual' | 'split'
  export const DEFAULT_EDITOR_LAYOUT: EditorLayout
  export function migrateViewMode(value: unknown): EditorLayout
  export function toggleSourcePane(layout: EditorLayout): EditorLayout
  export function toggleVisualPane(layout: EditorLayout): EditorLayout
  export function zenAllowedForLayout(layout: string | null | undefined): boolean
  ```

- [ ] **Step 1: Write the failing test**

```ts
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  DEFAULT_EDITOR_LAYOUT, migrateViewMode,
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
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --disable-warning=ExperimentalWarning --experimental-transform-types --test tests/editorLayout.test.ts`
Expected: FAIL — `Cannot find module '../src/lib/editorLayout.ts'`.

- [ ] **Step 3: Implement `src/lib/editorLayout.ts`**

Implement the five exports exactly as typed above. `migrateViewMode` returns `'source'` for `'source'`/`'edit'`, `'visual'` for `'visual'`/`'live'`/`'preview'`, `'split'` for `'split'`, and `'visual'` for anything else.

- [ ] **Step 4: Run test to verify it passes**

Run: `node --disable-warning=ExperimentalWarning --experimental-transform-types --test tests/editorLayout.test.ts`
Expected: PASS (4 tests).

- [ ] **Step 5: Add the test to `package.json`**

Append `tests/editorLayout.test.ts` to the `test` script's file list. Do not remove existing entries. (Task 6 adds its own test file.)

- [ ] **Step 6: Commit**

```bash
git add src/lib/editorLayout.ts tests/editorLayout.test.ts package.json
git commit -m "feat(editor): add EditorLayout model and pane toggles"
```

---

### Task 2: Store and persistence migration

**Files:**
- Modify: `src/stores/editorStore.ts`
- Modify: `src/lib/editorStorage.ts`
- Test: `tests/editorStorage.test.ts`

**Interfaces:**
- `FileTab.layout: EditorLayout` replaces `FileTab.viewMode: ViewMode`.
- Store actions `updateLayout(layout: EditorLayout): void` and `setLayout(tabId: string, layout: EditorLayout): void` replace `updateViewMode` / `setViewMode`.
- `PersistedEditorState` / `ContentTab` persist `layout: EditorLayout`; `ContentTab` keeps an optional legacy `viewMode?: string` so `merge` can migrate old records.
- New tabs and opened files default to `DEFAULT_EDITOR_LAYOUT` (`'visual'`).

- [ ] **Step 1: Write the failing storage test**

In `tests/editorStorage.test.ts`, update the fixture's `viewMode: 'edit'` to `layout: 'source'`. Add:

```ts
test('buildMetaTabs preserves layout and tolerates a legacy viewMode record', () => {
  const tabs: ContentTab[] = [
    tab({ id: 'a', content: 'x', layout: 'visual' }),
    tab({ id: 'b', content: 'y', layout: 'split', viewMode: 'preview' }),
  ]
  const meta = buildMetaTabs(tabs, new Map())
  assert.equal(meta[0].layout, 'visual')
  assert.equal(meta[1].layout, 'split')
})
```

Use the existing `tab()` helper in `tests/editorStorage.test.ts`; update its default fixture from `viewMode: 'edit'` to `layout: 'source'`. Adjust any existing expected object shapes that include `viewMode`.

- [ ] **Step 2: Run test to verify it fails**

Run: `node --disable-warning=ExperimentalWarning --experimental-transform-types --test tests/editorStorage.test.ts`
Expected: FAIL — `layout` missing / type error.

- [ ] **Step 3: Update `src/lib/editorStorage.ts`**

- Import `EditorLayout` from `../lib/editorLayout.ts`.
- Replace `viewMode: ViewMode` with `layout: EditorLayout` in `ContentTab`.
- Add `viewMode?: string` to `ContentTab` only for reading old records.
- `buildMetaTabs` already spreads the tab object, so `layout` is preserved automatically; do not add a `viewMode` field to new records.

- [ ] **Step 4: Update `src/stores/editorStore.ts`**

- Import `EditorLayout`, `DEFAULT_EDITOR_LAYOUT`, `migrateViewMode`.
- Replace `export type ViewMode` with `export type { EditorLayout }` (or import/re-export).
- `FileTab.layout: EditorLayout`.
- `updateLayout(layout)` and `setLayout(tabId, layout)`; remove `updateViewMode`/`setViewMode`.
- `openFile` / `openRemoteFile` / `openNewFile` create tabs with `layout: DEFAULT_EDITOR_LAYOUT`.
- `partialize` writes `layout: t.layout`.
- `merge` maps each tab with `layout: migrateViewMode((t as any).layout ?? (t as any).viewMode)`.

- [ ] **Step 5: Run storage test and type-check**

Run: `node --disable-warning=ExperimentalWarning --experimental-transform-types --test tests/editorStorage.test.ts`
Expected: PASS.
Run: `npx tsc --noEmit`
Expected: no output.

- [ ] **Step 6: Commit**

```bash
git add src/stores/editorStore.ts src/lib/editorStorage.ts tests/editorStorage.test.ts
git commit -m "feat(editor): persist pane layout with legacy viewMode migration"
```

---

### Task 3: Zen mode and App wiring

**Files:**
- Modify: `src/lib/zenMode.ts`
- Modify: `tests/zenMode.test.ts`
- Modify: `src/App.tsx`

**Interfaces:**
- `zenAllowedForViewMode` → `zenAllowedForLayout` (reuse the implementation in `editorLayout.ts`; keep `zenMode.ts` as the public module if existing imports expect it).
- `App`: `layout = tab?.layout ?? DEFAULT_EDITOR_LAYOUT`.
- `viewCycle` cycles `['source', 'visual', 'split']`.
- Startup paths that set `'preview'` now set `'visual'`.

- [ ] **Step 1: Update the failing zen test**

Replace the old assertions with:

```ts
import { zenAllowedForLayout } from '../src/lib/editorLayout.ts'

test('zen only allows single-pane layouts', () => {
  assert.equal(zenAllowedForLayout('source'), true)
  assert.equal(zenAllowedForLayout('visual'), true)
  assert.equal(zenAllowedForLayout('split'), false)
  assert.equal(zenAllowedForLayout('preview'), false)
  assert.equal(zenAllowedForLayout(undefined), false)
})
```

Remove the old `zenAllowedForViewMode` import/assertions.

- [ ] **Step 2: Run test to verify it fails**

Run: `node --disable-warning=ExperimentalWarning --experimental-transform-types --test tests/zenMode.test.ts`
Expected: FAIL — module/name not found.

- [ ] **Step 3: Update `zenMode.ts` and `App.tsx`**

- `zenMode.ts`: re-export `zenAllowedForLayout` from `./editorLayout.ts` (or import it); remove `ZenViewMode` if unused.
- `App.tsx`: replace all `viewMode` uses with `layout`; `updateViewMode`/`setViewMode` → `updateLayout`/`setLayout`; `viewCycle` order `['source', 'visual', 'split']`; startup `setViewMode(tabId, 'preview')` → `setLayout(tabId, 'visual')`; zen effect uses `zenAllowedForLayout(layout)`.
- Keep the `viewCycle` keybinding action name unchanged.

- [ ] **Step 4: Run tests and type-check**

Run: `node --disable-warning=ExperimentalWarning --experimental-transform-types --test tests/zenMode.test.ts`
Expected: PASS.
Run: `npx tsc --noEmit`
Expected: no output (TabBar/StatusBar/Toolbar still reference old props; this may fail until Task 4 — if so, do Task 3 and Task 4 as one commit).

- [ ] **Step 5: Commit** (combine with Task 4 if tsc requires it)

```bash
git add src/lib/zenMode.ts tests/zenMode.test.ts src/App.tsx src/components/TabBar.tsx src/components/StatusBar.tsx src/components/Toolbar.tsx src/i18n/zh.ts src/i18n/en.ts
git commit -m "feat(editor): switch app shell to pane layout"
```

---

### Task 4: TabBar, StatusBar, Toolbar

**Files:**
- Modify: `src/components/TabBar.tsx`
- Modify: `src/components/StatusBar.tsx`
- Modify: `src/components/Toolbar.tsx`
- Modify: `src/App.tsx`
- Modify: `src/i18n/zh.ts`, `src/i18n/en.ts`

**Interfaces:**
- `TabBar` uses `layout` and `toggleSourcePane` / `toggleVisualPane`.
- Two toggle buttons: `源码` (active for `source`/`split`) and `可视化` (active for `visual`/`split`). Present button unchanged.
- `StatusBar` drops `isPreviewMode` / `onTogglePreview` and the preview toggle button. `App` stops passing them.
- `Toolbar` drops `previewMode`; the format toolbar is never locked by view mode. `App` stops passing it.

- [ ] **Step 1: Implement TabBar toggles**

Replace the four view buttons with two buttons. Each calls `useEditorStore.getState().updateLayout(toggleSourcePane(layout))` / `toggleVisualPane(layout)`. Keep the existing icons where sensible (`Code` for source, `Sparkles` for visual), remove the split/preview buttons. Keep the Present button.

- [ ] **Step 2: Remove StatusBar preview toggle**

Delete the `isPreviewMode` / `onTogglePreview` props and the eye/code button. Remove the corresponding props from `App`'s `<StatusBar>`.

- [ ] **Step 3: Remove Toolbar preview lock**

Delete `previewMode` from `ToolbarProps`, destructuring, `isFormatCollapsed` (remove the `|| previewMode` term), the disabled/tooltip branches, and `App`'s `previewMode={...}`.

- [ ] **Step 4: Update zh/en labels**

`src/i18n/zh.ts`: `liveMode: '可视化'`, `liveTitle: '可视化视图'`.
`src/i18n/en.ts`: `liveMode: 'Visual'`, `liveTitle: 'Visual view'`.
Leave other locales and unused keys untouched.

- [ ] **Step 5: Verify**

Run: `npx tsc --noEmit` → no output.
Run: `npm run check:i18n` → passes.
Manual: click both toggles in every state; confirm at least one pane remains and the active highlight matches.

- [ ] **Step 6: Commit**

```bash
git add src/components/TabBar.tsx src/components/StatusBar.tsx src/components/Toolbar.tsx src/App.tsx src/i18n/zh.ts src/i18n/en.ts
git commit -m "feat(editor): replace view buttons with source/visual pane toggles"
```

---

### Task 5: Extract PreviewPane

**Files:**
- Create: `src/components/PreviewPane.tsx`
- Modify: `src/components/Editor.tsx`

**Interfaces:**
- New default export `PreviewPane` with the existing `PreviewPaneProps` (`content`, `currentTheme`, `onContentChange`, `enabledPlugins`, `pluginConfigs`, `onToast`, `themeRevision`).
- No behavior change: the same HTML rendering, task toggles, code-block buttons, links, images, TOC, selection behavior.

- [ ] **Step 1: Move the component**

Move `PreviewPane`, `PreviewPaneProps`, `replaceBrokenImage`, and `setFenceLanguage` (if only preview uses it) from `Editor.tsx` into `src/components/PreviewPane.tsx`. Move only the imports those symbols need. Keep the code byte-for-byte where possible; do not refactor behavior in this task.

- [ ] **Step 2: Import it in Editor**

`Editor.tsx` imports `PreviewPane` and uses it in the same place as before. Remove now-unused imports (e.g. `renderMarkdown`, plugin/postRender imports if only preview used them) — let `tsc`/eslint guide this.

- [ ] **Step 3: Verify**

Run: `npx tsc --noEmit` → no output.
Run: `vite build` or `npm run build` → passes (after Plan 1 Task 8 checks; at minimum `npx vite build`).
Manual: preview still renders; task checkbox writes back; code-block copy/wrap/language buttons work; links open externally; TOC scrolls; images render.

- [ ] **Step 4: Commit**

```bash
git add src/components/PreviewPane.tsx src/components/Editor.tsx
git commit -m "refactor(editor): extract PreviewPane from Editor"
```

---

### Task 6: Preview block source ranges

**Files:**
- Modify: `src/lib/markdownRenderer.ts`
- Create: `src/lib/previewSourceMap.ts`
- Test: `tests/markdownRenderer.test.ts`
- Test: `tests/previewSourceMap.test.ts`

**Interfaces:**
- Rendered top-level blocks carry:
  ```html
  data-md-start="4" data-md-end="6" data-md-block-id="paragraph_open:4-6"
  ```
  where `start` is 1-based and `end` is exclusive (1-based). Keep the existing `data-source-line`.
- New pure module:
  ```ts
  export interface PreviewBlockRange { start: number; end: number }
  export function readBlockRange(el: Element): PreviewBlockRange | null
  export function replaceBlockSource(content: string, range: PreviewBlockRange, markdown: string): string
  ```

- [ ] **Step 1: Write failing renderer tests**

In `tests/markdownRenderer.test.ts` add:

```ts
import { renderMarkdown } from '../src/lib/markdownRenderer.ts'

test('top-level blocks carry data-md-start/end ranges', () => {
  const html = renderMarkdown('# Title\n\nFirst paragraph\n\n- a\n- b\n\n```js\ncode\n```\n')
  assert.match(html, /<h1[^>]*data-md-start="1"[^>]*data-md-end="2"/)
  assert.match(html, /<p[^>]*data-md-start="3"[^>]*data-md-end="4"/)
  assert.match(html, /<ul[^>]*data-md-start="5"[^>]*data-md-end="7"/)
  assert.match(html, /<pre[^>]*data-md-start="8"[^>]*data-md-end="11"/)
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --disable-warning=ExperimentalWarning --experimental-transform-types --test tests/markdownRenderer.test.ts`
Expected: FAIL — attributes missing.

- [ ] **Step 3: Implement the renderer annotations with an absolute-line offset**

⚠️ `renderMarkdown` renders `splitFrontMatter(content).body`, so markdown-it's `tok.map` is **body-relative**. Without an offset, every range is too small by the number of front-matter lines, and block editing would target the wrong lines (or the front matter itself).

- In `renderMarkdown`, strip a leading BOM before splitting:
  `splitFrontMatter` scans a BOM-stripped copy but slices `body` from the original string, so a BOM makes `range`/`body` disagree by one character and every line number shifts by +1. The render boundary must use `normalizeMarkdownMarkers(content).replace(/^﻿/, '')` before `splitFrontMatter`. (Final-review fix; covered by the BOM + front-matter task test.)
- In `renderMarkdown`, capture the split result once:
  ```ts
  const normalized = normalizeMarkdownMarkers(content).replace(/^﻿/, '')
  const split = splitFrontMatter(normalized)
  const prefix = normalized.slice(0, split.range.to)
  const lineOffset = split.range.to > 0
    ? prefix.split('\n').length - (prefix.endsWith('\n') ? 1 : 0)
    : 0
  return getMarkdownIt(pluginExtenders).render(split.body, { lineOffset })
  ```
- In `injectSourceLineMap`, read `const offset = Number(state.env?.lineOffset ?? 0)` and add the offset to `data-source-line`, `data-md-start`, and `data-md-end`.
- Add for `tok.level === 0`: `data-md-start`, `data-md-end`, `data-md-block-id` as above.
- Extend the fence renderer's HTML injection to include `data-md-*` (same pattern as `data-source-line`). For `html_block`, skip in this task (no safe wrapper); paragraphs, headings, lists, quotes, tables, hr, fences, and code_block are covered.
- For custom plugins (TOC, alerts, mermaid), add the attributes in their renderer rules if they emit top-level elements; otherwise record as a Plan 3 follow-up.

Add a front-matter regression test:

```ts
test('source ranges include front matter lines', () => {
  const html = renderMarkdown('---\ntitle: x\n---\n\n# T\n')
  assert.match(html, /<h1[^>]*data-md-start="5"[^>]*data-md-end="6"/)
  assert.match(html, /<h1[^>]*data-source-line="5"/)
})
```

Also add a test that task/fence write-back consumers still receive absolute lines when front matter exists (the existing `data-source-line` was body-relative and therefore buggy in this case).

- [ ] **Step 4: Implement `previewSourceMap.ts` and its tests**

```ts
export function replaceBlockSource(content: string, range: PreviewBlockRange, markdown: string): string
```
- Split `content` into lines (preserve the original line ending style by joining with `\n`; the editor normalizes).
- Validate `1 <= range.start <= range.end <= lines.length + 1`.
- Replace `lines.slice(range.start - 1, range.end - 1)` with `markdown.split('\n')`.
- Join and preserve a trailing newline if the original had one.

Tests:
```ts
test('replaceBlockSource replaces only the target block', () => {
  const src = '# T\n\nold\n\nkeep\n'
  assert.equal(replaceBlockSource(src, { start: 3, end: 4 }, 'new'), '# T\n\nnew\n\nkeep\n')
})
test('replaceBlockSource supports a multi-line block expansion', () => {
  const src = 'a\n\nold\n\nb\n'
  assert.equal(replaceBlockSource(src, { start: 3, end: 4 }, 'x\ny'), 'a\n\nx\ny\n\nb\n')
})
test('parseBlockRange parses and validates attributes', () => {
  assert.deepEqual(parseBlockRange('4', '6'), { start: 4, end: 6 })
  assert.equal(parseBlockRange(null, '6'), null)
  assert.equal(parseBlockRange('4', null), null)
  assert.equal(parseBlockRange('0', '2'), null)
  assert.equal(parseBlockRange('5', '4'), null)
  assert.equal(parseBlockRange('x', '6'), null)
})
```
Add `export function parseBlockRange(start: string | null, end: string | null): PreviewBlockRange | null` for pure testing; `readBlockRange` calls it with `el.getAttribute`.

- [ ] **Step 5: Add `tests/previewSourceMap.test.ts` to the `test` script and run tests**

Append the file to `package.json`'s `test` script, then run:
`node --disable-warning=ExperimentalWarning --experimental-transform-types --test tests/markdownRenderer.test.ts tests/previewSourceMap.test.ts`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add src/lib/markdownRenderer.ts src/lib/previewSourceMap.ts tests/markdownRenderer.test.ts tests/previewSourceMap.test.ts
git commit -m "feat(preview): annotate top-level blocks with Markdown ranges"
```

---

### Task 7: Two-pane Editor layout

**Files:**
- Modify: `src/components/Editor.tsx`
- Modify: `src/App.tsx`
- Modify: `src/styles/globals.css` (only if the old mode flex rules need replacing)

**Interfaces:**
- `Editor` receives `layout: EditorLayout` (replacing `viewMode`).
- **Both panes stay mounted.** Export reads `document.querySelector('.editor-content').innerHTML` and DOCX highlighting reads the same live preview DOM; unmounting the visual pane in `source` layout would break export. Keep `PreviewPane` mounted and hide it with width/flex/pointer-events, exactly like the source CodeMirror is hidden in `visual` layout.
- Source pane:
  - visible when `layout !== 'visual'`, flex `1 1 0%` (split) or `1 1 100%` (source);
  - hidden when `layout === 'visual'`: `flex: 0 0 0%`, `width: 0`, `overflow: hidden`, `pointerEvents: 'none'`.
- Visual pane (`PreviewPane`) is mounted always; flex `1` (split) or `1 1 100%` (visual); hidden with the same width/flex/pointer-events treatment when `layout === 'source'`.
- Split shows the 1px divider.
- Scroll sync runs only in `split`; single-pane scroll spy runs on the visible pane.
- `ContentWidthHandles` is visible when `layout !== 'split'`; its mode is `'source' | 'visual'`.
- Layout switching records the current top source line and restores it in the new layout.

- [ ] **Step 1: Replace viewMode plumbing**

In `Editor.tsx`, change `externalViewMode` → `layout`, remove the old `viewMode` fallback, and update every `viewMode === ...` branch to the new layout. Remove the old `edit/live/preview` branches that no longer exist. Keep the live editor code for Plan 2 (do not delete `liveEditExtension` yet).

- [ ] **Step 2: Implement pane visibility**

Replace the old flex styles in the JSX with the layout rules above. Ensure the source wrapper stays mounted in `visual` mode. Do not use `display:none` on the CodeMirror host (it breaks measurement when re-shown; use width/flex/overflow).

- [ ] **Step 3: Adapt scroll sync and scroll spy**

- Split sync: same `getPreviewLines` / `findNearestLine` code, gated by `layout === 'split'`.
- Single: source mode listens to the source scroller; visual mode listens to the preview container headings (existing preview branch).
- Layout switch: reuse the existing saved-line logic; when going to `visual`, use `data-source-line` in the preview; when going to `source`, use the CM line.

- [ ] **Step 4: Adapt ContentWidthHandles**

`visible={layout !== 'split'}`; `mode={layout === 'visual' ? 'visual' : 'source'}`; `getContentEl` picks `.editor-content` for visual and `.cm-content` for source; `getScrollEl` picks the preview container for visual and `.cm-scroller` for source.

- [ ] **Step 5: Verify**

Run: `npx tsc --noEmit` → no output.
Manual:
- source-only: editor fills width; line numbers per setting; search/undo work.
- visual-only: preview fills width; no gutter/line-number column; task/code/TOC interactions work; Ctrl+F still opens search (Plan 2 will route it).
- split: 50/50; scrolling either pane keeps the other roughly aligned; no oscillation.
- Toggle layouts and F3: top line does not jump to the top unexpectedly.
- Narrow window: split does not collapse to zero width.

- [ ] **Step 6: Commit**

```bash
git add src/components/Editor.tsx src/App.tsx src/styles/globals.css
git commit -m "feat(editor): render source and preview as collapsible panes"
```

---

### Task 8: Docs, packaging, and full verification

**Files:**
- Modify: `scripts/check-docs.mjs`
- Modify: `help.md`, `README.md`
- Modify: `package.json` (test script entries from Tasks 1/6)

**Interfaces:**
- `docs/superpowers/` is excluded from the package mirror.
- Help/README describe the two panes and three layouts (source / visual / split), no separate preview view.

- [ ] **Step 1: Exclude process docs from packaging**

In `scripts/check-docs.mjs`, add `'superpowers'` to `DOCS_EXCLUDE` next to `'changelog'`. Update the comment to say process/spec/plan docs do not ship.

- [ ] **Step 2: Update help/README view sections**

Replace the four-view table/description with:
- 源码栏 (source): raw Markdown, line numbers.
- 可视化栏 (visual): the preview rendering; no line numbers. (Editing inside it arrives in Plan 2 — do not claim it yet.)
- Two panes collapse independently or sit 50/50 side by side.
- F3 cycles source → visual → split.
Keep the rest of the docs intact.

- [ ] **Step 3: Run all checks**

Run: `npm install` (the current checkout has no `node_modules`).
Run: `npm test` → all tests pass.
Run: `npx tsc --noEmit` → no output.
Run: `npm run build` → passes, including `check-i18n --strict`, `check-themes`, `check-docs`, `check-docs-site`.

- [ ] **Step 4: Manual acceptance**

- Restart with an old persisted `viewMode` (edit/live/preview/split) → correct pane.
- Every toggle sequence keeps at least one pane.
- Visual pane renders the same document as today's preview (compare side by side).
- Source pane hidden but search/undo still operate on it.
- Split scroll sync and layout switching do not jump.
- Visual pane has no line-number gutter.

- [ ] **Step 5: Commit**

```bash
git add scripts/check-docs.mjs help.md README.md package.json
git commit -m "docs: describe pane layout and exclude process docs from packaging"
```

---

## Next plans (do not implement here)

- **Plan 2:** `contentEditable` on the visual pane, `VisualNode` tree + DOM→Markdown serializer, per-block commit, IME guards, visual undo/redo, paragraph/heading/list/quote/table/code editing, basic Enter/Backspace.
  - Must also settle and implement: **flush-before-save/export/close/tab-switch/layout-switch/reading/slideshow** (visual edits mark the tab dirty; save/export must see them); **empty-document entry** (an empty body has no block to click — add a click-to-create placeholder or route empty new documents to source); **paste handling** (plain text vs rich/HTML/images); **visual formatting/slash-menu/selection-toolbar scope**.
  - Export must strip contentEditable attributes and editing chrome before reading `.editor-content` innerHTML, or use a dedicated export render.
- **Plan 3:** complex-node source overlays (KaTeX/Mermaid/TOC/HTML/plugin/images), paste/formatting/slash-menu routing in the visual pane, scroll polish, final cleanup/acceptance.

### Staging note

Plan 1's visual pane is a read-only preview. The spec's default `visual` layout means a new empty document lands in a pane that cannot be typed into until Plan 2. Plan 1 is a foundation, not a release: during manual verification use the source toggle to edit. If this must be user-facing before Plan 2, temporarily set `DEFAULT_EDITOR_LAYOUT = 'source'` and migrate `live`/`preview` to `source`; Plan 2 restores the spec's `visual` default.
