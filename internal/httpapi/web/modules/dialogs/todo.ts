import {
  addTagBtn,
  archiveTodoBtn,
  closeTodoBtn,
  deleteTodoBtn,
  restoreTodoBtn,
  shareTodoBtn,
  todoBody,
  todoBodyDrawTab,
  todoBodyLiveTab,
  todoBodyPreview,
  todoBodyPreviewButton,
  todoBodyToggle,
  todoBodyWriteTab,
  todoDialog,
  todoDialogTitle,
  todoEstimationField,
  todoEstimationPoints,
  todoPriority,
  todoDueAt,
  todoStatus,
  todoTags,
  todoTitle,
} from '../dom/elements.js';
import { apiFetch } from '../api.js';
import { loadCustomFieldDefs, readCustomFieldInputs, renderCustomFieldInputs } from './todo-custom-fields.js';
import { isoToLocalInputValue, resolveDueAtForOverdueCheck, setTodoOverdueIndicatorVisibility } from './todo-due.js';
import { DIALOG_CLOSE_REQUEST_EVENT, type DialogCloseRequestDetail } from '../core/modal-outside-click.js';
import { releaseMarkdownPreviewResources, renderMarkdownPreviewInto } from '../markdown-preview.js';
import { createTodoImageUploader, type ImageUploadContext, type TodoImageUploader } from './todo-image-upload.js';
import { createNotesEditor, notesEditorAvailable, notesLiveMarkdownAvailable, type NotesDrawingHost, type NotesEditor } from './todo-notes-editor.js';
import { DrawingSession, clipboardDrawing, rememberClipboardDrawing } from '../drawing/drawing-session.js';
import { isStoryDrawingEnabled as getDrawingEnabled } from '../drawing/drawing-flags.js';
import { mountNotesInk, type NotesInkController } from '../drawing/notes-ink.js';
import { newDrawingId, type DrawingDocument } from '../drawing/drawing-types.js';
import type { NotesInkDocument, NotesInkLayoutKind, NotesInkSaveValue } from '../drawing/notes-ink-document.js';
import { THEME_CHANGE_EVENT } from '../theme.js';
import { getAttachmentsEnabled, getBoard, getBoardMembers, getInlineImagesEnabled, getMarkdownNotesEnabled, getMermaidNotesEnabled, getSlug, getTagColors, getUser } from '../state/selectors.js';
import { setAvailableTags, setAvailableTagsMap, setEditingTodo, setTagColors } from '../state/mutations.js';
import { escapeHTML, isAnonymousBoard, showConfirmDialog, showToast } from '../utils.js';
import { applyFieldTooltips, TODO_DIALOG_TOOLTIPS } from '../field-tooltips.js';
import { apiErrorMessage, formatDate as formatLocalizedDate, hasI18nKey, I18N_LOCALE_CHANGED, t } from '../i18n/index.js';
import { boardSprintsEnabled, normalizeSprints } from '../sprints.js';
import { codePointLength, getCodePointLimitHandle, truncateCodePoints } from '../unicode-limits.js';
import { tagIdentityKey } from '../tag-names.js';
import {
  bindShareTodoButton,
  bindTodoDialogLinkLifecycle,
  initializeTodoDialogLinks,
  resetTodoDialogLinks,
} from './todo-links.js';
import { initializeTodoExternalLinks, initializeTodoExternalLinksForCreate, resetTodoExternalLinks, bindTodoExternalLinksLifecycle, pendingTodoExternalLinksSignature, commitPendingTodoExternalLinks } from './todo-external-links.js';
import {
  computeTodoDialogPermissions,
  setTodoFormPermissions,
} from './todo-permissions.js';
import {
  configureTodoCreatorSelector,
  getPendingTodoCreatorId,
  refreshTodoCreatorSelectorLocale,
  resetTodoCreatorSelector,
} from './todo-creator-selector.js';
import {
  getTagsFromChips,
  renderTagsChips,
  resetTodoTagAutocompleteBindings,
  setupTagAutocomplete,
} from './todo-tags.js';
import {
  defaultTodoTagSuggestions,
  loadAllProjectTagSuggestions,
  mergeTodoTagSuggestions,
} from './todo-tag-suggestions.js';
import type { Todo } from '../types.js';
import { configureTodoAttachments, refreshTodoAttachmentsLocale, resetTodoAttachments, setTodoAttachmentsActive } from './todo-attachments.js';

export {
  getTodoFormPermissions,
  type TodoDialogPermissions,
} from './todo-permissions.js';
export { getPendingTodoCreatorId } from './todo-creator-selector.js';
export {
  getTagsFromChips,
  normalizeTagName,
  removeTag,
  renderTagAutocomplete,
  renderTagsChips,
  setupTagAutocomplete,
} from './todo-tags.js';

type TodoNotesMode = "live" | "draw" | "preview";
type TodoDialogCloseReason = "button" | "cancel" | "outside" | "save" | "delete" | "archive" | "restore";
type TodoDialogSnapshot = {
  title: string;
  body: string;
  tags: string[];
  status: string;
  estimation: string;
  assignee: string;
  creator: string;
  sprint: string;
  priority: string;
  dueAt: string;
  customFields: string;
  drawings: string;
  references: string;
};

let todoNotesMode: TodoNotesMode = "live";
let todoNotesPreviewBound = false;
let todoImageUploader: TodoImageUploader | null = null;
let todoImageContext: ImageUploadContext | null = null;
// Visual notes editor (persistent CodeMirror with optional Live formatting and inline widgets),
// used instead of the textarea when Markdown is enabled and the editor bundle loaded.
let todoNotesEditor: NotesEditor | null = null;
let todoEditorImageUploader: TodoImageUploader | null = null;
let todoNotesVisual = false;
let todoSaveBlockedByPermissions = false;
let todoOverdueStateAbort: AbortController | null = null;
let todoDialogCloseGuardsBound = false;
let todoTooltipsApplied = false;
let todoDialogBaseline: TodoDialogSnapshot | null = null;
let todoDialogClosePromptOpen = false;
let todoCreatorLocaleAbort: AbortController | null = null;
let todoDialogOpenGeneration = 0;
type TodoCreatedCallback = (todo: Todo) => void | Promise<void>;
let todoCreatedCallback: { generation: number; callback: TodoCreatedCallback } | null = null;
let referenceTabBound = false;
let referenceLoader: (() => Promise<void>) | null = null;
let referenceLoaded = false;
const todoDrawingSession = new DrawingSession();
let todoDrawingsEditable = false;
let todoDrawingSlug: string | null = null;
let todoNotesInk: NotesInkController | null = null;
let todoDrawModeAvailable = false;

function todoNotesPresentation(): { kind: NotesInkLayoutKind; liveFormatting: boolean; stableSyntax: boolean } {
  const version = todoNotesInk?.documentVersion() ?? null;
  const storedKind = todoNotesInk?.layoutKind() ?? null;
  const liveFormattingAvailable = getMarkdownNotesEnabled() && notesLiveMarkdownAvailable();
  if (version === 1 || storedKind === "plain-text") {
    return { kind: "plain-text", liveFormatting: false, stableSyntax: true };
  }
  if (storedKind === "live-markdown") {
    return liveFormattingAvailable
      ? { kind: "live-markdown", liveFormatting: true, stableSyntax: true }
      : { kind: "plain-text", liveFormatting: false, stableSyntax: true };
  }
  return liveFormattingAvailable
    ? { kind: "live-markdown", liveFormatting: true, stableSyntax: todoNotesMode === "draw" }
    : { kind: "plain-text", liveFormatting: false, stableSyntax: true };
}

function drawingText(key: string, fallback: string): string {
  return hasI18nKey(key) ? t(key) : fallback;
}

