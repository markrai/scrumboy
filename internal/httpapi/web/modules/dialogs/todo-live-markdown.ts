// Syntax-aware Live Markdown presentation for Scrumboy's persistent CodeMirror notes editor.
// Markdown remains the only document representation: this extension only adds decorations.
import type * as CMLanguage from "@codemirror/language";
import type * as CMState from "@codemirror/state";
import type * as CMView from "@codemirror/view";

export type NotesEditorInteraction = "edit" | "draw";
export type NotesEditorPresentation = "source" | "formatted";
export type NotesEditorSyntaxBehavior = "contextual" | "stable";

export type NotesEditorConfiguration = {
  interaction: NotesEditorInteraction;
  presentation: NotesEditorPresentation;
  syntax: NotesEditorSyntaxBehavior;
};

type LiveMarkdownCodeMirror = {
  Decoration: typeof CMView.Decoration;
  EditorView: typeof CMView.EditorView;
  StateEffect: typeof CMState.StateEffect;
  StateField: typeof CMState.StateField;
  WidgetType: typeof CMView.WidgetType;
  notesMarkdownLanguage: CMLanguage.Language;
  syntaxTree: typeof CMLanguage.syntaxTree;
};

type ExcludedRange = { from: number; to: number };

export type LiveMarkdownController = {
  extension: CMState.Extension;
  configure(view: CMView.EditorView, configuration: NotesEditorConfiguration): CMState.StateEffect<unknown>;
};

type LiveFieldValue = {
  configuration: NotesEditorConfiguration;
  revealKey: string;
  decorations: CMView.DecorationSet;
};

const headingLevel = (name: string): number => {
  const match = /^ATXHeading([1-6])$/.exec(name);
  return match ? Number(match[1]) : 0;
};

function selectionTouches(state: CMState.EditorState, from: number, to: number): boolean {
  return state.selection.ranges.some((range) =>
    range.empty
      ? range.head >= from && range.head <= to
      : range.from <= to && range.to >= from,
  );
}

function rangeExcluded(from: number, to: number, excluded: readonly ExcludedRange[]): boolean {
  return excluded.some((range) => range.from < to && range.to > from);
}

/**
 * Creates one modular extension instance for one notes editor. The exclusion callback protects
 * Scrumboy's existing atomic image/drawing replacements from overlapping Markdown decorations.
 */
