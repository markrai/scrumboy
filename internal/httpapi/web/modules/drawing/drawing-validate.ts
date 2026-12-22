import {
  MAX_DRAWING_DIMENSION,
  MAX_NOTES_INK_BYTES,
  MAX_NOTES_INK_DIMENSION,
  MAX_NOTES_INK_STROKES,
  MAX_STROKE_POINTS,
  MAX_STROKE_SIZE,
  MAX_TODO_DRAWING_BYTES,
  MAX_TODO_DRAWING_STROKES,
  MAX_WORLD_COORDINATE,
  STROKE_COLOR_RE,
  STROKE_ID_RE,
  type DrawingDocument,
  type DrawingPoint,
  type DrawingStroke,
} from "./drawing-types.js";
import {
  isNotesInkFingerprint,
  inspectNotesInkResponsiveGeometry,
  NOTES_INK_LAYOUT_REVISION,
  type NotesInkDocument,
  type NotesInkDocumentV2,
  type NotesInkInspection,
} from "./notes-ink-document.js";

function finite(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v);
}

export type StrokeBoundsMode = { kind: "document"; width: number; height: number } | { kind: "world" };

export function sanitizeStroke(raw: unknown, bounds: StrokeBoundsMode): DrawingStroke | null {
  if (!raw || typeof raw !== "object") return null;
  const s = raw as Record<string, unknown>;
  if (typeof s.id !== "string" || !STROKE_ID_RE.test(s.id)) return null;
  if (s.tool !== "pen" && s.tool !== "highlighter") return null;
  if (typeof s.color !== "string" || !STROKE_COLOR_RE.test(s.color)) return null;
  if (!finite(s.size) || s.size <= 0 || s.size > MAX_STROKE_SIZE) return null;
  if (!finite(s.opacity) || s.opacity < 0 || s.opacity > 1) return null;
  if (!Array.isArray(s.points) || s.points.length === 0 || s.points.length > MAX_STROKE_POINTS) return null;
  const points: DrawingPoint[] = [];
  for (const p of s.points) {
    if (!Array.isArray(p) || p.length !== 3) return null;
    const [x, y, pr] = p;
    if (!finite(x) || !finite(y) || !finite(pr) || pr < 0 || pr > 1) return null;
    if (bounds.kind === "document") {
      if (x < 0 || y < 0 || x > bounds.width || y > bounds.height) return null;
    } else if (Math.abs(x) > MAX_WORLD_COORDINATE || Math.abs(y) > MAX_WORLD_COORDINATE) {
      return null;
    }
    points.push([x, y, pr]);
  }
  const createdAt = finite(s.createdAt) ? s.createdAt : 0;
  const out: DrawingStroke = {
    id: s.id,
    tool: s.tool,
    color: s.color,
    size: s.size,
    opacity: s.opacity,
    points,
    createdAt,
  };
  if (finite(s.by)) out.by = s.by;
  return out;
}

export type DocumentLimits = { maxStrokes: number; maxDimension: number };

const REFERENCE_LIMITS: DocumentLimits = { maxStrokes: MAX_TODO_DRAWING_STROKES, maxDimension: MAX_DRAWING_DIMENSION };
export const NOTES_INK_LIMITS: DocumentLimits = { maxStrokes: MAX_NOTES_INK_STROKES, maxDimension: MAX_NOTES_INK_DIMENSION };

function exactKeys(value: Record<string, unknown>, allowed: readonly string[]): boolean {
  const keys = Object.keys(value).sort();
  const expected = [...allowed].sort();
  return keys.length === expected.length && keys.every((key, index) => key === expected[index]);
}

