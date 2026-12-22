// @vitest-environment jsdom
import createDOMPurify from "dompurify";
import MarkdownIt from "markdown-it";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createLiveMarkdownController, liveRenderingChangedSince, measureMermaidGeometryPart, type NotesEditorConfiguration } from "./todo-live-markdown.js";

const CONTEXTUAL: NotesEditorConfiguration = { interaction: "edit", presentation: "formatted", syntax: "contextual" };
const STABLE: NotesEditorConfiguration = { interaction: "draw", presentation: "formatted", syntax: "stable" };
const SOURCE: NotesEditorConfiguration = { interaction: "edit", presentation: "source", syntax: "contextual" };
const IMAGE = "![i](/u)";
const PIECES = [
  "# Heading\n", "\n", "\n\n", "**bold**", " _it **x** al_ ", "~~s~~", "`code`", "[l](https://x)", "- [x] task\n",
  "- a\n  - b\n", "1. one\n", "> quote\n", "> - q\n", "```js\nx\n```\n", "```\n", "---\n", "plain text ", "x", " ", "*",
  "`", "#", "   # indented\n", "    code\n", `${IMAGE}\n`, "Setext\n===\n", "|a|b|\n|-|-|\n", "😀",
  "Sub\n---\n", "\n***\n", "| x | y |\n", "|:-|-:|\n", "\n| h | i |\n| - | - |\n| 1 | 2 |\n\n", "\\*", "<https://x.y>", "<javascript:x>", "[u](javascript:alert(1))", "  - deep\n", "\n    - code\n",
];

let CM: any;

beforeAll(async () => {
  (window as any).markdownit = (preset?: string, options?: Record<string, unknown>) => new MarkdownIt(preset as any, options);
  (window as any).DOMPurify = createDOMPurify(window as any);
  await import("../../scripts/codemirror-vendor-entry.mjs");
  CM = (window as any).ScrumboyCodeMirror;
});

const imageRanges = (state: any) => {
  const text = state.doc.toString();
  const ranges: { from: number; to: number }[] = [];
  for (let from = text.indexOf(IMAGE); from >= 0; from = text.indexOf(IMAGE, from + 1)) {
    if (!text.slice(0, from).includes("```")) ranges.push({ from, to: from + IMAGE.length });
  }
  return ranges;
};

function surface(doc: string, configuration: NotesEditorConfiguration, selection?: any, mermaidEnabled = false) {
  const controller = createLiveMarkdownController(CM, imageRanges, { mermaidEnabled });
  const created = CM.EditorState.create({
    doc,
    selection,
    extensions: [CM.history(), CM.EditorState.allowMultipleSelections.of(true), controller.extension],
  });
  return { controller, state: created.update({ effects: controller.configure(null as any, configuration) }).state };
}

function decorations(state: any): string[] {
  const found: string[] = [];
  for (const set of state.facet(CM.EditorView.decorations)) {
    for (const cursor = set.iter(); cursor.value; cursor.next()) {
      found.push(`${cursor.from}-${cursor.to}:${cursor.value.spec.class ?? ""}:${cursor.value.spec.widget?.text ?? ""}`);
    }
  }
  return found;
}

const parsedLength = (state: any) => CM.syntaxTree(state).length;

const rebuilt = (state: any, configuration: NotesEditorConfiguration) => {
  const fresh = surface(state.doc.toString(), configuration, state.selection).state;
  expect(parsedLength(fresh)).toBe(fresh.doc.length);
  return decorations(fresh);
};

const holdClock = () => vi.spyOn(Date, "now").mockReturnValue(Date.now());

