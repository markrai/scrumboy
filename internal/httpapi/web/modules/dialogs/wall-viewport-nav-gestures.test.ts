// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  ensureWallContent,
  getViewportState,
  initWallViewport,
  teardownWallViewport,
} from "./wall-viewport.js";
import {
  bindWallNavigation,
  cancelWallNavigationGestures,
  __resetNavStateForTest,
} from "./wall-viewport-nav.js";
import {
  resetWallCanvasMode,
  setWallCanvasMode,
} from "./wall-canvas-mode.js";
import { dispatchPointer, rect } from "./wall-test-harness.js";

describe("wall-viewport-nav pan-mode gestures", () => {
  let surface: HTMLElement;
  let abort: AbortController;

  beforeEach(() => {
    document.body.innerHTML = "";
    surface = document.createElement("div");
    surface.id = "wallSurface";
    surface.className = "wall-surface";
    document.body.appendChild(surface);
    surface.getBoundingClientRect = () => rect(0, 0, 800, 600);
    initWallViewport(surface, ensureWallContent(surface), "nav-gesture-proj");
    abort = new AbortController();
    __resetNavStateForTest();
    resetWallCanvasMode();
  });

  afterEach(() => {
    abort.abort();
    cancelWallNavigationGestures();
    __resetNavStateForTest();
    resetWallCanvasMode();
    teardownWallViewport();
    localStorage.clear();
  });

  it.each(["mouse", "touch", "pen"])("does not pan from story cards or their descendants (%s)", (pointerType) => {
    setWallCanvasMode("pan");
    bindWallNavigation(surface, abort.signal);
    const story = document.createElement("div");
    story.className = "wall-story";
    story.setAttribute("role", "button");
    const title = document.createElement("span");
    story.appendChild(title);
    surface.appendChild(story);

    const initial = { ...getViewportState() };
    for (const target of [story, title]) {
      dispatchPointer(target, "pointerdown", { button: 0, pointerId: 1, pointerType, clientX: 50, clientY: 50 });
      dispatchPointer(document, "pointermove", { button: 0, pointerId: 1, pointerType, clientX: 150, clientY: 120 });
      expect(getViewportState()).toEqual(initial);
      expect(surface.classList.contains("wall-surface--panning")).toBe(false);
      dispatchPointer(document, "pointerup", { button: 0, pointerId: 1, pointerType, clientX: 150, clientY: 120 });
    }

    dispatchPointer(surface, "pointerdown", { button: 0, pointerId: 1, pointerType, clientX: 50, clientY: 50 });
    dispatchPointer(document, "pointermove", { button: 0, pointerId: 1, pointerType, clientX: 150, clientY: 120 });
    expect(getViewportState()).toEqual({ panX: initial.panX + 100, panY: initial.panY + 70, zoom: initial.zoom });
    dispatchPointer(document, "pointerup", { button: 0, pointerId: 1, pointerType, clientX: 150, clientY: 120 });
  });

  it("wheel pans and zooms the canvas even when a drawing tool retains focus", () => {
    bindWallNavigation(surface, abort.signal);
    const tool = document.createElement("button");
    tool.className = "wall-draw-palette__btn wall-draw-palette__tool";
    surface.appendChild(tool);
    tool.focus();
    expect(document.activeElement).toBe(tool);
    const before = getViewportState();
    dispatchPointer(tool, "wheel", { deltaMode: 0, deltaX: 0, deltaY: 120 });
    expect(getViewportState()).toEqual(before);
    dispatchPointer(surface, "wheel", { deltaMode: 0, deltaX: 0, deltaY: 120 });
    expect(getViewportState().panY).toBe(before.panY - 120);
    dispatchPointer(surface, "wheel", { deltaMode: 0, deltaX: 0, deltaY: -100, ctrlKey: true, clientX: 400, clientY: 300 });
    expect(getViewportState().zoom).toBeGreaterThan(before.zoom);
  });

  it("preserves wheel suppression while editing a sticky note or focusing other controls", () => {
    bindWallNavigation(surface, abort.signal);
    const note = document.createElement("div");
    note.className = "wall-note wall-note--editing";
    const editor = document.createElement("textarea");
    note.appendChild(editor);
    surface.appendChild(note);
    editor.focus();
    const before = getViewportState();
    dispatchPointer(surface, "wheel", { deltaMode: 0, deltaX: 0, deltaY: 120 });
    dispatchPointer(surface, "wheel", { deltaMode: 0, deltaX: 0, deltaY: -100, ctrlKey: true });
    expect(getViewportState()).toEqual(before);
    const other = document.createElement("button");
    surface.appendChild(other);
    other.focus();
    dispatchPointer(surface, "wheel", { deltaMode: 0, deltaX: 0, deltaY: 120 });
    expect(getViewportState()).toEqual(before);
    other.blur();
    dispatchPointer(surface, "wheel", { deltaMode: 0, deltaX: 0, deltaY: 120 });
    expect(getViewportState().panY).toBe(before.panY - 120);
  });

  it("pinch zooms in Pan mode", () => {
    setWallCanvasMode("pan");
    bindWallNavigation(surface, abort.signal);

    dispatchPointer(surface, "pointerdown", {
      button: 0,
      pointerId: 1,
      pointerType: "touch",
      clientX: 100,
      clientY: 100,
    });
    dispatchPointer(surface, "pointerdown", {
      button: 0,
      pointerId: 2,
      pointerType: "touch",
      clientX: 200,
      clientY: 100,
    });
    dispatchPointer(document, "pointermove", {
      button: 0,
      pointerId: 2,
      pointerType: "touch",
      clientX: 220,
      clientY: 100,
    });

    expect(getViewportState().zoom).toBeGreaterThan(1);
  });

  it("does not pinch zoom in Select mode", () => {
    bindWallNavigation(surface, abort.signal);

    dispatchPointer(surface, "pointerdown", {
      button: 0,
      pointerId: 1,
      pointerType: "touch",
      clientX: 100,
      clientY: 100,
    });
    dispatchPointer(surface, "pointerdown", {
      button: 0,
      pointerId: 2,
      pointerType: "touch",
      clientX: 200,
      clientY: 100,
    });
    dispatchPointer(document, "pointermove", {
      button: 0,
      pointerId: 2,
      pointerType: "touch",
      clientX: 220,
      clientY: 100,
    });

    expect(getViewportState().zoom).toBe(1);
  });

  it("does not resume one-finger pan after pinch ends", () => {
    setWallCanvasMode("pan");
    bindWallNavigation(surface, abort.signal);

    dispatchPointer(surface, "pointerdown", {
      button: 0,
      pointerId: 1,
      pointerType: "touch",
      clientX: 100,
      clientY: 100,
    });
    dispatchPointer(surface, "pointerdown", {
      button: 0,
      pointerId: 2,
      pointerType: "touch",
      clientX: 200,
      clientY: 100,
    });
    dispatchPointer(document, "pointermove", {
      button: 0,
      pointerId: 2,
      pointerType: "touch",
      clientX: 220,
      clientY: 100,
    });
    dispatchPointer(document, "pointerup", {
      button: 0,
      pointerId: 1,
      pointerType: "touch",
      clientX: 100,
      clientY: 100,
    });

    const afterPinch = { ...getViewportState() };
    dispatchPointer(document, "pointermove", {
      button: 0,
      pointerId: 2,
      pointerType: "touch",
      clientX: 320,
      clientY: 180,
    });

    expect(getViewportState()).toEqual(afterPinch);
  });

  it("clears active pan state when canceled mid-gesture", () => {
    setWallCanvasMode("pan");
    surface.classList.add("wall-surface--pan-mode");
    bindWallNavigation(surface, abort.signal);

    dispatchPointer(surface, "pointerdown", {
      button: 0,
      pointerId: 1,
      pointerType: "mouse",
      clientX: 50,
      clientY: 50,
    });
    dispatchPointer(document, "pointermove", {
      button: 0,
      pointerId: 1,
      pointerType: "mouse",
      clientX: 120,
      clientY: 95,
    });
    expect(getViewportState()).toEqual({ panX: 70, panY: 45, zoom: 1 });

    cancelWallNavigationGestures();
    const canceledAt = { ...getViewportState() };
    expect(surface.classList.contains("wall-surface--panning")).toBe(false);

    dispatchPointer(document, "pointermove", {
      button: 0,
      pointerId: 1,
      pointerType: "mouse",
      clientX: 180,
      clientY: 160,
    });

    expect(getViewportState()).toEqual(canceledAt);
  });

  it("removes document listeners and the panning class on abort", () => {
    setWallCanvasMode("pan");
    surface.classList.add("wall-surface--pan-mode");
    bindWallNavigation(surface, abort.signal);

    dispatchPointer(surface, "pointerdown", {
      button: 0,
      pointerId: 1,
      pointerType: "mouse",
      clientX: 40,
      clientY: 40,
    });
    dispatchPointer(document, "pointermove", {
      button: 0,
      pointerId: 1,
      pointerType: "mouse",
      clientX: 100,
      clientY: 80,
    });

    abort.abort();
    const abortedAt = { ...getViewportState() };
    expect(surface.classList.contains("wall-surface--panning")).toBe(false);

    dispatchPointer(document, "pointermove", {
      button: 0,
      pointerId: 1,
      pointerType: "mouse",
      clientX: 180,
      clientY: 150,
    });

    expect(getViewportState()).toEqual(abortedAt);
  });
});