const todoDrawingHost: NotesDrawingHost = {
  canEdit: () => todoDrawingsEditable,
  slug: () => todoDrawingSlug,
  get: (id) => todoDrawingSession.get(id),
  isKnown: (id) => todoDrawingSession.has(id),
  subscribe: (listener) => todoDrawingSession.subscribe(listener),
  adoptPasted: (id) => {
    const doc = clipboardDrawing(id);
    if (!doc) return null;
    const fresh = newDrawingId();
    todoDrawingSession.setDraft(fresh, doc);
    return fresh;
  },
  rememberCopied: (ids) => {
    for (const id of ids) {
      const doc = todoDrawingSession.get(id);
      if (doc) rememberClipboardDrawing(id, doc);
    }
  },
  notify: (message) => showToast(message),
};

function ensureTodoNotesInk(): NotesInkController | null {
  if (todoNotesInk || !todoNotesEditor) return todoNotesInk;
  const host = todoNotesEditorHost();
  const editorBox = host?.parentElement ?? null;
  let toolsHost: HTMLElement | null = null;
  if (editorBox?.parentElement) {
    toolsHost = document.createElement("div");
    toolsHost.className = "notes-ink-tools-host";
    editorBox.parentElement.insertBefore(toolsHost, editorBox);
  }
  todoNotesInk = mountNotesInk({
    scroller: todoNotesEditor.scroller,
    content: todoNotesEditor.content,
    toolsHost,
    onChange: () => {
      syncTodoNotesModeUI();
    },
	getLayoutContext: () => {
	  const presentation = todoNotesPresentation();
	  return todoNotesEditor!.layoutContext(presentation.kind);
	},
	onLayoutStateChange: () => syncTodoNotesModeUI(),
  });
  return todoNotesInk;
}

function configureTodoDrawings(opts: { editable: boolean; slug: string | null; localId: number | null }): void {
  todoDrawingSession.clear();
  const active = getDrawingEnabled() && todoNotesVisual && !!todoNotesEditor;
  todoDrawingsEditable = active && opts.editable && !!opts.slug;
  todoDrawModeAvailable = active && todoDrawingsEditable && opts.localId == null;
  todoDrawingSlug = opts.slug;
  const ink = active ? ensureTodoNotesInk() : todoNotesInk;
  if (ink) {
    ink.setDrawing(false);
    ink.setDocument(null);
    ink.setLocked(false);
    ink.setEditable(todoDrawingsEditable);
  }
  if (active && opts.slug && opts.localId != null) {
    todoDrawModeAvailable = false;
    ink?.setLocked(true);
    const generation = todoDialogOpenGeneration;
    const url = `/api/board/${opts.slug}/todos/${opts.localId}/drawings`;
    void todoDrawingSession.hydrate(url, (u, signal) => apiFetch(u, { signal })).then(() => {
      if (generation !== todoDialogOpenGeneration || !ink) return;
      if (!todoDrawingSession.hydrationFailed) {
		const loadedInk = todoDrawingSession.notesInk;
		ink.setDocument(loadedInk, todoDrawingSession.notesInkIdentity);
        todoDrawModeAvailable = todoDrawingsEditable;
      } else {
        todoDrawModeAvailable = false;
      }
      ink.setLocked(todoDrawingSession.hydrationFailed);
      syncTodoNotesModeUI();
    });
  }
  syncTodoNotesModeUI();
}

function resolveTodoPreviewDrawing(id: string): DrawingDocument | undefined | Promise<DrawingDocument | undefined> {
  if (todoDrawingSession.isLoading) return todoDrawingSession.whenReady().then(() => todoDrawingSession.get(id));
  return todoDrawingSession.get(id);
}

function drawingsLoadFailedError(): Error {
  return new Error(drawingText("drawing.loadFailedSave", "This story's drawings could not be loaded. Reload the story before saving so no handwriting or annotation is lost."));
}

export async function prepareTodoDrawingsForSave(): Promise<Record<string, DrawingDocument> | null> {
  if (!todoNotesVisual || !todoNotesEditor || !getDrawingEnabled()) return null;
  await todoDrawingSession.whenReady();
  if (todoDrawingSession.hydrationFailed) throw drawingsLoadFailedError();
  const stripped = todoNotesEditor.stripDrawingRefs((id) => !todoDrawingSession.has(id));
  if (stripped > 0) {
    showToast(drawingText("drawing.unresolvedStripped", "Annotations that no longer exist were removed from the notes."));
  }
  return todoDrawingSession.savePayload(todoNotesEditor.drawingIds());
}

export async function prepareTodoNotesInkForSave(): Promise<NotesInkSaveValue | undefined> {
  if (!todoNotesVisual || !todoNotesInk || !getDrawingEnabled() || !todoDrawingsEditable) return undefined;
  await todoDrawingSession.whenReady();
  if (todoDrawingSession.hydrationFailed) throw drawingsLoadFailedError();
  todoNotesInk.layout();
	if (todoNotesInk.isDirty() && todoNotesInk.hasInk() && todoNotesInk.layoutState() !== "legacy" && todoNotesInk.layoutState() !== "compatible") {
	  throw new Error(drawingText(
		"drawing.notesLayoutMismatchSave",
		"Handwriting cannot be saved against the changed notes layout. Revert the notes or clear the handwriting before saving.",
	  ));
	}
  return todoNotesInk.saveValue();
}

function sprintStateLabel(state: string): string {
  const key = `todo.sprint.state.${state}`;
  return state && hasI18nKey(key) ? t(key) : state;
}

function setTodoDialogTitleKey(key: string): void {
  const titleEl = todoDialogTitle as HTMLElement | null;
  if (!titleEl) return;
  titleEl.setAttribute("data-i18n-text", key);
  titleEl.textContent = t(key);
}

export function resolveColumnKey(raw: string | undefined | null): string {
  const v = (raw || "").trim();
  if (!v) return "";
  const upper = v.toUpperCase();
  switch (upper) {
    case "BACKLOG":
      return "backlog";
    case "NOT_STARTED":
      return "not_started";
    case "IN_PROGRESS":
      return "doing";
    case "TESTING":
      return "testing";
    case "DONE":
      return "done";
    default:
      return v.toLowerCase();
  }
}

function populateTodoStatusOptions(preferredKey: string): string {
  const select = todoStatus as HTMLSelectElement;
  const board = getBoard();
  const order = (board as any)?.columnOrder as
    | Array<{ key: string; name: string; color?: string; isDone?: boolean }>
    | undefined;
  if (!order || order.length === 0) {
    return preferredKey || "backlog";
  }
  select.innerHTML = order
    .map((c) => `<option value="${escapeHTML(c.key)}">${escapeHTML(c.name)}</option>`)
    .join("");
  const hasPreferred = order.some((c) => c.key === preferredKey);
  const selected = hasPreferred ? preferredKey : order[0].key;
  select.value = selected;
  return selected;
}

function populateTodoPriorityOptions(preferredKey: string | null | undefined): string {
  const select = todoPriority as HTMLSelectElement | null;
  if (!select) return preferredKey ?? "";
  const board = getBoard();
  const tiers = board?.priorityOrder ?? [];
  const noneOption = `<option value="" data-i18n-text="todo.priority.none">${escapeHTML(t("todo.priority.none"))}</option>`;
  select.innerHTML =
    noneOption +
    tiers.map((tier) => `<option value="${escapeHTML(tier.key)}">${escapeHTML(tier.name)}</option>`).join("");
  const hasPreferred = !!preferredKey && tiers.some((tier) => tier.key === preferredKey);
  const selected = hasPreferred ? (preferredKey as string) : "";
  select.value = selected;
  return selected;
}

function isModifiedFibonacciMode(): boolean {
  const mode = getBoard()?.project?.estimationMode;
  return mode == null || mode === "MODIFIED_FIBONACCI";
}

// Collapse arbitrary text (e.g. a multi-line sticky-note body) into a value
// suitable for the single-line Title input: trim ends, collapse runs of
// whitespace (including newlines) to a single space, and honor the input's
// Unicode code-point ceiling when one is set (data-code-point-max or maxLength).
function normalizeSeedTitle(raw: string | undefined): string {
  if (!raw) return "";
  const collapsed = raw.replace(/\s+/g, " ").trim();
  const input = todoTitle as HTMLInputElement | null;
  const fromData = Number(input?.dataset.codePointMax);
  const fromAttr = input?.maxLength;
  const max =
    Number.isFinite(fromData) && fromData > 0
      ? Math.trunc(fromData)
      : typeof fromAttr === "number" && fromAttr > 0
        ? fromAttr
        : 0;
  if (max > 0 && codePointLength(collapsed) > max) {
    return truncateCodePoints(collapsed, max);
  }
  return collapsed;
}

