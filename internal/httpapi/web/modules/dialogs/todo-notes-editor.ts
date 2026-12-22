// Visual notes editor: a CodeMirror 6 Markdown source editor in which each Scrumboy image
// reference is shown as the image itself. The note text stays the single source of truth: an
// image is an atomic, replaced range of its exact Markdown, so selecting it, deleting it, undo,
// redo and copy all act on that text. Resizing rewrites only the width suffix of the alt text
// (see note-images.ts). Everything outside image references is ordinary text editing.
import type * as CMCommands from "@codemirror/commands";
import type * as CMLanguage from "@codemirror/language";
import type * as CMState from "@codemirror/state";
import type * as CMView from "@codemirror/view";
import { hasI18nKey, t } from "../i18n/index.js";
import { codePointLength } from "../unicode-limits.js";
import { parseNoteMarkdownTokens } from "../markdown-preview.js";
import {
  CANONICAL_ASSET_PATH_RE,
  NOTE_IMAGE_DEFAULT_MAX_WIDTH,
  NOTE_IMAGE_MIN_WIDTH,
  clampImageWidth,
  drawingPath,
  findNoteImageRefs,
  formatImageAlt,
  formatMediaMarkdown,
  mayContainNoteImageRefs,
  parseDrawingPath,
  parseImageAlt,
  referencedDrawingIds,
  type NoteImageRef,
} from "../note-images.js";
import { attachImageOverlay, createStandaloneSvg, detachImageOverlay, renderDocumentIntoSvg } from "../drawing/drawing-overlay.js";
import { STANDALONE_DEFAULT_HEIGHT, STANDALONE_DEFAULT_WIDTH, type DrawingDocument } from "../drawing/drawing-types.js";
import { getAppRuntime } from "../platform/runtime.js";
import type { AcquiredServerResource } from "../platform/server-transport.js";
import type { ImageUploadHandlers, ImageUploadTarget, UploadReservation } from "./todo-image-upload.js";
import { createLiveMarkdownController, liveRenderingChangedSince, type NotesEditorConfiguration } from "./todo-live-markdown.js";
import { MAX_NOTES_INK_CHARACTER_PROOF_LENGTH, NOTES_INK_LAYOUT_REVISION, isNotesInkAppendProse, notesInkContentFingerprint, type NotesInkCharacterLine, type NotesInkLayoutContext, type NotesInkLayoutKind } from "../drawing/notes-ink-document.js";

type CodeMirrorApi = {
  Compartment: typeof CMState.Compartment;
  Decoration: typeof CMView.Decoration;
  EditorSelection: typeof CMState.EditorSelection;
  EditorState: typeof CMState.EditorState;
  EditorView: typeof CMView.EditorView;
  StateEffect: typeof CMState.StateEffect;
  StateField: typeof CMState.StateField;
  Transaction: typeof CMState.Transaction;
  notesMarkdownLanguage: CMLanguage.Language;
  syntaxTree: typeof CMLanguage.syntaxTree;
  /** Missing from bundles cached before it was exported. */
  isolateHistory?: typeof CMCommands.isolateHistory;
  WidgetType: typeof CMView.WidgetType;
  history: typeof CMCommands.history;
  keymap: typeof CMView.keymap;
  notesKeymap: readonly CMView.KeyBinding[];
  redo: CMState.StateCommand;
  undo: CMState.StateCommand;
};

export type NotesEditor = {
  /** The editor's outer element. */
  readonly dom: HTMLElement;
  /** Exact note text: the loaded text with the edits applied; untouched characters keep their bytes. */
  getValue(): string;
  /** Loads a note with a fresh undo history; releases images of the previous note. */
  setValue(text: string): void;
  /** Reconfigures interaction, presentation, and syntax without replacing state or adding an undo step. */
  configure(configuration: NotesEditorConfiguration): boolean;
	/** Current normalized document/layout identity used by Notes Ink v2. */
	layoutContext(kind: NotesInkLayoutKind): NotesInkLayoutContext;
  setReadOnly(readOnly: boolean): void;
  focus(): void;
  /** Inserts text at the current selection as one ordinary undoable edit. */
  insertText(text: string): boolean;
  /** Empties the editor and releases every image resource immediately. */
  clear(): void;
  destroy(): void;
  readonly uploadTarget: ImageUploadTarget;
  readonly scroller: HTMLElement;
  readonly content: HTMLElement;
  setUploadHandlers(handlers: ImageUploadHandlers | null): void;
  setDrawingHost(host: NotesDrawingHost | null): void;
  drawingIds(): string[];
  stripDrawingRefs(shouldStrip: (id: string) => boolean): number;
  insertStandaloneDrawing(drawingId: string, alt: string): boolean;
  hasPendingUploads(): boolean;
};

export type NotesDrawingHost = {
  canEdit(): boolean;
  slug(): string | null;
  get(id: string): DrawingDocument | undefined;
  isKnown(id: string): boolean;
  subscribe(listener: (id: string | null) => void): () => void;
  adoptPasted(id: string): string | null;
  rememberCopied(ids: string[]): void;
  notify(message: string): void;
};

