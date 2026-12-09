import { apiFetch } from '../api.js';
import { attachDialogClose, bindDialogLocale, escapeHTML, showConfirmDialog, showToast } from '../utils.js';
import { apiErrorMessageOrRaw, formatDate, hydrateI18n, t } from '../i18n/index.js';
const DATE_OPTS = { month: "short", day: "numeric", year: "numeric" };
/** Hard bound on list walks so a hostile/nextCursor loop cannot grow without limit. */
export const MAX_LIST_PAGES = 100;
/**
 * Bumped on Settings teardown, logout and account switching so in-flight mint/create/delete
 * completions cannot reopen dialogs, show secrets, revoke under another session, or rerender.
 */
let serviceAccountsLifecycleGeneration = 0;
/** Closers for open SA management / plaintext dialogs; invoked on lifecycle invalidation. */
const openServiceAccountDialogClosers = new Set();
/** Account-scoped locks include the lifecycle generation so an old session cannot block a new one. */
const serviceAccountMutationLocks = new Set();
function registerServiceAccountDialogCloser(close) {
    openServiceAccountDialogClosers.add(close);
    return () => {
        openServiceAccountDialogClosers.delete(close);
    };
}
/**
 * Ends the current service-account UI lifecycle: closes open token/plaintext dialogs
 * (clearing any displayed secret) and invalidates in-flight completion handlers.
 * Does not issue revoke/cleanup mutations — those must not run under a different session.
 */
