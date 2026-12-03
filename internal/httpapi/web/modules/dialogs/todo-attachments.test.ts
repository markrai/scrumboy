// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  apiFetch: vi.fn(),
  apiFetchForm: vi.fn(),
  kind: 'browser' as 'browser' | 'capacitor',
  slug: 'alpha',
  projectId: 1,
  userId: 7,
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
  formatDate: () => 'date',
  apiErrorMessage: () => 'error',
}));
vi.mock('../utils.js', () => ({
  escapeHTML: (value: unknown) => String(value),
  showConfirmDialog: vi.fn(async () => true),
  showPromptDialog: vi.fn(async () => null),
  showToast: vi.fn(),
}));

function mount(): void {
  document.body.innerHTML = `
    <div id="todoContentTabs"><button id="todoNotesTab"></button><button id="todoAttachmentsTab"></button></div>
    <div id="todoNotesPanel"></div><div id="todoAttachmentsPanel" hidden></div>
    <button id="todoAttachmentUploadButton" type="button">Upload</button><input id="todoAttachmentUpload" type="file" hidden />
    <div id="todoAttachmentsStatus"></div><div id="todoAttachmentsList"></div>
    <button id="todoAttachmentsMore"></button>`;
}

function page(filename = 'Requirements.txt') {
  return {
    items: [{ id: '11111111-1111-4111-8111-111111111111', filename, sizeBytes: 8,
      uploadedAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z',
      uploader: { publicId: 'u', name: 'User' }, fileExtension: 'txt', detectedMediaType: 'text/plain' }],
    nextCursor: null, canManage: true, canUpload: true,
  };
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
    mocks.kind = 'browser'; mocks.slug = 'alpha'; mocks.projectId = 1; mocks.userId = 7;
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
    const picker = vi.spyOn(input, 'click').mockImplementation(() => {});
    (document.getElementById('todoAttachmentUploadButton') as HTMLButtonElement).click();
    expect(picker).toHaveBeenCalledOnce();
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
