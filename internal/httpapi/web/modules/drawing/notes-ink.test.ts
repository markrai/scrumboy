// @vitest-environment jsdom
import MarkdownIt from "markdown-it";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { installAppRuntime, resetAppRuntimeForTests, type AppRuntime } from "../platform/runtime.js";
import type { AcquiredServerResource, ServerTransport } from "../platform/server-transport.js";
import { mountNotesInk, type NotesInkController } from "./notes-ink.js";
import { MAX_NOTES_INK_BYTES, type DrawingDocument } from "./drawing-types.js";
import { canPreserveNotesInkStationaryLines, resolveNotesInkLineAnchors, translateNotesInkLineStrokes, translateNotesInkCharacterStrokes, notesInkContentFingerprint, type NotesInkDocument, type NotesInkDocumentV2, type NotesInkSaveValue } from "./notes-ink-document.js";

const flush = async () => {
  for (let i = 0; i < 10; i += 1) await Promise.resolve();
  await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
};

function pe(type: string, x: number, y: number, pointerType = "mouse"): PointerEvent {
  return new PointerEvent(type, { pointerId: 5, pointerType, clientX: x, clientY: y, button: 0, bubbles: true, cancelable: true });
}

const inkDoc = (width = 400): DrawingDocument => ({
  version: 1,
  width,
  height: 300,
  strokes: [{ id: "a", tool: "pen", color: "#e11d48", size: 3, opacity: 1, createdAt: 1, points: [[50, 250, 0.5], [150, 250, 0.5]] }],
});

beforeAll(async () => {
  const rects = () => Object.assign([], { item: () => null }) as unknown as DOMRectList;
  const rect = () => ({ x: 0, y: 0, width: 0, height: 0, top: 0, left: 0, right: 0, bottom: 0, toJSON() {} }) as DOMRect;
  Range.prototype.getClientRects = rects;
  Range.prototype.getBoundingClientRect = rect;
  Object.defineProperty(HTMLDialogElement.prototype, "showModal", {
    configurable: true,
    value(this: HTMLDialogElement) {
      this.setAttribute("open", "");
    },
  });
  Object.defineProperty(HTMLDialogElement.prototype, "close", {
    configurable: true,
    value(this: HTMLDialogElement) {
      this.removeAttribute("open");
      this.dispatchEvent(new Event("close"));
    },
  });
  (window as any).markdownit = (preset?: string, options?: Record<string, unknown>) => new MarkdownIt(preset, options);
  await import("../../scripts/codemirror-vendor-entry.mjs");
});

describe("notes ink content fingerprint", () => {
  const reference = (text: string) => {
    let hash = 0xcbf29ce484222325n;
    for (const byte of new TextEncoder().encode(text.replace(/\r\n?/g, "\n"))) {
      hash = BigInt.asUintN(64, (hash ^ BigInt(byte)) * 0x100000001b3n);
    }
    return `fnv1a64:${hash.toString(16).padStart(16, "0")}`;
  };

  it("matches published FNV-1a vectors", () => {
    expect(notesInkContentFingerprint("")).toBe("fnv1a64:cbf29ce484222325");
    expect(notesInkContentFingerprint("a")).toBe("fnv1a64:af63dc4c8601ec8c");
    expect(notesInkContentFingerprint("foobar")).toBe("fnv1a64:85944171f73967e8");
  });

  it("matches 64-bit arithmetic for every carry pattern, Unicode, and line ending", () => {
    let seed = 1;
    const next = () => (seed = (Math.imul(seed, 1103515245) + 12345) >>> 0);
    for (let sample = 0; sample < 400; sample += 1) {
      const text = String.fromCodePoint(...Array.from({ length: next() % 90 }, () => {
        const point = next() % 0x10ffff;
        return point >= 0xd800 && point <= 0xdfff ? 0x0a : point;
      }));
      expect(notesInkContentFingerprint(text)).toBe(reference(text));
    }
    const mixed = "one\r\ntwo\rthree\n".repeat(400);
    expect(notesInkContentFingerprint(mixed)).toBe(reference(mixed));
  });
});

describe("conservative line anchors", () => {
  const snapshot = (body: string, tops?: number[], styleKey = "measured") => ({
    body, styleKey, blocks: body.split("\n").map((_line, index) => ({ top: tops?.[index] ?? index * 40, height: 40 })),
  });
  const before = snapshot("First line\nAnnotated line\nLast line");
  const stroke = { ...inkDoc().strokes[0], points: [[10, 55, 0.5], [30, 60, 0.5]] as [number, number, number][] };

  it("proves unchanged coordinates when other lines are edited", () => {
    const after = snapshot("First changed\nAnnotated line\nNew last line");
    expect(resolveNotesInkLineAnchors(before, after, [stroke])).toEqual([
      { strokeId: stroke.id, line: "Annotated line", beforeIndex: 1, afterIndex: 1, deltaY: 0 },
    ]);
    expect(canPreserveNotesInkStationaryLines(before, after, [stroke])).toBe(true);
  });

  it("identifies rigid vertical displacement without authorizing it for stationary saves", () => {
    const after = snapshot("Inserted\nFirst line\nAnnotated line\nLast line");
    expect(resolveNotesInkLineAnchors(before, after, [stroke])?.[0].deltaY).toBe(40);
    expect(canPreserveNotesInkStationaryLines(before, after, [stroke])).toBe(false);
    const original = JSON.stringify(stroke);
    const moved = translateNotesInkLineStrokes(before, after, [stroke], 400)!;
    expect(moved[0]).toEqual({ ...stroke, points: [[10, 95, 0.5], [30, 100, 0.5]] });
    expect(JSON.stringify(stroke)).toBe(original);
    expect(translateNotesInkLineStrokes(after, before, moved, 400)).toEqual([stroke]);
    expect(translateNotesInkLineStrokes(before, after, [stroke], 20)).toBeNull();
    expect(translateNotesInkLineStrokes(before, snapshot(before.body, [40, 80, 120]), [stroke], 400)).toBeNull();
  });

  it("fails closed on changed, duplicate, deleted, rich or differently styled text", () => {
    for (const after of [
      snapshot("First line\nEdited annotation\nLast line"),
      snapshot("Annotated line\nAnnotated line\nLast line"),
      snapshot("First line\nLast line"),
      snapshot("First line\nAnnotated line\n---"),
      snapshot(before.body, undefined, "other"),
      snapshot(before.body, [0, 30, 80]),
      { ...before, blocks: [{ top: 0, height: 40 }, { top: 40, height: 41 }, { top: 81, height: 40 }] },
    ]) expect(resolveNotesInkLineAnchors(before, after, [stroke])).toBeNull();
    expect(resolveNotesInkLineAnchors(snapshot("Annotated line\nAnnotated line"), before, [stroke])).toBeNull();
    expect(resolveNotesInkLineAnchors(before, before, [{ ...stroke, points: [[10, 41, 0.5], [30, 60, 0.5]] }])).toBeNull();
    expect(resolveNotesInkLineAnchors(before, before, [stroke, stroke])).toBeNull();
    expect(resolveNotesInkLineAnchors(before, before, [{ ...stroke, points: [[10, NaN, 0.5]] }])).toBeNull();
  });
});

