// @vitest-environment jsdom
import MarkdownIt from "markdown-it";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { installAppRuntime, resetAppRuntimeForTests, type AppRuntime } from "../platform/runtime.js";
import type { AcquiredServerResource, ServerTransport } from "../platform/server-transport.js";

const U1 = "11111111-1111-4111-8111-111111111111";
const U2 = "22222222-2222-4222-9222-222222222222";
const img = (uuid: string, alt = "shot") => `![${alt}](/api/assets/${uuid})`;

type Fake = { acquired: string[]; released: string[]; fail: Set<string> };

function installTransport(): Fake {
  const fake: Fake = { acquired: [], released: [], fail: new Set() };
  const transport: ServerTransport = {
    request: vi.fn(),
    openEventStream: vi.fn(),
    logout: vi.fn(async () => undefined),
    acquireResource: vi.fn(async (path: string): Promise<AcquiredServerResource> => {
      fake.acquired.push(path);
      if (fake.fail.has(path)) throw new Error("gone");
      let released = false;
      return {
        url: `blob:native${path}`,
        release: () => {
          if (released) return;
          released = true;
          fake.released.push(path);
        },
      };
    }),
  };
  installAppRuntime({ kind: "browser", transport: () => transport } as unknown as AppRuntime);
  return fake;
}

const flush = async () => {
  for (let i = 0; i < 10; i += 1) await Promise.resolve();
};

const settleLayout = async () => {
  await flush();
  await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
};

beforeAll(async () => {
  // jsdom has no layout; CodeMirror only needs these to exist.
  const rects = () => Object.assign([], { item: () => null }) as unknown as DOMRectList;
  const rect = () => ({ x: 0, y: 0, width: 0, height: 0, top: 0, left: 0, right: 0, bottom: 0, toJSON() {} }) as DOMRect;
  Range.prototype.getClientRects = rects;
  Range.prototype.getBoundingClientRect = rect;
  (window as any).markdownit = (preset?: string, options?: Record<string, unknown>) => new MarkdownIt(preset, options);
  // The same entry the vendor bundle is built from.
  await import("../../scripts/codemirror-vendor-entry.mjs");
});

