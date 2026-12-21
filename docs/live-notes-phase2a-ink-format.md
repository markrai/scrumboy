# Notes Ink document format

Status: Phase 2A, layout revision 1
Date: 2026-12-20

Notes Ink is the handwriting layer attached to a Todo's Markdown notes. It is stored as JSON in `todo_notes_ink.data`. The table's integer `version` column is a row-revision counter and is not the JSON document version.

This format is deliberately separate from Wall drawings, standalone drawings, and image annotations. Those continue to use the shared drawing document version 1.

## Version 1: legacy source layout

Version 1 remains accepted and is not rewritten when unchanged:

```json
{
  "version": 1,
  "width": 640,
  "height": 1200,
  "strokes": []
}
```

Its coordinates refer to the original CodeMirror source-editor surface. It has no content identity or formatting discriminator, so it must not be interpreted as formatted-layout ink.

## Version 2: identified notes layout

```json
{
  "version": 2,
  "layout": {
    "kind": "live-markdown",
    "revision": 1,
    "contentFingerprint": "fnv1a64:0123456789abcdef",
    "reference": {
      "width": 685,
      "height": 940,
      "lineCount": 18,
      "geometryFingerprint": "fnv1a64:fedcba9876543210"
    }
  },
  "strokes": []
}
```

`layout.kind` is one of:

- `live-markdown`: CodeMirror with the Phase 1 syntax-aware Live presentation.
- `plain-text`: CodeMirror without Markdown presentation extensions.

`layout.revision` identifies the rendering/measurement policy, not the data row. Revision 1 requires:

- stable syntax presentation: cursor and selection movement do not reveal delimiters;
- all asynchronous image resources loaded or failed into their final fallback;
- no pending image upload placeholders;
- a measurable scroller wider than one CSS pixel;
- the same normalized Markdown content, layout kind, editor width, line count, and computed typography/direction.

`contentFingerprint` is FNV-1a 64 over UTF-8 after normalizing CRLF and lone CR to LF. It is a deterministic identity check, not a cryptographic integrity mechanism. The server recomputes it from the Todo body whenever v2 ink is submitted.

`reference.width` and `reference.height` are positive finite CSS-pixel bounds. Height may extend below the formatted content to contain strokes, so it is not itself part of the compatibility fingerprint. `lineCount` is the normalized CodeMirror line count. `geometryFingerprint` covers width, line count, typography, and direction under layout revision 1. Media must reach its final loaded/error state before drawing; immutable asset identity is already bound by `contentFingerprint`. Keeping resource URLs out of the geometry fingerprint permits validated archive remapping without changing visual anchors and avoids viewport-dependent fingerprints in CodeMirror's virtualized DOM.

The existing limits remain in force: 512 KiB canonical document size, 1,000 strokes, 512 points per stroke, 200,000 CSS-pixel reference dimensions, finite coordinates within the reference bounds, safe stroke identifiers/colors/tools/sizes/opacities, and unique stroke identifiers. Unknown properties are rejected.

## Compatibility and mutation rules

1. Omitted Notes Ink means "leave the stored document unchanged". A text-only save never interprets missing or unknown ink as empty.
2. JSON `null` is the existing explicit clear operation.
3. A submitted v2 document must match the submitted Todo body fingerprint or the whole Todo transaction fails.
4. Replacing an existing document with another serialized format version is rejected. This prevents an older client that only understands v1 from overwriting v2.
5. Unknown versions fail hydration in the editing client, lock Draw, and block saves through the drawing safety path. The server also rejects an attempted overwrite while retaining the stored bytes.
6. Unchanged v1 and v2 documents are omitted by the client and do not increment the SQLite row revision.
7. Archive import validates the exported v2 identity before resource remapping. After validated asset/drawing URLs receive fresh identifiers, import rebinds only `contentFingerprint` to the deterministically remapped body; strokes and reference geometry are unchanged.
8. No automatic v1-to-v2 migration occurs.

## Forward compatibility

Adding semantic content anchors, responsive stroke transforms, automatic repositioning, or a new rendering policy requires a new layout revision or document version. Readers must reject rather than approximate unknown versions/revisions. Optional future metadata cannot be added to revision 1 because its validators intentionally reject unknown fields.
