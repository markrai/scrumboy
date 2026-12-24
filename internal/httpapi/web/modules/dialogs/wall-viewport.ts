// Pan/zoom viewport for the Scrumbaby wall infinite canvas.
//
// Coordinate model:
//   - Note x/y are CANVAS coordinates (persisted server-side, +/-100000).
//   - #wallSurface is the clipping viewport (screen pixels).
//   - .wall-content child receives CSS transform: translate(pan) scale(zoom).
//
// screenToCanvas:
//   canvasX = (clientX - surfaceRect.left - panX) / zoom
//
// See wall-viewport-coord-audit.md for the full pointer-path checklist.

import type { WallNote, WallStory } from "./wall-rendering.js";
import { measureStoryCanvasRect } from "./wall-story-geometry.js";

export const ZOOM_MIN = 0.2;
export const ZOOM_MAX = 3;
// Fit-view can zoom out further than manual zoom so a wide spread of notes can
// actually all fit on screen (manual ZOOM_MIN keeps notes legible; fit does not
// have to). Below this, notes would be sub-pixel anyway.
export const FIT_ZOOM_MIN = 0.02;
/** Matches internal/store/wall.go maxNoteCoordinate */
export const MAX_CANVAS_COORD = 100_000;

const STORAGE_PREFIX = "scrumboy.wall.viewport.";
const SAVE_DEBOUNCE_MS = 250;
const FIT_PADDING_PX = 48;

export type ViewportState = {
  panX: number;
  panY: number;
  zoom: number;
};

export type PersistedViewport = ViewportState;

let viewportSurface: HTMLElement | null = null;
let viewportContent: HTMLElement | null = null;
let viewportSlug: string | null = null;
let panX = 0;
let panY = 0;
let zoom = 1;
let saveTimer: ReturnType<typeof setTimeout> | null = null;

export function clampCanvasCoord(v: number): number {
  if (!Number.isFinite(v)) return 0;
  if (v < -MAX_CANVAS_COORD) return -MAX_CANVAS_COORD;
  if (v > MAX_CANVAS_COORD) return MAX_CANVAS_COORD;
  return v;
}

export function clampZoom(z: number): number {
  if (!Number.isFinite(z)) return 1;
  return Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, z));
}

/** Zoom clamp for fit-view: allows deeper zoom-out than manual ZOOM_MIN. */
export function clampFitZoom(z: number): number {
  if (!Number.isFinite(z)) return 1;
  return Math.max(FIT_ZOOM_MIN, Math.min(ZOOM_MAX, z));
}

function panBoundForZoom(z: number): number {
  return MAX_CANVAS_COORD * (Number.isFinite(z) ? z : 1) + 10_000;
}

/** Clamp pan using an explicit zoom (avoids depending on stale module zoom). */
export function clampPanForZoom(p: number, z: number): number {
  if (!Number.isFinite(p)) return 0;
  const bound = panBoundForZoom(z);
  if (p < -bound) return -bound;
  if (p > bound) return bound;
  return p;
}

export function clampPan(p: number): number {
  return clampPanForZoom(p, zoom);
}

function identityViewport(): ViewportState {
  return { panX: 0, panY: 0, zoom: 1 };
}

export function storageKey(slug: string): string {
  return `${STORAGE_PREFIX}${slug}`;
}

/** Validate and clamp a parsed record; returns null if unusable. */
export function normalizePersistedViewport(raw: unknown): ViewportState | null {
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  const px = o.panX;
  const py = o.panY;
  const z = o.zoom;
  if (!Number.isFinite(px) || !Number.isFinite(py) || !Number.isFinite(z)) return null;
  const nextZoom = clampZoom(z as number);
  return {
    panX: clampPanForZoom(px as number, nextZoom),
    panY: clampPanForZoom(py as number, nextZoom),
    zoom: nextZoom,
  };
}

