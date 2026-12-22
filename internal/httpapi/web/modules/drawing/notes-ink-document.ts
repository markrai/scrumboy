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
  responsive?: NotesInkResponsiveGeometry;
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
  characters?: readonly NotesInkCharacterLine[];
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

export const MAX_NOTES_INK_CHARACTER_PROOF_LENGTH = 512;

export type NotesInkCharacterLine = {
  from: number;
  top: number;
  bottom: number;
  carets: readonly number[];
};

export type NotesInkResponsiveGeometry = {
  version: 1;
  lines: readonly NotesInkCharacterLine[];
};

export function cloneNotesInkResponsiveGeometry(proof: NotesInkResponsiveGeometry): NotesInkResponsiveGeometry {
  return { version: 1, lines: proof.lines.map((line) => ({ ...line, carets: [...line.carets] })) };
}

export function inspectNotesInkResponsiveGeometry(raw: unknown, reference: NotesInkReferenceGeometry): NotesInkResponsiveGeometry | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const value = raw as Record<string, unknown>;
  if (Object.keys(value).sort().join(",") !== "lines,version" || value.version !== 1 ||
    !Array.isArray(value.lines) || value.lines.length < 1 || value.lines.length > 256 ||
    value.lines.length > reference.lineCount) return null;
  const lines: NotesInkCharacterLine[] = [];
  let end = -1;
  let bottom = 0;
  const finite = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n);
  for (const rawLine of value.lines) {
    if (!rawLine || typeof rawLine !== "object" || Array.isArray(rawLine)) return null;
    const line = rawLine as Record<string, unknown>;
    if (Object.keys(line).sort().join(",") !== "bottom,carets,from,top" ||
      !finite(line.from) || !Number.isInteger(line.from) || line.from < 0 || line.from <= end ||
      !finite(line.top) || !finite(line.bottom) || line.top < bottom || line.bottom <= line.top ||
      line.bottom > reference.height || !Array.isArray(line.carets) || line.carets.length < 2 ||
      line.carets.length > MAX_NOTES_INK_CHARACTER_PROOF_LENGTH + 1) return null;
    const carets: number[] = [];
    for (const x of line.carets) {
      if (!finite(x) || x < 0 || x > reference.width || (carets.length && x <= carets[carets.length - 1])) return null;
      carets.push(x);
    }
    end = line.from + carets.length - 1;
    bottom = line.bottom;
    if (end > MAX_NOTES_INK_CHARACTER_PROOF_LENGTH) return null;
    lines.push({ from: line.from, top: line.top, bottom: line.bottom, carets });
  }
  return { version: 1, lines };
}

function validCharacterLines(snapshot: NotesInkAppendSnapshot): readonly NotesInkCharacterLine[] | null {
  if (!snapshot.characters || snapshot.body.length > MAX_NOTES_INK_CHARACTER_PROOF_LENGTH ||
    !isNotesInkAppendProse(snapshot.body)) return null;
  const lines = snapshot.body.split("\n");
  if (snapshot.blocks.length !== lines.length) return null;
  let from = 0;
  const expected = new Map<number, { length: number; top: number; height: number }>();
  lines.forEach((line, index) => {
    if (line.length) expected.set(from, { length: line.length, ...snapshot.blocks[index] });
    from += line.length + 1;
  });
  const seen = new Set<number>();
  for (const line of snapshot.characters) {
    const block = expected.get(line.from);
    if (!block || seen.has(line.from) || !Number.isFinite(block.top) || !Number.isFinite(block.height) ||
      !Number.isFinite(line.top) || !Number.isFinite(line.bottom) || line.bottom <= line.top ||
      line.top < block.top - 2 || line.bottom > block.top + block.height + 2 ||
      line.carets.length !== block.length + 1 || !line.carets.every((x, index) =>
        Number.isFinite(x) && (index === 0 || x > line.carets[index - 1]))) return null;
    seen.add(line.from);
  }
  return snapshot.characters;
}