export { normalizeSeedTitle as __normalizeSeedTitleForTest };

function markdownNotesPreviewEnabled(): boolean {
  return !!(
    getMarkdownNotesEnabled() &&
    todoBody &&
    todoBodyPreview &&
    todoBodyToggle &&
    todoBodyPreviewButton
  );
}

function todoNotesEditorHost(): HTMLElement | null {
  return document.getElementById("todoBodyEditor");
}

function useVisualNotesEditor(): boolean {
  return !!todoNotesEditorHost() && (getMarkdownNotesEnabled() || getDrawingEnabled()) && notesEditorAvailable();
}

function ensureTodoNotesEditor(): NotesEditor | null {
  const host = todoNotesEditorHost();
  if (todoNotesEditor || !host) {
    return todoNotesEditor;
  }
  const status = document.getElementById("todoBodyEditorStatus");
  const bodyMaxFromData = Number((todoBody as HTMLTextAreaElement | null)?.dataset.codePointMax);
  const bodyMaxFallback = (todoBody as HTMLTextAreaElement | null)?.maxLength || 20000;
  todoNotesEditor = createNotesEditor({
    parent: host,
    maxLength: Number.isFinite(bodyMaxFromData) && bodyMaxFromData > 0 ? Math.trunc(bodyMaxFromData) : bodyMaxFallback,
    inlineImagesEnabled: getInlineImagesEnabled(),
    drawingsEnabled: getDrawingEnabled(),
    labelledBy: "todoBodyLabel",
    announce: (message) => {
      if (status) status.textContent = message;
    },
	onLayoutChange: () => {
	  const ink = todoNotesInk;
	  if (ink && (ink.hasInk() || todoNotesMode === "draw" || ink.layoutState() === "unstable")) ink.layout();
	},
	onPendingUploadChange: () => {
	  const pending = todoEditorImageUploader?.pending() ?? 0;
	  updateTodoSaveLock(pending, pending);
	},
  });
  if (getDrawingEnabled()) todoNotesEditor.setDrawingHost(todoDrawingHost);
  document.getElementById("todoBodyLabel")?.addEventListener("click", (event) => {
    if (todoNotesVisual) {
      event.preventDefault();
      todoNotesEditor?.focus();
    }
  });
  return todoNotesEditor;
}

/** The notes text to save: from the visual editor when it is in use, else the textarea. */
export function getTodoNotesValue(): string {
  if (todoNotesVisual && todoNotesEditor) {
    return todoNotesEditor.getValue();
  }
  return (todoBody as HTMLTextAreaElement | null)?.value ?? "";
}

/** Inserts attachment Markdown at the live selection without resetting editor state/history. */
export function insertTodoNotesText(text: string): boolean {
  if (!text) return false;
  if (todoNotesVisual && todoNotesEditor) {
    return todoNotesEditor.insertText(text);
  }
  const textarea = todoBody as HTMLTextAreaElement | null;
  if (!textarea || textarea.readOnly) return false;
  const from = textarea.selectionStart ?? textarea.value.length;
  const to = textarea.selectionEnd ?? from;
  const next = textarea.value.slice(0, from) + text + textarea.value.slice(to);
  const max = Number(textarea.dataset.codePointMax) || 20000;
  if (codePointLength(next) > max) return false;
  textarea.setRangeText(text, from, to, 'end');
  textarea.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: text }));
  getCodePointLimitHandle(textarea)?.sync();
  textarea.focus();
  return true;
}

// loadTodoNotes puts a note into whichever editor this dialog uses.
function loadTodoNotes(body: string, readOnly: boolean): void {
  const textarea = todoBody as HTMLTextAreaElement;
  todoNotesVisual = useVisualNotesEditor() && !!ensureTodoNotesEditor();
  todoDrawModeAvailable = false;
  if (todoNotesVisual && todoNotesEditor) {
    textarea.value = "";
    todoNotesEditor.setReadOnly(readOnly);
    todoNotesEditor.setValue(body);
  } else {
    textarea.value = body;
    todoNotesEditor?.clear();
  }
  textarea.readOnly = readOnly;
  getCodePointLimitHandle(textarea)?.sync();
}

/** Re-sync code-point validity after programmatic title/body assignment or dialog reuse. */
function syncTodoCodePointLimits(): void {
  getCodePointLimitHandle(todoTitle as HTMLInputElement | null)?.sync();
  getCodePointLimitHandle(todoBody as HTMLTextAreaElement | null)?.sync();
}

async function renderTodoNotesPreview(): Promise<void> {
  if (!todoBodyPreview || !todoBody) {
    return;
  }
  try {
    const preview = todoBodyPreview as HTMLElement;
    await renderMarkdownPreviewInto(
      preview,
      getTodoNotesValue(),
      {
        mermaidEnabled: getMermaidNotesEnabled(),
        inlineImagesEnabled: getInlineImagesEnabled(),
        resolveDrawing: getDrawingEnabled() && todoNotesVisual ? resolveTodoPreviewDrawing : undefined,
      },
    );
    if (getDrawingEnabled() && todoNotesVisual && todoNotesInk?.hasInk()) {
      const hint = document.createElement("p");
      hint.className = "notes-ink-preview-hint";
      hint.textContent = drawingText("drawing.notesPreviewHint", "This story has handwriting. Return to Live to view it on its supported notes layout.");
      preview.prepend(hint);
    }
  } catch (err: any) {
    showToast(apiErrorMessage(err, { fallbackKey: "todo.notes.previewUnavailable" }));
    todoNotesMode = "live";
    syncTodoNotesModeUI();
  }
}

