# Live Notes Phase 2A architecture and qualification

Date: 2026-12-20
Branch: `feat/live-notes-foundation`
Checkpoint: `cb7d0d5d22443152ded3b12bff58880b44c0f72c`

## Outcome

Phase 2A reduces the permanent editing model to **Live | Draw**. Both states keep one CodeMirror instance and, for new Markdown-enabled handwriting, the same stable formatted surface. Markdown is still the only editable notes representation. The sanitized Preview remains a separate temporary read-only affordance for rich content not yet implemented as Live widgets.

Notes Ink now has a dedicated version 2 contract with content/layout identity and reference geometry. Version 1 documents retain their original source-layout presentation internally without exposing a third user mode. Shared drawings, Wall drawings, annotations, database schema, HTTP field names, dependency versions, and release version are unchanged.

## Architecture decisions

### Authoritative mode and presentation

`todo.ts` owns the user mode. Live is editable and Draw reconfigures the same CodeMirror state as read-only before enabling SVG pointer input. Mode changes are effects/compartment changes, not document transactions, so text history, ink history, selection, scroll state, and Markdown bytes survive transitions.

Presentation is derived from the hydrated ink document:

- no ink: ordinary contextual Live; Draw switches to the same formatting with stable delimiter hiding;
- v2 `live-markdown`: Live and Draw both use stable formatted geometry;
- v2 `plain-text`: Live and Draw both use plain CodeMirror;
- v1: an internal source-layout compatibility presentation is used while the Live control remains the user-facing state;
- incompatible/unknown v2: text remains editable, ink is retained but not overlaid, and Draw is disabled with an explicit notice.

The selector is present only when drawing is enabled and editable. This produces the required matrix:

| Markdown | Drawing | Presentation |
| --- | --- | --- |
| Enabled | Enabled | Live and Draw |
| Enabled | Disabled | Live editor, no selector |
| Disabled | Enabled | Plain text and Draw |
| Disabled | Disabled | Plain textarea, no selector |

Read-only users do not receive drawing controls. Missing CodeMirror continues to fall back to the textarea and sanitized Preview. Drawing hydration failure or an unknown ink version locks mutation and protects saves.

### Deterministic annotated geometry

The v2 policy is specified in [live-notes-phase2a-ink-format.md](live-notes-phase2a-ink-format.md). Annotated Live suppresses contextual syntax revelation, so cursor movement cannot move strokes. Pointer input starts only after the surface is measurable and image/upload geometry is stable.

Compatibility requires exact layout kind/revision, normalized content fingerprint, editor width, line count, and computed font/direction signature. Media must finish loading before pointer input; immutable resource identity remains part of the content fingerprint rather than the geometry fingerprint, which avoids viewport-dependent values from CodeMirror's virtualized DOM and permits validated archive URL remapping. A mismatch hides strokes rather than making a plausible but unsafe overlay. Reverting content or presentation restores the layer. Minimum editor height and stroke-extension height are deliberately excluded because they change the available canvas without changing text anchors; the reference height still bounds persisted points.

CodeMirror decoration construction is still full-document after an actual document change, bounded by the existing 20,000-code-point limit. Selection-only transactions now reuse decorations while the selection remains in the same syntax-node ancestry, and annotated stable mode ignores selection revelation entirely. Ink geometry is no longer measured on ordinary typing when the note has no ink.

### Persistence and transactional safety

Go and TypeScript use independent strict v2 validators. The server validates v2 identity against the Todo body inside the same create/update transaction. Existing v2 cannot be replaced by v1, and an unparsable/future stored document cannot be overwritten by a submitted older format. A rejected text/ink save rolls back both values.

The existing SQLite JSON column safely stores both versions, so no migration was necessary. Archive export retains canonical JSON. Import validates before asset remapping, then rebinds the body fingerprint after deterministic asset/drawing URL remaps without changing strokes or geometry. Backup JSON without Notes Ink continues to leave existing ink untouched on merge.

### Resource, security, and rich-content boundaries

Live decorations do not render HTML. Existing transport acquisition/release, URL validation, DOMPurify, Mermaid strict security, attachment admission, and annotation resolvers remain authoritative. Tables and Mermaid remain source representations in Live and use sanitized Preview for rich rendering. Inline images and standalone drawings retain their atomic CodeMirror widgets.

## Capability matrix

| Content | Live / Draw surface | Sanitized Preview | Phase 2A status |
| --- | --- | --- | --- |
| Headings, emphasis, strike, lists, quotes, code, links, tasks | Formatted from Lezer; syntax stable when annotated | Existing renderer | Supported |
| Inline images | Existing atomic widget; Draw waits for final geometry | Existing resource path | Supported |
| Image annotations / standalone drawings | Existing atomic widgets and formats | Existing resolver | Preserved, formats unchanged |
| Attachments | Existing Markdown insertion/link presentation | Existing link policy | Preserved |
| Tables | Source | Rendered | Deferred Live widget |
| Mermaid | Stable fenced-code presentation | Strict sanitized diagram | Deferred Live widget |
| Unsupported/incomplete Markdown | Exact source | Existing safe behavior | No approximation |
| v1 Notes Ink | Internal source compatibility surface | Live/source surface when eligible | Preserved, no migration |
| v2 matching layout | Visible and editable in Draw | Preview remains separate | Supported |
| v2 mismatched layout | Retained, hidden, Draw blocked | Not overlaid | Safe explicit fallback |

