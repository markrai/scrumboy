function topLevelBlocks(tree) {
    const blocks = [];
    const cursor = tree.cursor();
    if (!cursor.firstChild())
        return blocks;
    do
        blocks.push({ from: cursor.from, to: cursor.to, tree: cursor.tree });
    while (cursor.nextSibling());
    return blocks;
}
function markTouchedBlocks(blocks, ranges, marked) {
    for (const range of ranges) {
        let low = 0;
        let high = blocks.length;
        while (low < high) {
            const middle = (low + high) >> 1;
            if (blocks[middle].to < range.from)
                low = middle + 1;
            else
                high = middle;
        }
        for (let index = low; index < blocks.length && blocks[index].from <= range.to; index += 1)
            marked.add(index);
    }
}
const headingLevel = (name) => {
    const match = /^ATXHeading([1-6])$/.exec(name);
    return match ? Number(match[1]) : 0;
};
function selectionTouches(state, from, to) {
    return state.selection.ranges.some((range) => range.empty
        ? range.head >= from && range.head <= to
        : range.from <= to && range.to >= from);
}
function rangeExcluded(from, to, excluded) {
    return excluded.some((range) => range.from < to && range.to > from);
}
/**
 * Creates one modular extension instance for one notes editor. The exclusion callback protects
 * Scrumboy's existing atomic image/drawing replacements from overlapping Markdown decorations.
 */
