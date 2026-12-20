# Live Notes Phase 1 architecture and qualification

Date: 2026-12-19

Branch: `feat/live-notes-foundation`

Baseline: `origin/main` at `47a2371fe876ab0c0c2e78a91fb77d98241035e5`

## Outcome

Phase 1 establishes a persistent CodeMirror 6 notes editor, a syntax-aware Live mode, a single Markdown/Live/Draw segmented control, a separate safe Preview affordance, and a compact accessible drawing toolbar. Markdown remains the only editable representation. Mode transitions dispatch CodeMirror effects and compartment reconfiguration against the same `EditorView`; they do not replace the editor or mutate the document.

Qualification is **partial**, despite all available automated suites passing, because the existing version 1 handwriting format cannot identify the text layout against which coordinates were captured. The safe Phase 1 behavior therefore keeps Draw on the source layout and disables Live whenever ink exists. A formatted Draw surface that remains aligned after save/export/reopen requires a persisted layout discriminator (most naturally drawing document v2), which this phase explicitly excludes.

## Architecture

### Presentation controller

`modules/dialogs/todo.ts` owns the presentation state. Markdown, Live, and Draw are mutually exclusive primary modes. The retained sanitized Preview is a separate read-only affordance, not a second editable document.

- Markdown: CodeMirror is editable; Live decorations are absent; ink input and tools are off.
- Live: the same CodeMirror is editable; parser-derived decorations format supported syntax; ink input and tools are off.
- Draw: the same CodeMirror is read-only; the ink SVG and toolbar are active; version 1 compatibility forces source-layout decorations off.
- Preview: CodeMirror is hidden without being destroyed; the existing sanitized renderer handles rich content; ink input is always stopped first.

The controller gates each state with the existing Markdown and drawing flags, permissions, editor availability, drawing hydration state, and read-only status. If CodeMirror is unavailable, the textarea and retained Preview remain usable. Inline-image availability no longer incorrectly controls whether Markdown can use CodeMirror: with images disabled, image Markdown remains literal source and upload/widget paths stay absent.

### Live Markdown extension

`modules/dialogs/todo-live-markdown.ts` is a per-editor CodeMirror extension built from:

- a `Language` backed by the Lezer Markdown parser;
- a direct `StateField` providing ordered `Decoration` ranges;
- a `StateEffect` for presentation changes;
- existing read-only `Compartment` reconfiguration for Draw;
- parser nodes rather than regular expressions for document interpretation.

The field rebuilds decorations after document, selection, syntax-tree, or presentation changes. CodeMirror and Lezer continue to perform incremental parsing; the decoration traversal currently covers the complete document, bounded by Scrumboy's existing 20,000-code-point note limit. Existing image and standalone-drawing ranges are excluded before Live decorations are built, preserving their atomic editing behavior.

Live mode reveals the corresponding syntax when any selection touches it. Multiple selections are enabled. Draw ignores the parked selection, so selection changes cannot change its layout. Markdown bytes, mixed line endings, history, and scroll offsets remain owned by the existing editor implementation.

The design follows CodeMirror's documented [decoration](https://codemirror.net/examples/decoration/) and [state/extension](https://codemirror.net/docs/ref/) mechanisms. The Obsidian-style projects reviewed were architectural references only; no third-party Live Markdown implementation was copied.

### Preview and security boundary

The existing Markdown preview was not removed or weakened. Tables, Mermaid, rich links, images, annotations, and drawings can still use its established URL validation, resource acquisition/release, DOMPurify, and Mermaid strict-security path. The Live extension never injects Markdown HTML and does not call `innerHTML` with note content.

### Drawing and layout lifecycle

The text/drawing toggle split is removed. `notes-ink.ts` now exposes drawing state only to the mode controller. Leaving Draw aborts or finalizes pointer handling through the existing pointer lifecycle, hides tools, and disables SVG hit testing.

Layout measurement now rejects unmeasurable widths (`clientWidth <= 1`) instead of converting a hidden scroller into a valid one-pixel surface. It preserves the last valid measurement and warning state. Consequently, hiding the editor during mode changes cannot overwrite the valid reference width or create a false reflow warning. Actual width incompatibility continues to show the existing warning.

Pen, Highlighter, Eraser, Undo, Redo, and Clear use inline SVG geometry through the existing icon helper. Tooltips, ARIA labels, active/disabled/focus states, touch targets, palette, sizes, themes, and RTL layout are retained. The selected Lucide geometry is covered by the bundled `modules/drawing/LUCIDE_ICONS_LICENSE.txt`; no icon package was added.

## Live capability matrix

