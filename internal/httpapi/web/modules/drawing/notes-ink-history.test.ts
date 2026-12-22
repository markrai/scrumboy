// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DrawingDocument, DrawingStroke } from "./drawing-types.js";
import { NOTES_INK_LAYOUT_REVISION, type NotesInkDocument, type NotesInkDocumentV2, type NotesInkLayoutContext } from "./notes-ink-document.js";

const shared = vi.hoisted(() => {
  const strokes = new Map<object, string>();
  const freezeStroke = (stroke: any) => {
    if (!strokes.has(stroke)) strokes.set(stroke, JSON.stringify(stroke));
    stroke.points.forEach(Object.freeze);
    Object.freeze(stroke.points);
    return Object.freeze(stroke);
  };
  return { strokes, freezeStroke };
});

vi.mock("./drawing-svg.js", async (original) => {
  const actual = await original<typeof import("./drawing-svg.js")>();
  return {
    ...actual,
    createStrokeElement: (stroke: any, options?: any) => actual.createStrokeElement(shared.freezeStroke(stroke), options),
  };
});

vi.mock("./drawing-eraser.js", async (original) => {
  const actual = await original<typeof import("./drawing-eraser.js")>();
  return {
    ...actual,
    findErasedStrokeIds: (strokes: any, x: number, y: number, rx: number, ry: number) => {
      strokes.forEach(shared.freezeStroke);
      return actual.findErasedStrokeIds(Object.freeze(strokes) as any, x, y, rx, ry);
    },
  };
});

const { mountNotesInk } = await import("./notes-ink.js");

const stroke = (id: string, y: number): DrawingStroke => ({
  id, tool: "pen", color: "#e11d48", size: 3, opacity: 1, createdAt: 1, points: [[50, y, 0.5], [100, y, 0.7], [150, y, 0.5]],
});

const legacyDocument = (): DrawingDocument => ({ version: 1, width: 400, height: 300, strokes: [stroke("a", 40), stroke("b", 120), stroke("c", 200)] });

const formattedDocument = (): NotesInkDocumentV2 => ({
  version: 2,
  layout: {
    kind: "live-markdown",
    revision: NOTES_INK_LAYOUT_REVISION,
    contentFingerprint: "fnv1a64:0000000000000001",
    reference: { width: 400, height: 300, lineCount: 2, geometryFingerprint: "fnv1a64:0000000000000002" },
  },
  strokes: legacyDocument().strokes,
});

