import { hasPressureVariation, pointsToSvgPath, strokeOutlinePath } from "./drawing-spline.js";
import { STROKE_COLOR_RE } from "./drawing-types.js";
export const SVG_NS = "http://www.w3.org/2000/svg";
export function createStrokeElement(stroke, opts = {}) {
    if (!STROKE_COLOR_RE.test(stroke.color) || stroke.points.length === 0)
        return null;
    const path = document.createElementNS(SVG_NS, "path");
    path.setAttribute("class", `drawing-stroke drawing-stroke--${stroke.tool}`);
    if (stroke.id)
        path.setAttribute("data-stroke-id", stroke.id);
    const variable = opts.variableWidth !== false && hasPressureVariation(stroke);
    if (variable) {
        path.setAttribute("d", strokeOutlinePath(stroke.points, stroke.size));
        path.setAttribute("fill", stroke.color);
        path.setAttribute("stroke", "none");
    }
    else {
        path.setAttribute("d", pointsToSvgPath(stroke.points));
        path.setAttribute("fill", "none");
        path.setAttribute("stroke", stroke.color);
        path.setAttribute("stroke-width", String(stroke.size));
        path.setAttribute("stroke-linecap", "round");
        path.setAttribute("stroke-linejoin", "round");
    }
    path.setAttribute("opacity", String(Math.min(1, Math.max(0, stroke.opacity))));
    return path;
}
export function renderStrokesInto(group, strokes) {
    const frag = document.createDocumentFragment();
    for (const s of strokes) {
        const el = createStrokeElement(s);
        if (el)
            frag.appendChild(el);
    }
    group.replaceChildren(frag);
}
export function updatePreviewPath(group, style, points) {
    let path = group.querySelector("path.drawing-stroke--preview");
    if (points.length === 0) {
        path?.remove();
        return;
    }
    if (!path) {
        path = document.createElementNS(SVG_NS, "path");
        path.setAttribute("class", "drawing-stroke drawing-stroke--preview");
        path.setAttribute("fill", "none");
        path.setAttribute("stroke-linecap", "round");
        path.setAttribute("stroke-linejoin", "round");
        group.appendChild(path);
    }
    if (!STROKE_COLOR_RE.test(style.color))
        return;
    path.setAttribute("d", pointsToSvgPath(points));
    path.setAttribute("stroke", style.color);
    path.setAttribute("stroke-width", String(style.size));
    path.setAttribute("opacity", String(style.opacity));
}
export function createDrawingSvg(className, width, height) {
    const svg = document.createElementNS(SVG_NS, "svg");
    svg.setAttribute("class", className);
    svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
    svg.setAttribute("preserveAspectRatio", "none");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("focusable", "false");
    return svg;
}
const LUCIDE_PATHS = {
    pencil: ["M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z", "m15 5 4 4"],
    highlighter: ["m9 11-6 6v3h9l3-3", "m22 12-4.6 4.6a2 2 0 0 1-2.8 0l-5.2-5.2a2 2 0 0 1 0-2.8L14 4"],
    eraser: ["M21 21H8a2 2 0 0 1-1.42-.587l-3.994-3.999a2 2 0 0 1 0-2.828l10-10a2 2 0 0 1 2.829 0l5.999 6a2 2 0 0 1 0 2.828L12.834 21", "m5.082 11.09 8.828 8.828"],
    "undo-2": ["M9 14 4 9l5-5", "M4 9h10.5a5.5 5.5 0 0 1 0 11H11"],
    "redo-2": ["m15 14 5-5-5-5", "M20 9H9.5a5.5 5.5 0 0 0 0 11H13"],
    "trash-2": ["M10 11v6", "M14 11v6", "M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6", "M3 6h18", "M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"],
};
/** Selected Lucide SVG geometry; see modules/drawing/LUCIDE_ICONS_LICENSE.txt. */
export function createLucideIcon(name, size = 20) {
    const svg = document.createElementNS(SVG_NS, "svg");
    svg.setAttribute("width", String(size));
    svg.setAttribute("height", String(size));
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("fill", "none");
    svg.setAttribute("stroke", "currentColor");
    svg.setAttribute("stroke-width", "2");
    svg.setAttribute("stroke-linecap", "round");
    svg.setAttribute("stroke-linejoin", "round");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("focusable", "false");
    svg.setAttribute("class", `lucide lucide-${name}`);
    for (const d of LUCIDE_PATHS[name]) {
        const path = document.createElementNS(SVG_NS, "path");
        path.setAttribute("d", d);
        svg.appendChild(path);
    }
    return svg;
}
export function createPencilIcon(size = 20) {
    return createLucideIcon("pencil", size);
}