| Content | Live mode | Markdown mode | Sanitized Preview | Notes |
| --- | --- | --- | --- | --- |
| ATX headings | Styled; marker revealed contextually | Exact source | Rendered | Levels 1–6 |
| Bold / italic | Styled; markers revealed contextually | Exact source | Rendered | Nested parser nodes supported |
| Strikethrough | Styled; markers revealed contextually | Exact source | Rendered | Lezer extension enabled |
| Unordered lists | Styled; compact bullet when inactive | Exact source | Rendered | Source marker revealed in context |
| Ordered lists | Styled | Exact source | Rendered | Original numbering is preserved |
| Blockquotes | Styled lines; marker revealed in context | Exact source | Rendered | Multiline supported |
| Inline code | Styled; delimiters revealed in context | Exact source | Rendered | Image-like text remains literal |
| Fenced code | Styled block; fences revealed in context | Exact source | Rendered code | Language info remains source data |
| Links | Label styled; destination revealed in context | Exact source | Navigable subject to existing policy | Live links are deliberately noninteractive in Phase 1 |
| Task lists | Static checked/unchecked glyph | Exact source | Rendered | No interactive mutation in Phase 1 |
| Inline images | Existing atomic widget when flag permits | Existing atomic widget when flag permits | Rendered through existing resolver | No overlapping Live decorations |
| Image annotations | Existing atomic widget | Existing atomic widget | Rendered | Existing edit/save contracts retained |
| Standalone drawings | Existing atomic widget | Existing atomic widget | Rendered | Existing edit/save contracts retained |
| Attachments | Link/source styling only | Exact source | Existing link behavior | Existing insertion path retained |
| Tables | Source representation | Exact source | Rendered | Rich Live table widget deferred |
| Mermaid | Fenced-code source representation | Exact source | Rendered diagram | Existing strict security remains authoritative |
| Raw/unsupported/incomplete syntax | Original source | Exact source | Existing sanitized behavior | No approximation or destructive fallback |

Escapes, Unicode, incomplete Markdown, multiple selections, ordinary copy/cut/paste, undo/redo, and existing IME/maximum-length handling stay in CodeMirror. Unsupported syntax is left visible.

## Version 1 handwriting compatibility strategy

The persisted v1 document contains only `version`, dimensions, and strokes. It has no layout kind, document revision, character anchor, or feature-version marker. Source and Live layouts can differ horizontally and vertically, so the application cannot reliably infer the correct layout from v1 data.

Phase 1 therefore applies these conservative rules:

1. A story with hydrated ink opens in Markdown/source layout. Live is disabled with an explanatory localized tooltip.
2. Draw always switches the persistent CodeMirror instance to source layout before accepting a pointer.
3. As soon as a new stroke exists, Live is disabled for that open session as well. Clearing all ink safely makes Live available again.
4. Mode changes never alter the v1 document, history, coordinates, baseline, or dirty state.
5. Unchanged v1 ink is omitted from save payloads and remains byte-for-byte under the existing transactional path.
6. Public and read-only presentation continues to use the source-layout CodeMirror surface.
7. Failed hydration locks Draw and blocks a text-only save that could strand drawing data.

This preserves old and newly created v1 strokes through save, reopen, export, and import. It intentionally deviates from the requested formatted Draw surface. Solving that conflict requires persisted layout identity and is not safe to fake with timestamps, viewport heuristics, or local storage.

## Dependency and footprint review

Two exact runtime dependencies were added:

- `@codemirror/language@6.13.1` (MIT), for `Language`, language facets, and `syntaxTree` integration;
- `@lezer/markdown@1.8.3` (MIT), for the Markdown grammar plus Strikethrough and TaskList extensions.

`@codemirror/lang-markdown` was evaluated but not added because this foundation needs only the parser/language seam; the convenience package would also introduce HTML language and autocomplete dependencies. Existing CodeMirror versions, security overrides, and all unrelated dependencies were left unchanged. The lockfile, offline vendor entry, deterministic vendor metadata, generation list, PWA assets, and Capacitor reachable-module package were updated. `npm audit --omit=dev` reported zero vulnerabilities.

Vendor footprint:

| Asset | main | Phase 1 | Delta |
| --- | ---: | ---: | ---: |
| CodeMirror vendor, raw | 267,822 B | 304,622 B | +36,800 B (+13.74%) |
| gzip level 9 | 84,302 B | 95,769 B | +11,467 B (+13.60%) |
| Brotli quality 11 | 73,039 B | 83,085 B | +10,046 B (+13.75%) |

## Performance comparison

