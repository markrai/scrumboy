import { hasI18nKey, t } from "../i18n/index.js";
import { showConfirmDialog } from "../utils.js";
import { findErasedStrokeIds } from "./drawing-eraser.js";
import { freezeImageCapture } from "./drawing-math.js";
import { DRAWING_COLORS, DRAWING_SIZES } from "./drawing-palette.js";
import { bindDrawingPointer, type DrawingPointerHandle } from "./drawing-pointer.js";
import type { StrokeStyle } from "./drawing-sampler.js";
import { createLucideIcon, createStrokeElement, SVG_NS, updatePreviewPath } from "./drawing-svg.js";
import {
  HIGHLIGHTER_OPACITY,
  MAX_NOTES_INK_BYTES,
  MAX_NOTES_INK_DIMENSION,
  MAX_NOTES_INK_STROKES,
  newStrokeId,
  PEN_OPACITY,
  stripScreenKept,
	type DrawingDocument,
  type DrawingStroke,
  type StrokeOutcome,
  type StrokeTool,
} from "./drawing-types.js";
import {
  cloneNotesInkDocument,
  cloneNotesInkResponsiveGeometry,
  captureNotesInkResponsiveGeometry,
  projectNotesInkResponsiveGeometry,
  canPreserveNotesInkAppend,
  translateNotesInkLineStrokes,
  translateNotesInkCharacterStrokes,
  type NotesInkAppendSnapshot,
  isNotesInkIdentity,
  type NotesInkDocument,
  type NotesInkSaveValue,
  type NotesInkDocumentV2,
  type NotesInkLayoutContext,
  type NotesInkLayoutV2,
  type NotesInkReferenceGeometry,
} from "./notes-ink-document.js";

export const NOTES_INK_EXTEND_PX = 48;
export const NOTES_INK_REFLOW_TOLERANCE_PX = 24;

export type NotesInkHost = {
  scroller: HTMLElement;
  content: HTMLElement;
  toolsHost?: HTMLElement | null;
  noticeHost?: HTMLElement | null;
  recoveryHost?: HTMLElement | null;
  onChange?: () => void;
  onDrawingChange?: (drawing: boolean) => void;
	getLayoutContext?: () => NotesInkLayoutContext;
	onLayoutStateChange?: () => void;
};

export type NotesInkLayoutState = "empty" | "legacy" | "compatible" | "unstable" | "incompatible";

export type NotesInkController = {
  setDocument(doc: NotesInkDocument | null, identity?: string | null): void;
  getDocument(): NotesInkDocument | null;
  saveValue(): NotesInkSaveValue | undefined;
  isDirty(): boolean;
  hasInk(): boolean;
  revision(): number;
  setEditable(editable: boolean): void;
  setLocked(locked: boolean): void;
  isDrawing(): boolean;
	canDraw(): boolean;
	documentVersion(): 1 | 2 | null;
	layoutKind(): "live-markdown" | "plain-text" | null;
	layoutState(): NotesInkLayoutState;
  setDrawing(on: boolean): void;
  layout(): void;
  destroy(): void;
};

function label(key: string, fallback: string): string {
  return hasI18nKey(key) ? t(key) : fallback;
}

function strokeExtent(strokes: readonly DrawingStroke[]): { maxX: number; maxY: number } {
  let maxX = 0;
  let maxY = 0;
  for (const s of strokes) {
    for (const p of s.points) {
      if (p[0] > maxX) maxX = p[0];
      if (p[1] > maxY) maxY = p[1];
    }
  }
  return { maxX, maxY };
}

const encodedBytes = (value: unknown): number => new TextEncoder().encode(JSON.stringify(value)).length;

const strokeBytes = new WeakMap<DrawingStroke, number>();

function documentBytes(document: NotesInkDocument): number {
  let total = encodedBytes({ ...document, strokes: [] }) + Math.max(0, document.strokes.length - 1);
  for (const stroke of document.strokes) {
    let bytes = strokeBytes.get(stroke);
    if (bytes === undefined) {
      bytes = encodedBytes(stroke);
      strokeBytes.set(stroke, bytes);
    }
    total += bytes;
  }
  return total;
}

function sameStrokes(a: readonly DrawingStroke[], b: readonly DrawingStroke[]): boolean {
  return a === b || a.length === b.length &&
    a.every((stroke, index) => stroke === b[index] || JSON.stringify(stroke) === JSON.stringify(b[index]));
}

function cloneStrokes(strokes: readonly DrawingStroke[]): DrawingStroke[] {
  return strokes.map((s) => ({ ...s, points: s.points.map((p) => [p[0], p[1], p[2]] as [number, number, number]) }));
}

const notesInkWidth = (maxX: number, referenceWidth: number): number =>
  Math.max(1, Math.ceil(Math.max(referenceWidth, maxX + 1)));

type StrokeCopier = (strokes: readonly DrawingStroke[]) => DrawingStroke[];

