// @vitest-environment happy-dom
import MarkdownIt from "markdown-it";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { findNoteImageRefs, formatImageAlt, formatMediaMarkdown, parseImageAlt } from "../note-images.js";
import { DrawingBudgetError, DrawingSession } from "./drawing-session.js";
import type { DrawingDocument } from "./drawing-types.js";
import { captureNotesInkResponsiveGeometry, projectNotesInkResponsiveGeometry, canPreserveNotesInkAppend, notesInkContentFingerprint, type NotesInkAppendSnapshot, type NotesInkDocumentV2 } from "./notes-ink-document.js";
import { inspectNotesInk } from "./drawing-validate.js";
import { renderMarkdownPreviewInto } from "../markdown-preview.js";
import { installAppRuntime, resetAppRuntimeForTests, type AppRuntime } from "../platform/runtime.js";

const U = "11111111-1111-4111-8111-111111111111";
const A = "drw_aaaaaaaa";
const md = new MarkdownIt("default", { html: false, breaks: true, linkify: false });

const doc = (strokes = 1, pad = 0): DrawingDocument => ({
  version: 1,
  width: 400,
  height: 300,
  strokes: Array.from({ length: strokes }, (_, i) => ({
    id: `s${i}`, tool: "pen" as const, color: "#112233", size: 4, opacity: 1, createdAt: 1,
    points: Array.from({ length: 2 + pad }, () => [10, 10, 0.5] as [number, number, number]),
  })),
});

const inkV2 = (body = "# notes"): NotesInkDocumentV2 => ({
  version: 2,
  layout: {
    kind: "live-markdown",
    revision: 1,
    contentFingerprint: notesInkContentFingerprint(body),
    reference: { width: 400, height: 300, lineCount: 1, geometryFingerprint: "fnv1a64:0123456789abcdef" },
  },
  strokes: doc().strokes,
});

describe("notes ink append proof", () => {
  const previous: NotesInkAppendSnapshot = {
    body: "First line\nSecond line",
    styleKey: "same",
    blocks: [{ top: 0, height: 20 }, { top: 20, height: 20 }],
  };
  const current: NotesInkAppendSnapshot = {
    ...previous,
    body: previous.body + "\nMore text",
    blocks: [...previous.blocks, { top: 40, height: 20 }],
  };
  const strokes = doc().strokes;

  it("allows only measured append operations below all strokes", () => {
    expect(canPreserveNotesInkAppend(previous, current, strokes)).toBe(true);
    expect(canPreserveNotesInkAppend(previous, { ...current, body: previous.body + " same line" }, strokes)).toBe(false);
    expect(canPreserveNotesInkAppend(previous, { ...current, body: "Changed\nSecond line\nMore text" }, strokes)).toBe(false);
    expect(canPreserveNotesInkAppend(previous, { ...current, body: previous.body + "\n---" }, strokes)).toBe(false);
    expect(canPreserveNotesInkAppend(previous, { ...current, styleKey: "changed" }, strokes)).toBe(false);
    expect(canPreserveNotesInkAppend(previous, { ...current, blocks: [{ top: 0, height: 21 }, ...current.blocks.slice(1)] }, strokes)).toBe(false);
    expect(canPreserveNotesInkAppend(previous, { ...current, blocks: [...previous.blocks, { top: 39, height: 20 }] }, strokes)).toBe(false);
    expect(canPreserveNotesInkAppend(previous, current, [{ ...strokes[0], points: [[10, 39, 0.5]] }])).toBe(false);
  });
});