function syncTodoNotesModeUI(): void {
  const previewEnabled = markdownNotesPreviewEnabled();
  const editorModesEnabled = todoNotesVisual && !!todoNotesEditor;
	// A direct Preview -> Draw transition must reveal and measure the persistent editor before
	// asking the ink controller whether pointer input is safe.
	const requestedPreview = previewEnabled && todoNotesMode === "preview";
	const requestedEditorHost = todoNotesEditorHost();
	if (!requestedPreview && requestedEditorHost) {
	  requestedEditorHost.hidden = !todoNotesVisual;
	  todoNotesInk?.layout();
	}
	const liveAvailable = editorModesEnabled;
	const drawAvailable = editorModesEnabled && todoDrawModeAvailable && !isTodoImageUploadPending() && !!todoNotesInk && todoNotesInk.layoutState() !== "incompatible";
	const selectorVisible = editorModesEnabled && getDrawingEnabled() && todoDrawingsEditable;
  if (todoBodyToggle) {
	(todoBodyToggle as HTMLElement).hidden = !selectorVisible;
  }
	if (todoBodyWriteTab) (todoBodyWriteTab as HTMLElement).hidden = true;
	if (todoBodyLiveTab && selectorVisible) {
	  const key = getMarkdownNotesEnabled() ? "todo.notes.live" : "todo.notes.text";
	  (todoBodyLiveTab as HTMLElement).setAttribute("data-i18n-text", key);
	  (todoBodyLiveTab as HTMLElement).textContent = t(key);
	}
  if (todoBodyPreviewButton) {
    (todoBodyPreviewButton as HTMLElement).hidden = !previewEnabled;
  }
  if (todoNotesMode === "preview" && !previewEnabled) {
	  todoNotesMode = "live";
  } else if (todoNotesMode === "draw" && !drawAvailable) {
	  todoNotesMode = "live";
  }

  const isPreview = previewEnabled && todoNotesMode === "preview";
  const editorMode = todoNotesMode === "preview" ? null : todoNotesMode;
  if (editorMode !== "draw" || !drawAvailable) todoNotesInk?.setDrawing(false);
  if (todoBody) {
    (todoBody as HTMLTextAreaElement).hidden = isPreview || todoNotesVisual;
  }
  const editorHost = todoNotesEditorHost();
  if (editorHost) {
    editorHost.hidden = isPreview || !todoNotesVisual;
    editorHost.classList.toggle("todo-notes-visual--inking", editorMode === "draw" && drawAvailable);
  }
  if (todoBodyPreview) {
    (todoBodyPreview as HTMLElement).hidden = !isPreview;
  }
  if (editorMode && todoNotesEditor) {
	const presentation = todoNotesPresentation();
	todoNotesEditor.configure({
	  interaction: editorMode === "draw" ? "draw" : "edit",
	  presentation: presentation.liveFormatting ? "formatted" : "source",
	  syntax: presentation.stableSyntax ? "stable" : "contextual",
	});
	todoNotesInk?.layout();
  }
  if (editorMode === "draw" && drawAvailable) {
    todoNotesInk?.layout();
    todoNotesInk?.setDrawing(true);
  }
	for (const [mode, element, available] of [
	  ["live", todoBodyLiveTab, liveAvailable],
	  ["draw", todoBodyDrawTab, drawAvailable],
	] as const) {
    if (!element) continue;
    const button = element as HTMLButtonElement;
    const selected = !isPreview && todoNotesMode === mode;
    button.classList.toggle("is-active", selected);
    button.setAttribute("aria-pressed", selected.toString());
    button.disabled = !available;
    if (mode === "draw" && selected && !todoNotesInk?.isDrawing()) button.setAttribute("aria-busy", "true");
    else button.removeAttribute("aria-busy");
	button.hidden = !selectorVisible;
	if (mode === "draw" && todoNotesInk?.layoutState() === "incompatible") {
	  button.title = drawingText("drawing.notesLayoutMismatch", "Handwriting is retained, but Draw is unavailable because the notes content or layout changed.");
	} else if (mode === "draw" && todoDrawingSession.hydrationFailed) {
	  button.title = drawingText("drawing.loadFailedSave", "This story's drawings could not be loaded. Reload before editing.");
	} else {
	  button.title = "";
	}
  }
  if (todoBodyPreviewButton) {
    const button = todoBodyPreviewButton as HTMLButtonElement;
    button.classList.toggle("is-active", isPreview);
    button.setAttribute("aria-pressed", isPreview.toString());
  }
}

function setTodoNotesMode(mode: TodoNotesMode): void {
  todoNotesMode = mode;
  syncTodoNotesModeUI();
  if (todoNotesMode === "preview") {
    void renderTodoNotesPreview();
  } else {
    releaseTodoNotesPreview();
  }
}

/** True while note images are uploading; the dialog must not be submitted until they finish. */
export function isTodoImageUploadPending(): boolean {
  return (todoImageUploader?.pending() ?? 0) + (todoEditorImageUploader?.pending() ?? 0) > 0 || !!todoNotesEditor?.hasPendingUploads();
}

function updateTodoSaveLock(pending: number, total: number): void {
  syncTodoNotesModeUI();
  const saveTodoBtn = document.getElementById("saveTodoBtn") as HTMLButtonElement | null;
  if (!saveTodoBtn) {
    return;
  }
  if (pending > 0) {
    saveTodoBtn.disabled = true;
    const values = { done: total - pending, total };
    saveTodoBtn.textContent = hasI18nKey("todo.images.uploading")
      ? t("todo.images.uploading", values)
      : `Uploading images (${values.done}/${values.total})…`;
    return;
  }
  saveTodoBtn.disabled = todoSaveBlockedByPermissions || !!todoNotesEditor?.hasPendingUploads();
  saveTodoBtn.textContent = hasI18nKey("common.save") ? t("common.save") : "Save";
}

// ensureTodoImageUploader binds paste and drop image uploads to the notes textarea and, when it
// exists, the visual editor, once each. Whether uploads are allowed is decided per open via
// todoImageContext, and only the editor in use accepts them.
function ensureTodoImageUploader(): void {
  if (!todoImageUploader && todoBody) {
    todoImageUploader = createTodoImageUploader({
      textarea: todoBody as HTMLTextAreaElement,
      getContext: () => (todoNotesVisual ? null : todoImageContext),
      onPendingChange: updateTodoSaveLock,
    });
    todoImageUploader.attach();
  }
  if (!todoEditorImageUploader && todoNotesEditor) {
    todoEditorImageUploader = createTodoImageUploader({
      target: todoNotesEditor.uploadTarget,
      getContext: () => (todoNotesVisual ? todoImageContext : null),
      onPendingChange: updateTodoSaveLock,
    });
    todoNotesEditor.setUploadHandlers(todoEditorImageUploader);
  }
}

function abortTodoImageUploads(): void {
  todoImageUploader?.abortAll();
  todoEditorImageUploader?.abortAll();
}

function configureTodoImageUploads(context: ImageUploadContext | null): void {
  ensureTodoImageUploader();
  abortTodoImageUploads();
  todoImageContext = context;
}

// releaseTodoNotesPreview drops the hidden preview DOM and releases any server resources (for
// example native image files) it holds.
function releaseTodoNotesPreview(): void {
  if (!todoBodyPreview) {
    return;
  }
  releaseMarkdownPreviewResources(todoBodyPreview as HTMLElement);
  (todoBodyPreview as HTMLElement).replaceChildren();
}

function bindTodoNotesPreviewControls(): void {
  if (todoNotesPreviewBound) {
    return;
  }
  todoNotesPreviewBound = true;

  if (todoBodyWriteTab) {
    (todoBodyWriteTab as HTMLButtonElement).addEventListener("click", () => {
	  // Cached Phase 1 HTML can still contain this control; keep it safe but do not expose a
	  // third permanent mode.
	  setTodoNotesMode("live");
    });
  }
  if (todoBodyLiveTab) {
    (todoBodyLiveTab as HTMLButtonElement).addEventListener("click", () => {
	  if (!todoNotesVisual) return;
      setTodoNotesMode("live");
    });
  }
  if (todoBodyDrawTab) {
    (todoBodyDrawTab as HTMLButtonElement).addEventListener("click", () => {
      if (!todoDrawModeAvailable || isTodoImageUploadPending()) return;
	  setTodoNotesMode("draw");
    });
  }
  if (todoBodyPreviewButton) {
    (todoBodyPreviewButton as HTMLButtonElement).addEventListener("click", () => {
      if (!markdownNotesPreviewEnabled()) {
        return;
      }
	  setTodoNotesMode(todoNotesMode === "preview" ? "live" : "preview");
    });
  }
  if (todoBody) {
    (todoBody as HTMLTextAreaElement).addEventListener("input", () => {
      if (todoNotesMode === "preview") {
        void renderTodoNotesPreview();
      }
    });
  }

  document.addEventListener(THEME_CHANGE_EVENT, () => {
	todoNotesInk?.layout();
    if (todoNotesMode === "preview" && markdownNotesPreviewEnabled()) {
      void renderTodoNotesPreview();
    }
  });
}

type TodoDialogTab = 'details' | 'attachments' | 'references';

function selectTodoDialogTab(tab: TodoDialogTab): void {
  const tabs: Array<{ name: TodoDialogTab; tab: HTMLButtonElement | null; panel: HTMLElement | null }> = [
    { name: 'details', tab: document.getElementById('todoDetailsTab') as HTMLButtonElement | null, panel: document.getElementById('todoDetailsPanel') },
    { name: 'attachments', tab: document.getElementById('todoAttachmentsTab') as HTMLButtonElement | null, panel: document.getElementById('todoAttachmentsPanel') },
    { name: 'references', tab: document.getElementById('todoReferencesTab') as HTMLButtonElement | null, panel: document.getElementById('todoReferencesPanel') },
  ];
  if (tabs.some((entry) => !entry.tab || !entry.panel)) return;
  const target = tabs.find((entry) => entry.name === tab)!;
  if (target.tab!.hidden) return;
  for (const entry of tabs) {
    const selected = entry.name === tab;
    entry.panel!.hidden = !selected;
    entry.tab!.classList.toggle('is-active', selected);
    entry.tab!.setAttribute('aria-selected', String(selected));
    entry.tab!.tabIndex = selected ? 0 : -1;
  }
  setTodoAttachmentsActive(tab === 'attachments');
  if (tab === 'references' && referenceLoader && !referenceLoaded) {
    referenceLoaded = true;
    void referenceLoader().catch(err => {
      showToast(apiErrorMessage(err, { fallbackKey: 'todo.externalResources.failed' }));
    });
  }
}