The reproducible harness is `internal/httpapi/web/scripts/qualify-live-notes-performance.mjs`. It compiled and served an archive of the baseline and the feature working tree, seeded identical 134-character and 18,900-character notes, and drove headless Playwright Chromium at 1280×900. Warm-modal and transition results are medians; raw samples are retained in `docs/live-notes-phase1-performance.json`.

| Workload | main | Phase 1 | Change |
| --- | ---: | ---: | ---: |
| Cold first editor/modal open | 203.26 ms | 220.79 ms | +8.62% |
| Warm Todo modal open (8 samples) | 78.14 ms | 78.73 ms | +0.76% |
| Warm Todo modal p95 | 79.85 ms | 128.65 ms | +61.11% (one outlier) |
| Type 200 characters (5 samples) | 150.33 ms | 183.54 ms | +22.09% |
| Formatted-mode transition (10 samples) | 63.22 ms | 62.60 ms | −0.98% |
| Render/open 18.9k note | 113.49 ms | 163.84 ms | +44.37% |
| JS heap after long note | 10,655,596 B | 13,983,868 B | +31.23% |

The baseline transition is Markdown → legacy Preview; the Phase 1 transition is Markdown → Live, so that row compares the old and new formatted-presentation actions rather than identical DOM work. Go build timings were recorded by the harness but excluded because cache warmth and run order made them non-comparable.

The 20k-note and typing regressions are material but bounded, and no input stalls or mode-transition regressions appeared in browser qualification. A later optimization should restrict decoration construction to syntax ranges that can affect visible presentation while retaining transaction mapping and selection correctness.

## Qualification evidence

All commands below were run against the feature branch after production assets were built:

| Qualification | Result |
| --- | --- |
| `npm test -- --maxWorkers=4` | 227 files, 3,546 tests passed |
| Focused Live/ink/preview/image tests | 4 files, 60 tests passed after the v1 fallback decision |
| `npx tsc --noEmit` | Passed |
| `npm run build` | Passed; vendor, i18n, landing, TypeScript, locale copy |
| `npm run test:drawing` | 17 passed after final v1 source-layout behavior |
| `npm run test:inline-images` | 24 passed |
| `npm run test:e2e` | 143 passed |
| `go test ./... -count=1 -timeout=30m` | Passed, including HTTP, MCP, migrations, and store suites |
| `npm run build:capacitor-web -- --version 3.48.2` | 289 files / 211 reachable modules; passed deterministic verification |
| `npm audit --omit=dev` | 0 vulnerabilities |

Browser coverage used Playwright Chromium with desktop mouse/keyboard, responsive/mobile viewports, CDP-simulated touch and IME, long-note scrolling, resize, light/dark themes, RTL, async images, read-only/public paths, hydration failure, archive round trips, and repeated modes. This is simulated touch, not physical-device qualification. No physical Android/iOS device, Firefox, WebKit, or assistive-technology session was available, so none is claimed.

## Potential unintended consequences

- Live is the new default only when Markdown, CodeMirror, permissions, and v1 compatibility permit it; users with ink intentionally see source mode.
- Draw reflows from Live to source before input. This is visible but deterministic and prevents persistent misalignment.
- Contextual marker revelation can reflow the edited line in Live mode, as expected for Live Preview; Draw cannot trigger this behavior.
- Parser decoration traversal increases typing and long-note cost, as measured above.
- CodeMirror remains available when inline images are disabled. Image syntax is literal and no image upload/widget capability leaks through.
- Live links are presentation-only; users use source or sanitized Preview for navigation.
- Rich content remains split between lightweight Live formatting and full sanitized Preview until later phases.
- The vendor grows by roughly 11.5 KiB gzip and the long-note heap sample grows by roughly 3.33 MB.
- Existing one-pixel measurements are ignored, so an editor that is genuinely still unmeasurable retains its last valid geometry rather than fabricating a new one.

## Subsequent phases

1. Define and qualify a drawing document layout discriminator/version before enabling formatted Draw persistence. Semantic anchors, migration, and responsive transformation remain separate design work.
2. Add safe Live widgets for tables and Mermaid using existing sanitization/resource ownership rather than HTML injection.
3. Optimize decoration updates for long notes and repeat the same harness on representative low-power mobile hardware.
4. Qualify physical touch/stylus, Android WebView, iOS WebView, Firefox, WebKit, screen readers, and native IME flows.
5. Consider safe, explicitly transactional task-checkbox and link interaction only after the editing/persistence boundary is specified.

No release version was changed, no database/API contract was added, and nothing was merged to `main`.

`LIVE_NOTES_PHASE1_PARTIAL_QUALIFICATION`