## Performance and footprint

No dependencies or vendor bytes were added in Phase 2A. CodeMirror remains 304,622 bytes raw, 95,769 gzip, and 83,085 Brotli: identical to Phase 1 and checkpoint. Main's pre-Live bundle was 267,822 / 84,302 / 73,039 bytes respectively.

The same headless Chromium 1280×900 harness used 8 warm opens, 5 samples of 200 typed characters, and 10 transitions. Main and original Phase 1 values come from `live-notes-phase1-performance.json`; checkpoint and Phase 2A raw samples are in `live-notes-phase2a-checkpoint-performance.json` and `live-notes-phase2a-current-performance.json`.

| Workload | Main | Original Phase 1 | Checkpoint cb7 | Phase 2A |
| --- | ---: | ---: | ---: | ---: |
| Cold modal/editor open | 203.26 ms | 220.79 ms | 253.08 ms | 222.89 ms |
| Warm open median | 78.14 ms | 78.73 ms | 78.37 ms | 78.35 ms |
| Type 200 chars median | 150.33 ms | 183.54 ms | 200.01 ms | 215.87 ms |
| Formatted transition median | 63.22 ms | 62.60 ms | 61.89 ms | 61.37 ms |
| 18.9k note open | 113.49 ms | 163.84 ms | 111.81 ms | 104.72 ms |
| Heap sample after long note | 10.66 MB | 13.98 MB | 11.84 MB | 9.49 MB |

Main measured Markdown → legacy Preview, original Phase 1 measured Markdown → Live, and the checkpoint/Phase 2A comparison uses the now-relevant Draw → Live transition. Long-note and heap rows are single samples and should not be treated as stable memory benchmarks. Phase 2A typing median is 7.9% above checkpoint, although their p95 samples are effectively equal (241.02 vs 239.38 ms); this remains an optimization target. Removing unconditional ink measurement improved the in-development Phase 2A typing median from 233.54 to 215.87 ms and long-note open from 130.39 to 104.72 ms.

## Qualification evidence

| Suite | Result |
| --- | --- |
| Checkpoint frontend baseline | 227 files, 3,547 tests passed |
| Checkpoint Go baseline | Passed all packages |
| Final frontend/Vitest, vendor, i18n, landing | 227 files, 3,551 tests passed |
| Focused v2/frontend tests | 5 files, 74 tests passed |
| TypeScript production build | Passed |
| Drawing Playwright | 18 passed |
| Inline-image focused rerun | 2 passed after capability assertion update |
| Complete Playwright | 144 passed |
| Targeted Go store/archive | Passed |
| Complete Go suite | Passed all packages (`go test ./... -count=1 -timeout=30m`) |
| Capacitor build/verification | 290 deterministic files and 212 reachable JS modules passed for version 3.48.2 |

Playwright covers desktop mouse/keyboard, repeated transitions, actual rendered stroke positions, long scrolling, viewport changes, light/dark and RTL state, asynchronous images, public/read-only paths, archive restoration, failure paths, and simulated mobile touch. Physical-device, stylus, Firefox, WebKit, native WebView, screen-reader, and physical IME qualification were not performed and are not claimed.

One initial complete Playwright attempt was run concurrently with the database-heavy complete Go suite and reported two server-start timeouts before application assertions (141 passed, 2 setup failures, 1 not run). The same complete 144-test Playwright command was rerun without the competing workload and passed 144/144. There are no outstanding automated-suite failures.

## Potential unintended consequences and limitations

- Editing text beneath existing v2 ink intentionally makes the saved layout incompatible. An unchanged ink document is retained; if ink is also dirty, save is blocked until text is reverted or handwriting is cleared.
- Responsive semantic anchoring is not present. Width, typography, direction, or media-size changes hide v2 ink rather than transform it.
- Public/read-only views follow the same compatibility rule; differing presentation width can produce an explicit retained/hidden state.
- Version 1 remains editable only on the internal source-layout compatibility presentation. It is not silently upgraded.
- Stable syntax on annotated notes trades contextual delimiter revelation for deterministic coordinates.
- FNV-1a detects identity mismatch but is not a security hash; authorization and transactional validation remain the security boundary.
- Full-document decoration work after typing remains measurable; selection-only reconstruction and no-ink layout work were reduced, but further incremental decoration work is a subsequent phase.
- No new dependency, database migration, API field, release bump, or changes to Wall/annotation/standalone formats were introduced.

## Subsequent phases

1. Design semantic character/range anchors and responsive transforms as a new format/revision; do not retrofit them into v2 revision 1.
2. Add sanitized Live widgets for tables and Mermaid.
3. Reduce decoration reconstruction after document changes and qualify on low-power physical hardware.
4. Add physical stylus/touch, native WebView, Firefox/WebKit, assistive-technology, and native IME coverage.
5. Evaluate an explicit user workflow for re-anchoring intentionally edited annotated notes.

## Conclusion

The available automated, build, browser, persistence, archive, packaging, and performance qualifications support a Phase 2A pass. Unperformed physical-device and cross-browser work is explicitly bounded above and does not indicate a known functional failure.

`LIVE_NOTES_PHASE2A_PASS`