export function loadViewport(slug: string): ViewportState {
  try {
    const raw = localStorage.getItem(storageKey(slug));
    if (!raw) return identityViewport();
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return identityViewport();
    }
    const normalized = normalizePersistedViewport(parsed);
    return normalized ?? identityViewport();
  } catch {
    return identityViewport();
  }
}

export function saveViewportNow(slug: string, state: ViewportState = getViewportState()): void {
  try {
    const z = clampZoom(state.zoom);
    const payload: PersistedViewport = {
      panX: clampPanForZoom(state.panX, z),
      panY: clampPanForZoom(state.panY, z),
      zoom: z,
    };
    localStorage.setItem(storageKey(slug), JSON.stringify(payload));
  } catch {
    // private mode / quota / disabled — ignore
  }
}

export function scheduleSaveViewport(): void {
  const slug = viewportSlug;
  if (!slug) return;
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    saveTimer = null;
    if (viewportSlug) saveViewportNow(viewportSlug);
  }, SAVE_DEBOUNCE_MS);
}

export function initWallViewport(
  surface: HTMLElement,
  content: HTMLElement,
  slug: string,
  persisted?: ViewportState,
): void {
  viewportSurface = surface;
  viewportContent = content;
  viewportSlug = slug;
  const loaded = persisted ?? loadViewport(slug);
  zoom = clampZoom(loaded.zoom);
  panX = clampPanForZoom(loaded.panX, zoom);
  panY = clampPanForZoom(loaded.panY, zoom);
  applyTransform();
}

export function teardownWallViewport(): void {
  if (saveTimer) {
    clearTimeout(saveTimer);
    saveTimer = null;
  }
  if (viewportSlug) saveViewportNow(viewportSlug);
  viewportSurface = null;
  viewportContent = null;
  viewportInkLayer = null;
  viewportSlug = null;
  panX = 0;
  panY = 0;
  zoom = 1;
}

export function getWallContent(): HTMLElement | null {
  return viewportContent;
}

export function getViewportState(): ViewportState {
  return { panX, panY, zoom };
}

export function getViewportZoom(): number {
  return zoom;
}

export function setViewportState(state: ViewportState): void {
  zoom = clampZoom(state.zoom);
  panX = clampPanForZoom(state.panX, zoom);
  panY = clampPanForZoom(state.panY, zoom);
  applyTransform();
  scheduleSaveViewport();
}

const viewportListeners = new Set<() => void>();

export function onViewportChange(listener: () => void): () => void {
  viewportListeners.add(listener);
  return () => viewportListeners.delete(listener);
}

export function getViewportSurfaceRect(): DOMRect {
  return surfaceRect();
}

let viewportInkLayer: HTMLElement | null = null;

export function ensureWallInkLayer(surface: HTMLElement): HTMLElement {
  let layer = surface.querySelector<HTMLElement>(":scope > .wall-ink-layer");
  if (!layer) {
    layer = document.createElement("div");
    layer.className = "wall-ink-layer";
    layer.setAttribute("aria-hidden", "true");
    surface.appendChild(layer);
  }
  viewportInkLayer = layer;
  applyTransform();
  return layer;
}

export function getWallInkLayer(): HTMLElement | null {
  return viewportInkLayer;
}

export function applyTransform(): void {
  if (!viewportContent) return;
  const transform = `translate(${panX}px, ${panY}px) scale(${zoom})`;
  viewportContent.style.transform = transform;
  if (viewportInkLayer) viewportInkLayer.style.transform = transform;
  for (const listener of Array.from(viewportListeners)) listener();
}

function surfaceRect(): DOMRect {
  return viewportSurface?.getBoundingClientRect() ?? new DOMRect(0, 0, 0, 0);
}

/** Screen (client) point -> canvas coordinates. */
export function screenToCanvas(clientX: number, clientY: number): { x: number; y: number } {
  const r = surfaceRect();
  const z = zoom || 1;
  return {
    x: (clientX - r.left - panX) / z,
    y: (clientY - r.top - panY) / z,
  };
}