export function invalidateServiceAccountsLifecycle() {
    serviceAccountsLifecycleGeneration++;
    const closers = [...openServiceAccountDialogClosers];
    openServiceAccountDialogClosers.clear();
    for (const close of closers) {
        try {
            close();
        }
        catch {
            // Best-effort UI cleanup only.
        }
    }
}
/** Test helper: current lifecycle generation. */
export function getServiceAccountsLifecycleGeneration() {
    return serviceAccountsLifecycleGeneration;
}
function lifecycleStillValid(generation) {
    return generation === serviceAccountsLifecycleGeneration;
}
function projectRoleI18nKey(role) {
    switch (role) {
        case "viewer": return "board.members.role.viewer";
        case "contributor": return "board.members.role.contributor";
        case "maintainer": return "board.members.role.maintainer";
        default: return null;
    }
}
function localizedProjectRole(role) {
    const key = projectRoleI18nKey(role);
    return key ? t(key) : role;
}
function persistedAutoJoinStatusHTML(role) {
    const key = role ? projectRoleI18nKey(role) : null;
    if (!key) {
        return `<span class="muted" data-i18n-text="settings.serviceAccounts.autoJoin.off">Off</span>`;
    }
    return `<span class="status-pill status-pill--active"><span data-i18n-text="settings.serviceAccounts.autoJoin.statusEnabled">Enabled</span>: <span data-i18n-text="${key}">${escapeHTML(localizedProjectRole(role))}</span></span>`;
}
/** Follows nextCursor to the end so no account or token is hidden behind a page boundary. */
export async function fetchAllPages(path) {
    const out = [];
    let cursor = "";
    const seen = new Set();
    for (let page = 0; page < MAX_LIST_PAGES; page++) {
        if (cursor) {
            if (seen.has(cursor)) {
                throw new Error("service-account list returned a repeated cursor");
            }
            seen.add(cursor);
        }
        const sep = path.includes("?") ? "&" : "?";
        const res = await apiFetch(`${path}${sep}limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`);
        out.push(...(res?.items ?? []));
        if (!res?.nextCursor) {
            return out;
        }
        cursor = res.nextCursor;
    }
    throw new Error("service-account list incomplete: page limit reached while more results remain");
}
export async function renderServiceAccountsSectionHTML(isOwner) {
    let body;
    try {
        const items = await fetchAllPages("/api/admin/service-accounts");
        body = items.length === 0
            ? `<div class="muted" data-i18n-text="settings.serviceAccounts.empty">No service accounts yet.</div>`
            : `
        <table class="users-table">
          <thead>
            <tr>
              <th data-i18n-text="settings.serviceAccounts.table.name">Name</th>
              <th data-i18n-text="settings.serviceAccounts.autoJoin.column">Auto-join</th>
              <th data-i18n-text="settings.serviceAccounts.table.created">Created</th>
              <th data-i18n-text="settings.users.table.actions">Actions</th>
            </tr>
          </thead>
          <tbody>
            ${items.map((a) => `
              <tr>
                <td>${escapeHTML(a.name)}</td>
                <td data-sa-auto-join-status data-sa-id="${a.userId}">${persistedAutoJoinStatusHTML(a.autoJoinRole)}</td>
                <td>${escapeHTML(formatDate(a.createdAt, DATE_OPTS))}</td>
                <td>
                  <div class="users-table__actions">
                    <button class="btn btn--ghost btn--small" data-action="sa-tokens" data-sa-id="${a.userId}" data-sa-name="${escapeHTML(a.name)}" data-i18n-text="settings.serviceAccounts.actions.tokens">Tokens</button>
                    ${isOwner ? `<button class="btn btn--ghost btn--small" data-action="sa-auto-join-manage" data-sa-id="${a.userId}" data-sa-name="${escapeHTML(a.name)}" data-sa-role="${escapeHTML(a.autoJoinRole ?? "")}" data-i18n-text="settings.serviceAccounts.autoJoin.manage">Auto-join settings</button>` : ""}
                    ${isOwner ? `<button class="btn btn--danger btn--small" data-action="sa-delete" data-sa-id="${a.userId}" data-sa-name="${escapeHTML(a.name)}" data-i18n-text="settings.serviceAccounts.actions.delete">Delete</button>` : ""}
                  </div>
                </td>
              </tr>`).join("")}
          </tbody>
        </table>`;
    }
    catch (err) {
        body = `<div class="muted" role="alert">${escapeHTML(apiErrorMessageOrRaw(err, { fallbackKey: "settings.serviceAccounts.loadFailed" }))}</div>`;
    }
    return `
    <div class="settings-section" style="margin-top: 24px;">
      <div class="settings-section__title" data-i18n-text="settings.serviceAccounts.title">Service accounts</div>
      <div class="settings-section__description muted" data-i18n-text="settings.serviceAccounts.description">Non-interactive identities for integrations. A service account can't sign in, holds no system role, and reaches only the projects it is added to as a member.</div>
      <p class="muted" id="serviceAccountAutoJoinHelp" data-i18n-text="settings.serviceAccounts.autoJoin.help">Auto-join is off by default. The selected role applies to future durable projects. Maintainer grants project administration, including deletion where permitted. Disabling auto-join does not remove existing memberships.</p>
      ${body}
      <form id="createServiceAccountForm" class="api-tokens-create">
        <label class="field api-tokens-create__name">
          <div class="field__label" data-i18n-text="settings.serviceAccounts.create.nameLabel">Name</div>
          <input type="text" id="createServiceAccountName" class="input" data-i18n-placeholder="settings.serviceAccounts.create.namePlaceholder" placeholder="e.g. plans-bot" maxlength="200" required />
        </label>
        <button type="submit" class="btn" id="createServiceAccountSubmit" data-i18n-text="settings.serviceAccounts.create.submit">Create service account</button>
      </form>
    </div>
  `;
}
function clearPlaintextTokenInput(dialog) {
    const input = dialog.querySelector("#saTokenCreatedDisplay");
    if (input) {
        input.value = "";
        input.removeAttribute("value");
    }
}
/** Shows a freshly minted token once, with a copy action. Dialog cleanup removes secret-bearing DOM. */
function showServiceTokenCreatedDialog(token) {
    const dialog = document.createElement("dialog");
    dialog.className = "dialog";
    dialog.dataset.saTokenCreatedDialog = "1";
    dialog.innerHTML = `
    <div class="dialog__form">
      <div class="dialog__header">
        <div class="dialog__title" data-i18n-text="settings.serviceAccounts.tokenCreated.title">Service token created</div>
        <button class="btn btn--ghost" type="button" id="saTokenCreatedClose" aria-label="Close" data-i18n-aria-label="common.close">✕</button>
      </div>
      <p class="muted" role="alert" data-i18n-text="settings.serviceAccounts.tokenCreated.warning">Copy this token now — it won't be shown again.</p>
      <div class="field" style="margin: 12px 0;">
        <input type="text" id="saTokenCreatedDisplay" class="input" readonly value="${escapeHTML(token)}" style="font-size: 12px;" />
      </div>
      <div class="dialog__footer">
        <div class="spacer"></div>
        <button type="button" class="btn" id="saTokenCreatedCopy" data-i18n-text="settings.serviceAccounts.tokenCreated.copy">Copy</button>
        <button type="button" class="btn" id="saTokenCreatedDone" data-i18n-text="settings.serviceAccounts.tokenCreated.done">Done</button>
      </div>
    </div>
  `;
    document.body.appendChild(dialog);
    dialog.showModal();
    const releaseLocale = bindDialogLocale(dialog);
    let unregister = () => { };
    const close = attachDialogClose(dialog, releaseLocale, () => {
        clearPlaintextTokenInput(dialog);
        unregister();
    });
    unregister = registerServiceAccountDialogCloser(close);
    dialog.querySelector("#saTokenCreatedClose")?.addEventListener("click", close);
    dialog.querySelector("#saTokenCreatedDone")?.addEventListener("click", close);
    dialog.addEventListener("click", (e) => {
        if (e.target === dialog)
            close();
    });
    const input = dialog.querySelector("#saTokenCreatedDisplay");
    dialog.querySelector("#saTokenCreatedCopy")?.addEventListener("click", async () => {
        try {
            await navigator.clipboard.writeText(input?.value ?? "");
            showToast(t("settings.serviceAccounts.tokenCreated.copied"));
        }
        catch {
            input?.select();
            showToast(t("settings.serviceAccounts.tokenCreated.copyManual"));
        }
    });
}
/**
 * Best-effort revoke when a mint 2xx response lacked a usable secret, or when the
 * mint dialog was dismissed in the same authenticated lifecycle before the secret
 * could be shown. Failures are swallowed — the caller already warns when needed.
 */