function bindTodoReferenceTabs(): void {
  if (referenceTabBound) return;
  const detailsTab = document.getElementById('todoDetailsTab');
  const attachmentsTab = document.getElementById('todoAttachmentsTab');
  const referencesTab = document.getElementById('todoReferencesTab');
  const tablist = document.getElementById('todoDialogTabs');
  if (!detailsTab || !attachmentsTab || !referencesTab || !tablist) return;
  referenceTabBound = true;
  detailsTab.addEventListener('click', () => selectTodoDialogTab('details'));
  attachmentsTab.addEventListener('click', () => selectTodoDialogTab('attachments'));
  referencesTab.addEventListener('click', () => selectTodoDialogTab('references'));
  tablist.addEventListener('keydown', event => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    const visible = [detailsTab, attachmentsTab, referencesTab]
      .filter((button): button is HTMLButtonElement => button instanceof HTMLButtonElement && !button.hidden);
    if (visible.length < 2) return;
    const current = visible.indexOf(document.activeElement as HTMLButtonElement);
    if (current < 0) return;
    event.preventDefault();
    let next = current;
    if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = visible.length - 1;
    else {
      const rtl = getComputedStyle(tablist).direction === 'rtl' || document.documentElement.dir === 'rtl';
      const forward = event.key === 'ArrowRight' ? !rtl : rtl;
      next = (current + (forward ? 1 : -1) + visible.length) % visible.length;
    }
    const target = visible[next];
    const name = target === attachmentsTab ? 'attachments' : target === referencesTab ? 'references' : 'details';
    selectTodoDialogTab(name);
    target.focus();
  });
  document.getElementById('todoForm')?.addEventListener('invalid', event => {
    if (event.target instanceof HTMLElement && document.getElementById('todoDetailsPanel')?.contains(event.target)) {
      selectTodoDialogTab('details');
    }
  }, true);
}

function readTodoDialogSnapshot(): TodoDialogSnapshot {
  const assignee = document.getElementById("todoAssignee") as HTMLSelectElement | null;
  const sprint = document.getElementById("todoSprint") as HTMLSelectElement | null;
  return {
    title: (todoTitle as HTMLInputElement | null)?.value ?? "",
    body: getTodoNotesValue(),
    tags: getTagsFromChips(),
    status: (todoStatus as HTMLSelectElement | null)?.value ?? "",
    estimation: (todoEstimationPoints as HTMLSelectElement | null)?.value ?? "",
    assignee: assignee?.value ?? "",
    creator: getPendingTodoCreatorId()?.toString() ?? "",
    sprint: sprint?.value ?? "",
    priority: (todoPriority as HTMLSelectElement | null)?.value ?? "",
    dueAt: (todoDueAt as HTMLInputElement | null)?.value ?? "",
    customFields: JSON.stringify(readCustomFieldInputs(document.getElementById("todoCustomFields"))),
    drawings: `${todoDrawingSession.revision}|${todoNotesInk?.isDirty() ? todoNotesInk.revision() : 0}`,
    references: pendingTodoExternalLinksSignature(),
  };
}

function captureTodoDialogBaseline(): void {
  todoDialogBaseline = readTodoDialogSnapshot();
}

function isTodoDialogDirty(): boolean {
  if (!todoDialogBaseline) {
    return false;
  }
  const current = readTodoDialogSnapshot();
  return (
    current.title !== todoDialogBaseline.title ||
    current.body !== todoDialogBaseline.body ||
    current.status !== todoDialogBaseline.status ||
    current.estimation !== todoDialogBaseline.estimation ||
    current.assignee !== todoDialogBaseline.assignee ||
    current.creator !== todoDialogBaseline.creator ||
    current.sprint !== todoDialogBaseline.sprint ||
    current.priority !== todoDialogBaseline.priority ||
    current.dueAt !== todoDialogBaseline.dueAt ||
    current.customFields !== todoDialogBaseline.customFields ||
    current.drawings !== todoDialogBaseline.drawings ||
    current.references !== todoDialogBaseline.references ||
    current.tags.length !== todoDialogBaseline.tags.length ||
    current.tags.some((tag, idx) => tag !== todoDialogBaseline?.tags[idx])
  );
}

function resetTodoDialogCloseState(): void {
  todoDialogBaseline = null;
  todoDialogClosePromptOpen = false;
  todoCreatorLocaleAbort?.abort();
  todoCreatorLocaleAbort = null;
  resetTodoCreatorSelector();
  todoCreatedCallback = null;
}

async function closeTodoDialogInternal(
  options: { force?: boolean; reason?: TodoDialogCloseReason } = {},
): Promise<boolean> {
  const dialog = todoDialog as HTMLDialogElement | null;
  if (!dialog || !dialog.open) {
    return true;
  }
  if (options.force || !isTodoDialogDirty()) {
    dialog.close();
    return true;
  }
  if (todoDialogClosePromptOpen) {
    return false;
  }

  todoDialogClosePromptOpen = true;
  try {
    const discard = await showConfirmDialog(
      t("todo.confirm.discardMessage"),
      t("todo.confirm.discardTitle"),
      t("todo.confirm.discardAction"),
    );
    if (!discard) {
      return false;
    }
    dialog.close();
    return true;
  } finally {
    todoDialogClosePromptOpen = false;
  }
}

function ensureTodoDialogTooltips(): void {
  if (todoTooltipsApplied || !todoDialog) return;
  todoTooltipsApplied = true;
  applyFieldTooltips(TODO_DIALOG_TOOLTIPS, todoDialog);
}

function bindTodoDialogCloseGuards(): void {
  ensureTodoDialogTooltips();
  if (todoDialogCloseGuardsBound || !todoDialog) {
    return;
  }
  todoDialogCloseGuardsBound = true;

  (todoDialog as HTMLDialogElement).addEventListener("cancel", (event) => {
    if (todoDialogClosePromptOpen) {
      event.preventDefault();
      return;
    }
    if (!isTodoDialogDirty()) {
      return;
    }
    event.preventDefault();
    void closeTodoDialogInternal({ reason: "cancel" });
  });

  (todoDialog as HTMLDialogElement).addEventListener(DIALOG_CLOSE_REQUEST_EVENT, (event) => {
    if (todoDialogClosePromptOpen) {
      event.preventDefault();
      return;
    }
    if (!isTodoDialogDirty()) {
      return;
    }
    event.preventDefault();
    const detail = (event as CustomEvent<DialogCloseRequestDetail>).detail;
    void closeTodoDialogInternal({ reason: detail?.reason === "outside" ? "outside" : "button" });
  });

  (todoDialog as HTMLDialogElement).addEventListener("close", () => {
    abortTodoImageUploads();
    todoImageContext = null;
    todoNotesMode = "live";
    todoDrawModeAvailable = false;
    todoNotesEditorHost()?.classList.remove("todo-notes-visual--inking");
    todoNotesInk?.setDrawing(false);
    todoNotesInk?.setDocument(null);
    todoDrawingSession.clear();
    todoDrawingsEditable = false;
    releaseTodoNotesPreview();
    // Releases the editor's image files (native handles on Android) right away.
    todoNotesEditor?.clear();
    resetTodoAttachments();
    if (todoTitle) (todoTitle as HTMLInputElement).value = "";
    if (todoBody) (todoBody as HTMLTextAreaElement).value = "";
    syncTodoCodePointLimits();
    resetTodoDialogCloseState();
  });
}