const starveParser = () => {
  let clock = Date.now();
  return vi.spyOn(Date, "now").mockImplementation(() => (clock += 7));
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe("live Markdown rendering revisions", () => {
  it.each([
    "Title\n=====", "Title\n-----", "a\n\n***", "    indented", "| a | b |\n| - | - |", "<https://x.y>", "\\*", "- a\n  - b",
    "> - a\n>   - b", "1. a\n   - b", "Intro\n| a | b |\n| - | - |",
  ])("report revision 4 rendering for %j", (text) => {
    expect(liveRenderingChangedSince(CM, 3, text)).toBe(true);
    expect(liveRenderingChangedSince(CM, 1, text)).toBe(true);
    expect(liveRenderingChangedSince(CM, 4, text)).toBe(false);
  });

  it.each([
    "", "plain prose", "# Heading", "**b** _i_ ~~s~~ `c`", "[l](https://x)", "- a\n- b", "1. a\n2. b", "- [x] task", "> quote",
    "```\ncode\n```", "a | b without delimiter", "![i](/api/x)", "&amp;", "1. a\n   1. b",
    "> | a | b |\n> | - | - |", "- | a |\n  | - |",
  ])("report unchanged rendering for %j", (text) => {
    expect(liveRenderingChangedSince(CM, 3, text)).toBe(false);
  });
});

describe("live Mermaid decorations", () => {
  const fence = "```mermaid\ngraph TD\nA-->B\n```";
  const widgets = (state: any) => decorations(state).filter((value) => value.includes("::```mermaid"));

  it("ignores screen coordinates of unrendered SVG parts without accepting visibility or geometry changes", () => {
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    path.setAttribute("d", "M 0 0 L 40 0");
    const rects = vi.spyOn(path, "getClientRects").mockReturnValue({ length: 0 } as DOMRectList);
    const bounds = vi.spyOn(path, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 0, 0));
    const hidden = measureMermaidGeometryPart(path, { left: 40, top: 100 });
    expect(hidden).toEqual(["path", null, null, 0, 0, "", "M 0 0 L 40 0"]);
    expect(measureMermaidGeometryPart(path, { left: 80, top: 200 })).toEqual(hidden);
    expect(bounds).not.toHaveBeenCalled();
    rects.mockReturnValue({ length: 1 } as DOMRectList);
    bounds.mockReturnValue(new DOMRect(42, 110, 40, 0));
    const visible = measureMermaidGeometryPart(path, { left: 40, top: 100 });
    expect(visible).toEqual(["path", 2, 10, 40, 0, "", "M 0 0 L 40 0"]);
    expect(visible).not.toEqual(hidden);
    bounds.mockReturnValue(new DOMRect(82, 210, 40, 0));
    expect(measureMermaidGeometryPart(path, { left: 80, top: 200 })).toEqual(visible);
    bounds.mockReturnValue(new DOMRect(82, 211, 40, 0));
    expect(measureMermaidGeometryPart(path, { left: 80, top: 200 })).not.toEqual(visible);
    path.setAttribute("d", "M 0 0 L 41 0");
    bounds.mockReturnValue(new DOMRect(82, 210, 40, 0));
    expect(measureMermaidGeometryPart(path, { left: 80, top: 200 })).not.toEqual(visible);
  });

  it("renders only eligible fences, preserving source and the whole-note budget", () => {
    holdClock();
    const doc = [fence, fence, fence, fence, fence, "```js\nconst x = 1;\n```"].join("\n\n");
    const { state } = surface(doc, STABLE, { anchor: doc.length }, true);
    expect(widgets(state)).toHaveLength(4);
    expect(state.doc.toString()).toBe(doc);
    expect(widgets(surface(doc, STABLE, { anchor: doc.length }, false).state)).toEqual([]);
    expect(widgets(surface(doc, SOURCE, { anchor: doc.length }, true).state)).toEqual([]);
    expect(liveRenderingChangedSince(CM, 4, doc, true)).toBe(true);
    expect(liveRenderingChangedSince(CM, 4, doc, false)).toBe(false);
    expect(liveRenderingChangedSince(CM, 5, doc, true)).toBe(false);
  });

  it("reveals the selected fence and promotes a later diagram when the budget changes", () => {
    holdClock();
    const doc = Array.from({ length: 5 }, () => fence).join("\n\n") + "\n\nAfter";
    let { state } = surface(doc, CONTEXTUAL, { anchor: doc.length }, true);
    expect(widgets(state)).toHaveLength(4);
    state = state.update({ selection: { anchor: 15 } }).state;
    expect(widgets(state)).toHaveLength(3);
    state = state.update({ changes: { from: 0, to: fence.length + 2 }, selection: { anchor: doc.length - fence.length - 2 } }).state;
    expect(widgets(state)).toHaveLength(4);
  });

  it("keeps old ink rendering checks conservative and leaves unsupported fences as code", () => {
    holdClock();
    const unsafe = "```mermaid\n---\nconfig:\n  securityLevel: loose\n---\ngraph TD\nA-->B\n```";
    expect(widgets(surface(unsafe, STABLE, { anchor: 0 }, true).state)).toEqual([]);
    expect(widgets(surface(fence.slice(0, -3), STABLE, { anchor: 0 }, true).state)).toEqual([]);
    expect(liveRenderingChangedSince(CM, 4, "The word mermaid", true)).toBe(false);
  });
});

