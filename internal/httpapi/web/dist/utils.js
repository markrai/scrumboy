import { toast } from './dom/elements.js';
import { hydrateI18n, I18N_LOCALE_CHANGED, t } from './i18n/index.js';
import { bindCodePointLimit } from './unicode-limits.js';
/**
 * Keeps a dynamically-created `<dialog>` re-localized as the active locale changes,
 * without needing to reopen it. Call once right after `showModal()`; pass an
 * optional `sync` callback for any stateful, non-`data-i18n-*` text the dialog
 * renders (see `syncProfileLocaleState`-style helpers for the pattern).
 *
 * Returns a `release()` that stops listening — call it as part of the dialog's
 * own close/cleanup so the listener doesn't outlive the node.
 */
export function bindDialogLocale(dialog, sync) {
    let removed = false;
    const handleNativeCleanup = () => {
        release();
    };
    const release = () => {
        if (removed)
            return;
        removed = true;
        document.removeEventListener(I18N_LOCALE_CHANGED, listener);
        dialog.removeEventListener("cancel", handleNativeCleanup);
        dialog.removeEventListener("close", handleNativeCleanup);
    };
    const listener = () => {
        // Self-clean if the dialog was detached without calling the cleanup
        // (defensive: avoids leaked listeners hydrating stale nodes).
        if (!dialog.isConnected) {
            release();
            return;
        }
        hydrateI18n(dialog);
        sync?.();
    };
    // Localize immediately so non-English locales render correctly on open.
    hydrateI18n(dialog);
    sync?.();
    document.addEventListener(I18N_LOCALE_CHANGED, listener);
    dialog.addEventListener("cancel", handleNativeCleanup);
    dialog.addEventListener("close", handleNativeCleanup);
    return release;
}
/**
 * Wire uniform, orphan-free teardown for a dynamically-created dialog.
 *
 * Returns an idempotent `close()` that releases the locale listener, runs any
 * caller cleanup, and removes the node from the DOM. Native dismiss paths
 * (Escape / light-dismiss `cancel`, and the `close` event) are routed through
 * the same `close()` so the node can never be left detached-but-present, which
 * would otherwise duplicate element IDs and misbind handlers on reopen.
 */
export function attachDialogClose(dialog, releaseLocale, extraCleanup) {
    let removed = false;
    const close = () => {
        if (removed)
            return;
        removed = true;
        extraCleanup?.();
        releaseLocale();
        dialog.remove();
    };
    dialog.addEventListener("cancel", (event) => {
        event.preventDefault();
        close();
    });
    dialog.addEventListener("close", close);
    return close;
}
/**
 * Returns true if the board is anonymous (temporary, no creator).
 * Use this helper everywhere instead of duplicating expiresAt/creatorUserId logic.
 */
export function isAnonymousBoard(board) {
    return !!(board?.project && board.project.expiresAt != null && board.project.creatorUserId == null);
}
/** Any temporary board (expiresAt set): unowned anonymous temp or FULL-mode temp with creator. Not durable. */
export function isTemporaryBoard(board) {
    return !!(board?.project?.expiresAt != null);
}
/** Single source of truth for hex color validation. Matches backend colorHexRe. Must be {6} not +. */
export const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;
/** Returns valid hex color, or fallback if provided, or null. Use when rendering to avoid XSS. */
export function sanitizeHexColor(color, fallback) {
    if (!color || typeof color !== "string")
        return fallback ?? null;
    const c = color.trim();
    if (HEX_COLOR_RE.test(c))
        return c;
    return fallback ?? null;
}
function escapeHTML(s) {
    return String(s)
        .replaceAll("&", "&amp;")
        .replaceAll("<", "&lt;")
        .replaceAll(">", "&gt;")
        .replaceAll('"', "&quot;")
        .replaceAll("'", "&#039;");
}
const TOAST_DURATION_MS = 2500;
let toastTimer;
function hideToastPopover(el) {
    try {
        if (typeof el.hidePopover === "function" && el.matches(":popover-open"))
            el.hidePopover();
    }
    catch {
        // Popover API missing or misbehaving; the CSS class alone controls visibility.
    }
}
function showToast(msg) {
    const el = toast;
    if (toastTimer !== undefined)
        clearTimeout(toastTimer);
    el.textContent = msg;
    // A modal <dialog> lives in the browser top layer and paints over any z-index. A manual popover joins
    // the top layer too; hiding and re-showing moves it above a dialog opened after the previous toast.
    // If promotion fails, the toast stays a plain fixed-position element (see .toast in styles.css).
    hideToastPopover(el);
    try {
        if (typeof el.showPopover === "function")
            el.showPopover();
    }
    catch {
        // Fall back to the fixed-position toast.
    }
    el.classList.add("toast--show");
    toastTimer = setTimeout(() => {
        toastTimer = undefined;
        el.classList.remove("toast--show");
        hideToastPopover(el);
    }, TOAST_DURATION_MS);
}
/**
 * Process an image file: validate size (max 1MB), crop to center square, resize to 128x128 PNG.
 * Returns a data URL. Rejects on validation or load error.
 */
