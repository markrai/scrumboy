import { apiFetch, apiFetchForm } from '../api.js';
import { apiErrorMessage, formatDate, t } from '../i18n/index.js';
import { getAppRuntime } from '../platform/runtime.js';
import { getBoard, getSlug, getUser } from '../state/selectors.js';
import { escapeHTML, showConfirmDialog, showPromptDialog, showToast } from '../utils.js';

type Attachment = {
  id: string;
  filename: string;
  sizeBytes: number;
  uploadedAt: string;
  updatedAt: string;
  uploader: { publicId: string; name: string };
  fileExtension: string;
  detectedMediaType: string;
};

type AttachmentPage = {
  items: Attachment[];
  nextCursor: string | null;
  canManage: boolean;
  canUpload: boolean;
  admissionPolicy?: unknown;
  supportedExtensions?: unknown;
};

type AttachmentAdmissionCapability = {
  admissionPolicy: 'restricted' | 'unrestricted';
  supportedExtensions: string[];
};

export type TodoAttachmentsContext = {
  generation: number;
  slug: string;
  projectId: number;
  userId: number;
  mode: 'create' | 'edit';
  todoLocalId: number | null;
  archived: boolean;
  canEditNotes: boolean;
  role: string;
  insertNotes(text: string): boolean;
};

let active: TodoAttachmentsContext | null = null;
let requestAbort: AbortController | null = null;
let bound = false;
let loaded = false;
let loading = false;
let listRequestAbort: AbortController | null = null;
let listRequestId = 0;
let mutationId = 0;
let mutationActive = false;
let items: Attachment[] = [];
let nextCursor: string | null = null;
let serverCanUpload = false;
let serverCanManage = false;
let admissionCapability: AttachmentAdmissionCapability | null = null;
let selectedId: string | null = null;
let search = '';
let kind = '';
let sort = 'newest';
let searchTimer: ReturnType<typeof setTimeout> | null = null;
let retryAppend: boolean | null = null;
let menuId: string | null = null;

function el<T extends HTMLElement>(id: string): T | null {
  return document.getElementById(id) as T | null;
}

function isCurrent(ctx: TodoAttachmentsContext): boolean {
  return active === ctx && getSlug() === ctx.slug && Number(getBoard()?.project?.id) === ctx.projectId && Number(getUser()?.id) === ctx.userId;
}

function selectTab(name: 'notes' | 'attachments'): void {
  const notesTab = el<HTMLButtonElement>('todoNotesTab');
  const attachmentsTab = el<HTMLButtonElement>('todoAttachmentsTab');
  const notesPanel = el<HTMLElement>('todoNotesPanel');
  const attachmentsPanel = el<HTMLElement>('todoAttachmentsPanel');
  if (!notesTab || !attachmentsTab || !notesPanel || !attachmentsPanel) return;
  const attachments = name === 'attachments';
  notesTab.classList.toggle('is-active', !attachments);
  attachmentsTab.classList.toggle('is-active', attachments);
  notesTab.setAttribute('aria-selected', String(!attachments));
  attachmentsTab.setAttribute('aria-selected', String(attachments));
  notesTab.tabIndex = attachments ? -1 : 0;
  attachmentsTab.tabIndex = attachments ? 0 : -1;
  notesPanel.hidden = attachments;
  attachmentsPanel.hidden = !attachments;
  if (!attachments) {
    closeMenu();
    clearSearchTimer();
    if (!mutationActive) {
      cancelListRequest();
    }
  }
  if (attachments && active && !loaded && !loading && !mutationActive && getAppRuntime().kind === 'browser') {
    void loadPage(active, false);
  }
}

function setStatus(message: string): void {
  const status = el<HTMLElement>('todoAttachmentsStatus');
  if (status) status.textContent = message;
}

function clearAdmissionCapability(): void {
  const input = el<HTMLInputElement>('todoAttachmentUpload');
  const formats = el<HTMLElement>('todoAttachmentsFormats');
  input?.removeAttribute('accept');
  if (formats) {
    formats.textContent = '';
    formats.hidden = true;
  }
}