describe("live Markdown decorations", () => {
  it("match a complete rebuild after every edit, undo, and redo", () => {
    holdClock();
    let seed = 7;
    const next = (limit: number) => {
      seed = (Math.imul(seed ^ (seed >>> 15), 2246822519) + 0x9e3779b9) >>> 0;
      return ((seed ^ (seed >>> 13)) >>> 0) % limit;
    };
    for (let run = 0; run < 60; run += 1) {
      const configuration = run % 4 === 0 ? STABLE : CONTEXTUAL;
      let { state } = surface(Array.from({ length: 5 + next(25) }, () => PIECES[next(PIECES.length)]).join(""), configuration);
      for (let step = 0; step < 25; step += 1) {
        const length = state.doc.length;
        if (next(3) === 0) {
          state = state.update({ selection: next(2) ? { anchor: next(length + 1) } : { anchor: next(length + 1), head: next(length + 1) } }).state;
          expect(decorations(state), JSON.stringify([state.doc.toString(), state.selection.main.anchor, state.selection.main.head])).toEqual(rebuilt(state, configuration));
        }
        if (next(6) === 0) {
          const command = next(2) ? CM.undo : CM.redo;
          if (!command({ state, dispatch: (transaction: any) => { state = transaction.state; } })) continue;
        } else {
          const from = next(length + 1);
          const to = next(3) ? from : Math.min(length, from + next(20));
          state = state.update({ changes: { from, to, insert: PIECES[next(PIECES.length)] } }).state;
        }
        expect(parsedLength(state)).toBe(state.doc.length);
        expect(decorations(state), JSON.stringify(state.doc.toString())).toEqual(rebuilt(state, configuration));
      }
    }
  });

  it("converge on a complete rebuild when a time-limited parse finishes in the background", async () => {
    const doc = "\n- [x] task\n---\n*x- a> quote\n\n  - b\n- a\n  - b\n````js\nx\n``\n`\n```js\nx\n```\n   # indented\n [x] task\n> - q\n    code\n\n|a|b|\nplain text |-|-|\n- [x> - q\n] task\n- [x] task- [x] task\n\n`code`";
    const parent = document.createElement("div");
    document.body.append(parent);
    const controller = createLiveMarkdownController(CM, imageRanges);
    const starved = starveParser();
    const view = new CM.EditorView({
      parent,
      state: CM.EditorState.create({ doc: doc.repeat(4), extensions: [CM.history(), controller.extension] }),
    });
    view.dispatch({ effects: controller.configure(view, CONTEXTUAL) });
    expect(parsedLength(view.state)).toBeLessThan(view.state.doc.length);
    const partial = decorations(view.state);
    view.dispatch({ changes: { from: 1, insert: "# Heading\n" } });
    view.dispatch({ changes: { from: view.state.doc.length, insert: "\n**bold** _it_" }, selection: { anchor: 4 } });
    starved.mockRestore();
    try {
      await vi.waitFor(() => expect(parsedLength(view.state)).toBe(view.state.doc.length), { timeout: 10_000, interval: 50 });
      const settled = decorations(view.state);
      expect(settled).not.toEqual(partial);
      holdClock();
      expect(settled).toEqual(rebuilt(view.state, CONTEXTUAL));
      view.dispatch({ changes: { from: 0, insert: "```\n" } });
      expect(decorations(view.state)).toEqual(rebuilt(view.state, CONTEXTUAL));
    } finally {
      view.destroy();
      parent.remove();
    }
  });

  it("restyle later blocks when an edit changes their meaning", () => {
    let { state } = surface("intro\n\n# Title\n\n**bold**\n\n> quote", STABLE);
    const original = decorations(state);
    expect(original.some((entry) => entry.includes("cm-live-heading"))).toBe(true);
    state = state.update({ changes: { from: 0, insert: "```\n" } }).state;
    expect(decorations(state).some((entry) => entry.includes("cm-live-heading"))).toBe(false);
    expect(decorations(state)).toEqual(rebuilt(state, STABLE));
    state = state.update({ changes: { from: 0, to: 4 } }).state;
    expect(decorations(state)).toEqual(original);
  });

  it("reveal syntax only around the current selection as it moves between blocks", () => {
    const doc = "**one**\n\nplain\n\n**two**";
    let { state } = surface(doc, CONTEXTUAL, { anchor: 3 });
    const hidden = () => decorations(state).filter((entry) => entry.endsWith("::")).map((entry) => entry.split(":")[0]);
    expect(hidden()).toEqual(["16-18", "21-23"]);
    state = state.update({ selection: { anchor: 19 } }).state;
    expect(hidden()).toEqual(["0-2", "5-7"]);
    state = state.update({ selection: { anchor: 11 } }).state;
    expect(hidden()).toEqual(["0-2", "5-7", "16-18", "21-23"]);
    state = state.update({ selection: { anchor: 0, head: doc.length } }).state;
    expect(hidden()).toEqual([]);
  });

  it("render Setext headings like ATX headings and hide the underline outside the selection", () => {
    const doc = "Title\n=====\n\nSub\n---\n\nafter";
    let { state } = surface(doc, CONTEXTUAL, { anchor: doc.length });
    const found = decorations(state);
    expect(found).toContain("0-0:cm-live-heading-line cm-live-heading-line-1:");
    expect(found).toContain("0-5:cm-live-heading cm-live-heading-1:");
    expect(found).toContain("5-11::");
    expect(found).toContain("13-13:cm-live-heading-line cm-live-heading-line-2:");
    expect(found).toContain("13-16:cm-live-heading cm-live-heading-2:");
    expect(found).toContain("16-20::");
    state = state.update({ selection: { anchor: 2 } }).state;
    expect(decorations(state)).not.toContain("5-11::");
    expect(decorations(state)).toContain("16-20::");
    expect(state.doc.toString()).toBe(doc);
    expect(decorations(surface(doc, STABLE).state)).toContain("5-11::");
  });

  it("render horizontal rules, indented code, autolinks, and escapes while preserving source", () => {
    const doc = "a\n\n---\n\n    code\n    more\n\n<https://x.y> <javascript:x> \\*lit\\*";
    const { state } = surface(doc, CONTEXTUAL, { anchor: 0 });
    const found = decorations(state);
    expect(found).toContain("3-6::");
    expect(found).toContain("3-3:cm-live-rule-line:");
    expect(found).toContain("8-8:cm-live-codeblock-line cm-live-codeblock-line--indented:");
    expect(found).toContain("17-17:cm-live-codeblock-line cm-live-codeblock-line--indented:");
    expect(found).toContain("12-25:cm-live-codeblock:");
    expect(found).toContain("27-28::");
    expect(found).toContain("28-39:cm-live-link:");
    expect(found).toContain("39-40::");
    expect(found).toContain("42-54:cm-live-link-text:");
    expect(found).toContain("56-57::");
    expect(found).toContain("61-62::");
    expect(found.filter((entry) => entry.endsWith("::")).map((entry) => entry.split(":")[0])).toEqual(["3-6", "27-28", "39-40", "41-42", "54-55", "56-57", "61-62"]);
    expect(state.doc.toString()).toBe(doc);
  });

  it("reveal horizontal rule, escape, and autolink source when the selection touches them", () => {
    const doc = "---\n\n\\* <https://x.y>";
    expect(decorations(surface(doc, CONTEXTUAL, { anchor: 1 }).state)).not.toContain("0-3::");
    expect(decorations(surface(doc, CONTEXTUAL, { anchor: 6 }).state)).not.toContain("5-6::");
    expect(decorations(surface(doc, CONTEXTUAL, { anchor: 6 }).state)).toContain("8-9::");
    expect(decorations(surface(doc, CONTEXTUAL, { anchor: 12 }).state)).not.toContain("8-9::");
    expect(decorations(surface(doc, CONTEXTUAL, { anchor: 12 }).state)).toContain("5-6::");
    expect(decorations(surface(doc, STABLE).state)).toEqual(expect.arrayContaining(["0-3::", "5-6::", "8-9::"]));
  });

  it("style only links that the shared renderer would keep as links", () => {
    const doc = "[a](https://x) [b](javascript:alert(1)) [c](/p) [d](data:text/html,x)";
    const found = decorations(surface(doc, STABLE).state);
    expect(found).toContain("1-2:cm-live-link:");
    expect(found).toContain("16-17:cm-live-link-text:");
    expect(found).toContain("41-42:cm-live-link:");
    expect(found).toContain("49-50:cm-live-link-text:");
  });

  it("distinguish nested bullet depths", () => {
    const doc = "- one\n  - two\n    - three\n      - four\n1. n\n   - inner";
    const bullets = decorations(surface(doc, STABLE).state).filter((entry) => /::[•◦▪]$/.test(entry));
    expect(bullets).toEqual(["0-1::•", "8-9::◦", "18-19::▪", "32-33::▪", "47-48::◦"]);
  });

  const tableWidgets = (state: any) => {
    const found: { from: number; to: number; html: string; text: string; block: boolean }[] = [];
    for (const set of state.facet(CM.EditorView.decorations)) {
      for (const cursor = set.iter(); cursor.value; cursor.next()) {
        const widget = cursor.value.spec.widget;
        if (widget?.html) found.push({ from: cursor.from, to: cursor.to, html: widget.html, text: widget.text, block: !!cursor.value.spec.block });
      }
    }
    return found;
  };

  it("render top-level tables as real rows and columns from the shared renderer while preserving source", () => {
    const table = "| Left | Mid | Right |\n|:--|:-:|--:|\n| *a* | b | `c` |\n| d | e |";
    const doc = `Intro\n\n${table}\n\nAfter`;
    for (const configuration of [STABLE, CONTEXTUAL]) {
      const { state } = surface(doc, configuration, { anchor: doc.length });
      const [widget, ...others] = tableWidgets(state);
      expect(others).toEqual([]);
      expect(widget).toMatchObject({ from: 7, to: 7 + table.length, text: table, block: true });
      const template = document.createElement("template");
      template.innerHTML = widget.html;
      const rendered = template.content.querySelector("table")!;
      expect(Array.from(rendered.querySelectorAll("th")).map((cell) => [cell.textContent, cell.getAttribute("align")])).toEqual([
        ["Left", "left"], ["Mid", "center"], ["Right", "right"],
      ]);
      expect(Array.from(rendered.querySelectorAll("tbody tr")).map((row) => Array.from(row.children).map((cell) => cell.innerHTML))).toEqual([
        ["<em>a</em>", "b", "<code>c</code>"], ["d", "e", ""],
      ]);
      expect(state.doc.toString()).toBe(doc);
    }
  });

  it("reveal table source for editing only when the Live selection touches it", () => {
    const doc = "| a | b |\n| - | - |\n| 1 | 2 |\n\nAfter";
    let { state } = surface(doc, CONTEXTUAL, { anchor: doc.length });
    expect(tableWidgets(state)).toHaveLength(1);
    state = state.update({ selection: { anchor: 23 } }).state;
    expect(tableWidgets(state)).toEqual([]);
    expect(decorations(state)).toEqual(expect.arrayContaining(["0-0:cm-live-table-source-line:", "10-10:cm-live-table-source-line:", "20-20:cm-live-table-source-line:"]));
    state = state.update({ changes: { from: 22, to: 23, insert: "42" } }).state;
    expect(state.doc.toString()).toBe("| a | b |\n| - | - |\n| 42 | 2 |\n\nAfter");
    expect(decorations(state)).toEqual(rebuilt(state, CONTEXTUAL));
    state = state.update({ selection: { anchor: state.doc.length } }).state;
    expect(tableWidgets(state)[0].text).toBe("| a | b |\n| - | - |\n| 42 | 2 |");
    expect(decorations(state)).toEqual(rebuilt(state, CONTEXTUAL));
    const stable = surface(doc, STABLE, { anchor: 23 }).state;
    expect(tableWidgets(stable)).toHaveLength(1);
    const drawing = surface(doc, { ...CONTEXTUAL, interaction: "draw" }, { anchor: 23 }).state;
    expect(tableWidgets(drawing)).toHaveLength(1);
  });

  it("undo and redo table edits back to identical rendered decorations", () => {
    const doc = "| a | b |\n| - | - |\n| 1 | 2 |";
    let { state } = surface(doc, CONTEXTUAL, { anchor: 0 });
    const original = surface(doc, CONTEXTUAL, { anchor: 0 }).state;
    state = state.update({ changes: { from: 2, to: 3, insert: "alpha" }, selection: { anchor: 7 } }).state;
    state = state.update({ changes: { from: state.doc.length, insert: "\n| 3 | 4 |" } }).state;
    const edited = state.doc.toString();
    const run = (command: any) => command({ state, dispatch: (transaction: any) => { state = transaction.state; } });
    expect(run(CM.undo)).toBe(true);
    if (state.doc.toString() !== doc) expect(run(CM.undo)).toBe(true);
    expect(state.doc.toString()).toBe(doc);
    expect(decorations(state)).toEqual(rebuilt(state, CONTEXTUAL));
    state = state.update({ selection: { anchor: doc.length + 0 } }).state;
    state = state.update({ selection: original.selection }).state;
    expect(decorations(state)).toEqual(decorations(original));
    while (state.doc.toString() !== edited) expect(run(CM.redo)).toBe(true);
    expect(decorations(state)).toEqual(rebuilt(state, CONTEXTUAL));
  });

  it("keep nested, image-bearing, and unrecognised tables as source", () => {
    const nested = "> | a | b |\n> | - | - |\n> | 1 | 2 |\n\n- | a | b |\n  | - | - |";
    expect(tableWidgets(surface(nested, STABLE).state)).toEqual([]);
    const withImage = `| a | b |\n| - | - |\n| ${IMAGE} | 2 |`;
    const imageState = surface(withImage, STABLE).state;
    expect(tableWidgets(imageState)).toEqual([]);
    expect(decorations(imageState).some((entry) => entry.includes("cm-live-table-source-line"))).toBe(true);
    expect(tableWidgets(surface("| a | b |\n| - |\n| 1 | 2 |", STABLE).state)).toEqual([]);
  });

  it("neutralise hostile Markdown inside rendered tables", () => {
    const doc = [
      "| <script>alert(1)</script> | <img src=x onerror=alert(1)> |",
      "| --- | --- |",
      "| [x](javascript:alert(1)) | <a href=\"javascript:alert(1)\">y</a> |",
      "| ![i](https://example.com/x.png) | <td style=\"color:red\" onclick=\"x()\">z</td> |",
    ].join("\n");
    const [widget] = tableWidgets(surface(doc, STABLE).state);
    const template = document.createElement("template");
    template.innerHTML = widget.html;
    expect(template.content.querySelector("script, img, a, iframe, [onerror], [onclick], [style], [href]")).toBeNull();
    expect(template.content.querySelectorAll("tbody tr")).toHaveLength(2);
    expect(widget.html).toContain("&lt;script&gt;");
  });

  it("place the cursor in the clicked cell's source and reveal the table", () => {
    const doc = "Intro\n\n| a | b | c |\n| - | - | - |\n| 1 | | 3 |\n| x | y | z |\n\nAfter";
    const parent = document.createElement("div");
    document.body.append(parent);
    const controller = createLiveMarkdownController(CM, imageRanges);
    const view = new CM.EditorView({ parent, state: CM.EditorState.create({ doc, selection: { anchor: doc.length }, extensions: [controller.extension] }) });
    view.dispatch({ effects: controller.configure(view, CONTEXTUAL) });
    try {
      const press = (row: number, column: number) => {
        const cell = view.dom.querySelectorAll<HTMLTableRowElement>(".cm-live-table tr")[row].cells[column];
        cell.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 }));
        return view.state.selection.main.head;
      };
      expect(view.dom.querySelectorAll(".cm-live-table")).toHaveLength(1);
      const tableStart = doc.indexOf("| a");
      expect(press(1, 1)).toBe(doc.indexOf("| 1 |") + 6);
      expect(view.dom.querySelectorAll(".cm-live-table")).toHaveLength(0);
      view.dispatch({ selection: { anchor: doc.length } });
      expect(press(0, 0)).toBe(tableStart + 2);
      view.dispatch({ selection: { anchor: doc.length } });
      expect(press(2, 2)).toBe(doc.indexOf("| z") + 2);
      view.dispatch({ selection: { anchor: doc.length } });
      expect(press(1, 2)).toBe(doc.indexOf("| 3") + 2);
      expect(view.state.doc.toString()).toBe(doc);
    } finally {
      view.destroy();
      parent.remove();
    }
  });

  it("follow mode changes and leave the source presentation undecorated", () => {
    const { controller, state } = surface("# Title\n\n**bold**", CONTEXTUAL);
    const configure = (from: any, configuration: NotesEditorConfiguration) =>
      from.update({ effects: controller.configure(null as any, configuration) }).state;
    const source = configure(state, SOURCE);
    expect(decorations(source)).toEqual([]);
    const edited = source.update({ changes: { from: 0, insert: "## Added\n\n" } }).state;
    expect(decorations(edited)).toEqual([]);
    expect(decorations(configure(edited, STABLE))).toEqual(rebuilt(edited, STABLE));
  });
});