describe("character-range ink anchors", () => {
  const snapshot = (body: string) => {
    let from = 0;
    const blocks = body.split("\n").map((_line, index) => ({ top: index * 30, height: 30 }));
    const characters = body.split("\n").map((line, index) => {
      const geometry = { from, top: index * 30 + 2, bottom: index * 30 + 26,
        carets: Array.from({ length: line.length + 1 }, (_value, i) => 10 + i * 8) };
      from += line.length + 1;
      return geometry;
    }).filter((line) => line.carets.length > 1);
    return { body, styleKey: "same", blocks, characters };
  };
  const before = snapshot("Keep this word safe");
  const mark = { ...inkDoc().strokes[0], tool: "pen" as const,
    points: [[90, 22, 0.5], [106, 22, 0.7], [122, 22, 0.5]] as [number, number, number][] };

  it("moves an unchanged unique word after an insertion, without modifying the original stroke", () => {
    const after = snapshot("Please Keep this word safe");
    const original = JSON.stringify(mark);
    const moved = translateNotesInkCharacterStrokes(before, after, [mark], 400)!;
    expect(moved[0].points).toEqual([[146, 22, 0.5], [162, 22, 0.7], [178, 22, 0.5]]);
    expect(translateNotesInkCharacterStrokes(after, before, moved, 400)).toEqual([mark]);
    expect(JSON.stringify(mark)).toBe(original);
  });

  it("moves highlighter strokes with the same range and leaves unrelated line anchors intact", () => {
    const old = snapshot("Keep this word safe\nAnother line");
    const after = snapshot("Please Keep this word safe\nAnother line");
    const highlight = { ...mark, tool: "highlighter" as const, size: 12, points: mark.points.map(([x, , p]): [number, number, number] => [x, 14, p]) };
    const other = { ...mark, id: "other", points: [[20, 42, 0.5], [36, 44, 0.5]] as [number, number, number][] };
    const result = translateNotesInkCharacterStrokes(old, after, [highlight, other], 400)!;
    expect(result[0].points[0]).toEqual([146, 14, 0.5]);
    expect(result[1]).toBe(other);
  });

  it("rejects ambiguous, changed, wrapped, nonhorizontal and stretched ranges", () => {
    for (const after of [snapshot("Keep this term safe"), snapshot("Keep this word word safe"),
      snapshot("Keep this words safe"), { ...snapshot("Please Keep this word safe"), characters: [] }]) {
      expect(translateNotesInkCharacterStrokes(before, after, [mark], 400)).toBeNull();
    }
    const after = snapshot("Please Keep this word safe");
    expect(translateNotesInkCharacterStrokes(before, after, [{ ...mark, points: [[90, 8, 0.5], [106, 22, 0.5], [122, 8, 0.5]] }], 400)).toBeNull();
    expect(translateNotesInkCharacterStrokes(before, { ...after, characters: after.characters.map((line) => ({
      ...line, carets: line.carets.map((x) => x * 1.1),
    })) }, [mark], 400)).toBeNull();
    expect(translateNotesInkCharacterStrokes(before, after, [mark], 150)).toBeNull();
  });
});

