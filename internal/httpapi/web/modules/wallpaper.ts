// Wallpaper (app shell background) — JSON preference + optional image file on server
import { apiFetch, apiFetchForm } from './api.js';
import { getUser } from './state/selectors.js';
import { HEX_COLOR_RE } from './utils.js';
import { getAppRuntime } from './platform/runtime.js';
import type { AcquiredServerResource } from './platform/server-transport.js';

const WALLPAPER_STORAGE_KEY = 'scrumboy_wallpaper';
export const WALLPAPER_PREF_KEY = 'wallpaper';

const SHELL_ID = 'wallpaperShell';

/** Shipped optional asset; if missing, we show no wallpaper (off). */
export const BUILTIN_DEFAULT_WALLPAPER_URL = '/wallpapers/default.jpg';

export type WallpaperMode = 'off' | 'color' | 'image' | 'builtin';

export interface WallpaperState {
  v: 1;
  mode: WallpaperMode;
  hex?: string;
  rev?: number;
}

let cachedWallpaperJSON: string | null = null;

type OwnedWallpaperResource = {
  path: string;
  resource: AcquiredServerResource;
};

type PendingWallpaperAcquisition = {
  path: string;
  controller: AbortController;
};

let wallpaperResourceGeneration = 0;
let pendingWallpaperAcquisition: PendingWallpaperAcquisition | null = null;
let ownedWallpaperResource: OwnedWallpaperResource | null = null;

function defaultOff(): WallpaperState {
  return { v: 1, mode: 'off' };
}

function defaultBuiltin(): WallpaperState {
  return { v: 1, mode: 'builtin' };
}

export function parseWallpaperState(raw: string | null | undefined): WallpaperState {
  const s = (raw || '').trim();
  if (!s) return defaultBuiltin();
  try {
    const o = JSON.parse(s) as Partial<WallpaperState>;
    if (!o || typeof o !== 'object') return defaultOff();
    const mode = o.mode as string;
    if (mode === 'builtin') {
      return { v: 1, mode: 'builtin' };
    }
    if (mode === 'color' && o.hex && HEX_COLOR_RE.test(o.hex)) {
      return { v: 1, mode: 'color', hex: o.hex };
    }
    if (mode === 'image' && o.rev != null && Number.isFinite(o.rev) && o.rev > 0) {
      return { v: 1, mode: 'image', rev: Number(o.rev) };
    }
    if (mode === 'off') {
      return defaultOff();
    }
    return defaultOff();
  } catch {
    return defaultOff();
  }
}

function serializeWallpaperState(st: WallpaperState): string {
  return JSON.stringify(st);
}

function releaseResource(resource: AcquiredServerResource): void {
  try {
    resource.release();
  } catch {
    // Resource cleanup must not break wallpaper state changes.
  }
}

function supersedeWallpaperAcquisition(): number {
  wallpaperResourceGeneration += 1;
  pendingWallpaperAcquisition?.controller.abort();
  pendingWallpaperAcquisition = null;
  return wallpaperResourceGeneration;
}

function releaseOwnedWallpaperResource(): void {
  const owned = ownedWallpaperResource;
  ownedWallpaperResource = null;
  if (owned) releaseResource(owned.resource);
}

function clearServerWallpaperRendering(imgEl: HTMLElement): void {
  imgEl.style.backgroundImage = '';
  releaseOwnedWallpaperResource();
}

/** Effective wallpaper state (localStorage cache; server merged via loadUserWallpaper in full mode). */
export function getStoredWallpaperState(): WallpaperState {
  if (cachedWallpaperJSON !== null) {
    return parseWallpaperState(cachedWallpaperJSON);
  }
  return parseWallpaperState(localStorage.getItem(WALLPAPER_STORAGE_KEY));
}

function setStoredWallpaperState(st: WallpaperState): void {
  const json = serializeWallpaperState(st);
  cachedWallpaperJSON = json;
  localStorage.setItem(WALLPAPER_STORAGE_KEY, json);
}

async function saveWallpaperPreferenceToBackend(json: string): Promise<void> {
  if (!getUser()) return;
  try {
    await apiFetch('/api/user/preferences', {
      method: 'PUT',
      body: JSON.stringify({ key: WALLPAPER_PREF_KEY, value: json }),
    });
  } catch {
    // ignore
  }
}

function fetchWallpaperPreference(): Promise<{ value: string }> {
  return apiFetch(`/api/user/preferences?key=${encodeURIComponent(WALLPAPER_PREF_KEY)}`, { cache: 'no-store' });
}