describe("visual notes editor", () => {
  let fake: Fake;
  let parent: HTMLElement;
  let announced: string[];

  beforeEach(() => {
    document.body.innerHTML = "";
    parent = document.createElement("div");
    document.body.append(parent);
    fake = installTransport();
    announced = [];
  });

  afterEach(() => {
    resetAppRuntimeForTests();
  });

  async function editor(value: string, maxLength = 20000) {
    const { createNotesEditor } = await import("./todo-notes-editor.js");
    const ed = createNotesEditor({ parent, maxLength, announce: (m) => announced.push(m) });
    ed.setValue(value);
    await flush();
    return ed;
  }

  const widgets = () => Array.from(parent.querySelectorAll<HTMLElement>(".todo-notes-image[data-path]"));
  const view = () => (window as any).ScrumboyCodeMirror.EditorView.findFromDOM(parent.querySelector(".cm-editor"));
  const key = (k: string) => {
    const content = parent.querySelector(".cm-content") as HTMLElement;
    content.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true }));
  };

  it("retains source editing with an older CodeMirror vendor lacking Live support", async () => {
    const original = (window as any).ScrumboyCodeMirror;
    const { notesMarkdownLanguage, syntaxTree, ...older } = original;
    (window as any).ScrumboyCodeMirror = older;
    try {
      const { notesLiveMarkdownAvailable } = await import("./todo-notes-editor.js");
      expect(notesLiveMarkdownAvailable()).toBe(false);
      const ed = await editor("**source**");
      ed.configure({ interaction: "edit", presentation: "formatted", syntax: "contextual" });
      expect(ed.getValue()).toBe("**source**");
      expect(ed.dom.dataset.notesMode).toBe("markdown");
      ed.configure({ interaction: "draw", presentation: "formatted", syntax: "stable" });
      expect(view().state.readOnly).toBe(true);
      ed.configure({ interaction: "edit", presentation: "source", syntax: "contextual" });
      expect(view().state.readOnly).toBe(false);
      ed.destroy();
    } finally {
      (window as any).ScrumboyCodeMirror = original;
    }
  });

  it("shows image references as images and leaves code as text", async () => {
    await editor(`Intro\n\n${img(U1)}\n\n\`${img(U2)}\`\n\n\`\`\`\n${img(U2)}\n\`\`\``);
    expect(widgets().map((w) => w.dataset.path)).toEqual([`/api/assets/${U1}`]);
    expect(widgets()[0].querySelector("img")?.getAttribute("src")).toBe(`blob:native/api/assets/${U1}`);
    expect(parent.querySelector(".cm-content")?.textContent).toContain(img(U2));
  });

  it("returns the loaded text byte-for-byte until it is edited", async () => {
    for (const body of ["a\r\nb\r\n", "mixed\r\nline\nend\r", "😀 Ünïcode\n```mermaid\ngraph TD;A-->B\n```", `\t${img(U1)}  \n`]) {
      const ed = await editor(body);
      expect(ed.getValue()).toBe(body);
      ed.destroy();
    }
  });

  it("qualifies measured layout revisions with actual blocks, typography, width, and display scale", async () => {
    const ed = await editor("one\ntwo\nthree");
    const v = view();
    Object.defineProperty(v.scrollDOM, "clientWidth", { configurable: true, value: 600 });
    let blockHeight = 20;
    Object.defineProperty(v, "lineBlockAt", {
      configurable: true,
      value: (position: number) => ({ from: position, length: 1, top: position + 10, height: blockHeight, type: 0 }),
    });
    await settleLayout();
    const originalDpr = Object.getOwnPropertyDescriptor(window, "devicePixelRatio");
    try {
      Object.defineProperty(window, "devicePixelRatio", { configurable: true, value: 1 });
      const initial = ed.layoutContext("live-markdown");
      expect(initial.revision).toBe(5);
      expect(initial.stable).toBe(true);
      const initialGeometry = initial.geometryFingerprint;
      const revision2Geometry = initial.revision2GeometryFingerprint;
      const revision3Geometry = initial.revision3GeometryFingerprint;
      const revision4Geometry = initial.revision4GeometryFingerprint;
      expect(new Set([initialGeometry, revision2Geometry, revision3Geometry, revision4Geometry]).size).toBe(4);
      const legacyGeometry = initial.legacyGeometryFingerprint;

      blockHeight = 24;
      expect(ed.layoutContext("live-markdown").geometryFingerprint).not.toBe(initialGeometry);
      expect(ed.layoutContext("live-markdown").revision2GeometryFingerprint).not.toBe(revision2Geometry);
      expect(ed.layoutContext("live-markdown").revision3GeometryFingerprint).not.toBe(revision3Geometry);
      expect(ed.layoutContext("live-markdown").revision4GeometryFingerprint).not.toBe(revision4Geometry);
      expect(ed.layoutContext("live-markdown").legacyGeometryFingerprint).toBe(legacyGeometry);

      blockHeight = 20;
      (v.contentDOM as HTMLElement).style.fontSize = "19px";
      const typographyGeometry = ed.layoutContext("live-markdown").geometryFingerprint;
      expect(typographyGeometry).not.toBe(initialGeometry);

      (v.contentDOM as HTMLElement).style.fontSize = "";
      Object.defineProperty(window, "devicePixelRatio", { configurable: true, value: 2 });
      expect(ed.layoutContext("live-markdown").geometryFingerprint).not.toBe(initialGeometry);

      Object.defineProperty(v.scrollDOM, "clientWidth", { configurable: true, value: 520 });
      expect(ed.layoutContext("live-markdown").geometryFingerprint).not.toBe(initialGeometry);
    } finally {
      if (originalDpr) Object.defineProperty(window, "devicePixelRatio", originalDpr);
      else delete (window as Window & { devicePixelRatio?: number }).devicePixelRatio;
      ed.destroy();
    }
  });

  it("waits for fonts and media, distinguishes load errors, and retains measured offscreen media identity", async () => {
    const ed = await editor(img(U1));
    const originalFonts = Object.getOwnPropertyDescriptor(document, "fonts");
    try {
      Object.defineProperty(document, "fonts", { configurable: true, value: { status: "loading" } });
      expect(ed.layoutContext("live-markdown").stable).toBe(false);

      Object.defineProperty(document, "fonts", { configurable: true, value: { status: "loaded" } });
      const wrapper = widgets()[0];
      const image = wrapper.querySelector<HTMLImageElement>("img")!;
      Object.defineProperty(image, "naturalWidth", { configurable: true, value: 640 });
      Object.defineProperty(image, "naturalHeight", { configurable: true, value: 480 });
      image.dispatchEvent(new Event("load"));
      await settleLayout();
      const loaded = ed.layoutContext("live-markdown");
      expect(loaded.stable).toBe(true);
      const loadedGeometry = loaded.geometryFingerprint;

      wrapper.remove();
      const offscreen = ed.layoutContext("live-markdown");
      expect(offscreen.stable).toBe(true);
      expect(offscreen.geometryFingerprint).toBe(loadedGeometry);

      parent.querySelector(".cm-content")!.append(wrapper);
      wrapper.classList.add("todo-notes-image--unavailable");
      const failed = ed.layoutContext("live-markdown");
      expect(failed.stable).toBe(true);
      expect(failed.geometryFingerprint).not.toBe(loadedGeometry);
    } finally {
      if (originalFonts) Object.defineProperty(document, "fonts", originalFonts);
      else delete (document as Document & { fonts?: unknown }).fonts;
      ed.destroy();
    }
  });

  it("preserves revision 3 geometry across image resource remapping while retaining revision 2 identity", async () => {
    const ed = await editor(img(U1));
    const measureImage = async () => {
      const image = widgets()[0].querySelector<HTMLImageElement>("img")!;
      Object.defineProperty(image, "naturalWidth", { configurable: true, value: 640 });
      Object.defineProperty(image, "naturalHeight", { configurable: true, value: 480 });
      image.dispatchEvent(new Event("load"));
      await settleLayout();
      const context = ed.layoutContext("live-markdown");
      expect(context.stable).toBe(true);
      return { geometry: context.geometryFingerprint, previous: context.revision2GeometryFingerprint, content: context.contentFingerprint };
    };
    const original = await measureImage();
    ed.setValue(img(U2));
    await flush();
    const remapped = await measureImage();
    expect(remapped.geometry).toBe(original.geometry);
    expect(remapped.previous).not.toBe(original.previous);
    expect(remapped.content).not.toBe(original.content);
    ed.destroy();
  });

  it("updates the measurement key when CodeMirror reuses an image widget", async () => {
    const ed = await editor(img(U1));
    const before = widgets()[0].dataset.layoutKey;
    const v = view();
    v.dispatch({ changes: { from: 0, insert: "prefix\n" } });
    await settleLayout();
    const wrapper = widgets()[0];
    expect(wrapper.dataset.layoutKey).not.toBe(before);
    expect(wrapper.dataset.layoutKey).toMatch(/^7:/);
    ed.destroy();
  });

  it("reports several edits in one frame as a single layout change", async () => {
    const { createNotesEditor } = await import("./todo-notes-editor.js");
    let layouts = 0;
    const ed = createNotesEditor({ parent, maxLength: 20000, onLayoutChange: () => (layouts += 1) });
    ed.setValue("text");
    await settleLayout();
    layouts = 0;
    const v = view();
    for (const insert of ["a", "b", "c", "d"]) v.dispatch({ changes: { from: 0, insert } });
    expect(ed.layoutContext("live-markdown").stable).toBe(false);
    await settleLayout();
    expect(layouts).toBe(1);
    expect(ed.layoutContext("live-markdown").stable).toBe(true);
    ed.destroy();
  });

  it("notifies geometry consumers outside the CodeMirror update phase and ignores superseded layouts", async () => {
    const { createNotesEditor } = await import("./todo-notes-editor.js");
    const readings: string[] = [];
    const errors: unknown[] = [];
    const ed = createNotesEditor({
      parent, maxLength: 20000,
      onLayoutChange: () => {
        try {
          const v = view();
          const context = ed.layoutContext("live-markdown");
          if (!context.stable) throw new Error("Notification published an unmeasured layout");
          v.lineBlockAt(0);
          const height = v.contentHeight;
          if (!Number.isFinite(height)) throw new Error("Invalid measured height");
          readings.push(ed.getValue());
          void context.geometryFingerprint;
        } catch (error) {
          errors.push(error);
        }
      },
    });
    try {
      ed.setValue("Old note");
      ed.configure({ interaction: "draw", presentation: "formatted", syntax: "stable" });
      ed.setValue("Current note");
      ed.configure({ interaction: "edit", presentation: "formatted", syntax: "stable" });
      await settleLayout();
      expect(errors).toEqual([]);
      expect(readings.length).toBeGreaterThan(0);
      expect(readings.every((value) => value === "Current note")).toBe(true);
      readings.length = 0;
      view().dispatch({ changes: { from: 0, insert: "Edited " } });
      await settleLayout();
      expect(errors).toEqual([]);
      expect(readings).toEqual(["Edited Current note"]);
      readings.length = 0;
      ed.setValue("Discarded");
    } finally {
      ed.destroy();
    }
    await settleLayout();
    expect(readings).toEqual([]);
    expect(errors).toEqual([]);
  });

  it("shows an image typed into a note without media and drops it again", async () => {
    const ed = await editor("plain");
    const v = view();
    v.dispatch({ changes: { from: 5, insert: `\n${img(U1)}` } });
    expect(widgets().map((w) => w.dataset.path)).toEqual([`/api/assets/${U1}`]);
    v.dispatch({ changes: { from: 5, to: v.state.doc.length } });
    expect(widgets()).toHaveLength(0);
    expect(ed.getValue()).toBe("plain");
    ed.destroy();
  });

  it("keeps CRLF line endings after an edit of a CRLF note", async () => {
    const ed = await editor(`one\r\n${img(U1)}\r\ntwo`);
    // Type at the end through a CodeMirror transaction (what keyboard input produces).
    const v = view();
    v.dispatch({ changes: { from: v.state.doc.length, insert: "\nthree" } });
    expect(ed.getValue()).toBe(`one\r\n${img(U1)}\r\ntwo\r\nthree`);
  });

  it("inserts an attachment link at the live selection as one undoable edit", async () => {
    const ed = await editor("Before selected after");
    const v = view();
    const { EditorSelection, undo } = (window as any).ScrumboyCodeMirror;
    v.dispatch({ selection: EditorSelection.range(7, 15) });
    const link = "[Requirements.pdf](/attachments/11111111-1111-4111-8111-111111111111)";
    expect(ed.insertText(link)).toBe(true);
    expect(ed.getValue()).toBe(`Before ${link} after`);
    undo(v);
    expect(ed.getValue()).toBe("Before selected after");
  });

  it("selects an image on click, deletes only its reference, and undo/redo restore it", async () => {
    const body = `before\n${img(U1)}\nafter`;
    const ed = await editor(body);
    widgets()[0].dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(widgets()[0].classList.contains("is-selected")).toBe(true);
    expect(announced.at(-1)).toContain("Image selected: shot");
    key("Backspace");
    expect(ed.getValue()).toBe("before\n\nafter");
    expect(widgets()).toHaveLength(0);
    expect(fake.released).toEqual([]); // the file is kept (grace period), the asset is never deleted here
    const { undo, redo } = (window as any).ScrumboyCodeMirror;
    const v = view();
    undo(v);
    expect(ed.getValue()).toBe(body);
    redo(v);
    expect(ed.getValue()).toBe("before\n\nafter");
  });

  it("resizes from the keyboard by rewriting only the width suffix", async () => {
    const body = `x ${img(U1)} y`;
    const ed = await editor(body);
    widgets()[0].dispatchEvent(new MouseEvent("click", { bubbles: true }));
    key("+");
    const sized = ed.getValue();
    expect(sized).toMatch(new RegExp(`^x !\\[shot\\|\\d+\\]\\(/api/assets/${U1}\\) y$`));
    expect(widgets()[0].classList.contains("todo-notes-image--sized")).toBe(true);
    expect(widgets()[0].classList.contains("is-selected")).toBe(true);
    key("0");
    expect(ed.getValue()).toBe(body);
    key("0");
    expect(ed.getValue()).toBe(body); // "0" never replaces a selected image
    key("Escape");
    expect(widgets()[0].classList.contains("is-selected")).toBe(false);
    expect(view().state.selection.main.head).toBe(2 + img(U1).length);
    // The caret is right after the image: Backspace removes it as one unit, never half of it.
    key("Backspace");
    expect(ed.getValue()).toBe("x  y");
  });

  it("puts uploaded images on their own lines", async () => {
    const ed = await editor("ab\ncd");
    const v = view();
    const { EditorSelection } = (window as any).ScrumboyCodeMirror;
    for (const [pos, want] of [
      [1, `a\n${img(U1)}\nb\ncd`],
      [2, `ab\n${img(U1)}\ncd`],
      [3, `ab\n${img(U1)}\ncd`],
      [5, `ab\ncd\n${img(U1)}\n`],
    ] as const) {
      ed.setValue("ab\ncd");
      const fresh = view();
      fresh.dispatch({ selection: EditorSelection.cursor(pos) });
      ed.uploadTarget.begin("u", { batch: "b", index: 0, length: 60 });
      ed.uploadTarget.finish("u", img(U1));
      expect(ed.getValue()).toBe(want);
    }
    expect(v).toBeTruthy();
  });

  it("inserts finished uploads in paste order as single undoable edits", async () => {
    const ed = await editor("Text");
    const v = view();
    const { EditorSelection, undo } = (window as any).ScrumboyCodeMirror;
    v.dispatch({ selection: EditorSelection.cursor(4) });
    const t = ed.uploadTarget;
    expect(t.begin("a", { batch: "b1", index: 0, length: 60 })).toBe(true);
    expect(t.begin("b", { batch: "b1", index: 1, length: 60 })).toBe(true);
    expect(t.begin("c", { batch: "b1", index: 2, length: 60 })).toBe(true);
    expect(parent.querySelectorAll(".todo-notes-image--uploading")).toHaveLength(3);
    expect(ed.getValue()).toBe("Text"); // reservations are never written into the note
    t.finish("c", img(U2, "c"));
    t.finish("a", img(U1, "a"));
    t.finish("b", null);
    expect(ed.getValue()).toBe(`Text\n${img(U1, "a")}\n${img(U2, "c")}\n`);
    expect(parent.querySelectorAll(".todo-notes-image--uploading")).toHaveLength(0);
    undo(v);
    expect(ed.getValue()).toBe(`Text\n${img(U2, "c")}\n`);
  });

  describe("uploads with selected text", () => {
    const cm = () => (window as any).ScrumboyCodeMirror;
    const reserve = (ed: Awaited<ReturnType<typeof editor>>, id: string, index = 0, batch = "b") =>
      expect(ed.uploadTarget.begin(id, { batch, index, length: 60 })).toBe(true);

    it("keeps the selection until the image arrives, then replaces it in one undo step", async () => {
      const ed = await editor("keep REPLACE keep");
      const v = view();
      v.dispatch({ selection: cm().EditorSelection.range(5, 12) });
      reserve(ed, "a");
      expect(ed.getValue()).toBe("keep REPLACE keep");
      expect(cm().undo(v)).toBe(false); // starting an upload adds no undo step
      ed.uploadTarget.finish("a", img(U1));
      expect(ed.getValue()).toBe(`keep \n${img(U1)}\n keep`);
      expect(v.state.selection.main.head).toBe(`keep \n${img(U1)}\n`.length);
      cm().undo(v);
      expect(ed.getValue()).toBe("keep REPLACE keep");
      expect(v.state.sliceDoc(v.state.selection.main.from, v.state.selection.main.to)).toBe("REPLACE");
      cm().redo(v);
      expect(ed.getValue()).toBe(`keep \n${img(U1)}\n keep`);
    });

    it("leaves the selected text and the undo history alone when the upload fails or is cancelled", async () => {
      const ed = await editor("keep REPLACE keep");
      const v = view();
      v.dispatch({ selection: cm().EditorSelection.range(5, 12) });
      reserve(ed, "a");
      reserve(ed, "b", 1);
      ed.uploadTarget.finish("a", null); // network failure
      ed.uploadTarget.finish("b", null); // cancelled (abort finishes with null too)
      expect(ed.getValue()).toBe("keep REPLACE keep");
      expect(parent.querySelectorAll(".todo-notes-image--uploading")).toHaveLength(0);
      expect(cm().undo(v)).toBe(false);
      // The selection is still the user's: a later upload replaces it as usual.
      reserve(ed, "c", 0, "b2");
      ed.uploadTarget.finish("c", img(U1));
      expect(ed.getValue()).toBe(`keep \n${img(U1)}\n keep`);
    });

    it("replaces the selection once per batch, keeping paste order when uploads finish out of order", async () => {
      const ed = await editor("A SEL B");
      const v = view();
      v.dispatch({ selection: cm().EditorSelection.range(2, 5) });
      reserve(ed, "a", 0);
      reserve(ed, "b", 1);
      reserve(ed, "c", 2);
      ed.uploadTarget.finish("b", img(U2, "b"));
      ed.uploadTarget.finish("a", img(U1, "a"));
      ed.uploadTarget.finish("c", null);
      expect(ed.getValue()).toBe(`A \n${img(U1, "a")}\n${img(U2, "b")}\n B`);
      cm().undo(v);
      expect(ed.getValue()).toBe(`A \n${img(U2, "b")}\n B`);
      cm().undo(v);
      expect(ed.getValue()).toBe("A SEL B");
    });

    it("keeps the user's edits made while uploading", async () => {
      // Text typed before the selection moves it; the image still replaces it.
      let ed = await editor("one SEL two");
      let v = view();
      v.dispatch({ selection: cm().EditorSelection.range(4, 7) });
      reserve(ed, "a");
      v.dispatch({ changes: { from: 0, insert: "zero " }, selection: cm().EditorSelection.cursor(5) });
      ed.uploadTarget.finish("a", img(U1));
      expect(ed.getValue()).toBe(`zero one \n${img(U1)}\n two`);
      ed.destroy();

      // Typing and the image are separate undo steps, and redo restores the image.
      cm().undo(v);
      expect(ed.getValue()).toBe("zero one SEL two");
      cm().redo(v);
      expect(ed.getValue()).toBe(`zero one \n${img(U1)}\n two`);
      ed.destroy();

      ed = await editor("one SEL two");
      v = view();
      v.dispatch({ selection: cm().EditorSelection.range(4, 7) });
      reserve(ed, "a");
      [..."<< "].forEach((ch, i) =>
        v.dispatch({ changes: { from: i, insert: ch }, selection: cm().EditorSelection.cursor(i + 1), userEvent: "input.type" }),
      );
      ed.uploadTarget.finish("a", img(U1));
      cm().undo(v);
      expect(ed.getValue()).toBe("<< one SEL two");
      cm().redo(v);
      expect(ed.getValue()).toBe(`<< one \n${img(U1)}\n two`);
      ed.destroy();

      // Text edited inside the selection wins: the image is added and nothing is removed.
      ed = await editor("one SEL two");
      v = view();
      v.dispatch({ selection: cm().EditorSelection.range(4, 7) });
      reserve(ed, "a");
      v.dispatch({ changes: { from: 5, to: 6, insert: "ELECTE" } });
      ed.uploadTarget.finish("a", img(U1));
      expect(ed.getValue()).toBe(`one \n${img(U1)}\nSELECTEL two`);
      ed.destroy();

      // Deleted selection: the image goes where it was.
      ed = await editor("one SEL two");
      v = view();
      v.dispatch({ selection: cm().EditorSelection.range(4, 7) });
      reserve(ed, "a");
      v.dispatch({ changes: { from: 4, to: 7 } });
      ed.uploadTarget.finish("a", img(U1));
      expect(ed.getValue()).toBe(`one \n${img(U1)}\n two`);
    });
  });

  describe("mixed line endings", () => {
    const head = img(U1, "first");
    const mid = img(U2, "middle");
    const U3 = "33333333-3333-4333-8333-333333333333";
    const tail = img(U3, "last");
    // CRLF, LF and lone CR, with images at the start, in the middle and at the end, plus code,
    // Mermaid and Unicode that must survive untouched.
    const body =
      `${head}\r\nIntro 😀\nline\rcr\r\n\r\n${mid}\n\n` + "```mermaid\r\ngraph TD;A-->B\n```\r\r\n" + `end ${tail}`;

    async function run(edit: (v: any) => void) {
      const ed = await editor(body);
      edit(view());
      return ed.getValue();
    }

    const select = (_v: unknown, index: number) => {
      const w = widgets()[index];
      w.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      expect(w.classList.contains("is-selected")).toBe(true);
    };

    it("removes an image at the start, middle or end without touching other bytes", async () => {
      for (const [index, ref] of [[0, head], [1, mid], [2, tail]] as const) {
        const value = await run((v) => {
          select(v, index);
          key("Delete");
        });
        expect(value).toBe(body.replace(ref, ""));
        resetAndClear();
      }
    });

    it("resizes an image by rewriting only its width", async () => {
      for (const [index, ref, alt] of [[0, head, "first"], [1, mid, "middle"], [2, tail, "last"]] as const) {
        const value = await run((v) => {
          select(v, index);
          key("+");
        });
        const width = value.match(new RegExp(`!\\[${alt}\\|(\\d+)\\]`))?.[1];
        expect(width).toBeTruthy();
        expect(value).toBe(body.replace(ref, ref.replace(`[${alt}]`, `[${alt}|${width}]`)));
        resetAndClear();
      }
    });

    it("restores original bytes when an edit is undone after other edits", async () => {
      const value = await run((v) => {
        // Delete a stretch spanning CRLF, LF and CR breaks, edit elsewhere, then undo the deletion.
        v.dispatch({ changes: { from: head.length, to: head.length + 20 } });
        v.dispatch({ changes: { from: v.state.doc.length, insert: "!" } });
        const { undo } = cm();
        undo(v);
        undo(v);
        v.dispatch({ changes: { from: v.state.doc.length, insert: "?" } });
      });
      expect(value).toBe(`${body}?`);
    });

    it("gives typed line breaks the form of the line break ending their line", async () => {
      const value = await run((v) => {
        const lf = v.state.doc.toString();
        const afterIntro = lf.indexOf("Intro 😀") + "Intro 😀".length; // followed by LF
        const afterCr = lf.indexOf("cr") + 2; // "cr" ends with CRLF
        v.dispatch({ changes: [{ from: afterIntro, insert: "\nnew" }, { from: afterCr, insert: "\nalso" }] });
      });
      expect(value).toBe(body.replace("Intro 😀\n", "Intro 😀\nnew\n").replace("line\rcr\r\n", "line\rcr\r\nalso\r\n"));
    });

    it("always produces the edited text, for random edits of random mixed notes", async () => {
      const { applyEditsPreservingLineBreaks } = await import("./todo-notes-editor.js");
      const { EditorState } = cm();
      let seed = 12345;
      const rand = (n: number) => {
        seed = (seed * 1103515245 + 12345) % 2147483648;
        return Math.floor(seed / 65536) % n;
      };
      const pieces = ["a", "é", "😀", " ", "\r\n", "\n", "\r", head];
      const randomText = (len: number) => Array.from({ length: len }, () => pieces[rand(pieces.length)]).join("");
      for (let round = 0; round < 2000; round += 1) {
        const original = randomText(rand(30));
        let state = EditorState.create({ doc: original.replace(/\r\n|\r|\n/g, "\n") });
        let changes = state.changes([]);
        for (let step = 0; step < 1 + rand(4); step += 1) {
          const len = state.doc.length;
          const from = rand(len + 1);
          const to = from + rand(len - from + 1);
          const tr = state.update({ changes: { from, to, insert: randomText(rand(4)).replace(/\r\n|\r/g, "\n") } });
          changes = changes.compose(tr.changes);
          state = tr.state;
        }
        const out = applyEditsPreservingLineBreaks(original, changes);
        expect(JSON.stringify([original, out.replace(/\r\n|\r|\n/g, "\n")])).toBe(JSON.stringify([original, state.doc.toString()]));
      }
    });

    it("keeps lone CRs that an edit moves next to an LF as separate line breaks", async () => {
      const { applyEditsPreservingLineBreaks } = await import("./todo-notes-editor.js");
      const { EditorState } = cm();
      // "a\r\rb\nc" with "b" deleted: CR CR LF would read as two line breaks instead of three.
      const state = EditorState.create({ doc: "a\n\nb\nc" });
      const tr = state.update({ changes: { from: 3, to: 4 } });
      expect(applyEditsPreservingLineBreaks("a\r\rb\nc", tr.changes)).toBe("a\n\n\nc");
    });

    const cm = () => (window as any).ScrumboyCodeMirror;
    function resetAndClear() {
      document.body.innerHTML = "";
      parent = document.createElement("div");
      document.body.append(parent);
    }
  });

  it("refuses uploads and typing beyond the notes limit", async () => {
    const ed = await editor("x".repeat(90), 100);
    expect(ed.uploadTarget.begin("a", { batch: "b", index: 0, length: 60 })).toBe(false);
    const v = view();
    v.dispatch({ changes: { from: 0, insert: "y".repeat(20) } });
    expect(ed.getValue()).toBe("x".repeat(90));
  });

  it("measures near-limit reservations with code points for emoji and combining selections", async () => {
    const prefix = "😀".repeat(8); // 8 code points, 16 UTF-16 units
    const ed = await editor(prefix, 10);
    const v = view();
    // Select the last two emoji (2 code points / 4 UTF-16 units).
    const from = v.state.doc.length - 4;
    const to = v.state.doc.length;
    v.dispatch({ selection: { anchor: from, head: to } });
    // Reservation of 3 code points would fit after replacing 2 (8-2+3=9 <= 10).
    expect(ed.uploadTarget.begin("ok", { batch: "b", index: 0, length: 3 })).toBe(true);
    // Oversized reservation must fail and must not leave a pending entry that finish() could honor.
    expect(ed.uploadTarget.begin("no", { batch: "b2", index: 0, length: 5 })).toBe(false);
    expect(ed.uploadTarget.finish("no", "![x](/api/assets/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee)")).toBe(true);
    expect(ed.getValue()).toBe(prefix);

    // finish() that would exceed after measuring the real replaced slice drops the reservation.
    expect(ed.uploadTarget.finish("ok", "![alt](/api/assets/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee)")).toBe(false);
    expect(ed.getValue()).toBe(prefix);
  });

  it("rejects standalone drawing inserts that would exceed the code-point ceiling", async () => {
    const ed = await editor("e\u0301".repeat(5), 6); // 10 code points already over? 5*2=10
    ed.destroy();
    const ed2 = await editor("e\u0301".repeat(2), 5); // 4 code points
    ed2.setDrawingHost({
      canEdit: () => true,
      slug: () => "board",
      get: () => undefined,
      isKnown: () => true,
      subscribe: () => () => {},
      adoptPasted: () => null,
      rememberCopied: () => {},
      notify: () => {},
    });
    expect(ed2.insertStandaloneDrawing("drw_abcdef", "x")).toBe(false);
    expect(ed2.getValue()).toBe("e\u0301".repeat(2));
  });

  it("is read-only when notes cannot be edited", async () => {
    const ed = await editor(`a ${img(U1)}`);
    ed.setReadOnly(true);
    widgets()[0].dispatchEvent(new MouseEvent("click", { bubbles: true }));
    key("Backspace");
    expect(ed.getValue()).toBe(`a ${img(U1)}`);
    expect(ed.uploadTarget.isReadOnly()).toBe(true);
  });

  describe("Live Markdown modes", () => {
    const liveBody = [
      "# Heading",
      "",
      "**bold** and _italic_ and ~~strike~~ and `code` and [link](https://example.test)",
      "",
      "- item",
      "- [x] task",
      "1. ordered",
      "> quote",
      "",
      "```ts",
      "const answer = 42",
      "```",
    ].join("\n");

    it("formats supported syntax from the Lezer tree without changing Markdown", async () => {
      const ed = await editor(liveBody);
      ed.configure({ interaction: "edit", presentation: "formatted", syntax: "contextual" });
      await flush();
      const content = parent.querySelector(".cm-content")!;
      expect(ed.getValue()).toBe(liveBody);
      expect(content.querySelector(".cm-live-heading-1")).not.toBeNull();
      expect(content.querySelector(".cm-live-strong")).not.toBeNull();
      expect(content.querySelector(".cm-live-emphasis")).not.toBeNull();
      expect(content.querySelector(".cm-live-strikethrough")).not.toBeNull();
      expect(content.querySelector(".cm-live-inline-code")).not.toBeNull();
      expect(content.querySelector(".cm-live-link")).not.toBeNull();
      expect(content.querySelector(".cm-live-task-marker")?.textContent).toBe("☑");
      expect(content.querySelectorAll(".cm-live-codeblock-line").length).toBeGreaterThanOrEqual(3);
      expect(content.textContent).not.toContain("https://example.test");
    });

    it("reveals syntax for every selected region in Live and hides it again outside", async () => {
      const body = "**first** and **second** and \\*escaped\\*";
      const ed = await editor(body);
      const v = view();
      const { EditorSelection } = (window as any).ScrumboyCodeMirror;
      ed.configure({ interaction: "edit", presentation: "formatted", syntax: "contextual" });
      v.dispatch({ selection: EditorSelection.create([
        EditorSelection.cursor(body.indexOf("first") + 2),
        EditorSelection.cursor(body.indexOf("second") + 2),
      ]) });
      await flush();
      expect(parent.querySelector(".cm-content")?.textContent).toContain("**first**");
      expect(parent.querySelector(".cm-content")?.textContent).toContain("**second**");
      expect(parent.querySelector(".cm-content")?.textContent).toContain("and *escaped*");

      v.dispatch({ selection: EditorSelection.cursor(body.indexOf("escaped")) });
      await flush();
      expect(parent.querySelector(".cm-content")?.textContent).not.toContain("**first**");
      expect(parent.querySelector(".cm-content")?.textContent).toContain("\\*escaped*");
      expect(ed.getValue()).toBe(body);
    });

	it("keeps annotated Live syntax hidden while the selection moves", async () => {
	  const body = "# Heading\n\n**bold** and _italic_";
	  const ed = await editor(body);
	  const v = view();
	  const { EditorSelection } = (window as any).ScrumboyCodeMirror;
	  ed.configure({ interaction: "edit", presentation: "formatted", syntax: "stable" });
	  v.dispatch({ selection: EditorSelection.cursor(body.indexOf("bold") + 2) });
	  await flush();
	  expect(parent.querySelector(".cm-content")?.textContent).not.toContain("**bold**");
	  expect(ed.dom.dataset.stableSyntax).toBe("true");
	  v.dispatch({ selection: EditorSelection.cursor(body.indexOf("italic") + 2) });
	  await flush();
	  expect(parent.querySelector(".cm-content")?.textContent).not.toContain("_italic_");
	  expect(ed.getValue()).toBe(body);
	});

    it("keeps one editor and text history across every mode while Draw rejects ordinary input", async () => {
      const ed = await editor("start");
      const dom = ed.dom;
      const v = view();
      v.dispatch({ changes: { from: 5, insert: " edited" }, userEvent: "input.type" });
      ed.configure({ interaction: "edit", presentation: "formatted", syntax: "contextual" });
      ed.configure({ interaction: "draw", presentation: "formatted", syntax: "stable" });
      expect(ed.dom).toBe(dom);
      expect(v.state.readOnly).toBe(true);
      expect(v.contentDOM.getAttribute("contenteditable")).toBe("false");
      v.contentDOM.dispatchEvent(new KeyboardEvent("keydown", { key: "x", bubbles: true, cancelable: true }));
      expect(ed.getValue()).toBe("start edited");
      ed.configure({ interaction: "edit", presentation: "source", syntax: "contextual" });
      expect(v.state.readOnly).toBe(false);
      expect((window as any).ScrumboyCodeMirror.undo(v)).toBe(true);
      expect(ed.getValue()).toBe("start");
    });

    it("uses a stable source layout in Draw so version 1 ink remains reopen-compatible", async () => {
      const body = "**bold**";
      const ed = await editor(body);
      const v = view();
      const { EditorSelection } = (window as any).ScrumboyCodeMirror;
      v.dispatch({ selection: EditorSelection.cursor(3) });
      ed.configure({ interaction: "edit", presentation: "formatted", syntax: "contextual" });
      await flush();
      expect(parent.querySelector(".cm-content")?.textContent).toContain("**bold**");
      ed.configure({ interaction: "draw", presentation: "source", syntax: "stable" });
      await flush();
      expect(parent.querySelector(".cm-content")?.textContent).toContain("**bold**");
      expect(parent.querySelector(".cm-live-strong")).toBeNull();
      expect(ed.getValue()).toBe(body);
    });

    it("preserves atomic image behavior without overlapping Live decorations", async () => {
      const body = `**before** ${img(U1)} _after_`;
      const ed = await editor(body);
      ed.configure({ interaction: "edit", presentation: "formatted", syntax: "contextual" });
      await flush();
      expect(widgets()).toHaveLength(1);
      expect(parent.querySelector(".cm-live-strong")).not.toBeNull();
      expect(parent.querySelector(".cm-live-emphasis")).not.toBeNull();
      widgets()[0].dispatchEvent(new MouseEvent("click", { bubbles: true }));
      key("Delete");
      expect(ed.getValue()).toBe("**before**  _after_");
      expect((window as any).ScrumboyCodeMirror.undo(view())).toBe(true);
      expect(ed.getValue()).toBe(body);
    });

    it("can keep Draw read-only on the legacy source layout", async () => {
      const ed = await editor("# Legacy\n\n**ink anchor**");
      ed.configure({ interaction: "draw", presentation: "source", syntax: "stable" });
      await flush();
      expect(view().state.readOnly).toBe(true);
      expect(parent.querySelector(".cm-live-heading")).toBeNull();
      expect(parent.querySelector(".cm-content")?.textContent).toContain("# Legacy");
    });

    it("keeps source-layout Draw read-only across insertion, paste, drop, IME, history, and late uploads", async () => {
      const ed = await editor("source");
      const v = view();
      const reservation = { batch: "batch", index: 0, length: 64 };
      expect(ed.uploadTarget.begin("late", reservation)).toBe(true);
      ed.configure({ interaction: "draw", presentation: "source", syntax: "stable" });
      expect(v.state.readOnly).toBe(true);
      expect(v.contentDOM.getAttribute("contenteditable")).toBe("false");
      expect(ed.insertText("blocked")).toBe(false);
      expect(ed.insertStandaloneDrawing("drw_abcdef", "blocked")).toBe(false);
      v.contentDOM.dispatchEvent(new Event("paste", { bubbles: true, cancelable: true }));
      v.contentDOM.dispatchEvent(new Event("drop", { bubbles: true, cancelable: true }));
      v.contentDOM.dispatchEvent(new CompositionEvent("compositionstart", { data: "文", bubbles: true }));
      v.contentDOM.dispatchEvent(new InputEvent("beforeinput", { data: "文", inputType: "insertCompositionText", bubbles: true, cancelable: true }));
      v.contentDOM.dispatchEvent(new CompositionEvent("compositionend", { data: "文", bubbles: true }));
      v.contentDOM.dispatchEvent(new KeyboardEvent("keydown", { key: "z", ctrlKey: true, bubbles: true, cancelable: true }));
      v.contentDOM.dispatchEvent(new KeyboardEvent("keydown", { key: "y", ctrlKey: true, bubbles: true, cancelable: true }));
      expect(ed.uploadTarget.finish("late", "![late](/api/assets/00000000-0000-4000-8000-000000000000)")).toBe(true);
      expect(ed.getValue()).toBe("source");
	  expect(ed.hasPendingUploads()).toBe(true);
      expect(ed.dom.dataset.notesInteraction).toBe("draw");
      expect(ed.dom.dataset.notesPresentation).toBe("source");
	  ed.configure({ interaction: "edit", presentation: "source", syntax: "contextual" });
	  expect(ed.getValue()).toContain("![late](/api/assets/00000000-0000-4000-8000-000000000000)");
	  expect(ed.hasPendingUploads()).toBe(false);
    });
  });

  it("acquires each image once and releases everything on clear", async () => {
    const ed = await editor(`${img(U1)}\n\n${img(U1, "again")}\n\n${img(U2)}`);
    expect(fake.acquired.sort()).toEqual([`/api/assets/${U1}`, `/api/assets/${U2}`]);
    ed.clear();
    expect(fake.released.sort()).toEqual([`/api/assets/${U1}`, `/api/assets/${U2}`]);
    expect(ed.getValue()).toBe("");
  });

  it("shows a selectable fallback for an image that cannot be loaded", async () => {
    fake.fail.add(`/api/assets/${U1}`);
    const ed = await editor(img(U1, "broken"));
    await flush();
    const w = widgets()[0];
    expect(w.classList.contains("todo-notes-image--unavailable")).toBe(true);
    expect(w.textContent).toContain("broken");
    w.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    key("Delete");
    expect(ed.getValue()).toBe("");
  });
});
