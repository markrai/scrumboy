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

type AttachmentQuery = {
  search: string;
  kind: string;
  sort: string;
};

type AttachmentQueryEntry = {
  query: AttachmentQuery;
  ids: string[];
  nextCursor: string | null;
  complete: boolean;
  seenCursors: string[];
  restartRequired: boolean;
  mutationEpoch: number;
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
let tabActive = false;
let provisional = false;
let mutationEpoch = 0;
let revealSelectedPanel = false;
let requiredReconciliation = false;
let mutationNeedsReconciliation = false;

const MAX_METADATA_ENTRIES = 1000;
const MAX_QUERY_ENTRIES = 24;
const MAX_POST_DELETE_CONTINUATIONS = 2;
const MAX_ATTACHMENT_FILENAME_BYTES = 255;
const utf8Encoder = new TextEncoder();
const metadataCache = new Map<string, Attachment>();
const queryCache = new Map<string, AttachmentQueryEntry>();
const imageExtensions = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'tif', 'tiff', 'avif', 'heic']);
const documentExtensions = new Set(['txt', 'md', 'csv', 'pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'odt', 'ods', 'odp', 'rtf']);
const archiveExtensions = new Set(['zip', '7z', 'rar', 'tar', 'gz', 'bz2', 'xz']);

function splitAttachmentFilename(filename: string): { stem: string; suffix: string } {
  const extensionStart = filename.lastIndexOf('.');
  if (extensionStart < 0) return { stem: filename, suffix: '' };
  return { stem: filename.slice(0, extensionStart), suffix: filename.slice(extensionStart) };
}

function trimUnicodeSpace(value: string): string {
  return value.replace(/^\p{White_Space}+|\p{White_Space}+$/gu, '');
}

function isUnsafeAttachmentFilename(value: string): boolean {
  for (const character of value) {
    const codePoint = character.codePointAt(0) ?? 0;
    if (character === '/' || character === '\\' || codePoint === 0 || codePoint <= 0x1f ||
        (codePoint >= 0x7f && codePoint <= 0x9f) || codePoint === 0x061c ||
        codePoint === 0x200e || codePoint === 0x200f ||
        (codePoint >= 0x202a && codePoint <= 0x202e) ||
        (codePoint >= 0x2066 && codePoint <= 0x2069)) {
      return true;
    }
  }
  return false;
}

function attachmentRenameFilename(stem: string, suffix: string, currentFilename: string): string | null {
  if (trimUnicodeSpace(stem.normalize('NFC')) === '') return null;
  const filename = trimUnicodeSpace(`${stem}${suffix}`.normalize('NFC'));
  if (filename === '' || filename === '.' || filename === '..' || filename === currentFilename ||
      splitAttachmentFilename(filename).suffix !== suffix ||
      utf8Encoder.encode(filename).byteLength > MAX_ATTACHMENT_FILENAME_BYTES ||
      isUnsafeAttachmentFilename(filename)) {
    return null;
  }
  return filename;
}

function el<T extends HTMLElement>(id: string): T | null {
  return document.getElementById(id) as T | null;
}

function isCurrent(ctx: TodoAttachmentsContext): boolean {
  return active === ctx && getSlug() === ctx.slug && Number(getBoard()?.project?.id) === ctx.projectId && Number(getUser()?.id) === ctx.userId;
}

function currentQuery(): AttachmentQuery {
  return { search, kind, sort };
}

function queryKey(query = currentQuery()): string {
  return JSON.stringify([query.search, query.kind, query.sort]);
}

function touchQueryEntry(key: string, entry: AttachmentQueryEntry): void {
  queryCache.delete(key);
  queryCache.set(key, entry);
  while (queryCache.size > MAX_QUERY_ENTRIES) {
    const oldest = queryCache.keys().next().value as string | undefined;
    if (oldest === undefined) break;
    invalidateQueryEntry(oldest);
  }
}

function entryHasMetadata(entry: AttachmentQueryEntry): boolean {
  return entry.ids.every((id) => metadataCache.has(id));
}

function invalidateQueryEntry(key: string): void {
  if (!queryCache.delete(key)) return;
  if (active && key === queryKey()) requiredReconciliation = true;
}

function cachedQuery(key: string): AttachmentQueryEntry | null {
  const entry = queryCache.get(key);
  if (!entry) return null;
  if (entry.mutationEpoch !== mutationEpoch || !entryHasMetadata(entry)) {
    invalidateQueryEntry(key);
    return null;
  }
  touchQueryEntry(key, entry);
  return entry;
}

function resetCache(): void {
  metadataCache.clear();
  queryCache.clear();
  mutationEpoch = 0;
  requiredReconciliation = false;
}

function advanceMutationEpoch(): void {
  mutationEpoch++;
  for (const entry of queryCache.values()) entry.mutationEpoch = mutationEpoch;
}

function evictMetadata(id: string): void {
  metadataCache.delete(id);
  for (const [key, entry] of Array.from(queryCache.entries())) {
    if (entry.ids.includes(id)) invalidateQueryEntry(key);
  }
}

function reconcileObservedAuthoritativeMetadata(values: Attachment[]): void {
  const canonicalKey = queryKey({ search: '', kind: '', sort: 'newest' });
  const canonical = queryCache.get(canonicalKey);
  if (canonical?.complete && values.some((attachment) => !canonical.ids.includes(attachment.id))) {
    for (const key of Array.from(queryCache.keys())) invalidateQueryEntry(key);
    return;
  }

  let filenameChanged = false;
  let classificationChanged = false;
  let orderingChanged = false;
  for (const attachment of values) {
    const previous = metadataCache.get(attachment.id);
    if (!previous) continue;
    filenameChanged ||= previous.filename !== attachment.filename;
    classificationChanged ||= previous.fileExtension !== attachment.fileExtension;
    orderingChanged ||= previous.uploadedAt !== attachment.uploadedAt;
  }
  if (!filenameChanged && !classificationChanged && !orderingChanged) return;
  for (const [key, entry] of Array.from(queryCache.entries())) {
    if (orderingChanged || (filenameChanged && entry.query.search) || (classificationChanged && entry.query.kind)) {
      invalidateQueryEntry(key);
    }
  }
}

function cacheMetadata(values: Attachment[], protectedIds: Iterable<string> = []): void {
  const protectedSet = new Set(protectedIds);
  for (const attachment of values) {
    metadataCache.delete(attachment.id);
    metadataCache.set(attachment.id, attachment);
    protectedSet.add(attachment.id);
  }
  while (metadataCache.size > MAX_METADATA_ENTRIES) {
    let oldest = Array.from(metadataCache.keys()).find((id) => !protectedSet.has(id));
    if (oldest === undefined) oldest = metadataCache.keys().next().value as string | undefined;
    if (oldest === undefined) break;
    evictMetadata(oldest);
  }
}

function itemsForEntry(entry: AttachmentQueryEntry): Attachment[] | null {
  const resolved: Attachment[] = [];
  for (const id of entry.ids) {
    const attachment = metadataCache.get(id);
    if (!attachment) return null;
    resolved.push(attachment);
  }
  return resolved;
}

function mergeIds(first: string[], second: string[]): string[] {
  return Array.from(new Set([...first, ...second]));
}

function isASCII(value: string): boolean {
  return /^[\x00-\x7f]*$/.test(value);
}

function matchesKind(attachment: Attachment, filter: string): boolean {
  const extension = attachment.fileExtension.toLowerCase();
  if (filter === 'images') return imageExtensions.has(extension);
  if (filter === 'documents') return documentExtensions.has(extension);
  if (filter === 'archives') return archiveExtensions.has(extension);
  if (filter === 'other') return !imageExtensions.has(extension) && !documentExtensions.has(extension) && !archiveExtensions.has(extension);
  return true;
}

function compareAttachments(a: Attachment, b: Attachment, order: string): number {
  const aTime = Date.parse(a.uploadedAt);
  const bTime = Date.parse(b.uploadedAt);
  let comparison = Number.isFinite(aTime) && Number.isFinite(bTime)
    ? Math.sign(aTime - bTime)
    : (a.uploadedAt < b.uploadedAt ? -1 : a.uploadedAt > b.uploadedAt ? 1 : 0);
  if (comparison === 0) comparison = a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  return order === 'oldest' ? comparison : -comparison;
}

function safelyMatchesSearch(attachment: Attachment, value: string): boolean {
  if (!value) return true;
  if (!isASCII(value) || !isASCII(attachment.filename)) return false;
  return attachment.filename.trim().toLowerCase().includes(value.toLowerCase());
}

function derivedIds(query: AttachmentQuery, values: Iterable<Attachment>): string[] {
  return Array.from(values)
    .filter((attachment) => matchesKind(attachment, query.kind) && safelyMatchesSearch(attachment, query.search))
    .sort((a, b) => compareAttachments(a, b, query.sort))
    .map((attachment) => attachment.id);
}

function completeUnfilteredEntry(): AttachmentQueryEntry | null {
  return cachedQuery(queryKey({ search: '', kind: '', sort: 'newest' }));
}

function localCompleteEntry(query: AttachmentQuery): AttachmentQueryEntry | null {
  const canonical = completeUnfilteredEntry();
  if (!canonical?.complete) return null;
  const canonicalItems = itemsForEntry(canonical);
  if (!canonicalItems) return null;
  if (query.search && (!isASCII(query.search) || canonicalItems.some((attachment) => !isASCII(attachment.filename)))) return null;
  const authoritativeOrder = query.sort === 'oldest' ? [...canonical.ids].reverse() : canonical.ids;
  const ids = authoritativeOrder.filter((id) => {
    const attachment = metadataCache.get(id);
    return attachment && matchesKind(attachment, query.kind) && safelyMatchesSearch(attachment, query.search);
  });
  return { query, ids, nextCursor: null, complete: true, seenCursors: [], restartRequired: false, mutationEpoch };
}

function applyEntry(entry: AttachmentQueryEntry, isProvisional = false): boolean {
  const resolved = itemsForEntry(entry);
  if (!resolved) {
    requiredReconciliation = true;
    loaded = false;
    provisional = true;
    return false;
  }
  items = resolved;
  nextCursor = entry.nextCursor;
  loaded = !isProvisional;
  provisional = isProvisional;
  retryAppend = entry.restartRequired ? false : null;
  if (selectedId && !entry.ids.includes(selectedId)) selectedId = null;
  return true;
}

function setStatus(message: string): void {
  const status = el<HTMLElement>('todoAttachmentsStatus');
  if (status) status.textContent = message;
}

function clearAdmissionCapability(): void {
  el<HTMLInputElement>('todoAttachmentUpload')?.removeAttribute('accept');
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
  if (!input) return;
  if (capability.admissionPolicy === 'unrestricted') {
    input.removeAttribute('accept');
  } else {
    input.accept = capability.supportedExtensions.map((extension) => `.${extension}`).join(',');
  }
}

function cancelListRequest(): void {
  listRequestId++;
  listRequestAbort?.abort();
  listRequestAbort = null;
  loading = false;
}

function startMutation(ctx: TodoAttachmentsContext): number | null {
  if (!isCurrent(ctx) || mutationActive) return null;
  const current = cachedQuery(queryKey());
  mutationNeedsReconciliation = provisional || requiredReconciliation || !current || current.restartRequired;
  clearSearchTimer();
  closeMenu();
  cancelListRequest();
  advanceMutationEpoch();
  setStatus('');
  mutationActive = true;
  const id = ++mutationId;
  render(ctx);
  return id;
}

function finishMutation(ctx: TodoAttachmentsContext, id: number): void {
  if (!isCurrent(ctx) || id !== mutationId) return;
  mutationActive = false;
  const reconcile = mutationNeedsReconciliation || requiredReconciliation;
  mutationNeedsReconciliation = false;
  render(ctx);
  if (reconcile) requestAuthoritativeReconciliation(ctx);
}

function requestAuthoritativeReconciliation(ctx: TodoAttachmentsContext): void {
  if (!isCurrent(ctx)) return;
  requiredReconciliation = true;
  if (!attachmentTabOpen() || mutationActive || loading) return;
  queryCache.delete(queryKey());
  loaded = false;
  provisional = true;
  retryAppend = null;
  setStatus(t('todo.attachments.loading'));
  render(ctx);
  void loadPage(ctx, false, true);
}

function applyCurrentCachedEntry(ctx: TodoAttachmentsContext): void {
  const entry = cachedQuery(queryKey());
  if (!entry || !applyEntry(entry)) {
    requestAuthoritativeReconciliation(ctx);
    return;
  }
  setStatus(entry.restartRequired ? t('todo.attachments.loadFailed') : '');
  render(ctx);
}

function reconcileUploadedAttachment(ctx: TodoAttachmentsContext, attachment: Attachment): void {
  const current = cachedQuery(queryKey());
  cacheMetadata([attachment], current?.ids ?? []);
  for (const [key, entry] of Array.from(queryCache.entries())) {
    if (entry.query.search) {
      invalidateQueryEntry(key);
      continue;
    }
    if (!matchesKind(attachment, entry.query.kind) || entry.ids.includes(attachment.id)) continue;
    if (entry.query.sort === 'oldest' && !entry.complete) {
      invalidateQueryEntry(key);
      continue;
    }
    const ids = entry.query.sort === 'oldest'
      ? [...entry.ids, attachment.id]
      : [attachment.id, ...entry.ids];
    touchQueryEntry(key, { ...entry, ids });
  }
  if (!currentQuery().search) applyCurrentCachedEntry(ctx);
}

function reconcileRenamedAttachment(ctx: TodoAttachmentsContext, attachment: Attachment): void {
  const current = cachedQuery(queryKey());
  cacheMetadata([attachment], current?.ids ?? []);
  for (const [key, entry] of Array.from(queryCache.entries())) {
    if (entry.query.search) invalidateQueryEntry(key);
  }
  items = items.map((item) => item.id === attachment.id ? attachment : item);
  if (!currentQuery().search) applyCurrentCachedEntry(ctx);
}

function reconcileDeletedAttachment(ctx: TodoAttachmentsContext, id: string): void {
  for (const [key, entry] of Array.from(queryCache.entries())) {
    if (!entry.ids.includes(id)) continue;
    touchQueryEntry(key, { ...entry, ids: entry.ids.filter((entryId) => entryId !== id) });
  }
  metadataCache.delete(id);
  items = items.filter((item) => item.id !== id);
  if (selectedId === id) selectedId = null;
  applyCurrentCachedEntry(ctx);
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
function selectAttachment(id: string, toggle: boolean): void {
  if (!active || !isCurrent(active) || !items.some((item) => item.id === id)) return;
  closeMenu();
  selectedId = toggle && selectedId === id ? null : id;
  revealSelectedPanel = selectedId === id;
  render(active);
}
function openMenu(id: string, x: number, y: number): void {
  selectAttachment(id, false);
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
  return tabActive;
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
  retryAppend = null;
  const scroll = el<HTMLElement>('todoAttachmentsScroll');
  if (scroll) {
    scroll.scrollTop = 0;
  }
  const query = currentQuery();
  const key = queryKey(query);
  const exact = cachedQuery(key);
  if (exact) {
    if (!applyEntry(exact)) {
      requestAuthoritativeReconciliation(ctx);
      return;
    }
    requiredReconciliation = exact.restartRequired;
    setStatus(exact.restartRequired ? t('todo.attachments.loadFailed') : '');
    render(ctx);
    return;
  }
  const local = localCompleteEntry(query);
  if (local) {
    touchQueryEntry(key, local);
    applyEntry(local);
    requiredReconciliation = false;
    setStatus('');
    render(ctx);
    return;
  }
  applyEntry({ query, ids: derivedIds(query, metadataCache.values()), nextCursor: null, complete: false, seenCursors: [], restartRequired: false, mutationEpoch }, true);
  requiredReconciliation = true;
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
function renderActions(ctx: TodoAttachmentsContext, a: Attachment): string {
  const activeSavedStory = ctx.mode === 'edit' && !!ctx.todoLocalId && !ctx.archived;
  const mayManage = !provisional && activeSavedStory && serverCanManage && ctx.role.toLowerCase() === 'maintainer';
  const mayInsert = !ctx.archived && ctx.canEditNotes;
  const meta = t('todo.attachments.meta', { size: formatBytes(a.sizeBytes), date: fullDate(a.uploadedAt), uploader: a.uploader?.name || t('todo.attachments.unknownUploader') });
  return `<div class="todo-attachment__panel" id="todoAttachmentActions-${escapeHTML(a.id)}">
      <div class="todo-attachments__selected-meta">${escapeHTML(meta)}</div>
      <div class="todo-attachment__actions">
        <a class="btn btn--ghost" href="/attachments/${escapeHTML(a.id)}" download><svg class="lucide" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="m7 10 5 5 5-5M12 15V3"/></svg><span>${escapeHTML(t('todo.attachments.download'))}</span></a>
        <button class="btn btn--ghost" type="button" data-action="copy-link"><svg class="lucide" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg><span>${escapeHTML(t('todo.attachments.copyLink'))}</span></button>
        <button class="btn btn--ghost" type="button" data-action="copy-markdown"><svg class="lucide" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m8 6-6 6 6 6m8-12 6 6-6 6m-2-14-4 16"/></svg><span>${escapeHTML(t('todo.attachments.copyMarkdown'))}</span></button>
        ${mayInsert ? `<button class="btn btn--ghost" type="button" data-action="insert"><svg class="lucide" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h8M8 8h8M8 12h4m5 1 4 4-4 4m-5-4h9"/></svg><span>${escapeHTML(t('todo.attachments.insert'))}</span></button>` : ''}
        ${mayManage ? `<button class="btn btn--ghost" type="button" data-action="rename"${mutationActive ? ' disabled' : ''}><svg class="lucide" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m16 3 5 5M4 20l4-1L21 6l-3-3L5 16z"/></svg><span>${escapeHTML(t('todo.attachments.rename'))}</span></button><button class="btn btn--danger" type="button" data-action="delete"${mutationActive ? ' disabled' : ''}><svg class="lucide" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18M8 6V4h8v2M5 6l1 14h12l1-14M10 10v6m4-6v6"/></svg><span>${escapeHTML(t('todo.attachments.delete'))}</span></button>` : ''}
      </div>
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
  if (selectedId && !items.some((item) => item.id === selectedId)) selectedId = null;
  if (items.length === 0) {
    list.innerHTML = loading || searchTimer !== null || retryAppend !== null || !loaded || provisional ? '' : `<div class="todo-attachments__empty">${escapeHTML(t(search || kind ? 'todo.attachments.noMatches' : 'todo.attachments.empty'))}</div>`;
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
        <div class="todo-attachment__row">
          <button class="todo-attachment__select" type="button" aria-expanded="${selected}" aria-controls="todoAttachmentActions-${escapeHTML(a.id)}">
            <span class="todo-attachment__file">${fileIcon(a.fileExtension)}<span class="todo-attachment__name" title="${escapeHTML(a.filename)}">${escapeHTML(a.filename)}</span></span>
            <span class="todo-attachment__size">${escapeHTML(formatBytes(a.sizeBytes))}</span>
            <time class="todo-attachment__date" datetime="${escapeHTML(a.uploadedAt)}" title="${escapeHTML(fullDate(a.uploadedAt))}" aria-label="${escapeHTML(fullDate(a.uploadedAt))}">${escapeHTML(formatDate(a.uploadedAt, { year: 'numeric', month: 'short', day: 'numeric' }))}</time>
            <span class="todo-attachment__uploader">${escapeHTML(uploader)}</span>
          </button>
          <button class="todo-attachment__menu-trigger" type="button" aria-label="${escapeHTML(t('todo.attachments.copyDetails'))}" aria-haspopup="menu">⋯</button>
        </div>
        ${selected ? renderActions(ctx, a) : ''}
      </div>`;
  }).join('');
  if (scroll) {
    scroll.scrollTop = scrollTop;
  }
  if (focusedId) {
    const row = Array.from(list.querySelectorAll<HTMLElement>('[data-attachment-id]')).find((element) => element.dataset.attachmentId === focusedId);
    row?.querySelector<HTMLButtonElement>('.todo-attachment__select')?.focus({ preventScroll: true });
  }
  if (revealSelectedPanel && selectedId && scroll) {
    revealSelectedPanel = false;
    const panel = document.getElementById(`todoAttachmentActions-${selectedId}`);
    if (panel) {
      const panelRect = panel.getBoundingClientRect();
      const scrollRect = scroll.getBoundingClientRect();
      if (panelRect.top < scrollRect.top || panelRect.bottom > scrollRect.bottom) {
        panel.scrollIntoView({ block: 'nearest' });
      }
    }
  }
}
async function loadPage(ctx: TodoAttachmentsContext, append: boolean, preserveOnError = false, allowDuringMutation = false): Promise<void> {
  if (!isCurrent(ctx) || loading) return;
  const query = currentQuery();
  const key = queryKey(query);
  const existing = cachedQuery(key);
  if (append && ((!allowDuringMutation && mutationActive) || existing?.restartRequired)) return;
  if (append && !existing) {
    requestAuthoritativeReconciliation(ctx);
    return;
  }
  const cursor = append ? existing?.nextCursor ?? null : null;
  if (append && !cursor) return;
  const requestId = ++listRequestId;
  const requestEpoch = mutationEpoch;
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
  const params = new URLSearchParams({ limit: '25', search: query.search, type: query.kind, sort: query.sort });
  if (append && cursor) params.set('cursor', cursor);
  if (ctx.todoLocalId) params.set('todo', String(ctx.todoLocalId));
  try {
    const page = await apiFetch<AttachmentPage>(`/api/board/${encodeURIComponent(ctx.slug)}/attachments?${params.toString()}`, { signal: controller.signal });
    if (!isCurrent(ctx) || requestId !== listRequestId || requestEpoch !== mutationEpoch || key !== queryKey()) return;
    reconcileObservedAuthoritativeMetadata(page.items);
    cacheMetadata(page.items, append ? existing?.ids ?? [] : []);
    if (append && !queryCache.has(key)) {
      requiredReconciliation = true;
      provisional = true;
      retryAppend = false;
      setStatus(t('todo.attachments.loadFailed'));
      return;
    }
    const pageIds = page.items.map((attachment) => attachment.id);
    const ids = append ? mergeIds(existing?.ids ?? [], pageIds) : pageIds;
    if (!ids.every((id) => metadataCache.has(id))) {
      invalidateQueryEntry(key);
      requiredReconciliation = true;
      provisional = true;
      retryAppend = false;
      setStatus(t('todo.attachments.loadFailed'));
      return;
    }
    const seenCursors = append && cursor
      ? Array.from(new Set([...(existing?.seenCursors ?? []), cursor]))
      : [];
    const noProgress = !!(append && page.nextCursor && (
      page.nextCursor === cursor ||
      seenCursors.includes(page.nextCursor) ||
      ids.length === (existing?.ids.length ?? 0)
    ));
    const entry: AttachmentQueryEntry = {
      query,
      ids,
      nextCursor: page.nextCursor,
      complete: page.nextCursor === null && !noProgress,
      seenCursors,
      restartRequired: noProgress,
      mutationEpoch,
    };
    touchQueryEntry(key, entry);
    if (!query.search && !query.kind && entry.complete) {
      const canonicalQuery = { search: '', kind: '', sort: 'newest' };
      const canonicalKey = queryKey(canonicalQuery);
      const canonical = query.sort === 'oldest'
        ? { ...entry, query: canonicalQuery, ids: [...entry.ids].reverse(), seenCursors: [] }
        : entry;
      touchQueryEntry(canonicalKey, canonical);
    }
    if (!applyEntry(entry)) {
      retryAppend = false;
      setStatus(t('todo.attachments.loadFailed'));
      return;
    }
    serverCanUpload = page.canUpload;
    serverCanManage = page.canManage;
    admissionCapability = normalizeAdmissionCapability(page);
    if (admissionCapability) applyAdmissionCapability(admissionCapability);
    else clearAdmissionCapability();
    if (!append) requiredReconciliation = false;
    if (noProgress) requiredReconciliation = true;
    setStatus(noProgress ? t('todo.attachments.loadFailed') : '');
  } catch (err) {
    if (!isCurrent(ctx) || requestId !== listRequestId || requestEpoch !== mutationEpoch || key !== queryKey() || (err instanceof DOMException && err.name === 'AbortError')) return;
    retryAppend = append;
    if (!append) requiredReconciliation = true;
    const message = apiErrorMessage(err, { fallbackKey: 'todo.attachments.loadFailed' });
    if (!append && !preserveOnError && !provisional) {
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

async function uploadFiles(ctx: TodoAttachmentsContext, selected: FileList): Promise<void> {
  if (!isCurrent(ctx) || !loaded || !ctx.todoLocalId || ctx.archived || !serverCanUpload || admissionCapability === null) return;
  const operation = startMutation(ctx);
  if (operation == null) return;
  const files = Array.from(selected).slice(0, 10);
  if (selected.length > files.length) showToast(t('todo.attachments.tooManyFiles', { count: files.length }));
  try {
    for (let i = 0; i < files.length; i++) {
      if (!isCurrent(ctx) || operation !== mutationId) return;
      setStatus(t('todo.attachments.uploading', { current: i + 1, total: files.length, name: files[i].name }));
      const form = new FormData();
      form.append('file', files[i], files[i].name);
      try {
        const created = await apiFetchForm<Attachment>(`/api/board/${encodeURIComponent(ctx.slug)}/attachments?todo=${ctx.todoLocalId}`, form, { signal: requestAbort?.signal });
        if (!isCurrent(ctx) || operation !== mutationId) return;
        reconcileUploadedAttachment(ctx, created);
      } catch (err) {
        if (!isCurrent(ctx) || operation !== mutationId || (err instanceof DOMException && err.name === 'AbortError')) return;
        showToast(apiErrorMessage(err, { fallbackKey: 'todo.attachments.uploadFailed' }));
      }
    }
    if (isCurrent(ctx) && operation === mutationId) {
      setStatus('');
    }
  } finally {
    finishMutation(ctx, operation);
  }
}

async function ensureAccessiblePaginationAfterDelete(ctx: TodoAttachmentsContext, operation: number): Promise<void> {
  const scroll = el<HTMLElement>('todoAttachmentsScroll');
  if (!scroll || !attachmentTabOpen()) return;
  for (let remaining = MAX_POST_DELETE_CONTINUATIONS; remaining > 0; remaining--) {
    if (!isCurrent(ctx) || operation !== mutationId || !nextCursor || retryAppend !== null) return;
    if (scroll.scrollHeight > scroll.clientHeight + 1) return;
    const cursor = nextCursor;
    const count = items.length;
    await loadPage(ctx, true, true, true);
    if (nextCursor === cursor && items.length === count) return;
  }
  if (isCurrent(ctx) && operation === mutationId && nextCursor && retryAppend === null && scroll.scrollHeight <= scroll.clientHeight + 1) {
    retryAppend = true;
    render(ctx);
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
    if (ctx.insertNotes(markdownFor(a))) {
      showToast(t('todo.attachments.inserted'));
    } else {
      showToast(t('todo.attachments.insertFailed'));
    }
  } else if (action === 'rename' && !ctx.archived && ctx.mode === 'edit') {
    const { stem, suffix } = splitAttachmentFilename(a.filename);
    const nextStem = await showPromptDialog({
      title: t('todo.attachments.renameTitle'), label: t('todo.attachments.filename'),
      initialValue: stem, suffix, confirmLabel: t('common.save'), maxLength: MAX_ATTACHMENT_FILENAME_BYTES,
      validate: (value) => attachmentRenameFilename(value, suffix, a.filename) !== null,
    });
    if (nextStem == null || !isCurrent(ctx)) return;
    const filename = attachmentRenameFilename(nextStem, suffix, a.filename);
    if (filename == null) return;
    const operation = startMutation(ctx);
    if (operation == null) return;
    try {
      const updated = await apiFetch<Attachment>(`/api/attachments/${a.id}`, { method: 'PATCH', body: JSON.stringify({ filename }), signal: requestAbort?.signal });
      if (!isCurrent(ctx) || operation !== mutationId) return;
      reconcileRenamedAttachment(ctx, updated);
      showToast(t('todo.attachments.renamed'));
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
      reconcileDeletedAttachment(ctx, a.id);
      showToast(t('todo.attachments.deleted'));
      await ensureAccessiblePaginationAfterDelete(ctx, operation);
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
    const eventTarget = event.target as HTMLElement;
    const action = eventTarget.closest<HTMLElement>('[data-action]');
    if (active && action) {
      void handleAction(active, action);
      return;
    }
    if (eventTarget.closest('.todo-attachment__panel')) return;
    const row = eventTarget.closest<HTMLElement>('[data-attachment-id]');
    const id = row?.dataset.attachmentId;
    if (!id) {
      return;
    }
    const trigger = eventTarget.closest<HTMLElement>('.todo-attachment__menu-trigger');
    if (trigger) {
      const rect = trigger.getBoundingClientRect();
      openMenu(id, rect.left, rect.bottom);
    } else {
      selectAttachment(id, true);
    }
  });
  el<HTMLElement>('todoAttachmentsList')?.addEventListener('contextmenu', (event) => {
    const eventTarget = event.target as HTMLElement;
    if (eventTarget.closest('.todo-attachment__panel')) return;
    const row = eventTarget.closest<HTMLElement>('[data-attachment-id]');
    const id = row?.dataset.attachmentId;
    if (id) {
      event.preventDefault();
      openMenu(id, event.clientX, event.clientY);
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
  mutationNeedsReconciliation = false;
  active = ctx;
  tabActive = false;
  loaded = false;
  loading = false;
  provisional = false;
  revealSelectedPanel = false;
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
  resetCache();
  const list = el<HTMLElement>('todoAttachmentsList');
  const upload = el<HTMLInputElement>('todoAttachmentUpload');
  const uploadButton = el<HTMLButtonElement>('todoAttachmentUploadButton');
  if (list) {
    list.replaceChildren();
  }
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
  if (!ctx) return;
  if (getAppRuntime().kind !== 'browser') {
    const panel = el<HTMLElement>('todoAttachmentsPanel');
    if (uploadButton) uploadButton.hidden = true;
    if (panel && list) list.innerHTML = `<div class="todo-attachments__empty">${escapeHTML(t('todo.attachments.nativeUnsupported'))}</div>`;
    loaded = true;
    return;
  }
}

export function setTodoAttachmentsActive(isActive: boolean): void {
  tabActive = isActive;
  if (!active || !isCurrent(active)) return;
  if (!isActive) {
    closeMenu();
    clearSearchTimer();
    if (!mutationActive) {
      if (loading && (!loaded || provisional || requiredReconciliation)) requiredReconciliation = true;
      cancelListRequest();
    }
    return;
  }
  if (getAppRuntime().kind !== 'browser' || loading || mutationActive) return;
  if (requiredReconciliation) {
    requestAuthoritativeReconciliation(active);
    return;
  }
  const exact = cachedQuery(queryKey());
  if (exact) {
    if (exact.restartRequired || !applyEntry(exact)) {
      requestAuthoritativeReconciliation(active);
      return;
    }
    setStatus('');
    render(active);
    return;
  }
  const local = localCompleteEntry(currentQuery());
  if (local) {
    touchQueryEntry(queryKey(), local);
    applyEntry(local);
    requiredReconciliation = false;
    setStatus('');
    render(active);
    return;
  }
  requestAuthoritativeReconciliation(active);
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