export async function loadUserWallpaper(
  fetchPreference = fetchWallpaperPreference,
  isCurrentUser = () => true,
  supportsBatchPreferences = false,
): Promise<void> {
  const user = getUser();
  if (!user || !isCurrentUser()) return;
  const generation = wallpaperResourceGeneration;
  const isCurrent = () => getUser() === user && isCurrentUser() && generation === wallpaperResourceGeneration;
  try {
    const resp = await fetchPreference();
    if (!isCurrent() || !resp?.value) return;
    let st = parseWallpaperState(resp.value);
    if (st.mode === 'image' && st.rev) {
      const image = await getAppRuntime().transport().request(`/api/user/wallpaper/image?rev=${encodeURIComponent(String(st.rev))}`, {
        method: supportsBatchPreferences ? 'HEAD' : 'GET',
        credentials: 'same-origin',
        cache: 'no-store',
      });
      if (!isCurrent()) return;
      if (image.status === 404) {
        if (supportsBatchPreferences) {
          try {
            await apiFetch('/api/user/preferences', {
              method: 'PUT',
              body: JSON.stringify({
                key: WALLPAPER_PREF_KEY,
                value: serializeWallpaperState(defaultOff()),
                recoverWallpaper: { userId: user.id, value: resp.value },
              }),
            });
            st = defaultOff();
          } catch (error) {
            if ((error as { status?: number })?.status !== 409 || !isCurrent()) return;
            st = parseWallpaperState((await fetchWallpaperPreference())?.value);
          }
        } else {
          const latest = await fetchWallpaperPreference();
          if (!isCurrent()) return;
          st = parseWallpaperState(latest?.value);
          if (latest?.value === resp.value) {
            st = defaultOff();
            await saveWallpaperPreferenceToBackend(serializeWallpaperState(st));
          }
        }
      } else if (!image.ok) {
        return;
      }
    }
    if (!isCurrent()) return;
    setStoredWallpaperState(st);
    applyWallpaperState(st);
  } catch {
    // ignore
  }
}

/** Clear wallpaper visuals only; does not read or write preferences (anonymous deployment). */
function applyWallpaperVisualOff(): void {
  supersedeWallpaperAcquisition();
  const shell = document.getElementById(SHELL_ID) as HTMLElement | null;
  if (!shell) {
    releaseOwnedWallpaperResource();
    return;
  }
  const imgEl = shell.querySelector('.wallpaper-shell__image') as HTMLElement | null;
  if (!imgEl) {
    releaseOwnedWallpaperResource();
    return;
  }
  document.documentElement.removeAttribute('data-wallpaper-active');
  document.documentElement.removeAttribute('data-wallpaper-source');
  shell.classList.remove('wallpaper-shell--visible');
  clearServerWallpaperRendering(imgEl);
  imgEl.style.backgroundColor = '';
}

function ensureShell(): HTMLElement {
  let el = document.getElementById(SHELL_ID) as HTMLElement | null;
  if (el) return el;
  el = document.createElement('div');
  el.id = SHELL_ID;
  el.className = 'wallpaper-shell';
  el.setAttribute('aria-hidden', 'true');
  const img = document.createElement('div');
  img.className = 'wallpaper-shell__image';
  const overlay = document.createElement('div');
  overlay.className = 'wallpaper-shell__overlay';
  el.appendChild(img);
  el.appendChild(overlay);
  document.body.prepend(el);
  return el;
}

function applyBuiltinWallpaper(shell: HTMLElement, imgEl: HTMLElement, generation: number): void {
  const url = BUILTIN_DEFAULT_WALLPAPER_URL;
  const probe = new Image();
  probe.onload = () => {
    if (generation !== wallpaperResourceGeneration) return;
    document.documentElement.setAttribute('data-wallpaper-active', '');
    shell.classList.add('wallpaper-shell--visible');
    document.documentElement.setAttribute('data-wallpaper-source', 'image');
    imgEl.style.backgroundColor = '';
    imgEl.style.backgroundImage = `url("${url}")`;
    setStoredWallpaperState(defaultBuiltin());
  };
  probe.onerror = () => {
    if (generation !== wallpaperResourceGeneration) return;
    setStoredWallpaperState(defaultOff());
    applyWallpaperState(defaultOff());
  };
  probe.src = url;
}

function installServerWallpaperResource(
  shell: HTMLElement,
  imgEl: HTMLElement,
  path: string,
  resource: AcquiredServerResource,
): void {
  document.documentElement.setAttribute('data-wallpaper-active', '');
  document.documentElement.setAttribute('data-wallpaper-source', 'image');
  shell.classList.add('wallpaper-shell--visible');
  imgEl.style.backgroundColor = '';
  imgEl.style.backgroundImage = `url("${resource.url}")`;

  const previous = ownedWallpaperResource;
  ownedWallpaperResource = { path, resource };
  if (previous && previous.resource !== resource) releaseResource(previous.resource);
}