const PASTED_IMAGE_RE = /!\[([^[\]\\`\r\n]*)\]\(([^()\s]+)\)/g;
const SELECTED_DRAWING_ID_RE = /(?:\|draw:|\/drawings\/)(drw_[A-Za-z0-9_-]{6,64})/g;

function mediaOf(wrapper: Element | null | undefined): (HTMLElement | SVGSVGElement) | null {
  return wrapper?.querySelector<HTMLElement | SVGSVGElement>(".todo-notes-image__img, .todo-notes-drawing__svg") ?? null;
}

export type NotesEditorOptions = {
  parent: HTMLElement;
  maxLength: number;
  /** Feature flags determine which atomic media ranges replace their Markdown source. */
  inlineImagesEnabled?: boolean;
  drawingsEnabled?: boolean;
  mermaidEnabled?: boolean;
  /** id of the element that labels the notes field. */
  labelledBy?: string;
  /** Short status messages for assistive technology (selection, resize, removal). */
  announce?: (message: string) => void;
	/** Called after edits or asynchronous widgets can change rendered geometry. */
	onLayoutChange?: () => void;
	/** Called when a late upload is queued in Draw or flushed after returning to edit. */
	onPendingUploadChange?: () => void;
};

// Unused image files are released after this long without a widget showing them, so scrolling
// an image out of view and back does not acquire it again.
const RESOURCE_GRACE_MS = 30_000;
const KEYBOARD_RESIZE_FACTOR = 1.1;
const KEYBOARD_RESIZE_MIN_STEP = 16;
const UNSTABLE_GEOMETRY_FINGERPRINT = notesInkContentFingerprint("unstable");

function getCodeMirror(): CodeMirrorApi | null {
  const api = typeof window !== "undefined" ? (window as any).ScrumboyCodeMirror : undefined;
  return api && typeof api.EditorView === "function" ? (api as CodeMirrorApi) : null;
}

const LINE_BREAK_RE = /\r\n|\r|\n/g;

/**
 * The note after edits made to its LF-normalized text (changes, from the loaded text to the
 * current one). Every character the edits did not touch is copied from the original, so its line
 * breaks (CRLF, LF or a lone CR, mixed or not) are kept. A line break the user types or pastes
 * takes the form of the one ending the line it is added to (on the last line, the one before it).
 * The one exception: when an edit leaves lone CRs right before an LF, those CRs become LFs, so
 * the line breaks stay separate instead of a CR and the LF reading as one CRLF.
 */
export function applyEditsPreservingLineBreaks(original: string, changes: CMState.ChangeSet): string {
  const breaks: { lf: number; extra: number; text: string }[] = [];
  let extra = 0;
  for (const match of original.matchAll(LINE_BREAK_RE)) {
    extra += match[0].length - 1;
    breaks.push({ lf: match.index - (extra - (match[0].length - 1)), extra, text: match[0] });
  }
  const lf = original.replace(LINE_BREAK_RE, "\n");
  // Original offset of an LF-text position; called with ascending positions only.
  let seen = 0;
  const toOriginal = (pos: number) => {
    while (seen < breaks.length && breaks[seen].lf < pos) seen++;
    return pos + (seen > 0 ? breaks[seen - 1].extra : 0);
  };
  let out = "";
  const append = (piece: string) => {
    if (piece.startsWith("\n") && out.endsWith("\r")) {
      const crs = out.length - out.replace(/\r+$/, "").length;
      out = out.slice(0, -crs) + "\n".repeat(crs);
    }
    out += piece;
  };
  let copied = 0;
  changes.iterChanges((fromA, toA, _fromB, _toB, inserted) => {
    const text = inserted.toString();
    // Leave out what the change keeps as it was (such as text an undo restored), so those
    // characters keep their original bytes too.
    let head = 0;
    while (fromA + head < toA && head < text.length && lf[fromA + head] === text[head]) head++;
    let tail = 0;
    while (toA - tail > fromA + head && text.length - tail > head && lf[toA - 1 - tail] === text[text.length - 1 - tail]) tail++;
    const from = toOriginal(fromA + head);
    const lineBreak = (breaks[seen] ?? breaks[seen - 1])?.text ?? "\n";
    append(original.slice(copied, from));
    append(text.slice(head, text.length - tail).replace(/\n/g, lineBreak));
    copied = toOriginal(toA - tail);
  });
  append(original.slice(copied));
  return out;
}

/** True when the CodeMirror vendor bundle loaded; otherwise the plain textarea stays in use. */
export function notesEditorAvailable(): boolean {
  return getCodeMirror() !== null;
}

export function notesLiveMarkdownAvailable(): boolean {
  const api = getCodeMirror();
  return !!api?.notesMarkdownLanguage?.extension && typeof api.syntaxTree === "function";
}

function text(key: string, fallback: string, values: Record<string, string | number> = {}): string {
  return hasI18nKey(key) ? t(key, values) : fallback.replace(/\{(\w+)\}/g, (_, name) => String(values[name] ?? ""));
}

type PoolEntry = {
  users: Set<HTMLElement>;
  resource: AcquiredServerResource | null;
  failed: boolean;
  controller: AbortController;
  timer: ReturnType<typeof setTimeout> | null;
};

// ImageResourcePool acquires each image path once through the platform transport (a native
// file handle on Android) and releases it when no widget shows it any more.
class ImageResourcePool {
  private entries = new Map<string, PoolEntry>();

  constructor(private readonly onLayoutChange: () => void) {}

  attach(path: string, wrapper: HTMLElement, img: HTMLImageElement, alt: string): void {
    let entry = this.entries.get(path);
    if (!entry) {
      entry = { users: new Set(), resource: null, failed: false, controller: new AbortController(), timer: null };
      this.entries.set(path, entry);
      this.acquire(path, entry);
    }
    if (entry.timer) {
      clearTimeout(entry.timer);
      entry.timer = null;
    }
    entry.users.add(wrapper);
    img.addEventListener("load", () => {
      wrapper.classList.remove("todo-notes-image--loading");
      wrapper.dataset.naturalWidth = String(img.naturalWidth || "");
	  this.onLayoutChange();
    }, { once: true });
    img.addEventListener("error", () => {
      markUnavailable(wrapper, alt);
      this.onLayoutChange();
    }, { once: true });
    if (entry.resource) {
      img.src = entry.resource.url;
    } else if (entry.failed) {
      markUnavailable(wrapper, alt);
    }
  }

  detach(path: string, wrapper: HTMLElement): void {
    const entry = this.entries.get(path);
    if (!entry || !entry.users.delete(wrapper) || entry.users.size > 0) return;
    entry.timer = setTimeout(() => this.drop(path, entry), RESOURCE_GRACE_MS);
  }

  releaseAll(): void {
    for (const [path, entry] of Array.from(this.entries)) this.drop(path, entry);
  }

  private drop(path: string, entry: PoolEntry): void {
    if (this.entries.get(path) !== entry) return;
    this.entries.delete(path);
    if (entry.timer) clearTimeout(entry.timer);
    entry.controller.abort();
    for (const wrapper of entry.users) {
      wrapper.querySelector("img")?.removeAttribute("src");
    }
    if (entry.resource) {
      try {
        entry.resource.release();
      } catch {
        // release() is best-effort and idempotent.
      }
    }
  }

  private acquire(path: string, entry: PoolEntry): void {
    getAppRuntime()
      .transport()
      .acquireResource(path, { signal: entry.controller.signal })
      .then((resource) => {
        if (this.entries.get(path) !== entry) {
          resource.release();
          return;
        }
        entry.resource = resource;
        for (const wrapper of entry.users) {
          const img = wrapper.querySelector("img");
          if (img) img.src = resource.url;
        }
      })
      .catch(() => {
        if (this.entries.get(path) !== entry) return;
        entry.failed = true;
        for (const wrapper of entry.users) markUnavailable(wrapper, wrapper.querySelector("img")?.alt ?? "");
		this.onLayoutChange();
      });
  }
}

function markUnavailable(wrapper: HTMLElement, alt: string): void {
  wrapper.classList.remove("todo-notes-image--loading");
  wrapper.classList.add("todo-notes-image--unavailable");
  const label = text("todo.markdownPreview.imageUnavailable", "Image unavailable");
  const note = wrapper.querySelector(".todo-notes-image__unavailable") ?? document.createElement("span");
  note.className = "todo-notes-image__unavailable";
  note.textContent = alt ? `${label}: ${alt}` : label;
  wrapper.querySelector("img")?.remove();
  if (!note.parentElement) wrapper.prepend(note);
}

type PendingUpload = { id: string; batch: string; index: number; pos: number; completedMarkdown?: string };
type InsertedUpload = { batch: string; index: number; from: number; to: number };
// The text selected when a batch was pasted or dropped. It stays in the note until the batch's
// first image arrives, which replaces it if the text is still unchanged.
type ReplacedSelection = { batch: string; from: number; to: number; text: string };
type UploadState = { pending: PendingUpload[]; inserted: InsertedUpload[]; selections: ReplacedSelection[] };

export function createNotesEditor(opts: NotesEditorOptions): NotesEditor {
  const CM = getCodeMirror();
  if (!CM) throw new Error("Notes editor is unavailable: missing /vendor/codemirror.min.js");
  const { Decoration, EditorSelection, EditorState, EditorView, StateEffect, StateField, WidgetType } = CM;

  let view: CMView.EditorView;
  let measuredDocument: unknown = null;
  let layoutGeneration = 0;
  let measuredGeneration = -1;
  let layoutNotificationQueued = false;
  let layoutDestroyed = false;
  const notifyMeasuredLayout = () => {
    if (layoutNotificationQueued || layoutDestroyed || !opts.onLayoutChange) return;
    layoutNotificationQueued = true;
    queueMicrotask(() => {
      layoutNotificationQueued = false;
      if (!layoutDestroyed && measuredGeneration === layoutGeneration && measuredDocument === view.state.doc) {
        opts.onLayoutChange?.();
      }
    });
  };
  const layoutMeasurement = {
    read: () => ({ doc: view.state.doc, generation: layoutGeneration }),
    write: (measurement: { doc: CMState.Text; generation: number }) => {
      if (layoutDestroyed || measurement.generation !== layoutGeneration || measurement.doc !== view.state.doc) return;
      measuredDocument = measurement.doc;
      measuredGeneration = measurement.generation;
      notifyMeasuredLayout();
    },
  };
  const requestLayoutMeasurement = () => {
    if (layoutDestroyed) return;
    layoutGeneration += 1;
    measuredDocument = null;
    if (view) view.requestMeasure(layoutMeasurement);
  };
  const pool = new ImageResourcePool(requestLayoutMeasurement);
  const readOnlyCompartment = new CM.Compartment();
  let uploadHandlers: ImageUploadHandlers | null = null;
  let drawingHost: NotesDrawingHost | null = null;
  let drawingUnsubscribe: (() => void) | null = null;
  let original = "";
  let originalLF = "";
  const announce = (message: string) => opts.announce?.(message);
  const measuredMedia = new Map<string, string>();
  let mediaViewportKey = "";
  const imageLayoutKey = (ref: NoteImageRef): string =>
    `${ref.from}:${ref.to}:${ref.kind}:${ref.path}:${ref.width ?? "auto"}:${ref.drawingId ?? ""}`;

  // ---- image widgets ----

  class ImageWidget extends WidgetType {
    constructor(
      readonly path: string,
      readonly alt: string,
      readonly width: number | null,
      readonly drawingId: string | null,
      readonly layoutKey: string,
    ) {
      super();
    }

    eq(other: ImageWidget): boolean {
      return other.path === this.path && other.alt === this.alt && other.width === this.width &&
        other.drawingId === this.drawingId && other.layoutKey === this.layoutKey;
    }

    toDOM(view: CMView.EditorView): HTMLElement {
      const wrapper = document.createElement("span");
      wrapper.className = "todo-notes-image todo-notes-image--editor todo-notes-image--loading";
      wrapper.dataset.path = this.path;
      wrapper.dataset.layoutKey = this.layoutKey;
      if (this.drawingId && drawingHost) wrapper.dataset.drawingId = this.drawingId;
      const img = document.createElement("img");
      img.className = "todo-notes-image__img";
      img.decoding = "async";
      img.referrerPolicy = "no-referrer";
      img.draggable = false;
      wrapper.append(img);
      // One resize handle, on the bottom end corner (bottom-right; bottom-left in right-to-left text).
      const handle = document.createElement("span");
      handle.className = "todo-notes-image__handle";
      handle.setAttribute("aria-hidden", "true");
      handle.addEventListener("pointerdown", (event) => startResize(view, wrapper, event));
      wrapper.append(handle);
      wrapper.addEventListener("mousedown", (event) => event.preventDefault());
      wrapper.addEventListener("click", (event) => {
        event.preventDefault();
        selectImageAt(view, wrapper);
      });
      this.apply(wrapper, img);
      // The widget changes size once the image loads: let CodeMirror update its line heights.
	  img.addEventListener("load", () => {
		// CodeMirror updates block heights asynchronously. Notify Notes Ink only after that
		// measurement has been written, otherwise a restored stroke can remain clipped to the
		// pre-image SVG height even though the layout identity is already compatible.
		view.requestMeasure({
		  read: () => null,
		  write: () => opts.onLayoutChange?.(),
		});
	  }, { once: true });
      pool.attach(this.path, wrapper, img, this.alt);
      if (this.drawingId && drawingHost) attachImageOverlay(wrapper, img, drawingHost.get(this.drawingId));
      return wrapper;
    }

    updateDOM(dom: HTMLElement): boolean {
      if (dom.dataset.path !== this.path) return false;
      if ((dom.dataset.drawingId ?? "") !== (this.drawingId && drawingHost ? this.drawingId : "")) return false;
      const img = dom.querySelector("img");
      if (!img) return false;
      dom.dataset.layoutKey = this.layoutKey;
      this.apply(dom, img);
      return true;
    }

    private apply(wrapper: HTMLElement, img: HTMLImageElement): void {
      img.alt = this.alt;
      wrapper.setAttribute("aria-label", text("todo.images.editorImageLabel", "Image: {alt}", { alt: this.alt }));
      wrapper.classList.toggle("todo-notes-image--sized", this.width != null);
      img.style.width = this.width != null ? `${this.width}px` : "";
    }

    destroy(dom: HTMLElement): void {
      detachImageOverlay(dom);
      pool.detach(this.path, dom);
    }

    ignoreEvent(): boolean {
      return true;
    }
  }

  class StandaloneDrawingWidget extends WidgetType {
    constructor(
      readonly path: string,
      readonly alt: string,
      readonly width: number | null,
      readonly drawingId: string,
      readonly layoutKey: string,
    ) {
      super();
    }

    eq(other: StandaloneDrawingWidget): boolean {
      return other.path === this.path && other.alt === this.alt && other.width === this.width &&
        other.drawingId === this.drawingId && other.layoutKey === this.layoutKey;
    }

    toDOM(view: CMView.EditorView): HTMLElement {
      const wrapper = document.createElement("span");
      wrapper.className = "todo-notes-image todo-notes-image--editor todo-notes-drawing";
      wrapper.dataset.path = this.path;
      wrapper.dataset.layoutKey = this.layoutKey;
      wrapper.dataset.drawingId = this.drawingId;
      wrapper.dataset.standalone = "1";
      if (!drawingHost) {
        wrapper.classList.add("todo-notes-image--unavailable");
        const unavailable = text("drawing.unavailable", "Drawing unavailable");
        wrapper.textContent = this.alt ? `${unavailable}: ${this.alt}` : unavailable;
        return wrapper;
      }
      const svg = createStandaloneSvg(drawingHost.get(this.drawingId), STANDALONE_DEFAULT_WIDTH, STANDALONE_DEFAULT_HEIGHT);
      svg.setAttribute("role", "img");
      svg.setAttribute("aria-label", this.alt || text("drawing.standaloneLabel", "Drawing"));
      wrapper.append(svg);
      const handle = document.createElement("span");
      handle.className = "todo-notes-image__handle";
      handle.setAttribute("aria-hidden", "true");
      handle.addEventListener("pointerdown", (event) => startResize(view, wrapper, event));
      wrapper.append(handle);
      wrapper.addEventListener("mousedown", (event) => event.preventDefault());
      wrapper.addEventListener("click", (event) => {
        event.preventDefault();
        selectImageAt(view, wrapper);
      });
      this.apply(wrapper, svg);
      return wrapper;
    }

    updateDOM(dom: HTMLElement): boolean {
      if (dom.dataset.path !== this.path || !drawingHost) return false;
      const svg = mediaOf(dom);
      if (!svg) return false;
      dom.dataset.layoutKey = this.layoutKey;
      this.apply(dom, svg);
      return true;
    }

    private apply(wrapper: HTMLElement, svg: HTMLElement | SVGSVGElement): void {
      wrapper.setAttribute("aria-label", text("drawing.editorLabel", "Drawing: {alt}", { alt: this.alt }));
      wrapper.classList.toggle("todo-notes-image--sized", this.width != null);
      svg.style.width = this.width != null ? `${this.width}px` : "";
    }

    ignoreEvent(): boolean {
      return true;
    }
  }

  class UploadingWidget extends WidgetType {
    constructor(readonly id: string) {
      super();
    }

    eq(other: UploadingWidget): boolean {
      return other.id === this.id;
    }

    toDOM(): HTMLElement {
      const el = document.createElement("span");
      el.className = "todo-notes-image todo-notes-image--editor todo-notes-image--uploading";
      el.textContent = text("todo.images.uploadPlaceholder", "Uploading image…");
      return el;
    }
  }

  type ImageFieldValue = { refs: NoteImageRef[]; deco: CMView.DecorationSet };
  const NO_IMAGES: ImageFieldValue = { refs: [], deco: Decoration.none };

  const computeImages = (state: CMState.EditorState): ImageFieldValue => {
    measuredMedia.clear();
    let refs: NoteImageRef[] = [];
    try {
      const doc = state.doc.toString();
      refs = !mayContainNoteImageRefs(doc) ? [] : findNoteImageRefs(doc, parseNoteMarkdownTokens(doc)).filter((ref) =>
        ref.kind === "drawing" ? opts.drawingsEnabled !== false : opts.inlineImagesEnabled !== false,
      );
    } catch {
      refs = [];
    }
    if (refs.length === 0) return NO_IMAGES;
    const deco = Decoration.set(
      refs.map((ref) => Decoration.replace({
        widget: ref.kind === "drawing" && ref.drawingId
          ? new StandaloneDrawingWidget(ref.path, ref.alt, ref.width, ref.drawingId, imageLayoutKey(ref))
          : new ImageWidget(ref.path, ref.alt, ref.width, ref.drawingId, imageLayoutKey(ref)),
      }).range(ref.from, ref.to)),
    );
    return { refs, deco };
  };

  const imageField = StateField.define<ImageFieldValue>({
    create: computeImages,
    update: (value, tr) => (tr.docChanged ? computeImages(tr.state) : value),
    provide: (field) => [
      EditorView.decorations.from(field, (value) => value.deco),
      EditorView.atomicRanges.of((view) => view.state.field(field).deco),
    ],
  });

  const liveMarkdown = notesLiveMarkdownAvailable() ? createLiveMarkdownController(
    CM,
    (state) => state.field(imageField).refs.map(({ from, to }) => ({ from, to })),
    { mermaidEnabled: opts.mermaidEnabled, onLayoutChange: requestLayoutMeasurement },
  ) : null;

  // ---- uploads in progress: shown at their insertion point, never written into the text ----

  const addPending = StateEffect.define<{ pending: PendingUpload; selection?: ReplacedSelection }>();
  const removePending = StateEffect.define<{ id: string; inserted?: InsertedUpload }>();
  const completePending = StateEffect.define<{ id: string; markdown: string }>();

  const uploadField = StateField.define<UploadState>({
    create: () => ({ pending: [], inserted: [], selections: [] }),
    update(value, tr) {
      let { pending, inserted, selections } = value;
      if (tr.docChanged) {
        pending = pending.map((p) => ({ ...p, pos: tr.changes.mapPos(p.pos, -1) }));
        inserted = inserted.map((r) => ({ ...r, from: tr.changes.mapPos(r.from, 1), to: tr.changes.mapPos(r.to, -1) }));
        selections = selections.map((r) => {
          const from = tr.changes.mapPos(r.from, 1);
          return { ...r, from, to: Math.max(from, tr.changes.mapPos(r.to, -1)) };
        });
      }
      for (const effect of tr.effects) {
        if (effect.is(addPending)) {
          pending = [...pending, effect.value.pending];
          if (effect.value.selection) selections = [...selections, effect.value.selection];
        } else if (effect.is(removePending)) {
          const done = pending.find((p) => p.id === effect.value.id);
          pending = pending.filter((p) => p.id !== effect.value.id);
          const batch = effect.value.inserted?.batch;
          if (effect.value.inserted) inserted = [...inserted, effect.value.inserted];
          // The batch's first image took the selection's place (or found it edited).
          if (batch !== undefined) selections = selections.filter((r) => r.batch !== batch);
          // A batch's insertion order matters only while some of it is still uploading.
          if (done && !pending.some((p) => p.batch === done.batch)) {
            inserted = inserted.filter((r) => r.batch !== done.batch);
            selections = selections.filter((r) => r.batch !== done.batch);
          }
		} else if (effect.is(completePending)) {
		  pending = pending.map((entry) => entry.id === effect.value.id ? { ...entry, completedMarkdown: effect.value.markdown } : entry);
        }
      }
      return pending === value.pending && inserted === value.inserted && selections === value.selections
        ? value
        : { pending, inserted, selections };
    },
    provide: (field) =>
      EditorView.decorations.from(field, (value) =>
        Decoration.set(
          value.pending.map((p) => Decoration.widget({ widget: new UploadingWidget(p.id), side: 1 }).range(p.pos)),
          true,
        ),
      ),
  });

  // ---- selection, resize and keyboard ----

  const refAt = (state: CMState.EditorState, from: number): NoteImageRef | undefined =>
    state.field(imageField).refs.find((ref) => ref.from === from);

  const selectedRef = (state: CMState.EditorState): NoteImageRef | undefined => {
    const sel = state.selection.main;
    if (sel.empty) return undefined;
    return state.field(imageField).refs.find((ref) => ref.from === sel.from && ref.to === sel.to);
  };

  const widgetFor = (view: CMView.EditorView, ref: NoteImageRef): HTMLElement | null => {
    for (const el of Array.from(view.contentDOM.querySelectorAll<HTMLElement>(".todo-notes-image[data-path]"))) {
      if (view.posAtDOM(el) === ref.from) return el;
    }
    return null;
  };

  const displayedWidth = (view: CMView.EditorView, ref: NoteImageRef): number => {
    const img = mediaOf(widgetFor(view, ref));
    const measured = img ? Math.round(img.getBoundingClientRect().width) : 0;
    return ref.width ?? (measured > 0 ? measured : NOTE_IMAGE_DEFAULT_MAX_WIDTH);
  };

  // widthCeiling: the editor's content width, and the image's own width (images are not enlarged).
  // Widths are rendered widths, so the image's own width includes its border.
  const widthCeiling = (view: CMView.EditorView, wrapper: HTMLElement | null): number => {
    const style = getComputedStyle(view.contentDOM);
    const content = view.contentDOM.clientWidth - parseFloat(style.paddingLeft || "0") - parseFloat(style.paddingRight || "0");
    const img = wrapper?.querySelector("img");
    const border = img ? (img.offsetWidth - img.clientWidth) || 0 : 0;
    const natural = Number(wrapper?.dataset.naturalWidth || 0);
    let ceiling = content > 0 ? content : Infinity;
    if (natural > 0) ceiling = Math.min(ceiling, Math.max(natural + border, NOTE_IMAGE_MIN_WIDTH));
    return Number.isFinite(ceiling) ? ceiling : NOTE_IMAGE_DEFAULT_MAX_WIDTH;
  };

  const selectionStatus = (view: CMView.EditorView, ref: NoteImageRef): string =>
    text(
      "todo.images.selectedStatus",
      "Image selected: {alt}. {width} px wide. Press + or - to resize, 0 to reset, Delete to remove, Escape to deselect.",
      { alt: ref.alt, width: displayedWidth(view, ref) },
    );

  const selectImageAt = (view: CMView.EditorView, wrapper: HTMLElement): void => {
    const ref = refAt(view.state, view.posAtDOM(wrapper));
    if (!ref) return;
    view.dispatch({ selection: EditorSelection.single(ref.from, ref.to), userEvent: "select.pointer" });
    view.focus();
  };

  // setWidth rewrites only the alt text's width suffix and keeps the image selected.
  const setWidth = (view: CMView.EditorView, ref: NoteImageRef, width: number | null): void => {
    const alt = formatImageAlt(ref.alt, width, ref.drawingId);
    const delta = alt.length - (ref.altTo - ref.altFrom);
    if (delta === 0 && view.state.sliceDoc(ref.altFrom, ref.altTo) === alt) return;
    view.dispatch({
      changes: { from: ref.altFrom, to: ref.altTo, insert: alt },
      selection: EditorSelection.single(ref.from, ref.to + delta),
      userEvent: "input.resize",
    });
    announce(text("todo.images.resizedStatus", "Image resized to {width} px.", { width: width ?? displayedWidth(view, { ...ref, width: null }) }));
  };

  const startResize = (view: CMView.EditorView, wrapper: HTMLElement, event: PointerEvent): void => {
    if (view.state.readOnly || event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    const ref = refAt(view.state, view.posAtDOM(wrapper));
    const img = mediaOf(wrapper);
    if (!ref || !img) return;
    if (selectedRef(view.state)?.from !== ref.from) view.dispatch({ selection: EditorSelection.single(ref.from, ref.to) });
    const handle = event.currentTarget as HTMLElement;
    handle.setPointerCapture?.(event.pointerId);
    const startX = event.clientX;
    const startY = event.clientY;
    const startBox = img.getBoundingClientRect();
    const startWidth = startBox.width || displayedWidth(view, ref);
    const startHeight = startBox.height;
    const ceiling = widthCeiling(view, wrapper);
    // Growing moves the handle's corner away from the opposite top corner: right and down, or
    // left and down in right-to-left text.
    const direction = getComputedStyle(view.contentDOM).direction !== "rtl" ? 1 : -1;
    // The pointer's movement projected onto that diagonal gives one scale factor for both sides,
    // so vertical, horizontal and diagonal drags all resize, always proportionally.
    const diagonal2 = startWidth * startWidth + startHeight * startHeight;
    const scaleFor = (e: PointerEvent) =>
      diagonal2 > 0 ? 1 + (direction * (e.clientX - startX) * startWidth + (e.clientY - startY) * startHeight) / diagonal2 : 1;
    const previousWidth = img.style.width;
    const previousSized = wrapper.classList.contains("todo-notes-image--sized");
    let width = Math.round(startWidth);
    let moved = false;
    wrapper.classList.add("is-resizing");

    const onMove = (e: PointerEvent) => {
      if (e.pointerId !== event.pointerId) return;
      moved = moved || Math.hypot(e.clientX - startX, e.clientY - startY) > 2;
      width = clampImageWidth(startWidth * scaleFor(e), ceiling);
      wrapper.classList.add("todo-notes-image--sized");
      img.style.width = `${width}px`;
    };
    const finish = (commit: boolean) => (e: PointerEvent) => {
      if (e.pointerId !== event.pointerId) return;
      handle.removeEventListener("pointermove", onMove);
      handle.removeEventListener("pointerup", onUp);
      handle.removeEventListener("pointercancel", onCancel);
      wrapper.classList.remove("is-resizing");
      const current = refAt(view.state, ref.from);
      if (commit && moved && current) {
        setWidth(view, current, width);
      } else {
        img.style.width = previousWidth;
        wrapper.classList.toggle("todo-notes-image--sized", previousSized);
      }
      view.focus();
    };
    const onUp = finish(true);
    const onCancel = finish(false);
    handle.addEventListener("pointermove", onMove);
    handle.addEventListener("pointerup", onUp);
    handle.addEventListener("pointercancel", onCancel);
  };

  const resizeBy = (factor: number) => (view: CMView.EditorView): boolean => {
    const ref = selectedRef(view.state);
    if (!ref || view.state.readOnly) return false;
    const current = displayedWidth(view, ref);
    const step = Math.max(KEYBOARD_RESIZE_MIN_STEP, Math.abs(current * factor - current));
    setWidth(view, ref, clampImageWidth(current + Math.sign(factor - 1) * step, widthCeiling(view, widgetFor(view, ref))));
    return true;
  };

  const imageKeymap: CMView.KeyBinding[] = [
    { key: "+", run: resizeBy(KEYBOARD_RESIZE_FACTOR) },
    { key: "=", run: resizeBy(KEYBOARD_RESIZE_FACTOR) },
    { key: "-", run: resizeBy(1 / KEYBOARD_RESIZE_FACTOR) },
    {
      // Back to the default size. Handled (as a no-op) for an unsized image too, so the key
      // never replaces a selected image with "0".
      key: "0",
      run: (view) => {
        const ref = selectedRef(view.state);
        if (!ref || view.state.readOnly) return false;
        if (ref.width != null) setWidth(view, ref, null);
        return true;
      },
    },
    {
      key: "Escape",
      run: (view) => {
        const ref = selectedRef(view.state);
        if (!ref) return false;
        view.dispatch({ selection: EditorSelection.cursor(ref.to), userEvent: "select" });
        return true;
      },
    },
    ...(["Backspace", "Delete"] as const).map((key) => ({
      key,
      run: (view: CMView.EditorView) => {
        const ref = selectedRef(view.state);
        if (!ref || view.state.readOnly) return false;
        view.dispatch({ changes: { from: ref.from, to: ref.to }, selection: EditorSelection.cursor(ref.from), userEvent: "delete.image" });
        announce(text("todo.images.removedStatus", "Image removed. Undo restores it."));
        return true;
      },
    })),
  ];

  // Marks the widget whose exact range is selected and announces it once.
  let shownSelection = "";
  const syncSelection = (view: CMView.EditorView) => {
    const ref = selectedRef(view.state);
    if (view.state.field(imageField).refs.length > 0) {
      for (const el of Array.from(view.contentDOM.querySelectorAll<HTMLElement>(".todo-notes-image[data-path]"))) {
        el.classList.toggle("is-selected", !!ref && view.posAtDOM(el) === ref.from);
      }
    }
    view.dom.classList.toggle("has-selected-image", !!ref);
    const key = ref ? `${ref.from}:${ref.to}` : "";
    if (key !== shownSelection) {
      shownSelection = key;
      if (ref) announce(selectionStatus(view, ref));
    }
  };

  // ---- paste and drop go to the image uploader; other files are never inserted as text ----

  const hasFiles = (dt: DataTransfer | null) => !!dt && Array.from(dt.types ?? []).includes("Files");

  const rememberSelectionDrawings = (view: CMView.EditorView) => {
    if (!drawingHost) return;
    const ids = new Set<string>();
    for (const range of view.state.selection.ranges) {
      if (range.empty) continue;
      const slice = view.state.sliceDoc(range.from, range.to);
      for (const m of slice.matchAll(SELECTED_DRAWING_ID_RE)) ids.add(m[1]);
    }
    if (ids.size > 0) drawingHost.rememberCopied(Array.from(ids));
  };

  const domHandlers = EditorView.domEventHandlers({
    copy(_event, view) {
      rememberSelectionDrawings(view);
      return false;
    },
    cut(_event, view) {
      rememberSelectionDrawings(view);
      return false;
    },
    paste(event, view) {
      if (!uploadHandlers || view.state.readOnly) return false;
      return uploadHandlers.handlePaste(event);
    },
    dragover(event, view) {
      if (!hasFiles(event.dataTransfer)) return false;
      event.preventDefault();
      if (uploadHandlers && !view.state.readOnly) uploadHandlers.handleDragOver(event);
      return true;
    },
    dragleave() {
      uploadHandlers?.handleDragLeave();
      return false;
    },
    drop(event, view) {
      if (!hasFiles(event.dataTransfer)) return false;
      event.preventDefault();
      if (!uploadHandlers || view.state.readOnly) {
        uploadHandlers?.handleDragLeave();
        return true;
      }
      const pos = view.posAtCoords({ x: event.clientX, y: event.clientY });
      if (pos != null) view.dispatch({ selection: EditorSelection.cursor(pos) });
      uploadHandlers.handleDrop(event);
      return true;
    },
  });

  const rewritePastedDrawings = (pasted: string): { text: string; stripped: boolean } => {
    const host = drawingHost;
    if (!host || !pasted.includes("drw_")) return { text: pasted, stripped: false };
    const slug = host.slug();
    const forks = new Map<string, string | null>();
    let stripped = false;
    const out = pasted.replace(PASTED_IMAGE_RE, (whole: string, altRaw: string, dest: string) => {
      const parsed = parseImageAlt(altRaw);
      const standalone = parseDrawingPath(dest);
      const isAsset = CANONICAL_ASSET_PATH_RE.test(dest);
      const id = standalone?.drawingId ?? parsed.drawingId;
      if (!id || (!standalone && !isAsset)) return whole;
      if (host.isKnown(id)) return whole;
      if (!forks.has(id)) forks.set(id, host.adoptPasted(id));
      const fresh = forks.get(id) ?? null;
      if (fresh && (!standalone || slug)) {
        return standalone
          ? `![${formatImageAlt(parsed.alt, parsed.width, fresh)}](${drawingPath(slug as string, fresh)})`
          : `![${formatImageAlt(parsed.alt, parsed.width, fresh)}](${dest})`;
      }
      stripped = true;
      return standalone ? parsed.alt : `![${formatImageAlt(parsed.alt, parsed.width, null)}](${dest})`;
    });
    return { text: out, stripped };
  };

  const pasteDrawingFilter = EditorState.transactionFilter.of((tr) => {
    if (!drawingHost || !tr.docChanged || !tr.isUserEvent("input.paste")) return tr;
    let changed = false;
    let stripped = false;
    const specs: { from: number; to: number; insert: string }[] = [];
    tr.changes.iterChanges((fromA, toA, _fromB, _toB, inserted) => {
      const original = inserted.toString();
      const next = rewritePastedDrawings(original);
      if (next.text !== original) changed = true;
      if (next.stripped) stripped = true;
      specs.push({ from: fromA, to: toA, insert: next.text });
    });
    if (!changed) return tr;
    if (stripped) {
      const message = text("drawing.pasteStripped", "Pasted annotations from another story could not be copied and were removed.");
      queueMicrotask(() => drawingHost?.notify(message));
    }
    const changes = tr.startState.changes(specs);
    return {
      changes,
      selection: EditorSelection.cursor(changes.mapPos(tr.startState.selection.main.head, 1)),
      userEvent: "input.paste",
      scrollIntoView: true,
    };
  });

  // maxLength is Unicode code points (Go rune count), not UTF-16 / CM positions.
  const maxLengthFilter = EditorState.transactionFilter.of((tr) => {
    if (!tr.docChanged || tr.newDoc.length <= opts.maxLength) return tr;
    const nextPoints = codePointLength(tr.newDoc.toString());
    if (nextPoints <= opts.maxLength) return tr;
    const prevPoints = codePointLength(tr.startState.doc.toString());
    // Reject growth past the ceiling; never silently truncate. Allow shrinks.
    return nextPoints > prevPoints ? [] : tr;
  });

  const contentAttributes: Record<string, string> = { spellcheck: "true", autocapitalize: "sentences", "aria-multiline": "true" };
  if (opts.labelledBy) contentAttributes["aria-labelledby"] = opts.labelledBy;

  // Every edit since the note was loaded, composed: getValue applies them to the original text.
  const editsField = StateField.define<CMState.ChangeSet>({
    create: (state) => state.changes([]),
    update: (value, tr) => (tr.docChanged ? value.compose(tr.changes) : value),
  });

  const extensions = (readOnly: boolean): CMState.Extension[] => [
    editsField,
    CM.history(),
    CM.keymap.of(imageKeymap),
    ...(liveMarkdown ? [CM.keymap.of(liveMarkdown.keymap)] : []),
    CM.keymap.of(CM.notesKeymap as CMView.KeyBinding[]),
    EditorState.allowMultipleSelections.of(true),
    EditorView.lineWrapping,
    EditorView.contentAttributes.of(contentAttributes),
    readOnlyCompartment.of([EditorState.readOnly.of(readOnly), EditorView.editable.of(!readOnly)]),
    imageField,
    ...(liveMarkdown ? [liveMarkdown.extension] : []),
    uploadField,
    pasteDrawingFilter,
    maxLengthFilter,
    domHandlers,
    EditorView.updateListener.of((update) => {
      if (update.selectionSet || update.docChanged || update.viewportChanged || update.focusChanged) syncSelection(update.view);
	  if (update.docChanged || update.geometryChanged || update.viewportChanged) requestLayoutMeasurement();
    }),
  ];

  const refreshDrawings = (id: string | null) => {
    const host = drawingHost;
    if (!host) return;
    for (const wrapper of Array.from(view.contentDOM.querySelectorAll<HTMLElement>("[data-drawing-id]"))) {
      const wid = wrapper.dataset.drawingId ?? "";
      if (id !== null && wid !== id) continue;
      const doc = host.get(wid);
      if (wrapper.dataset.standalone === "1") {
        const svg = wrapper.querySelector<SVGSVGElement>("svg.todo-notes-drawing__svg");
        if (svg) {
          renderDocumentIntoSvg(svg, doc, { width: STANDALONE_DEFAULT_WIDTH, height: STANDALONE_DEFAULT_HEIGHT });
          svg.style.aspectRatio = `${doc?.width ?? STANDALONE_DEFAULT_WIDTH} / ${doc?.height ?? STANDALONE_DEFAULT_HEIGHT}`;
        }
      } else {
        const img = wrapper.querySelector("img");
        if (img) attachImageOverlay(wrapper, img, doc);
      }
    }
    requestLayoutMeasurement();
  };

  let readOnly = false;
  let configuration: NotesEditorConfiguration = { interaction: "edit", presentation: "source", syntax: "contextual" };
  view = new EditorView({ parent: opts.parent, state: EditorState.create({ doc: "", extensions: extensions(false) }) });
  const fontSet = document.fonts;
  fontSet?.addEventListener?.("loadingdone", requestLayoutMeasurement);
  fontSet?.addEventListener?.("loadingerror", requestLayoutMeasurement);
  const renderingChanges = new WeakMap<object, Map<number, boolean>>();
  let fingerprintDocument: unknown = null;
  let fingerprintValue = notesInkContentFingerprint("");
  view.dom.classList.add("todo-notes-visual__editor");
  view.dom.dataset.notesMode = "markdown";
  view.dom.dataset.notesInteraction = configuration.interaction;
  view.dom.dataset.notesPresentation = configuration.presentation;
  view.dom.dataset.notesSyntax = configuration.syntax;

  const effectiveReadOnly = () => readOnly || configuration.interaction === "draw";
  const editorAccessEffect = () =>
    readOnlyCompartment.reconfigure([
      EditorState.readOnly.of(effectiveReadOnly()),
      EditorView.editable.of(!effectiveReadOnly()),
    ]);

  const lfText = () => view.state.doc.toString();

  // ---- the upload target: reservations live in uploadField, finished images become one edit ----

  const uploadTarget: ImageUploadTarget = {
    get element() {
      return view.dom;
    },
    isReadOnly: () => view.state.readOnly,
    begin(id: string, reservation: UploadReservation): boolean {
      // The text is not changed until an image arrives: a selection is replaced only then, so a
      // failed or cancelled upload leaves the note as it was and adds no undo step.
      const sel = view.state.selection.main;
      const uploads = view.state.field(uploadField);
      const selection =
        sel.empty || uploads.selections.some((r) => r.batch === reservation.batch)
          ? undefined
          : { batch: reservation.batch, from: sel.from, to: sel.to, text: view.state.sliceDoc(sel.from, sel.to) };
      // CM positions address the document; character accounting uses code points of the
      // actual replaced slice and the reserved markdown length (also measured in code points).
      const replacedPoints = selection ? codePointLength(selection.text) : 0;
      if (codePointLength(view.state.doc.toString()) - replacedPoints + reservation.length > opts.maxLength) return false;
      view.dispatch({
        effects: addPending.of({
          pending: { id, batch: reservation.batch, index: reservation.index, pos: sel.from },
          selection,
        }),
      });
      return true;
    },
    finish(id: string, markdown: string | null): boolean {
      const uploads = view.state.field(uploadField);
      const entry = uploads.pending.find((p) => p.id === id);
      // Gone with a reloaded note: nothing to insert.
      if (!entry) return true;
      if (markdown === null) {
        view.dispatch({ effects: removePending.of({ id }) });
		opts.onPendingUploadChange?.();
        return true;
      }
	  // Draw is a hard interaction boundary. Keep a successfully uploaded resource reserved and
	  // insert its Markdown only after returning to edit; this prevents both Draw-time mutation
	  // and a silently orphaned upload.
	  if (view.state.readOnly) {
		view.dispatch({ effects: completePending.of({ id, markdown }) });
		opts.onPendingUploadChange?.();
		return true;
	  }
      const doc = view.state.doc;
      // Keep a batch in paste order: insert after the last earlier sibling already inserted.
      let pos = entry.pos;
      for (const r of uploads.inserted) {
        if (r.batch === entry.batch && r.index < entry.index && r.to > pos) pos = r.to;
      }
      // The batch's first image replaces the text selected at paste time, unless that text was
      // edited or removed meanwhile: then the image is only inserted and the user's edit stays.
      let to = pos;
      const selection = uploads.selections.find((r) => r.batch === entry.batch);
      if (selection && selection.to > selection.from && doc.sliceString(selection.from, selection.to) === selection.text) {
        pos = selection.from;
        to = selection.to;
      }
      // The image goes on its own line: break before it unless at a line start, and after it
      // unless a line break already follows.
      const before = pos > 0 ? doc.sliceString(pos - 1, pos) : "\n";
      const after = doc.sliceString(to, to + 1);
      const insert = `${before === "\n" ? "" : "\n"}${markdown}${after === "\n" ? "" : "\n"}`;
      const replacedPoints = codePointLength(doc.sliceString(pos, to));
      const nextLen = codePointLength(doc.toString()) - replacedPoints + codePointLength(insert);
      if (nextLen > opts.maxLength) {
        view.dispatch({ effects: removePending.of({ id }) });
		opts.onPendingUploadChange?.();
        return false;
      }
      const sel = view.state.selection.main;
      const end = pos + insert.length;
      // The caret moves past the image when it was where the image goes, or on the replaced text.
      const caretThere = sel.from === pos && sel.to === to;
      view.dispatch({
        changes: { from: pos, to, insert },
        selection: caretThere ? EditorSelection.cursor(end) : undefined,
        effects: removePending.of({ id, inserted: { batch: entry.batch, index: entry.index, from: pos, to: end } }),
        userEvent: "input.image",
        // Its own undo step, never merged with typing just before or after it.
        annotations: CM.isolateHistory?.of("full"),
      });
	  opts.onPendingUploadChange?.();
      return true;
    },
    setDropTarget(active: boolean) {
      view.dom.classList.toggle("todo-notes-visual__editor--drop-target", active);
    },
  };

  const load = (value: string) => {
    original = value;
    originalLF = value.replace(LINE_BREAK_RE, "\n");
    shownSelection = "";
    configuration = { interaction: "edit", presentation: "source", syntax: "contextual" };
    view.setState(EditorState.create({ doc: originalLF, extensions: extensions(readOnly) }));
    view.dom.dataset.notesMode = "markdown";
    view.dom.dataset.notesInteraction = configuration.interaction;
    view.dom.dataset.notesPresentation = configuration.presentation;
    view.dom.dataset.notesSyntax = configuration.syntax;
    view.dom.classList.remove("todo-notes-visual__editor--source-layout");
    view.dom.classList.toggle("is-readonly", readOnly);
    requestLayoutMeasurement();
  };

  return {
    get dom() {
      return view.dom;
    },
    getValue() {
      const current = lfText();
      if (current === originalLF) return original;
      return applyEditsPreservingLineBreaks(original, view.state.field(editsField));
    },
    setValue(value: string) {
      load(value);
    },
    configure(next: NotesEditorConfiguration) {
      const resolved: NotesEditorConfiguration = liveMarkdown || next.presentation === "source"
        ? next
        : { ...next, presentation: "source" };
      if (
        resolved.interaction === configuration.interaction &&
        resolved.presentation === configuration.presentation &&
        resolved.syntax === configuration.syntax
      ) return false;
      const top = view.scrollDOM.scrollTop;
      const left = view.scrollDOM.scrollLeft;
      configuration = resolved;
      requestLayoutMeasurement();
      view.dispatch({
        effects: [editorAccessEffect(), ...(liveMarkdown ? [liveMarkdown.configure(view, configuration)] : [])],
      });
      view.dom.dataset.notesMode = configuration.interaction === "draw"
        ? "draw"
        : configuration.presentation === "formatted" ? "live" : "markdown";
      view.dom.dataset.notesInteraction = configuration.interaction;
      view.dom.dataset.notesPresentation = configuration.presentation;
      view.dom.dataset.notesSyntax = configuration.syntax;
	  view.dom.dataset.stableSyntax = String(configuration.syntax === "stable");
      view.dom.classList.toggle("is-readonly", effectiveReadOnly());
      view.dom.classList.toggle("todo-notes-visual__editor--source-layout", configuration.presentation === "source");
	  if (configuration.interaction === "edit") {
		const completed = view.state.field(uploadField).pending.filter((entry) => entry.completedMarkdown);
		for (const entry of completed) {
		  if (!uploadTarget.finish(entry.id, entry.completedMarkdown as string)) {
			announce(text("todo.images.notesFull", "The notes are too long to add another image."));
		  }
		}
	  }
      // Decorations may change line geometry, but a mode change must not unexpectedly jump the
      // user to another part of a long note.
      view.scrollDOM.scrollTop = top;
      view.scrollDOM.scrollLeft = left;
      const configuredDocument = view.state.doc;
      const configuredPresentation = configuration;
      view.requestMeasure({
        read: () => ({ top, left }),
        write: (scroll) => {
          if (layoutDestroyed || view.state.doc !== configuredDocument || configuration !== configuredPresentation) return;
          view.scrollDOM.scrollTop = scroll.top;
          view.scrollDOM.scrollLeft = scroll.left;
        },
      });
      requestLayoutMeasurement();
      return true;
    },
	layoutContext(kind: NotesInkLayoutKind) {
	  const uploads = view.state.field(uploadField);
	  if (fingerprintDocument !== view.state.doc) {
		fingerprintDocument = view.state.doc;
		fingerprintValue = notesInkContentFingerprint(view.state.doc.toString());
	  }
	  const doc = view.state.doc;
	  type Stability = {
		style: Record<"fontFamily" | "fontSize" | "fontWeight" | "fontStyle" | "lineHeight" | "letterSpacing" | "direction" | "whiteSpace", string>;
		width: number;
		viewportScale: number;
		refs: NoteImageRef[];
		media: (readonly [string, string | undefined])[];
		diagrams: readonly string[] | null;
		stable: boolean;
		legacyStable: boolean;
	  };
	  let stability: Stability | null = null;
	  const measureStability = (): Stability => {
		if (stability) return stability;
		const { fontFamily, fontSize, fontWeight, fontStyle, lineHeight, letterSpacing, direction, whiteSpace } = getComputedStyle(view.contentDOM);
		const style = { fontFamily, fontSize, fontWeight, fontStyle, lineHeight, letterSpacing, direction, whiteSpace };
		const width = Math.ceil(view.scrollDOM.clientWidth);
		const viewportScale = window.visualViewport?.scale ?? 1;
		const refs = view.state.field(imageField).refs;
		if (refs.length > 0) {
		  const viewportKey = JSON.stringify([width, ...Object.values(style), window.devicePixelRatio || 1, viewportScale]);
		  if (mediaViewportKey !== viewportKey) {
			measuredMedia.clear();
			mediaViewportKey = viewportKey;
		  }
		  for (const wrapper of Array.from(view.contentDOM.querySelectorAll<HTMLElement>(".todo-notes-image[data-layout-key]"))) {
			const key = wrapper.dataset.layoutKey;
			if (!key) continue;
			const dimensions = `${wrapper.offsetWidth}x${wrapper.offsetHeight}`;
			if (wrapper.classList.contains("todo-notes-image--unavailable")) {
			  measuredMedia.set(key, `error:${dimensions}`);
			  continue;
			}
			if (wrapper.dataset.standalone === "1") {
			  const svg = wrapper.querySelector<SVGSVGElement>("svg");
			  measuredMedia.set(key, `drawing:${dimensions}:${svg?.getAttribute("viewBox") ?? ""}`);
			  continue;
			}
			const img = wrapper.querySelector<HTMLImageElement>("img");
			if (img && !wrapper.classList.contains("todo-notes-image--loading")) {
			  measuredMedia.set(key, `loaded:${dimensions}:${img.naturalWidth}x${img.naturalHeight}`);
			}
		  }
		}
		const media = refs.map((ref) => {
		  const key = imageLayoutKey(ref);
		  return [key, measuredMedia.get(key)] as const;
		});
		const legacyStable = uploads.pending.length === 0 && (refs.length === 0 || !view.contentDOM.querySelector(".todo-notes-image--loading, .todo-notes-image--uploading"));
		const fonts = (document as Document & { fonts?: FontFaceSet }).fonts;
		const diagrams = kind === "live-markdown" ? liveMarkdown?.diagramGeometry(view) ?? (liveMarkdown ? null : []) : [];
		const stable = legacyStable && diagrams !== null && measuredDocument === doc && measuredGeneration === layoutGeneration &&
		  (!fonts || fonts.status === "loaded") && media.every(([, value]) => value !== undefined);
		stability = { style, width, viewportScale, refs, media, diagrams, stable, legacyStable };
		return stability;
	  };
	  let lineBlocks: { top: number; height: number }[] | null = null;
	  const measureLineBlocks = () => {
		if (lineBlocks) return lineBlocks;
		lineBlocks = [];
		let from = 0;
		for (const lines = doc.iterLines(); !lines.next().done;) {
		  const { top, height } = view.lineBlockAt(from);
		  lineBlocks.push({ top, height });
		  from += lines.value.length + 1;
		}
		return lineBlocks;
	  };
	  let geometryParts: string | null = null;
	  const measureGeometryParts = (): string => {
		if (geometryParts !== null) return geometryParts;
		const { style, width, viewportScale } = measureStability();
		const quantize = (value: number) => Math.round(value * 4) / 4;
		geometryParts = [
		  kind,
		  width,
		  quantize(view.contentHeight),
		  style.fontFamily,
		  style.fontSize,
		  style.fontWeight,
		  style.fontStyle,
		  style.lineHeight,
		  style.letterSpacing,
		  style.direction,
		  style.whiteSpace,
		  window.devicePixelRatio || 1,
		  viewportScale,
		  measureLineBlocks().map(({ top, height }) => `${quantize(top)},${quantize(height)}`).join("|"),
		].join(";");
		return geometryParts;
	  };
	  const measuredFingerprint = (version: string, mediaIdentity: (measured: Stability) => string): string => {
		const measured = measureStability();
		if (!measured.stable) return UNSTABLE_GEOMETRY_FINGERPRINT;
		return notesInkContentFingerprint(`${version};${measureGeometryParts()};${mediaIdentity(measured)}`);
	  };
	  let geometryFingerprint: string | null = null;
	  let revision2GeometryFingerprint: string | null = null;
	  let revision3GeometryFingerprint: string | null = null;
	  let revision4GeometryFingerprint: string | null = null;
	  let legacyGeometryFingerprint: string | null = null;
      let characterLines: NotesInkCharacterLine[] | undefined;
	  return {
		kind,
		revision: NOTES_INK_LAYOUT_REVISION,
		contentFingerprint: fingerprintValue,
		lineCount: doc.lines,
		get geometryFingerprint() {
		  return geometryFingerprint ??= measuredFingerprint("notes-ink-layout-v5", ({ refs, media, diagrams }) =>
			JSON.stringify([refs.map((ref, index) => [ref.kind, ref.width ?? "auto", media[index][1]]), diagrams]));
		},
		get revision4GeometryFingerprint() {
		  return revision4GeometryFingerprint ??= measuredFingerprint("notes-ink-layout-v4", ({ refs, media }) =>
			JSON.stringify(refs.map((ref, index) => [ref.kind, ref.width ?? "auto", media[index][1]])));
		},
		get revision3GeometryFingerprint() {
		  return revision3GeometryFingerprint ??= measuredFingerprint("notes-ink-layout-v3", ({ refs, media }) =>
			JSON.stringify(refs.map((ref, index) => [ref.kind, ref.width ?? "auto", media[index][1]])));
		},
		renderingChangedSince(revision: number) {
		  if (kind !== "live-markdown" || revision >= NOTES_INK_LAYOUT_REVISION) return false;
		  let byRevision = renderingChanges.get(doc);
		  if (!byRevision) renderingChanges.set(doc, byRevision = new Map());
		  let changed = byRevision.get(revision);
		  if (changed === undefined) byRevision.set(revision, changed = liveRenderingChangedSince(CM, revision, doc.toString(), !!opts.mermaidEnabled));
		  return changed;
		},
		get revision2GeometryFingerprint() {
		  return revision2GeometryFingerprint ??= measuredFingerprint("notes-ink-layout-v2", ({ media }) =>
			media.map(([key, value]) => `${key}=${value}`).join("|"));
		},
		get legacyGeometryFingerprint() {
		  if (legacyGeometryFingerprint !== null) return legacyGeometryFingerprint;
		  const { style, width } = measureStability();
		  legacyGeometryFingerprint = notesInkContentFingerprint([
			width,
			doc.lines,
			style.fontFamily,
			style.fontSize,
			style.fontWeight,
			style.lineHeight,
			style.letterSpacing,
			style.direction,
		  ].join(";"));
		  return legacyGeometryFingerprint;
		},
		appendSnapshot(includeCharacters = false) {
          if (!measureStability().stable || configuration.syntax !== "stable" ||
            view.viewport.from !== 0 || view.viewport.to !== view.state.doc.length ||
            view.state.field(imageField).refs.length !== 0) return null;
          const body = view.state.doc.toString();
          if (!isNotesInkAppendProse(body)) return null;
          const style = getComputedStyle(view.contentDOM);
          const origin = view.documentTop - view.scrollDOM.getBoundingClientRect().top + view.scrollDOM.scrollTop;
          const left = view.contentDOM.getBoundingClientRect().left - view.scrollDOM.getBoundingClientRect().left + view.scrollDOM.scrollLeft;
          const styleKey = JSON.stringify([
            kind, configuration.presentation, view.scrollDOM.clientWidth, origin, left, view.contentDOM.clientWidth,
            style.fontFamily, style.fontSize, style.fontWeight, style.fontStyle, style.lineHeight,
            style.letterSpacing, style.direction, style.whiteSpace, style.textAlign, style.wordSpacing,
            style.paddingLeft, style.paddingRight, window.devicePixelRatio || 1, window.visualViewport?.scale ?? 1,
          ]);
          if (!Number.isFinite(origin) || !Number.isFinite(left)) return null;
          const blocks = measureLineBlocks().map(({ top, height }) => ({ top: origin + top, height }));
          if (!includeCharacters || body.length > MAX_NOTES_INK_CHARACTER_PROOF_LENGTH ||
            style.direction !== "ltr" || (style.textAlign !== "start" && style.textAlign !== "left")) return { body, styleKey, blocks };
          if (!characterLines) {
            characterLines = [];
            const surface = view.scrollDOM.getBoundingClientRect();
            const xOrigin = surface.left - view.scrollDOM.scrollLeft;
            const yOrigin = surface.top - view.scrollDOM.scrollTop;
            for (let number = 1; number <= doc.lines; number += 1) {
              const line = doc.line(number);
              if (!line.length) continue;
              const carets: number[] = [];
              let top = 0;
              let bottom = 0;
              for (let pos = line.from; pos <= line.to; pos += 1) {
                const rect = view.coordsAtPos(pos, pos === line.to ? -1 : 1);
                if (!rect || !(rect.bottom > rect.top) || ![rect.left, rect.top, rect.bottom].every(Number.isFinite)) break;
                if (pos === line.from) {
                  top = rect.top - yOrigin;
                  bottom = rect.bottom - yOrigin;
                }
                if (Math.abs(rect.top - yOrigin - top) > 0.125 || Math.abs(rect.bottom - yOrigin - bottom) > 0.125) break;
                const x = rect.left - xOrigin;
                if (carets.length && x <= carets[carets.length - 1]) break;
                carets.push(x);
              }
              if (carets.length === line.length + 1) characterLines.push({ from: line.from, top, bottom, carets });
            }
          }
          return { body, styleKey, blocks, characters: characterLines };
        },
        get stable() { return measureStability().stable; },
		get legacyStable() { return measureStability().legacyStable; },
	  };
	},
    setReadOnly(next: boolean) {
      readOnly = next;
      view.dispatch({
        effects: editorAccessEffect(),
      });
      view.dom.classList.toggle("is-readonly", effectiveReadOnly());
    },
    focus() {
      view.focus();
    },
    insertText(text: string) {
      if (view.state.readOnly || text.length === 0) return false;
      const doc = view.state.doc;
      const sel = view.state.selection.main;
      const replacedPoints = codePointLength(doc.sliceString(sel.from, sel.to));
      if (codePointLength(doc.toString()) - replacedPoints + codePointLength(text) > opts.maxLength) return false;
      view.dispatch({
        changes: { from: sel.from, to: sel.to, insert: text },
        selection: EditorSelection.cursor(sel.from + text.length),
        userEvent: "input.attachment",
      });
      view.focus();
      return true;
    },
    clear() {
      load("");
      pool.releaseAll();
    },
    destroy() {
      layoutDestroyed = true;
      measuredDocument = null;
      fontSet?.removeEventListener?.("loadingdone", requestLayoutMeasurement);
      fontSet?.removeEventListener?.("loadingerror", requestLayoutMeasurement);
      pool.releaseAll();
      drawingUnsubscribe?.();
      drawingUnsubscribe = null;
      view.destroy();
    },
    uploadTarget,
    get scroller() {
      return view.scrollDOM;
    },
    get content() {
      return view.contentDOM;
    },
    setUploadHandlers(handlers: ImageUploadHandlers | null) {
      uploadHandlers = handlers;
    },
    setDrawingHost(host: NotesDrawingHost | null) {
      drawingUnsubscribe?.();
      drawingUnsubscribe = null;
      drawingHost = host;
      if (host) drawingUnsubscribe = host.subscribe(refreshDrawings);
    },
    drawingIds() {
      return referencedDrawingIds(view.state.field(imageField).refs);
    },
    stripDrawingRefs(shouldStrip: (id: string) => boolean) {
      const refs = view.state.field(imageField).refs.filter((r) => r.drawingId && shouldStrip(r.drawingId));
      if (refs.length === 0) return 0;
      const changes = refs.map((r) =>
        r.kind === "drawing"
          ? { from: r.from, to: r.to, insert: r.alt }
          : { from: r.altFrom, to: r.altTo, insert: formatImageAlt(r.alt, r.width, null) },
      );
      view.dispatch({ changes, userEvent: "input.drawing" });
      return refs.length;
    },
    insertStandaloneDrawing(drawingId: string, alt: string) {
      const slug = drawingHost?.slug();
      if (!slug || view.state.readOnly) return false;
      const markdown = `![${formatImageAlt(alt, null, drawingId)}](${drawingPath(slug, drawingId)})`;
      const doc = view.state.doc;
      const sel = view.state.selection.main;
      const before = sel.from > 0 ? doc.sliceString(sel.from - 1, sel.from) : "\n";
      const after = doc.sliceString(sel.to, sel.to + 1);
      const insert = `${before === "\n" ? "" : "\n"}${markdown}${after === "\n" ? "" : "\n"}`;
      const replacedPoints = codePointLength(doc.sliceString(sel.from, sel.to));
      if (codePointLength(doc.toString()) - replacedPoints + codePointLength(insert) > opts.maxLength) return false;
      view.dispatch({
        changes: { from: sel.from, to: sel.to, insert },
        selection: EditorSelection.cursor(sel.from + insert.length),
        userEvent: "input.drawing",
        annotations: CM.isolateHistory?.of("full"),
      });
      return true;
    },
	hasPendingUploads() {
	  return view.state.field(uploadField).pending.length > 0;
	},
  };
}
