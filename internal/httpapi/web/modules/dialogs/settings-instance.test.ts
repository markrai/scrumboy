// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { apiFetchMock } = vi.hoisted(() => ({ apiFetchMock: vi.fn() }));
vi.mock('../api.js', () => ({ apiFetch: apiFetchMock }));
vi.mock('../i18n/index.js', () => ({
  t: (key: string, values?: { dependency?: string }) => values?.dependency ? key + ': ' + values.dependency : key,
}));
vi.mock('../utils.js', () => ({
  escapeHTML: (value: string) => String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;'),
}));

import { bindInstanceTab, canShowInstanceTab, parseInstanceConfig, renderInstanceTabShell } from './settings-instance.js';

const endpoint = '/api/admin/instance/config';
const fixture = {
  settings: [
    {
      key: 'SCRUMBOY_MARKDOWN_NOTES_ENABLED',
      category: 'features', label: 'Markdown notes', description: 'Enable Markdown notes.',
      sensitivity: 'value', source: 'default', state: 'enabled', present: false, value: 'true', default: 'true',
    },
    {
      key: 'SCRUMBOY_MERMAID_NOTES_ENABLED',
      category: 'features', label: 'Mermaid diagrams', description: 'Render diagrams.',
      sensitivity: 'value', source: 'environment', state: 'blocked', present: true, value: 'false',
      requestedValue: 'true', default: 'true', reason: 'requires_markdown',
    },
    {
      key: 'SCRUMBOY_ATTACHMENT_MAX_MB',
      category: 'attachments_storage', label: 'Maximum attachment size', description: 'Maximum size.',
      sensitivity: 'value', source: 'fallback', state: 'invalid', present: true, value: '10', default: '10', unit: 'MiB',
      reason: 'invalid_input',
    },
    {
      key: 'SCRUMBOY_SMTP_PASSWORD',
      category: 'notifications', label: 'SMTP password', description: 'Optional credential.',
      sensitivity: 'secret', source: 'environment', state: 'configured', present: true,
      value: 'secret-sentinel', default: 'secret-default', requestedValue: 'secret-requested',
    },
  ],
  capabilities: [
    { key: 'smtp', state: 'not_configured' },
    { key: 'github_app', state: 'enabled', source: 'managed' },
  ],
};

let controller: AbortController | undefined;
let allowed = true;

function root(): HTMLElement {
  return document.getElementById('settingsInstanceRoot')!;
}

function mount(): AbortController {
  document.body.innerHTML = renderInstanceTabShell();
  controller = new AbortController();
  bindInstanceTab({ signal: controller.signal, isAllowed: () => allowed });
  return controller;
}

async function settle(): Promise<void> {
  for (let i = 0; i < 8; i++) await Promise.resolve();
}

function clickFilter(filter: string): void {
  root().querySelector<HTMLButtonElement>('[data-instance-filter="' + filter + '"]')!.click();
}

function row(key: string): HTMLDetailsElement | null {
  return root().querySelector<HTMLDetailsElement>('[data-instance-row="' + key + '"]');
}