function translateCharacterStroke(
  previous: NotesInkAppendSnapshot,
  current: NotesInkAppendSnapshot,
  oldLines: readonly NotesInkCharacterLine[],
  newLines: readonly NotesInkCharacterLine[],
  stroke: DrawingStroke,
  prefixLength: number,
  suffixLength: number,
  width: number,
): DrawingStroke | null {
  if (stroke.tool !== "pen" && stroke.tool !== "highlighter" || stroke.points.length < 2 ||
    !Number.isFinite(stroke.size) || stroke.size <= 0 || !stroke.points.every((point) => point.every(Number.isFinite))) return null;
  const xs = stroke.points.map((point) => point[0]);
  const ys = stroke.points.map((point) => point[1]);
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);
  if (maxX - minX < 12 || maxY - minY > 4 ||
    Math.abs(xs[xs.length - 1] - xs[0]) < maxX - minX - 2) return null;
  const direction = xs[xs.length - 1] >= xs[0] ? 1 : -1;
  if (xs.some((x, index) => index > 0 && direction * (x - xs[index - 1]) < -1)) return null;
  const pad = stroke.size / 2;
  const centerY = (minY + maxY) / 2;
  const candidates: { line: NotesInkCharacterLine; from: number; to: number }[] = [];
  for (const line of oldLines) {
    const height = line.bottom - line.top;
    const yRatio = (centerY - line.top) / height;
    if (minY - pad < line.top - 2 || maxY + pad > line.bottom + 2 ||
      (stroke.tool === "pen" ? yRatio < 0.65 || yRatio > 1 : yRatio < 0.25 || yRatio > 0.75)) continue;
    const text = previous.body.slice(line.from, line.from + line.carets.length - 1);
    const words = [...text.matchAll(/[A-Za-z0-9]+(?:['-][A-Za-z0-9]+)*/g)];
    const starts = words.filter((word) => Math.abs(line.carets[word.index!] - minX) <= 3);
    const ends = words.filter((word) => Math.abs(line.carets[word.index! + word[0].length] - maxX) <= 3);
    for (const start of starts) for (const end of ends) {
      if (end.index! < start.index!) continue;
      candidates.push({ line, from: line.from + start.index!, to: line.from + end.index! + end[0].length });
    }
  }
  if (candidates.length !== 1) return null;
  const { line, from, to } = candidates[0];
  const text = previous.body.slice(from, to);
  if (previous.body.indexOf(text) !== from || previous.body.lastIndexOf(text) !== from) return null;
  const delta = current.body.length - previous.body.length;
  const mapped = to <= prefixLength ? from : from >= previous.body.length - suffixLength ? from + delta : -1;
  if (mapped < 0 || current.body.indexOf(text) !== mapped || current.body.lastIndexOf(text) !== mapped ||
    /[A-Za-z0-9'-]/.test(current.body.charAt(mapped - 1)) || /[A-Za-z0-9'-]/.test(current.body.charAt(mapped + text.length))) return null;
  const next = newLines.find((entry) => mapped >= entry.from && mapped + text.length < entry.from + entry.carets.length);
  if (!next || Math.abs(next.bottom - next.top - (line.bottom - line.top)) > 0.125) return null;
  const beforeOffset = from - line.from;
  const afterOffset = mapped - next.from;
  const dx = next.carets[afterOffset] - line.carets[beforeOffset];
  const dy = next.top - line.top;
  for (let index = 0; index <= text.length; index += 1) {
    if (Math.abs(next.carets[afterOffset + index] - line.carets[beforeOffset + index] - dx) > 0.125) return null;
  }
  const points = stroke.points.map(([x, y, pressure]): [number, number, number] => [x + dx, y + dy, pressure]);
  if (points.some(([x, y]) => !Number.isFinite(x) || !Number.isFinite(y) ||
    x < 0 || x > width || y < 0 || y >= MAX_NOTES_INK_DIMENSION)) return null;
  return dx === 0 && dy === 0 ? stroke : { ...stroke, points };
}

export function translateNotesInkCharacterStrokes(
  previous: NotesInkAppendSnapshot,
  current: NotesInkAppendSnapshot,
  strokes: readonly DrawingStroke[],
  width: number,
): readonly DrawingStroke[] | null {
  if (previous.styleKey !== current.styleKey || previous.body === current.body || !strokes.length ||
    !Number.isFinite(width) || width <= 0 || width > MAX_NOTES_INK_DIMENSION ||
    new Set(strokes.map((stroke) => stroke.id)).size !== strokes.length) return null;
  const before = validCharacterLines(previous);
  const after = validCharacterLines(current);
  if (!before || !after) return null;
  let prefixLength = 0;
  while (prefixLength < Math.min(previous.body.length, current.body.length) &&
    previous.body[prefixLength] === current.body[prefixLength]) prefixLength += 1;
  let suffixLength = 0;
  while (suffixLength < Math.min(previous.body.length, current.body.length) - prefixLength &&
    previous.body[previous.body.length - 1 - suffixLength] === current.body[current.body.length - 1 - suffixLength]) suffixLength += 1;
  const projected: DrawingStroke[] = [];
  for (const stroke of strokes) {
    const moved = translateNotesInkLineStrokes(previous, current, [stroke], width)?.[0] ??
      translateCharacterStroke(previous, current, before, after, stroke, prefixLength, suffixLength, width);
    if (!moved) return null;
    projected.push(moved);
  }
  return projected.every((stroke, index) => stroke === strokes[index]) ? strokes : projected;
}

function responsiveLineForStroke(lines: readonly NotesInkCharacterLine[], stroke: DrawingStroke): NotesInkCharacterLine | undefined {
  if (!stroke.points.length || !Number.isFinite(stroke.size) || stroke.size <= 0) return undefined;
  const pad = stroke.size / 2;
  return lines.find((line) => stroke.points.every(([x, y, p]) =>
    Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(p) &&
    x >= line.carets[0] && x <= line.carets[line.carets.length - 1] &&
    y - pad >= line.top && y + pad <= line.bottom));
}

export function captureNotesInkResponsiveGeometry(snapshot: NotesInkAppendSnapshot, layout: NotesInkLayoutV2, strokes: readonly DrawingStroke[]): NotesInkResponsiveGeometry | null {
  if (layout.revision !== NOTES_INK_LAYOUT_REVISION || !strokes.length ||
    notesInkContentFingerprint(snapshot.body) !== layout.contentFingerprint) return null;
  const lines = validCharacterLines(snapshot);
  if (!lines) return null;
  const used = new Set<NotesInkCharacterLine>();
  for (const stroke of strokes) {
    const line = responsiveLineForStroke(lines, stroke);
    if (!line) return null;
    used.add(line);
  }
  return inspectNotesInkResponsiveGeometry({ version: 1, lines: [...used].sort((a, b) => a.from - b.from) }, layout.reference);
}

export function projectNotesInkResponsiveGeometry(layout: NotesInkLayoutV2, current: NotesInkAppendSnapshot, strokes: readonly DrawingStroke[], reference: NotesInkReferenceGeometry): readonly DrawingStroke[] | null {
  if (!layout.responsive || layout.revision !== NOTES_INK_LAYOUT_REVISION || !strokes.length ||
    notesInkContentFingerprint(current.body) !== layout.contentFingerprint ||
    !Number.isFinite(reference.width) || !Number.isFinite(reference.height) ||
    reference.width <= 0 || reference.height <= 0 ||
    reference.width > MAX_NOTES_INK_DIMENSION || reference.height > MAX_NOTES_INK_DIMENSION ||
    reference.lineCount !== layout.reference.lineCount) return null;
  const proof = inspectNotesInkResponsiveGeometry(layout.responsive, layout.reference);
  const lines = validCharacterLines(current);
  if (!proof || !lines) return null;
  const projected: DrawingStroke[] = [];
  for (const stroke of strokes) {
    const old = responsiveLineForStroke(proof.lines, stroke);
    if (!old) return null;
    const next = lines.find((line) => line.from === old.from && line.carets.length === old.carets.length);
    if (!next || Math.abs(next.bottom - next.top - (old.bottom - old.top)) > 0.125) return null;
    const dx = next.carets[0] - old.carets[0];
    const dy = next.top - old.top;
    if (old.carets.some((x, index) => Math.abs(next.carets[index] - x - dx) > 0.125)) return null;
    const points = stroke.points.map(([x, y, p]): [number, number, number] => [x + dx, y + dy, p]);
    if (points.some(([x, y]) => !Number.isFinite(x) || !Number.isFinite(y) ||
      x < 0 || x > reference.width || y < 0 || y > reference.height)) return null;
    projected.push(dx === 0 && dy === 0 ? stroke : { ...stroke, points });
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
  appendSnapshot?(includeCharacters?: boolean): NotesInkAppendSnapshot | null;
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
      ...(document.layout.responsive ? { responsive: cloneNotesInkResponsiveGeometry(document.layout.responsive) } : {}),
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
