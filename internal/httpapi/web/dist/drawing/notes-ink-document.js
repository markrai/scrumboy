export const NOTES_INK_LAYOUT_REVISION = 4;
export const NOTES_INK_FINGERPRINT_PREFIX = "fnv1a64:";
export function isNotesInkAppendProse(body) {
    return body.split("\n").every((line) => line === "" || /^[A-Za-z][A-Za-z0-9 ,.!?;:'()-]*$/.test(line));
}
export function canPreserveNotesInkAppend(previous, current, strokes) {
    if (!previous.body.trim() || !isNotesInkAppendProse(previous.body) || !isNotesInkAppendProse(current.body))
        return false;
    if (!current.body.startsWith(previous.body + "\n") || previous.styleKey !== current.styleKey)
        return false;
    if (previous.blocks.length !== previous.body.split("\n").length || current.blocks.length !== current.body.split("\n").length)
        return false;
    const last = previous.blocks[previous.blocks.length - 1];
    if (!last || !previous.blocks.every((block, index) => Number.isFinite(block.top) && Number.isFinite(block.height) && block.height > 0 &&
        block.top === current.blocks[index]?.top && block.height === current.blocks[index]?.height))
        return false;
    const boundary = last.top + last.height;
    const next = current.blocks[previous.blocks.length];
    if (!next || !Number.isFinite(next.top) || next.top < boundary)
        return false;
    return strokes.length > 0 && strokes.every((stroke) => stroke.points.every((point) => point[1] + stroke.size <= boundary));
}
export function notesInkContentFingerprint(text) {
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