describe("image alt metadata grammar", () => {
  it.each([
    ["shot|draw:drw_aaaaaaaa|480", { alt: "shot", width: 480, drawingId: A }],
    ["shot|draw:drw_aaaaaaaa", { alt: "shot", width: null, drawingId: A }],
    ["shot|480", { alt: "shot", width: 480, drawingId: null }],
    ["a|b|draw:drw_aaaaaaaa|1600", { alt: "a|b", width: 1600, drawingId: A }],
    ["shot|draw:bad", { alt: "shot|draw:bad", width: null, drawingId: null }],
    ["shot|draw:drw_aaaaaaaa|20", { alt: "shot|draw:drw_aaaaaaaa|20", width: null, drawingId: null }],
    ["shot|480|draw:drw_aaaaaaaa", { alt: "shot|480", width: null, drawingId: A }],
  ])("parses %s", (alt, want) => {
    expect(parseImageAlt(alt)).toEqual(want);
  });

  it("keeps the width terminal so legacy width parsing still matches", () => {
    const alt = formatImageAlt("shot", 480, A);
    expect(alt).toBe("shot|draw:drw_aaaaaaaa|480");
    expect(/\|([1-9][0-9]{1,3})$/.exec(alt)?.[1]).toBe("480");
    expect(parseImageAlt(alt)).toEqual({ alt: "shot", width: 480, drawingId: A });
  });

  it("finds annotated and standalone references and rejects mismatched standalone tags", () => {
    const text = `![a|draw:${A}|300](/api/assets/${U})\n\n![s|draw:${A}](/api/board/b/drawings/${A})\n\n![bad|draw:drw_zzzzzzzz](/api/board/b/drawings/${A})`;
    const refs = findNoteImageRefs(text, md.parse(text, {}) as any);
    expect(refs.map((r) => [r.kind, r.drawingId, r.width])).toEqual([["asset", A, 300], ["drawing", A, null]]);
    expect(formatMediaMarkdown(refs[1], "drw_bbbbbbbb", "new")).toBe("![s|draw:drw_bbbbbbbb](/api/board/new/drawings/drw_bbbbbbbb)");
  });
});

