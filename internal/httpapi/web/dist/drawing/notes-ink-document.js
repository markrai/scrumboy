export const NOTES_INK_LAYOUT_REVISION = 3;
export const NOTES_INK_FINGERPRINT_PREFIX = "fnv1a64:";
export function notesInkContentFingerprint(text) {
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
export function isNotesInkFingerprint(value) {
    return typeof value === "string" && /^fnv1a64:[0-9a-f]{16}$/.test(value);
}
export function isNotesInkIdentity(value) {
    return typeof value === "string" && /^sha256:[0-9a-f]{64}$/.test(value);
}
function cloneStrokes(strokes) {
    return strokes.map((stroke) => ({
        ...stroke,
        points: stroke.points.map((point) => [point[0], point[1], point[2]]),
    }));
}
export function cloneNotesInkDocument(document) {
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
export function notesInkReference(document) {
    if (document.version === 2)
        return document.layout.reference;
    return {
        width: document.width,
        height: document.height,
        lineCount: 0,
        geometryFingerprint: "",
    };
}