describe.each([
  ["version 1", legacyDocument],
  ["version 2", formattedDocument],
] as const)("notes ink shared history, %s", (_name, load: () => NotesInkDocument) => {
  let scroller: HTMLElement;
  let toolsHost: HTMLElement;
  let ink: ReturnType<typeof mountNotesInk>;
  let errors: unknown[];
  const onError = (event: ErrorEvent) => {
    errors.push(event.error);
    event.preventDefault();
  };

  beforeEach(() => {
    shared.strokes.clear();
    errors = [];
    window.addEventListener("error", onError);
    document.body.innerHTML = "";
    scroller = document.createElement("div");
    toolsHost = document.createElement("div");
    const content = document.createElement("div");
    scroller.append(content);
    document.body.append(toolsHost, scroller);
    Object.defineProperty(scroller, "clientWidth", { value: 400 });
    Object.defineProperty(scroller, "clientHeight", { value: 300 });
    const context: NotesInkLayoutContext = {
      kind: "live-markdown",
      revision: NOTES_INK_LAYOUT_REVISION,
      contentFingerprint: "fnv1a64:0000000000000001",
      lineCount: 2,
      geometryFingerprint: "fnv1a64:0000000000000002",
      revision2GeometryFingerprint: "fnv1a64:0000000000000003",
      revision3GeometryFingerprint: "fnv1a64:0000000000000005",
      legacyGeometryFingerprint: "fnv1a64:0000000000000004",
      stable: true,
      legacyStable: true,
    };
    ink = mountNotesInk({ scroller, content, toolsHost, getLayoutContext: () => context });
    ink.setEditable(true);
    ink.setDocument(load());
    ink.setDrawing(true);
    expect(ink.getDocument()!.strokes).toEqual(load().strokes);
    layer().getBoundingClientRect = () => ({ left: 0, top: 0, width: 400, height: 600, right: 400, bottom: 600, x: 0, y: 0, toJSON() {} }) as DOMRect;
  });

  afterEach(() => {
    ink.destroy();
    window.removeEventListener("error", onError);
  });

  const layer = () => scroller.querySelector("svg.notes-ink-layer") as SVGSVGElement;
  const send = (type: string, x: number, y: number) =>
    layer().dispatchEvent(new PointerEvent(type, { pointerId: 5, pointerType: "mouse", clientX: x, clientY: y, button: 0, bubbles: true, cancelable: true }));
  const drag = (points: [number, number][], end = "pointerup") => {
    send("pointerdown", ...points[0]);
    for (const point of points.slice(1)) send("pointermove", ...point);
    send(end, ...points[points.length - 1]);
  };
  const click = (name: string) => toolsHost.querySelector<HTMLButtonElement>(`.notes-ink-tools__${name}`)!.click();
  const state = () => JSON.stringify(ink.getDocument());
  const expectUntouched = () => {
    expect(errors).toEqual([]);
    for (const [live, original] of shared.strokes) expect(JSON.stringify(live)).toBe(original);
  };

  it("never writes to a stroke or point while drawing, erasing, saving, undoing, or redoing", () => {
    const states = [state()];
    const act = (action: () => void) => {
      action();
      expect(state()).not.toBe(states[states.length - 1]);
      states.push(state());
    };
    act(() => drag([[60, 260], [120, 270], [180, 260]]));
    click("tool--highlighter");
    act(() => drag([[60, 160], [120, 165], [180, 160]]));
    click("tool--eraser");
    act(() => drag([[100, 30], [100, 40], [100, 120]]));
    click("tool--pen");
    act(() => drag([[200, 60], [240, 80], [280, 60]]));
    act(() => click("clear"));
    expect(shared.strokes.size).toBe(6);

    for (let cycle = 0; cycle < 3; cycle += 1) {
      for (let index = states.length - 2; index >= 0; index -= 1) {
        click("undo");
        expect(state()).toBe(states[index]);
        ink.saveValue();
        ink.layout();
      }
      expect(ink.isDirty()).toBe(false);
      for (let index = 1; index < states.length; index += 1) {
        click("redo");
        expect(state()).toBe(states[index]);
        ink.saveValue();
      }
    }
    expectUntouched();
  });

  it("restores the exact strokes after a cancelled erase and keeps them out of later history", () => {
    const before = state();
    click("tool--eraser");
    drag([[100, 30], [100, 40], [100, 120]], "pointercancel");
    expect(state()).toBe(before);
    expect(ink.isDirty()).toBe(false);
    expect(toolsHost.querySelector<HTMLButtonElement>(".notes-ink-tools__undo")!.disabled).toBe(true);
    drag([[100, 190], [100, 200]]);
    expect(ink.getDocument()!.strokes.map(({ id }) => id)).toEqual(["a", "b"]);
    click("undo");
    expect(state()).toBe(before);
    expectUntouched();
  });

  it("isolates history from loaded, returned, and saved documents", () => {
    const source = load();
    ink.setDocument(source);
    ink.setDrawing(true);
    const before = state();
    drag([[60, 260], [120, 270], [180, 260]]);
    const after = state();
    const save = ink.saveValue() as { replace: { expected: NotesInkDocument; document: NotesInkDocument } };
    for (const document of [source, ink.getDocument()!, save.replace.expected, save.replace.document]) {
      for (const entry of document.strokes) {
        entry.color = "#000000";
        entry.points[0][0] = 999;
        entry.points.pop();
      }
      document.strokes.length = 0;
      if (document.version === 2) document.layout.reference.height = 9999;
    }
    expect(state()).toBe(after);
    click("undo");
    expect(state()).toBe(before);
    expect(ink.isDirty()).toBe(false);
    click("redo");
    expect(state()).toBe(after);
    expectUntouched();
  });
});