describe("dialog drawing session", () => {
  it("submits only changed drawings that the body still references", async () => {
    const s = new DrawingSession();
    await s.hydrate("/x", async () => ({ drawings: { [A]: doc(1), drw_cccccccc: { version: 9 } } }));
    expect(s.has(A)).toBe(true);
    expect(s.has("drw_cccccccc")).toBe(true);
    expect(s.get("drw_cccccccc")).toBeUndefined();
    expect(s.savePayload([A])).toBeNull();
    s.setDraft(A, doc(2));
    s.setDraft("drw_dddddddd", doc(1));
    const payload = s.savePayload([A]);
    expect(Object.keys(payload ?? {})).toEqual([A]);
    expect(s.revision).toBe(2);
    s.clear();
    expect(s.has(A)).toBe(false);
    expect(s.revision).toBe(0);
  });

  it("records hydration failure so saves can refuse to strip annotations", async () => {
    const s = new DrawingSession();
    await s.hydrate("/x", async () => {
      throw new Error("offline");
    });
    expect(s.hydrationFailed).toBe(true);
  });

  it("hydrates dedicated Notes Ink v2 and rejects unknown versions without treating them as empty", async () => {
    const supported = new DrawingSession();
    await supported.hydrate("/x", async () => ({ drawings: {}, notesInk: inkV2() }));
    expect(supported.hydrationFailed).toBe(false);
    expect(supported.notesInk).toEqual(inkV2());
    expect(supported.notesInk).not.toBe(supported.notesInk);
    expect(supported.notesInkIdentity).toBeNull();

    const future = new DrawingSession();
    await future.hydrate("/x", async () => ({ drawings: {}, notesInk: { version: 99, future: true } }));
    expect(future.hydrationFailed).toBe(true);
    expect(future.unsupportedNotesInkVersion).toBe(99);
    expect(future.notesInk).toBeNull();
  });

  it("retains only the identity paired with the hydrated document", async () => {
    const session = new DrawingSession();
    const identity = "sha256:" + "b".repeat(64);
    await session.hydrate("/x", async () => ({ notesInk: inkV2(), notesInkIdentity: identity }));
    expect(session.notesInkIdentity).toBe(identity);
    await session.hydrate("/x", async () => ({ notesInk: inkV2(), notesInkIdentity: "invalid" }));
    expect(session.notesInkIdentity).toBeNull();
    await session.hydrate("/x", async () => ({ notesInk: inkV2(), notesInkIdentity: identity }));
    session.clear();
    expect(session.notesInkIdentity).toBeNull();
  });

  it("strictly validates v2 layout metadata without changing shared drawing validation", () => {
    expect(inspectNotesInk(inkV2()).status).toBe("supported");
    expect(inspectNotesInk({ ...inkV2(), extra: true }).status).toBe("unsupported");
    expect(inspectNotesInk({ ...inkV2(), layout: { ...inkV2().layout, revision: 2 } }).status).toBe("supported");
    expect(inspectNotesInk({ ...inkV2(), layout: { ...inkV2().layout, revision: 3 } }).status).toBe("supported");
    expect(inspectNotesInk({ ...inkV2(), layout: { ...inkV2().layout, revision: 4 } }).status).toBe("supported");
    expect(inspectNotesInk({ ...inkV2(), layout: { ...inkV2().layout, revision: 5 } }).status).toBe("supported");
    for (const revision of [0, 6, 3.5, "3", null]) {
      expect(inspectNotesInk({ ...inkV2(), layout: { ...inkV2().layout, revision } }).status).toBe("unsupported");
    }
    expect(inspectNotesInk({ ...inkV2(), layout: { ...inkV2().layout, reference: { ...inkV2().layout.reference, width: 0 } } }).status).toBe("unsupported");
  });

  it("round-trips responsive geometry, projects only unchanged measured lines, and isolates the proof", async () => {
    const base = inkV2("Text");
    base.layout.revision = 5;
    base.strokes[0].points = [[12, 20, 0.5], [40, 20, 0.7]];
    const snapshot = { body: "Text", styleKey: "wide", blocks: [{ top: 0, height: 30 }],
      characters: [{ from: 0, top: 2, bottom: 26, carets: [10, 20, 30, 40, 50] }] };
    const proof = captureNotesInkResponsiveGeometry(snapshot, base.layout, base.strokes)!;
    expect(proof).not.toBeNull();
    const valid = { ...base, layout: { ...base.layout, responsive: proof } };
    expect(inspectNotesInk(valid)).toEqual({ status: "supported", document: valid });
    const session = new DrawingSession();
    await session.hydrate("/x", async () => ({ notesInk: valid }));
    const copy = session.notesInk as NotesInkDocumentV2;
    (copy.layout.responsive!.lines[0].carets as number[])[0] = 999;
    expect(session.notesInk).toEqual(valid);
    const current = { ...snapshot, styleKey: "narrow", blocks: [{ top: 40, height: 30 }],
      characters: [{ from: 0, top: 42, bottom: 66, carets: [20, 30, 40, 50, 60] }] };
    const reference = { ...base.layout.reference, width: 200 };
    expect(projectNotesInkResponsiveGeometry(valid.layout, current, base.strokes, reference)?.[0].points)
      .toEqual([[22, 60, 0.5], [50, 60, 0.7]]);
    expect(projectNotesInkResponsiveGeometry(valid.layout, { ...current, body: "Other" }, base.strokes, reference)).toBeNull();
    expect(projectNotesInkResponsiveGeometry(valid.layout, { ...current, characters: [] }, base.strokes, reference)).toBeNull();
    for (const body of ["Text\n| A | B |\n| - | - |\n| C | D |", "Text\n```mermaid\ngraph TD\nA-->B\n```", "Text\n![image](/api/example)", "Text\n**Bold**"]) {
      const rich = { ...snapshot, body };
      const layout = { ...valid.layout, contentFingerprint: notesInkContentFingerprint(body) };
      expect(captureNotesInkResponsiveGeometry(rich, layout, base.strokes)).toBeNull();
      expect(projectNotesInkResponsiveGeometry(layout, rich, base.strokes, reference)).toBeNull();
    }
    for (const responsive of [null, { ...proof, version: 2 }, { ...proof, extra: true },
      { ...proof, lines: [] }, { ...proof, lines: [{ ...proof.lines[0], carets: [10, null] }] },
      { ...proof, lines: [{ ...proof.lines[0], carets: [10, 10] }] },
      { ...proof, lines: [{ ...proof.lines[0], from: 512 }] }]) {
      expect(inspectNotesInk({ ...valid, layout: { ...valid.layout, responsive } }).status).toBe("unsupported");
    }
    expect(inspectNotesInk({ ...valid, layout: { ...valid.layout, revision: 4 } }).status).toBe("unsupported");
  });

  it("keeps TypeScript v2 stroke validation strict and aligned with the server", () => {
    const base = inkV2();
    const stroke = base.strokes[0];
    const withStroke = (candidate: unknown) => ({ ...base, strokes: [candidate] });
    expect(inspectNotesInk(withStroke({ ...stroke, opacity: undefined })).status).toBe("unsupported");
    expect(inspectNotesInk(withStroke({ ...stroke, createdAt: undefined })).status).toBe("unsupported");
    expect(inspectNotesInk(withStroke({ ...stroke, createdAt: -1 })).status).toBe("unsupported");
    expect(inspectNotesInk(withStroke({ ...stroke, createdAt: 1.5 })).status).toBe("unsupported");
    expect(inspectNotesInk(withStroke({ ...stroke, by: 1.5 })).status).toBe("unsupported");
    expect(inspectNotesInk(withStroke({ ...stroke, deleted: false })).status).toBe("unsupported");
    expect(inspectNotesInk(withStroke({ ...stroke, future: true })).status).toBe("unsupported");
    expect(inspectNotesInk({ ...base, strokes: null }).status).toBe("unsupported");

    const oversized = {
      ...base,
      layout: { ...base.layout, reference: { ...base.layout.reference, width: 200000, height: 200000 } },
      strokes: Array.from({ length: 120 }, (_, index) => ({
        ...stroke,
        id: `large_${index}`,
        points: Array.from({ length: 512 }, () => [12345.678, 12345.678, 0.555]),
      })),
    };
    expect(new TextEncoder().encode(JSON.stringify(oversized)).length).toBeGreaterThan(512 * 1024);
    expect(inspectNotesInk(oversized).status).toBe("unsupported");
  });

  it("enforces the per-save submitted byte budget", () => {
    const s = new DrawingSession();
    const ids: string[] = [];
    for (let i = 0; i < 4; i += 1) {
      const id = `drw_big0000${i}`;
      ids.push(id);
      s.setDraft(id, doc(50, 500));
    }
    expect(() => s.savePayload(ids)).toThrow(DrawingBudgetError);
  });
});

