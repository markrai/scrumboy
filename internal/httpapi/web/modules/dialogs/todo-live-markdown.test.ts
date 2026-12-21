// @vitest-environment jsdom
import { beforeAll, describe, expect, it } from "vitest";
import { createLiveMarkdownController, type NotesEditorConfiguration } from "./todo-live-markdown.js";

const CONTEXTUAL: NotesEditorConfiguration = { interaction: "edit", presentation: "formatted", syntax: "contextual" };
const STABLE: NotesEditorConfiguration = { interaction: "draw", presentation: "formatted", syntax: "stable" };
const SOURCE: NotesEditorConfiguration = { interaction: "edit", presentation: "source", syntax: "contextual" };
const IMAGE = "![i](/u)";
const PIECES = [
  "# Heading\n", "\n", "\n\n", "**bold**", " _it **x** al_ ", "~~s~~", "`code`", "[l](https://x)", "- [x] task\n",
  "- a\n  - b\n", "1. one\n", "> quote\n", "> - q\n", "```js\nx\n```\n", "```\n", "---\n", "plain text ", "x", " ", "*",
  "`", "#", "   # indented\n", "    code\n", `${IMAGE}\n`, "Setext\n===\n", "|a|b|\n|-|-|\n", "😀",
];

let CM: any;

beforeAll(async () => {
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

function surface(doc: string, configuration: NotesEditorConfiguration, selection?: any) {
  const controller = createLiveMarkdownController(CM, imageRanges);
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

const rebuilt = (state: any, configuration: NotesEditorConfiguration) =>
  decorations(surface(state.doc.toString(), configuration, state.selection).state);

describe("live Markdown decorations", () => {
  it("match a complete rebuild after every edit, undo, and redo", () => {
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
        if (next(3) === 0) state = state.update({ selection: { anchor: next(length + 1), head: next(length + 1) } }).state;
        if (next(6) === 0) {
          const command = next(2) ? CM.undo : CM.redo;
          if (!command({ state, dispatch: (transaction: any) => { state = transaction.state; } })) continue;
        } else {
          const from = next(length + 1);
          const to = next(3) ? from : Math.min(length, from + next(20));
          state = state.update({ changes: { from, to, insert: PIECES[next(PIECES.length)] } }).state;
        }
        expect(decorations(state), JSON.stringify(state.doc.toString())).toEqual(rebuilt(state, configuration));
      }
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