describe("notes ink surface", () => {
  let parent: HTMLElement;
  let toolsHost: HTMLElement;
  let ink: NotesInkController;
  let editor: any;
  let changes: number;

  beforeEach(async () => {
    document.body.innerHTML = "";
    const transport: ServerTransport = {
      request: vi.fn(),
      openEventStream: vi.fn(),
      logout: vi.fn(async () => undefined),
      acquireResource: vi.fn(async (path: string): Promise<AcquiredServerResource> => ({ url: `blob:${path}`, release: () => undefined })),
    };
    installAppRuntime({ kind: "browser", transport: () => transport } as unknown as AppRuntime);
    toolsHost = document.createElement("div");
    parent = document.createElement("div");
    document.body.append(toolsHost, parent);
    const { createNotesEditor } = await import("../dialogs/todo-notes-editor.js");
    editor = createNotesEditor({ parent, maxLength: 20000 });
    editor.setValue("Line one\nLine two");
	  editor.configure({ interaction: "edit", presentation: "formatted", syntax: "stable" });
    Object.defineProperty(editor.scroller, "clientWidth", { configurable: true, value: 400 });
    Object.defineProperty(editor.scroller, "clientHeight", { configurable: true, value: 300 });
    await flush();
    changes = 0;
	ink = mountNotesInk({
	  scroller: editor.scroller,
	  content: editor.content,
	  toolsHost,
	  onChange: () => (changes += 1),
	  getLayoutContext: () => editor.layoutContext("live-markdown"),
	});
    ink.setEditable(true);
    ink.layout();
  });

  afterEach(() => {
    ink.destroy();
    editor.destroy();
    resetAppRuntimeForTests();
  });

  const svg = () => editor.scroller.querySelector("svg.notes-ink-layer") as SVGSVGElement;
  const paths = () => svg().querySelectorAll("g.drawing-strokes path");
  const savedDocument = (value: NotesInkSaveValue | undefined): NotesInkDocument | undefined => {
    if (!value) return undefined;
    if ("replace" in value) return value.replace.document;
    if ("clear" in value) return undefined;
    return value;
  };
  const scrollTo = (top: number) => {
    svg().getBoundingClientRect = () => ({ left: 10, top: 20 - top, width: 400, height: 600, right: 410, bottom: 620 - top, x: 10, y: 20 - top, toJSON() {} }) as DOMRect;
  };
  const draw = (x0: number, y0: number, x1: number, y1: number, end = "pointerup") => {
    svg().dispatchEvent(pe("pointerdown", x0, y0));
    svg().dispatchEvent(pe("pointermove", (x0 + x1) / 2, (y0 + y1) / 2));
    svg().dispatchEvent(pe(end, x1, y1));
  };

  it("mounts inside the CodeMirror scroller without adding a scroll container", () => {
    expect(svg().parentElement).toBe(editor.scroller);
    expect(editor.scroller.classList.contains("notes-ink-host")).toBe(true);
    expect(parent.querySelectorAll(".notes-ink-layer")).toHaveLength(1);
    expect(svg().getAttribute("width")).toBe("400");
    expect(Number(svg().getAttribute("height"))).toBeGreaterThanOrEqual(300);
  });

  it("does not capture input until drawing mode is enabled", () => {
    scrollTo(0);
    draw(60, 60, 160, 60);
    expect(paths()).toHaveLength(0);
    expect(svg().classList.contains("notes-ink-layer--drawing")).toBe(false);
  });

  it("retains a drawing request while layout is pending and activates without a second click", async () => {
    editor.setValue("New formatted text");
    editor.configure({ interaction: "draw", presentation: "formatted", syntax: "stable" });
    ink.setDrawing(true);
    const toolbar = toolsHost.querySelector<HTMLElement>(".notes-ink-tools")!;
    expect(toolbar.hidden).toBe(false);
    expect(ink.isDrawing()).toBe(false);
    expect(toolbar.getAttribute("aria-busy")).toBe("true");
    scrollTo(0);
    draw(60, 60, 160, 60);
    expect(paths()).toHaveLength(0);
    await flush();
    ink.layout();
    expect(ink.isDrawing()).toBe(true);
    expect(toolbar.hasAttribute("aria-busy")).toBe(false);
    draw(60, 60, 160, 60);
    expect(paths()).toHaveLength(1);
    ink.setDrawing(false);
    expect(toolbar.hidden).toBe(true);
  });

  it("records strokes in document coordinates that include the scroll offset", () => {
    ink.setDrawing(true);
    expect(ink.isDrawing()).toBe(true);
    expect(toolsHost.querySelector<HTMLElement>(".notes-ink-tools")!.hidden).toBe(false);
    scrollTo(200);
    draw(60, 30, 160, 30);
    const doc = ink.getDocument()!;
	expect(doc.version).toBe(2);
    expect(doc.strokes).toHaveLength(1);
    expect(doc.strokes[0].points[0]).toEqual([50, 210, 0.5]);
	if (doc.version !== 2) throw new Error("expected Notes Ink v2");
	expect(doc.layout.kind).toBe("live-markdown");
	expect(doc.layout.reference.width).toBe(400);
	expect(doc.layout.reference.height).toBeGreaterThanOrEqual(300);
    expect(changes).toBe(1);
  });

  it("keeps ink visible after leaving drawing mode and stops intercepting input", () => {
    ink.setDrawing(true);
    scrollTo(0);
    draw(60, 60, 160, 60);
    ink.setDrawing(false);
    expect(ink.isDrawing()).toBe(false);
    expect(svg().classList.contains("notes-ink-layer--drawing")).toBe(false);
    expect(paths()).toHaveLength(1);
    draw(60, 90, 160, 90);
    expect(ink.getDocument()!.strokes).toHaveLength(1);
  });

  it("reports unchanged, changed and cleared save values against the loaded baseline", () => {
    ink.setDocument(inkDoc());
    expect(ink.saveValue()).toBeUndefined();
    ink.setDrawing(true);
    scrollTo(0);
    draw(60, 60, 160, 60);
    const upgraded = savedDocument(ink.saveValue()) as NotesInkDocumentV2;
    expect(upgraded.version).toBe(2);
    expect(upgraded.strokes).toHaveLength(2);
    expect(upgraded.strokes[0]).toEqual(inkDoc().strokes[0]);
    expect(upgraded.layout.kind).toBe("live-markdown");
    expect(ink.saveValue()).toMatchObject({ replace: { expected: inkDoc(), document: upgraded } });
    toolsHost.querySelector<HTMLButtonElement>(".notes-ink-tools__clear")!.click();
	expect(ink.saveValue()).toEqual({ clear: inkDoc() });
    toolsHost.querySelector<HTMLButtonElement>(".notes-ink-tools__undo")!.click();
    expect(savedDocument(ink.saveValue())?.strokes).toHaveLength(2);
    ink.setDocument(null);
    expect(ink.saveValue()).toBeUndefined();
    expect(paths()).toHaveLength(0);
  });

  it("adopts a current layout on a partial legacy erase and keeps original strokes on undo", () => {
    const old = { ...inkDoc(800), strokes: [
      inkDoc().strokes[0],
      { ...inkDoc().strokes[0], id: "offscreen", points: [[500, 30, 0.5], [650, 40, 0.5]] as [number, number, number][] },
    ] };
    ink.setDocument(old);
    expect(ink.saveValue()).toBeUndefined();
    ink.setDrawing(true);
    toolsHost.querySelector<HTMLButtonElement>(".notes-ink-tools__tool--eraser")!.click();
    scrollTo(0);
    draw(110, 270, 112, 270);
    const adopted = savedDocument(ink.saveValue()) as NotesInkDocumentV2;
    expect(adopted.version).toBe(2);
    expect(adopted.layout.reference.width).toBeGreaterThanOrEqual(650);
    expect(adopted.strokes).toEqual([old.strokes[1]]);
    ink.setDocument(adopted);
    expect(ink.layoutState()).toBe("compatible");
    expect(ink.saveValue()).toBeUndefined();
    ink.setDocument(old);
    ink.setDrawing(true);
    draw(110, 270, 112, 270);
    toolsHost.querySelector<HTMLButtonElement>(".notes-ink-tools__undo")!.click();
    expect(ink.getDocument()!.version).toBe(1);
    expect(ink.getDocument()!.strokes).toEqual(old.strokes);
    expect(ink.saveValue()).toBeUndefined();
  });

  it("adopts Live geometry when editing ink originally drawn with Markdown disabled", () => {
    ink.setDrawing(true);
    scrollTo(0);
    draw(60, 60, 160, 60);
    const formatted = ink.getDocument() as NotesInkDocumentV2;
    const plain = { ...formatted, layout: { ...formatted.layout, kind: "plain-text" as const } };
    ink.setDocument(plain);
    expect(ink.layoutState()).toBe("legacy");
    expect(ink.canDraw()).toBe(true);
    expect(ink.saveValue()).toBeUndefined();
    ink.setDrawing(true);
    draw(60, 90, 160, 90);
    const upgraded = savedDocument(ink.saveValue()) as NotesInkDocumentV2;
    expect(upgraded.layout.kind).toBe("live-markdown");
    expect(upgraded.strokes[0]).toEqual(plain.strokes[0]);
    expect(ink.saveValue()).toMatchObject({ replace: { expected: plain, document: upgraded } });
  });

  it("saves intentionally edited legacy ink at displayed coordinates after an incompatible text edit", async () => {
    const original = inkDoc();
    const identity = "sha256:" + "a".repeat(64);
    ink.setDocument(original, identity);
    ink.setDrawing(true);
    scrollTo(0);
    draw(60, 120, 160, 120);
    ink.setDrawing(false);
    const drawn = ink.getDocument() as NotesInkDocumentV2;
    expect(drawn.version).toBe(2);
    expect(drawn.strokes).toHaveLength(2);
    editor.setValue("Completely changed **notes**");
    await flush();
    ink.layout();
    expect(ink.layoutState()).toBe("incompatible");
    expect(ink.isDirty()).toBe(true);
    const value = ink.saveValue();
    const saved = savedDocument(value) as NotesInkDocumentV2;
    expect(value).toMatchObject({ replace: { expected: identity } });
    expect(saved.version).toBe(2);
    expect(saved.layout.contentFingerprint).toBe(notesInkContentFingerprint("Completely changed **notes**"));
    expect(saved.layout.responsive).toBeUndefined();
    expect(saved.strokes).toEqual(drawn.strokes);
    expect(ink.getDocument()).toEqual(drawn);
    saved.strokes[0].points[0][0] = 999;
    expect(ink.getDocument()).toEqual(drawn);
    ink.setDocument(original, identity);
    expect(ink.saveValue()).toBeUndefined();
  });

  it("does not commit an erase interrupted by native pointer cancellation", () => {
    ink.setDocument(inkDoc());
    ink.setDrawing(true);
    toolsHost.querySelector<HTMLButtonElement>(".notes-ink-tools__tool--eraser")!.click();
    scrollTo(0);
    svg().dispatchEvent(pe("pointerdown", 110, 270, "touch"));
    expect(paths()).toHaveLength(0);
    svg().dispatchEvent(pe("pointercancel", 110, 270, "touch"));
    expect(paths()).toHaveLength(1);
    expect(ink.saveValue()).toBeUndefined();
  });

  it("erases on a completed gesture with one undo step", () => {
    ink.setDocument(inkDoc());
    ink.setDrawing(true);
    toolsHost.querySelector<HTMLButtonElement>(".notes-ink-tools__tool--eraser")!.click();
    scrollTo(0);
    svg().dispatchEvent(pe("pointerdown", 110, 270));
    svg().dispatchEvent(pe("pointerup", 110, 270));
	expect(ink.saveValue()).toEqual({ clear: inkDoc() });
    toolsHost.querySelector<HTMLButtonElement>(".notes-ink-tools__undo")!.click();
    expect(ink.saveValue()).toBeUndefined();
    expect(paths()).toHaveLength(1);
  });

  it("is display-only when read-only or while hydration is locked", () => {
    ink.setDocument(inkDoc());
    ink.setEditable(false);
    expect(document.querySelector(".notes-ink-toggle")).toBeNull();
    ink.setDrawing(true);
    expect(ink.isDrawing()).toBe(false);
    expect(paths()).toHaveLength(1);
    ink.setEditable(true);
    ink.setLocked(true);
    ink.setDrawing(true);
    expect(ink.isDrawing()).toBe(false);
    expect(toolsHost.querySelector<HTMLElement>(".notes-ink-tools")!.hidden).toBe(true);
  });

  it("keeps legacy ink visible at a different width without a layout warning", () => {
    ink.setDocument(inkDoc(800));
    const notice = toolsHost.querySelector<HTMLElement>(".notes-ink-notice")!;
    expect(notice.hidden).toBe(true);
    expect(svg().dataset.reflow).toBe("true");
    expect((svg().querySelector("g.drawing-strokes") as SVGGElement).style.display).toBe("");
    expect(ink.saveValue()).toBeUndefined();
    ink.setDocument(inkDoc(405));
    expect(notice.hidden).toBe(true);
    expect(svg().dataset.reflow).toBe("false");
  });

  it("ignores hidden one-pixel surfaces without changing valid geometry or warning state", () => {
    ink.setDocument(inkDoc(400));
    const notice = toolsHost.querySelector<HTMLElement>(".notes-ink-notice")!;
    expect(svg().getAttribute("width")).toBe("400");
    expect(notice.hidden).toBe(true);
    Object.defineProperty(editor.scroller, "clientWidth", { configurable: true, value: 1 });
    ink.layout();
    expect(svg().getAttribute("width")).toBe("400");
    expect(notice.hidden).toBe(true);
    expect(ink.saveValue()).toBeUndefined();
  });

  it("updates the brush size previews with the selected color for pen and highlighter", () => {
    ink.setDrawing(true);
    const toolbar = toolsHost.querySelector<HTMLElement>(".notes-ink-tools")!;
    const selectedColor = toolbar.querySelector<HTMLElement>('.notes-ink-tools__swatch[aria-pressed="true"]')!;
    expect(toolbar.style.getPropertyValue("--brush-color")).toBe(selectedColor.dataset.color);
    toolbar.querySelector<HTMLButtonElement>('.notes-ink-tools__swatch[data-color="#2563eb"]')!.click();
    expect(toolbar.style.getPropertyValue("--brush-color")).toBe("#2563eb");
    toolbar.querySelector<HTMLButtonElement>(".notes-ink-tools__tool--highlighter")!.click();
    expect(toolbar.style.getPropertyValue("--brush-color")).toBe("#2563eb");
    toolbar.querySelector<HTMLButtonElement>('.notes-ink-tools__swatch[data-color="#e11d48"]')!.click();
    expect(toolbar.style.getPropertyValue("--brush-color")).toBe("#e11d48");
    toolbar.querySelector<HTMLButtonElement>('.notes-ink-tools__size[data-size="16"]')!.click();
    expect(toolbar.style.getPropertyValue("--brush-color")).toBe("#e11d48");
    expect(toolbar.querySelector('.notes-ink-tools__size[aria-pressed="true"]')?.getAttribute("data-size")).toBe("16");
    toolbar.querySelector<HTMLButtonElement>(".notes-ink-tools__tool--pen")!.click();
    expect(toolbar.style.getPropertyValue("--brush-color")).toBe("#e11d48");
  });

  it("uses compact accessible Lucide icons for drawing actions", () => {
    expect(toolsHost.querySelector(".notes-ink-tools__tool--pen svg.lucide-pencil")).not.toBeNull();
    expect(toolsHost.querySelector(".notes-ink-tools__tool--highlighter svg.lucide-highlighter")).not.toBeNull();
    expect(toolsHost.querySelector(".notes-ink-tools__tool--eraser svg.lucide-eraser")).not.toBeNull();
    expect(toolsHost.querySelector<HTMLButtonElement>(".notes-ink-tools__undo")?.getAttribute("aria-label")).toBe("Undo");
    expect(toolsHost.querySelector(".notes-ink-tools__undo svg.lucide-undo-2")).not.toBeNull();
    expect(toolsHost.querySelector(".notes-ink-tools__redo svg.lucide-redo-2")).not.toBeNull();
    expect(toolsHost.querySelector(".notes-ink-tools__clear svg.lucide-trash-2")).not.toBeNull();
  });

  it("survives a note reload inside the same editor", async () => {
    ink.setDocument(inkDoc());
    editor.setValue("A completely different note");
    await flush();
    ink.layout();
    expect(svg().parentElement).toBe(editor.scroller);
    expect(paths()).toHaveLength(1);
  });

	it("persists formatted-layout identity and displays original v2 ink after a content mismatch", async () => {
	  ink.setDrawing(true);
	  scrollTo(0);
	  draw(60, 60, 160, 60);
	  const document = ink.getDocument() as NotesInkDocumentV2;
	  expect(document.version).toBe(2);
	  expect(document.layout.contentFingerprint).toMatch(/^fnv1a64:[0-9a-f]{16}$/);
      expect(document.layout.revision).toBe(5);
	  ink.setDocument(document);
	  expect(ink.layoutState()).toBe("compatible");

	  editor.setValue("Changed content");
	  editor.configure({ interaction: "edit", presentation: "formatted", syntax: "stable" });
	  await flush();
	  ink.layout();
	  expect(ink.layoutState()).toBe("incompatible");
	  expect(ink.canDraw()).toBe(false);
	  expect((svg().querySelector("g.drawing-strokes") as SVGGElement).style.display).toBe("");
	  expect(toolsHost.querySelector<HTMLElement>(".notes-ink-notice")!.hidden).toBe(true);
      expect(svg().dataset.layoutState).toBe("incompatible");
      expect(ink.getDocument()).toEqual(document);
      expect(ink.saveValue()).toBeUndefined();

	  editor.setValue("Line one\nLine two");
	  editor.configure({ interaction: "edit", presentation: "formatted", syntax: "stable" });
	  await flush();
	  ink.layout();
	  expect(ink.layoutState()).toBe("compatible");
	  expect((svg().querySelector("g.drawing-strokes") as SVGGElement).style.display).toBe("");
	});

  it("saves a proven append as a conditional layout-only replacement and reverses it on undo", async () => {
    const originalBody = "Line one\nLine two";
    const originalContext = editor.layoutContext.bind(editor);
    vi.spyOn(editor, "layoutContext").mockImplementation(() => ({
      ...originalContext("live-markdown"),
      appendSnapshot: () => {
        const body = editor.getValue();
        return {
          body,
          styleKey: "fixed test geometry",
          blocks: body.split("\n").map((_line: string, index: number) => ({ top: index * 100, height: 100 })),
        };
      },
    }));
    ink.setDrawing(true);
    scrollTo(0);
    draw(60, 60, 160, 60);
    const original = ink.getDocument() as NotesInkDocumentV2;
    const identity = "sha256:" + "a".repeat(64);
    ink.setDocument(original, identity);
    expect(ink.isDirty()).toBe(false);
    ink.setDrawing(false);

    const append = async (body: string) => {
      editor.setValue(body);
      editor.configure({ interaction: "edit", presentation: "formatted", syntax: "stable" });
      await flush();
      ink.layout();
    };
    await append(originalBody + "\nMore text");
    expect(ink.layoutState()).toBe("compatible");
    expect(ink.isDirty()).toBe(true);
    const value = ink.saveValue();
    expect(value && "replace" in value ? value.replace.expected : null).toBe(identity);
    const replacement = savedDocument(value) as NotesInkDocumentV2;
    expect(replacement.strokes).toEqual(original.strokes);
    expect(replacement.layout.contentFingerprint).not.toBe(original.layout.contentFingerprint);
    await append("Line one\nChanged second line");
    expect(ink.layoutState()).toBe("compatible");
    expect(ink.isDirty()).toBe(true);
    const stationary = savedDocument(ink.saveValue()) as NotesInkDocumentV2;
    expect(stationary.strokes).toEqual(original.strokes);
    expect(stationary.layout.contentFingerprint).toBe(notesInkContentFingerprint("Line one\nChanged second line"));
    await append("Changed annotated line\nLine two");
    expect(ink.layoutState()).toBe("incompatible");
    expect(ink.saveValue()).toBeUndefined();
    await append("Inserted\n" + originalBody);
    expect(ink.layoutState()).toBe("compatible");
    expect(ink.isDirty()).toBe(true);
    const translated = savedDocument(ink.saveValue()) as NotesInkDocumentV2;
    expect(translated.strokes).toEqual(original.strokes.map((stroke) => ({
      ...stroke, points: stroke.points.map(([x, y, pressure]) => [x, y + 100, pressure]),
    })));
    expect(ink.getDocument()).toEqual(translated);
    expect(ink.getDocument()).toEqual(translated);
    expect(ink.saveValue()).toMatchObject({ replace: { expected: identity, document: translated } });
    await append("Inserted again\nInserted\n" + originalBody);
    expect(ink.getDocument()!.strokes[0].points[0][1]).toBe(original.strokes[0].points[0][1] + 200);
    await append("Inserted\n" + originalBody);
    expect(ink.getDocument()).toEqual(translated);
    ink.setDrawing(true);
    toolsHost.querySelector<HTMLButtonElement>(".notes-ink-tools__tool--eraser")!.click();
    draw(100, 160, 110, 160, "pointercancel");
    expect(ink.getDocument()).toEqual(translated);
    draw(100, 160, 110, 160);
    expect(ink.hasInk()).toBe(false);
    toolsHost.querySelector<HTMLButtonElement>(".notes-ink-tools__undo")!.click();
    expect(ink.getDocument()).toEqual(translated);
    toolsHost.querySelector<HTMLButtonElement>(".notes-ink-tools__tool--pen")!.click();
    draw(60, 260, 160, 260);
    expect(ink.getDocument()!.strokes).toHaveLength(2);
    expect(ink.getDocument()!.strokes[0]).toEqual(translated.strokes[0]);
    toolsHost.querySelector<HTMLButtonElement>(".notes-ink-tools__undo")!.click();
    expect(ink.getDocument()).toEqual(translated);
    ink.setDrawing(false);
    await append(originalBody + "\n---");
    expect(ink.layoutState()).toBe("incompatible");
    expect(ink.saveValue()).toBeUndefined();
    await append(originalBody);
    expect(ink.layoutState()).toBe("compatible");
    expect(ink.isDirty()).toBe(false);
    expect(ink.saveValue()).toBeUndefined();
  });

  it("projects a measured character range through the controller and saves only the verified translation", async () => {
    const body = "Keep this word safe";
    const next = "Please " + body;
    const originalContext = editor.layoutContext.bind(editor);
    vi.spyOn(editor, "layoutContext").mockImplementation(() => {
      const context = originalContext("live-markdown");
      return Object.create(context, {
        appendSnapshot: { value: (includeCharacters: boolean) => {
          const text = editor.getValue();
          return {
            body: text, styleKey: "fixed character geometry",
            blocks: [{ top: 0, height: 30 }],
            ...(includeCharacters ? { characters: [{ from: 0, top: 2, bottom: 26,
              carets: Array.from({ length: text.length + 1 }, (_value, index) => 10 + index * 8) }] } : {}),
          };
        } },
      });
    });
    const edit = async (text: string) => {
      editor.setValue(text);
      editor.configure({ interaction: "edit", presentation: "formatted", syntax: "stable" });
      await flush();
      ink.layout();
    };
    await edit(body);
    ink.setDrawing(true);
    scrollTo(0);
    draw(100, 42, 132, 42);
    expect(ink.hasInk()).toBe(true);
    const original = ink.getDocument() as NotesInkDocumentV2;
    const identity = "sha256:" + "c".repeat(64);
    ink.setDocument(original, identity);
    ink.setDrawing(false);
    const originalPath = paths()[0].getAttribute("d");
    await edit(next);
    expect(ink.layoutState()).toBe("compatible");
    expect(paths()[0].getAttribute("d")).not.toBe(originalPath);
    const translated = savedDocument(ink.saveValue()) as NotesInkDocumentV2;
    expect(translated.strokes[0].points).toEqual(original.strokes[0].points.map(([x, y, p]) => [x + 56, y, p]));
    expect(translated.layout.contentFingerprint).toBe(notesInkContentFingerprint(next));
    expect(ink.saveValue()).toMatchObject({ replace: { expected: identity, document: translated } });
    await edit("Please Keep this word word safe");
    expect(ink.layoutState()).toBe("incompatible");
    expect(ink.saveValue()).toBeUndefined();
    await edit(body);
    expect(ink.isDirty()).toBe(false);
    expect(paths()[0].getAttribute("d")).toBe(originalPath);
    expect(ink.getDocument()).toEqual(original);
  });

  it("persists measured responsive geometry and projects it on reload without making a resize dirty", async () => {
    const body = "Keep this word safe";
    editor.setValue(body);
    editor.configure({ interaction: "edit", presentation: "formatted", syntax: "stable" });
    await flush();
    let narrow = false;
    let wrapped = false;
    const originalContext = editor.layoutContext.bind(editor);
    vi.spyOn(editor, "layoutContext").mockImplementation(() => {
      const context = originalContext("live-markdown");
      return Object.create(context, {
        geometryFingerprint: { get: () => narrow ? "fnv1a64:0000000000000002" : "fnv1a64:0000000000000001" },
        appendSnapshot: { value: (includeCharacters: boolean) => {
          const dx = narrow ? 20 : 0;
          const dy = narrow ? 40 : 0;
          return {
            body, styleKey: narrow ? "narrow" : "wide", blocks: [{ top: dy, height: 30 }],
            ...(includeCharacters ? { characters: wrapped ? [] : [{ from: 0, top: dy + 2, bottom: dy + 26,
              carets: Array.from({ length: body.length + 1 }, (_value, index) => dx + 10 + index * 8) }] } : {}),
          };
        } },
      });
    });
    ink.setDrawing(true);
    scrollTo(0);
    draw(100, 42, 132, 42);
    const stored = savedDocument(ink.saveValue()) as NotesInkDocumentV2;
    expect(stored.layout.responsive?.version).toBe(1);
    const original = JSON.stringify(stored);
    const identity = "sha256:" + "d".repeat(64);
    ink.setDrawing(false);
    ink.setDocument(stored, identity);
    expect(ink.isDirty()).toBe(false);
    narrow = true;
    Object.defineProperty(editor.scroller, "clientWidth", { configurable: true, value: 240 });
    ink.layout();
    expect(ink.layoutState()).toBe("compatible");
    expect(ink.getDocument()!.strokes[0].points).toEqual(stored.strokes[0].points.map(([x, y, p]) => [x + 20, y + 40, p]));
    expect(ink.isDirty()).toBe(false);
    expect(ink.saveValue()).toBeUndefined();
    ink.setEditable(false);
    ink.setDocument(stored, identity);
    expect(ink.layoutState()).toBe("compatible");
    expect(ink.getDocument()!.strokes[0].points).toEqual(stored.strokes[0].points.map(([x, y, p]) => [x + 20, y + 40, p]));
    expect(ink.saveValue()).toBeUndefined();

    ink.setEditable(true);
    ink.setDrawing(true);
    scrollTo(0);
    const projected = ink.getDocument()!;
    const click = (suffix: string) => toolsHost.querySelector<HTMLButtonElement>(".notes-ink-tools__" + suffix)!.click();
    click("tool--eraser");
    draw(120, 82, 152, 82, "pointercancel");
    expect(ink.getDocument()).toEqual(projected);
    expect(ink.saveValue()).toBeUndefined();
    draw(120, 82, 152, 82);
    expect(ink.hasInk()).toBe(false);
    expect(ink.canDraw()).toBe(true);
    expect(ink.saveValue()).toEqual({ clear: identity });
    click("undo");
    expect(ink.getDocument()).toEqual(projected);
    expect(ink.saveValue()).toBeUndefined();
    click("redo");
    expect(ink.canDraw()).toBe(true);
    click("tool--pen");
    draw(120, 82, 152, 82);
    const replacement = ink.saveValue();
    expect(replacement).toMatchObject({ replace: { expected: identity, document: { layout: { reference: { width: 240 } } } } });
    click("undo");
    expect(ink.saveValue()).toEqual({ clear: identity });
    click("undo");
    expect(ink.getDocument()).toEqual(projected);
    expect(ink.saveValue()).toBeUndefined();
    click("clear");
    expect(ink.canDraw()).toBe(true);
    expect(ink.saveValue()).toEqual({ clear: identity });
    click("undo");
    expect(ink.getDocument()).toEqual(projected);
    expect(ink.saveValue()).toBeUndefined();
    ink.setDrawing(false);
    ink.setEditable(false);

    wrapped = true;
    ink.layout();
    expect(ink.layoutState()).toBe("incompatible");
    expect(ink.saveValue()).toBeUndefined();
    wrapped = false;
    narrow = false;
    Object.defineProperty(editor.scroller, "clientWidth", { configurable: true, value: 400 });
    ink.layout();
    expect(ink.layoutState()).toBe("compatible");
    expect(JSON.stringify(ink.getDocument())).toBe(original);
    expect(JSON.stringify(stored)).toBe(original);
    expect(ink.isDirty()).toBe(false);
    expect(ink.saveValue()).toBeUndefined();
  });

  it("retains compatibility with revision 2 documents without rewriting them", () => {
    ink.setDrawing(true);
    scrollTo(0);
    draw(60, 60, 160, 60);
    const current = ink.getDocument() as NotesInkDocumentV2;
    const context = editor.layoutContext("live-markdown");
    const previous: NotesInkDocumentV2 = {
      ...current,
      layout: {
        ...current.layout,
        revision: 2,
        reference: { ...current.layout.reference, geometryFingerprint: context.revision2GeometryFingerprint },
      },
    };
    ink.setDocument(previous);
    ink.layout();
    expect(ink.layoutState()).toBe("compatible");
    expect(ink.saveValue()).toBeUndefined();
    expect((ink.getDocument() as NotesInkDocumentV2).layout.revision).toBe(2);
  });

  it("retains unchanged revision 4 handwriting without rewriting it", () => {
    ink.setDrawing(true);
    scrollTo(0);
    draw(60, 60, 160, 60);
    const current = ink.getDocument() as NotesInkDocumentV2;
    const previous: NotesInkDocumentV2 = {
      ...current,
      layout: {
        ...current.layout,
        revision: 4,
        reference: { ...current.layout.reference, geometryFingerprint: editor.layoutContext("live-markdown").revision4GeometryFingerprint! },
      },
    };
    ink.setDocument(previous);
    ink.layout();
    expect(ink.layoutState()).toBe("compatible");
    expect(ink.saveValue()).toBeUndefined();
    expect(ink.getDocument()).toEqual(previous);
  });

  const asRevision3 = (document: NotesInkDocumentV2): NotesInkDocumentV2 => ({
    ...document,
    layout: {
      ...document.layout,
      revision: 3,
      reference: { ...document.layout.reference, geometryFingerprint: editor.layoutContext("live-markdown").revision3GeometryFingerprint },
    },
  });

  it("keeps revision 3 documents whose content renders exactly as before without rewriting them", () => {
    ink.setDrawing(true);
    scrollTo(0);
    draw(60, 60, 160, 60);
    const previous = asRevision3(ink.getDocument() as NotesInkDocumentV2);
    expect(previous.layout.reference.geometryFingerprint).not.toBe((ink.getDocument() as NotesInkDocumentV2).layout.reference.geometryFingerprint);
    ink.setDocument(previous);
    ink.layout();
    expect(ink.layoutState()).toBe("compatible");
    expect(ink.canDraw()).toBe(true);
    expect(ink.saveValue()).toBeUndefined();
    draw(60, 120, 160, 120);
    expect((ink.getDocument() as NotesInkDocumentV2).layout).toEqual(previous.layout);
  });

  it.each([
    ["a table", "| a | b |\n| - | - |\n| 1 | 2 |"],
    ["a setext heading", "Title\n====="],
    ["a horizontal rule", "Above\n\n---\n\nBelow"],
    ["indented code", "Text\n\n    code"],
    ["an autolink", "See <https://example.com>"],
    ["an escaped marker", "Literal \\*star\\*"],
    ["a nested bullet list", "- outer\n  - inner"],
  ])("displays revision 3 handwriting over %s without rewriting it", async (_name, body) => {
    editor.setValue(body);
    editor.configure({ interaction: "edit", presentation: "formatted", syntax: "stable" });
    await flush();
    ink.setDocument(null);
    ink.setDrawing(true);
    ink.layout();
    scrollTo(0);
    draw(60, 30, 160, 30);
    const current = ink.getDocument() as NotesInkDocumentV2;
    const previous = asRevision3(current);
    ink.setDocument(current);
    ink.layout();
    expect(ink.layoutState()).toBe("compatible");
    ink.setDocument(previous);
    ink.layout();
    expect(ink.layoutState()).toBe("incompatible");
    expect(ink.canDraw()).toBe(false);
    expect((svg().querySelector("g.drawing-strokes") as SVGGElement).style.display).toBe("");
    expect(toolsHost.querySelector<HTMLElement>(".notes-ink-notice")!.hidden).toBe(true);
    expect(svg().dataset.layoutState).toBe("incompatible");
    expect(ink.isDirty()).toBe(false);
    expect(ink.saveValue()).toBeUndefined();
    expect(ink.getDocument()).toEqual(previous);
  });

  it("lets users view, cancel, clear, undo, and redraw incompatible retained ink", async () => {
    ink.setDrawing(true);
    scrollTo(0);
    draw(60, 60, 160, 60);
    const original = ink.getDocument() as NotesInkDocumentV2;
    ink.setDocument(original);

    editor.setValue("Changed content with a new layout");
    editor.configure({ interaction: "edit", presentation: "formatted", syntax: "stable" });
    await flush();
    ink.layout();
    expect(ink.layoutState()).toBe("incompatible");
    expect(ink.canDraw()).toBe(false);

    const clearRetained = toolsHost.querySelector<HTMLButtonElement>(".notes-ink-notice__clear")!;
    expect(clearRetained.hidden).toBe(false);
    expect(toolsHost.querySelector<HTMLElement>(".notes-ink-notice")!.hidden).toBe(true);
    expect((svg().querySelector("g.drawing-strokes") as SVGGElement).style.display).toBe("");

    clearRetained.click();
    document.querySelector<HTMLButtonElement>("#confirmDialogCancel")!.click();
    await flush();
    expect(ink.hasInk()).toBe(true);
    expect(ink.saveValue()).toBeUndefined();

    clearRetained.click();
    document.querySelector<HTMLButtonElement>("#confirmDialogConfirm")!.click();
    await flush();
    expect(ink.hasInk()).toBe(false);
    expect(ink.canDraw()).toBe(true);
    expect(ink.saveValue()).toEqual({ clear: original });

    toolsHost.querySelector<HTMLButtonElement>(".notes-ink-tools__undo")!.click();
    expect(ink.hasInk()).toBe(true);
    expect(ink.layoutState()).toBe("incompatible");
    expect(ink.saveValue()).toBeUndefined();

    clearRetained.click();
    document.querySelector<HTMLButtonElement>("#confirmDialogConfirm")!.click();
    await flush();
    ink.setDrawing(true);
    scrollTo(0);
    draw(70, 80, 170, 80);
    const value = ink.saveValue();
    expect(value && "replace" in value ? value.replace.expected : null).toEqual(original);
    const replacement = value && "replace" in value ? value.replace.document : null;
    expect(replacement?.strokes).toHaveLength(1);
    expect(replacement?.version).toBe(2);
    if (replacement?.version !== 2) throw new Error("expected Notes Ink v2 replacement");
    expect(replacement.layout.contentFingerprint).not.toBe(original.layout.contentFingerprint);

    toolsHost.querySelector<HTMLButtonElement>(".notes-ink-tools__clear")!.click();
    expect(ink.saveValue()).toEqual({ clear: original });
    toolsHost.querySelector<HTMLButtonElement>(".notes-ink-tools__undo")!.click();
    expect(ink.saveValue()).toEqual(value);
  });

  it("uses the loaded server identity through repeated edits and clearing", () => {
    const identity = "sha256:" + "a".repeat(64);
    ink.setDocument(inkDoc(), identity);
    ink.setDrawing(true);
    scrollTo(0);
    draw(60, 60, 160, 60);
    const first = ink.saveValue();
    expect(first && "replace" in first ? first.replace.expected : null).toBe(identity);
    toolsHost.querySelector<HTMLButtonElement>(".notes-ink-tools__clear")!.click();
    expect(ink.saveValue()).toEqual({ clear: identity });
    draw(70, 80, 170, 80);
    const second = ink.saveValue();
    expect(second && "replace" in second ? second.replace.expected : null).toBe(identity);
    toolsHost.querySelector<HTMLButtonElement>(".notes-ink-tools__clear")!.click();
    expect(ink.saveValue()).toEqual({ clear: identity });
    ink.setDocument(null);
    draw(60, 60, 160, 60);
    const fresh = ink.saveValue();
    expect(fresh && "version" in fresh).toBe(true);
  });

  it("keeps every stroke element and coordinate through drawing, undo, redo, and erasing", () => {
    ink.setDocument({ ...inkDoc(), strokes: [...inkDoc().strokes, { ...inkDoc().strokes[0], id: "b", points: [[50, 20, 0.5], [150, 20, 0.5]] }] });
    ink.setDrawing(true);
    scrollTo(0);
    const loaded = Array.from(paths());
    const before = ink.getDocument()!.strokes;
    draw(60, 120, 160, 120);
    expect(Array.from(paths()).slice(0, 2)).toEqual(loaded);
    expect(paths()[0]).toBe(loaded[0]);
    expect(ink.getDocument()!.strokes.slice(0, 2)).toEqual(before);
    const drawn = ink.getDocument()!.strokes;
    const button = (name: string) => toolsHost.querySelector<HTMLButtonElement>(`.notes-ink-tools__${name}`)!;

    button("undo").click();
    expect(ink.getDocument()!.strokes).toEqual(before);
    expect(ink.isDirty()).toBe(false);
    expect(Array.from(paths()).every((path, index) => path === loaded[index])).toBe(true);
    button("redo").click();
    expect(ink.getDocument()!.strokes).toEqual(drawn);

    button("tool--eraser").click();
    draw(110, 270, 112, 270);
    expect(Array.from(paths(), (path) => path.getAttribute("data-stroke-id"))).toEqual(["b", drawn[2].id]);
    button("undo").click();
    expect(ink.getDocument()!.strokes).toEqual(drawn);
    expect(Array.from(paths(), (path) => path.getAttribute("data-stroke-id"))).toEqual(drawn.map((stroke) => stroke.id));
    ink.getDocument()!.strokes[0].points[0][0] = 999;
    expect(ink.getDocument()!.strokes).toEqual(drawn);
  });

  it("enforces the stored byte limit exactly", () => {
    const bytes = () => new TextEncoder().encode(JSON.stringify(ink.getDocument())).length;
    const load = (padding: number) => {
      ink.setDocument({ ...inkDoc(), strokes: [{ ...inkDoc().strokes[0], id: "a".repeat(padding + 1) }] });
      ink.setDrawing(true);
      scrollTo(0);
      draw(60, 60, 160, 60);
    };
    load(0);
    expect(paths()).toHaveLength(2);
    const room = MAX_NOTES_INK_BYTES - bytes();
    load(room);
    expect(paths()).toHaveLength(2);
    expect(bytes()).toBe(MAX_NOTES_INK_BYTES);
    load(room + 1);
    expect(paths()).toHaveLength(1);
    expect(toolsHost.querySelector<HTMLElement>(".notes-ink-notice")!.hidden).toBe(false);
  });

  it("leaves the toolbar, notice, and ink layer untouched when a layout changes nothing", async () => {
    ink.setDocument(inkDoc());
    ink.setDrawing(true);
    ink.layout();
    const observer = new MutationObserver(() => undefined);
    observer.observe(toolsHost, { subtree: true, childList: true, attributes: true, characterData: true });
    observer.observe(svg(), { subtree: true, childList: true, attributes: true });
    ink.layout();
    ink.layout();
    expect(observer.takeRecords()).toEqual([]);
    observer.disconnect();
  });

  it("evaluates one layout context per layout and reads line geometry only for layout-bound ink", () => {
    const original = editor.layoutContext.bind(editor);
    let contexts = 0;
    let fingerprints = 0;
    vi.spyOn(editor, "layoutContext").mockImplementation((kind: any) => {
      const context = original(kind);
      contexts += 1;
      return Object.create(context, {
        stable: { get: () => context.stable },
        geometryFingerprint: {
          get: () => {
            fingerprints += 1;
            return context.geometryFingerprint;
          },
        },
      });
    });
    ink.setDocument(inkDoc());
    contexts = 0;
    fingerprints = 0;
    ink.layout();
    expect(ink.layoutState()).toBe("legacy");
    expect(contexts).toBe(1);
    expect(fingerprints).toBe(0);

    ink.setDocument(null);
    contexts = 0;
    ink.layout();
    expect(ink.layoutState()).toBe("empty");
    expect(contexts).toBe(1);
    expect(fingerprints).toBe(0);

    ink.setDrawing(true);
    scrollTo(0);
    draw(60, 60, 160, 60);
    expect(ink.documentVersion()).toBe(2);
    contexts = 0;
    fingerprints = 0;
    ink.layout();
    expect(ink.layoutState()).toBe("compatible");
    expect(contexts).toBe(1);
    expect(fingerprints).toBe(1);
  });

  it("swallows editor pointer handling while drawing so text is not selected", () => {
    const seen = vi.fn();
    editor.scroller.parentElement.addEventListener("mousedown", seen);
    ink.setDrawing(true);
    svg().dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
    expect(seen).not.toHaveBeenCalled();
    ink.setDrawing(false);
    svg().dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
    expect(seen).toHaveBeenCalledTimes(1);
  });
});