export function buildNotesInkDocument(strokes: readonly DrawingStroke[], referenceWidth: number, copy: StrokeCopier = cloneStrokes): DrawingDocument {
  const { maxX, maxY } = strokeExtent(strokes);
  return {
    version: 1,
    width: notesInkWidth(maxX, referenceWidth),
    height: Math.max(1, Math.ceil(maxY + 1)),
    strokes: copy(strokes),
  };
}

export function buildNotesInkV2Document(strokes: readonly DrawingStroke[], layout: NotesInkLayoutV2, copy: StrokeCopier = cloneStrokes): NotesInkDocumentV2 {
  const { maxY } = strokeExtent(strokes);
  return {
	version: 2,
	layout: {
	  ...layout,
      ...(layout.responsive ? { responsive: cloneNotesInkResponsiveGeometry(layout.responsive) } : {}),
	  reference: {
		...layout.reference,
		height: Math.max(layout.reference.height, Math.min(MAX_NOTES_INK_DIMENSION, Math.ceil(maxY + 1))),
	  },
	},
	strokes: copy(strokes),
  };
}

export function mountNotesInk(host: NotesInkHost): NotesInkController {
  const { scroller, content } = host;
  let strokes: DrawingStroke[] = [];
  let baselineStrokes: readonly DrawingStroke[] = [];
	let sourceDocument: NotesInkDocument | null = null;
	let baselineDocument: NotesInkDocument | null = null;
  let baselineIdentity: string | null = null;
  let appendProof: NotesInkAppendSnapshot | null = null;
  let referenceWidth = 0;
  type InkHistoryState = {
    readonly strokes: DrawingStroke[];
    readonly sourceDocument: NotesInkDocument | null;
    readonly appendProof: NotesInkAppendSnapshot | null;
  };
  let past: InkHistoryState[] = [];
  let future: InkHistoryState[] = [];
  let eraseSnapshot: InkHistoryState | null = null;
  let editable = false;
  let locked = false;
  let drawing = false;
  let drawingRequested = false;
  let rev = 0;
  let tool: StrokeTool = "pen";
  let color = DRAWING_COLORS[0];
  let penSize = 3;
  let highlighterSize = 16;
  let surfaceWidth = 1;
  let surfaceHeight = 1;
  let destroyed = false;
	let currentLayoutState: NotesInkLayoutState = "empty";
	let notifiedLayoutState: NotesInkLayoutState = "empty";

  const snapshot = (): InkHistoryState => ({ strokes, sourceDocument, appendProof });

  const restoreSnapshot = (state: InkHistoryState) => {
    ({ strokes, sourceDocument, appendProof } = state);
  };

  let extentStrokes: readonly DrawingStroke[] | null = null;
  let extent = strokeExtent([]);
  const currentExtent = (values: readonly DrawingStroke[] = strokes) => {
    if (extentStrokes !== values) {
      extentStrokes = values;
      extent = strokeExtent(values);
    }
    return extent;
  };

	const currentLayoutContext = (): NotesInkLayoutContext | null => host.getLayoutContext?.() ?? null;

	const layoutRevision = (context: NotesInkLayoutContext) =>
	  sourceDocument?.version === 2 ? sourceDocument.layout.revision : context.revision;

	const measuredSurface = (context: NotesInkLayoutContext | null): { width: number; height: number } | null => {
	  if (!context) return null;
	  const width = scroller.clientWidth;
	  if (!(width > 1)) return null;
	  if (!(layoutRevision(context) === 1 ? context.legacyStable : context.stable)) return null;
	  const contentBottom = Math.max(scroller.clientHeight, content.offsetTop + content.offsetHeight);
	  if (!(contentBottom > 0)) return null;
	  return { width: Math.ceil(width), height: Math.ceil(contentBottom) };
	};

	const measuredGeometry = (context: NotesInkLayoutContext | null): { reference: NotesInkReferenceGeometry; context: NotesInkLayoutContext } | null => {
	  const surface = measuredSurface(context);
	  if (!context || !surface) return null;
	  const revision = layoutRevision(context);
	  return {
		context,
		reference: {
		  ...surface,
		  lineCount: context.lineCount,
		  geometryFingerprint: revision === 1 ? context.legacyGeometryFingerprint : revision === 2 ? context.revision2GeometryFingerprint
			: revision === 3 ? context.revision3GeometryFingerprint : revision === 4 ? context.revision4GeometryFingerprint ?? "" : context.geometryFingerprint,
		},
	  };
	};

  const renderingChanged = (context: NotesInkLayoutContext): boolean =>
    sourceDocument?.version === 2 && sourceDocument.layout.revision !== context.revision &&
    !!context.renderingChangedSince?.(sourceDocument.layout.revision);

  type ResolvedInk = { layout: NotesInkLayoutV2; strokes: readonly DrawingStroke[] };
  let projectionCache: { source: NotesInkAppendSnapshot; strokes: readonly DrawingStroke[]; body: string; styleKey: string; blocksKey: string; width: number; result: readonly DrawingStroke[] | null } | null = null;

  let characterProjectionCache: { source: NotesInkAppendSnapshot; strokes: readonly DrawingStroke[]; key: string; result: readonly DrawingStroke[] | null } | null = null;

  const projectLines = (previous: NotesInkAppendSnapshot, current: NotesInkAppendSnapshot, width: number): readonly DrawingStroke[] | null => {
    const blocksKey = JSON.stringify(current.blocks);
    if (projectionCache?.source === previous && projectionCache.strokes === strokes &&
      projectionCache.body === current.body && projectionCache.styleKey === current.styleKey &&
      projectionCache.blocksKey === blocksKey && projectionCache.width === width) return projectionCache.result;
    const result = canPreserveNotesInkAppend(previous, current, strokes)
      ? strokes
      : translateNotesInkLineStrokes(previous, current, strokes, width);
    projectionCache = { source: previous, strokes, body: current.body, styleKey: current.styleKey, blocksKey, width, result };
    return result;
  };

  const project = (previous: NotesInkAppendSnapshot, current: NotesInkAppendSnapshot, width: number, context: NotesInkLayoutContext): readonly DrawingStroke[] | null => {
    const lines = projectLines(previous, current, width);
    if (lines || !previous.characters?.length) return lines;
    const measured = context.appendSnapshot?.(true);
    if (!measured?.characters?.length) return null;
    const key = JSON.stringify([width, measured]);
    if (characterProjectionCache?.source === previous && characterProjectionCache.strokes === strokes &&
      characterProjectionCache.key === key) return characterProjectionCache.result;
    const result = translateNotesInkCharacterStrokes(previous, measured, strokes, width);
    characterProjectionCache = { source: previous, strokes, key, result };
    return result;
  };

  let responsiveProjectionCache: { source: NotesInkLayoutV2; strokes: readonly DrawingStroke[]; key: string; result: ResolvedInk | null } | null = null;

  const resolveResponsiveInk = (layout: NotesInkLayoutV2, context: NotesInkLayoutContext, reference: NotesInkReferenceGeometry): ResolvedInk | null => {
    if (!layout.responsive || layout.revision !== context.revision || layout.contentFingerprint !== context.contentFingerprint ||
      layout.reference.lineCount !== context.lineCount) return null;
    const current = context.appendSnapshot?.(true);
    if (!current?.characters?.length) return null;
    const key = JSON.stringify([reference, current]);
    if (responsiveProjectionCache?.source === layout && responsiveProjectionCache.strokes === strokes &&
      responsiveProjectionCache.key === key) return responsiveProjectionCache.result;
    const projected = projectNotesInkResponsiveGeometry(layout, current, strokes, reference);
    let result: ResolvedInk | null = null;
    if (projected) {
      const nextLayout: NotesInkLayoutV2 = {
        kind: layout.kind, revision: layout.revision, contentFingerprint: layout.contentFingerprint, reference,
      };
      const proof = captureNotesInkResponsiveGeometry(current, nextLayout, projected);
      if (proof) {
        nextLayout.responsive = proof;
        const document = buildNotesInkV2Document(projected, nextLayout, (values) => values as DrawingStroke[]);
        if (documentBytes(document) <= MAX_NOTES_INK_BYTES) result = { layout: nextLayout, strokes: projected };
      }
    }
    responsiveProjectionCache = { source: layout, strokes, key, result };
    return result;
  };

  const withResponsiveGeometry = (document: NotesInkDocument, context: NotesInkLayoutContext | null): NotesInkDocument => {
    if (document.version !== 2 || !context || document.layout.revision !== context.revision ||
      document.layout.contentFingerprint !== context.contentFingerprint) return document;
    const { responsive: _previous, ...layout } = document.layout;
    const plain = { ...document, layout };
    const snapshot = context.appendSnapshot?.(true);
    if (!snapshot?.characters?.length) return plain;
    const proof = captureNotesInkResponsiveGeometry(snapshot, layout, document.strokes);
    if (!proof) return plain;
    const anchored = { ...document, layout: { ...layout, responsive: proof } };
    return documentBytes(anchored) <= MAX_NOTES_INK_BYTES ? anchored : plain;
  };

  const resolveV2Ink = (context: NotesInkLayoutContext): ResolvedInk | null => {
    if (sourceDocument?.version !== 2) return null;
    const layout = sourceDocument.layout;
    if (layout.kind !== context.kind || renderingChanged(context)) return null;
    const sameWidth = layout.reference.width === Math.ceil(scroller.clientWidth);
    if (layout.reference.width < Math.ceil(scroller.clientWidth) && !layout.responsive) return null;
    const measured = measuredGeometry(context);
    if (!measured) return null;
    if (layout.reference.width >= measured.reference.width && layout.contentFingerprint === context.contentFingerprint && layout.reference.lineCount === context.lineCount &&
      layout.revision <= context.revision &&
      layout.reference.geometryFingerprint === measured.reference.geometryFingerprint) {
      if (!appendProof && editable && layout.revision === context.revision) {
        appendProof = context.appendSnapshot?.(true) ?? null;
      }
      return { layout, strokes };
    }
    if (layout.responsive && strokes.length > 0 && layout.contentFingerprint === context.contentFingerprint) {
      return resolveResponsiveInk(layout, context, measured.reference);
    }
    if (!sameWidth || !editable || layout.revision !== context.revision) return null;
    if (strokes.length === 0) return {
      layout: { kind: layout.kind, revision: layout.revision, contentFingerprint: context.contentFingerprint, reference: measured.reference },
      strokes,
    };
    if (!appendProof) return null;
    const current = context.appendSnapshot?.();
    if (!current) return null;
    const projected = project(appendProof, current, measured.reference.width, context);
    if (!projected) return null;
    const nextLayout: NotesInkLayoutV2 = {
      kind: layout.kind,
      revision: layout.revision,
      contentFingerprint: context.contentFingerprint,
      reference: measured.reference,
    };
    if (projected !== strokes && documentBytes(buildNotesInkV2Document(projected, nextLayout, (values) => values as DrawingStroke[])) > MAX_NOTES_INK_BYTES) return null;
    return { layout: nextLayout, strokes: projected };
  };

  const visibleStrokes = (context = currentLayoutContext()): readonly DrawingStroke[] =>
    sourceDocument?.version === 2 && context ? resolveV2Ink(context)?.strokes ?? strokes : strokes;

  const requiresLayoutAdoption = (context: NotesInkLayoutContext | null): boolean =>
    sourceDocument?.version === 1 || (sourceDocument?.version === 2 && !!context && sourceDocument.layout.kind !== context.kind);

  const buildCurrentDocument = (candidate: DrawingStroke[], context: NotesInkLayoutContext | null): NotesInkDocumentV2 | null => {
    if (!context?.stable || !(scroller.clientWidth > 1)) return null;
    const height = Math.ceil(Math.max(scroller.clientHeight, content.offsetTop + content.offsetHeight));
    const width = Math.ceil(Math.max(scroller.clientWidth, strokeExtent(candidate).maxX));
    if (!(height > 0) || width > MAX_NOTES_INK_DIMENSION || height > MAX_NOTES_INK_DIMENSION) return null;
    const layout: NotesInkLayoutV2 = {
      kind: context.kind, revision: context.revision, contentFingerprint: context.contentFingerprint,
      reference: { width, height, lineCount: context.lineCount, geometryFingerprint: context.geometryFingerprint },
    };
    return buildNotesInkV2Document(candidate, layout, () => candidate);
  };

  const computeLayoutState = (context = currentLayoutContext(), onResolved?: (resolved: ResolvedInk) => void): NotesInkLayoutState => {
    if (strokes.length === 0 && !sourceDocument) return measuredSurface(context) ? "empty" : "unstable";
    if (requiresLayoutAdoption(context)) return context?.stable && measuredSurface(context) ? "legacy" : "unstable";
    if (sourceDocument?.version === 2) {
      if (!context) return "unstable";
      const layout = sourceDocument.layout;
      if (layout.kind !== context.kind || renderingChanged(context)) return "incompatible";
      const matchesContent = layout.contentFingerprint === context.contentFingerprint && layout.reference.lineCount === context.lineCount;
      if (!matchesContent && strokes.length > 0 && !appendProof) return "incompatible";
      if (!measuredSurface(context)) return "unstable";
      const resolved = resolveV2Ink(context);
      if (!resolved) return "incompatible";
      onResolved?.(resolved);
      return "compatible";
    }
    return measuredSurface(context) ? "compatible" : "unstable";
  };

  const acceptsInk = (state: NotesInkLayoutState) => state === "legacy" || state === "compatible" || state === "empty";

	const notifyLayoutState = () => {
	  if (currentLayoutState === notifiedLayoutState) return;
	  notifiedLayoutState = currentLayoutState;
	  queueMicrotask(() => {
		if (!destroyed) host.onLayoutStateChange?.();
	  });
	};

	const makeDocument = (candidate: readonly DrawingStroke[], copy?: StrokeCopier): NotesInkDocument | null => {
	  if (candidate.length === 0) return null;
	  if (sourceDocument?.version === 1) {
		return buildNotesInkDocument(candidate, referenceWidth > 0 ? referenceWidth : surfaceWidth, copy);
	  }
    if (sourceDocument?.version === 2) {
      const context = host.getLayoutContext?.();
      const resolved = context ? resolveV2Ink(context) : null;
      const document = buildNotesInkV2Document(resolved?.strokes ?? candidate, resolved?.layout ?? sourceDocument.layout, copy);
      return resolved && resolved.layout !== sourceDocument.layout && !resolved.layout.responsive
        ? withResponsiveGeometry(document, context ?? null)
        : document;
    }
	  const measured = measuredGeometry(currentLayoutContext());
	  if (!measured) return null;
	  return buildNotesInkV2Document(candidate, {
		kind: measured.context.kind,
		revision: measured.context.revision,
		contentFingerprint: measured.context.contentFingerprint,
		reference: measured.reference,
	  }, copy);
	};

  scroller.classList.add("notes-ink-host");
  const svg = document.createElementNS(SVG_NS, "svg") as SVGSVGElement;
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
  notice.append(noticeMessage);

  const makeButton = (content: string | SVGSVGElement, cls: string, aria?: string): HTMLButtonElement => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = `notes-ink-tools__btn ${cls}`;
    if (typeof content === "string") b.textContent = content;
    else b.append(content);
    if (aria) {
      b.setAttribute("aria-label", aria);
      b.title = aria;
    }
    return b;
  };

  const toolButtons = new Map<StrokeTool, HTMLButtonElement>();
  for (const [key, icon, text] of [
    ["pen", "pencil", label("drawing.tool.pen", "Pen")],
    ["highlighter", "highlighter", label("drawing.tool.highlighter", "Highlighter")],
    ["eraser", "eraser", label("drawing.tool.eraser", "Eraser")],
  ] as const) {
    const b = makeButton(createLucideIcon(icon, 18), `notes-ink-tools__tool notes-ink-tools__tool--${key}`, text);
    b.addEventListener("click", () => {
      tool = key;
      syncTools();
    });
    toolButtons.set(key, b);
    tools.appendChild(b);
  }
  const colorButtons: HTMLButtonElement[] = [];
  for (const c of DRAWING_COLORS) {
    const b = makeButton("", "notes-ink-tools__swatch", `${label("drawing.color", "Color")} ${c}`);
    b.style.setProperty("--swatch", c);
    b.dataset.color = c;
    b.addEventListener("click", () => {
      color = c;
      if (tool === "eraser") tool = "pen";
      syncTools();
    });
    colorButtons.push(b);
    tools.appendChild(b);
  }
  const sizeButtons: HTMLButtonElement[] = [];
  for (const size of DRAWING_SIZES) {
    const b = makeButton("", "notes-ink-tools__size", `${label("drawing.size", "Brush size")} ${size}`);
    b.style.setProperty("--dot", `${Math.min(16, size + 2)}px`);
    b.dataset.size = String(size);
    b.addEventListener("click", () => {
      if (tool === "highlighter") highlighterSize = size;
      else penSize = size;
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

  const clearRetainedBtn = makeButton(createLucideIcon("trash-2", 18), "notes-ink-notice__clear", clearLabel);
  clearRetainedBtn.hidden = true;
  if (host.toolsHost) host.toolsHost.appendChild(tools);
  (host.noticeHost ?? host.toolsHost)?.appendChild(notice);
  (host.recoveryHost ?? host.toolsHost)?.appendChild(clearRetainedBtn);

  const currentStyle = (): StrokeStyle => ({
    tool: tool === "highlighter" ? "highlighter" : "pen",
    color,
    cssSize: tool === "highlighter" ? highlighterSize : penSize,
    opacity: tool === "highlighter" ? HIGHLIGHTER_OPACITY : PEN_OPACITY,
  });

  let shownTools = "";
  const syncTools = () => {
    const blocked = !editable || locked || (drawingRequested && !drawing);
    const activeSize = tool === "highlighter" ? highlighterSize : penSize;
    const state = JSON.stringify([tool, color, activeSize, blocked, past.length > 0, future.length > 0, strokes.length > 0]);
    if (state === shownTools) return;
    shownTools = state;
    tools.style.setProperty("--brush-color", color);
    for (const [key, b] of toolButtons) b.setAttribute("aria-pressed", String(key === tool));
    for (const b of colorButtons) b.setAttribute("aria-pressed", String(b.dataset.color === color && tool !== "eraser"));
    for (const b of sizeButtons) b.setAttribute("aria-pressed", String(Number(b.dataset.size) === activeSize && tool !== "eraser"));
    for (const button of [...toolButtons.values(), ...colorButtons, ...sizeButtons]) button.disabled = blocked;
    undoBtn.disabled = blocked || past.length === 0;
    redoBtn.disabled = blocked || future.length === 0;
    clearBtn.disabled = blocked || strokes.length === 0;
    svg.dataset.tool = tool;
  };

  const strokeElements = new WeakMap<DrawingStroke, SVGPathElement | null>();
  let renderedStrokes: readonly DrawingStroke[] | null = null;
  const render = (display: readonly DrawingStroke[] = strokes) => {
    if (renderedStrokes === display) return;
    renderedStrokes = display;
    const wanted = new Set<Element>();
    for (const stroke of display) {
      let element = strokeElements.get(stroke);
      if (element === undefined) {
        element = createStrokeElement(stroke);
        strokeElements.set(stroke, element);
      }
      if (element) wanted.add(element);
    }
    for (const child of Array.from(strokeGroup.children)) {
      if (!wanted.has(child)) child.remove();
    }
    let position = strokeGroup.firstElementChild;
    for (const element of wanted) {
      if (element === position) position = position.nextElementSibling;
      else strokeGroup.insertBefore(element, position);
    }
  };

  const showNotice = (message: string) => {
    if (notice.hidden !== !message) notice.hidden = !message;
    if (noticeMessage.textContent !== message) noticeMessage.textContent = message;
  };

  const setReflow = (reflow: boolean) => {
    if (svg.dataset.reflow !== String(reflow)) svg.dataset.reflow = String(reflow);
  };

  const syncNotice = () => {
    if (svg.dataset.layoutState !== currentLayoutState) svg.dataset.layoutState = currentLayoutState;
    const recoveryAvailable = strokes.length > 0 && sourceDocument?.version === 2 &&
      currentLayoutState === "incompatible" && editable && !locked;
    if (clearRetainedBtn.hidden === recoveryAvailable) clearRetainedBtn.hidden = !recoveryAvailable;
    if (strokeGroup.style.display) strokeGroup.style.display = "";
    const reflowed = strokes.length > 0 && (sourceDocument?.version === 2
      ? currentLayoutState !== "compatible"
      : sourceDocument?.version === 1 && Math.abs(surfaceWidth - notesInkWidth(currentExtent().maxX, referenceWidth)) > NOTES_INK_REFLOW_TOLERANCE_PX);
    setReflow(reflowed);
    showNotice("");
    notifyLayoutState();
  };

  const syncDrawingState = (measurable: boolean): boolean => {
    const compatible = acceptsInk(currentLayoutState);
    if (!editable || locked || currentLayoutState === "incompatible") drawingRequested = false;
    const next = drawingRequested && measurable && compatible;
    if (drawing && !next && pointer.isActive()) pointer.abortActive("user-cancel");
    const changed = drawing !== next;
    drawing = next;
    if (changed) {
      svg.classList.toggle("notes-ink-layer--drawing", drawing);
      scroller.classList.toggle("notes-ink-host--drawing", drawing);
    }
    if (tools.hidden !== !drawingRequested) tools.hidden = !drawingRequested;
    const busy = drawingRequested && !drawing;
    if (busy !== tools.hasAttribute("aria-busy")) {
      if (busy) tools.setAttribute("aria-busy", "true");
      else tools.removeAttribute("aria-busy");
    }
    syncTools();
    if (changed) host.onDrawingChange?.(drawing);
    return changed;
  };

  const layout = () => {
    if (destroyed) return;
    const measuredWidth = scroller.clientWidth;
    // display:none CodeMirror scrollers report zero (and older code promoted that to a valid
    // one-pixel surface). Keep the last valid geometry and reference width until measurable.
	if (!(measuredWidth > 1)) {
      syncDrawingState(false);
	  return;
	}
    const context = currentLayoutContext();
    let display: readonly DrawingStroke[] = strokes;
    const accept = (resolved: ResolvedInk) => { display = resolved.strokes; };
    currentLayoutState = computeLayoutState(context, accept);
    if (syncDrawingState(true)) {
      display = strokes;
      currentLayoutState = computeLayoutState(currentLayoutContext(), accept);
    }
    if (currentLayoutState !== "compatible") display = strokes;
    render(display);
    const width = measuredWidth;
    const contentBottom = content.offsetTop + content.offsetHeight;
    const displayExtent = currentExtent(display);
    const height = Math.max(1, Math.ceil(Math.max(scroller.clientHeight, contentBottom, displayExtent.maxY + (drawing ? NOTES_INK_EXTEND_PX : 8))));
    if (width !== surfaceWidth || height !== surfaceHeight) {
      surfaceWidth = width;
      surfaceHeight = height;
      svg.setAttribute("width", String(width));
      svg.setAttribute("height", String(height));
      svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
      svg.style.width = `${width}px`;
      svg.style.height = `${height}px`;
    }
    if (scroller.lastElementChild !== svg) scroller.appendChild(svg);
    syncNotice();
  };

  const changed = () => {
    rev += 1;
    syncTools();
    layout();
    host.onChange?.();
  };

  const releaseEmptyLayout = () => {
    if (strokes.length === 0 && sourceDocument) {
      sourceDocument = null;
      appendProof = null;
    }
  };

  const pushHistory = () => {
    past.push(snapshot());
    if (past.length > 100) past.shift();
    future = [];
  };

  const onOutcome = (outcome: StrokeOutcome) => {
    if (outcome.status !== "finished") return;
    const context = currentLayoutContext();
    if (!drawing || !acceptsInk(computeLayoutState(context))) return;
    const adopt = requiresLayoutAdoption(context);
    const resolved = !adopt && sourceDocument?.version === 2 && context ? resolveV2Ink(context) : null;
    if (!adopt && sourceDocument?.version === 2 && !resolved) return;
    const stroke = stripScreenKept(outcome.stroke);
    const candidate = [...(resolved?.strokes ?? strokes), stroke];
	const proposed = adopt
      ? buildCurrentDocument(candidate, context)
      : resolved
        ? buildNotesInkV2Document(candidate, resolved.layout, () => candidate)
        : makeDocument(candidate, () => candidate);
    const document = proposed ? withResponsiveGeometry(proposed, context) : null;
	if (!document) return;
	if (documentBytes(document) > MAX_NOTES_INK_BYTES) {
      showNotice(label("drawing.notesFull", "The notes handwriting is full. Erase strokes to add more."));
      return;
    }
    pushHistory();
    if (referenceWidth <= 0 || surfaceWidth > referenceWidth) referenceWidth = surfaceWidth;
	if (!sourceDocument || adopt) {
      sourceDocument = document;
      appendProof = null;
    } else if (sourceDocument.version === 2 && document.version === 2) {
      if (sourceDocument.layout.contentFingerprint !== document.layout.contentFingerprint ||
        sourceDocument.layout.reference.geometryFingerprint !== document.layout.reference.geometryFingerprint) appendProof = null;
      sourceDocument = { ...sourceDocument, layout: document.layout };
    }
    strokes = candidate;
    changed();
  };

  const pointer: DrawingPointerHandle = bindDrawingPointer({
    element: svg as unknown as HTMLElement,
    getTool: () => tool,
    getStyle: currentStyle,
    freeze: () => {
      if (!drawing || !acceptsInk(computeLayoutState())) return null;
      const r = svg.getBoundingClientRect();
      if (!(r.width > 0) || !(r.height > 0)) return null;
      return freezeImageCapture({ rectLeft: r.left, rectTop: r.top, rectWidth: r.width, rectHeight: r.height, naturalWidth: r.width, naturalHeight: r.height });
    },
    canStartStroke: () => strokes.length < MAX_NOTES_INK_STROKES && acceptsInk(computeLayoutState()),
    newStrokeId,
    onPreview: (points, size, style) => updatePreviewPath(previewGroup, { tool: style.tool, color: style.color, size, opacity: style.opacity, points }, points),
    onOutcome,
    onErase: (x, y, rx, ry) => {
      const context = currentLayoutContext();
      if (!drawing || !acceptsInk(computeLayoutState(context))) return;
      const display = visibleStrokes(context);
      const hits = findErasedStrokeIds(display, x, y, rx, ry);
      if (hits.length === 0) return;
      if (!eraseSnapshot) eraseSnapshot = snapshot();
      const remove = new Set(hits);
      const projected = display !== strokes;
      strokes = strokes.filter((s) => !remove.has(s.id));
      render(projected ? display.filter((s) => !remove.has(s.id)) : strokes);
    },
    onEraseEnd: () => {
      if (!eraseSnapshot) return;
      const context = currentLayoutContext();
      if (strokes.length && requiresLayoutAdoption(context)) {
        const proposed = buildCurrentDocument(strokes, context);
        const document = proposed ? withResponsiveGeometry(proposed, context) : null;
        if (!document || documentBytes(document) > MAX_NOTES_INK_BYTES) {
          restoreSnapshot(eraseSnapshot);
          eraseSnapshot = null;
          layout();
          if (document) showNotice(label("drawing.notesFull", "The notes handwriting is full. Erase strokes to add more."));
          return;
        }
        sourceDocument = document;
        appendProof = null;
      }
      past.push(eraseSnapshot);
      if (past.length > 100) past.shift();
      future = [];
      eraseSnapshot = null;
      releaseEmptyLayout();
      changed();
    },
    onEraseCancel: () => {
      if (!eraseSnapshot) return;
      restoreSnapshot(eraseSnapshot);
      eraseSnapshot = null;
      render(visibleStrokes());
      syncTools();
    },
    onRejected: () => {
      showNotice(label("drawing.notesStrokeLimit", `The notes handwriting has the maximum of ${MAX_NOTES_INK_STROKES} strokes.`));
    },
  });

  const swallow = (ev: Event) => {
    if (!drawing) return;
    ev.stopPropagation();
  };
  svg.addEventListener("pointerdown", swallow);
  svg.addEventListener("mousedown", (ev) => {
    if (!drawing) return;
    ev.preventDefault();
    ev.stopPropagation();
  });
  svg.addEventListener("click", swallow);
  svg.addEventListener("dblclick", swallow);
  svg.addEventListener("touchstart", swallow, { passive: true });

  const onScroll = () => {
    if (pointer.isActive()) pointer.finishActive();
  };
  scroller.addEventListener("scroll", onScroll, { passive: true });
  const ro = typeof ResizeObserver !== "undefined"
    ? new ResizeObserver(() => {
        if (pointer.isActive()) pointer.abortActive("user-cancel");
        layout();
      })
    : null;
  ro?.observe(scroller);
  ro?.observe(content);

  const setDrawing = (on: boolean) => {
    if (!on && !drawingRequested && !drawing && !pointer.isActive()) return;
    if (on && drawingRequested && drawing && editable && !locked) return;
    if (!on && pointer.isActive()) {
      if (acceptsInk(computeLayoutState())) pointer.finishActive();
      else pointer.abortActive("user-cancel");
    }
    drawingRequested = on && editable && !locked;
    layout();
  };

  clearRetainedBtn.addEventListener("click", () => {
    if (computeLayoutState() !== "incompatible" || sourceDocument?.version !== 2 || !editable || locked) return;
    const expected = sourceDocument;
    const expectedRevision = rev;
    clearRetainedBtn.disabled = true;
    void showConfirmDialog(
      label("drawing.notesClearRetainedConfirm", "Clear the retained handwriting? This removes the strokes only when you save this story."),
      clearLabel,
      clearLabel,
      "danger",
    ).then((confirmed) => {
      if (!confirmed || destroyed || !editable || locked || sourceDocument !== expected || rev !== expectedRevision) return;
      pushHistory();
      sourceDocument = null;
      appendProof = null;
      strokes = [];
      changed();
    }).finally(() => {
      if (!destroyed) clearRetainedBtn.disabled = false;
    });
  });

  undoBtn.addEventListener("click", () => {
    const prev = past.pop();
    if (!prev) return;
    future.push(snapshot());
    restoreSnapshot(prev);
    changed();
  });
  redoBtn.addEventListener("click", () => {
    const next = future.pop();
    if (!next) return;
    past.push(snapshot());
    restoreSnapshot(next);
    changed();
  });
  clearBtn.addEventListener("click", () => {
    if (strokes.length === 0) return;
    pushHistory();
    strokes = [];
    releaseEmptyLayout();
    changed();
  });

  const isDirty = () => {
    if (!sameStrokes(strokes, baselineStrokes)) return true;
    if (baselineDocument?.version !== 2 || sourceDocument?.version !== 2 || strokes.length === 0) return false;
    const context = currentLayoutContext();
    if (!context || context.contentFingerprint === baselineDocument.layout.contentFingerprint) return false;
    return resolveV2Ink(context) !== null;
  };

  syncTools();
  layout();

  return {
    setDocument(doc: NotesInkDocument | null, identity?: string | null) {
      if (pointer.isActive()) pointer.abortActive("user-cancel");
      strokes = doc ? cloneStrokes(doc.strokes) : [];
	  sourceDocument = doc ? cloneNotesInkDocument(doc) : null;
	  baselineDocument = doc ? cloneNotesInkDocument(doc) : null;
      baselineIdentity = doc && isNotesInkIdentity(identity) ? identity : null;
      appendProof = null;
      projectionCache = null;
      characterProjectionCache = null;
      responsiveProjectionCache = null;
	  referenceWidth = doc?.version === 1 ? doc.width : 0;
      baselineStrokes = strokes;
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
      if (!isDirty()) return undefined;
      const expected = baselineIdentity ?? (baselineDocument ? cloneNotesInkDocument(baselineDocument) : null);
      if (strokes.length === 0) return expected ? { clear: expected } : undefined;
      const context = currentLayoutContext();
      const state = computeLayoutState(context);
      if (state === "unstable") return undefined;
      const document = state === "incompatible" || requiresLayoutAdoption(context)
        ? !sameStrokes(strokes, baselineStrokes) ? buildCurrentDocument(cloneStrokes(strokes), context) : null
        : makeDocument(strokes);
      if (!document || documentBytes(document) > MAX_NOTES_INK_BYTES) return undefined;
      return expected ? { replace: { expected, document } } : document;
    },
    isDirty,
    hasInk: () => strokes.length > 0,
    revision: () => rev,
    setEditable(next: boolean) {
      editable = next;
      if (!editable) setDrawing(false);
	  layout();
    },
    setLocked(next: boolean) {
      locked = next;
      if (locked) setDrawing(false);
	  layout();
    },
    isDrawing: () => drawing,
	canDraw: () => editable && !locked && acceptsInk(computeLayoutState()),
	documentVersion: () => sourceDocument?.version ?? null,
	layoutKind: () => sourceDocument?.version === 2 ? sourceDocument.layout.kind : null,
	layoutState: () => currentLayoutState,
    setDrawing,
    layout,
    destroy() {
      if (destroyed) return;
      pointer.destroy();
      destroyed = true;
      ro?.disconnect();
      scroller.removeEventListener("scroll", onScroll);
      svg.remove();
      tools.remove();
      notice.remove();
      clearRetainedBtn.remove();
      scroller.classList.remove("notes-ink-host", "notes-ink-host--drawing");
    },
  };
}