const WALLPAPER_MAX_INPUT_BYTES = 8 * 1024 * 1024;
const WALLPAPER_MAX_DIM = 2560;
/**
 * Resize wallpaper client-side (JPEG) to reduce upload size; max dimension 2560px.
 */
export function processWallpaperFileForUpload(file) {
    if (!file.type.startsWith('image/')) {
        return Promise.reject(new Error('Please choose an image file'));
    }
    if (file.size > WALLPAPER_MAX_INPUT_BYTES) {
        return Promise.reject(new Error('Image must be smaller than 8MB'));
    }
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = (e) => {
            const dataUrl = e.target?.result;
            if (!dataUrl) {
                reject(new Error('Failed to read file'));
                return;
            }
            const img = new Image();
            img.onload = () => {
                let w = img.width;
                let h = img.height;
                const maxSide = Math.max(w, h);
                const scale = maxSide > WALLPAPER_MAX_DIM ? WALLPAPER_MAX_DIM / maxSide : 1;
                w = Math.max(1, Math.round(w * scale));
                h = Math.max(1, Math.round(h * scale));
                const canvas = document.createElement('canvas');
                canvas.width = w;
                canvas.height = h;
                const ctx = canvas.getContext('2d');
                if (!ctx) {
                    reject(new Error('Failed to get canvas context'));
                    return;
                }
                ctx.drawImage(img, 0, 0, w, h);
                canvas.toBlob((blob) => {
                    if (!blob) {
                        reject(new Error('Failed to encode image'));
                        return;
                    }
                    resolve(blob);
                }, 'image/jpeg', 0.85);
            };
            img.onerror = () => reject(new Error('Failed to load image'));
            img.src = dataUrl;
        };
        reader.onerror = () => reject(new Error('Failed to read file'));
        reader.readAsDataURL(file);
    });
}
export function processImageFile(file) {
    if (file.size > 1024 * 1024) {
        return Promise.reject(new Error('Image size must be less than 1MB'));
    }
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = (e) => {
            const dataUrl = e.target?.result;
            if (!dataUrl) {
                reject(new Error('Failed to read file'));
                return;
            }
            const img = new Image();
            img.onload = () => {
                const canvas = document.createElement('canvas');
                const size = Math.min(img.width, img.height);
                canvas.width = size;
                canvas.height = size;
                const ctx = canvas.getContext('2d');
                if (!ctx) {
                    reject(new Error('Failed to get canvas context'));
                    return;
                }
                const sx = (img.width - size) / 2;
                const sy = (img.height - size) / 2;
                ctx.drawImage(img, sx, sy, size, size, 0, 0, size, size);
                const maxSize = 128;
                let finalDataUrl;
                if (size > maxSize) {
                    const resizedCanvas = document.createElement('canvas');
                    resizedCanvas.width = maxSize;
                    resizedCanvas.height = maxSize;
                    const resizedCtx = resizedCanvas.getContext('2d');
                    if (!resizedCtx) {
                        reject(new Error('Failed to get canvas context'));
                        return;
                    }
                    resizedCtx.drawImage(canvas, 0, 0, maxSize, maxSize);
                    finalDataUrl = resizedCanvas.toDataURL('image/png');
                }
                else {
                    finalDataUrl = canvas.toDataURL('image/png');
                }
                resolve(finalDataUrl);
            };
            img.onerror = () => reject(new Error('Failed to load image'));
            img.src = dataUrl;
        };
        reader.onerror = () => reject(new Error('Failed to read file'));
        reader.readAsDataURL(file);
    });
}
export function getUserInitials(user) {
    if (!user)
        return "?";
    if (user.name && user.name.trim()) {
        const parts = user.name.trim().split(/\s+/);
        if (parts.length >= 2) {
            return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
        }
        else if (parts[0].length >= 2) {
            return parts[0].substring(0, 2).toUpperCase();
        }
        else {
            return parts[0][0].toUpperCase();
        }
    }
    if (user.email && user.email.trim()) {
        const emailPart = user.email.split('@')[0];
        return emailPart[0].toUpperCase();
    }
    return "?";
}
/**
 * Base avatar visual (image or initials). No wrapper, no IDs, no behavior, no ARIA.
 * Reusable in any context (topbar, todo cards, comments, member lists).
 * Returns a single element: <img class="user-avatar__img" /> or <span class="user-avatar__initials">...</span>.
 */