async function bestEffortRevokeServiceToken(tokenId) {
    try {
        await apiFetch(`/api/admin/service-tokens/${encodeURIComponent(String(tokenId))}`, { method: "DELETE" });
    }
    catch {
        // Caller already warned; nothing more to surface.
    }
}
function renderTokenRows(tokens) {
    if (tokens.length === 0) {
        return `<div class="muted" data-i18n-text="settings.serviceAccounts.tokens.empty">No tokens yet.</div>`;
    }
    return `
    <table class="api-tokens-table">
      <thead>
        <tr>
          <th data-i18n-text="settings.profile.apiTokens.table.name">Name</th>
          <th data-i18n-text="settings.profile.apiTokens.table.created">Created</th>
          <th data-i18n-text="settings.profile.apiTokens.table.lastUsed">Last used</th>
          <th data-i18n-text="settings.profile.apiTokens.table.status">Status</th>
          <th data-i18n-text="settings.profile.apiTokens.table.actions">Actions</th>
        </tr>
      </thead>
      <tbody>
        ${tokens.map((tok) => `
          <tr>
            <td>${tok.name ? escapeHTML(tok.name) : `<span class="muted" data-i18n-text="settings.profile.apiTokens.unnamed">(unnamed)</span>`}</td>
            <td>${escapeHTML(formatDate(tok.createdAt, DATE_OPTS))}</td>
            <td>${tok.lastUsedAt ? escapeHTML(formatDate(tok.lastUsedAt, DATE_OPTS)) : `<span class="muted" data-i18n-text="settings.profile.apiTokens.neverUsed">Never used</span>`}</td>
            <td>${tok.revokedAt
        ? `<span class="status-pill status-pill--revoked" data-i18n-text="settings.profile.apiTokens.badge.revoked">Revoked</span>`
        : `<span class="status-pill status-pill--active" data-i18n-text="settings.profile.apiTokens.badge.active">Active</span>`}</td>
            <td>${tok.revokedAt ? "" : `<button class="btn btn--danger btn--small" data-action="sa-revoke" data-token-id="${tok.tokenId}" data-token-name="${escapeHTML(tok.name ?? "")}" data-i18n-text="settings.profile.apiTokens.actions.revoke">Revoke</button>`}</td>
          </tr>`).join("")}
      </tbody>
    </table>`;
}
/** Token management dialog for one service account; minting is Owner-only (server-enforced). */
async function showServiceAccountTokensDialog(accountId, accountName, isOwner) {
    const dialog = document.createElement("dialog");
    dialog.className = "dialog";
    dialog.dataset.saTokensDialog = "1";
    dialog.innerHTML = `
    <div class="dialog__form">
      <div class="dialog__header">
        <div class="dialog__title" id="saTokensTitle">${escapeHTML(t("settings.serviceAccounts.tokens.title", { name: accountName }))}</div>
        <button class="btn btn--ghost" type="button" id="saTokensClose" aria-label="Close" data-i18n-aria-label="common.close">✕</button>
      </div>
      <div id="saTokensBody"></div>
      ${isOwner ? `
        <form id="saTokenMintForm" class="api-tokens-create">
          <label class="field api-tokens-create__name">
            <div class="field__label" data-i18n-text="settings.profile.apiTokens.create.nameLabel">Name (optional)</div>
            <input type="text" id="saTokenMintName" class="input" maxlength="200" placeholder="e.g. production" data-i18n-placeholder="settings.serviceAccounts.tokens.namePlaceholder" />
          </label>
          <button type="submit" class="btn" id="saTokenMintSubmit" data-i18n-text="settings.profile.apiTokens.create.submit">Create token</button>
        </form>` : `<p class="muted" data-i18n-text="settings.serviceAccounts.tokens.ownerOnlyMint">Only the system owner can create service tokens.</p>`}
    </div>
  `;
    document.body.appendChild(dialog);
    dialog.showModal();
    const syncTitleLocale = () => {
        const title = dialog.querySelector("#saTokensTitle");
        if (title)
            title.textContent = t("settings.serviceAccounts.tokens.title", { name: accountName });
    };
    const releaseLocale = bindDialogLocale(dialog, syncTitleLocale);
    let dialogAlive = true;
    let refreshGeneration = 0;
    let unregister = () => { };
    const close = attachDialogClose(dialog, releaseLocale, () => {
        dialogAlive = false;
        refreshGeneration++;
        unregister();
    });
    unregister = registerServiceAccountDialogCloser(close);
    dialog.querySelector("#saTokensClose")?.addEventListener("click", close);
    dialog.addEventListener("click", (e) => {
        if (e.target === dialog)
            close();
    });
    const bodyEl = dialog.querySelector("#saTokensBody");
    const pendingRevokes = new Set();
    const wireRevokeButtons = () => {
        bodyEl.querySelectorAll('[data-action="sa-revoke"]').forEach((btn) => {
            btn.addEventListener("click", async () => {
                if (!dialogAlive)
                    return;
                const id = btn.getAttribute("data-token-id");
                if (!id || pendingRevokes.has(id))
                    return;
                const name = btn.getAttribute("data-token-name") || t("settings.profile.apiTokens.unnamed");
                const confirmed = await showConfirmDialog(t("settings.profile.apiTokens.revoke.confirmMessage", { name }), t("settings.profile.apiTokens.revoke.confirmTitle"), t("settings.profile.apiTokens.revoke.confirmAction"));
                if (!dialogAlive || !confirmed || pendingRevokes.has(id))
                    return;
                pendingRevokes.add(id);
                if (btn instanceof HTMLButtonElement)
                    btn.disabled = true;
                try {
                    try {
                        await apiFetch(`/api/admin/service-tokens/${encodeURIComponent(id)}`, { method: "DELETE" });
                    }
                    catch (err) {
                        if (err?.status !== 404) {
                            if (dialogAlive) {
                                showToast(apiErrorMessageOrRaw(err, { fallbackKey: "settings.profile.apiTokens.toast.revokeFailed" }));
                                if (btn instanceof HTMLButtonElement)
                                    btn.disabled = false;
                            }
                            return;
                        }
                    }
                    if (dialogAlive)
                        showToast(t("settings.profile.apiTokens.toast.revoked"));
                }
                finally {
                    pendingRevokes.delete(id);
                }
                if (dialogAlive) {
                    try {
                        await refresh();
                    }
                    catch {
                        // Revocation already succeeded; refresh is best-effort.
                    }
                }
            });
        });
    };
    const refresh = async () => {
        const generation = ++refreshGeneration;
        try {
            const items = await fetchAllPages(`/api/admin/service-accounts/${accountId}/tokens`);
            if (!dialogAlive || generation !== refreshGeneration)
                return;
            bodyEl.innerHTML = renderTokenRows(items);
            // Dynamically inserted rows need locale hydration after render.
            hydrateI18n(bodyEl);
            wireRevokeButtons();
        }
        catch (err) {
            if (!dialogAlive || generation !== refreshGeneration)
                return;
            bodyEl.innerHTML = `<div class="muted" role="alert">${escapeHTML(apiErrorMessageOrRaw(err, { fallbackKey: "settings.serviceAccounts.tokens.loadFailed" }))}</div>`;
        }
    };
    const mintForm = dialog.querySelector("#saTokenMintForm");
    mintForm?.addEventListener("submit", async (e) => {
        e.preventDefault();
        if (!dialogAlive)
            return;
        const lifecycleGen = serviceAccountsLifecycleGeneration;
        const nameInput = dialog.querySelector("#saTokenMintName");
        const submit = dialog.querySelector("#saTokenMintSubmit");
        const name = nameInput?.value.trim() || undefined;
        const resetSubmit = () => {
            if (submit && dialogAlive && lifecycleStillValid(lifecycleGen)) {
                submit.disabled = false;
                submit.textContent = t("settings.profile.apiTokens.create.submit");
            }
        };
        if (submit) {
            if (submit.disabled)
                return;
            submit.disabled = true;
            submit.textContent = t("settings.profile.apiTokens.create.creating");
        }
        let created;
        try {
            created = await apiFetch(`/api/admin/service-accounts/${accountId}/tokens`, {
                method: "POST",
                body: JSON.stringify({ name }),
            });
        }
        catch (err) {
            if (dialogAlive && lifecycleStillValid(lifecycleGen)) {
                showToast(apiErrorMessageOrRaw(err, { fallbackKey: "settings.profile.apiTokens.toast.createFailed" }));
            }
            resetSubmit();
            return;
        }
        // Authenticated session / Settings lifecycle ended while mint was in flight:
        // never show the secret and never revoke under a different session.
        if (!lifecycleStillValid(lifecycleGen)) {
            return;
        }
        if (!dialogAlive) {
            // Same lifecycle, dialog dismissed before the secret could be shown — revoke.
            if (created?.tokenId != null) {
                await bestEffortRevokeServiceToken(created.tokenId);
            }
            return;
        }
        const secret = created?.token;
        const hasUsableSecret = typeof secret === "string" && secret.length > 0;
        if (!hasUsableSecret) {
            if (created?.tokenId != null) {
                await bestEffortRevokeServiceToken(created.tokenId);
            }
            if (!lifecycleStillValid(lifecycleGen) || !dialogAlive)
                return;
            showToast(t("settings.profile.apiTokens.toast.createMalformed"));
            try {
                await refresh();
            }
            catch {
                // Best-effort only.
            }
            resetSubmit();
            return;
        }
        if (nameInput)
            nameInput.value = "";
        showToast(t("settings.profile.apiTokens.toast.created"));
        showServiceTokenCreatedDialog(secret);
        try {
            await refresh();
        }
        catch {
            // Secret already shown; refresh failure must not look like mint failure.
        }
        resetSubmit();
    });
    await refresh();
}
function isAutoJoinProjectRole(role) {
    return role === "viewer" || role === "contributor" || role === "maintainer";
}
function autoJoinMutationLockKey(lifecycleGeneration, userId) {
    return `${lifecycleGeneration}:${userId}`;
}
function autoJoinDialogFor(userId) {
    return document.querySelector(`[data-sa-auto-join-dialog][data-sa-id="${userId}"]`);
}
function setAutoJoinDialogBusy(dialog, busy) {
    dialog.querySelectorAll("button").forEach((button) => {
        if (button.getAttribute("data-action") !== "sa-auto-join-close")
            button.disabled = busy;
    });
    dialog.querySelectorAll("select").forEach((select) => { select.disabled = busy; });
}
function syncAutoJoinDialogPolicyText(dialog, role) {
    const current = dialog.querySelector("[data-sa-auto-join-current]");
    if (current) {
        const status = role
            ? t("settings.serviceAccounts.autoJoin.statusEnabledWithRole", { role: localizedProjectRole(role) })
            : t("settings.serviceAccounts.autoJoin.off");
        current.textContent = t("settings.serviceAccounts.autoJoin.currentPolicy", { status });
    }
}
function syncAutoJoinDialogPolicy(dialog, role) {
    dialog.dataset.saRole = role ?? "";
    syncAutoJoinDialogPolicyText(dialog, role);
    const policyRole = dialog.querySelector('[data-action="sa-auto-join-policy-role"]');
    if (policyRole)
        policyRole.value = role ?? "viewer";
    const disable = dialog.querySelector('[data-action="sa-auto-join-disable"]');
    if (disable)
        disable.hidden = role == null;
}
function commitAutoJoinPolicyToVisibleState(userId, role) {
    const statusCell = document.querySelector(`[data-sa-auto-join-status][data-sa-id="${userId}"]`);
    if (statusCell) {
        statusCell.innerHTML = persistedAutoJoinStatusHTML(role);
        hydrateI18n(statusCell);
    }
    document.querySelectorAll(`[data-action="sa-auto-join-manage"][data-sa-id="${userId}"]`).forEach((button) => {
        button.setAttribute("data-sa-role", role ?? "");
    });
    const dialog = autoJoinDialogFor(userId);
    if (dialog)
        syncAutoJoinDialogPolicy(dialog, role);
}
function showServiceAccountAutoJoinDialog(account, rerender, returnFocus) {
    const existing = autoJoinDialogFor(account.userId);
    if (existing) {
        existing.focus();
        return;
    }
    const lifecycleGen = serviceAccountsLifecycleGeneration;
    const dialog = document.createElement("dialog");
    dialog.className = "dialog";
    dialog.dataset.saAutoJoinDialog = "1";
    dialog.dataset.saId = String(account.userId);
    const persistedRole = isAutoJoinProjectRole(account.autoJoinRole) ? account.autoJoinRole : undefined;
    dialog.dataset.saRole = persistedRole ?? "";
    const titleId = `saAutoJoinTitle-${account.userId}`;
    const futureTitleId = `saAutoJoinFutureTitle-${account.userId}`;
    const backfillTitleId = `saAutoJoinBackfillTitle-${account.userId}`;
    dialog.setAttribute("aria-labelledby", titleId);
    dialog.innerHTML = `
    <div class="dialog__form">
      <div class="dialog__header">
        <div class="dialog__title" id="${titleId}"></div>
        <button class="btn btn--ghost" type="button" data-action="sa-auto-join-close" aria-label="Close" data-i18n-aria-label="common.close">✕</button>
      </div>
      <section aria-labelledby="${futureTitleId}">
        <h3 id="${futureTitleId}" data-i18n-text="settings.serviceAccounts.autoJoin.futureTitle">Future-project policy</h3>
        <p class="muted" data-sa-auto-join-current></p>
        <p class="muted" data-i18n-text="settings.serviceAccounts.autoJoin.help">Auto-join is off by default. The selected role applies to future durable projects. Maintainer grants project administration, including deletion where permitted. Disabling auto-join does not remove existing memberships.</p>
        <label class="field" for="saAutoJoinPolicyRole-${account.userId}">
          <span class="field__label" data-i18n-text="settings.serviceAccounts.autoJoin.roleLabel">Role for future projects</span>
          <select class="input" id="saAutoJoinPolicyRole-${account.userId}" data-action="sa-auto-join-policy-role">
            <option value="viewer" ${!persistedRole || persistedRole === "viewer" ? "selected" : ""} data-i18n-text="board.members.role.viewer">Viewer</option>
            <option value="contributor" ${persistedRole === "contributor" ? "selected" : ""} data-i18n-text="board.members.role.contributor">Contributor</option>
            <option value="maintainer" ${persistedRole === "maintainer" ? "selected" : ""} data-i18n-text="board.members.role.maintainer">Maintainer</option>
          </select>
        </label>
        <div class="dialog__footer">
          <button type="button" class="btn" data-action="sa-auto-join-save" data-i18n-text="settings.serviceAccounts.autoJoin.save">Save policy</button>
          <button type="button" class="btn btn--ghost" data-action="sa-auto-join-disable" ${persistedRole ? "" : "hidden"} data-i18n-text="settings.serviceAccounts.autoJoin.disable">Disable</button>
        </div>
      </section>
      <hr />
      <section aria-labelledby="${backfillTitleId}">
        <h3 id="${backfillTitleId}" data-i18n-text="settings.serviceAccounts.autoJoin.backfillTitle">One-time existing-project grant</h3>
        <p class="muted" data-i18n-text="settings.serviceAccounts.autoJoin.backfillDescription">Adds missing memberships once without enabling or changing the future-project policy. Existing roles are preserved.</p>
        <label class="field" for="saAutoJoinBackfillRole-${account.userId}">
          <span class="field__label" data-i18n-text="settings.serviceAccounts.autoJoin.backfillRoleLabel">Role for this one-time grant</span>
          <select class="input" id="saAutoJoinBackfillRole-${account.userId}" data-action="sa-auto-join-backfill-role">
            <option value="viewer" selected data-i18n-text="board.members.role.viewer">Viewer</option>
            <option value="contributor" data-i18n-text="board.members.role.contributor">Contributor</option>
            <option value="maintainer" data-i18n-text="board.members.role.maintainer">Maintainer</option>
          </select>
        </label>
        <button type="button" class="btn btn--ghost" data-action="sa-auto-join-backfill" data-i18n-text="settings.serviceAccounts.autoJoin.backfill">Add to existing projects</button>
      </section>
      <div class="dialog__footer">
        <div class="spacer"></div>
        <button type="button" class="btn btn--ghost" data-action="sa-auto-join-close" data-i18n-text="common.close">Close</button>
      </div>
    </div>`;
    document.body.appendChild(dialog);
    dialog.showModal();
    const syncLocalizedText = () => {
        const title = dialog.querySelector(`#${titleId}`);
        if (title)
            title.textContent = t("settings.serviceAccounts.autoJoin.dialogTitle", { name: account.name });
        const currentRole = isAutoJoinProjectRole(dialog.dataset.saRole) ? dialog.dataset.saRole : undefined;
        syncAutoJoinDialogPolicyText(dialog, currentRole);
    };
    const releaseLocale = bindDialogLocale(dialog, syncLocalizedText);
    syncLocalizedText();
    let unregister = () => { };
    const close = attachDialogClose(dialog, releaseLocale, () => {
        unregister();
        if (lifecycleStillValid(lifecycleGen)) {
            const currentButton = document.querySelector(`[data-action="sa-auto-join-manage"][data-sa-id="${account.userId}"]`);
            const focusTarget = currentButton ?? (returnFocus.isConnected ? returnFocus : null);
            queueMicrotask(() => {
                if (focusTarget?.isConnected && lifecycleStillValid(lifecycleGen))
                    focusTarget.focus();
            });
        }
    });
    unregister = registerServiceAccountDialogCloser(close);
    dialog.querySelectorAll('[data-action="sa-auto-join-close"]').forEach((button) => button.addEventListener("click", close));
    dialog.addEventListener("click", (event) => {
        if (event.target === dialog)
            close();
    });
    const commitPolicyLocally = (role) => {
        account.autoJoinRole = role ?? undefined;
        commitAutoJoinPolicyToVisibleState(account.userId, role ?? undefined);
    };
    const runMutation = async (task) => {
        const lockKey = autoJoinMutationLockKey(lifecycleGen, account.userId);
        if (serviceAccountMutationLocks.has(lockKey) || !lifecycleStillValid(lifecycleGen))
            return;
        serviceAccountMutationLocks.add(lockKey);
        setAutoJoinDialogBusy(dialog, true);
        try {
            await task();
        }
        finally {
            serviceAccountMutationLocks.delete(lockKey);
            if (lifecycleStillValid(lifecycleGen)) {
                const currentDialog = autoJoinDialogFor(account.userId);
                if (currentDialog)
                    setAutoJoinDialogBusy(currentDialog, false);
            }
        }
    };
    const mutatePolicy = async (role) => {
        try {
            await apiFetch(`/api/admin/service-accounts/${account.userId}/auto-join`, {
                method: "PATCH", body: JSON.stringify({ role }),
            });
            if (!lifecycleStillValid(lifecycleGen))
                return;
            commitPolicyLocally(role);
            showToast(role == null
                ? t("settings.serviceAccounts.autoJoin.toast.disabled")
                : t("settings.serviceAccounts.autoJoin.toast.updated"));
            try {
                await rerender();
            }
            catch {
                // The committed state above remains visible and controls recover in finally.
            }
        }
        catch (err) {
            if (!lifecycleStillValid(lifecycleGen))
                return;
            showToast(apiErrorMessageOrRaw(err, { fallbackKey: "settings.serviceAccounts.autoJoin.toast.failed" }));
        }
    };
    dialog.querySelector('[data-action="sa-auto-join-save"]')?.addEventListener("click", () => {
        const role = dialog.querySelector('[data-action="sa-auto-join-policy-role"]')?.value;
        if (isAutoJoinProjectRole(role))
            void runMutation(() => mutatePolicy(role));
    });
    dialog.querySelector('[data-action="sa-auto-join-disable"]')?.addEventListener("click", () => {
        void runMutation(() => mutatePolicy(null));
    });
    dialog.querySelector('[data-action="sa-auto-join-backfill"]')?.addEventListener("click", () => {
        const role = dialog.querySelector('[data-action="sa-auto-join-backfill-role"]')?.value;
        if (!isAutoJoinProjectRole(role))
            return;
        void runMutation(async () => {
            const confirmed = await showConfirmDialog(t("settings.serviceAccounts.autoJoin.backfillConfirmMessage", { name: account.name, role: localizedProjectRole(role) }), t("settings.serviceAccounts.autoJoin.backfillConfirmTitle"), t("settings.serviceAccounts.autoJoin.backfillConfirmAction"));
            if (!confirmed || !lifecycleStillValid(lifecycleGen))
                return;
            try {
                const result = await apiFetch(`/api/admin/service-accounts/${account.userId}/project-memberships/backfill`, {
                    method: "POST", body: JSON.stringify({ role }),
                });
                if (!lifecycleStillValid(lifecycleGen))
                    return;
                showToast(t("settings.serviceAccounts.autoJoin.toast.backfilled", { count: result?.projectsJoined ?? 0 }));
                try {
                    await rerender();
                }
                catch {
                    // The one-time grant committed; no persistent policy state needs local repair.
                }
            }
            catch (err) {
                if (!lifecycleStillValid(lifecycleGen))
                    return;
                showToast(apiErrorMessageOrRaw(err, { fallbackKey: "settings.serviceAccounts.autoJoin.toast.failed" }));
            }
        });
    });
    setAutoJoinDialogBusy(dialog, serviceAccountMutationLocks.has(autoJoinMutationLockKey(lifecycleGen, account.userId)));
}
/** Wires the controls rendered by {@link renderServiceAccountsSectionHTML}. */
export function bindServiceAccountsInteractions({ signal, rerender, isOwner }) {
    const form = document.getElementById("createServiceAccountForm");
    form?.addEventListener("submit", async (e) => {
        e.preventDefault();
        const input = document.getElementById("createServiceAccountName");
        const submit = document.getElementById("createServiceAccountSubmit");
        const name = input?.value.trim();
        if (!name)
            return;
        if (submit?.disabled)
            return;
        if (submit)
            submit.disabled = true;
        const lifecycleGen = serviceAccountsLifecycleGeneration;
        try {
            await apiFetch("/api/admin/service-accounts", { method: "POST", body: JSON.stringify({ name }) });
            if (signal.aborted || !lifecycleStillValid(lifecycleGen))
                return;
            showToast(t("settings.serviceAccounts.toast.created"));
            try {
                await rerender();
            }
            catch {
                // Create succeeded; refresh is best-effort.
            }
        }
        catch (err) {
            if (signal.aborted || !lifecycleStillValid(lifecycleGen))
                return;
            showToast(apiErrorMessageOrRaw(err, { fallbackKey: "settings.serviceAccounts.toast.createFailed" }));
            if (submit)
                submit.disabled = false;
        }
    }, { signal });
    document.querySelectorAll('[data-action="sa-tokens"]').forEach((btn) => {
        btn.addEventListener("click", () => {
            const id = Number(btn.getAttribute("data-sa-id"));
            if (!Number.isFinite(id) || id <= 0)
                return;
            void showServiceAccountTokensDialog(id, btn.getAttribute("data-sa-name") ?? "", isOwner);
        }, { signal });
    });
    document.querySelectorAll('[data-action="sa-auto-join-manage"]').forEach((btn) => {
        btn.addEventListener("click", () => {
            const userId = Number(btn.getAttribute("data-sa-id"));
            if (!Number.isFinite(userId) || userId <= 0)
                return;
            showServiceAccountAutoJoinDialog({
                userId,
                stableUserId: "",
                name: btn.getAttribute("data-sa-name") ?? "",
                autoJoinRole: btn.getAttribute("data-sa-role") || undefined,
                createdAt: "",
            }, rerender, btn);
        }, { signal });
    });
    document.querySelectorAll('[data-action="sa-delete"]').forEach((btn) => {
        btn.addEventListener("click", async () => {
            const id = btn.getAttribute("data-sa-id");
            if (!id)
                return;
            const name = btn.getAttribute("data-sa-name") ?? "";
            const lifecycleGen = serviceAccountsLifecycleGeneration;
            const confirmed = await showConfirmDialog(t("settings.serviceAccounts.delete.confirmMessage", { name }), t("settings.serviceAccounts.delete.confirmTitle"), t("settings.serviceAccounts.delete.confirmAction"));
            if (!confirmed)
                return;
            if (signal.aborted || !lifecycleStillValid(lifecycleGen))
                return;
            if (btn instanceof HTMLButtonElement) {
                if (btn.disabled)
                    return;
                btn.disabled = true;
            }
            try {
                await apiFetch(`/api/admin/service-accounts/${encodeURIComponent(id)}`, { method: "DELETE" });
                if (signal.aborted || !lifecycleStillValid(lifecycleGen))
                    return;
                showToast(t("settings.serviceAccounts.toast.deleted"));
                try {
                    await rerender();
                }
                catch {
                    // Deletion already final.
                }
            }
            catch (err) {
                if (signal.aborted || !lifecycleStillValid(lifecycleGen))
                    return;
                showToast(apiErrorMessageOrRaw(err, { fallbackKey: "settings.serviceAccounts.toast.deleteFailed" }));
                if (btn instanceof HTMLButtonElement)
                    btn.disabled = false;
            }
        }, { signal });
    });
}