function search(value: string): void {
  const input = root().querySelector<HTMLInputElement>('[data-instance-search]')!;
  input.value = value;
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

describe('Instance configuration visibility', () => {
  it('requires the exact system Owner role in a top-level authenticated view', () => {
    expect(canShowInstanceTab(true, 'owner', null, false)).toBe(true);
    for (const role of ['admin', 'user', 'guest', 'maintainer', undefined, null]) {
      expect(canShowInstanceTab(true, role, null, false)).toBe(false);
    }
    expect(canShowInstanceTab(false, 'owner', null, false)).toBe(false);
    expect(canShowInstanceTab(true, 'owner', 'project', false)).toBe(false);
    expect(canShowInstanceTab(true, 'owner', 'temporary-board', false)).toBe(false);
    expect(canShowInstanceTab(true, 'owner', null, true)).toBe(false);
  });
});

describe('Settings Instance tab', () => {
  beforeEach(() => {
    apiFetchMock.mockReset();
    allowed = true;
  });

  afterEach(() => {
    controller?.abort();
    controller = undefined;
    document.body.innerHTML = '';
  });

  it('loads only through the read-only endpoint and defaults to inactive environment settings', async () => {
    apiFetchMock.mockResolvedValue(fixture);
    const current = mount();
    await settle();
    expect(apiFetchMock).toHaveBeenCalledExactlyOnceWith(endpoint, { method: 'GET', cache: 'no-store', signal: current.signal });
    expect(Array.from(root().querySelectorAll('[data-instance-filter]'), button => button.getAttribute('data-instance-filter'))).toEqual(['active', 'inactive', 'all']);
    expect(root().querySelector('[data-instance-filter="all"] [data-i18n-text]')?.textContent).toBe('board.filters.all');
    expect(root().querySelector('[data-instance-filter="inactive"]')?.getAttribute('aria-pressed')).toBe('true');
    expect(root().querySelector('[data-instance-count="all"]')?.textContent).toBe('(4)');
    expect(root().querySelector('[data-instance-count="inactive"]')?.textContent).toBe('(2)');
    expect(row('SCRUMBOY_MARKDOWN_NOTES_ENABLED')).toBeNull();
    expect(row('SCRUMBOY_MERMAID_NOTES_ENABLED')?.querySelector('[data-state="blocked"]')).not.toBeNull();
    expect(row('SCRUMBOY_ATTACHMENT_MAX_MB')?.textContent).toContain('10 MiB');
    expect(root().querySelector('[data-instance-capability="smtp"]')).toBeNull();
    expect(root().querySelector('[data-instance-capability="github_app"]')).toBeNull();
    clickFilter('active');
    expect(row('SCRUMBOY_MARKDOWN_NOTES_ENABLED')).not.toBeNull();
    expect(row('SCRUMBOY_MERMAID_NOTES_ENABLED')).toBeNull();
    expect(root().querySelector('[data-instance-capability="github_app"]')).toBeNull();
    clickFilter('all');
    expect(root().querySelectorAll('[data-instance-row]')).toHaveLength(4);
    expect(root().querySelectorAll('[data-instance-capability]')).toHaveLength(0);
    expect(apiFetchMock).toHaveBeenCalledTimes(1);
  });

  it('searches labels and exact variable names without issuing network requests', async () => {
    apiFetchMock.mockResolvedValue(fixture);
    mount();
    await settle();
    clickFilter('all');
    search('scrumboy_mermaid');
    expect(root().querySelectorAll('[data-instance-row]')).toHaveLength(1);
    expect(row('SCRUMBOY_MERMAID_NOTES_ENABLED')).not.toBeNull();
    search('maximum attachment');
    expect(row('SCRUMBOY_ATTACHMENT_MAX_MB')).not.toBeNull();
    search('no such setting');
    expect(root().textContent).toContain('settings.instance.noMatches');
    expect(apiFetchMock).toHaveBeenCalledTimes(1);
  });

  it('updates all filter counts from the search independently of the selected filter', async () => {
    apiFetchMock.mockResolvedValue(fixture);
    mount();
    await settle();
    const counts = () => ['inactive', 'active', 'all'].map(key =>
      root().querySelector('[data-instance-count="' + key + '"]')?.textContent);
    expect(counts()).toEqual(['(2)', '(2)', '(4)']);
    search('  SMTP  ');
    expect(counts()).toEqual(['(0)', '(1)', '(1)']);
    expect(root().querySelector('[data-instance-capability="smtp"]')).toBeNull();
    expect(row('SCRUMBOY_SMTP_PASSWORD')).toBeNull();
    clickFilter('active');
    expect(counts()).toEqual(['(0)', '(1)', '(1)']);
    expect(root().querySelector('[data-instance-capability="smtp"]')).toBeNull();
    expect(row('SCRUMBOY_SMTP_PASSWORD')).not.toBeNull();
    clickFilter('all');
    expect(counts()).toEqual(['(0)', '(1)', '(1)']);
    expect(root().querySelectorAll('[data-instance-row], [data-instance-capability]')).toHaveLength(1);
    search('no such setting');
    expect(counts()).toEqual(['(0)', '(0)', '(0)']);
    search('');
    expect(counts()).toEqual(['(2)', '(2)', '(4)']);
    expect(apiFetchMock).toHaveBeenCalledTimes(1);
  });

  it('marks the search as active until its effective query is cleared, even after blur', async () => {
    apiFetchMock.mockResolvedValue(fixture);
    mount();
    await settle();
    const input = root().querySelector<HTMLInputElement>('[data-instance-search]')!;
    expect(input.hasAttribute('data-instance-search-active')).toBe(false);
    input.focus();
    search('smtp');
    expect(input.hasAttribute('data-instance-search-active')).toBe(true);
    input.blur();
    clickFilter('all');
    expect(input.hasAttribute('data-instance-search-active')).toBe(true);
    search('no such setting');
    expect(input.hasAttribute('data-instance-search-active')).toBe(true);
    search('   ');
    expect(input.hasAttribute('data-instance-search-active')).toBe(false);
    search('smtp');
    search('');
    expect(input.hasAttribute('data-instance-search-active')).toBe(false);
  });

  it('keeps ordinary provenance in expanded details and fallback visible in the summary', async () => {
    apiFetchMock.mockResolvedValue(fixture);
    mount();
    await settle();
    clickFilter('all');
    const markdown = row('SCRUMBOY_MARKDOWN_NOTES_ENABLED')!;
    const mermaid = row('SCRUMBOY_MERMAID_NOTES_ENABLED')!;
    const attachment = row('SCRUMBOY_ATTACHMENT_MAX_MB')!;
    expect(markdown.querySelector('summary')?.textContent).not.toContain('settings.instance.source.default');
    expect(mermaid.querySelector('summary')?.textContent).not.toContain('settings.instance.source.environment');
    expect(mermaid.querySelector('.settings-instance__detail')?.textContent).toContain('settings.instance.source.environment');
    expect(markdown.querySelector('.settings-instance__detail')?.textContent).toContain('settings.instance.absent');
    expect(attachment.querySelector('summary .settings-instance__fallback')?.textContent).toBe('settings.instance.source.fallback');
    expect(attachment.querySelector('summary')?.textContent).toContain('10 MiB');
    search('source.environment');
    expect(row('SCRUMBOY_MERMAID_NOTES_ENABLED')).not.toBeNull();
  });

  it('excludes service capabilities from the inventory, counts and search', async () => {
    apiFetchMock.mockResolvedValue(fixture);
    mount();
    await settle();
    clickFilter('all');
    expect(root().textContent).not.toContain('settings.instance.capabilities');
    expect(root().querySelectorAll('[data-instance-capability]')).toHaveLength(0);
    expect(root().querySelectorAll('[data-instance-row]')).toHaveLength(4);
    search('github_app');
    expect(root().textContent).toContain('settings.instance.noMatches');
    expect(root().querySelector('[data-instance-count="all"]')?.textContent).toBe('(0)');
    search('');
    expect(root().querySelector('[data-instance-count="all"]')?.textContent).toBe('(4)');
    expect(apiFetchMock).toHaveBeenCalledTimes(1);
  });

  it('shows dependency, requested value, provenance and environment presence in expandable details', async () => {
    apiFetchMock.mockResolvedValue(fixture);
    mount();
    await settle();
    const details = row('SCRUMBOY_MERMAID_NOTES_ENABLED')!;
    expect(details.open).toBe(false);
    details.open = true;
    expect(details.textContent).toContain('SCRUMBOY_MARKDOWN_NOTES_ENABLED');
    expect(details.textContent).toContain('settings.instance.requested');
    expect(details.textContent).toContain('settings.instance.source.environment');
    expect(details.textContent).toContain('settings.instance.present');
    document.dispatchEvent(new Event('scrumboy:i18n-locale-changed'));
    expect(row('SCRUMBOY_MERMAID_NOTES_ENABLED')?.open).toBe(true);
    expect(apiFetchMock).toHaveBeenCalledTimes(1);
  });

  it('never renders secret values and escapes untrusted labels and descriptions', async () => {
    const malicious = {
      ...fixture,
      settings: [...fixture.settings, {
        ...fixture.settings[0],
        key: 'SCRUMBOY_DRAWING_ENABLED', label: '<img src=x onerror=alert(1)>',
        description: '<script>alert(1)</script>', value: '<img src=x>', requestedValue: 'unapproved-raw',
      }],
    };
    apiFetchMock.mockResolvedValue(malicious);
    mount();
    await settle();
    clickFilter('all');
    const secret = row('SCRUMBOY_SMTP_PASSWORD')!;
    expect(secret.textContent).toContain('settings.instance.hidden');
    expect(root().innerHTML).not.toContain('secret-sentinel');
    expect(root().innerHTML).not.toContain('secret-default');
    expect(root().innerHTML).not.toContain('secret-requested');
    expect(root().innerHTML).not.toContain('unapproved-raw');
    expect(root().querySelector('img, script, [onerror]')).toBeNull();
    expect(row('SCRUMBOY_DRAWING_ENABLED')?.textContent).toContain('<img src=x onerror=alert(1)>');
  });

  it.each([401, 403, 404])('does not show configuration when the server denies access (%s)', async status => {
    apiFetchMock.mockRejectedValue(Object.assign(new Error('private error'), { status }));
    mount();
    await settle();
    expect(root().textContent).toContain('settings.instance.notAllowed');
    expect(root().textContent).not.toContain('private error');
    expect(root().querySelector('[data-instance-list], [data-instance-retry]')).toBeNull();
  });

  it('offers retry for malformed responses and temporary failures', async () => {
    apiFetchMock.mockResolvedValueOnce({ settings: [] }).mockResolvedValueOnce(fixture);
    mount();
    await settle();
    expect(root().textContent).toContain('settings.instance.loadFailed');
    root().querySelector<HTMLButtonElement>('[data-instance-retry]')!.click();
    await settle();
    expect(row('SCRUMBOY_MERMAID_NOTES_ENABLED')).not.toBeNull();
    expect(apiFetchMock).toHaveBeenCalledTimes(2);
  });

  it('clears the rendered inventory and ignores late responses after close or a role change', async () => {
    let release: (value: unknown) => void = () => {};
    apiFetchMock.mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
    const first = mount();
    first.abort();
    release(fixture);
    await settle();
    expect(root().innerHTML).toBe('');
    apiFetchMock.mockResolvedValueOnce(fixture);
    mount();
    await settle();
    expect(row('SCRUMBOY_MERMAID_NOTES_ENABLED')).not.toBeNull();
    allowed = false;
    document.dispatchEvent(new Event('scrumboy:i18n-locale-changed'));
    expect(root().innerHTML).toBe('');
  });

  it('does not make an API request when the role or route is already ineligible', async () => {
    allowed = false;
    mount();
    await settle();
    expect(apiFetchMock).not.toHaveBeenCalled();
    expect(root().innerHTML).toBe('');
  });

  it('rejects malformed rows and duplicate keys rather than guessing state', () => {
    for (const bad of [null, {}, { settings: [], capabilities: [] }, {
      ...fixture, settings: [{ ...fixture.settings[0], state: 'unknown' }],
    }, {
      ...fixture, settings: [{ ...fixture.settings[0], present: 'yes' }],
    }, {
      ...fixture, settings: [fixture.settings[0], fixture.settings[0]],
    }, {
      ...fixture, capabilities: [{ key: 'smtp', state: 'unknown' }],
    }]) expect(parseInstanceConfig(bad)).toBeNull();
    expect(parseInstanceConfig(fixture)?.settings.find(row => row.key === 'SCRUMBOY_SMTP_PASSWORD')?.value).toBe('');
  });
});
