import { isSafeLinkHref } from "../markdown-links.js";
import { planMermaidFences, releaseMarkdownPreviewResources, renderMarkdownPreviewInto, renderMarkdownToSafeHtml } from "../markdown-preview.js";
import { THEME_CHANGE_EVENT } from "../theme.js";
const REVISION_4_NODES = new Set(["SetextHeading1", "SetextHeading2", "HorizontalRule", "CodeBlock", "Autolink", "Escape"]);
export function liveRenderingChangedSince(CM, revision, text, mermaidEnabled = false) {
    if (revision < 5 && mermaidEnabled && /mermaid/i.test(text)) {
        try {
            if (planMermaidFences(text).length > 0)
                return true;
        }
        catch {
            return true;
        }
    }
    if (revision >= 4)
        return false;
    let changed = false;
    CM.notesMarkdownLanguage.parser.parse(text).iterate({
        enter(node) {
            if (changed)
                return false;
            if (REVISION_4_NODES.has(node.name) || node.name === "BulletList" && node.node.parent?.name === "ListItem" ||
                node.name === "Table" && node.node.parent?.name === "Document")
                changed = true;
            return !changed;
        },
    });
    return changed;
}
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
    const match = /^(?:ATXHeading([1-6])|SetextHeading([12]))$/.exec(name);
    return match ? Number(match[1] ?? match[2]) : 0;
};
const BULLETS = ["•", "◦", "▪"];
const TABLE_CACHE_LIMIT = 64;
const tableHtmlCache = new Map();
function renderedTable(source, rows) {
    const key = `${rows}\n${source}`;
    if (tableHtmlCache.has(key))
        return tableHtmlCache.get(key) ?? null;
    let html = null;
    try {
        const template = document.createElement("template");
        template.innerHTML = renderMarkdownToSafeHtml(source);
        const table = template.content.firstElementChild;
        const only = template.content.childElementCount === 1 && !Array.from(template.content.childNodes).some((node) => node.nodeType === Node.TEXT_NODE && node.textContent?.trim());
        if (only && table?.tagName === "TABLE" && table.querySelectorAll("tr").length === rows)
            html = template.innerHTML.trim();
    }
    catch {
        return null;
    }
    if (tableHtmlCache.size >= TABLE_CACHE_LIMIT)
        tableHtmlCache.delete(tableHtmlCache.keys().next().value);
    tableHtmlCache.set(key, html);
    return html;
}
function tableCellPosition(table, rowIndex, columnIndex, doc) {
    const rows = [table.getChild("TableHeader"), ...table.getChildren("TableRow")].filter(Boolean);
    const row = rows[Math.max(0, Math.min(rowIndex, rows.length - 1))];
    if (!row)
        return table.from;
    const pipes = row.getChildren("TableDelimiter").map((delimiter) => delimiter.to);
    const starts = pipes.length > 0 && row.from === pipes[0] - 1 ? pipes : [row.from, ...pipes];
    const start = starts[columnIndex] ?? row.to;
    return start < row.to && doc.sliceString(start, start + 1) === " " ? start + 1 : Math.min(start, row.to);
}
function listDepth(node) {
    let depth = 0;
    for (let current = node?.parent; current; current = current.parent) {
        if (current.name === "BulletList" || current.name === "OrderedList")
            depth += 1;
    }
    return depth;
}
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
export function measureMermaidGeometryPart(el, origin) {
    const transform = el.getAttribute("transform") ?? "";
    const path = el.getAttribute("d") ?? "";
    if (el.getClientRects().length === 0)
        return [el.localName, null, null, 0, 0, transform, path];
    const box = el.getBoundingClientRect();
    const q = (n) => Math.round(n * 4) / 4;
    return [el.localName, q(box.left - origin.left), q(box.top - origin.top), q(box.width), q(box.height), transform, path];
}
export function createLiveMarkdownController(CM, excludedRanges, options = {}) {
    const { Decoration, EditorView, StateEffect, StateField, WidgetType } = CM;
    const setPresentation = StateEffect.define();
    const plans = new WeakMap();
    const diagrams = (state) => {
        if (!options.mermaidEnabled)
            return [];
        const doc = state.doc;
        const cached = plans.get(doc);
        if (cached)
            return cached;
        let plan = [];
        try {
            plan = planMermaidFences(doc.toString());
        }
        catch {
            plan = [];
        }
        plans.set(doc, plan);
        return plan;
    };
    const themeKey = () => document.documentElement.getAttribute("data-theme") === "light" ? "light" : "dark";
    const disposeDiagrams = new WeakMap();
    const revealKey = (state, configuration) => {
        if (configuration.presentation === "source")
            return "source";
        if (configuration.syntax === "stable")
            return "stable";
        const tree = CM.syntaxTree(state);
        return state.selection.ranges.map((range) => {
            const positions = range.empty ? [range.head] : [range.from, range.to];
            return positions.map((position) => [-1, 1].map((side) => {
                const parts = [];
                for (let node = tree.resolveInner(position, side); node; node = node.parent) {
                    parts.push(`${node.name}:${node.from}:${node.to}`);
                }
                return parts.join("/");
            }).join(">")).join("|");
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
    const ruleWidget = new MarkerWidget("", "cm-live-rule");
    class TableWidget extends WidgetType {
        constructor(text, html, revealable) {
            super();
            this.text = text;
            this.html = html;
            this.revealable = revealable;
        }
        eq(other) {
            return other.text === this.text && other.html === this.html && other.revealable === this.revealable;
        }
        toDOM(view) {
            const wrapper = document.createElement("div");
            wrapper.className = "cm-live-table";
            wrapper.innerHTML = this.html;
            if (this.revealable) {
                wrapper.addEventListener("mousedown", (event) => {
                    if (event.button !== 0)
                        return;
                    event.preventDefault();
                    const cell = event.target?.closest?.("th, td");
                    const row = cell?.parentElement;
                    const from = view.posAtDOM(wrapper);
                    let table = CM.syntaxTree(view.state).resolveInner(from, 1);
                    while (table && table.name !== "Table")
                        table = table.parent;
                    const anchor = table && row && cell ? tableCellPosition(table, row.rowIndex, cell.cellIndex, view.state.doc) : from;
                    view.dispatch({ selection: { anchor }, scrollIntoView: true });
                    view.focus();
                });
            }
            return wrapper;
        }
        ignoreEvent() {
            return true;
        }
    }
    class MermaidWidget extends WidgetType {
        constructor(text) {
            super();
            this.text = text;
        }
        eq(other) { return other.text === this.text; }
        toDOM(view) {
            const wrapper = document.createElement("div");
            wrapper.className = "cm-live-mermaid";
            let disposed = false;
            let generation = 0;
            const render = () => {
                if (disposed)
                    return;
                const current = ++generation;
                releaseMarkdownPreviewResources(wrapper);
                wrapper.dataset.mermaidState = "pending";
                wrapper.dataset.mermaidTheme = themeKey();
                wrapper.textContent = this.text;
                options.onLayoutChange?.();
                void Promise.resolve().then(async () => {
                    if (disposed || current !== generation || !wrapper.isConnected)
                        return;
                    try {
                        await renderMarkdownPreviewInto(wrapper, this.text, { mermaidEnabled: true });
                    }
                    catch {
                        if (disposed || current !== generation)
                            return;
                        wrapper.textContent = this.text;
                    }
                    if (disposed || current !== generation || !wrapper.isConnected)
                        return;
                    wrapper.dataset.mermaidState = wrapper.querySelector(".todo-mermaid-host--ready svg") ? "ready" : "fallback";
                    if (wrapper.querySelector(".todo-mermaid-host--loading"))
                        wrapper.textContent = this.text;
                    options.onLayoutChange?.();
                });
            };
            wrapper.addEventListener("pointerdown", (event) => {
                const config = view.state.field(field, false)?.configuration;
                if (event.button !== 0 || view.state.readOnly || config?.interaction !== "edit" || config.syntax !== "contextual")
                    return;
                event.preventDefault();
                view.dispatch({ selection: { anchor: view.posAtDOM(wrapper) }, scrollIntoView: true });
                view.focus();
            });
            const themeChanged = () => {
                if (wrapper.dataset.mermaidTheme !== themeKey())
                    render();
            };
            document.addEventListener(THEME_CHANGE_EVENT, themeChanged);
            disposeDiagrams.set(wrapper, () => {
                disposed = true;
                generation += 1;
                document.removeEventListener(THEME_CHANGE_EVENT, themeChanged);
                releaseMarkdownPreviewResources(wrapper);
            });
            render();
            return wrapper;
        }
        destroy(dom) {
            disposeDiagrams.get(dom)?.();
            disposeDiagrams.delete(dom);
        }
        ignoreEvent() { return true; }
    }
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
        const addLines = (from, to, className) => {
            for (let pos = state.doc.lineAt(from).from; pos <= to;) {
                addLine(pos, className);
                const current = state.doc.lineAt(pos);
                if (current.to >= to || current.to >= state.doc.length)
                    break;
                pos = current.to + 1;
            }
        };
        const revealed = (from, to) => configuration.interaction === "edit" && configuration.syntax === "contextual" && selectionTouches(state, from, to);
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
                if (level > 0 && name.startsWith("Setext")) {
                    const underline = node.node.getChild("HeaderMark");
                    const textEnd = underline ? state.doc.lineAt(underline.from).from - 1 : node.to;
                    mark(ranges, node.from, textEnd, `cm-live-heading cm-live-heading-${level}`);
                    addLines(node.from, textEnd, `cm-live-heading-line cm-live-heading-line-${level}`);
                    if (underline && !revealed(node.from, node.to))
                        replace(ranges, textEnd, state.doc.lineAt(underline.from).to);
                    return true;
                }
                if (level > 0) {
                    mark(ranges, node.from, node.to, `cm-live-heading cm-live-heading-${level}`);
                    addLine(node.from, `cm-live-heading-line cm-live-heading-line-${level}`);
                    return true;
                }
                if (name === "Table" && parentName === "Document") {
                    const tableFrom = state.doc.lineAt(node.from).from;
                    const tableTo = state.doc.lineAt(node.to).to;
                    const rows = (node.node.getChild("TableHeader") ? 1 : 0) + node.node.getChildren("TableRow").length;
                    const revealable = configuration.interaction === "edit" && configuration.syntax === "contextual";
                    if (!rangeExcluded(tableFrom, tableTo, excluded) && !(revealable && selectionTouches(state, tableFrom, tableTo))) {
                        const source = state.doc.sliceString(tableFrom, tableTo);
                        const html = renderedTable(source, rows);
                        if (html) {
                            ranges.push(Decoration.replace({ widget: new TableWidget(source, html, revealable), block: true }).range(tableFrom, tableTo));
                            return false;
                        }
                    }
                    addLines(tableFrom, tableTo, "cm-live-table-source-line");
                    return true;
                }
                if (name === "HorizontalRule") {
                    addLine(node.from, "cm-live-rule-line");
                    if (!revealed(node.from, node.to))
                        replace(ranges, node.from, node.to, ruleWidget);
                    return false;
                }
                if (name === "CodeBlock") {
                    addLines(node.from, node.to, "cm-live-codeblock-line cm-live-codeblock-line--indented");
                    mark(ranges, node.from, node.to, "cm-live-codeblock");
                    return false;
                }
                if (name === "Escape") {
                    if (!revealed(node.from, node.to))
                        replace(ranges, node.from, node.from + 1);
                    return false;
                }
                if (name === "Autolink") {
                    const url = node.node.getChild("URL");
                    if (url)
                        mark(ranges, url.from, url.to, isSafeLinkHref(state.doc.sliceString(url.from, url.to)) ? "cm-live-link" : "cm-live-link-text");
                    if (!revealed(node.from, node.to)) {
                        for (const linkMark of node.node.getChildren("LinkMark"))
                            replace(ranges, linkMark.from, linkMark.to);
                    }
                    return false;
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
                        const url = node.node.getChild("URL");
                        const safe = !url || isSafeLinkHref(state.doc.sliceString(url.from, url.to));
                        mark(ranges, marks[0].to, marks[1].from, safe ? "cm-live-link" : "cm-live-link-text");
                        if (!(configuration.interaction === "edit" && configuration.syntax === "contextual" && selectionTouches(state, node.from, node.to))) {
                            replace(ranges, marks[0].from, marks[0].to);
                            replace(ranges, marks[1].from, node.to);
                        }
                    }
                }
                else if (name === "FencedCode") {
                    if (parentName === "Document" && options.mermaidEnabled) {
                        const start = state.doc.lineAt(node.from);
                        const end = state.doc.lineAt(node.to);
                        const plan = diagrams(state).find((block) => block.startLine === start.number - 1 && block.endLine === end.number);
                        const complete = node.node.getChildren("CodeMark").length >= 2;
                        if (complete && plan && !plan.warningMessage && !rangeExcluded(start.from, end.to, excluded) && (state.readOnly || !revealed(start.from, end.to))) {
                            ranges.push(Decoration.replace({ widget: new MermaidWidget(state.doc.sliceString(start.from, end.to)), block: true }).range(start.from, end.to));
                            return false;
                        }
                    }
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
                else if (name === "HeaderMark" && !active && !parentName?.startsWith("Setext")) {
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
                        const depth = Math.max(1, listDepth(item));
                        replace(ranges, node.from, node.to, new MarkerWidget(BULLETS[Math.min(depth, BULLETS.length) - 1], "cm-live-list-bullet"));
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
            if (transaction.docChanged && (diagrams(transaction.startState).length > 0 || diagrams(transaction.state).length > 0))
                return rebuild(transaction.state, configuration);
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
    const enterTable = (forward) => (view) => {
        const value = view.state.field(field, false);
        const configuration = value?.configuration;
        if (!value || configuration?.interaction !== "edit" || configuration.syntax !== "contextual" || configuration.presentation === "source")
            return false;
        const selection = view.state.selection;
        if (selection.ranges.length !== 1 || !selection.main.empty)
            return false;
        const head = selection.main.head;
        const moved = view.moveVertically(selection.main, forward).head;
        let target = -1;
        value.decorations.between(Math.min(head, moved), Math.max(head, moved), (from, to, decoration) => {
            if (!(decoration.spec.widget instanceof TableWidget) && !(decoration.spec.widget instanceof MermaidWidget))
                return;
            if (forward && from > head && to < moved && (target < 0 || from < target))
                target = from;
            if (!forward && to < head && from > moved)
                target = Math.max(target, view.state.doc.lineAt(to).from);
        });
        if (target < 0)
            return false;
        view.dispatch({ selection: { anchor: target }, scrollIntoView: true, userEvent: "select" });
        return true;
    };
    const diagramGeometry = (view) => {
        const state = view.state;
        if (diagrams(state).length === 0)
            return [];
        if (CM.syntaxTree(state).length !== state.doc.length)
            return null;
        const value = state.field(field, false);
        if (!value || value.configuration.presentation === "source")
            return [];
        const expected = [];
        for (let cursor = value.decorations.iter(); cursor.value; cursor.next()) {
            if (cursor.value.spec.widget instanceof MermaidWidget)
                expected.push(cursor.from);
        }
        if (expected.length === 0)
            return [];
        const wrappers = Array.from(view.contentDOM.querySelectorAll(".cm-live-mermaid"));
        if (wrappers.length !== expected.length)
            return null;
        const origin = view.contentDOM.getBoundingClientRect();
        const q = (n) => Math.round(n * 4) / 4;
        const measured = new Map();
        for (const wrapper of wrappers) {
            const status = wrapper.dataset.mermaidState;
            if ((status !== "ready" && status !== "fallback") || wrapper.dataset.mermaidTheme !== themeKey())
                return null;
            const bounds = wrapper.getBoundingClientRect();
            if (!(bounds.width > 1 && bounds.height > 1))
                return null;
            const svg = wrapper.querySelector(".todo-mermaid-canvas > svg");
            if (status === "ready" && !svg)
                return null;
            const parts = svg ? Array.from(svg.querySelectorAll("g, path, rect, circle, ellipse, line, polyline, polygon, text, foreignObject, image")).filter((el) => !el.closest("defs")) : [];
            if (parts.length > 4096)
                return null;
            const dimensions = parts.map((el) => measureMermaidGeometryPart(el, bounds));
            const from = view.posAtDOM(wrapper);
            measured.set(from, JSON.stringify([status, themeKey(), q(bounds.left - origin.left), q(bounds.top - origin.top), q(bounds.width), q(bounds.height), svg?.getAttribute("viewBox") ?? "", status === "fallback" ? wrapper.textContent : parts.filter((el) => el.localName === "text" || el.localName === "foreignObject").map((el) => el.textContent), dimensions]));
        }
        if (expected.some((from) => !measured.has(from)))
            return null;
        return expected.map((from) => measured.get(from));
    };
    return {
        diagramGeometry,
        keymap: [
            { key: "ArrowDown", run: enterTable(true) },
            { key: "ArrowUp", run: enterTable(false) },
        ],
        extension: [CM.notesMarkdownLanguage.extension, field],
        configure(_view, configuration) {
            return setPresentation.of(configuration);
        },
    };
}
