import { hasI18nKey, t } from "../i18n/index.js";
import { showConfirmDialog } from "../utils.js";
import { findErasedStrokeIds } from "./drawing-eraser.js";
import { freezeImageCapture } from "./drawing-math.js";
import { DRAWING_COLORS, DRAWING_SIZES } from "./drawing-palette.js";
import { bindDrawingPointer } from "./drawing-pointer.js";
import { createLucideIcon, renderStrokesInto, SVG_NS, updatePreviewPath } from "./drawing-svg.js";
import { HIGHLIGHTER_OPACITY, MAX_NOTES_INK_BYTES, MAX_NOTES_INK_STROKES, newStrokeId, PEN_OPACITY, stripScreenKept, } from "./drawing-types.js";
import { cloneNotesInkDocument, canPreserveNotesInkAppend, isNotesInkIdentity, } from "./notes-ink-document.js";
export const NOTES_INK_EXTEND_PX = 48;
export const NOTES_INK_REFLOW_TOLERANCE_PX = 24;
function label(key, fallback) {
    return hasI18nKey(key) ? t(key) : fallback;
}
function strokeExtent(strokes) {
    let maxX = 0;
    let maxY = 0;
    for (const s of strokes) {
        for (const p of s.points) {
            if (p[0] > maxX)
                maxX = p[0];
            if (p[1] > maxY)
                maxY = p[1];
        }
    }
    return { maxX, maxY };
}
function cloneStrokes(strokes) {
    return strokes.map((s) => ({ ...s, points: s.points.map((p) => [p[0], p[1], p[2]]) }));
}
export function buildNotesInkDocument(strokes, referenceWidth) {
    const { maxX, maxY } = strokeExtent(strokes);
    return {
        version: 1,
        width: Math.max(1, Math.ceil(Math.max(referenceWidth, maxX + 1))),
        height: Math.max(1, Math.ceil(maxY + 1)),
        strokes: cloneStrokes(strokes),
    };
}
export function buildNotesInkV2Document(strokes, layout) {
    const { maxY } = strokeExtent(strokes);
    return {
        version: 2,
        layout: {
            ...layout,
            reference: {
                ...layout.reference,
                height: Math.max(layout.reference.height, Math.ceil(maxY + 1)),
            },
        },
        strokes: cloneStrokes(strokes),
    };
}
export function mountNotesInk(host) {
    const { scroller, content } = host;
    let strokes = [];
    let baseline = "[]";
    let sourceDocument = null;
    let baselineDocument = null;
    let baselineIdentity = null;
    let appendProof = null;
    let referenceWidth = 0;
    let past = [];
    let future = [];
    let eraseSnapshot = null;
    let editable = false;
    let locked = false;
    let drawing = false;
    let drawingRequested = false;
    let rev = 0;
    let tool = "pen";
    let color = DRAWING_COLORS[0];
    let penSize = 3;
    let highlighterSize = 16;
    let surfaceWidth = 1;
    let surfaceHeight = 1;
    let destroyed = false;
    let inspectRetained = false;
    let currentLayoutState = "empty";
    let notifiedLayoutState = "empty";
    const snapshot = () => ({
        strokes: cloneStrokes(strokes),
        sourceDocument: sourceDocument ? cloneNotesInkDocument(sourceDocument) : null,
        appendProof,
    });
    const restoreSnapshot = (state) => {
        strokes = cloneStrokes(state.strokes);
        sourceDocument = state.sourceDocument ? cloneNotesInkDocument(state.sourceDocument) : null;
        appendProof = state.appendProof;
    };
    const measuredGeometry = (providedContext) => {
        const context = providedContext ?? host.getLayoutContext?.();
        const width = scroller.clientWidth;
        const revision = sourceDocument?.version === 2 ? sourceDocument.layout.revision : context?.revision;
        const stable = revision === 1 ? context?.legacyStable : context?.stable;
        if (!context || !stable || !(width > 1))
            return null;
        const contentBottom = Math.max(scroller.clientHeight, content.offsetTop + content.offsetHeight);
        if (!(contentBottom > 0))
            return null;
        return {
            context,
            reference: {
                width: Math.ceil(width),
                height: Math.ceil(contentBottom),
                lineCount: context.lineCount,
                geometryFingerprint: revision === 1 ? context.legacyGeometryFingerprint : revision === 2 ? context.revision2GeometryFingerprint : context.geometryFingerprint,
            },
        };
    };
    const compatibleV2Layout = (context) => {
        if (sourceDocument?.version !== 2)
            return null;
        const layout = sourceDocument.layout;
        if (layout.kind !== context.kind)
            return null;
        const measured = measuredGeometry(context);
        if (!measured || layout.reference.width !== measured.reference.width)
            return null;
        if (layout.contentFingerprint === context.contentFingerprint && layout.reference.lineCount === context.lineCount &&
            (layout.revision === 1 || layout.revision === 2 || layout.revision === context.revision) &&
            layout.reference.geometryFingerprint === measured.reference.geometryFingerprint) {
            if (!appendProof && editable && layout.revision === context.revision) {
                appendProof = context.appendSnapshot?.() ?? null;
            }
            return layout;
        }
        if (!editable || layout.revision !== context.revision || !appendProof)
            return null;
        const current = context.appendSnapshot?.();
        if (!current || !canPreserveNotesInkAppend(appendProof, current, strokes))
            return null;
        return {
            kind: layout.kind,
            revision: layout.revision,
            contentFingerprint: context.contentFingerprint,
            reference: measured.reference,
        };
    };
    const computeLayoutState = () => {
        if (strokes.length === 0 && !sourceDocument)
            return measuredGeometry() ? "empty" : "unstable";
        if (sourceDocument?.version === 1)
            return measuredGeometry() ? "legacy" : "unstable";
        if (sourceDocument?.version === 2) {
            const context = host.getLayoutContext?.();
            if (!context)
                return "unstable";
            const layout = sourceDocument.layout;
            if (layout.kind !== context.kind)
                return "incompatible";
            const matchesContent = layout.contentFingerprint === context.contentFingerprint && layout.reference.lineCount === context.lineCount;
            if (!matchesContent && !appendProof)
                return "incompatible";
            if (!measuredGeometry(context))
                return "unstable";
            return compatibleV2Layout(context) ? "compatible" : "incompatible";
        }
        return measuredGeometry() ? "compatible" : "unstable";
    };
    const notifyLayoutState = () => {
        if (currentLayoutState === notifiedLayoutState)
            return;
        notifiedLayoutState = currentLayoutState;
        queueMicrotask(() => {
            if (!destroyed)
                host.onLayoutStateChange?.();
        });
    };
    const makeDocument = (candidate) => {
        if (candidate.length === 0)
            return null;
        if (sourceDocument?.version === 1) {
            return buildNotesInkDocument(candidate, referenceWidth > 0 ? referenceWidth : surfaceWidth);
        }
        if (sourceDocument?.version === 2) {
            const context = host.getLayoutContext?.();
            const layout = context ? compatibleV2Layout(context) : null;
            return buildNotesInkV2Document(candidate, layout ?? sourceDocument.layout);
        }
        const measured = measuredGeometry();
        if (!measured)
            return null;
        return buildNotesInkV2Document(candidate, {
            kind: measured.context.kind,
            revision: measured.context.revision,
            contentFingerprint: measured.context.contentFingerprint,
            reference: measured.reference,
        });
    };
    scroller.classList.add("notes-ink-host");
    const svg = document.createElementNS(SVG_NS, "svg");
    svg.setAttribute("class", "notes-ink-layer");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("focusable", "false");
    const strokeGroup = document.createElementNS(SVG_NS, "g");
    strokeGroup.setAttribute("class", "drawing-strokes");
    const previewGroup = document.createElementNS(SVG_NS, "g");
    previewGroup.setAttribute("class", "drawing-preview");
    svg.append(strokeGroup, previewGroup);
    scroller.appendChild(svg);
    const tools = document.createElement("div");
    tools.className = "notes-ink-tools";
    tools.setAttribute("role", "toolbar");
    tools.setAttribute("aria-label", label("drawing.toolbar", "Drawing tools"));
    tools.hidden = true;
    const notice = document.createElement("div");
    notice.className = "notes-ink-notice";
    notice.hidden = true;
    const noticeMessage = document.createElement("span");
    noticeMessage.className = "notes-ink-notice__message";
    noticeMessage.setAttribute("role", "status");
    const recoveryActions = document.createElement("span");
    recoveryActions.className = "notes-ink-notice__actions";
    recoveryActions.hidden = true;
    notice.append(noticeMessage, recoveryActions);
    const makeButton = (content, cls, aria) => {
        const b = document.createElement("button");
        b.type = "button";
        b.className = `notes-ink-tools__btn ${cls}`;
        if (typeof content === "string")
            b.textContent = content;
        else
            b.append(content);
        if (aria) {
            b.setAttribute("aria-label", aria);
            b.title = aria;
        }
        return b;
    };
    const toolButtons = new Map();
    for (const [key, icon, text] of [
        ["pen", "pencil", label("drawing.tool.pen", "Pen")],
        ["highlighter", "highlighter", label("drawing.tool.highlighter", "Highlighter")],
        ["eraser", "eraser", label("drawing.tool.eraser", "Eraser")],
    ]) {
        const b = makeButton(createLucideIcon(icon, 18), `notes-ink-tools__tool notes-ink-tools__tool--${key}`, text);
        b.addEventListener("click", () => {
            tool = key;
            syncTools();
        });
        toolButtons.set(key, b);
        tools.appendChild(b);
    }
    const colorButtons = [];
    for (const c of DRAWING_COLORS) {
        const b = makeButton("", "notes-ink-tools__swatch", `${label("drawing.color", "Color")} ${c}`);
        b.style.setProperty("--swatch", c);
        b.dataset.color = c;
        b.addEventListener("click", () => {
            color = c;
            if (tool === "eraser")
                tool = "pen";
            syncTools();
        });
        colorButtons.push(b);
        tools.appendChild(b);
    }
    const sizeButtons = [];
    for (const size of DRAWING_SIZES) {
        const b = makeButton("", "notes-ink-tools__size", `${label("drawing.size", "Brush size")} ${size}`);
        b.style.setProperty("--dot", `${Math.min(16, size + 2)}px`);
        b.dataset.size = String(size);
        b.addEventListener("click", () => {
            if (tool === "highlighter")
                highlighterSize = size;
            else
                penSize = size;
            syncTools();
        });
        sizeButtons.push(b);
        tools.appendChild(b);
    }
    const undoLabel = label("drawing.undo", "Undo");
    const redoLabel = label("drawing.redo", "Redo");
    const clearLabel = label("drawing.clear", "Clear");
    const undoBtn = makeButton(createLucideIcon("undo-2", 18), "notes-ink-tools__undo", undoLabel);
    const redoBtn = makeButton(createLucideIcon("redo-2", 18), "notes-ink-tools__redo", redoLabel);
    const clearBtn = makeButton(createLucideIcon("trash-2", 18), "notes-ink-tools__clear", clearLabel);
    tools.append(undoBtn, redoBtn, clearBtn);
    const inspectLabel = label("drawing.notesInspectRetained", "Inspect retained handwriting");
    const inspectRetainedBtn = makeButton(inspectLabel, "notes-ink-notice__inspect", inspectLabel);
    inspectRetainedBtn.classList.add("btn", "btn--ghost");
    const clearRetainedBtn = makeButton(clearLabel, "notes-ink-notice__clear", clearLabel);
    clearRetainedBtn.classList.add("btn", "btn--danger");
    recoveryActions.append(inspectRetainedBtn, clearRetainedBtn);
    if (host.toolsHost)
        host.toolsHost.appendChild(tools);
    (host.noticeHost ?? host.toolsHost)?.appendChild(notice);
    const currentStyle = () => ({
        tool: tool === "highlighter" ? "highlighter" : "pen",
        color,
        cssSize: tool === "highlighter" ? highlighterSize : penSize,
        opacity: tool === "highlighter" ? HIGHLIGHTER_OPACITY : PEN_OPACITY,
    });
    const syncTools = () => {
        tools.style.setProperty("--brush-color", color);
        for (const [key, b] of toolButtons)
            b.setAttribute("aria-pressed", String(key === tool));
        for (const b of colorButtons)
            b.setAttribute("aria-pressed", String(b.dataset.color === color && tool !== "eraser"));
        const activeSize = tool === "highlighter" ? highlighterSize : penSize;
        for (const b of sizeButtons)
            b.setAttribute("aria-pressed", String(Number(b.dataset.size) === activeSize && tool !== "eraser"));
        const blocked = !editable || locked || (drawingRequested && !drawing);
        for (const button of [...toolButtons.values(), ...colorButtons, ...sizeButtons])
            button.disabled = blocked;
        undoBtn.disabled = blocked || past.length === 0;
        redoBtn.disabled = blocked || future.length === 0;
        clearBtn.disabled = blocked || strokes.length === 0;
        svg.dataset.tool = tool;
    };
    const render = () => renderStrokesInto(strokeGroup, strokes);
    const syncNotice = () => {
        if (strokes.length === 0) {
            currentLayoutState = computeLayoutState();
            const pending = drawingRequested && currentLayoutState === "unstable";
            notice.hidden = !pending;
            noticeMessage.textContent = pending ? label("drawing.notesLayoutPending", "Drawing is paused until the notes layout is stable.") : "";
            recoveryActions.hidden = true;
            svg.dataset.reflow = "false";
            strokeGroup.style.display = "";
            delete svg.dataset.recoveryPreview;
            notifyLayoutState();
            return;
        }
        currentLayoutState = computeLayoutState();
        if (currentLayoutState !== "incompatible")
            inspectRetained = false;
        const recoveryAvailable = sourceDocument?.version === 2 && currentLayoutState === "incompatible" && editable && !locked;
        strokeGroup.style.display = currentLayoutState === "unstable" || currentLayoutState === "incompatible" && !inspectRetained ? "none" : "";
        recoveryActions.hidden = !recoveryAvailable;
        inspectRetainedBtn.setAttribute("aria-pressed", String(inspectRetained));
        if (inspectRetained)
            svg.dataset.recoveryPreview = "true";
        else
            delete svg.dataset.recoveryPreview;
        if (sourceDocument?.version === 2 && currentLayoutState !== "compatible") {
            svg.dataset.reflow = "true";
            notice.hidden = false;
            noticeMessage.textContent = currentLayoutState === "unstable"
                ? label("drawing.notesLayoutPending", "Handwriting is retained but drawing is paused until the formatted notes layout is stable.")
                : label("drawing.notesLayoutMismatch", "Handwriting is retained but hidden because the notes content or rendered layout no longer matches where it was drawn.");
            notifyLayoutState();
            return;
        }
        const doc = buildNotesInkDocument(strokes, referenceWidth);
        const reflowed = sourceDocument?.version === 1 && Math.abs(surfaceWidth - doc.width) > NOTES_INK_REFLOW_TOLERANCE_PX;
        svg.dataset.reflow = String(reflowed);
        notice.hidden = !reflowed;
        recoveryActions.hidden = true;
        noticeMessage.textContent = reflowed
            ? label("drawing.notesReflow", "The notes area is a different width than when this handwriting was drawn. Handwriting keeps its original position, so it may not line up with re-wrapped text.")
            : "";
        notifyLayoutState();
    };
    const syncDrawingState = (measurable) => {
        const compatible = currentLayoutState === "legacy" || currentLayoutState === "compatible" || currentLayoutState === "empty";
        if (!editable || locked || currentLayoutState === "incompatible")
            drawingRequested = false;
        const next = drawingRequested && measurable && compatible;
        if (drawing && !next && pointer.isActive())
            pointer.abortActive("user-cancel");
        const changed = drawing !== next;
        drawing = next;
        svg.classList.toggle("notes-ink-layer--drawing", drawing);
        scroller.classList.toggle("notes-ink-host--drawing", drawing);
        tools.hidden = !drawingRequested;
        if (drawingRequested && !drawing)
            tools.setAttribute("aria-busy", "true");
        else
            tools.removeAttribute("aria-busy");
        syncTools();
        if (changed)
            host.onDrawingChange?.(drawing);
    };
    const layout = () => {
        if (destroyed)
            return;
        const measuredWidth = scroller.clientWidth;
        // display:none CodeMirror scrollers report zero (and older code promoted that to a valid
        // one-pixel surface). Keep the last valid geometry and reference width until measurable.
        if (!(measuredWidth > 1)) {
            syncDrawingState(false);
            return;
        }
        currentLayoutState = computeLayoutState();
        syncDrawingState(true);
        const width = measuredWidth;
        const contentBottom = content.offsetTop + content.offsetHeight;
        const { maxY } = strokeExtent(strokes);
        const height = Math.max(1, Math.ceil(Math.max(scroller.clientHeight, contentBottom, maxY + (drawing ? NOTES_INK_EXTEND_PX : 8))));
        if (width !== surfaceWidth || height !== surfaceHeight) {
            surfaceWidth = width;
            surfaceHeight = height;
            svg.setAttribute("width", String(width));
            svg.setAttribute("height", String(height));
            svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
            svg.style.width = `${width}px`;
            svg.style.height = `${height}px`;
        }
        if (scroller.lastElementChild !== svg)
            scroller.appendChild(svg);
        syncNotice();
    };
    const changed = () => {
        rev += 1;
        render();
        syncTools();
        layout();
        host.onChange?.();
    };
    const pushHistory = () => {
        past.push(snapshot());
        if (past.length > 100)
            past.shift();
        future = [];
    };
    const onOutcome = (outcome) => {
        if (outcome.status !== "finished")
            return;
        const stroke = stripScreenKept(outcome.stroke);
        const candidate = [...strokes, stroke];
        const document = makeDocument(candidate);
        if (!document) {
            notice.hidden = false;
            recoveryActions.hidden = true;
            noticeMessage.textContent = label("drawing.notesLayoutPending", "Handwriting is retained but drawing is paused until the formatted notes layout is stable.");
            return;
        }
        if (new TextEncoder().encode(JSON.stringify(document)).length > MAX_NOTES_INK_BYTES) {
            notice.hidden = false;
            recoveryActions.hidden = true;
            noticeMessage.textContent = label("drawing.notesFull", "The notes handwriting is full. Erase strokes to add more.");
            return;
        }
        pushHistory();
        if (referenceWidth <= 0 || surfaceWidth > referenceWidth)
            referenceWidth = surfaceWidth;
        if (!sourceDocument)
            sourceDocument = cloneNotesInkDocument(document);
        else if (sourceDocument.version === 2 && document.version === 2) {
            if (sourceDocument.layout.contentFingerprint !== document.layout.contentFingerprint)
                appendProof = null;
            sourceDocument.layout = document.layout;
        }
        strokes = candidate;
        changed();
    };
    const pointer = bindDrawingPointer({
        element: svg,
        getTool: () => tool,
        getStyle: currentStyle,
        freeze: () => {
            if (!drawing)
                return null;
            const state = computeLayoutState();
            if (state !== "legacy" && state !== "compatible" && state !== "empty")
                return null;
            const r = svg.getBoundingClientRect();
            if (!(r.width > 0) || !(r.height > 0))
                return null;
            return freezeImageCapture({ rectLeft: r.left, rectTop: r.top, rectWidth: r.width, rectHeight: r.height, naturalWidth: r.width, naturalHeight: r.height });
        },
        canStartStroke: () => strokes.length < MAX_NOTES_INK_STROKES && (computeLayoutState() === "legacy" || computeLayoutState() === "compatible" || computeLayoutState() === "empty"),
        newStrokeId,
        onPreview: (points, size, style) => updatePreviewPath(previewGroup, { tool: style.tool, color: style.color, size, opacity: style.opacity, points }, points),
        onOutcome,
        onErase: (x, y, rx, ry) => {
            const hits = findErasedStrokeIds(strokes, x, y, rx, ry);
            if (hits.length === 0)
                return;
            if (!eraseSnapshot)
                eraseSnapshot = snapshot();
            const remove = new Set(hits);
            strokes = strokes.filter((s) => !remove.has(s.id));
            render();
        },
        onEraseEnd: () => {
            if (!eraseSnapshot)
                return;
            past.push(eraseSnapshot);
            if (past.length > 100)
                past.shift();
            future = [];
            eraseSnapshot = null;
            changed();
        },
        onEraseCancel: () => {
            if (!eraseSnapshot)
                return;
            restoreSnapshot(eraseSnapshot);
            eraseSnapshot = null;
            render();
            syncTools();
        },
        onRejected: () => {
            notice.hidden = false;
            recoveryActions.hidden = true;
            noticeMessage.textContent = label("drawing.notesStrokeLimit", `The notes handwriting has the maximum of ${MAX_NOTES_INK_STROKES} strokes.`);
        },
    });
    const swallow = (ev) => {
        if (!drawing)
            return;
        ev.stopPropagation();
    };
    svg.addEventListener("pointerdown", swallow);
    svg.addEventListener("mousedown", (ev) => {
        if (!drawing)
            return;
        ev.preventDefault();
        ev.stopPropagation();
    });
    svg.addEventListener("click", swallow);
    svg.addEventListener("dblclick", swallow);
    svg.addEventListener("touchstart", swallow, { passive: true });
    const onScroll = () => {
        if (pointer.isActive())
            pointer.finishActive();
    };
    scroller.addEventListener("scroll", onScroll, { passive: true });
    const ro = typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(() => {
            if (pointer.isActive())
                pointer.abortActive("user-cancel");
            layout();
        })
        : null;
    ro?.observe(scroller);
    ro?.observe(content);
    const setDrawing = (on) => {
        if (!on && pointer.isActive()) {
            const state = computeLayoutState();
            if (state === "legacy" || state === "compatible" || state === "empty")
                pointer.finishActive();
            else
                pointer.abortActive("user-cancel");
        }
        drawingRequested = on && editable && !locked;
        layout();
    };
    inspectRetainedBtn.addEventListener("click", () => {
        if (computeLayoutState() !== "incompatible" || sourceDocument?.version !== 2)
            return;
        inspectRetained = !inspectRetained;
        layout();
    });
    clearRetainedBtn.addEventListener("click", () => {
        if (computeLayoutState() !== "incompatible" || sourceDocument?.version !== 2 || !editable || locked)
            return;
        const expected = sourceDocument;
        const expectedRevision = rev;
        clearRetainedBtn.disabled = true;
        void showConfirmDialog(label("drawing.notesClearRetainedConfirm", "Clear the retained handwriting? This removes the strokes only when you save this story."), clearLabel, clearLabel, "danger").then((confirmed) => {
            if (!confirmed || destroyed || !editable || locked || sourceDocument !== expected || rev !== expectedRevision)
                return;
            pushHistory();
            sourceDocument = null;
            appendProof = null;
            strokes = [];
            inspectRetained = false;
            changed();
        }).finally(() => {
            if (!destroyed)
                clearRetainedBtn.disabled = false;
        });
    });
    undoBtn.addEventListener("click", () => {
        const prev = past.pop();
        if (!prev)
            return;
        future.push(snapshot());
        restoreSnapshot(prev);
        changed();
    });
    redoBtn.addEventListener("click", () => {
        const next = future.pop();
        if (!next)
            return;
        past.push(snapshot());
        restoreSnapshot(next);
        changed();
    });
    clearBtn.addEventListener("click", () => {
        if (strokes.length === 0)
            return;
        pushHistory();
        strokes = [];
        changed();
    });
    const isDirty = () => {
        if (JSON.stringify(strokes) !== baseline)
            return true;
        if (baselineDocument?.version !== 2 || sourceDocument?.version !== 2 || strokes.length === 0)
            return false;
        const context = host.getLayoutContext?.();
        const layout = context ? compatibleV2Layout(context) : null;
        return !!layout && layout.contentFingerprint !== baselineDocument.layout.contentFingerprint;
    };
    syncTools();
    layout();
    return {
        setDocument(doc, identity) {
            if (pointer.isActive())
                pointer.abortActive("user-cancel");
            strokes = doc ? cloneStrokes(doc.strokes) : [];
            sourceDocument = doc ? cloneNotesInkDocument(doc) : null;
            baselineDocument = doc ? cloneNotesInkDocument(doc) : null;
            baselineIdentity = doc && isNotesInkIdentity(identity) ? identity : null;
            appendProof = null;
            inspectRetained = false;
            referenceWidth = doc?.version === 1 ? doc.width : 0;
            baseline = JSON.stringify(strokes);
            past = [];
            future = [];
            eraseSnapshot = null;
            rev = 0;
            currentLayoutState = computeLayoutState();
            notifiedLayoutState = currentLayoutState;
            render();
            syncTools();
            layout();
        },
        getDocument() {
            return makeDocument(strokes);
        },
        saveValue() {
            if (!isDirty())
                return undefined;
            const expected = baselineIdentity ?? (baselineDocument ? cloneNotesInkDocument(baselineDocument) : null);
            if (strokes.length === 0)
                return expected ? { clear: expected } : undefined;
            const document = makeDocument(strokes);
            if (!document)
                return undefined;
            return expected ? { replace: { expected, document } } : document;
        },
        isDirty,
        hasInk: () => strokes.length > 0,
        revision: () => rev,
        setEditable(next) {
            editable = next;
            if (!editable)
                setDrawing(false);
            layout();
        },
        setLocked(next) {
            locked = next;
            if (locked)
                setDrawing(false);
            layout();
        },
        isDrawing: () => drawing,
        canDraw: () => {
            const state = computeLayoutState();
            return editable && !locked && (state === "empty" || state === "legacy" || state === "compatible");
        },
        documentVersion: () => sourceDocument?.version ?? null,
        layoutKind: () => sourceDocument?.version === 2 ? sourceDocument.layout.kind : null,
        layoutState: () => currentLayoutState,
        setDrawing,
        layout,
        destroy() {
            if (destroyed)
                return;
            pointer.destroy();
            destroyed = true;
            ro?.disconnect();
            scroller.removeEventListener("scroll", onScroll);
            svg.remove();
            tools.remove();
            notice.remove();
            scroller.classList.remove("notes-ink-host", "notes-ink-host--drawing");
        },
    };
}
