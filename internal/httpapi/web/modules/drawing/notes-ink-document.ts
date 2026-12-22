import { MAX_NOTES_INK_DIMENSION, type DrawingDocument, type DrawingStroke } from "./drawing-types.js";

export const NOTES_INK_LAYOUT_REVISION = 5 as const;
export const NOTES_INK_FINGERPRINT_PREFIX = "fnv1a64:";

export type NotesInkLayoutKind = "live-markdown" | "plain-text";
export type NotesInkLayoutRevision = 1 | 2 | 3 | 4 | typeof NOTES_INK_LAYOUT_REVISION;

export type NotesInkReferenceGeometry = {
  width: number;
  height: number;
  lineCount: number;
  geometryFingerprint: string;
};

export type NotesInkLayoutV2 = {
  kind: NotesInkLayoutKind;
  revision: NotesInkLayoutRevision;
  contentFingerprint: string;
  reference: NotesInkReferenceGeometry;
};

/** Legacy source-layout Notes Ink. Shared drawing documents remain version 1 only. */
export type NotesInkDocumentV1 = DrawingDocument;

/** Dedicated Notes Ink v2. It is deliberately not a DrawingDocument. */
export type NotesInkDocumentV2 = {
  version: 2;
  layout: NotesInkLayoutV2;
  strokes: DrawingStroke[];
};

export type NotesInkDocument = NotesInkDocumentV1 | NotesInkDocumentV2;

/** Mutation-only envelope. The server clears only when this complete identity still matches. */
export type NotesInkExpected = NotesInkDocument | string;
export type NotesInkClearRequest = { clear: NotesInkExpected };
/** Mutation-only envelope. The server replaces only when the loaded document still matches. */
export type NotesInkReplaceRequest = {
  replace: { expected: NotesInkExpected; document: NotesInkDocument };
};
export type NotesInkSaveValue = NotesInkDocument | NotesInkClearRequest | NotesInkReplaceRequest;

export type NotesInkAppendSnapshot = {
  body: string;
  styleKey: string;
  blocks: readonly { top: number; height: number }[];
};