export function createLiveMarkdownController(CM, excludedRanges) {
    const { Decoration, EditorView, StateEffect, StateField, WidgetType } = CM;
    const setPresentation = StateEffect.define();
    const revealKey = (state, configuration) => {
        if (configuration.presentation === "source")
            return "source";
        if (configuration.syntax === "stable")
            return "stable";
        const tree = CM.syntaxTree(state);
        return state.selection.ranges.map((range) => {
            const positions = range.empty ? [range.head] : [range.from, range.to];
            return positions.map((position) => {
                const parts = [];
                for (let node = tree.resolveInner(position, -1); node; node = node.parent) {
                    parts.push(`${node.name}:${node.from}:${node.to}`);
                }
                return parts.join("/");
            }).join("|");
        }).join(";");
    };
    class MarkerWidget extends WidgetType {
        constructor(text, className, ariaLabel = "") {
            super();
            this.text = text;
            this.className = className;
            this.ariaLabel = ariaLabel;
        }
        eq(other) {
            return other.text === this.text && other.className === this.className && other.ariaLabel === this.ariaLabel;
        }
        toDOM() {
            const span = document.createElement("span");
            span.className = this.className;
            span.textContent = this.text;
            if (this.ariaLabel) {
                span.setAttribute("role", "img");
                span.setAttribute("aria-label", this.ariaLabel);
            }
            else {
                span.setAttribute("aria-hidden", "true");
            }
            return span;
        }
    }
    const replace = (ranges, from, to, widget) => {
        if (to <= from)
            return;
        ranges.push(Decoration.replace(widget ? { widget } : {}).range(from, to));
    };
    const mark = (ranges, from, to, className) => {
        if (to <= from)
            return;
        ranges.push(Decoration.mark({ class: className }).range(from, to));
    };
    const line = (ranges, state, pos, className) => {
        ranges.push(Decoration.line({ class: className }).range(state.doc.lineAt(pos).from));
    };
    const collect = (state, configuration, excluded, from, to) => {
        const ranges = [];
        const decoratedLines = new Set();
        const addLine = (pos, className) => {
            const start = state.doc.lineAt(pos).from;
            const key = `${start}:${className}`;
            if (decoratedLines.has(key))
                return;
            decoratedLines.add(key);
            line(ranges, state, start, className);
        };
        CM.syntaxTree(state).iterate({
            from,
            to,
            enter(node) {
                const name = node.name;
                if (name === "Image" && rangeExcluded(node.from, node.to, excluded))
                    return false;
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
                }
                else if (name === "Emphasis") {
                    mark(ranges, node.from, node.to, "cm-live-emphasis");
                }
                else if (name === "Strikethrough") {
                    mark(ranges, node.from, node.to, "cm-live-strikethrough");
                }
                else if (name === "InlineCode") {
                    mark(ranges, node.from, node.to, "cm-live-inline-code");
                }
                else if (name === "Link") {
                    const marks = node.node.getChildren("LinkMark");
                    if (marks.length >= 2) {
                        mark(ranges, marks[0].to, marks[1].from, "cm-live-link");
                        if (!(configuration.interaction === "edit" && configuration.syntax === "contextual" && selectionTouches(state, node.from, node.to))) {
                            replace(ranges, marks[0].from, marks[0].to);
                            replace(ranges, marks[1].from, node.to);
                        }
                    }
                }
                else if (name === "FencedCode") {
                    for (let pos = state.doc.lineAt(node.from).from; pos <= node.to;) {
                        addLine(pos, "cm-live-codeblock-line");
                        const current = state.doc.lineAt(pos);
                        if (current.to >= node.to || current.to >= state.doc.length)
                            break;
                        pos = current.to + 1;
                    }
                    const codeText = node.node.getChild("CodeText");
                    if (codeText)
                        mark(ranges, codeText.from, codeText.to, "cm-live-codeblock");
                    if (!(configuration.interaction === "edit" && configuration.syntax === "contextual" && selectionTouches(state, node.from, node.to))) {
                        const codeMarks = node.node.getChildren("CodeMark");
                        const info = node.node.getChild("CodeInfo");
                        if (codeMarks[0])
                            replace(ranges, codeMarks[0].from, info?.to ?? codeMarks[0].to);
                        if (codeMarks[1])
                            replace(ranges, codeMarks[1].from, codeMarks[1].to);
                    }
                }
                else if (name === "Blockquote") {
                    for (let pos = state.doc.lineAt(node.from).from; pos <= node.to;) {
                        addLine(pos, "cm-live-blockquote-line");
                        const current = state.doc.lineAt(pos);
                        if (current.to >= node.to || current.to >= state.doc.length)
                            break;
                        pos = current.to + 1;
                    }
                }
                else if (name === "ListItem") {
                    addLine(node.from, "cm-live-list-line");
                }
                if (name === "EmphasisMark" && !active) {
                    replace(ranges, node.from, node.to);
                }
                else if (name === "StrikethroughMark" && !active) {
                    replace(ranges, node.from, node.to);
                }
                else if (name === "CodeMark" && parentName === "InlineCode" && !active) {
                    replace(ranges, node.from, node.to);
                }
                else if (name === "HeaderMark" && !active) {
                    const lineText = state.doc.lineAt(node.from);
                    const trailingSpace = node.to < lineText.to && state.doc.sliceString(node.to, node.to + 1) === " " ? 1 : 0;
                    replace(ranges, node.from, node.to + trailingSpace);
                }
                else if (name === "QuoteMark" && !active) {
                    const lineText = state.doc.lineAt(node.from);
                    const trailingSpace = node.to < lineText.to && state.doc.sliceString(node.to, node.to + 1) === " " ? 1 : 0;
                    replace(ranges, node.from, node.to + trailingSpace);
                }
                else if (name === "ListMark") {
                    const item = parentName === "ListItem" ? parent : parent?.parent;
                    const itemActive = configuration.interaction === "edit" && configuration.syntax === "contextual" && !!item && selectionTouches(state, item.from, item.to);
                    const task = item?.getChild("Task") ?? null;
                    if (!itemActive && task) {
                        const end = node.to < state.doc.length && state.doc.sliceString(node.to, node.to + 1) === " " ? node.to + 1 : node.to;
                        replace(ranges, node.from, end);
                    }
                    else if (!itemActive && /^[-+*]$/.test(state.doc.sliceString(node.from, node.to))) {
                        replace(ranges, node.from, node.to, new MarkerWidget("•", "cm-live-list-bullet"));
                    }
                    else {
                        mark(ranges, node.from, node.to, "cm-live-list-mark");
                    }
                }
                else if (name === "TaskMarker" && !active) {
                    const checked = /[xX]/.test(state.doc.sliceString(node.from, node.to));
                    replace(ranges, node.from, node.to, new MarkerWidget(checked ? "☑" : "☐", "cm-live-task-marker", checked ? "Checked task" : "Unchecked task"));
                }
                return true;
            },
        });
        return ranges;
    };
    const rebuild = (state, configuration) => {
        const base = { configuration, revealKey: null, selection: state.selection };
        if (configuration.presentation === "source")
            return { ...base, tree: null, blocks: [], decorations: Decoration.none };
        const tree = CM.syntaxTree(state);
        return {
            ...base,
            tree,
            blocks: topLevelBlocks(tree),
            decorations: Decoration.set(collect(state, configuration, excludedRanges(state), 0, state.doc.length), true),
        };
    };
    const markChangedExclusions = (before, after, blocks, shift, marked) => {
        if (before.length === 0 && after.length === 0)
            return;
        const remaining = new Map(before.map((range) => {
            const moved = { from: shift(range.from), to: shift(range.to) };
            return [`${moved.from}:${moved.to}`, moved];
        }));
        const added = after.filter((range) => !remaining.delete(`${range.from}:${range.to}`));
        markTouchedBlocks(blocks, [...added, ...remaining.values()], marked);
    };
    const revise = (value, transaction) => {
        const { state, startState, changes } = transaction;
        const { configuration } = value;
        const tree = CM.syntaxTree(state);
        const previous = value.blocks;
        const blocks = tree === value.tree ? previous : topLevelBlocks(tree);
        const growth = state.doc.length - startState.doc.length;
        const tail = blocks.length - previous.length;
        let changedFromBefore = Infinity;
        let changedFrom = Infinity;
        let changedTo = Infinity;
        if (transaction.docChanged) {
            changedTo = -1;
            changes.iterChangedRanges((fromA, _toA, fromB, toB) => {
                changedFromBefore = Math.min(changedFromBefore, fromA);
                changedFrom = Math.min(changedFrom, fromB);
                changedTo = Math.max(changedTo, toB);
            });
            changedFrom = state.doc.lineAt(changedFrom).from;
            changedTo = state.doc.lineAt(changedTo).to;
        }
        const refreshed = new Set();
        const refreshedBefore = new Set();
        if (configuration.interaction === "edit" && configuration.syntax === "contextual") {
            markTouchedBlocks(previous, value.selection.ranges, refreshedBefore);
            markTouchedBlocks(blocks, state.selection.ranges, refreshed);
        }
        const excluded = excludedRanges(state);
        if (transaction.docChanged) {
            markChangedExclusions(excludedRanges(startState), excluded, blocks, (position) => (position < changedFromBefore ? position : position + growth), refreshed);
        }
        const reusedFrom = (index) => {
            if (refreshed.has(index))
                return -1;
            const block = blocks[index];
            const shifted = block.from > changedTo;
            if (!shifted && block.to >= changedFrom)
                return -1;
            const candidate = shifted ? index - tail : index;
            const before = previous[candidate];
            const offset = shifted ? growth : 0;
            return before && before.tree !== null && before.tree === block.tree && !refreshedBefore.has(candidate) &&
                before.from + offset === block.from && before.to + offset === block.to
                ? candidate
                : -1;
        };
        let decorations = transaction.docChanged ? value.decorations.map(changes) : value.decorations;
        let lastReused = -1;
        let lastPrevious = -1;
        for (let index = 0; index <= blocks.length; index += 1) {
            const before = index === blocks.length ? previous.length : reusedFrom(index);
            if (before <= lastPrevious)
                continue;
            if (index > lastReused + 1 || before > lastPrevious + 1) {
                const lower = lastReused < 0 ? -1 : state.doc.lineAt(blocks[lastReused].to).to;
                const upper = index === blocks.length ? Infinity : state.doc.lineAt(blocks[index].from).from;
                decorations = decorations.update({
                    filterFrom: Math.max(0, lower),
                    filterTo: Math.min(state.doc.length, upper),
                    filter: (from, to) => to <= lower || from >= upper,
                    add: index > lastReused + 1
                        ? collect(state, configuration, excluded, blocks[lastReused + 1].from, blocks[index - 1].to)
                        : [],
                    sort: true,
                });
            }
            lastReused = index;
            lastPrevious = before;
        }
        return { configuration, revealKey: null, selection: state.selection, tree, blocks, decorations };
    };
    const field = StateField.define({
        create: (state) => rebuild(state, { interaction: "edit", presentation: "source", syntax: "contextual" }),
        update(value, transaction) {
            let configuration = value.configuration;
            for (const effect of transaction.effects) {
                if (effect.is(setPresentation))
                    configuration = effect.value;
            }
            if (configuration.interaction !== value.configuration.interaction ||
                configuration.presentation !== value.configuration.presentation ||
                configuration.syntax !== value.configuration.syntax)
                return rebuild(transaction.state, configuration);
            if (configuration.presentation === "source")
                return value;
            if (transaction.docChanged || CM.syntaxTree(transaction.state) !== value.tree)
                return revise(value, transaction);
            if (!transaction.selection)
                return value;
            const previousKey = value.revealKey ?? revealKey(transaction.startState, configuration);
            const nextKey = revealKey(transaction.state, configuration);
            if (nextKey !== previousKey)
                return { ...revise(value, transaction), revealKey: nextKey };
            return value.revealKey === nextKey ? value : { ...value, revealKey: nextKey };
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
