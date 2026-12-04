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
  prompt: vi.fn(async () => null as string | null),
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
    <div id="todoContentTabs"><button id="todoNotesTab"></button><button id="todoAttachmentsTab"></button></div>
    <div id="todoNotesPanel"></div><div id="todoAttachmentsPanel" hidden></div>
    <button id="todoAttachmentUploadButton" type="button">Upload</button><input id="todoAttachmentUpload" type="file" hidden />
    <div id="todoAttachmentsFormats" hidden></div>
    <div id="todoAttachmentsFilters"><input id="todoAttachmentsSearch" /><select id="todoAttachmentsType"><option value=""></option><option value="images">Images</option></select><select id="todoAttachmentsSort"><option value="newest">Newest</option><option value="oldest">Oldest</option></select></div>
    <div id="todoAttachmentsScroll"><div id="todoAttachmentsColumns"></div><div id="todoAttachmentsList"></div></div>
    <div id="todoAttachmentsStatus"></div><button id="todoAttachmentsRetry" hidden></button>
    <div id="todoAttachmentsSelection"></div><div id="todoAttachmentsMenu" hidden><button id="todoAttachmentsCopyDetails"></button></div>`;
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

  it('hides attachment chrome and makes no request when the capability is disabled', async () => {
    const mod = await setup();
    mod.configureTodoAttachments(null);
    expect(document.getElementById('todoContentTabs')?.hidden).toBe(true);
    expect((document.getElementById('todoNotesPanel') as HTMLElement).hidden).toBe(false);
    expect((document.getElementById('todoAttachmentsPanel') as HTMLElement).hidden).toBe(true);
    expect(mocks.apiFetch).not.toHaveBeenCalled();
    document.getElementById('todoAttachmentsTab')!.click();
    expect(mocks.apiFetch).not.toHaveBeenCalled();
  });

  it('loads lazily and inserts at the supplied Notes selection', async () => {
    mocks.apiFetch.mockResolvedValue(page());
    const mod = await setup();
    const insertNotes = vi.fn(() => true);
    mod.configureTodoAttachments({ generation: 1, slug: 'alpha', projectId: 1, userId: 7,
      mode: 'edit', todoLocalId: 3, archived: false, canEditNotes: true, role: 'maintainer', insertNotes });
    expect(mocks.apiFetch).not.toHaveBeenCalled();
    document.getElementById('todoAttachmentsTab')!.click();
    await vi.waitFor(() => expect(document.querySelector('.todo-attachment__name')?.textContent).toBe('Requirements.txt'));
    (document.querySelector('[data-action="insert"]') as HTMLButtonElement).click();
    expect(insertNotes).toHaveBeenCalledWith('[Requirements.txt](/attachments/11111111-1111-4111-8111-111111111111)');
    expect((document.getElementById('todoNotesPanel') as HTMLElement).hidden).toBe(false);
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
    document.getElementById('todoAttachmentsTab')!.click();
    await vi.waitFor(() => expect(document.querySelectorAll('.todo-attachment')).toHaveLength(2));
    expect(document.querySelectorAll('.todo-attachment__actions')).toHaveLength(1);
    expect(document.querySelectorAll('.todo-attachment__date[title]')).toHaveLength(2);
    expect(document.querySelector('.todo-attachment__date')?.getAttribute('title')).toContain('12:00:00 AM');
    (document.querySelectorAll('.todo-attachment__select')[1] as HTMLButtonElement).click();
    expect(document.querySelector('.todo-attachment.is-selected .todo-attachment__name')?.textContent).toBe('Second.txt');
    expect(document.querySelector('#todoAttachmentsSelection a[download]')?.getAttribute('href')).toBe('/attachments/' + second.id);
    (document.querySelector('[data-action="insert"]') as HTMLButtonElement).click();
    expect(insertNotes).toHaveBeenCalledWith('[Second.txt](/attachments/' + second.id + ')');
  });

  it('debounces search and discards the old list before requesting the filtered page', async () => {
    mocks.apiFetch.mockResolvedValueOnce(page('Original.txt', 'next')).mockResolvedValueOnce(page('Result.txt'));
    const mod = await setup();
    mod.configureTodoAttachments({ generation: 1, slug: 'alpha', projectId: 1, userId: 7,
      mode: 'create', todoLocalId: null, archived: false, canEditNotes: true, role: 'maintainer', insertNotes: () => true });
    expect(mocks.apiFetch).not.toHaveBeenCalled();
    document.getElementById('todoAttachmentsTab')!.click();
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

  it('supports keyboard tab navigation and keeps one tab in the focus order', async () => {
    mocks.apiFetch.mockResolvedValue(page());
    const mod = await setup();
    mod.configureTodoAttachments({ generation: 1, slug: 'alpha', projectId: 1, userId: 7,
      mode: 'edit', todoLocalId: 3, archived: false, canEditNotes: true, role: 'maintainer', insertNotes: () => true });
    const tabs = document.getElementById('todoContentTabs')!;
    const notes = document.getElementById('todoNotesTab') as HTMLButtonElement;
    const attachments = document.getElementById('todoAttachmentsTab') as HTMLButtonElement;
    notes.focus();
    tabs.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    expect(attachments.getAttribute('aria-selected')).toBe('true');
    expect(attachments.tabIndex).toBe(0);
    expect(notes.tabIndex).toBe(-1);
    await vi.waitFor(() => expect(mocks.apiFetch).toHaveBeenCalledTimes(1));
    tabs.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    expect(notes.getAttribute('aria-selected')).toBe('true');
    expect(document.activeElement).toBe(notes);
  });

  it('keeps archived dialogs read-only even when the server reports maintainer capability', async () => {
    mocks.apiFetch.mockResolvedValue(page());
    const mod = await setup();
    mod.configureTodoAttachments({ generation: 1, slug: 'alpha', projectId: 1, userId: 7,
      mode: 'edit', todoLocalId: 3, archived: true, canEditNotes: false, role: 'maintainer', insertNotes: () => false });
    document.getElementById('todoAttachmentsTab')!.click();
    await vi.waitFor(() => expect(document.querySelector('.todo-attachment')).not.toBeNull());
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
    document.getElementById('todoAttachmentsTab')!.click();
    await vi.waitFor(() => expect((document.getElementById('todoAttachmentUploadButton') as HTMLButtonElement).hidden).toBe(false));
    const input = document.getElementById('todoAttachmentUpload') as HTMLInputElement;
    expect(input.accept).toContain('.pdf');
    expect(input.accept).toContain('.zip');
    expect(document.getElementById('todoAttachmentsFormats')?.textContent).toBe('todo.attachments.formatsRestricted');
    const picker = vi.spyOn(input, 'click').mockImplementation(() => {});
    (document.getElementById('todoAttachmentUploadButton') as HTMLButtonElement).click();
    expect(picker).toHaveBeenCalledOnce();
  });

  it('removes picker restrictions when the server enables unrestricted admission', async () => {
    mocks.apiFetch.mockResolvedValue({ ...page(), admissionPolicy: 'unrestricted', supportedExtensions: [] });
    const mod = await setup();
    mod.configureTodoAttachments({ generation: 1, slug: 'alpha', projectId: 1, userId: 7,
      mode: 'edit', todoLocalId: 3, archived: false, canEditNotes: true, role: 'maintainer', insertNotes: () => true });
    document.getElementById('todoAttachmentsTab')!.click();
    await vi.waitFor(() => expect((document.getElementById('todoAttachmentUploadButton') as HTMLButtonElement).hidden).toBe(false));
    expect((document.getElementById('todoAttachmentUpload') as HTMLInputElement).hasAttribute('accept')).toBe(false);
    expect(document.getElementById('todoAttachmentsFormats')?.textContent).toBe('todo.attachments.formatsUnrestricted');
  });

  it('fails closed when an older backend omits admission capability metadata', async () => {
    const { admissionPolicy: _policy, supportedExtensions: _extensions, ...legacyPage } = page();
    mocks.apiFetch.mockResolvedValue(legacyPage);
    const mod = await setup();
    mod.configureTodoAttachments({ generation: 1, slug: 'alpha', projectId: 1, userId: 7,
      mode: 'edit', todoLocalId: 3, archived: false, canEditNotes: true, role: 'maintainer', insertNotes: () => true });
    document.getElementById('todoAttachmentsTab')!.click();
    await vi.waitFor(() => expect(document.querySelector('.todo-attachment__name')?.textContent).toBe('Requirements.txt'));
    expect((document.getElementById('todoAttachmentUpload') as HTMLInputElement).hasAttribute('accept')).toBe(false);
    expect((document.getElementById('todoAttachmentUpload') as HTMLInputElement).disabled).toBe(true);
    expect((document.getElementById('todoAttachmentUploadButton') as HTMLButtonElement).hidden).toBe(true);
    expect(document.getElementById('todoAttachmentsFormats')?.hidden).toBe(true);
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
    document.getElementById('todoAttachmentsTab')!.click();
    await vi.waitFor(() => expect(document.querySelector('.todo-attachment__name')?.textContent).toBe('Requirements.txt'));
    expect((document.getElementById('todoAttachmentUpload') as HTMLInputElement).hasAttribute('accept')).toBe(false);
    expect((document.getElementById('todoAttachmentUpload') as HTMLInputElement).disabled).toBe(true);
    expect((document.getElementById('todoAttachmentUploadButton') as HTMLButtonElement).hidden).toBe(true);
    expect(document.getElementById('todoAttachmentsFormats')?.hidden).toBe(true);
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
    document.getElementById('todoAttachmentsTab')!.click();
    mocks.slug = 'beta'; mocks.projectId = 2;
    mod.configureTodoAttachments({ ...base, generation: 2, slug: 'beta', projectId: 2 });
    document.getElementById('todoAttachmentsTab')!.click();
    resolveFirst(page('Stale.txt'));
    await Promise.resolve();
    expect(document.body.textContent).not.toContain('Stale.txt');
    resolveSecond(page('Current.txt'));
    await vi.waitFor(() => expect(document.body.textContent).toContain('Current.txt'));
  });

  it('serializes upload batches and restores the upload control after refresh', async () => {
    const upload = deferred<ReturnType<typeof page>['items'][number]>();
    mocks.apiFetch.mockResolvedValue(page());
    mocks.apiFetchForm.mockReturnValue(upload.promise);
    const mod = await setup();
    mod.configureTodoAttachments({ generation: 1, slug: 'alpha', projectId: 1, userId: 7,
      mode: 'edit', todoLocalId: 3, archived: false, canEditNotes: true, role: 'maintainer', insertNotes: () => true });
    document.getElementById('todoAttachmentsTab')!.click();
    await vi.waitFor(() => expect(document.querySelector('.todo-attachment')).not.toBeNull());

    chooseFiles(new File(['one'], 'one.txt'));
    chooseFiles(new File(['two'], 'two.txt'));
    expect(mocks.apiFetchForm).toHaveBeenCalledTimes(1);
    expect((document.getElementById('todoAttachmentUploadButton') as HTMLButtonElement).disabled).toBe(true);

    upload.resolve(page('Uploaded.txt', null, '22222222-2222-4222-8222-222222222222').items[0]);
    await vi.waitFor(() => expect(mocks.apiFetch).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => expect((document.getElementById('todoAttachmentUploadButton') as HTMLButtonElement).disabled).toBe(false));
  });

  it('discards stale pagination when an upload triggers an authoritative refresh', async () => {
    const stalePage = deferred<ReturnType<typeof page>>();
    const refreshed = deferred<ReturnType<typeof page>>();
    mocks.apiFetch
      .mockResolvedValueOnce(page('Original.txt', 'next'))
      .mockReturnValueOnce(stalePage.promise)
      .mockReturnValueOnce(refreshed.promise);
    mocks.apiFetchForm.mockResolvedValue(page('Uploaded.txt', null, '22222222-2222-4222-8222-222222222222').items[0]);
    const mod = await setup();
    mod.configureTodoAttachments({ generation: 1, slug: 'alpha', projectId: 1, userId: 7,
      mode: 'edit', todoLocalId: 3, archived: false, canEditNotes: true, role: 'maintainer', insertNotes: () => true });
    document.getElementById('todoAttachmentsTab')!.click();
    await vi.waitFor(() => expect(document.body.textContent).toContain('Original.txt'));
    document.getElementById('todoAttachmentsScroll')!.dispatchEvent(new Event('scroll'));
    await vi.waitFor(() => expect(mocks.apiFetch).toHaveBeenCalledTimes(2));

    chooseFiles(new File(['new'], 'Uploaded.txt'));
    await vi.waitFor(() => expect(mocks.apiFetch).toHaveBeenCalledTimes(3));
    refreshed.resolve(page('Current.txt'));
    await vi.waitFor(() => expect(document.body.textContent).toContain('Current.txt'));
    stalePage.resolve(page('Stale-page.txt'));
    await Promise.resolve();
    await Promise.resolve();
    expect(document.body.textContent).not.toContain('Stale-page.txt');
    expect(document.body.textContent).toContain('Current.txt');
  });

  it('prevents stale pagination from overwriting a completed rename', async () => {
    const stalePage = deferred<ReturnType<typeof page>>();
    const renamed = page('Renamed.txt').items[0];
    mocks.apiFetch
      .mockResolvedValueOnce(page('Original.txt', 'next'))
      .mockReturnValueOnce(stalePage.promise)
      .mockResolvedValueOnce(renamed);
    mocks.prompt.mockResolvedValue('Renamed.txt');
    const mod = await setup();
    mod.configureTodoAttachments({ generation: 1, slug: 'alpha', projectId: 1, userId: 7,
      mode: 'edit', todoLocalId: 3, archived: false, canEditNotes: true, role: 'maintainer', insertNotes: () => true });
    document.getElementById('todoAttachmentsTab')!.click();
    await vi.waitFor(() => expect(document.body.textContent).toContain('Original.txt'));
    document.getElementById('todoAttachmentsScroll')!.dispatchEvent(new Event('scroll'));
    (document.querySelector('[data-action="rename"]') as HTMLButtonElement).click();
    await vi.waitFor(() => expect(document.body.textContent).toContain('Renamed.txt'));
    stalePage.resolve(page('Stale-page.txt'));
    await Promise.resolve();
    expect(document.body.textContent).toContain('Renamed.txt');
    expect(document.body.textContent).not.toContain('Stale-page.txt');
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
    document.getElementById('todoAttachmentsTab')!.click();
    await vi.waitFor(() => expect(document.body.textContent).toContain('Delete-me.txt'));
    document.getElementById('todoAttachmentsScroll')!.dispatchEvent(new Event('scroll'));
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
    document.getElementById('todoAttachmentsTab')!.click();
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
    document.getElementById('todoAttachmentsTab')!.click();
    await vi.waitFor(() => expect(document.body.textContent).toContain('Current.txt'));
    chooseFiles(new File(['old'], 'Old-upload.txt'));
    await vi.waitFor(() => expect((document.getElementById('todoAttachmentUploadButton') as HTMLButtonElement).disabled).toBe(true));

    mocks.slug = 'beta'; mocks.projectId = 2;
    mod.configureTodoAttachments({ ...base, generation: 2, slug: 'beta', projectId: 2 });
    document.getElementById('todoAttachmentsTab')!.click();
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
    document.getElementById('todoAttachmentsTab')!.click();
    expect(mocks.apiFetch).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain('todo.attachments.nativeUnsupported');
  });
});