function normalizeAdmissionCapability(page: AttachmentPage): AttachmentAdmissionCapability | null {
  if (!Array.isArray(page.supportedExtensions)) return null;
  if (page.admissionPolicy === 'unrestricted') {
    return page.supportedExtensions.length === 0 ? { admissionPolicy: 'unrestricted', supportedExtensions: [] } : null;
  }
  if (page.admissionPolicy !== 'restricted' || page.supportedExtensions.length === 0 || page.supportedExtensions.length > 100) return null;
  const extensions: string[] = [];
  const seen = new Set<string>();
  for (const value of page.supportedExtensions) {
    if (typeof value !== 'string' || !/^[a-z0-9][a-z0-9+_-]{0,31}$/.test(value) || seen.has(value)) return null;
    seen.add(value);
    extensions.push(value);
  }
  return { admissionPolicy: 'restricted', supportedExtensions: extensions };
}

function applyAdmissionCapability(capability: AttachmentAdmissionCapability): void {
  const input = el<HTMLInputElement>('todoAttachmentUpload');
  const formats = el<HTMLElement>('todoAttachmentsFormats');
  if (!input || !formats) return;
  if (capability.admissionPolicy === 'unrestricted') {
    input.removeAttribute('accept');
    formats.textContent = t('todo.attachments.formatsUnrestricted');
  } else {
    const extensions = capability.supportedExtensions;
    input.accept = extensions.map((extension) => `.${extension}`).join(',');
    formats.textContent = t('todo.attachments.formatsRestricted', {
      formats: extensions.map((extension) => extension.toUpperCase()).join(', '),
    });
  }
  formats.hidden = false;
}

function cancelListRequest(): void {
  listRequestId++;
  listRequestAbort?.abort();
  listRequestAbort = null;
  loading = false;
}

function startMutation(ctx: TodoAttachmentsContext): number | null {
  if (!isCurrent(ctx) || mutationActive) return null;
  clearSearchTimer();
  closeMenu();
  cancelListRequest();
  setStatus('');
  mutationActive = true;
  const id = ++mutationId;
  render(ctx);
  return id;
}

function finishMutation(ctx: TodoAttachmentsContext, id: number): void {
  if (!isCurrent(ctx) || id !== mutationId) return;
  mutationActive = false;
  render(ctx);
}

function mergeUnique(first: Attachment[], second: Attachment[]): Attachment[] {
  const seen = new Set<string>();
  return [...first, ...second].filter((item) => {
    if (seen.has(item.id)) return false;
    seen.add(item.id);
    return true;
  });
}

function formatBytes(value: number): string {
  if (!Number.isFinite(value) || value < 0) return '—';
  const units = ['B', 'KiB', 'MiB', 'GiB'];
  let n = value;
  let i = 0;
  while (n >= 1024 && i < units.length - 1) { n /= 1024; i++; }
  return `${i === 0 ? Math.round(n) : n.toFixed(n >= 10 ? 1 : 2)} ${units[i]}`;
}