export function renderAvatarContent(user) {
    if (!user)
        return '';
    return user.image
        ? `<img src="${escapeHTML(user.image)}" alt="" class="user-avatar__img" />`
        : `<span class="user-avatar__initials">${escapeHTML(getUserInitials(user))}</span>`;
}
export function renderUserAvatar(user, options) {
    if (!user)
        return '';
    const label = user.name || user.email || 'User';
    const content = renderAvatarContent(user);
    const id = options?.id ?? 'userAvatarBtn';
    const ariaLabel = options?.ariaLabel ?? 'Open profile settings';
    return `
    <button type="button" class="user-avatar" id="${escapeHTML(id)}" title="${escapeHTML(label)}" aria-label="${escapeHTML(ariaLabel)}">
      ${content}
    </button>
  `;
}
/**
 * Sanitize a post-auth client destination to a same-origin path (+ optional query).
 * Mirrors the defensive shape of server oidc.SanitizeReturnTo for local SPA redirects.
 * OIDC return_to remains enforced server-side separately; this guards password/2FA
 * `location.replace` and any other caller of redirectAfterAuth.
 */
export function sanitizePostAuthNext(raw) {
    if (typeof raw !== "string")
        return "/";
    if (hasProhibitedReturnToChar(raw))
        return "/";
    const trimmed = raw.trim();
    if (!trimmed)
        return "/";
    let pathPart = trimmed;
    let queryPart = "";
    const qIdx = trimmed.indexOf("?");
    if (qIdx >= 0) {
        pathPart = trimmed.slice(0, qIdx);
        queryPart = trimmed.slice(qIdx);
    }
    let decodedPath;
    try {
        decodedPath = decodeURIComponent(pathPart);
    }
    catch {
        return "/";
    }
    if (hasProhibitedReturnToChar(decodedPath))
        return "/";
    decodedPath = decodedPath.trim();
    if (!decodedPath)
        return "/";
    if (!decodedPath.startsWith("/"))
        return "/";
    if (decodedPath.startsWith("//"))
        return "/";
    if (decodedPath.includes("://"))
        return "/";
    if (trimmed.includes("#") || decodedPath.includes("#"))
        return "/";
    for (const seg of decodedPath.split("/")) {
        if (seg === "." || seg === "..")
            return "/";
    }
    return decodedPath + queryPart;
}
function hasProhibitedReturnToChar(s) {
    for (let i = 0; i < s.length; i++) {
        const code = s.charCodeAt(i);
        if (code <= 0x1f || code === 0x7f || code === 0x5c)
            return true;
    }
    return false;
}
/**
 * Redirect to a path with a cache-busting query param so the browser always does a fresh load.
 * Required when redirecting to the same URL (e.g. / after login or logout) — otherwise the browser
 * may serve from cache and the UI won't reflect the new auth state.
 * Always sanitizes to a same-origin client path first (invalid → `/`).
 */
export function redirectAfterAuth(path) {
    const base = sanitizePostAuthNext(path);
    const sep = base.includes("?") ? "&" : "?";
    window.location.replace(base + sep + "_=" + Date.now());
}
/**
 * Get the app version from the meta tag embedded in the HTML.
 * This version is injected at build time from internal/version/version.go
 */