/** Convert a screen-space delta (px) to canvas-space delta. */
export function canvasDelta(screenDelta: number): number {
  const z = zoom || 1;
  return screenDelta / z;
}

export function panBy(dx: number, dy: number): void {
  panX = clampPan(panX + dx);
  panY = clampPan(panY + dy);
  applyTransform();
  scheduleSaveViewport();
}

/**
 * Zoom around a screen point so the canvas point under the cursor stays fixed.
 */
export function zoomAround(clientX: number, clientY: number, factor: number): void {
  const before = screenToCanvas(clientX, clientY);
  const nextZoom = clampZoom(zoom * factor);
  if (nextZoom === zoom) return;
  const r = surfaceRect();
  zoom = nextZoom;
  panX = clampPan(clientX - r.left - before.x * zoom);
  panY = clampPan(clientY - r.top - before.y * zoom);
  applyTransform();
  scheduleSaveViewport();
}

/** Fit all notes in the viewport; empty wall resets to origin @ 100%. */
export function fitToNotes(notes: WallNote[], stories: WallStory[] = []): void {
  if (!viewportSurface) {
    setViewportState(identityViewport());
    return;
  }
  if (!notes.length && !stories.length) {
    setViewportState(identityViewport());
    return;
  }
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const n of notes) {
    minX = Math.min(minX, n.x);
    minY = Math.min(minY, n.y);
    maxX = Math.max(maxX, n.x + n.width);
    maxY = Math.max(maxY, n.y + n.height);
  }
  for (const story of stories) {
    const element = viewportContent?.querySelector<HTMLElement>(`.wall-story[data-story-local-id="${story.localId}"]`) ?? null;
    const measured = measureStoryCanvasRect(story, element, zoom);
    minX = Math.min(minX, measured.x);
    minY = Math.min(minY, measured.y);
    maxX = Math.max(maxX, measured.x + measured.width);
    maxY = Math.max(maxY, measured.y + measured.height);
  }
  const bboxW = Math.max(1, maxX - minX);
  const bboxH = Math.max(1, maxY - minY);
  const r = surfaceRect();
  const availW = Math.max(1, r.width - FIT_PADDING_PX * 2);
  const availH = Math.max(1, r.height - FIT_PADDING_PX * 2);
  const fitZoom = clampFitZoom(Math.min(availW / bboxW, availH / bboxH, 1));
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  zoom = fitZoom;
  panX = clampPanForZoom(r.width / 2 - cx * zoom, zoom);
  panY = clampPanForZoom(r.height / 2 - cy * zoom, zoom);
  applyTransform();
  scheduleSaveViewport();
}

export function resetView(): void {
  fitToNotes([]);
}

/**
 * True when pan/zoom navigation must not run (editing, inputs, etc.).
 */
export function isNavigationSuppressed(target: EventTarget | null, allowDrawingFocus = false): boolean {
  if (!target || !(target instanceof Node)) return false;
  const el = target instanceof Element ? target : target.parentElement;
  if (!el) return false;
  if (el.closest(".wall-note--editing")) return true;
  if (el.closest("textarea, input, select, button, [contenteditable='true']")) return true;
  const active = document.activeElement;
  if (active instanceof HTMLElement) {
    if (active.closest(".wall-note--editing")) return true;
    if (allowDrawingFocus && active.matches("button.wall-draw-palette__btn, button.wall-draw-toggle-btn")) return false;
    if (active.matches("textarea, input, select, button, [contenteditable='true']")) return true;
  }
  return false;
}

export function ensureWallContent(surface: HTMLElement): HTMLElement {
  let content = surface.querySelector<HTMLElement>(":scope > .wall-content");
  if (!content) {
    content = document.createElement("div");
    content.className = "wall-content";
    content.setAttribute("aria-hidden", "true");
    surface.appendChild(content);
  }
  viewportContent = content;
  return content;
}
