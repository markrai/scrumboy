import type { DrawingDocument, DrawingStroke } from "./drawing-types.js";

export const NOTES_INK_LAYOUT_REVISION = 2 as const;
export const NOTES_INK_FINGERPRINT_PREFIX = "fnv1a64:";

export type NotesInkLayoutKind = "live-markdown" | "plain-text";
export type NotesInkLayoutRevision = 1 | typeof NOTES_INK_LAYOUT_REVISION;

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

export type NotesInkLayoutContext = {
  kind: NotesInkLayoutKind;
  revision: typeof NOTES_INK_LAYOUT_REVISION;
  contentFingerprint: string;
	lineCount: number;
  /** Revision 2: actual CodeMirror blocks, typography, display scale, and measured media. */
  geometryFingerprint: string;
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
  let hash = 0xcbf29ce484222325n;
  for (const byte of bytes) {
    hash ^= BigInt(byte);
    hash = BigInt.asUintN(64, hash * 0x100000001b3n);
  }
  return `${NOTES_INK_FINGERPRINT_PREFIX}${hash.toString(16).padStart(16, "0")}`;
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