function acquireServerWallpaper(shell: HTMLElement, imgEl: HTMLElement, path: string): void {
  if (pendingWallpaperAcquisition?.path === path) return;

  const generation = supersedeWallpaperAcquisition();
  if (ownedWallpaperResource?.path === path) {
    installServerWallpaperResource(shell, imgEl, path, ownedWallpaperResource.resource);
    return;
  }

  const controller = new AbortController();
  pendingWallpaperAcquisition = { path, controller };
  void getAppRuntime().transport().acquireResource(path, { signal: controller.signal }).then((resource) => {
    if (generation !== wallpaperResourceGeneration) {
      releaseResource(resource);
      return;
    }
    pendingWallpaperAcquisition = null;
    installServerWallpaperResource(shell, imgEl, path, resource);
  }).catch(() => {
    if (generation === wallpaperResourceGeneration) pendingWallpaperAcquisition = null;
  });
}

export function applyWallpaperState(st: WallpaperState): void {
  const shell = ensureShell();
  const imgEl = shell.querySelector('.wallpaper-shell__image') as HTMLElement | null;
  if (!imgEl) {
    supersedeWallpaperAcquisition();
    releaseOwnedWallpaperResource();
    return;
  }

  if (st.mode === 'off') {
    supersedeWallpaperAcquisition();
    document.documentElement.removeAttribute('data-wallpaper-active');
    document.documentElement.removeAttribute('data-wallpaper-source');
    shell.classList.remove('wallpaper-shell--visible');
    clearServerWallpaperRendering(imgEl);
    imgEl.style.backgroundColor = '';
    return;
  }

  if (st.mode === 'builtin') {
    const generation = supersedeWallpaperAcquisition();
    clearServerWallpaperRendering(imgEl);
    imgEl.style.backgroundColor = '';
    applyBuiltinWallpaper(shell, imgEl, generation);
    return;
  }

  document.documentElement.setAttribute('data-wallpaper-active', '');
  shell.classList.add('wallpaper-shell--visible');

  if (st.mode === 'color' && st.hex) {
    supersedeWallpaperAcquisition();
    document.documentElement.setAttribute('data-wallpaper-source', 'color');
    clearServerWallpaperRendering(imgEl);
    imgEl.style.backgroundColor = st.hex;
    return;
  }

  if (st.mode === 'image' && st.rev) {
    acquireServerWallpaper(
      shell,
      imgEl,
      `/api/user/wallpaper/image?rev=${encodeURIComponent(String(st.rev))}`,
    );
    return;
  }

  applyWallpaperState(defaultOff());
}

/** Off — clears server file when logged in via preference PUT + delete path is optional */
export async function setWallpaperOff(): Promise<void> {
  const st = defaultOff();
  setStoredWallpaperState(st);
  applyWallpaperState(st);
  await saveWallpaperPreferenceToBackend(serializeWallpaperState(st));
}

export async function setWallpaperColor(hex: string): Promise<void> {
  const h = hex.trim();
  if (!HEX_COLOR_RE.test(h)) return;
  const st: WallpaperState = { v: 1, mode: 'color', hex: h };
  setStoredWallpaperState(st);
  applyWallpaperState(st);
  await saveWallpaperPreferenceToBackend(serializeWallpaperState(st));
}

export async function uploadWallpaperImage(blob: Blob): Promise<void> {
  const form = new FormData();
  form.append('file', blob, 'wallpaper.jpg');
  const out = await apiFetchForm<{ rev: number }>('/api/user/wallpaper/image', form);
  if (!out || typeof out.rev !== 'number') {
    throw new Error('Invalid server response');
  }
  const st: WallpaperState = { v: 1, mode: 'image', rev: out.rev };
  setStoredWallpaperState(st);
  applyWallpaperState(st);
}

/**
 * Call once after `/api/auth/status` is known (from the router). Avoids applying full-mode
 * localStorage prefs during anonymous deployment and prevents a flash before auth resolves.
 *
 * - **Full mode:** applies stored preferences (may start builtin image probe).
 * - **Anonymous mode:** hides wallpaper only; does not read or overwrite `localStorage`.
 */
export function applyWallpaperForAuthContext(fullMode: boolean): void {
  if (!fullMode) {
    applyWallpaperVisualOff();
    return;
  }
  ensureShell();
  applyWallpaperState(getStoredWallpaperState());
}