function fileIcon(extension: string): string {
  const image = ['png', 'jpg', 'jpeg', 'gif'].includes(extension);
  const paths = image
    ? '<rect width="18" height="18" x="3" y="3" rx="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.1-3.1a2 2 0 0 0-2.8 0L6 21"/>'
    : '<path d="M14.5 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7.5L14.5 2z"/><polyline points="14 2 14 8 20 8"/><path d="M8 13h8M8 17h6"/>';
  return `<svg class="todo-attachment__icon lucide" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;
}

function markdownFor(a: Attachment): string {
  const label = a.filename.replace(/([\\\[\]])/g, '\\$1');
  return `[${label}](/attachments/${a.id})`;
}

async function copyText(value: string, success: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(value);
    showToast(success);
  } catch {
    const area = document.createElement('textarea');
    area.value = value;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.opacity = '0';
    (el('todoDialog') || document.body).appendChild(area);
    area.select();
    const copied = document.execCommand('copy');
    area.remove();
    showToast(copied ? success : t('todo.attachments.copyFailed'));
  }
}

function fullDate(value: string): string {
  return formatDate(value, { year: 'numeric', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit', hour12: true, timeZoneName: 'short' });
}
function closeMenu(): void {
  menuId = null;
  const menu = el<HTMLElement>('todoAttachmentsMenu');
  if (menu) {
    if (typeof menu.hidePopover === 'function' && menu.matches(':popover-open')) {
      menu.hidePopover();
    }
    menu.hidden = true;
  }
}
function selectAttachment(id: string): void {
  if (!active || !isCurrent(active) || !items.some((item) => item.id === id)) {
    return;
  }
  closeMenu();
  selectedId = id;
  const list = el<HTMLElement>('todoAttachmentsList');
  list?.querySelectorAll<HTMLElement>('[data-attachment-id]').forEach((row) => {
    const selected = row.dataset.attachmentId === id;
    row.classList.toggle('is-selected', selected);
    row.querySelector('.todo-attachment__select')?.setAttribute('aria-pressed', String(selected));
  });
  renderSelection(active);
}
function openMenu(id: string, x: number, y: number): void {
  selectAttachment(id);
  const menu = el<HTMLElement>('todoAttachmentsMenu');
  if (!menu || selectedId !== id) {
    return;
  }
  menuId = id;
  menu.hidden = false;
  if (typeof menu.showPopover === 'function') {
    menu.showPopover();
  }
  menu.style.left = '0px';
  menu.style.top = '0px';
  const rect = menu.getBoundingClientRect();
  menu.style.left = `${Math.max(8, Math.min(x, window.innerWidth - rect.width - 8))}px`;
  menu.style.top = `${Math.max(8, Math.min(y, window.innerHeight - rect.height - 8))}px`;
  el<HTMLButtonElement>('todoAttachmentsCopyDetails')?.focus();
}
function attachmentTabOpen(): boolean {
  return el<HTMLElement>('todoAttachmentsPanel')?.hidden === false;
}
function clearSearchTimer(): void {
  if (searchTimer !== null) {
    clearTimeout(searchTimer);
    searchTimer = null;
  }
}
function changeQuery(debounce: boolean): void {
  if (!active || !isCurrent(active) || !attachmentTabOpen() || mutationActive) {
    return;
  }
  const ctx = active;
  clearSearchTimer();
  cancelListRequest();
  closeMenu();
  search = el<HTMLInputElement>('todoAttachmentsSearch')?.value.trim() || '';
  kind = el<HTMLSelectElement>('todoAttachmentsType')?.value || '';
  sort = el<HTMLSelectElement>('todoAttachmentsSort')?.value || 'newest';
  items = [];
  selectedId = null;
  nextCursor = null;
  retryAppend = null;
  loaded = false;
  const scroll = el<HTMLElement>('todoAttachmentsScroll');
  if (scroll) {
    scroll.scrollTop = 0;
  }
  setStatus(t('todo.attachments.loading'));
  render(ctx);
  if (debounce) {
    searchTimer = setTimeout(() => {
      searchTimer = null;
      if (isCurrent(ctx) && attachmentTabOpen()) {
        void loadPage(ctx, false);
      }
    }, 250);
  } else {
    void loadPage(ctx, false);
  }
}
function renderSelection(ctx: TodoAttachmentsContext): void {
  const selection = el<HTMLElement>('todoAttachmentsSelection');
  if (!selection) {
    return;
  }
  const a = items.find((item) => item.id === selectedId);
  if (!a) {
    selection.replaceChildren();
    return;
  }
  const activeSavedStory = ctx.mode === 'edit' && !!ctx.todoLocalId && !ctx.archived;
  const mayManage = activeSavedStory && serverCanManage && ctx.role.toLowerCase() === 'maintainer';
  const mayInsert = !ctx.archived && ctx.canEditNotes;
  const meta = t('todo.attachments.meta', { size: formatBytes(a.sizeBytes), date: fullDate(a.uploadedAt), uploader: a.uploader?.name || t('todo.attachments.unknownUploader') });
  selection.innerHTML = `<div class="todo-attachments__selected-summary"><div class="todo-attachments__selected-name">${escapeHTML(a.filename)}</div><div class="todo-attachments__selected-meta">${escapeHTML(meta)}</div></div>
      <div class="todo-attachment__actions">
        <a class="btn btn--ghost" href="/attachments/${escapeHTML(a.id)}" download><svg class="lucide" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="m7 10 5 5 5-5M12 15V3"/></svg><span>${escapeHTML(t('todo.attachments.download'))}</span></a>
        <button class="btn btn--ghost" type="button" data-action="copy-link"><svg class="lucide" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg><span>${escapeHTML(t('todo.attachments.copyLink'))}</span></button>
        <button class="btn btn--ghost" type="button" data-action="copy-markdown"><svg class="lucide" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m8 6-6 6 6 6m8-12 6 6-6 6m-2-14-4 16"/></svg><span>${escapeHTML(t('todo.attachments.copyMarkdown'))}</span></button>
        ${mayInsert ? `<button class="btn btn--ghost" type="button" data-action="insert"><svg class="lucide" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h8M8 8h8M8 12h4m5 1 4 4-4 4m-5-4h9"/></svg><span>${escapeHTML(t('todo.attachments.insert'))}</span></button>` : ''}
        ${mayManage ? `<button class="btn btn--ghost" type="button" data-action="rename"${mutationActive ? ' disabled' : ''}><svg class="lucide" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m16 3 5 5M4 20l4-1L21 6l-3-3L5 16z"/></svg><span>${escapeHTML(t('todo.attachments.rename'))}</span></button><button class="btn btn--danger" type="button" data-action="delete"${mutationActive ? ' disabled' : ''}><svg class="lucide" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18M8 6V4h8v2M5 6l1 14h12l1-14M10 10v6m4-6v6"/></svg><span>${escapeHTML(t('todo.attachments.delete'))}</span></button>` : ''}
      </div>`;
}
function render(ctx: TodoAttachmentsContext): void {
  if (!isCurrent(ctx)) {
    return;
  }
  const list = el<HTMLElement>('todoAttachmentsList');
  const upload = el<HTMLInputElement>('todoAttachmentUpload');
  const uploadButton = el<HTMLButtonElement>('todoAttachmentUploadButton');
  if (!list || !upload || !uploadButton) {
    return;
  }
  const filters = el<HTMLElement>('todoAttachmentsFilters');
  if (filters) {
    filters.hidden = getAppRuntime().kind !== 'browser';
  }
  for (const control of [el<HTMLInputElement>('todoAttachmentsSearch'), el<HTMLSelectElement>('todoAttachmentsType'), el<HTMLSelectElement>('todoAttachmentsSort')]) {
    if (control) {
      control.disabled = mutationActive;
    }
  }
  const retry = el<HTMLButtonElement>('todoAttachmentsRetry');
  if (retry) {
    retry.hidden = retryAppend === null;
    retry.disabled = loading || mutationActive;
  }
  const activeSavedStory = ctx.mode === 'edit' && !!ctx.todoLocalId && !ctx.archived;
  const mayOfferUpload = loaded && activeSavedStory && serverCanUpload && admissionCapability !== null;
  upload.disabled = !mayOfferUpload || mutationActive;
  uploadButton.hidden = !mayOfferUpload;
  uploadButton.disabled = !mayOfferUpload || mutationActive;
  const columns = el<HTMLElement>('todoAttachmentsColumns');
  if (columns) {
    columns.hidden = items.length === 0;
  }
  if (!items.some((item) => item.id === selectedId)) {
    selectedId = items[0]?.id || null;
  }
  if (items.length === 0) {
    list.innerHTML = loading || searchTimer !== null || retryAppend !== null || !loaded ? '' : `<div class="todo-attachments__empty">${escapeHTML(t(search || kind ? 'todo.attachments.noMatches' : 'todo.attachments.empty'))}</div>`;
    renderSelection(ctx);
    return;
  }
  const scroll = el<HTMLElement>('todoAttachmentsScroll');
  const scrollTop = scroll?.scrollTop || 0;
  const focused = document.activeElement?.closest<HTMLElement>('[data-attachment-id]');
  const focusedId = focused?.dataset.attachmentId;
  list.innerHTML = items.map((a) => {
    const selected = a.id === selectedId;
    const uploader = a.uploader?.name || t('todo.attachments.unknownUploader');
    return `<div class="todo-attachment${selected ? ' is-selected' : ''}" data-attachment-id="${escapeHTML(a.id)}">
        <button class="todo-attachment__select" type="button" aria-pressed="${selected}">
          <span class="todo-attachment__file">${fileIcon(a.fileExtension)}<span class="todo-attachment__name" title="${escapeHTML(a.filename)}">${escapeHTML(a.filename)}</span></span>
          <span class="todo-attachment__size">${escapeHTML(formatBytes(a.sizeBytes))}</span>
          <time class="todo-attachment__date" datetime="${escapeHTML(a.uploadedAt)}" title="${escapeHTML(fullDate(a.uploadedAt))}" aria-label="${escapeHTML(fullDate(a.uploadedAt))}">${escapeHTML(formatDate(a.uploadedAt, { year: 'numeric', month: 'short', day: 'numeric' }))}</time>
          <span class="todo-attachment__uploader">${escapeHTML(uploader)}</span>
        </button>
        <button class="todo-attachment__menu-trigger" type="button" aria-label="${escapeHTML(t('todo.attachments.copyDetails'))}" aria-haspopup="menu">⋯</button>
      </div>`;
  }).join('');
  if (scroll) {
    scroll.scrollTop = scrollTop;
  }
  if (focusedId) {
    const row = Array.from(list.querySelectorAll<HTMLElement>('[data-attachment-id]')).find((element) => element.dataset.attachmentId === focusedId);
    row?.querySelector<HTMLButtonElement>('.todo-attachment__select')?.focus({ preventScroll: true });
  }
  renderSelection(ctx);
}
async function loadPage(ctx: TodoAttachmentsContext, append: boolean, preserveOnError = false): Promise<void> {
  if (!isCurrent(ctx) || loading) return;
  if (append && (!nextCursor || mutationActive)) return;
  const requestId = ++listRequestId;
  const controller = new AbortController();
  listRequestAbort = controller;
  loading = true;
  retryAppend = null;
  setStatus(t('todo.attachments.loading'));
  if (!append) {
    render(ctx);
  } else {
    const retry = el<HTMLButtonElement>('todoAttachmentsRetry');
    if (retry) {
      retry.hidden = true;
    }
  }
  const params = new URLSearchParams({ limit: '25', search, type: kind, sort });
  if (append && nextCursor) params.set('cursor', nextCursor);
  if (ctx.todoLocalId) params.set('todo', String(ctx.todoLocalId));
  try {
    const page = await apiFetch<AttachmentPage>(`/api/board/${encodeURIComponent(ctx.slug)}/attachments?${params.toString()}`, { signal: controller.signal });
    if (!isCurrent(ctx) || requestId !== listRequestId) return;
    items = append ? mergeUnique(items, page.items) : page.items;
    nextCursor = append && page.nextCursor === nextCursor ? null : page.nextCursor;
    serverCanUpload = page.canUpload;
    serverCanManage = page.canManage;
    admissionCapability = normalizeAdmissionCapability(page);
    if (admissionCapability) applyAdmissionCapability(admissionCapability);
    else clearAdmissionCapability();
    loaded = true;
    setStatus('');
  } catch (err) {
    if (!isCurrent(ctx) || requestId !== listRequestId || (err instanceof DOMException && err.name === 'AbortError')) return;
    retryAppend = append;
    const message = apiErrorMessage(err, { fallbackKey: 'todo.attachments.loadFailed' });
    if (!append && !preserveOnError) {
      items = [];
      selectedId = null;
      nextCursor = null;
      serverCanUpload = false;
      serverCanManage = false;
      admissionCapability = null;
      clearAdmissionCapability();
    }
    setStatus(message);
  } finally {
    if (isCurrent(ctx) && requestId === listRequestId) {
      listRequestAbort = null;
      loading = false;
      render(ctx);
    }
  }
}

async function refreshList(ctx: TodoAttachmentsContext): Promise<void> {
  if (!isCurrent(ctx)) return;
  cancelListRequest();
  nextCursor = null;
  await loadPage(ctx, false, true);
}

async function uploadFiles(ctx: TodoAttachmentsContext, selected: FileList): Promise<void> {
  if (!isCurrent(ctx) || !loaded || !ctx.todoLocalId || ctx.archived || !serverCanUpload || admissionCapability === null) return;
  const operation = startMutation(ctx);
  if (operation == null) return;
  const files = Array.from(selected).slice(0, 10);
  if (selected.length > files.length) showToast(t('todo.attachments.tooManyFiles', { count: files.length }));
  let uploaded = false;
  try {
    for (let i = 0; i < files.length; i++) {
      if (!isCurrent(ctx) || operation !== mutationId) return;
      setStatus(t('todo.attachments.uploading', { current: i + 1, total: files.length, name: files[i].name }));
      const form = new FormData();
      form.append('file', files[i], files[i].name);
      try {
        const created = await apiFetchForm<Attachment>(`/api/board/${encodeURIComponent(ctx.slug)}/attachments?todo=${ctx.todoLocalId}`, form, { signal: requestAbort?.signal });
        if (!isCurrent(ctx) || operation !== mutationId) return;
        if (!search && !kind && sort === 'newest') {
          items = mergeUnique([created], items);
        }
        nextCursor = null;
        loaded = true;
        uploaded = true;
        render(ctx);
      } catch (err) {
        if (!isCurrent(ctx) || operation !== mutationId || (err instanceof DOMException && err.name === 'AbortError')) return;
        showToast(apiErrorMessage(err, { fallbackKey: 'todo.attachments.uploadFailed' }));
      }
    }
    if (uploaded && isCurrent(ctx) && operation === mutationId) {
      await refreshList(ctx);
    } else if (isCurrent(ctx) && operation === mutationId) {
      setStatus('');
    }
  } finally {
    finishMutation(ctx, operation);
  }
}

async function handleAction(ctx: TodoAttachmentsContext, target: HTMLElement): Promise<void> {
  const action = target.dataset.action;
  if (!action) return;
  const a = items.find((item) => item.id === selectedId);
  if (!a || !isCurrent(ctx)) return;
  if (action === 'copy-link') {
    const origin = getAppRuntime().publicLinkOrigin().replace(/\/$/, '');
    await copyText(`${origin}/attachments/${a.id}`, t('todo.attachments.linkCopied'));
  } else if (action === 'copy-markdown') {
    await copyText(markdownFor(a), t('todo.attachments.markdownCopied'));
  } else if (action === 'insert') {
    selectTab('notes');
    if (ctx.insertNotes(markdownFor(a))) {
      showToast(t('todo.attachments.inserted'));
    } else {
      showToast(t('todo.attachments.insertFailed'));
    }
  } else if (action === 'rename' && !ctx.archived && ctx.mode === 'edit') {
    const filename = await showPromptDialog({
      title: t('todo.attachments.renameTitle'), label: t('todo.attachments.filename'),
      initialValue: a.filename, confirmLabel: t('common.save'), maxLength: 255,
    });
    if (filename == null || filename === a.filename || !isCurrent(ctx)) return;
    const operation = startMutation(ctx);
    if (operation == null) return;
    try {
      const updated = await apiFetch<Attachment>(`/api/attachments/${a.id}`, { method: 'PATCH', body: JSON.stringify({ filename }), signal: requestAbort?.signal });
      if (!isCurrent(ctx) || operation !== mutationId) return;
      items = items.map((item) => item.id === updated.id ? updated : item);
      render(ctx);
      showToast(t('todo.attachments.renamed'));
      if (search || kind) {
        await refreshList(ctx);
      }
    } catch (err) {
      if (isCurrent(ctx)) showToast(apiErrorMessage(err, { fallbackKey: 'todo.attachments.renameFailed' }));
    } finally {
      finishMutation(ctx, operation);
    }
  } else if (action === 'delete' && !ctx.archived && ctx.mode === 'edit') {
    const confirmed = await showConfirmDialog(
      t('todo.attachments.deleteMessage', { name: a.filename }),
      t('todo.attachments.deleteTitle'), t('todo.attachments.delete'), 'danger',
    );
    if (!confirmed || !isCurrent(ctx)) return;
    const operation = startMutation(ctx);
    if (operation == null) return;
    try {
      await apiFetch(`/api/attachments/${a.id}`, { method: 'DELETE', signal: requestAbort?.signal });
      if (!isCurrent(ctx) || operation !== mutationId) return;
      items = items.filter((item) => item.id !== a.id);
      render(ctx);
      showToast(t('todo.attachments.deleted'));
      await refreshList(ctx);
    } catch (err) {
      if (isCurrent(ctx)) showToast(apiErrorMessage(err, { fallbackKey: 'todo.attachments.deleteFailed' }));
    } finally {
      finishMutation(ctx, operation);
    }
  }
}

function bind(): void {
  if (bound) return;
  bound = true;
  el<HTMLButtonElement>('todoNotesTab')?.addEventListener('click', () => selectTab('notes'));
  el<HTMLButtonElement>('todoAttachmentsTab')?.addEventListener('click', () => selectTab('attachments'));
  el<HTMLElement>('todoContentTabs')?.addEventListener('keydown', (event) => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    const notes = el<HTMLButtonElement>('todoNotesTab');
    const attachments = el<HTMLButtonElement>('todoAttachmentsTab');
    if (!notes || !attachments) return;
    event.preventDefault();
    const notesNext = event.key === 'Home' || (event.key !== 'End' && document.activeElement === attachments);
    const target = notesNext ? notes : attachments;
    selectTab(target === notes ? 'notes' : 'attachments');
    target.focus();
  });
  el<HTMLInputElement>('todoAttachmentsSearch')?.addEventListener('input', () => changeQuery(true));
  el<HTMLSelectElement>('todoAttachmentsType')?.addEventListener('change', () => changeQuery(false));
  el<HTMLSelectElement>('todoAttachmentsSort')?.addEventListener('change', () => changeQuery(false));
  el<HTMLElement>('todoAttachmentsScroll')?.addEventListener('scroll', () => {
    closeMenu();
    const scroll = el<HTMLElement>('todoAttachmentsScroll');
    if (active && attachmentTabOpen() && scroll && nextCursor && retryAppend === null && scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight <= 80) {
      void loadPage(active, true);
    }
  });
  el<HTMLButtonElement>('todoAttachmentsRetry')?.addEventListener('click', () => {
    if (active && retryAppend !== null && attachmentTabOpen() && !mutationActive) {
      void loadPage(active, retryAppend);
    }
  });
  el<HTMLButtonElement>('todoAttachmentUploadButton')?.addEventListener('click', () => {
    const input = el<HTMLInputElement>('todoAttachmentUpload');
    if (active && input && !input.disabled) input.click();
  });
  el<HTMLInputElement>('todoAttachmentUpload')?.addEventListener('change', (event) => {
    const input = event.currentTarget as HTMLInputElement;
    if (active && input.files?.length) void uploadFiles(active, input.files);
    input.value = '';
  });
  el<HTMLElement>('todoAttachmentsList')?.addEventListener('click', (event) => {
    const row = (event.target as HTMLElement).closest<HTMLElement>('[data-attachment-id]');
    const id = row?.dataset.attachmentId;
    if (!id) {
      return;
    }
    const trigger = (event.target as HTMLElement).closest('.todo-attachment__menu-trigger');
    if (trigger) {
      const rect = trigger.getBoundingClientRect();
      openMenu(id, rect.left, rect.bottom);
    } else {
      selectAttachment(id);
    }
  });
  el<HTMLElement>('todoAttachmentsList')?.addEventListener('contextmenu', (event) => {
    const row = (event.target as HTMLElement).closest<HTMLElement>('[data-attachment-id]');
    const id = row?.dataset.attachmentId;
    if (id) {
      event.preventDefault();
      openMenu(id, event.clientX, event.clientY);
    }
  });
  el<HTMLElement>('todoAttachmentsSelection')?.addEventListener('click', (event) => {
    const target = (event.target as HTMLElement).closest<HTMLElement>('[data-action]');
    if (active && target) {
      void handleAction(active, target);
    }
  });
  el<HTMLButtonElement>('todoAttachmentsCopyDetails')?.addEventListener('click', () => {
    const a = items.find((item) => item.id === menuId);
    closeMenu();
    if (!a || !active || !isCurrent(active)) {
      return;
    }
    const details = [
      `${t('todo.attachments.filename')}: ${a.filename}`,
      `${t('todo.attachments.size')}: ${formatBytes(a.sizeBytes)}`,
      `${t('todo.attachments.date')}: ${fullDate(a.uploadedAt)}`,
      `${t('todo.attachments.uploader')}: ${a.uploader?.name || t('todo.attachments.unknownUploader')}`,
    ].join('\n');
    void copyText(details, t('todo.attachments.detailsCopied'));
  });
  document.addEventListener('pointerdown', (event) => {
    if (menuId && !(event.target as HTMLElement).closest('#todoAttachmentsMenu')) {
      closeMenu();
    }
  });
  el<HTMLElement>('todoAttachmentsPanel')?.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && menuId) {
      event.preventDefault();
      event.stopPropagation();
      closeMenu();
    }
  });
}

export function configureTodoAttachments(ctx: TodoAttachmentsContext | null): void {
  bind();
  clearSearchTimer();
  closeMenu();
  cancelListRequest();
  requestAbort?.abort();
  requestAbort = new AbortController();
  mutationId++;
  mutationActive = false;
  active = ctx;
  loaded = false;
  loading = false;
  items = [];
  selectedId = null;
  search = '';
  kind = '';
  sort = 'newest';
  retryAppend = null;
  nextCursor = null;
  serverCanUpload = false;
  serverCanManage = false;
  admissionCapability = null;
  const tabs = el<HTMLElement>('todoContentTabs');
  const list = el<HTMLElement>('todoAttachmentsList');
  const upload = el<HTMLInputElement>('todoAttachmentUpload');
  const uploadButton = el<HTMLButtonElement>('todoAttachmentUploadButton');
  if (list) {
    list.replaceChildren();
  }
  el<HTMLElement>('todoAttachmentsSelection')?.replaceChildren();
  for (const id of ['todoAttachmentsFilters', 'todoAttachmentsColumns', 'todoAttachmentsRetry']) {
    const node = el(id);
    if (node) {
      node.hidden = true;
    }
  }
  for (const id of ['todoAttachmentsSearch', 'todoAttachmentsType', 'todoAttachmentsSort']) {
    const control = el<HTMLInputElement | HTMLSelectElement>(id);
    if (control) {
      control.value = id === 'todoAttachmentsSort' ? 'newest' : '';
    }
  }
  const scroll = el<HTMLElement>('todoAttachmentsScroll');
  if (scroll) {
    scroll.scrollTop = 0;
  }
  if (upload) { upload.value = ''; upload.disabled = true; }
  if (uploadButton) { uploadButton.hidden = true; uploadButton.disabled = true; }
  clearAdmissionCapability();
  setStatus('');
  selectTab('notes');
  if (tabs) tabs.hidden = !ctx;
  if (!ctx) return;
  if (getAppRuntime().kind !== 'browser') {
    const panel = el<HTMLElement>('todoAttachmentsPanel');
    if (uploadButton) uploadButton.hidden = true;
    if (panel && list) list.innerHTML = `<div class="todo-attachments__empty">${escapeHTML(t('todo.attachments.nativeUnsupported'))}</div>`;
    loaded = true;
    return;
  }
}

export function resetTodoAttachments(): void {
  configureTodoAttachments(null);
}

export function refreshTodoAttachmentsLocale(): void {
  if (!active || getAppRuntime().kind !== 'browser' || (!loaded && !attachmentTabOpen())) {
    return;
  }
  if (admissionCapability) {
    applyAdmissionCapability(admissionCapability);
  }
  render(active);
}
