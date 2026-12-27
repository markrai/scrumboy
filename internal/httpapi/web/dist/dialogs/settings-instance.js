import { apiFetch } from '../api.js';
import { t } from '../i18n/index.js';
import { escapeHTML } from '../utils.js';
const ENDPOINT = '/api/admin/instance/config';
const STATES = new Set(['enabled', 'disabled', 'configured', 'not_configured', 'blocked', 'invalid']);
const SOURCES = new Set(['default', 'environment', 'fallback', 'derived', 'managed', 'unset']);
const CATEGORIES = ['features', 'security', 'notifications', 'attachments_storage', 'integrations', 'networking', 'server_database', 'diagnostics'];
const SENSITIVITIES = new Set(['value', 'restricted', 'secret']);
const CAPABILITIES = new Set(['oidc', 'smtp', 'email_notifications', 'password_reset', 'web_push', 'github_app', 'github_webhooks', 'encryption', 'direct_tls']);
const DEPENDENCIES = new Map([
    ['requires_markdown', 'SCRUMBOY_MARKDOWN_NOTES_ENABLED'],
    ['requires_wall', 'SCRUMBOY_WALL_ENABLED'],
    ['requires_attachments', 'SCRUMBOY_ATTACHMENTS_ENABLED'],
    ['requires_oidc', 'OIDC / SSO'],
    ['requires_asset_storage', 'DATA_DIR / asset storage'],
    ['requires_attachment_storage', 'DATA_DIR / attachment storage'],
    ['requires_complete_oidc', 'SCRUMBOY_OIDC_ISSUER, SCRUMBOY_OIDC_CLIENT_ID, SCRUMBOY_OIDC_CLIENT_SECRET, SCRUMBOY_OIDC_REDIRECT_URL'],
    ['requires_valid_smtp', 'SCRUMBOY_SMTP_HOST, SCRUMBOY_SMTP_PORT, SCRUMBOY_SMTP_FROM'],
    ['requires_smtp_and_public_url', 'SMTP, SCRUMBOY_PUBLIC_BASE_URL'],
    ['requires_smtp_public_url_encryption_and_local_auth', 'SMTP, SCRUMBOY_PUBLIC_BASE_URL, SCRUMBOY_ENCRYPTION_KEY, local authentication'],
    ['requires_github_app', 'GitHub App'],
    ['requires_github_app_and_webhook_secret', 'GitHub App, SCRUMBOY_GITHUB_WEBHOOK_SECRET or SCRUMBOY_GITHUB_WEBHOOK_SECRET_FILE'],
]);
const PUSH_REASONS = new Map([
    ['invalid_subscriber', 'settings.customization.push.adminWarning.invalidSubscriber'],
    ['invalid_vapid_public_key', 'settings.customization.push.adminWarning.invalidPublicKey'],
    ['invalid_vapid_private_key', 'settings.customization.push.adminWarning.invalidPrivateKey'],
    ['initialization_failed', 'settings.customization.push.adminWarning.initializationFailed'],
]);
export function canShowInstanceTab(authAvailable, role, slug, publicBoard) {
    return !!authAvailable && role === 'owner' && !slug && !publicBoard;
}
function isRecord(value) {
    return !!value && typeof value === 'object' && !Array.isArray(value);
}
function safeValue(value) {
    if (typeof value !== 'string')
        return '';
    return /^(?:-?\d+|true|false|full|anonymous|starttls|implicit|none|DELETE|TRUNCATE|PERSIST|MEMORY|WAL|OFF|NORMAL|FULL|EXTRA)$/.test(value) ? value : '';
}
export function parseInstanceConfig(value) {
    if (!isRecord(value) || !Array.isArray(value.settings) || !value.settings.length || !Array.isArray(value.capabilities))
        return null;
    const settings = [];
    const capabilities = [];
    const seen = new Set();
    for (const row of value.settings) {
        if (!isRecord(row) || typeof row.key !== 'string' || !/^[A-Z][A-Z0-9_]*$/.test(row.key) || seen.has(row.key) || !CATEGORIES.includes(row.category) || typeof row.label !== 'string' || typeof row.description !== 'string' || !SENSITIVITIES.has(row.sensitivity) || !SOURCES.has(row.source) || !STATES.has(row.state) || typeof row.present !== 'boolean')
            return null;
        seen.add(row.key);
        const safe = row.sensitivity === 'value';
        settings.push({
            key: row.key,
            category: row.category,
            label: row.label,
            description: row.description,
            sensitivity: row.sensitivity,
            source: row.source,
            state: row.state,
            present: row.present,
            value: safe ? safeValue(row.value) : '',
            default: safe ? safeValue(row.default) : '',
            requestedValue: safe ? safeValue(row.requestedValue) : '',
            unit: safe && ['MiB', 'ms', 'bytes'].includes(row.unit) ? row.unit : '',
            reason: typeof row.reason === 'string' ? row.reason : '',
        });
    }
    for (const row of value.capabilities) {
        if (!isRecord(row) || !CAPABILITIES.has(row.key) || seen.has(row.key) || !STATES.has(row.state) || (row.source !== undefined && !SOURCES.has(row.source)))
            return null;
        seen.add(row.key);
        capabilities.push({
            key: row.key,
            state: row.state,
            source: row.source || '',
            reason: typeof row.reason === 'string' ? row.reason : '',
        });
    }
    return { settings, capabilities };
}
function localized(key) {
    return t('settings.instance.' + key);
}
function message(key) {
    return escapeHTML(localized(key));
}
function capabilityLabel(key) {
    switch (key) {
        case 'oidc': return 'OIDC / SSO';
        case 'smtp': return 'SMTP';
        case 'web_push': return 'Web Push';
        case 'github_app': return 'GitHub App';
        case 'email_notifications': return t('settings.customization.emailNotify.title');
        default: return localized('capability.' + key);
    }
}
function reasonLabel(reason) {
    if (!reason)
        return '';
    const dependency = DEPENDENCIES.get(reason);
    if (dependency)
        return t('settings.instance.requires', { dependency });
    const pushReason = PUSH_REASONS.get(reason);
    if (pushReason)
        return t(pushReason);
    return localized(reason === 'invalid_input' ? 'state.invalid' : 'unavailable');
}
function formattedValue(value, unit) {
    return value ? escapeHTML(value + (unit ? ' ' + unit : '')) : '';
}
function status(row) {
    return '<span class="settings-instance__state" data-state="' + escapeHTML(row.state) + '">' + message('state.' + row.state) + '</span>';
}
function source(row) {
    return row.source ? message('source.' + row.source) : '';
}
function fallbackSource(row) {
    return row.source === 'fallback' ? '<span class="settings-instance__fallback">' + source(row) + '</span>' : '';
}
function inactive(row) {
    return row.state !== 'enabled' && row.state !== 'configured';
}
export function renderInstanceTabShell() {
    return '<section id="settingsInstanceRoot" class="settings-section settings-instance" data-keybinding-interactive>' +
        '<h3 class="settings-section__title" data-i18n-text="settings.instance.heading">' + message('heading') + '</h3>' +
        '<p class="settings-section__description muted" data-i18n-text="settings.instance.description">' + message('description') + '</p>' +
        '<div data-instance-body><p class="muted" role="status" data-i18n-text="settings.sharing.loading">' + escapeHTML(t('settings.sharing.loading')) + '</p></div>' +
        '</section>';
}
function controls() {
    return '<div class="settings-instance__controls">' +
        '<div class="settings-instance__filters" role="group" aria-label="' + message('filterLabel') + '" data-i18n-aria-label="settings.instance.filterLabel">' +
        ['inactive', 'active', 'all'].map(filter => '<button type="button" class="btn btn--ghost settings-instance__filter" data-instance-filter="' + filter + '" aria-pressed="' + (filter === 'inactive') + '"><span data-i18n-text="settings.instance.filter.' + filter + '">' + message('filter.' + filter) + '</span> <span data-instance-count="' + filter + '"></span></button>').join('') +
        '</div><input type="search" class="input settings-instance__search" data-instance-search placeholder="' + message('search') + '" aria-label="' + message('search') + '" data-i18n-placeholder="settings.instance.search" data-i18n-aria-label="settings.instance.search">' +
        '</div><p class="muted settings-instance__note" data-i18n-text="settings.instance.note">' + message('note') + '</p>' +
        '<div data-instance-list></div><p class="settings-instance__docs"><a href="https://github.com/markrai/scrumboy/blob/main/docs/environment-variables.md" target="_blank" rel="noopener noreferrer" data-i18n-text="settings.instance.docs">' + message('docs') + '</a></p>';
}
function settingRow(row, open) {
    const value = row.sensitivity === 'value' ? formattedValue(row.value, row.unit) : row.state === 'not_configured' ? '' : message('hidden');
    const defaultValue = formattedValue(row.default, row.unit);
    const requested = formattedValue(row.requestedValue, row.unit);
    const reason = reasonLabel(row.reason);
    return '<details class="settings-instance__row" data-instance-row="' + escapeHTML(row.key) + '"' + (open ? ' open' : '') + '>' +
        '<summary class="settings-instance__summary"><div class="settings-instance__identity"><strong>' + escapeHTML(row.label) + '</strong><code dir="ltr">' + escapeHTML(row.key) + '</code></div>' +
        '<div class="settings-instance__result">' + status(row) + (value ? '<span>' + value + '</span>' : '') + fallbackSource(row) + '</div></summary>' +
        '<div class="settings-instance__detail"><p>' + escapeHTML(row.description) + '</p>' +
        (reason ? '<p class="settings-instance__reason">' + escapeHTML(reason) + '</p>' : '') +
        '<dl class="settings-instance__metadata">' +
        (defaultValue ? '<dt>' + message('source.default') + '</dt><dd>' + defaultValue + '</dd>' : '') +
        (requested ? '<dt>' + message('requested') + '</dt><dd>' + requested + '</dd>' : '') +
        '<dt>' + message('sourceLabel') + '</dt><dd>' + source(row) + '</dd>' +
        '<dt>' + message('environmentEntry') + '</dt><dd>' + message(row.present ? 'present' : 'absent') + '</dd></dl></div></details>';
}
function capabilityRow(row, open) {
    const reason = reasonLabel(row.reason);
    const identity = '<div class="settings-instance__identity"><strong>' + escapeHTML(capabilityLabel(row.key)) + '</strong>' +
        (reason ? '<span class="muted settings-instance__reason">' + escapeHTML(reason) + '</span>' : '') + '</div>';
    const result = '<div class="settings-instance__result">' + status(row) + fallbackSource(row) + '</div>';
    const attrs = ' class="settings-instance__capability" data-instance-capability="' + escapeHTML(row.key) + '"';
    if (!row.source)
        return '<div' + attrs + '>' + identity + result + '</div>';
    return '<details' + attrs + (open ? ' open' : '') + '><summary class="settings-instance__summary">' + identity + result + '</summary>' +
        '<div class="settings-instance__detail"><dl class="settings-instance__metadata"><dt>' + message('sourceLabel') + '</dt><dd>' + source(row) + '</dd></dl></div></details>';
}
function groupHeading(label) {
    return '<h4 class="settings-instance__group">' + escapeHTML(label) + '</h4>';
}
export function bindInstanceTab({ signal, isAllowed }) {
    const root = document.getElementById('settingsInstanceRoot');
    const body = root?.querySelector('[data-instance-body]');
    if (!root || !body || signal.aborted)
        return;
    let view = null;
    let filter = 'inactive';
    let query = '';
    let generation = 0;
    const live = () => !signal.aborted && root.isConnected && isAllowed();
    const clear = () => {
        generation++;
        view = null;
        root.replaceChildren();
    };
    signal.addEventListener('abort', clear, { once: true });
    const renderRows = () => {
        if (!live()) {
            clear();
            return;
        }
        if (!view)
            return;
        const list = root.querySelector('[data-instance-list]');
        if (!list)
            return;
        root.querySelector('[data-instance-search]')?.toggleAttribute('data-instance-search-active', query !== '');
        const matchesSearch = (row, label, extra) => {
            const haystack = [row.key, label, extra, localized('state.' + row.state), row.source ? localized('source.' + row.source) : ''].join(' ').toLocaleLowerCase();
            return haystack.includes(query);
        };
        const matchesFilter = row => filter === 'all' || (filter === 'inactive' ? inactive(row) : !inactive(row));
        const matchingCapabilities = view.capabilities.filter(row => matchesSearch(row, capabilityLabel(row.key), reasonLabel(row.reason)));
        const matchingSettings = view.settings.filter(row => matchesSearch(row, row.label, row.description + ' ' + localized('category.' + row.category) + ' ' + reasonLabel(row.reason)));
        const all = [...matchingCapabilities, ...matchingSettings];
        const open = new Set(Array.from(list.querySelectorAll('details[open]'), element => element.getAttribute('data-instance-row') ?? element.getAttribute('data-instance-capability')));
        const capabilities = matchingCapabilities.filter(matchesFilter);
        const settings = matchingSettings.filter(matchesFilter);
        const groups = [];
        if (capabilities.length)
            groups.push(groupHeading(localized('capabilities')) + capabilities.map(row => capabilityRow(row, open.has(row.key))).join(''));
        for (const category of CATEGORIES) {
            const rows = settings.filter(row => row.category === category);
            if (rows.length)
                groups.push(groupHeading(localized('category.' + category)) + rows.map(row => settingRow(row, open.has(row.key))).join(''));
        }
        list.innerHTML = groups.length ? groups.join('') : '<p class="muted settings-instance__empty" role="status">' + message('noMatches') + '</p>';
        for (const key of ['inactive', 'active', 'all']) {
            const button = root.querySelector('[data-instance-filter="' + key + '"]');
            button?.setAttribute('aria-pressed', String(filter === key));
            const count = root.querySelector('[data-instance-count="' + key + '"]');
            if (count)
                count.textContent = '(' + String(key === 'all' ? all.length : all.filter(row => key === 'inactive' ? inactive(row) : !inactive(row)).length) + ')';
        }
    };
    const fail = (denied) => {
        view = null;
        const key = denied ? 'notAllowed' : 'loadFailed';
        body.innerHTML = '<p role="alert" class="muted" data-i18n-text="settings.instance.' + key + '">' + message(key) + '</p>' +
            (denied ? '' : '<button type="button" class="btn btn--ghost" data-instance-retry data-i18n-text="common.retry">' + escapeHTML(t('common.retry')) + '</button>');
    };
    const load = async () => {
        if (!live()) {
            clear();
            return;
        }
        const request = ++generation;
        view = null;
        body.innerHTML = '<p class="muted" role="status" data-i18n-text="settings.sharing.loading">' + escapeHTML(t('settings.sharing.loading')) + '</p>';
        try {
            const raw = await apiFetch(ENDPOINT, { method: 'GET', cache: 'no-store', signal });
            if (!live() || request !== generation)
                return;
            view = parseInstanceConfig(raw);
            if (!view) {
                fail(false);
                return;
            }
            body.innerHTML = controls();
            renderRows();
        }
        catch (err) {
            if (!live() || request !== generation)
                return;
            fail([401, 403, 404].includes(err?.status));
        }
    };
    root.addEventListener('click', event => {
        if (!live()) {
            clear();
            return;
        }
        if (!(event.target instanceof Element))
            return;
        if (event.target.closest('[data-instance-retry]')) {
            void load();
            return;
        }
        const button = event.target.closest('[data-instance-filter]');
        if (button && view) {
            const value = button.getAttribute('data-instance-filter');
            if (['inactive', 'active', 'all'].includes(value)) {
                filter = value;
                renderRows();
            }
        }
    }, { signal });
    root.addEventListener('input', event => {
        if (event.target instanceof HTMLInputElement && event.target.hasAttribute('data-instance-search')) {
            query = event.target.value.trim().toLocaleLowerCase();
            renderRows();
        }
    }, { signal });
    document.addEventListener('scrumboy:i18n-locale-changed', renderRows, { signal });
    void load();
}