export function requestTodoDialogClose(
  options: { force?: boolean; reason?: TodoDialogCloseReason } = {},
): Promise<boolean> {
  bindTodoDialogCloseGuards();
  return closeTodoDialogInternal(options);
}

export function __isTodoDialogDirtyForTest(): boolean {
  return isTodoDialogDirty();
}

// Called by the actual create-submit path after the server has returned the
// canonical Todo. The callback is one-shot and scoped to the current dialog
// generation, so it cannot leak into a later create or fire for edits.
export function getTodoDialogOpenGeneration(): number {
  return todoDialogOpenGeneration;
}

export async function notifyTodoCreated(todo: Todo, generation = todoDialogOpenGeneration): Promise<number> {
  if (generation !== todoDialogOpenGeneration) return 0;
  const pending = todoCreatedCallback;
  todoCreatedCallback = null;
  const slug = getSlug();
  let failedReferences = 0;
  if (slug && Number.isSafeInteger(todo.localId) && todo.localId > 0) {
    failedReferences = await commitPendingTodoExternalLinks(slug, todo.localId);
  }
  if (!pending || pending.generation !== generation) return failedReferences;
  try {
    await pending.callback(todo);
  } catch (err) {
    // Todo creation already succeeded. A caller-owned follow-up must not turn
    // that success into a misleading Todo save failure.
    console.warn("todo created callback failed", err);
  }
  return failedReferences;
}