export function getAppVersion() {
    const meta = document.querySelector('meta[name="app-version"]');
    return meta ? (meta.getAttribute("content") || "") : "";
}
function confirmDialogToneClass(tone) {
    if (tone === "success")
        return " btn--success";
    if (tone === "danger")
        return " btn--danger";
    return "";
}
/**
 * Shows a custom confirmation dialog matching the site's design.
 * Returns a Promise that resolves to true if confirmed, false if cancelled.
 *
 * Lifecycle contract (important for drag-to-trash and other gestures that
 * might trigger a programmatic `dialog.close()` from an outer listener):
 *   - The native `close` event is the single source of truth. Button handlers
 *     set an "intent" flag and then call `dialog.close()`; the `close` handler
 *     resolves the promise with that intent exactly once.
 *   - Any external `dialog.close()` (e.g. a global outside-click helper)
 *     resolves with `false` instead of leaving the caller hung.
 *
 * @param message - Body text
 * @param title - Dialog title (default "Confirm")
 * @param confirmLabel - Label for confirm button (default "Confirm")
 * @param tone - Semantic confirm-button tone (default "danger" for existing callers)
 */
export function showConfirmDialog(message, title = t("common.confirm"), confirmLabel = t("common.confirm"), tone = "danger") {
    return new Promise((resolve, reject) => {
        const dialog = document.createElement('dialog');
        dialog.className = 'dialog';
        dialog.innerHTML = `
      <div class="dialog__form" data-dialog-content-root>
        <div class="dialog__header">
          <div class="dialog__title">${escapeHTML(title)}</div>
          <button class="btn btn--ghost" type="button" id="confirmDialogClose" aria-label="${escapeHTML(t("common.close"))}">✕</button>
        </div>
        <div class="dialog__content">
          <p>${escapeHTML(message)}</p>
        </div>
        <div class="dialog__footer">
          <div class="spacer"></div>
          <button class="btn btn--ghost" type="button" id="confirmDialogCancel">${escapeHTML(t("common.cancel"))}</button>
          <button class="btn${confirmDialogToneClass(tone)}" type="button" id="confirmDialogConfirm">${escapeHTML(confirmLabel)}</button>
        </div>
      </div>
    `;
        document.body.appendChild(dialog);
        // Intent recorded by button handlers before calling dialog.close(); the
        // native `close` handler is what actually resolves the promise.
        let intent = false;
        let settled = false;
        const settle = (value) => {
            if (settled)
                return;
            settled = true;
            if (dialog.parentNode)
                dialog.remove();
            resolve(value);
        };
        dialog.addEventListener('close', () => settle(intent), { once: true });
        const onCancelClose = () => {
            intent = false;
            dialog.close();
        };
        const onConfirmClick = () => {
            intent = true;
            dialog.close();
        };
        const closeBtn = dialog.querySelector('#confirmDialogClose');
        closeBtn.addEventListener('click', onCancelClose);
        const cancelBtn = dialog.querySelector('#confirmDialogCancel');
        cancelBtn.addEventListener('click', onCancelClose);
        const confirmBtn = dialog.querySelector('#confirmDialogConfirm');
        confirmBtn.addEventListener('click', onConfirmClick);
        // ESC (native cancel event) should resolve false; let the default close
        // behavior fire so the `close` handler still runs exactly once.
        dialog.addEventListener('cancel', () => {
            intent = false;
        });
        try {
            dialog.showModal();
            cancelBtn.focus();
        }
        catch (err) {
            // Extremely rare (detached from DOM / not an HTMLDialogElement); surface
            // the error instead of silently hanging the promise.
            settled = true;
            if (dialog.parentNode)
                dialog.remove();
            reject(err);
        }
    });
}
/**
 * Shows a prompt dialog with a single text input and resolves to the entered
 * value on submit, or null on any cancel/close path.
 */