describe("markdown preview drawings", () => {
  beforeAll(async () => {
    (window as any).markdownit = (preset?: string, options?: Record<string, unknown>) => new MarkdownIt(preset, options);
    (window as any).DOMPurify = { sanitize: (html: string) => html };
  });

  afterEach(() => resetAppRuntimeForTests());

  function runtime() {
    installAppRuntime({
      kind: "browser",
      transport: () => ({
        request: vi.fn(),
        openEventStream: vi.fn(),
        logout: vi.fn(),
        acquireResource: vi.fn(async (path: string) => ({ url: `blob:${path}`, release: () => undefined })),
      }),
    } as unknown as AppRuntime);
  }

  it("overlays annotated images and renders standalone drawings from the resolver", async () => {
    runtime();
    const container = document.createElement("div");
    document.body.append(container);
    const resolve = vi.fn(async () => doc(3));
    await renderMarkdownPreviewInto(container, `![a|draw:${A}|300](/api/assets/${U})\n\n![s|draw:${A}](/api/board/b/drawings/${A})`, { inlineImagesEnabled: true, resolveDrawing: resolve });
    const standalone = container.querySelector<HTMLElement>(".todo-notes-drawing")!;
    expect(standalone.querySelectorAll("path.drawing-stroke")).toHaveLength(3);
    const annotated = container.querySelector<HTMLElement>(".todo-notes-image[data-drawing-id]:not(.todo-notes-drawing)")!;
    expect(annotated.querySelector("svg.todo-notes-image__annotation-layer path")).not.toBeNull();
    expect(annotated.querySelector("img")?.style.width).toBe("300px");
  });

  it("degrades to plain images and inert text without a resolver", async () => {
    runtime();
    const container = document.createElement("div");
    document.body.append(container);
    await renderMarkdownPreviewInto(container, `![a|draw:${A}|300](/api/assets/${U})\n\n![s|draw:${A}](/api/board/b/drawings/${A})`, { inlineImagesEnabled: true });
    expect(container.querySelector("svg")).toBeNull();
    expect(container.querySelector("img")?.alt).toBe("a");
    expect(container.textContent).toContain(`/api/board/b/drawings/${A}`);
  });
});