export async function openTodoDialog(opts: {
  mode: string;
  todo?: any;
  status?: string;
  initialTitle?: string;
  onNavigateToLinkedTodo?: (path: string) => void;
  role?: string | null;
  onCreated?: TodoCreatedCallback;
}): Promise<void> {
  const { mode, todo, status, onNavigateToLinkedTodo } = opts;
  const openGeneration = ++todoDialogOpenGeneration;
  releaseTodoNotesPreview();
  todoCreatedCallback = mode === "create" && opts.onCreated
    ? { generation: openGeneration, callback: opts.onCreated }
    : null;
  const isArchived = mode === "edit" && !!todo?.archivedAt;
  const tagsToShow: string[] = mode === "create" ? [] : (todo?.tags || []);
  setEditingTodo(mode === "edit" ? todo : null);
  bindTodoDialogCloseGuards();
  bindTodoDialogLinkLifecycle();
  bindTodoExternalLinksLifecycle();
  bindTodoReferenceTabs();
  resetTodoExternalLinks();
  referenceLoaded = false;
  referenceLoader = null;
  bindTodoNotesPreviewControls();

  const board = getBoard();
  const permissions = computeTodoDialogPermissions({
    board,
    mode,
    todo,
    role: opts.role,
  });
  setTodoFormPermissions(permissions);

  const installTagSuggestions = (suggestions: Array<{ name: string; color?: string }>) => {
    setAvailableTags(suggestions.map((tag) => tag.name));
    const tagsMap: Record<string, string> = {};
    const tagColors = { ...getTagColors() };
    for (const tag of suggestions) {
      tagsMap[tagIdentityKey(tag.name)] = tag.name;
      if (tag.color) tagColors[tag.name] = tag.color;
    }
    setAvailableTagsMap(tagsMap);
    setTagColors(tagColors);
  };
  installTagSuggestions(defaultTodoTagSuggestions(board, tagsToShow));

  const assigneeField = document.getElementById("todoAssigneeField");
  const assigneeSelect = document.getElementById("todoAssignee") as HTMLSelectElement | null;
  const showAssignee = assigneeField && assigneeSelect && !isAnonymousBoard(getBoard());
  if (assigneeField) {
    assigneeField.style.display = showAssignee ? "" : "none";
  }

  const sprintField = document.getElementById("todoSprintField");
  const sprintSelect = document.getElementById("todoSprint") as HTMLSelectElement | null;
  const showSprint =
    sprintField &&
    sprintSelect &&
    !isAnonymousBoard(getBoard()) &&
    !!getSlug() &&
    (opts.role === "maintainer" || isArchived) &&
    boardSprintsEnabled(getBoard());
  if (sprintField) {
    sprintField.style.display = showSprint ? "" : "none";
  }
  if (sprintSelect) {
    if (!showSprint) {
      sprintSelect.value = "";
    } else {
      try {
        const res = await apiFetch<{ sprints?: { id: number; name: string; state: string }[] } | null>(
          `/api/board/${getSlug()}/sprints`,
        );
        const sprints = normalizeSprints(res);
        const defaultOpt = document.createElement("option");
        defaultOpt.value = "";
        defaultOpt.textContent = "—";
        const options: HTMLOptionElement[] = [defaultOpt];
        for (const sp of sprints) {
          const opt = document.createElement("option");
          opt.value = String(sp.id);
          opt.textContent = `${sp.name} (${sprintStateLabel(sp.state)})`;
          options.push(opt);
        }
        sprintSelect.replaceChildren(...options);
        const fromTodo = todo?.sprintId != null ? String(todo.sprintId) : "";
        sprintSelect.value = fromTodo;
      } catch (err: any) {
        console.error("Failed to fetch sprints:", err);
      }
    }
  }

  if (assigneeSelect) {
    if (showAssignee) {
      const user = getUser();
      const members = getBoardMembers();
      const myMember = user ? members.find((m) => m.userId === user.id) : null;
      const canAssignOthers = myMember?.role === "maintainer";

      assigneeSelect.innerHTML = "";
      const unassigned = document.createElement("option");
      unassigned.value = "";
      unassigned.textContent = t("todo.assignee.unassigned");
      assigneeSelect.appendChild(unassigned);

      if (canAssignOthers) {
        for (const m of members) {
          const opt = document.createElement("option");
          opt.value = String(m.userId);
          opt.textContent = m.name || m.email || String(m.userId);
          assigneeSelect.appendChild(opt);
        }
      } else {
        if (mode === "edit") {
          const currentAssigneeId = todo?.assigneeUserId;
          if (currentAssigneeId != null && user && Number(currentAssigneeId) !== Number(user.id)) {
            const assigneeMember = members.find((m) => Number(m.userId) === Number(currentAssigneeId));
            if (assigneeMember) {
              const opt = document.createElement("option");
              opt.value = String(assigneeMember.userId);
              opt.textContent = t("todo.assignee.current", {
                name: assigneeMember.name || assigneeMember.email || String(assigneeMember.userId),
              });
              opt.disabled = true;
              assigneeSelect.appendChild(opt);
            }
          }
        }
        if (user) {
          const opt = document.createElement("option");
          opt.value = String(user.id);
          opt.textContent = user.name || user.email || t("todo.assignee.me");
          assigneeSelect.appendChild(opt);
        }
      }
      assigneeSelect.value = todo?.assigneeUserId != null ? String(todo.assigneeUserId) : "";
    } else {
      assigneeSelect.innerHTML = `<option value="">${escapeHTML(t("todo.assignee.unassigned"))}</option>`;
    }
  }

  const linksField = document.getElementById("todoLinksField");
  const slug = getSlug();
  const editableWithLinks = mode === "edit" && !!todo?.localId && !!slug;
  if (linksField) {
    linksField.style.display = editableWithLinks ? "" : "none";
    const controls = linksField.querySelector<HTMLElement>(".tags-input-row");
    if (controls) controls.hidden = isArchived;
  }
  if (editableWithLinks) {
    try {
      await initializeTodoDialogLinks(slug!, todo.localId, onNavigateToLinkedTodo);
    } catch (err: any) {
      showToast(apiErrorMessage(err, { fallbackKey: "todo.loadLinkedFailed" }));
    }
  } else {
    resetTodoDialogLinks();
  }

  const canShowExternalLinks = (mode === 'create' || editableWithLinks) && !!slug && !!board?.project && !board.project.expiresAt &&
    !isAnonymousBoard(board) && !!getUser() &&
    ["viewer", "contributor", "maintainer", "editor"].includes(String(opts.role ?? "").toLowerCase());
  const tabs = document.getElementById('todoDialogTabs');
  const referencesTab = document.getElementById('todoReferencesTab') as HTMLButtonElement | null;
  if (referencesTab) referencesTab.hidden = !canShowExternalLinks;
  if (canShowExternalLinks) {
    referenceLoader = () => mode === 'create'
      ? initializeTodoExternalLinksForCreate(slug!)
      : initializeTodoExternalLinks(slug!, todo.localId, isArchived);
  }
  const estimationField = todoEstimationField as HTMLElement | null;
  const estimationSelect = todoEstimationPoints as HTMLSelectElement | null;
  const showEstimation = isModifiedFibonacciMode();
  if (estimationField) {
    estimationField.style.display = showEstimation ? "" : "none";
  }
  if (estimationSelect) {
    if (!showEstimation) {
      estimationSelect.value = "";
    } else if (mode === "create") {
      estimationSelect.value = "";
    } else {
      estimationSelect.value = todo?.estimationPoints != null ? String(todo.estimationPoints) : "";
    }
  }

  const createdEl = document.getElementById("todoDialogCreated") as HTMLElement | null;
  const updatedEl = document.getElementById("todoDialogUpdated") as HTMLElement | null;
  const archiveBanner = document.getElementById("todoArchiveBanner") as HTMLElement | null;
  const archiveTimestamp = document.getElementById("todoArchiveTimestamp") as HTMLElement | null;
  const formatDialogDate = (d: string) =>
    formatLocalizedDate(d, {
      year: "2-digit",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
    });
  const setDates = (createdAt: string | undefined, updatedAt: string | undefined) => {
    if (createdEl) {
      const valueEl = createdEl.querySelector(".todo-dialog-datetime-value");
      if (createdAt == null) {
        if (valueEl) (valueEl as HTMLElement).textContent = "";
        createdEl.setAttribute("aria-hidden", "true");
      } else {
        if (valueEl) (valueEl as HTMLElement).textContent = formatDialogDate(createdAt);
        createdEl.setAttribute("aria-hidden", "false");
      }
    }
    if (updatedEl) {
      const valueEl = updatedEl.querySelector(".todo-dialog-datetime-value");
      if (updatedAt == null) {
        if (valueEl) (valueEl as HTMLElement).textContent = "";
        updatedEl.setAttribute("aria-hidden", "true");
      } else {
        if (valueEl) (valueEl as HTMLElement).textContent = formatDialogDate(updatedAt);
        updatedEl.setAttribute("aria-hidden", "false");
      }
    }
  };
  if (mode === "create") {
    setTodoDialogTitleKey("todo.dialog.title.new");
    (todoTitle as HTMLInputElement).value = normalizeSeedTitle(opts.initialTitle);
    loadTodoNotes("", !permissions.canEditNotes);
    syncTodoCodePointLimits();
    (todoTags as HTMLInputElement).value = "";
    const initialKey = resolveColumnKey(status);
    const selected = populateTodoStatusOptions(initialKey);
    (todoStatus as HTMLSelectElement).value = selected;
    populateTodoPriorityOptions(null);
    if (todoDueAt) (todoDueAt as HTMLInputElement).value = "";
    (deleteTodoBtn as HTMLElement).style.display = "none";
    if (archiveTodoBtn) (archiveTodoBtn as HTMLElement).style.display = "none";
    if (restoreTodoBtn) (restoreTodoBtn as HTMLElement).style.display = "none";
    if (archiveBanner) archiveBanner.hidden = true;
    if (shareTodoBtn) (shareTodoBtn as HTMLElement).style.display = "none";
    setDates(undefined, undefined);
  } else {
    setTodoDialogTitleKey(isArchived ? "todo.dialog.title.archived" : permissions.canSubmitTodo ? "todo.dialog.title.edit" : "todo.dialog.title.view");
    (todoTitle as HTMLInputElement).value = todo.title || "";
    loadTodoNotes(todo.body || "", !permissions.canEditNotes);
    syncTodoCodePointLimits();
    (todoTags as HTMLInputElement).value = "";
    const initialKey = resolveColumnKey(todo.columnKey || todo.status);
    const selected = populateTodoStatusOptions(initialKey);
    (todoStatus as HTMLSelectElement).value = selected;
    populateTodoPriorityOptions(todo.priorityKey);
    if (todoDueAt) (todoDueAt as HTMLInputElement).value = isoToLocalInputValue(todo.dueAt);
    (deleteTodoBtn as HTMLElement).style.display = permissions.canDeleteTodo ? "" : "none";
    if (archiveTodoBtn) (archiveTodoBtn as HTMLElement).style.display = permissions.canArchiveTodo ? "" : "none";
    if (restoreTodoBtn) (restoreTodoBtn as HTMLElement).style.display = permissions.canRestoreTodo ? "" : "none";
    if (archiveBanner) archiveBanner.hidden = !isArchived;
    if (archiveTimestamp) {
      archiveTimestamp.textContent = isArchived
        ? t("todo.archive.archivedOn", { date: formatDialogDate(todo.archivedAt) })
        : "";
    }
    if (shareTodoBtn) (shareTodoBtn as HTMLElement).style.display = "";
    setDates(todo.createdAt, todo.updatedAt);
  }
  const normalizedIdentity = (value: unknown) => {
    const id = Number(value);
    return Number.isSafeInteger(id) && id > 0 ? id : null;
  };
  const creatorProjectId = normalizedIdentity(board?.project?.id);
  const creatorTodoLocalId = mode === "edit" ? normalizedIdentity(todo?.localId) : null;
  const creatorAuthUserId = normalizedIdentity(getUser()?.id);
  const creatorMembershipIsCurrent = () => {
    const activeUserId = normalizedIdentity(getUser()?.id);
    return activeUserId === creatorAuthUserId && getBoardMembers().some((member) =>
      Number(member.userId) === creatorAuthUserId && String(member.role).toLowerCase() === "maintainer",
    );
  };
  configureTodoCreatorSelector({
    generation: openGeneration,
    projectId: creatorProjectId,
    todoLocalId: creatorTodoLocalId,
    authUserId: creatorAuthUserId,
    canEdit: permissions.canEditCreator && creatorMembershipIsCurrent(),
    originalCreatorUserId: mode === "edit" ? todo?.createdByUserId : null,
    members: getBoardMembers(),
    isContextCurrent: () =>
      openGeneration === todoDialogOpenGeneration &&
      normalizedIdentity(getBoard()?.project?.id) === creatorProjectId,
    isEditAuthorized: creatorMembershipIsCurrent,
  });
  todoCreatorLocaleAbort?.abort();
  todoCreatorLocaleAbort = new AbortController();
  document.addEventListener(
    I18N_LOCALE_CHANGED,
    () => {
      if (openGeneration !== todoDialogOpenGeneration || !todoDialogBaseline || !(todoDialog as HTMLElement | null)?.isConnected) return;
      refreshTodoCreatorSelectorLocale();
      refreshTodoAttachmentsLocale();
	  syncTodoNotesModeUI();
    },
    { signal: todoCreatorLocaleAbort.signal },
  );
  const overdueIndicator = document.getElementById("todoDialogOverdue") as HTMLElement | null;
  const syncOverdueIndicator = () => {
    const selectedKey = (todoStatus as HTMLSelectElement | null)?.value ?? "";
    const inDoneColumn = getBoard()?.columnOrder?.some((column) =>
      column.key.toLowerCase() === selectedKey.toLowerCase() && column.isDone === true,
    ) ?? false;
    const dueAt = resolveDueAtForOverdueCheck(
      (todoDueAt as HTMLInputElement | null)?.value ?? "",
      mode === "edit" ? todo?.dueAt : null,
    );
    setTodoOverdueIndicatorVisibility(overdueIndicator, {
      mode: mode === "edit" ? "edit" : "create",
      dueAt,
      archived: isArchived,
      inDoneColumn,
    });
  };
  todoOverdueStateAbort?.abort();
  todoOverdueStateAbort = new AbortController();
  todoDueAt?.addEventListener("input", syncOverdueIndicator, { signal: todoOverdueStateAbort.signal });
  todoStatus?.addEventListener("change", syncOverdueIndicator, { signal: todoOverdueStateAbort.signal });
  syncOverdueIndicator();
  setTodoNotesMode("live");

  const tagInputEl = document.getElementById("todoTags") as HTMLInputElement | null;
  if (tagInputEl) {
    tagInputEl.replaceWith(tagInputEl.cloneNode(true));
    resetTodoTagAutocompleteBindings();
  }
  const tagInputRefetched = document.getElementById("todoTags") as HTMLInputElement | null;
  if (tagInputRefetched) {
    tagInputRefetched.value = "";
  }

  if (assigneeSelect) assigneeSelect.disabled = !permissions.canEditAssignment;
  if (estimationSelect) estimationSelect.disabled = !permissions.canChangeEstimation;
  if (todoPriority) (todoPriority as HTMLSelectElement).disabled = !permissions.canChangeEstimation;
  if (todoDueAt) (todoDueAt as HTMLInputElement).disabled = !permissions.canChangeEstimation;
  const tagInput = document.getElementById("todoTags") as HTMLInputElement | null;
  if (tagInput) tagInput.disabled = !permissions.canEditTags;
  if (addTagBtn) (addTagBtn as HTMLButtonElement).disabled = !permissions.canEditTags;
  (todoTitle as HTMLInputElement).readOnly = !permissions.canEditTitle;
  (todoStatus as HTMLSelectElement).disabled = !permissions.canEditStatus;
  const saveTodoBtn = document.getElementById("saveTodoBtn") as HTMLButtonElement | null;
  todoSaveBlockedByPermissions = !permissions.canSubmitTodo;
  if (saveTodoBtn) {
    saveTodoBtn.disabled = !permissions.canSubmitTodo;
    saveTodoBtn.style.display = isArchived ? "none" : "";
  }

  const imageSlug = getSlug();
  const imagesAllowed =
    getInlineImagesEnabled() &&
    getMarkdownNotesEnabled() &&
    !!imageSlug &&
    !!board?.project &&
    !board.project.expiresAt &&
    !isAnonymousBoard(board) &&
    !isArchived &&
    permissions.canEditNotes &&
    (mode === "create" ? permissions.canSubmitTodo : todo?.localId != null);
  configureTodoImageUploads(
    imagesAllowed ? { slug: imageSlug, todoLocalId: mode === "create" ? null : Number(todo.localId) } : null,
  );
  configureTodoDrawings({
    editable:
      !!imageSlug &&
      !!board?.project &&
      !board.project.expiresAt &&
      !isAnonymousBoard(board) &&
      !isArchived &&
      permissions.canEditNotes &&
      (mode === "create" ? permissions.canSubmitTodo : todo?.localId != null),
    slug: imageSlug ?? null,
    localId: mode === "edit" && todo?.localId != null ? Number(todo.localId) : null,
  });

  const attachmentSlug = getSlug();
  const attachmentProjectId = Number(board?.project?.id);
  const attachmentUserId = Number(getUser()?.id);
  const attachmentsAvailable =
    getAttachmentsEnabled() && !!attachmentSlug && !isAnonymousBoard(board) && !board?.project?.expiresAt &&
    Number.isSafeInteger(attachmentProjectId) && attachmentProjectId > 0 &&
    Number.isSafeInteger(attachmentUserId) && attachmentUserId > 0;
  const attachmentsTab = document.getElementById('todoAttachmentsTab') as HTMLButtonElement | null;
  if (attachmentsTab) attachmentsTab.hidden = !attachmentsAvailable;
  if (tabs) tabs.hidden = !attachmentsAvailable && !canShowExternalLinks;
  configureTodoAttachments(attachmentsAvailable ? {
    generation: openGeneration,
    slug: attachmentSlug!,
    projectId: attachmentProjectId,
    userId: attachmentUserId,
    mode: mode === 'create' ? 'create' : 'edit',
    todoLocalId: mode === 'edit' && Number.isSafeInteger(Number(todo?.localId)) ? Number(todo.localId) : null,
    archived: isArchived,
    canEditNotes: permissions.canEditNotes,
    role: String(opts.role ?? ''),
    insertNotes: (text) => {
      selectTodoDialogTab('details');
      return insertTodoNotesText(text);
    },
  } : null);
  selectTodoDialogTab('details');

  const tagsChips = document.getElementById("tagsChips");
  if (tagsChips) tagsChips.innerHTML = "";
  renderTagsChips(tagsToShow, { canRemove: permissions.canEditTags });

  if (permissions.canEditTags) {
    setupTagAutocomplete();
  }

  const catalogSlug = getSlug();
  if (catalogSlug && permissions.canEditTags) {
    void loadAllProjectTagSuggestions(catalogSlug)
      .then((catalog) => {
        const dialog = todoDialog as HTMLDialogElement | null;
        if (
          openGeneration !== todoDialogOpenGeneration ||
          getSlug() !== catalogSlug ||
          !dialog?.open
        ) {
          return;
        }
        installTagSuggestions(mergeTodoTagSuggestions(catalog, getTagsFromChips()));
        setupTagAutocomplete();
      })
      .catch((err) => {
        console.error("Failed to fetch project tag catalog:", err);
      });
  }

  const customFieldsContainer = document.getElementById("todoCustomFields");
  const customFieldsSlug = getSlug();
  if (customFieldsContainer) {
    customFieldsContainer.replaceChildren();
    customFieldsContainer.hidden = true;
    if (customFieldsSlug) {
      void loadCustomFieldDefs(customFieldsSlug, { force: true }).then((defs) => {
        const dialog = todoDialog as HTMLDialogElement | null;
        if (openGeneration !== todoDialogOpenGeneration || getSlug() !== customFieldsSlug || !dialog?.open) {
          return;
        }
        renderCustomFieldInputs(customFieldsContainer, defs, mode === "edit" ? todo?.customFields : null, {
          disabled: !permissions.canChangeEstimation,
        });
        if (todoDialogBaseline) {
          todoDialogBaseline.customFields = JSON.stringify(readCustomFieldInputs(customFieldsContainer));
        }
      });
    }
  }

  bindShareTodoButton();
  captureTodoDialogBaseline();

  (todoDialog as HTMLDialogElement).showModal();
  let userChoseFocus = false;
  const ac = new AbortController();
  todoDialog.addEventListener(
    "pointerdown",
    () => {
      userChoseFocus = true;
    },
    { capture: true, signal: ac.signal },
  );
  requestAnimationFrame(() => {
    ac.abort();
    if (userChoseFocus) {
      return;
    }
    const focusedField = document.activeElement as HTMLElement | null;
    // The frame can run late under load, after focus already moved into a
    // dialog field. Never pull focus away from a field the user chose;
    // showModal leaves focus on the dialog itself or the Close button when
    // nothing was chosen yet.
    if (focusedField && focusedField !== todoDialog && focusedField.id !== "closeTodoBtn" && (todoDialog as HTMLElement | null)?.contains(focusedField)) {
      return;
    }
    if (window.matchMedia("(pointer: coarse)").matches) {
      (closeTodoBtn as HTMLButtonElement)?.focus();
      return;
    }
    if (mode === "edit") {
      if (!permissions.canSubmitTodo) {
        (closeTodoBtn as HTMLButtonElement)?.focus();
      } else {
        (todoStatus as HTMLSelectElement)?.focus();
      }
    } else {
      (todoTitle as HTMLInputElement).focus();
    }
  });
}

export function resetAssigneeSelect(): void {
  const assigneeSelect = document.getElementById("todoAssignee") as HTMLSelectElement | null;
  if (assigneeSelect) {
    assigneeSelect.innerHTML = `<option value="">${escapeHTML(t("todo.assignee.unassigned"))}</option>`;
  }
  const estimationSelect = todoEstimationPoints as HTMLSelectElement | null;
  if (estimationSelect) {
    estimationSelect.value = "";
  }
}