export function showPromptDialog(options = {}) {
    const { title = t("common.prompt"), label = t("common.value"), initialValue = "", confirmLabel = t("common.save"), placeholder = "", maxLength, suffix = "", validate, } = options;
    return new Promise((resolve, reject) => {
        const dialog = document.createElement("dialog");
        dialog.className = "dialog";
        const codePointMaxAttr = typeof maxLength === "number" && Number.isFinite(maxLength) && maxLength > 0
            ? ` data-code-point-max="${Math.trunc(maxLength)}"`
            : "";
        const hasSuffix = suffix.length > 0;
        const suffixDescription = hasSuffix ? ' aria-describedby="promptDialogSuffix"' : "";
        const inputMarkup = `
      <input
        class="input${hasSuffix ? " prompt-dialog__affixed-input" : ""}"
        type="text"
        id="promptDialogInput"
        value="${escapeHTML(initialValue)}"
        placeholder="${escapeHTML(placeholder)}"${codePointMaxAttr}${suffixDescription}
        autocomplete="off"
        ${hasSuffix ? 'dir="auto"' : ""}
      />`;
        const promptInputMarkup = hasSuffix
            ? `<div class="prompt-dialog__affixed-field" dir="ltr">
          ${inputMarkup}
          <span class="prompt-dialog__suffix" id="promptDialogSuffix" title="${escapeHTML(suffix)}">${escapeHTML(suffix)}</span>
        </div>`
            : inputMarkup;
        dialog.innerHTML = `
      <form method="dialog" class="dialog__form" data-dialog-content-root id="promptDialogForm">
        <div class="dialog__header">
          <div class="dialog__title">${escapeHTML(title)}</div>
          <button class="btn btn--ghost" type="button" id="promptDialogClose" aria-label="${escapeHTML(t("common.close"))}">✕</button>
        </div>
        <div class="dialog__content">
          <label class="field">
            <div class="field__label">${escapeHTML(label)}</div>
            ${promptInputMarkup}
          </label>
        </div>
        <div class="dialog__footer">
          <div class="spacer"></div>
          <button class="btn btn--ghost" type="button" id="promptDialogCancel">${escapeHTML(t("common.cancel"))}</button>
          <button class="btn" type="submit" id="promptDialogConfirm">${escapeHTML(confirmLabel)}</button>
        </div>
      </form>
    `;
        document.body.appendChild(dialog);
        let intent = null;
        let settled = false;
        const settle = (value) => {
            if (settled)
                return;
            settled = true;
            if (dialog.parentNode)
                dialog.remove();
            resolve(value);
        };
        dialog.addEventListener("close", () => settle(intent), { once: true });
        const input = dialog.querySelector("#promptDialogInput");
        const form = dialog.querySelector("#promptDialogForm");
        const confirmBtn = dialog.querySelector("#promptDialogConfirm");
        if (typeof maxLength === "number" && Number.isFinite(maxLength) && maxLength > 0) {
            bindCodePointLimit(input, Math.trunc(maxLength));
        }
        const syncValidity = () => {
            const valid = input.checkValidity() && (validate?.(input.value) ?? true);
            confirmBtn.disabled = !valid;
            return valid;
        };
        input.addEventListener("input", syncValidity);
        syncValidity();
        const onCancelClose = () => {
            intent = null;
            dialog.close();
        };
        form.addEventListener("submit", (event) => {
            event.preventDefault();
            if (!syncValidity()) {
                input.reportValidity();
                return;
            }
            intent = input.value;
            dialog.close();
        });
        const closeBtn = dialog.querySelector("#promptDialogClose");
        closeBtn.addEventListener("click", onCancelClose);
        const cancelBtn = dialog.querySelector("#promptDialogCancel");
        cancelBtn.addEventListener("click", onCancelClose);
        dialog.addEventListener("cancel", () => {
            intent = null;
        });
        try {
            dialog.showModal();
            input.focus();
            try {
                input.setSelectionRange(0, input.value.length);
            }
            catch {
                // Ignore selection issues in non-text input implementations.
            }
        }
        catch (err) {
            settled = true;
            if (dialog.parentNode)
                dialog.remove();
            reject(err);
        }
    });
}
/**
 * Standardized delete confirmation wrapper for destructive actions.
 */
export function confirmDelete(options) {
    const normalized = typeof options === "string"
        ? { message: options }
        : options;
    return showConfirmDialog(normalized.message, normalized.title ?? t("common.delete"), normalized.confirmLabel ?? t("common.delete"));
}
export { escapeHTML, showToast };