export function createLiveMarkdownController(
  CM: LiveMarkdownCodeMirror,
  excludedRanges: (state: CMState.EditorState) => readonly ExcludedRange[],
): LiveMarkdownController {
  const { Decoration, EditorView, StateEffect, StateField, WidgetType } = CM;
  const setPresentation = StateEffect.define<NotesEditorConfiguration>();

  const revealKey = (state: CMState.EditorState, configuration: NotesEditorConfiguration): string => {
    if (configuration.presentation === "source") return "source";
    if (configuration.syntax === "stable") return "stable";
    const tree = CM.syntaxTree(state);
    return state.selection.ranges.map((range) => {
      const positions = range.empty ? [range.head] : [range.from, range.to];
      return positions.map((position) => {
        const parts: string[] = [];
        for (let node: any = tree.resolveInner(position, -1); node; node = node.parent) {
          parts.push(`${node.name}:${node.from}:${node.to}`);
        }
        return parts.join("/");
      }).join("|");
    }).join(";");
  };

  class MarkerWidget extends WidgetType {
    constructor(readonly text: string, readonly className: string, readonly ariaLabel = "") {
      super();
    }

    eq(other: MarkerWidget): boolean {
      return other.text === this.text && other.className === this.className && other.ariaLabel === this.ariaLabel;
    }

    toDOM(): HTMLElement {
      const span = document.createElement("span");
      span.className = this.className;
      span.textContent = this.text;
      if (this.ariaLabel) {
        span.setAttribute("role", "img");
        span.setAttribute("aria-label", this.ariaLabel);
      } else {
        span.setAttribute("aria-hidden", "true");
      }
      return span;
    }
  }

  const replace = (ranges: CMState.Range<CMView.Decoration>[], from: number, to: number, widget?: CMView.WidgetType) => {
    if (to <= from) return;
    ranges.push(Decoration.replace(widget ? { widget } : {}).range(from, to));
  };

  const mark = (ranges: CMState.Range<CMView.Decoration>[], from: number, to: number, className: string) => {
    if (to <= from) return;
    ranges.push(Decoration.mark({ class: className }).range(from, to));
  };

  const line = (ranges: CMState.Range<CMView.Decoration>[], state: CMState.EditorState, pos: number, className: string) => {
    ranges.push(Decoration.line({ class: className }).range(state.doc.lineAt(pos).from));
  };

  const build = (state: CMState.EditorState, configuration: NotesEditorConfiguration): CMView.DecorationSet => {
    if (configuration.presentation === "source") return Decoration.none;
    const ranges: CMState.Range<CMView.Decoration>[] = [];
    const excluded = excludedRanges(state);
    const decoratedLines = new Set<string>();

    const addLine = (pos: number, className: string) => {
      const start = state.doc.lineAt(pos).from;
      const key = `${start}:${className}`;
      if (decoratedLines.has(key)) return;
      decoratedLines.add(key);
      line(ranges, state, start, className);
    };

    CM.syntaxTree(state).iterate({
      enter(node) {
        const name = node.name;
        if (name === "Image" && rangeExcluded(node.from, node.to, excluded)) return false;

        const parent = node.node.parent;
        const parentName = parent?.name ?? "";
        const parentFrom = parent?.from ?? node.from;
        const parentTo = parent?.to ?? node.to;
        // Draw mode deliberately ignores the parked text selection so marker revelation cannot
        // reflow the drawing surface. Live mode reveals the complete corresponding syntax node.
        const active = configuration.interaction === "edit" && configuration.syntax === "contextual" && selectionTouches(state, parentFrom, parentTo);

        const level = headingLevel(name);
        if (level > 0) {
          mark(ranges, node.from, node.to, `cm-live-heading cm-live-heading-${level}`);
          addLine(node.from, `cm-live-heading-line cm-live-heading-line-${level}`);
          return true;
        }

        if (name === "StrongEmphasis") {
          mark(ranges, node.from, node.to, "cm-live-strong");
        } else if (name === "Emphasis") {
          mark(ranges, node.from, node.to, "cm-live-emphasis");
        } else if (name === "Strikethrough") {
          mark(ranges, node.from, node.to, "cm-live-strikethrough");
        } else if (name === "InlineCode") {
          mark(ranges, node.from, node.to, "cm-live-inline-code");
        } else if (name === "Link") {
          const marks = node.node.getChildren("LinkMark");
          if (marks.length >= 2) {
            mark(ranges, marks[0].to, marks[1].from, "cm-live-link");
            if (!(configuration.interaction === "edit" && configuration.syntax === "contextual" && selectionTouches(state, node.from, node.to))) {
              replace(ranges, marks[0].from, marks[0].to);
              replace(ranges, marks[1].from, node.to);
            }
          }
        } else if (name === "FencedCode") {
          for (let pos = state.doc.lineAt(node.from).from; pos <= node.to;) {
            addLine(pos, "cm-live-codeblock-line");
            const current = state.doc.lineAt(pos);
            if (current.to >= node.to || current.to >= state.doc.length) break;
            pos = current.to + 1;
          }
          const codeText = node.node.getChild("CodeText");
          if (codeText) mark(ranges, codeText.from, codeText.to, "cm-live-codeblock");
          if (!(configuration.interaction === "edit" && configuration.syntax === "contextual" && selectionTouches(state, node.from, node.to))) {
            const codeMarks = node.node.getChildren("CodeMark");
            const info = node.node.getChild("CodeInfo");
            if (codeMarks[0]) replace(ranges, codeMarks[0].from, info?.to ?? codeMarks[0].to);
            if (codeMarks[1]) replace(ranges, codeMarks[1].from, codeMarks[1].to);
          }
        } else if (name === "Blockquote") {
          for (let pos = state.doc.lineAt(node.from).from; pos <= node.to;) {
            addLine(pos, "cm-live-blockquote-line");
            const current = state.doc.lineAt(pos);
            if (current.to >= node.to || current.to >= state.doc.length) break;
            pos = current.to + 1;
          }
        } else if (name === "ListItem") {
          addLine(node.from, "cm-live-list-line");
        }

        if (name === "EmphasisMark" && !active) {
          replace(ranges, node.from, node.to);
        } else if (name === "StrikethroughMark" && !active) {
          replace(ranges, node.from, node.to);
        } else if (name === "CodeMark" && parentName === "InlineCode" && !active) {
          replace(ranges, node.from, node.to);
        } else if (name === "HeaderMark" && !active) {
          const lineText = state.doc.lineAt(node.from);
          const trailingSpace = node.to < lineText.to && state.doc.sliceString(node.to, node.to + 1) === " " ? 1 : 0;
          replace(ranges, node.from, node.to + trailingSpace);
        } else if (name === "QuoteMark" && !active) {
          const lineText = state.doc.lineAt(node.from);
          const trailingSpace = node.to < lineText.to && state.doc.sliceString(node.to, node.to + 1) === " " ? 1 : 0;
          replace(ranges, node.from, node.to + trailingSpace);
        } else if (name === "ListMark") {
          const item = parentName === "ListItem" ? parent : parent?.parent;
          const itemActive = configuration.interaction === "edit" && configuration.syntax === "contextual" && !!item && selectionTouches(state, item.from, item.to);
          const task = item?.getChild("Task") ?? null;
          if (!itemActive && task) {
            const end = node.to < state.doc.length && state.doc.sliceString(node.to, node.to + 1) === " " ? node.to + 1 : node.to;
            replace(ranges, node.from, end);
          } else if (!itemActive && /^[-+*]$/.test(state.doc.sliceString(node.from, node.to))) {
            replace(ranges, node.from, node.to, new MarkerWidget("•", "cm-live-list-bullet"));
          } else {
            mark(ranges, node.from, node.to, "cm-live-list-mark");
          }
        } else if (name === "TaskMarker" && !active) {
          const checked = /[xX]/.test(state.doc.sliceString(node.from, node.to));
          replace(
            ranges,
            node.from,
            node.to,
            new MarkerWidget(checked ? "☑" : "☐", "cm-live-task-marker", checked ? "Checked task" : "Unchecked task"),
          );
        }
        return true;
      },
    });
    return Decoration.set(ranges, true);
  };

  const field = StateField.define<LiveFieldValue>({
    create: () => ({
      configuration: { interaction: "edit", presentation: "source", syntax: "contextual" },
      revealKey: "source",
      decorations: Decoration.none,
    }),
    update(value, transaction) {
      let configuration = value.configuration;
      for (const effect of transaction.effects) {
        if (!effect.is(setPresentation)) continue;
        configuration = effect.value;
      }
      const nextRevealKey = revealKey(transaction.state, configuration);
      const configurationChanged =
        configuration.interaction !== value.configuration.interaction ||
        configuration.presentation !== value.configuration.presentation ||
        configuration.syntax !== value.configuration.syntax;
      const treeChanged = configuration.presentation === "formatted" &&
        CM.syntaxTree(transaction.state) !== CM.syntaxTree(transaction.startState);
      if (
        configurationChanged ||
        transaction.docChanged ||
		nextRevealKey !== value.revealKey ||
        treeChanged
      ) {
        return { configuration, revealKey: nextRevealKey, decorations: build(transaction.state, configuration) };
      }
      return value;
    },
    provide: (liveField) => EditorView.decorations.from(liveField, (value) => value.decorations),
  });

  return {
    extension: [CM.notesMarkdownLanguage.extension, field],
    configure(_view, configuration) {
	  return setPresentation.of(configuration);
    },
  };
}