function sanitizeNotesInkV2(raw: Record<string, unknown>): NotesInkDocumentV2 | null {
  if (!exactKeys(raw, ["layout", "strokes", "version"])) return null;
  const layout = raw.layout;
  if (!layout || typeof layout !== "object" || Array.isArray(layout)) return null;
  const l = layout as Record<string, unknown>;
  const hasResponsive = Object.prototype.hasOwnProperty.call(l, "responsive");
  if (!exactKeys(l, ["contentFingerprint", "kind", "reference", "revision", ...(hasResponsive ? ["responsive"] : [])])) return null;
  if (l.kind !== "live-markdown" && l.kind !== "plain-text") return null;
  if (typeof l.revision !== "number" || !Number.isInteger(l.revision) || l.revision < 1 || l.revision > NOTES_INK_LAYOUT_REVISION || !isNotesInkFingerprint(l.contentFingerprint)) return null;
  const reference = l.reference;
  if (!reference || typeof reference !== "object" || Array.isArray(reference)) return null;
  const r = reference as Record<string, unknown>;
  if (!exactKeys(r, ["geometryFingerprint", "height", "lineCount", "width"])) return null;
  if (!finite(r.width) || !finite(r.height) || r.width <= 0 || r.height <= 0) return null;
  if (r.width > NOTES_INK_LIMITS.maxDimension || r.height > NOTES_INK_LIMITS.maxDimension) return null;
  if (typeof r.lineCount !== "number" || !Number.isSafeInteger(r.lineCount) || r.lineCount < 1 || r.lineCount > 20001) return null;
  if (!isNotesInkFingerprint(r.geometryFingerprint)) return null;
  if (!Array.isArray(raw.strokes) || raw.strokes.length > NOTES_INK_LIMITS.maxStrokes) return null;
  const strokes: DrawingStroke[] = [];
  const seen = new Set<string>();
  for (const candidate of raw.strokes) {
    if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) return null;
    const fields = candidate as Record<string, unknown>;
    const hasBy = Object.prototype.hasOwnProperty.call(fields, "by");
    const strokeKeys = ["color", "createdAt", "id", "opacity", "points", "size", "tool", ...(hasBy ? ["by"] : [])];
    if (!exactKeys(fields, strokeKeys)) return null;
    if (!Number.isSafeInteger(fields.createdAt) || (fields.createdAt as number) < 0) return null;
    if (hasBy && !Number.isSafeInteger(fields.by)) return null;
    const stroke = sanitizeStroke(fields, { kind: "document", width: r.width, height: r.height });
    if (!stroke || seen.has(stroke.id)) return null;
    seen.add(stroke.id);
    strokes.push(stroke);
  }
  const responsive = hasResponsive && l.revision === NOTES_INK_LAYOUT_REVISION
    ? inspectNotesInkResponsiveGeometry(l.responsive, {
      width: r.width, height: r.height, lineCount: r.lineCount as number, geometryFingerprint: r.geometryFingerprint,
    }) : null;
  if (hasResponsive && !responsive) return null;
  const document: NotesInkDocumentV2 = {
    version: 2,
    layout: {
      kind: l.kind,
      revision: l.revision as NotesInkDocumentV2["layout"]["revision"],
      contentFingerprint: l.contentFingerprint,
      reference: {
        width: r.width,
        height: r.height,
        lineCount: r.lineCount as number,
        geometryFingerprint: r.geometryFingerprint,
      },
      ...(responsive ? { responsive } : {}),
    },
    strokes,
  };
  return new TextEncoder().encode(JSON.stringify(document)).length <= MAX_NOTES_INK_BYTES ? document : null;
}

export function inspectNotesInk(raw: unknown): NotesInkInspection {
  if (raw == null) return { status: "none", document: null };
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { status: "unsupported", document: null, version: null };
  }
  const version = (raw as Record<string, unknown>).version;
  if (version === 1) {
    const document = sanitizeDrawingDocument(raw, NOTES_INK_LIMITS);
    return document
      ? { status: "supported", document }
      : { status: "unsupported", document: null, version: 1 };
  }
  if (version === 2) {
    const document = sanitizeNotesInkV2(raw as Record<string, unknown>);
    return document
      ? { status: "supported", document }
      : { status: "unsupported", document: null, version: 2 };
  }
  return { status: "unsupported", document: null, version: typeof version === "number" ? version : null };
}

export function sanitizeNotesInk(raw: unknown): NotesInkDocument | null {
  const inspected = inspectNotesInk(raw);
  return inspected.status === "supported" ? inspected.document : null;
}

export function sanitizeDrawingDocument(raw: unknown, limits: DocumentLimits = REFERENCE_LIMITS): DrawingDocument | null {
  if (!raw || typeof raw !== "object") return null;
  const d = raw as Record<string, unknown>;
  if (d.version !== 1) return null;
  if (!finite(d.width) || !finite(d.height)) return null;
  if (d.width <= 0 || d.height <= 0 || d.width > limits.maxDimension || d.height > limits.maxDimension) return null;
  if (!Array.isArray(d.strokes) || d.strokes.length > limits.maxStrokes) return null;
  const strokes: DrawingStroke[] = [];
  const seen = new Set<string>();
  for (const raw of d.strokes) {
    const s = sanitizeStroke(raw, { kind: "document", width: d.width, height: d.height });
    if (!s || seen.has(s.id)) return null;
    seen.add(s.id);
    strokes.push(s);
  }
  return { version: 1, width: d.width, height: d.height, strokes };
}

export function drawingByteSize(doc: DrawingDocument): number {
  return new TextEncoder().encode(JSON.stringify(doc)).length;
}

export function drawingFitsBudget(doc: DrawingDocument): boolean {
  return doc.strokes.length <= MAX_TODO_DRAWING_STROKES && drawingByteSize(doc) <= MAX_TODO_DRAWING_BYTES;
}
