// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  apiFetch: vi.fn(),
  apiFetchForm: vi.fn(),
  kind: 'browser' as 'browser' | 'capacitor',
  slug: 'alpha',
  projectId: 1,
  userId: 7,
  confirm: vi.fn(async () => true),
  prompt: vi.fn(async (_options?: unknown) => null as string | null),
}));

vi.mock('../api.js', () => ({ apiFetch: mocks.apiFetch, apiFetchForm: mocks.apiFetchForm }));
vi.mock('../platform/runtime.js', () => ({
  getAppRuntime: () => ({ kind: mocks.kind, publicLinkOrigin: () => 'https://app.test' }),
}));
vi.mock('../state/selectors.js', () => ({
  getSlug: () => mocks.slug,
  getBoard: () => ({ project: { id: mocks.projectId } }),
  getUser: () => ({ id: mocks.userId }),
}));
vi.mock('../i18n/index.js', () => ({
  t: (key: string) => key,
  formatDate: (value: string, options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat('en-US', { ...options, timeZone: 'UTC' }).format(new Date(value)),
  apiErrorMessage: () => 'error',
}));
vi.mock('../utils.js', () => ({
  escapeHTML: (value: unknown) => String(value),
  showConfirmDialog: mocks.confirm,
  showPromptDialog: mocks.prompt,
  showToast: vi.fn(),
}));

function mount(): void {
  document.body.innerHTML = `
    <div id="todoAttachmentsPanel"></div>
    <button id="todoAttachmentUploadButton" type="button">Upload</button><input id="todoAttachmentUpload" type="file" hidden />
    <div id="todoAttachmentsFilters"><input id="todoAttachmentsSearch" /><select id="todoAttachmentsType"><option value=""></option><option value="images">Images</option></select><select id="todoAttachmentsSort"><option value="newest">Newest</option><option value="oldest">Oldest</option></select></div>
    <div id="todoAttachmentsScroll"><div id="todoAttachmentsColumns"></div><div id="todoAttachmentsList"></div></div>
    <div id="todoAttachmentsStatus"></div><button id="todoAttachmentsRetry" hidden></button>
    <div id="todoAttachmentsMenu" hidden><button id="todoAttachmentsCopyDetails"></button></div>`;
}

function page(filename = 'Requirements.txt', nextCursor: string | null = null, id = '11111111-1111-4111-8111-111111111111') {
  return {
    items: [{ id, filename, sizeBytes: 8,
      uploadedAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z',
      uploader: { publicId: 'u', name: 'User' }, fileExtension: 'txt', detectedMediaType: 'text/plain' }],
    nextCursor, canManage: true, canUpload: true, admissionPolicy: 'restricted' as const,
    supportedExtensions: ['png', 'jpg', 'jpeg', 'gif', 'txt', 'md', 'csv', 'docx', 'xlsx', 'pptx', 'pdf', 'zip'],
  };
}

function attachment(index: number, filename = `file-${index}.txt`) {
  return {
    ...page(filename, null, `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`).items[0],
    uploadedAt: new Date(Date.UTC(2026, 0, 1) + index * 1000).toISOString(),
    updatedAt: new Date(Date.UTC(2026, 0, 1) + index * 1000).toISOString(),
  };
}

function attachmentPage(items: ReturnType<typeof attachment>[], nextCursor: string | null = null) {
  return { ...page(), items, nextCursor };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

function chooseFiles(...files: File[]): void {
  const input = document.getElementById('todoAttachmentUpload') as HTMLInputElement;
  Object.defineProperty(input, 'files', { configurable: true, value: files });
  input.dispatchEvent(new Event('change', { bubbles: true }));
}

async function setup() {
  vi.resetModules();
  mount();
  return import('./todo-attachments.js');
}

describe('todo project attachments', () => {
  beforeEach(() => {
    mocks.apiFetch.mockReset();
    mocks.apiFetchForm.mockReset();
    mocks.confirm.mockReset(); mocks.confirm.mockResolvedValue(true);
    mocks.prompt.mockReset(); mocks.prompt.mockResolvedValue(null);
    mocks.kind = 'browser'; mocks.slug = 'alpha'; mocks.projectId = 1; mocks.userId = 7;
  });

  it('clears attachment state and makes no request when the capability is disabled', async () => {
    const mod = await setup();
    mod.configureTodoAttachments(null);
    mod.setTodoAttachmentsActive(true);
    expect(mocks.apiFetch).not.toHaveBeenCalled();
    expect(document.querySelector('.todo-attachment')).toBeNull();
  });

  it('loads lazily and inserts at the supplied Notes selection', async () => {
    mocks.apiFetch.mockResolvedValue(page());
    const mod = await setup();
    const insertNotes = vi.fn(() => true);
    mod.configureTodoAttachments({ generation: 1, slug: 'alpha', projectId: 1, userId: 7,
      mode: 'edit', todoLocalId: 3, archived: false, canEditNotes: true, role: 'maintainer', insertNotes });
    expect(mocks.apiFetch).not.toHaveBeenCalled();
    mod.setTodoAttachmentsActive(true);
    await vi.waitFor(() => expect(document.querySelector('.todo-attachment__name')?.textContent).toBe('Requirements.txt'));
    (document.querySelector('.todo-attachment__select') as HTMLButtonElement).click();
    (document.querySelector('[data-action="insert"]') as HTMLButtonElement).click();
    expect(insertNotes).toHaveBeenCalledWith('[Requirements.txt](/attachments/11111111-1111-4111-8111-111111111111)');
  });

  it('loads only after opening the tab and uses one action toolbar for the selected file', async () => {
    const first = page('First.txt');
    const second = page('Second.txt', null, '22222222-2222-4222-8222-222222222222').items[0];
    mocks.apiFetch.mockResolvedValue({ ...first, items: [...first.items, second] });
    const mod = await setup();
    const insertNotes = vi.fn(() => true);
    mod.configureTodoAttachments({ generation: 1, slug: 'alpha', projectId: 1, userId: 7,
      mode: 'edit', todoLocalId: 3, archived: false, canEditNotes: true, role: 'maintainer', insertNotes });
    expect(mocks.apiFetch).not.toHaveBeenCalled();
    mod.setTodoAttachmentsActive(true);
    await vi.waitFor(() => expect(document.querySelectorAll('.todo-attachment')).toHaveLength(2));
    expect(document.querySelectorAll('.todo-attachment__actions')).toHaveLength(0);
    expect(document.querySelectorAll('.todo-attachment__date[title]')).toHaveLength(2);
    expect(document.querySelector('.todo-attachment__date')?.getAttribute('title')).toContain('12:00:00 AM');
    (document.querySelectorAll('.todo-attachment__select')[1] as HTMLButtonElement).click();
    expect(document.querySelectorAll('.todo-attachment__actions')).toHaveLength(1);
    expect(document.querySelector('.todo-attachment.is-selected .todo-attachment__name')?.textContent).toBe('Second.txt');
    expect(document.querySelector('.todo-attachment.is-selected a[download]')?.getAttribute('href')).toBe('/attachments/' + second.id);
    (document.querySelector('[data-action="insert"]') as HTMLButtonElement).click();
    expect(insertNotes).toHaveBeenCalledWith('[Second.txt](/attachments/' + second.id + ')');
  });

  it('debounces authoritative search while showing safe cached matches', async () => {
    mocks.apiFetch.mockResolvedValueOnce(page('Original.txt', 'next')).mockResolvedValueOnce(page('Result.txt'));
    const mod = await setup();
    mod.configureTodoAttachments({ generation: 1, slug: 'alpha', projectId: 1, userId: 7,
      mode: 'create', todoLocalId: null, archived: false, canEditNotes: true, role: 'maintainer', insertNotes: () => true });
    expect(mocks.apiFetch).not.toHaveBeenCalled();
    mod.setTodoAttachmentsActive(true);
    await vi.waitFor(() => expect(document.querySelector('.todo-attachment__name')?.textContent).toBe('Original.txt'));
    const search = document.getElementById('todoAttachmentsSearch') as HTMLInputElement;
    for (const value of ['r', 're', 'result']) {
      search.value = value;
      search.dispatchEvent(new Event('input'));
    }
    expect(mocks.apiFetch).toHaveBeenCalledTimes(1);
    expect(document.querySelector('.todo-attachment')).toBeNull();
    await vi.waitFor(() => expect(document.querySelector('.todo-attachment__name')?.textContent).toBe('Result.txt'));
    expect(mocks.apiFetch).toHaveBeenCalledTimes(2);
    const query = new URL(mocks.apiFetch.mock.calls[1][0], 'https://app.test').searchParams;
    expect(query.get('search')).toBe('result');
    expect(query.has('cursor')).toBe(false);
    expect(query.has('todo')).toBe(false);
  });

  it('searches a complete ASCII cache without another list request', async () => {
    const first = page('Report.txt');
    const second = { ...first.items[0], id: '22222222-2222-4222-8222-222222222222', filename: 'Notes.txt' };
    mocks.apiFetch.mockResolvedValue({ ...first, items: [...first.items, second] });
    const mod = await setup();
    mod.configureTodoAttachments({ generation: 1, slug: 'alpha', projectId: 1, userId: 7,
      mode: 'edit', todoLocalId: 3, archived: false, canEditNotes: true, role: 'maintainer', insertNotes: () => true });
    mod.setTodoAttachmentsActive(true);
    await vi.waitFor(() => expect(document.querySelectorAll('.todo-attachment')).toHaveLength(2));

    const searchInput = document.getElementById('todoAttachmentsSearch') as HTMLInputElement;
    searchInput.value = 'report';
    searchInput.dispatchEvent(new Event('input'));

    expect(document.querySelectorAll('.todo-attachment')).toHaveLength(1);
    expect(document.querySelector('.todo-attachment__name')?.textContent).toBe('Report.txt');
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(mocks.apiFetch).toHaveBeenCalledTimes(1);
  });

  it('filters types and reverses deterministic order from a complete cache', async () => {
    const image = { ...page('photo.png').items[0], fileExtension: 'png', uploadedAt: '2026-01-01T00:00:00Z' };
    const documentFile = { ...page('plan.pdf', null, '00000000-0000-4000-8000-000000000001').items[0], fileExtension: 'pdf', uploadedAt: '2026-01-01T00:00:00Z' };
    mocks.apiFetch.mockResolvedValue({ ...page(), items: [documentFile, image] });
    const mod = await setup();
    mod.configureTodoAttachments({ generation: 1, slug: 'alpha', projectId: 1, userId: 7,
      mode: 'edit', todoLocalId: 3, archived: false, canEditNotes: true, role: 'maintainer', insertNotes: () => true });
    mod.setTodoAttachmentsActive(true);
    await vi.waitFor(() => expect(document.querySelectorAll('.todo-attachment')).toHaveLength(2));

    const type = document.getElementById('todoAttachmentsType') as HTMLSelectElement;
    type.value = 'images';
    type.dispatchEvent(new Event('change'));
    expect(Array.from(document.querySelectorAll('.todo-attachment__name')).map((node) => node.textContent)).toEqual(['photo.png']);

    type.value = '';
    type.dispatchEvent(new Event('change'));
    const sortSelect = document.getElementById('todoAttachmentsSort') as HTMLSelectElement;
    sortSelect.value = 'oldest';
    sortSelect.dispatchEvent(new Event('change'));
    expect(Array.from(document.querySelectorAll('.todo-attachment__name')).map((node) => node.textContent)).toEqual(['photo.png', 'plan.pdf']);
    expect(mocks.apiFetch).toHaveBeenCalledTimes(1);
  });

  it('falls back to authoritative search for Unicode full-fold semantics', async () => {
    mocks.apiFetch.mockResolvedValueOnce(page('Straße.txt')).mockResolvedValueOnce(page('Straße.txt'));
    const mod = await setup();
    mod.configureTodoAttachments({ generation: 1, slug: 'alpha', projectId: 1, userId: 7,
      mode: 'edit', todoLocalId: 3, archived: false, canEditNotes: true, role: 'maintainer', insertNotes: () => true });
    mod.setTodoAttachmentsActive(true);
    await vi.waitFor(() => expect(document.body.textContent).toContain('Straße.txt'));

    const searchInput = document.getElementById('todoAttachmentsSearch') as HTMLInputElement;
    searchInput.value = 'STRASSE';
    searchInput.dispatchEvent(new Event('input'));
    await vi.waitFor(() => expect(mocks.apiFetch).toHaveBeenCalledTimes(2));
    expect(new URL(mocks.apiFetch.mock.calls[1][0], 'https://app.test').searchParams.get('search')).toBe('STRASSE');
    expect(document.body.textContent).toContain('Straße.txt');
  });

  it('ignores out-of-order responses during rapid query changes', async () => {
    const stale = deferred<ReturnType<typeof page>>();
    const current = deferred<ReturnType<typeof page>>();
    mocks.apiFetch
      .mockResolvedValueOnce(page('Original.txt', 'next'))
      .mockReturnValueOnce(stale.promise)
      .mockReturnValueOnce(current.promise);
    const mod = await setup();
    mod.configureTodoAttachments({ generation: 1, slug: 'alpha', projectId: 1, userId: 7,
      mode: 'edit', todoLocalId: 3, archived: false, canEditNotes: true, role: 'maintainer', insertNotes: () => true });
    mod.setTodoAttachmentsActive(true);
    await vi.waitFor(() => expect(document.body.textContent).toContain('Original.txt'));

    const searchInput = document.getElementById('todoAttachmentsSearch') as HTMLInputElement;
    searchInput.value = 'stale';
    searchInput.dispatchEvent(new Event('input'));
    await vi.waitFor(() => expect(mocks.apiFetch).toHaveBeenCalledTimes(2));
    searchInput.value = 'current';
    searchInput.dispatchEvent(new Event('input'));
    await vi.waitFor(() => expect(mocks.apiFetch).toHaveBeenCalledTimes(3));

    current.resolve(page('Current.txt'));
    await vi.waitFor(() => expect(document.body.textContent).toContain('Current.txt'));
    stale.resolve(page('Stale.txt'));
    await Promise.resolve();
    await Promise.resolve();
    expect(document.body.textContent).toContain('Current.txt');
    expect(document.body.textContent).not.toContain('Stale.txt');
  });

  it('shows incomplete cached matches provisionally and reconciles a server-only match', async () => {
    const authoritative = deferred<ReturnType<typeof page>>();
    mocks.apiFetch.mockResolvedValueOnce(page('Cached.txt', 'next')).mockReturnValueOnce(authoritative.promise);
    const mod = await setup();
    mod.configureTodoAttachments({ generation: 1, slug: 'alpha', projectId: 1, userId: 7,
      mode: 'edit', todoLocalId: 3, archived: false, canEditNotes: true, role: 'maintainer', insertNotes: () => true });
    mod.setTodoAttachmentsActive(true);
    await vi.waitFor(() => expect(document.body.textContent).toContain('Cached.txt'));

    const searchInput = document.getElementById('todoAttachmentsSearch') as HTMLInputElement;
    searchInput.value = 'missing';
    searchInput.dispatchEvent(new Event('input'));
    expect(document.querySelector('.todo-attachment')).toBeNull();
    expect(document.getElementById('todoAttachmentsStatus')?.textContent).toBe('todo.attachments.loading');
    await vi.waitFor(() => expect(mocks.apiFetch).toHaveBeenCalledTimes(2));
    authoritative.resolve(page('Missing.txt'));
    await vi.waitFor(() => expect(document.body.textContent).toContain('Missing.txt'));
  });

  it('prevents repository mutations while an authoritative search is pending', async () => {
    const authoritative = deferred<ReturnType<typeof page>>();
    mocks.apiFetch.mockResolvedValueOnce(page('Cached.txt', 'next')).mockReturnValueOnce(authoritative.promise);
    const mod = await setup();
    mod.configureTodoAttachments({ generation: 1, slug: 'alpha', projectId: 1, userId: 7,
      mode: 'edit', todoLocalId: 3, archived: false, canEditNotes: true, role: 'maintainer', insertNotes: () => true });
    mod.setTodoAttachmentsActive(true);
    await vi.waitFor(() => expect(document.body.textContent).toContain('Cached.txt'));
    (document.querySelector('.todo-attachment__select') as HTMLButtonElement).click();
    expect(document.querySelector('[data-action="rename"]')).not.toBeNull();

    const searchInput = document.getElementById('todoAttachmentsSearch') as HTMLInputElement;
    searchInput.value = 'cached';
    searchInput.dispatchEvent(new Event('input'));
    expect(document.body.textContent).toContain('Cached.txt');
    expect(document.querySelector('[data-action="rename"]')).toBeNull();
    expect(document.querySelector('[data-action="delete"]')).toBeNull();

    await vi.waitFor(() => expect(mocks.apiFetch).toHaveBeenCalledTimes(2));
    authoritative.resolve(page('Cached.txt'));
    await vi.waitFor(() => expect(document.querySelector('[data-action="rename"]')).not.toBeNull());
  });

  it.each([
    ['ordinary extension', 'report.pdf', 'report.final', 'report.final.pdf', 'report', '.pdf'],
    ['uppercase extension', 'PHOTO.JPG', 'Portrait', 'Portrait.JPG', 'PHOTO', '.JPG'],
    ['multiple dots', 'archive.tar.gz', 'backup.2026', 'backup.2026.gz', 'archive.tar', '.gz'],
    ['extensionless filename', 'Dockerfile', 'Containerfile', 'Containerfile', 'Dockerfile', ''],
    ['Unicode filename', 'Résumé.TXT', 'Cafe\u0301', 'Café.TXT', 'Résumé', '.TXT'],
  ])('renames the editable stem for an %s and preserves the exact suffix', async (_case, original, nextStem, expected, initialStem, suffix) => {
    mocks.apiFetch
      .mockResolvedValueOnce(page(original))
      .mockResolvedValueOnce({ ...page(expected).items[0], filename: expected });
    mocks.prompt.mockResolvedValue(nextStem);
    const mod = await setup();
    mod.configureTodoAttachments({ generation: 1, slug: 'alpha', projectId: 1, userId: 7,
      mode: 'edit', todoLocalId: 3, archived: false, canEditNotes: true, role: 'maintainer', insertNotes: () => true });
    mod.setTodoAttachmentsActive(true);
    await vi.waitFor(() => expect(document.body.textContent).toContain(original));
    (document.querySelector('.todo-attachment__select') as HTMLButtonElement).click();
    (document.querySelector('[data-action="rename"]') as HTMLButtonElement).click();

    await vi.waitFor(() => expect(mocks.apiFetch).toHaveBeenCalledTimes(2));
    expect(mocks.prompt).toHaveBeenCalledWith(expect.objectContaining({
      initialValue: initialStem,
      suffix,
      maxLength: 255,
      validate: expect.any(Function),
    }));
    expect(mocks.apiFetch.mock.calls[1][0]).toBe('/api/attachments/11111111-1111-4111-8111-111111111111');
    expect(mocks.apiFetch.mock.calls[1][1]).toEqual(expect.objectContaining({
      method: 'PATCH',
      body: JSON.stringify({ filename: expected }),
    }));
  });

  it('rejects stems that would add an extension to an extensionless attachment', async () => {
    mocks.apiFetch.mockResolvedValueOnce(page('Dockerfile'));
    mocks.prompt.mockResolvedValue('Containerfile.txt');
    const mod = await setup();
    mod.configureTodoAttachments({ generation: 1, slug: 'alpha', projectId: 1, userId: 7,
      mode: 'edit', todoLocalId: 3, archived: false, canEditNotes: true, role: 'maintainer', insertNotes: () => true });
    mod.setTodoAttachmentsActive(true);
    await vi.waitFor(() => expect(document.body.textContent).toContain('Dockerfile'));
    (document.querySelector('.todo-attachment__select') as HTMLButtonElement).click();
    (document.querySelector('[data-action="rename"]') as HTMLButtonElement).click();
    await vi.waitFor(() => expect(mocks.prompt).toHaveBeenCalledTimes(1));

    const options = mocks.prompt.mock.calls[0][0] as { validate(value: string): boolean };
    expect(options.validate('Containerfile')).toBe(true);
    expect(options.validate('Containerfile.txt')).toBe(false);
    expect(options.validate('Containerfile.')).toBe(false);
    expect(mocks.apiFetch).toHaveBeenCalledTimes(1);
  });

  it('rejects empty, unchanged, unsafe, and overlong stems before sending a rename', async () => {
    mocks.apiFetch.mockResolvedValueOnce(page('Original.txt'));
    mocks.prompt.mockResolvedValue('');
    const mod = await setup();
    mod.configureTodoAttachments({ generation: 1, slug: 'alpha', projectId: 1, userId: 7,
      mode: 'edit', todoLocalId: 3, archived: false, canEditNotes: true, role: 'maintainer', insertNotes: () => true });
    mod.setTodoAttachmentsActive(true);
    await vi.waitFor(() => expect(document.body.textContent).toContain('Original.txt'));
    (document.querySelector('.todo-attachment__select') as HTMLButtonElement).click();
    (document.querySelector('[data-action="rename"]') as HTMLButtonElement).click();
    await vi.waitFor(() => expect(mocks.prompt).toHaveBeenCalledTimes(1));

    const options = mocks.prompt.mock.calls[0][0] as { validate(value: string): boolean };
    expect(options.validate('')).toBe(false);
    expect(options.validate(' \u0085 ')).toBe(false);
    expect(options.validate('Original')).toBe(false);
    expect(options.validate('../unsafe')).toBe(false);
    expect(options.validate('a'.repeat(251))).toBe(true);
    expect(options.validate('a'.repeat(252))).toBe(false);
    expect(options.validate('é'.repeat(125))).toBe(true);
    expect(options.validate('é'.repeat(126))).toBe(false);
    expect(mocks.apiFetch).toHaveBeenCalledTimes(1);
  });

  it('cancels a stem rename without sending a PATCH request', async () => {
    mocks.apiFetch.mockResolvedValueOnce(page('Original.txt'));
    mocks.prompt.mockResolvedValue(null);
    const mod = await setup();
    mod.configureTodoAttachments({ generation: 1, slug: 'alpha', projectId: 1, userId: 7,
      mode: 'edit', todoLocalId: 3, archived: false, canEditNotes: true, role: 'maintainer', insertNotes: () => true });
    mod.setTodoAttachmentsActive(true);
    await vi.waitFor(() => expect(document.body.textContent).toContain('Original.txt'));
    (document.querySelector('.todo-attachment__select') as HTMLButtonElement).click();
    (document.querySelector('[data-action="rename"]') as HTMLButtonElement).click();
    await vi.waitFor(() => expect(mocks.prompt).toHaveBeenCalledTimes(1));
    expect(mocks.apiFetch).toHaveBeenCalledTimes(1);
    expect(document.body.textContent).toContain('Original.txt');
  });

  it('preserves the original attachment when the backend rejects a duplicate reconstructed filename', async () => {
    mocks.apiFetch
      .mockResolvedValueOnce(page('Original.txt'))
      .mockRejectedValueOnce(new Error('duplicate filename'));
    mocks.prompt.mockResolvedValue('Duplicate');
    const mod = await setup();
    mod.configureTodoAttachments({ generation: 1, slug: 'alpha', projectId: 1, userId: 7,
      mode: 'edit', todoLocalId: 3, archived: false, canEditNotes: true, role: 'maintainer', insertNotes: () => true });
    mod.setTodoAttachmentsActive(true);
    await vi.waitFor(() => expect(document.body.textContent).toContain('Original.txt'));
    (document.querySelector('.todo-attachment__select') as HTMLButtonElement).click();
    (document.querySelector('[data-action="rename"]') as HTMLButtonElement).click();

    await vi.waitFor(() => expect(mocks.apiFetch).toHaveBeenCalledTimes(2));
    expect(JSON.parse(mocks.apiFetch.mock.calls[1][1].body)).toEqual({ filename: 'Duplicate.txt' });
    await vi.waitFor(() => expect((document.getElementById('todoAttachmentsSearch') as HTMLInputElement).disabled).toBe(false));
    expect(document.body.textContent).toContain('Original.txt');
  });

  it('reconciles a failed mutation that interrupts a provisional search', async () => {
    const pendingSearch = deferred<ReturnType<typeof page>>();
    const renamePrompt = deferred<string | null>();
    mocks.prompt.mockReturnValue(renamePrompt.promise);
    mocks.apiFetch
      .mockResolvedValueOnce(page('Original.txt', 'next'))
      .mockReturnValueOnce(pendingSearch.promise)
      .mockRejectedValueOnce(new Error('rename failed'))
      .mockResolvedValueOnce(page('Original.txt'));
    const mod = await setup();
    mod.configureTodoAttachments({ generation: 1, slug: 'alpha', projectId: 1, userId: 7,
      mode: 'edit', todoLocalId: 3, archived: false, canEditNotes: true, role: 'maintainer', insertNotes: () => true });
    mod.setTodoAttachmentsActive(true);
    await vi.waitFor(() => expect(document.body.textContent).toContain('Original.txt'));
    (document.querySelector('.todo-attachment__select') as HTMLButtonElement).click();
    (document.querySelector('[data-action="rename"]') as HTMLButtonElement).click();

    const searchInput = document.getElementById('todoAttachmentsSearch') as HTMLInputElement;
    searchInput.value = 'original';
    searchInput.dispatchEvent(new Event('input'));
    await vi.waitFor(() => expect(mocks.apiFetch).toHaveBeenCalledTimes(2));
    renamePrompt.resolve('Renamed');

    await vi.waitFor(() => expect(mocks.apiFetch).toHaveBeenCalledTimes(4));
    expect(new URL(mocks.apiFetch.mock.calls[3][0], 'https://app.test').searchParams.get('search')).toBe('original');
    await vi.waitFor(() => expect(document.querySelector('[data-action="rename"]')).not.toBeNull());
    expect(document.getElementById('todoAttachmentsStatus')?.textContent).toBe('');
    pendingSearch.resolve(page('Stale.txt'));
    await Promise.resolve();
    expect(document.body.textContent).not.toContain('Stale.txt');
  });

  it('reconciles a successful rename against the active server-side search', async () => {
    mocks.apiFetch
      .mockResolvedValueOnce(page('Original.txt', 'next'))
      .mockResolvedValueOnce(page('Result.txt'))
      .mockResolvedValueOnce(page('Renamed.txt').items[0])
      .mockResolvedValueOnce({ ...page(), items: [] });
    mocks.prompt.mockResolvedValue('Renamed');
    const mod = await setup();
    mod.configureTodoAttachments({ generation: 1, slug: 'alpha', projectId: 1, userId: 7,
      mode: 'edit', todoLocalId: 3, archived: false, canEditNotes: true, role: 'maintainer', insertNotes: () => true });
    mod.setTodoAttachmentsActive(true);
    await vi.waitFor(() => expect(document.body.textContent).toContain('Original.txt'));
    const searchInput = document.getElementById('todoAttachmentsSearch') as HTMLInputElement;
    searchInput.value = 'result';
    searchInput.dispatchEvent(new Event('input'));
    await vi.waitFor(() => expect(document.body.textContent).toContain('Result.txt'));
    (document.querySelector('.todo-attachment__select') as HTMLButtonElement).click();
    (document.querySelector('[data-action="rename"]') as HTMLButtonElement).click();

    await vi.waitFor(() => expect(mocks.apiFetch).toHaveBeenCalledTimes(4));
    expect(new URL(mocks.apiFetch.mock.calls[3][0], 'https://app.test').searchParams.get('search')).toBe('result');
    await vi.waitFor(() => expect(document.body.textContent).toContain('todo.attachments.noMatches'));
  });

  it('restores the cached unfiltered query when search is cleared', async () => {
    mocks.apiFetch.mockResolvedValueOnce(page('Original.txt', 'next')).mockResolvedValueOnce(page('Result.txt', 'more', '22222222-2222-4222-8222-222222222222'));
    const mod = await setup();
    mod.configureTodoAttachments({ generation: 1, slug: 'alpha', projectId: 1, userId: 7,
      mode: 'edit', todoLocalId: 3, archived: false, canEditNotes: true, role: 'maintainer', insertNotes: () => true });
    mod.setTodoAttachmentsActive(true);
    await vi.waitFor(() => expect(document.body.textContent).toContain('Original.txt'));

    const searchInput = document.getElementById('todoAttachmentsSearch') as HTMLInputElement;
    searchInput.value = 'result';
    searchInput.dispatchEvent(new Event('input'));
    await vi.waitFor(() => expect(document.body.textContent).toContain('Result.txt'));
    searchInput.value = '';
    searchInput.dispatchEvent(new Event('input'));

    expect(document.body.textContent).toContain('Original.txt');
    expect(document.body.textContent).not.toContain('Result.txt');
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(mocks.apiFetch).toHaveBeenCalledTimes(2);
  });

  it('does not treat a repeated pagination cursor as complete and offers an authoritative restart', async () => {
    mocks.apiFetch
      .mockResolvedValueOnce(page('First.txt', 'same'))
      .mockResolvedValueOnce(page('Second.txt', 'same', '22222222-2222-4222-8222-222222222222'))
      .mockResolvedValueOnce(page('Restarted.txt'));
    const mod = await setup();
    mod.configureTodoAttachments({ generation: 1, slug: 'alpha', projectId: 1, userId: 7,
      mode: 'edit', todoLocalId: 3, archived: false, canEditNotes: true, role: 'maintainer', insertNotes: () => true });
    mod.setTodoAttachmentsActive(true);
    await vi.waitFor(() => expect(document.body.textContent).toContain('First.txt'));
    document.getElementById('todoAttachmentsScroll')!.dispatchEvent(new Event('scroll'));

    await vi.waitFor(() => expect(document.body.textContent).toContain('Second.txt'));
    expect(document.getElementById('todoAttachmentsStatus')?.textContent).toBe('todo.attachments.loadFailed');
    expect((document.getElementById('todoAttachmentsRetry') as HTMLButtonElement).hidden).toBe(false);
    (document.getElementById('todoAttachmentsRetry') as HTMLButtonElement).click();

    await vi.waitFor(() => expect(document.body.textContent).toContain('Restarted.txt'));
    const restarted = new URL(mocks.apiFetch.mock.calls[2][0], 'https://app.test').searchParams;
    expect(restarted.has('cursor')).toBe(false);
  });

  it('restarts an interrupted authoritative search when returning to the Attachments tab', async () => {
    const interrupted = deferred<ReturnType<typeof page>>();
    mocks.apiFetch
      .mockResolvedValueOnce(page('Original.txt', 'next'))
      .mockReturnValueOnce(interrupted.promise)
      .mockResolvedValueOnce(page('Recovered.txt'));
    const mod = await setup();
    mod.configureTodoAttachments({ generation: 1, slug: 'alpha', projectId: 1, userId: 7,
      mode: 'edit', todoLocalId: 3, archived: false, canEditNotes: true, role: 'maintainer', insertNotes: () => true });
    mod.setTodoAttachmentsActive(true);
    await vi.waitFor(() => expect(document.body.textContent).toContain('Original.txt'));
    const searchInput = document.getElementById('todoAttachmentsSearch') as HTMLInputElement;
    searchInput.value = 'recover';
    searchInput.dispatchEvent(new Event('input'));
    await vi.waitFor(() => expect(mocks.apiFetch).toHaveBeenCalledTimes(2));

    mod.setTodoAttachmentsActive(false);
    mod.setTodoAttachmentsActive(true);
    await vi.waitFor(() => expect(document.body.textContent).toContain('Recovered.txt'));
    expect(mocks.apiFetch).toHaveBeenCalledTimes(3);
    interrupted.resolve(page('Stale.txt'));
    await Promise.resolve();
    expect(document.body.textContent).not.toContain('Stale.txt');
  });

  it('invalidates cached query references when external attachment churn exceeds metadata capacity', async () => {
    const initial = Array.from({ length: 1000 }, (_, index) => attachment(index + 1));
    const external = attachment(1001, 'éxternal.txt');
    const refreshed = [...initial.slice(1), external];
    mocks.apiFetch
      .mockResolvedValueOnce(attachmentPage(initial))
      .mockResolvedValueOnce(attachmentPage([external]))
      .mockResolvedValueOnce(attachmentPage(refreshed));
    const mod = await setup();
    mod.configureTodoAttachments({ generation: 1, slug: 'alpha', projectId: 1, userId: 7,
      mode: 'edit', todoLocalId: 3, archived: false, canEditNotes: true, role: 'maintainer', insertNotes: () => true });
    mod.setTodoAttachmentsActive(true);
    await vi.waitFor(() => expect(document.querySelectorAll('.todo-attachment')).toHaveLength(1000));

    const searchInput = document.getElementById('todoAttachmentsSearch') as HTMLInputElement;
    searchInput.value = 'é';
    searchInput.dispatchEvent(new Event('input'));
    await vi.waitFor(() => expect(document.body.textContent).toContain('éxternal.txt'));

    searchInput.value = '';
    searchInput.dispatchEvent(new Event('input'));
    expect(document.getElementById('todoAttachmentsStatus')?.textContent).toBe('todo.attachments.loading');
    await vi.waitFor(() => expect(mocks.apiFetch).toHaveBeenCalledTimes(3));
    await vi.waitFor(() => expect(document.querySelectorAll('.todo-attachment')).toHaveLength(1000));
    expect(document.body.textContent).not.toContain('file-1.txt');
    expect(document.body.textContent).toContain('éxternal.txt');
  }, 15_000);

  it('invalidates cached search membership after observing an external rename', async () => {
    const renamed = { ...page('Old-name.txt').items[0], filename: 'Rénamed.txt' };
    mocks.apiFetch
      .mockResolvedValueOnce(page('Old-name.txt'))
      .mockResolvedValueOnce({ ...page(), items: [renamed] })
      .mockResolvedValueOnce({ ...page(), items: [] });
    const mod = await setup();
    mod.configureTodoAttachments({ generation: 1, slug: 'alpha', projectId: 1, userId: 7,
      mode: 'edit', todoLocalId: 3, archived: false, canEditNotes: true, role: 'maintainer', insertNotes: () => true });
    mod.setTodoAttachmentsActive(true);
    await vi.waitFor(() => expect(document.body.textContent).toContain('Old-name.txt'));

    const searchInput = document.getElementById('todoAttachmentsSearch') as HTMLInputElement;
    searchInput.value = 'old-name';
    searchInput.dispatchEvent(new Event('input'));
    expect(document.body.textContent).toContain('Old-name.txt');
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(mocks.apiFetch).toHaveBeenCalledTimes(1);

    searchInput.value = 'é';
    searchInput.dispatchEvent(new Event('input'));
    await vi.waitFor(() => expect(document.body.textContent).toContain('Rénamed.txt'));
    searchInput.value = 'old-name';
    searchInput.dispatchEvent(new Event('input'));

    expect(document.querySelector('.todo-attachment')).toBeNull();
    await vi.waitFor(() => expect(mocks.apiFetch).toHaveBeenCalledTimes(3));
    expect(new URL(mocks.apiFetch.mock.calls[2][0], 'https://app.test').searchParams.get('search')).toBe('old-name');
  });

  it('invalidates an older complete repository after an authoritative search discovers an external upload', async () => {
    const known = page('Known.txt').items[0];
    const external = page('éxternal.txt', null, '22222222-2222-4222-8222-222222222222').items[0];
    mocks.apiFetch
      .mockResolvedValueOnce({ ...page(), items: [known] })
      .mockResolvedValueOnce({ ...page(), items: [external] })
      .mockResolvedValueOnce({ ...page(), items: [external, known] });
    const mod = await setup();
    mod.configureTodoAttachments({ generation: 1, slug: 'alpha', projectId: 1, userId: 7,
      mode: 'edit', todoLocalId: 3, archived: false, canEditNotes: true, role: 'maintainer', insertNotes: () => true });
    mod.setTodoAttachmentsActive(true);
    await vi.waitFor(() => expect(document.body.textContent).toContain('Known.txt'));

    const searchInput = document.getElementById('todoAttachmentsSearch') as HTMLInputElement;
    searchInput.value = 'é';
    searchInput.dispatchEvent(new Event('input'));
    await vi.waitFor(() => expect(document.body.textContent).toContain('éxternal.txt'));
    searchInput.value = '';
    searchInput.dispatchEvent(new Event('input'));

    expect(document.getElementById('todoAttachmentsStatus')?.textContent).toBe('todo.attachments.loading');
    await vi.waitFor(() => expect(mocks.apiFetch).toHaveBeenCalledTimes(3));
    await vi.waitFor(() => expect(document.querySelectorAll('.todo-attachment')).toHaveLength(2));
  });

  it('recovers authoritatively after the originating query is evicted from the bounded query cache', async () => {
    const known = Array.from({ length: 24 }, (_, index) => attachment(2000 + index, `é${index}.txt`));
    mocks.apiFetch.mockImplementation(async (url: string) => {
      const value = new URL(url, 'https://app.test').searchParams.get('search') || '';
      if (!value) return attachmentPage(known);
      const index = Number(value.slice(1));
      return attachmentPage([known[index]]);
    });
    const mod = await setup();
    mod.configureTodoAttachments({ generation: 1, slug: 'alpha', projectId: 1, userId: 7,
      mode: 'edit', todoLocalId: 3, archived: false, canEditNotes: true, role: 'maintainer', insertNotes: () => true });
    mod.setTodoAttachmentsActive(true);
    await vi.waitFor(() => expect(document.querySelectorAll('.todo-attachment')).toHaveLength(24));

    const searchInput = document.getElementById('todoAttachmentsSearch') as HTMLInputElement;
    for (let index = 0; index < 24; index++) {
      searchInput.value = `é${index}`;
      searchInput.dispatchEvent(new Event('input'));
      await vi.waitFor(() => expect(mocks.apiFetch).toHaveBeenCalledTimes(index + 2));
    }
    searchInput.value = 'é0';
    searchInput.dispatchEvent(new Event('input'));
    await vi.waitFor(() => expect(mocks.apiFetch).toHaveBeenCalledTimes(26));
    expect(new URL(mocks.apiFetch.mock.calls[25][0], 'https://app.test').searchParams.get('search')).toBe('é0');
  }, 15_000);

  it('preserves selection while the selected attachment remains visible', async () => {
    const first = page('First.txt');
    const second = { ...first.items[0], id: '22222222-2222-4222-8222-222222222222', filename: 'Second.txt' };
    mocks.apiFetch.mockResolvedValue({ ...first, items: [...first.items, second] });
    const mod = await setup();
    mod.configureTodoAttachments({ generation: 1, slug: 'alpha', projectId: 1, userId: 7,
      mode: 'edit', todoLocalId: 3, archived: false, canEditNotes: true, role: 'maintainer', insertNotes: () => true });
    mod.setTodoAttachmentsActive(true);
    await vi.waitFor(() => expect(document.querySelectorAll('.todo-attachment')).toHaveLength(2));
    (document.querySelectorAll('.todo-attachment__select')[1] as HTMLButtonElement).click();

    const searchInput = document.getElementById('todoAttachmentsSearch') as HTMLInputElement;
    searchInput.value = 'second';
    searchInput.dispatchEvent(new Event('input'));
    expect(document.querySelector('.todo-attachment.is-selected .todo-attachment__name')?.textContent).toBe('Second.txt');
    expect(document.querySelector('.todo-attachment__panel')).not.toBeNull();

    searchInput.value = 'first';
    searchInput.dispatchEvent(new Event('input'));
    expect(document.querySelector('.todo-attachment.is-selected')).toBeNull();
    expect(document.querySelector('.todo-attachment__panel')).toBeNull();
  });

  it('keeps row focus when keyboard activation expands and collapses inline actions', async () => {
    mocks.apiFetch.mockResolvedValue(page());
    const mod = await setup();
    mod.configureTodoAttachments({ generation: 1, slug: 'alpha', projectId: 1, userId: 7,
      mode: 'edit', todoLocalId: 3, archived: false, canEditNotes: true, role: 'maintainer', insertNotes: () => true });
    mod.setTodoAttachmentsActive(true);
    await vi.waitFor(() => expect(mocks.apiFetch).toHaveBeenCalledTimes(1));
    const row = document.querySelector('.todo-attachment__select') as HTMLButtonElement;
    row.focus();
    row.click();
    expect(document.querySelector('.todo-attachment__panel')).not.toBeNull();
    expect(document.activeElement).toBe(document.querySelector('.todo-attachment__select'));
    (document.activeElement as HTMLButtonElement).click();
    expect(document.querySelector('.todo-attachment__panel')).toBeNull();
  });

  it('keeps archived dialogs read-only even when the server reports maintainer capability', async () => {
    mocks.apiFetch.mockResolvedValue(page());
    const mod = await setup();
    mod.configureTodoAttachments({ generation: 1, slug: 'alpha', projectId: 1, userId: 7,
      mode: 'edit', todoLocalId: 3, archived: true, canEditNotes: false, role: 'maintainer', insertNotes: () => false });
    mod.setTodoAttachmentsActive(true);
    await vi.waitFor(() => expect(document.querySelector('.todo-attachment')).not.toBeNull());
    (document.querySelector('.todo-attachment__select') as HTMLButtonElement).click();
    expect(document.querySelector('[data-action="insert"]')).toBeNull();
    expect(document.querySelector('[data-action="rename"]')).toBeNull();
    expect(document.querySelector('[data-action="delete"]')).toBeNull();
    expect((document.getElementById('todoAttachmentUploadButton') as HTMLButtonElement).hidden).toBe(true);
  });

  it('opens the file picker from a keyboard-operable button', async () => {
    mocks.apiFetch.mockResolvedValue(page());
    const mod = await setup();
    mod.configureTodoAttachments({ generation: 1, slug: 'alpha', projectId: 1, userId: 7,
      mode: 'edit', todoLocalId: 3, archived: false, canEditNotes: true, role: 'maintainer', insertNotes: () => true });
    mod.setTodoAttachmentsActive(true);
    await vi.waitFor(() => expect((document.getElementById('todoAttachmentUploadButton') as HTMLButtonElement).hidden).toBe(false));
    const input = document.getElementById('todoAttachmentUpload') as HTMLInputElement;
    expect(input.accept).toContain('.pdf');
    expect(input.accept).toContain('.zip');
    expect(document.getElementById('todoAttachmentsFormats')).toBeNull();
    const picker = vi.spyOn(input, 'click').mockImplementation(() => {});
    (document.getElementById('todoAttachmentUploadButton') as HTMLButtonElement).click();
    expect(picker).toHaveBeenCalledOnce();
  });

  it('removes picker restrictions when the server enables unrestricted admission', async () => {
    mocks.apiFetch.mockResolvedValue({ ...page(), admissionPolicy: 'unrestricted', supportedExtensions: [] });
    const mod = await setup();
    mod.configureTodoAttachments({ generation: 1, slug: 'alpha', projectId: 1, userId: 7,
      mode: 'edit', todoLocalId: 3, archived: false, canEditNotes: true, role: 'maintainer', insertNotes: () => true });
    mod.setTodoAttachmentsActive(true);
    await vi.waitFor(() => expect((document.getElementById('todoAttachmentUploadButton') as HTMLButtonElement).hidden).toBe(false));
    expect((document.getElementById('todoAttachmentUpload') as HTMLInputElement).hasAttribute('accept')).toBe(false);
    expect(document.getElementById('todoAttachmentsFormats')).toBeNull();
  });

  it('fails closed when an older backend omits admission capability metadata', async () => {
    const { admissionPolicy: _policy, supportedExtensions: _extensions, ...legacyPage } = page();
    mocks.apiFetch.mockResolvedValue(legacyPage);
    const mod = await setup();
    mod.configureTodoAttachments({ generation: 1, slug: 'alpha', projectId: 1, userId: 7,
      mode: 'edit', todoLocalId: 3, archived: false, canEditNotes: true, role: 'maintainer', insertNotes: () => true });
    mod.setTodoAttachmentsActive(true);
    await vi.waitFor(() => expect(document.querySelector('.todo-attachment__name')?.textContent).toBe('Requirements.txt'));
    expect((document.getElementById('todoAttachmentUpload') as HTMLInputElement).hasAttribute('accept')).toBe(false);
    expect((document.getElementById('todoAttachmentUpload') as HTMLInputElement).disabled).toBe(true);
    expect((document.getElementById('todoAttachmentUploadButton') as HTMLButtonElement).hidden).toBe(true);
    expect(document.getElementById('todoAttachmentsFormats')).toBeNull();
    expect(document.body.textContent).not.toContain('todo.attachments.formatsUnrestricted');
  });

  it.each([
    ['unknown policy', { admissionPolicy: 'unknown', supportedExtensions: [] }],
    ['unrestricted with extensions', { admissionPolicy: 'unrestricted', supportedExtensions: ['exe'] }],
    ['unrestricted without extensions', { admissionPolicy: 'unrestricted' }],
    ['restricted without extensions', { admissionPolicy: 'restricted', supportedExtensions: [] }],
    ['restricted non-array extensions', { admissionPolicy: 'restricted', supportedExtensions: 'png' }],
    ['restricted invalid extension', { admissionPolicy: 'restricted', supportedExtensions: ['png', '../exe'] }],
  ])('does not advertise malformed admission capability metadata: %s', async (_name, capability) => {
    mocks.apiFetch.mockResolvedValue({ ...page(), ...capability });
    const mod = await setup();
    mod.configureTodoAttachments({ generation: 1, slug: 'alpha', projectId: 1, userId: 7,
      mode: 'edit', todoLocalId: 3, archived: false, canEditNotes: true, role: 'maintainer', insertNotes: () => true });
    mod.setTodoAttachmentsActive(true);
    await vi.waitFor(() => expect(document.querySelector('.todo-attachment__name')?.textContent).toBe('Requirements.txt'));
    expect((document.getElementById('todoAttachmentUpload') as HTMLInputElement).hasAttribute('accept')).toBe(false);
    expect((document.getElementById('todoAttachmentUpload') as HTMLInputElement).disabled).toBe(true);
    expect((document.getElementById('todoAttachmentUploadButton') as HTMLButtonElement).hidden).toBe(true);
    expect(document.getElementById('todoAttachmentsFormats')).toBeNull();
    expect(document.body.textContent).not.toContain('todo.attachments.formatsUnrestricted');
  });

  it('ignores stale responses after project and story context changes', async () => {
    let resolveFirst!: (value: unknown) => void;
    let resolveSecond!: (value: unknown) => void;
    mocks.apiFetch
      .mockReturnValueOnce(new Promise((resolve) => { resolveFirst = resolve; }))
      .mockReturnValueOnce(new Promise((resolve) => { resolveSecond = resolve; }));
    const mod = await setup();
    const base = { generation: 1, slug: 'alpha', projectId: 1, userId: 7, mode: 'edit' as const,
      todoLocalId: 3, archived: false, canEditNotes: true, role: 'maintainer', insertNotes: () => true };
    mod.configureTodoAttachments(base);
    mod.setTodoAttachmentsActive(true);
    mocks.slug = 'beta'; mocks.projectId = 2;
    mod.configureTodoAttachments({ ...base, generation: 2, slug: 'beta', projectId: 2 });
    mod.setTodoAttachmentsActive(true);
    resolveFirst(page('Stale.txt'));
    await Promise.resolve();
    expect(document.body.textContent).not.toContain('Stale.txt');
    resolveSecond(page('Current.txt'));
    await vi.waitFor(() => expect(document.body.textContent).toContain('Current.txt'));
  });

  it('serializes upload batches and restores the upload control without discarding a valid cache', async () => {
    const upload = deferred<ReturnType<typeof page>['items'][number]>();
    mocks.apiFetch.mockResolvedValue(page());
    mocks.apiFetchForm.mockReturnValue(upload.promise);
    const mod = await setup();
    mod.configureTodoAttachments({ generation: 1, slug: 'alpha', projectId: 1, userId: 7,
      mode: 'edit', todoLocalId: 3, archived: false, canEditNotes: true, role: 'maintainer', insertNotes: () => true });
    mod.setTodoAttachmentsActive(true);
    await vi.waitFor(() => expect(document.querySelector('.todo-attachment')).not.toBeNull());

    chooseFiles(new File(['one'], 'one.txt'));
    chooseFiles(new File(['two'], 'two.txt'));
    expect(mocks.apiFetchForm).toHaveBeenCalledTimes(1);
    expect((document.getElementById('todoAttachmentUploadButton') as HTMLButtonElement).disabled).toBe(true);

    upload.resolve(page('Uploaded.txt', null, '22222222-2222-4222-8222-222222222222').items[0]);
    await vi.waitFor(() => expect(document.body.textContent).toContain('Uploaded.txt'));
    expect(mocks.apiFetch).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => expect((document.getElementById('todoAttachmentUploadButton') as HTMLButtonElement).disabled).toBe(false));
  });

  it('paginates from the authoritative cursor after an unfiltered rename', async () => {
    const renamed = page('Renamed.txt').items[0];
    mocks.apiFetch
      .mockResolvedValueOnce(page('Original.txt', 'next'))
      .mockResolvedValueOnce(renamed)
      .mockResolvedValueOnce(page('Second-page.txt'));
    mocks.prompt.mockResolvedValue('Renamed');
    const mod = await setup();
    mod.configureTodoAttachments({ generation: 1, slug: 'alpha', projectId: 1, userId: 7,
      mode: 'edit', todoLocalId: 3, archived: false, canEditNotes: true, role: 'maintainer', insertNotes: () => true });
    mod.setTodoAttachmentsActive(true);
    await vi.waitFor(() => expect(document.body.textContent).toContain('Original.txt'));
    (document.querySelector('.todo-attachment__select') as HTMLButtonElement).click();
    (document.querySelector('[data-action="rename"]') as HTMLButtonElement).click();
    await vi.waitFor(() => expect(document.body.textContent).toContain('Renamed.txt'));

    document.getElementById('todoAttachmentsScroll')!.dispatchEvent(new Event('scroll'));
    await vi.waitFor(() => expect(document.body.textContent).toContain('Second-page.txt'));
    expect(String(mocks.apiFetch.mock.calls[2][0])).toContain('cursor=next');
  });

  it('paginates after a failed upload without rebuilding the unfiltered query', async () => {
    mocks.apiFetch
      .mockResolvedValueOnce(page('Original.txt', 'next'))
      .mockResolvedValueOnce(page('Second-page.txt'));
    mocks.apiFetchForm.mockRejectedValue(new Error('upload failed'));
    const mod = await setup();
    mod.configureTodoAttachments({ generation: 1, slug: 'alpha', projectId: 1, userId: 7,
      mode: 'edit', todoLocalId: 3, archived: false, canEditNotes: true, role: 'maintainer', insertNotes: () => true });
    mod.setTodoAttachmentsActive(true);
    await vi.waitFor(() => expect(document.body.textContent).toContain('Original.txt'));
    chooseFiles(new File(['bad'], 'failed.txt'));
    await vi.waitFor(() => expect((document.getElementById('todoAttachmentUploadButton') as HTMLButtonElement).disabled).toBe(false));

    document.getElementById('todoAttachmentsScroll')!.dispatchEvent(new Event('scroll'));
    await vi.waitFor(() => expect(document.body.textContent).toContain('Second-page.txt'));
    expect(String(mocks.apiFetch.mock.calls[1][0])).toContain('cursor=next');
  });

  it('retains a usable cursor after a partially successful upload batch', async () => {
    mocks.apiFetch
      .mockResolvedValueOnce(page('Original.txt', 'next'))
      .mockResolvedValueOnce(page('Second-page.txt'));
    mocks.apiFetchForm
      .mockResolvedValueOnce(page('Uploaded.txt', null, '22222222-2222-4222-8222-222222222222').items[0])
      .mockRejectedValueOnce(new Error('second upload failed'));
    const mod = await setup();
    mod.configureTodoAttachments({ generation: 1, slug: 'alpha', projectId: 1, userId: 7,
      mode: 'edit', todoLocalId: 3, archived: false, canEditNotes: true, role: 'maintainer', insertNotes: () => true });
    mod.setTodoAttachmentsActive(true);
    await vi.waitFor(() => expect(document.body.textContent).toContain('Original.txt'));
    chooseFiles(new File(['good'], 'good.txt'), new File(['bad'], 'bad.txt'));
    await vi.waitFor(() => expect(mocks.apiFetchForm).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => expect((document.getElementById('todoAttachmentUploadButton') as HTMLButtonElement).disabled).toBe(false));
    expect(document.body.textContent).toContain('Uploaded.txt');

    document.getElementById('todoAttachmentsScroll')!.dispatchEvent(new Event('scroll'));
    await vi.waitFor(() => expect(document.body.textContent).toContain('Second-page.txt'));
    expect(String(mocks.apiFetch.mock.calls[1][0])).toContain('cursor=next');
  });

  it('restarts an incomplete oldest-first query after upload to preserve authoritative ordering', async () => {
    mocks.apiFetch
      .mockResolvedValueOnce(page('Newest-view.txt', 'newest-next'))
      .mockResolvedValueOnce(page('Oldest-view.txt', 'oldest-next'))
      .mockResolvedValueOnce(attachmentPage([
        page('Oldest-view.txt').items[0],
        page('Uploaded.txt', null, '22222222-2222-4222-8222-222222222222').items[0],
      ]));
    mocks.apiFetchForm.mockResolvedValue(page('Uploaded.txt', null, '22222222-2222-4222-8222-222222222222').items[0]);
    const mod = await setup();
    mod.configureTodoAttachments({ generation: 1, slug: 'alpha', projectId: 1, userId: 7,
      mode: 'edit', todoLocalId: 3, archived: false, canEditNotes: true, role: 'maintainer', insertNotes: () => true });
    mod.setTodoAttachmentsActive(true);
    await vi.waitFor(() => expect(document.body.textContent).toContain('Newest-view.txt'));
    const sortSelect = document.getElementById('todoAttachmentsSort') as HTMLSelectElement;
    sortSelect.value = 'oldest';
    sortSelect.dispatchEvent(new Event('change'));
    await vi.waitFor(() => expect(document.body.textContent).toContain('Oldest-view.txt'));

    chooseFiles(new File(['new'], 'Uploaded.txt'));
    await vi.waitFor(() => expect(mocks.apiFetch).toHaveBeenCalledTimes(3));
    const reconciliation = new URL(mocks.apiFetch.mock.calls[2][0], 'https://app.test').searchParams;
    expect(reconciliation.get('sort')).toBe('oldest');
    expect(reconciliation.has('cursor')).toBe(false);
  });

  it('paginates after a failed rename', async () => {
    mocks.apiFetch
      .mockResolvedValueOnce(page('Original.txt', 'next'))
      .mockRejectedValueOnce(new Error('rename failed'))
      .mockResolvedValueOnce(page('Second-page.txt'));
    mocks.prompt.mockResolvedValue('Renamed');
    const mod = await setup();
    mod.configureTodoAttachments({ generation: 1, slug: 'alpha', projectId: 1, userId: 7,
      mode: 'edit', todoLocalId: 3, archived: false, canEditNotes: true, role: 'maintainer', insertNotes: () => true });
    mod.setTodoAttachmentsActive(true);
    await vi.waitFor(() => expect(document.body.textContent).toContain('Original.txt'));
    (document.querySelector('.todo-attachment__select') as HTMLButtonElement).click();
    (document.querySelector('[data-action="rename"]') as HTMLButtonElement).click();
    await vi.waitFor(() => expect(mocks.apiFetch).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => expect((document.getElementById('todoAttachmentsSearch') as HTMLInputElement).disabled).toBe(false));

    document.getElementById('todoAttachmentsScroll')!.dispatchEvent(new Event('scroll'));
    await vi.waitFor(() => expect(document.body.textContent).toContain('Second-page.txt'));
    expect(String(mocks.apiFetch.mock.calls[2][0])).toContain('cursor=next');
  });

  it('paginates after a failed delete', async () => {
    mocks.apiFetch
      .mockResolvedValueOnce(page('Original.txt', 'next'))
      .mockRejectedValueOnce(new Error('delete failed'))
      .mockResolvedValueOnce(page('Second-page.txt'));
    const mod = await setup();
    mod.configureTodoAttachments({ generation: 1, slug: 'alpha', projectId: 1, userId: 7,
      mode: 'edit', todoLocalId: 3, archived: false, canEditNotes: true, role: 'maintainer', insertNotes: () => true });
    mod.setTodoAttachmentsActive(true);
    await vi.waitFor(() => expect(document.body.textContent).toContain('Original.txt'));
    (document.querySelector('.todo-attachment__select') as HTMLButtonElement).click();
    (document.querySelector('[data-action="delete"]') as HTMLButtonElement).click();
    await vi.waitFor(() => expect(mocks.apiFetch).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => expect((document.getElementById('todoAttachmentsSearch') as HTMLInputElement).disabled).toBe(false));

    document.getElementById('todoAttachmentsScroll')!.dispatchEvent(new Event('scroll'));
    await vi.waitFor(() => expect(document.body.textContent).toContain('Second-page.txt'));
    expect(String(mocks.apiFetch.mock.calls[2][0])).toContain('cursor=next');
  });

  it('continues an incomplete query after deletion leaves no scrollable rows', async () => {
    mocks.apiFetch
      .mockResolvedValueOnce(page('Delete-me.txt', 'next'))
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce(page('Next-page.txt'));
    const mod = await setup();
    mod.configureTodoAttachments({ generation: 1, slug: 'alpha', projectId: 1, userId: 7,
      mode: 'edit', todoLocalId: 3, archived: false, canEditNotes: true, role: 'maintainer', insertNotes: () => true });
    mod.setTodoAttachmentsActive(true);
    await vi.waitFor(() => expect(document.body.textContent).toContain('Delete-me.txt'));
    const scroll = document.getElementById('todoAttachmentsScroll')!;
    Object.defineProperty(scroll, 'clientHeight', { configurable: true, value: 400 });
    Object.defineProperty(scroll, 'scrollHeight', { configurable: true, get: () => document.querySelectorAll('.todo-attachment').length * 40 });
    (document.querySelector('.todo-attachment__select') as HTMLButtonElement).click();
    (document.querySelector('[data-action="delete"]') as HTMLButtonElement).click();

    await vi.waitFor(() => expect(document.body.textContent).toContain('Next-page.txt'));
    expect(String(mocks.apiFetch.mock.calls[2][0])).toContain('cursor=next');
    expect(document.body.textContent).not.toContain('Delete-me.txt');
  });

  it('discards stale pagination while retaining the pre-upload cursor', async () => {
    const stalePage = deferred<ReturnType<typeof page>>();
    mocks.apiFetch
      .mockResolvedValueOnce(page('Original.txt', 'next'))
      .mockReturnValueOnce(stalePage.promise);
    mocks.apiFetchForm.mockResolvedValue(page('Uploaded.txt', null, '22222222-2222-4222-8222-222222222222').items[0]);
    const mod = await setup();
    mod.configureTodoAttachments({ generation: 1, slug: 'alpha', projectId: 1, userId: 7,
      mode: 'edit', todoLocalId: 3, archived: false, canEditNotes: true, role: 'maintainer', insertNotes: () => true });
    mod.setTodoAttachmentsActive(true);
    await vi.waitFor(() => expect(document.body.textContent).toContain('Original.txt'));
    document.getElementById('todoAttachmentsScroll')!.dispatchEvent(new Event('scroll'));
    await vi.waitFor(() => expect(mocks.apiFetch).toHaveBeenCalledTimes(2));

    chooseFiles(new File(['new'], 'Uploaded.txt'));
    await vi.waitFor(() => expect(document.body.textContent).toContain('Uploaded.txt'));
    stalePage.resolve(page('Stale-page.txt'));
    await Promise.resolve();
    await Promise.resolve();
    expect(document.body.textContent).not.toContain('Stale-page.txt');
    expect(document.body.textContent).toContain('Original.txt');
    expect(mocks.apiFetch).toHaveBeenCalledTimes(2);
  });

  it('prevents stale pagination from overwriting a completed rename', async () => {
    const stalePage = deferred<ReturnType<typeof page>>();
    const renamed = page('Renamed.txt').items[0];
    mocks.apiFetch
      .mockResolvedValueOnce(page('Original.txt', 'next'))
      .mockReturnValueOnce(stalePage.promise)
      .mockResolvedValueOnce(renamed);
    mocks.prompt.mockResolvedValue('Renamed');
    const mod = await setup();
    mod.configureTodoAttachments({ generation: 1, slug: 'alpha', projectId: 1, userId: 7,
      mode: 'edit', todoLocalId: 3, archived: false, canEditNotes: true, role: 'maintainer', insertNotes: () => true });
    mod.setTodoAttachmentsActive(true);
    await vi.waitFor(() => expect(document.body.textContent).toContain('Original.txt'));
    document.getElementById('todoAttachmentsScroll')!.dispatchEvent(new Event('scroll'));
    (document.querySelector('.todo-attachment__select') as HTMLButtonElement).click();
    (document.querySelector('[data-action="rename"]') as HTMLButtonElement).click();
    await vi.waitFor(() => expect(document.body.textContent).toContain('Renamed.txt'));
    stalePage.resolve(page('Stale-page.txt'));
    await Promise.resolve();
    expect(document.body.textContent).toContain('Renamed.txt');
    expect(document.body.textContent).not.toContain('Stale-page.txt');
  });

  it('updates complete-cache query results after a rename without refetching', async () => {
    mocks.apiFetch
      .mockResolvedValueOnce(page('Original.txt'))
      .mockResolvedValueOnce(page('Renamed.txt').items[0]);
    mocks.prompt.mockResolvedValue('Renamed');
    const mod = await setup();
    mod.configureTodoAttachments({ generation: 1, slug: 'alpha', projectId: 1, userId: 7,
      mode: 'edit', todoLocalId: 3, archived: false, canEditNotes: true, role: 'maintainer', insertNotes: () => true });
    mod.setTodoAttachmentsActive(true);
    await vi.waitFor(() => expect(document.body.textContent).toContain('Original.txt'));
    (document.querySelector('.todo-attachment__select') as HTMLButtonElement).click();
    (document.querySelector('[data-action="rename"]') as HTMLButtonElement).click();
    await vi.waitFor(() => expect(document.body.textContent).toContain('Renamed.txt'));

    const searchInput = document.getElementById('todoAttachmentsSearch') as HTMLInputElement;
    searchInput.value = 'Renamed';
    searchInput.dispatchEvent(new Event('input'));
    expect(document.body.textContent).toContain('Renamed.txt');
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(mocks.apiFetch).toHaveBeenCalledTimes(2);
  });

  it('keeps a completed deletion after a stale page resolves', async () => {
    const stalePage = deferred<ReturnType<typeof page>>();
    mocks.apiFetch
      .mockResolvedValueOnce(page('Delete-me.txt', 'next'))
      .mockReturnValueOnce(stalePage.promise)
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce({ ...page(), items: [] });
    const mod = await setup();
    mod.configureTodoAttachments({ generation: 1, slug: 'alpha', projectId: 1, userId: 7,
      mode: 'edit', todoLocalId: 3, archived: false, canEditNotes: true, role: 'maintainer', insertNotes: () => true });
    mod.setTodoAttachmentsActive(true);
    await vi.waitFor(() => expect(document.body.textContent).toContain('Delete-me.txt'));
    document.getElementById('todoAttachmentsScroll')!.dispatchEvent(new Event('scroll'));
    (document.querySelector('.todo-attachment__select') as HTMLButtonElement).click();
    (document.querySelector('[data-action="delete"]') as HTMLButtonElement).click();
    await vi.waitFor(() => expect(mocks.apiFetch).toHaveBeenCalledTimes(4));
    await vi.waitFor(() => expect(document.body.textContent).not.toContain('Delete-me.txt'));
    stalePage.resolve(page('Delete-me.txt'));
    await Promise.resolve();
    expect(document.body.textContent).not.toContain('Delete-me.txt');
  });

  it('restores upload controls after a failed batch', async () => {
    mocks.apiFetch.mockResolvedValue(page());
    mocks.apiFetchForm.mockRejectedValue(new Error('upload failed'));
    const mod = await setup();
    mod.configureTodoAttachments({ generation: 1, slug: 'alpha', projectId: 1, userId: 7,
      mode: 'edit', todoLocalId: 3, archived: false, canEditNotes: true, role: 'maintainer', insertNotes: () => true });
    mod.setTodoAttachmentsActive(true);
    await vi.waitFor(() => expect(document.querySelector('.todo-attachment')).not.toBeNull());
    chooseFiles(new File(['bad'], 'bad.txt'));
    await vi.waitFor(() => expect(mocks.apiFetchForm).toHaveBeenCalledOnce());
    await vi.waitFor(() => expect((document.getElementById('todoAttachmentUploadButton') as HTMLButtonElement).disabled).toBe(false));
  });

  it('cannot let a cancelled upload alter controls in a newly opened project', async () => {
    const oldUpload = deferred<ReturnType<typeof page>['items'][number]>();
    mocks.apiFetch.mockResolvedValue(page('Current.txt'));
    mocks.apiFetchForm.mockReturnValue(oldUpload.promise);
    const mod = await setup();
    const base = { generation: 1, slug: 'alpha', projectId: 1, userId: 7, mode: 'edit' as const,
      todoLocalId: 3, archived: false, canEditNotes: true, role: 'maintainer', insertNotes: () => true };
    mod.configureTodoAttachments(base);
    mod.setTodoAttachmentsActive(true);
    await vi.waitFor(() => expect(document.body.textContent).toContain('Current.txt'));
    chooseFiles(new File(['old'], 'Old-upload.txt'));
    await vi.waitFor(() => expect((document.getElementById('todoAttachmentUploadButton') as HTMLButtonElement).disabled).toBe(true));

    mocks.slug = 'beta'; mocks.projectId = 2;
    mod.configureTodoAttachments({ ...base, generation: 2, slug: 'beta', projectId: 2 });
    mod.setTodoAttachmentsActive(true);
    await vi.waitFor(() => expect((document.getElementById('todoAttachmentUploadButton') as HTMLButtonElement).disabled).toBe(false));
    oldUpload.resolve(page('Old-upload.txt', null, '22222222-2222-4222-8222-222222222222').items[0]);
    await Promise.resolve();
    await Promise.resolve();
    expect(document.body.textContent).not.toContain('Old-upload.txt');
    expect((document.getElementById('todoAttachmentUploadButton') as HTMLButtonElement).disabled).toBe(false);
  });

  it('capability-gates native transfers without making a request', async () => {
    mocks.kind = 'capacitor';
    const mod = await setup();
    mod.configureTodoAttachments({ generation: 1, slug: 'alpha', projectId: 1, userId: 7,
      mode: 'edit', todoLocalId: 3, archived: false, canEditNotes: true, role: 'maintainer', insertNotes: () => true });
    mod.setTodoAttachmentsActive(true);
    expect(mocks.apiFetch).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain('todo.attachments.nativeUnsupported');
  });
});