export function isNotesInkAppendProse(body: string): boolean {
  return body.split("\n").every((line) => line === "" || /^[A-Za-z][A-Za-z0-9 ,.!?;:'()-]*$/.test(line));
}

export function canPreserveNotesInkAppend(
  previous: NotesInkAppendSnapshot,
  current: NotesInkAppendSnapshot,
  strokes: readonly DrawingStroke[],
): boolean {
  if (!previous.body.trim() || !isNotesInkAppendProse(previous.body) || !isNotesInkAppendProse(current.body)) return false;
  if (!current.body.startsWith(previous.body + "\n") || previous.styleKey !== current.styleKey) return false;
  if (previous.blocks.length !== previous.body.split("\n").length || current.blocks.length !== current.body.split("\n").length) return false;
  const last = previous.blocks[previous.blocks.length - 1];
  if (!last || !previous.blocks.every((block, index) =>
    Number.isFinite(block.top) && Number.isFinite(block.height) && block.height > 0 &&
    block.top === current.blocks[index]?.top && block.height === current.blocks[index]?.height,
  )) return false;
  const boundary = last.top + last.height;
  const next = current.blocks[previous.blocks.length];
  if (!next || !Number.isFinite(next.top) || next.top < boundary) return false;
  return strokes.length > 0 && strokes.every((stroke) =>
    stroke.points.every((point) => point[1] + stroke.size <= boundary),
  );
}

export type NotesInkLineAnchor = {
  strokeId: string;
  line: string;
  beforeIndex: number;
  afterIndex: number;
  deltaY: number;
};

export function resolveNotesInkLineAnchors(
  previous: NotesInkAppendSnapshot,
  current: NotesInkAppendSnapshot,
  strokes: readonly DrawingStroke[],
): readonly NotesInkLineAnchor[] | null {
  if (previous.styleKey !== current.styleKey || !strokes.length ||
    previous.body.length > 8192 || current.body.length > 8192 ||
    !isNotesInkAppendProse(previous.body) || !isNotesInkAppendProse(current.body)) return null;
  const before = previous.body.split("\n");
  const after = current.body.split("\n");
  const validBlocks = (lines: string[], blocks: NotesInkAppendSnapshot["blocks"]): boolean =>
    lines.length <= 256 && lines.length === blocks.length && blocks.every(({ top, height }, index) =>
      Number.isFinite(top) && Number.isFinite(height) && height > 0 &&
      (index === 0 || blocks[index - 1].top + blocks[index - 1].height <= top));
  if (!validBlocks(before, previous.blocks) || !validBlocks(after, current.blocks)) return null;
  const uniqueLines = (lines: string[]): Map<string, number> => {
    const indices = new Map<string, number>();
    lines.forEach((line, index) => {
      if (line.trim()) indices.set(line, indices.has(line) ? -1 : index);
    });
    return indices;
  };
  const beforeIndices = uniqueLines(before);
  const afterIndices = uniqueLines(after);
  const seen = new Set<string>();
  const anchors: NotesInkLineAnchor[] = [];
  for (const stroke of strokes) {
    if (!stroke.id || seen.has(stroke.id) || !Number.isFinite(stroke.size) || stroke.size <= 0 || !stroke.points.length) return null;
    seen.add(stroke.id);
    let min = Infinity;
    let max = -Infinity;
    for (const point of stroke.points) {
      if (!point.every(Number.isFinite)) return null;
      min = Math.min(min, point[1] - stroke.size);
      max = Math.max(max, point[1] + stroke.size);
    }
    const index = previous.blocks.findIndex(({ top, height }) => min >= top && max <= top + height);
    if (index < 0) return null;
    const line = before[index];
    const next = afterIndices.get(line);
    if (beforeIndices.get(line) !== index || next === undefined || next < 0) return null;
    const oldBlock = previous.blocks[index];
    const newBlock = current.blocks[next];
    if (oldBlock.height !== newBlock.height) return null;
    anchors.push({ strokeId: stroke.id, line, beforeIndex: index, afterIndex: next, deltaY: newBlock.top - oldBlock.top });
  }
  return anchors;
}

export function canPreserveNotesInkStationaryLines(
  previous: NotesInkAppendSnapshot,
  current: NotesInkAppendSnapshot,
  strokes: readonly DrawingStroke[],
): boolean {
  const anchors = resolveNotesInkLineAnchors(previous, current, strokes);
  return anchors !== null && anchors.every((anchor) => anchor.deltaY === 0);
}

export function translateNotesInkLineStrokes(
  previous: NotesInkAppendSnapshot,
  current: NotesInkAppendSnapshot,
  strokes: readonly DrawingStroke[],
  width: number,
): readonly DrawingStroke[] | null {
  if (!Number.isFinite(width) || width <= 0 || width > MAX_NOTES_INK_DIMENSION) return null;
  const anchors = resolveNotesInkLineAnchors(previous, current, strokes);
  if (!anchors || (previous.body === current.body && anchors.some(({ deltaY }) => deltaY !== 0))) return null;
  const projected: DrawingStroke[] = [];
  for (let index = 0; index < strokes.length; index += 1) {
    const stroke = strokes[index];
    const { deltaY } = anchors[index];
    if (!Number.isFinite(deltaY)) return null;
    const points = stroke.points.map(([x, y, pressure]): [number, number, number] => [x, y + deltaY, pressure]);
    if (points.some(([x, y]) => !Number.isFinite(x) || !Number.isFinite(y) ||
      x < 0 || x > width || y < 0 || y >= MAX_NOTES_INK_DIMENSION)) return null;
    projected.push(deltaY === 0 ? stroke : { ...stroke, points });
  }
  return projected.every((stroke, index) => stroke === strokes[index]) ? strokes : projected;
}

export type NotesInkLayoutContext = {
  kind: NotesInkLayoutKind;
  revision: typeof NOTES_INK_LAYOUT_REVISION;
  contentFingerprint: string;
	lineCount: number;
  geometryFingerprint: string;
  revision2GeometryFingerprint: string;
  revision3GeometryFingerprint: string;
  revision4GeometryFingerprint?: string;
  renderingChangedSince?(revision: NotesInkLayoutRevision): boolean;
  appendSnapshot?(): NotesInkAppendSnapshot | null;
  /** Revision 1 retained for documents created by the Phase 2A geometry contract. */
  legacyGeometryFingerprint: string;
  stable: boolean;
  legacyStable: boolean;
};

export type NotesInkInspection =
  | { status: "none"; document: null }
  | { status: "supported"; document: NotesInkDocument }
  | { status: "unsupported"; document: null; version: number | null };

export function notesInkContentFingerprint(text: string): string {
  // CodeMirror normalizes its state to LF. Normalize server/original input the same way so the
  // layout identity remains stable across mixed-line-ending round trips.
  const bytes = new TextEncoder().encode(text.replace(/\r\n?/g, "\n"));
  let high = 0xcbf29ce4;
  let low = 0x84222325;
  for (let index = 0; index < bytes.length; index += 1) {
    low = (low ^ bytes[index]) >>> 0;
    const product = low * 0x1b3;
    high = (high * 0x1b3 + Math.floor(product / 0x100000000) + ((low << 8) >>> 0)) >>> 0;
    low = product >>> 0;
  }
  return `${NOTES_INK_FINGERPRINT_PREFIX}${high.toString(16).padStart(8, "0")}${low.toString(16).padStart(8, "0")}`;
}

export function isNotesInkFingerprint(value: unknown): value is string {
  return typeof value === "string" && /^fnv1a64:[0-9a-f]{16}$/.test(value);
}

export function isNotesInkIdentity(value: unknown): value is string {
  return typeof value === "string" && /^sha256:[0-9a-f]{64}$/.test(value);
}

function cloneStrokes(strokes: readonly DrawingStroke[]): DrawingStroke[] {
  return strokes.map((stroke) => ({
    ...stroke,
    points: stroke.points.map((point) => [point[0], point[1], point[2]]),
  }));
}

export function cloneNotesInkDocument(document: NotesInkDocument): NotesInkDocument {
  if (document.version === 1) {
    return {
      version: 1,
      width: document.width,
      height: document.height,
      strokes: cloneStrokes(document.strokes),
    };
  }
  return {
    version: 2,
    layout: {
      kind: document.layout.kind,
      revision: document.layout.revision,
      contentFingerprint: document.layout.contentFingerprint,
      reference: { ...document.layout.reference },
    },
    strokes: cloneStrokes(document.strokes),
  };
}

export function notesInkReference(document: NotesInkDocument): NotesInkReferenceGeometry {
  if (document.version === 2) return document.layout.reference;
  return {
    width: document.width,
    height: document.height,
    lineCount: 0,
    geometryFingerprint: "",
  };
}
