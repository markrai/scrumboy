import {
  buildMermaidSemanticLabelColors,
  loadMermaidSemanticEdgeConfig,
  paintMermaidSemanticLabelBackgrounds,
} from "./mermaid-semantic-edges.js";
import { hasI18nKey, t } from "./i18n/index.js";
import { getAppRuntime } from "./platform/runtime.js";
import { CANONICAL_ASSET_PATH_RE, MAX_NOTE_IMAGES, parseDrawingPath, parseImageAlt, type MarkdownBlockToken } from "./note-images.js";
import { attachImageOverlay, createStandaloneSvg, detachImageOverlay, renderDocumentIntoSvg } from "./drawing/drawing-overlay.js";
import { STANDALONE_DEFAULT_HEIGHT, STANDALONE_DEFAULT_WIDTH, type DrawingDocument } from "./drawing/drawing-types.js";
import type { AcquiredServerResource } from "./platform/server-transport.js";
import { isSafeLinkHref } from "./markdown-links.js";
import { escapeHTML } from "./utils.js";

const SAFE_TAGS = [
  "a",
  "blockquote",
  "br",
  "code",
  "em",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "hr",
  "li",
  "ol",
  "p",
  "pre",
  "s",
  "strong",
  "table",
  "tbody",
  "td",
  "th",
  "thead",
  "tr",
  "ul",
];

const SAFE_ATTRS = ["href", "rel", "target"];
const CELL_ALIGNMENTS = new Set(["left", "center", "right"]);
const TASK_PREFIX_RE = /^\[([ xX])\][ \t]/;
const MERMAID_PLACEHOLDER_PREFIX = "__SCRUMBOY_MERMAID_BLOCK__";
const MERMAID_SCRIPT_SRC = "/vendor/mermaid.min.js";
const MERMAID_MAX_TEXT_SIZE = 50_000;
const MERMAID_MAX_EDGES = 500;
const MERMAID_MAX_BLOCKS_PER_PREVIEW = 4;
const MERMAID_MAX_CHARS_PER_BLOCK = 4_000;
const MERMAID_MAX_TOTAL_CHARS_PER_PREVIEW = 8_000;
const MERMAID_DIRECTIVE_BLOCK_RE = /%%\{[\s\S]*?\}%%/g;
const IMAGE_PLACEHOLDER_PREFIX = "__SCRUMBOY_IMAGE__";
// The only image destination that renders: a Scrumboy-managed asset (see note-images.ts).
const CANONICAL_ASSET_SRC_RE = CANONICAL_ASSET_PATH_RE;
const MAX_IMAGES_PER_PREVIEW = MAX_NOTE_IMAGES;
const IMAGE_ACQUIRE_CONCURRENCY = 4;

function previewText(key: string, fallback: string, values: Record<string, string | number> = {}): string {
  return hasI18nKey(key) ? t(key, values) : fallback;
}

export type PreviewDrawingResolver = (drawingId: string) => DrawingDocument | null | undefined | Promise<DrawingDocument | null | undefined>;

type MarkdownPreviewOptions = {
  mermaidEnabled?: boolean;
  inlineImagesEnabled?: boolean;
  resolveDrawing?: PreviewDrawingResolver;
};

type PreviewImage = {
  placeholder: string;
  path: string;
  alt: string;
  title: string;
  width: number | null;
  drawingId: string | null;
  kind: "asset" | "drawing";
};

type PreviewResources = {
  controller: AbortController;
  owned: AcquiredServerResource[];
};

type MermaidBlock = {
  placeholder: string;
  displaySource: string;
  renderSource: string;
  warningMessage?: string;
};

type MermaidHost = {
  block: MermaidBlock;
  canvas: HTMLElement;
  host: HTMLElement;
};

type MermaidPreviewThemeKey = "light" | "dark";

let markdownRenderer: MarkdownItInstance | null = null;
let mermaidConfiguredThemeKey: MermaidPreviewThemeKey | null = null;
let mermaidLoadPromise: Promise<MermaidInstance> | null = null;
type MermaidRenderJob = { work: () => Promise<void>; resolve: () => void; reject: (error: unknown) => void };
const pendingMermaidJobs = new Map<HTMLElement, MermaidRenderJob>();
let mermaidRendering = false;

function cancelPendingMermaidRender(container: HTMLElement): void {
  const pending = pendingMermaidJobs.get(container);
  if (!pending) return;
  pendingMermaidJobs.delete(container);
  pending.resolve();
}

async function drainMermaidQueue(): Promise<void> {
  if (mermaidRendering) return;
  mermaidRendering = true;
  try {
    while (pendingMermaidJobs.size > 0) {
      const [container, job] = pendingMermaidJobs.entries().next().value as [HTMLElement, MermaidRenderJob];
      pendingMermaidJobs.delete(container);
      try {
        await job.work();
        job.resolve();
      } catch (error) {
        job.reject(error);
      }
    }
  } finally {
    mermaidRendering = false;
  }
}

function scheduleMermaidRender(container: HTMLElement, work: () => Promise<void>): Promise<void> {
  cancelPendingMermaidRender(container);
  return new Promise<void>((resolve, reject) => {
    pendingMermaidJobs.set(container, { work, resolve, reject });
    void drainMermaidQueue();
  });
}
const renderEpochByContainer = new WeakMap<HTMLElement, number>();
const previewResourcesByContainer = new WeakMap<HTMLElement, PreviewResources>();

function getMarkdownFactory(): MarkdownItFactory {
  if (typeof window === "undefined" || typeof window.markdownit !== "function") {
    throw new Error("Markdown preview is unavailable: missing /vendor/markdown-it.min.js");
  }
  return window.markdownit;
}

function getDOMPurify(): DOMPurifyLike {
  if (typeof window === "undefined" || !window.DOMPurify || typeof window.DOMPurify.sanitize !== "function") {
    throw new Error("Markdown preview is unavailable: missing /vendor/purify.min.js");
  }
  return window.DOMPurify;
}

function getMermaidGlobal(): MermaidInstance {
  if (typeof window === "undefined" || !window.mermaid) {
    throw new Error("Markdown preview is unavailable: missing /vendor/mermaid.min.js");
  }
  return window.mermaid;
}

function renderImageTokenAsText(token: any): string {
  const alt = token?.content ?? "";
  const src = token?.attrGet?.("src") ?? "";
  const title = token?.attrGet?.("title") ?? "";
  const titlePart = title ? ` "${title}"` : "";
  return escapeHTML(`![${alt}](${src}${titlePart})`);
}

function getMarkdownRenderer(): MarkdownItInstance {
  if (markdownRenderer) {
    return markdownRenderer;
  }

  const factory = getMarkdownFactory();
  const renderer = factory("default", {
    html: false,
    breaks: true,
    linkify: false,
  });

  renderer.renderer.rules.image = (tokens, idx) => renderImageTokenAsText(tokens[idx]);
  const renderAlignedCell: MarkdownItRendererRule = (tokens, idx, options, env, self) => {
    const token = tokens[idx];
    const alignment = /^text-align:(left|center|right)$/.exec(token.attrGet?.("style") ?? "")?.[1] ?? null;
    if (Array.isArray(env?.cellAlignments)) env.cellAlignments.push(alignment);
    token.attrs = null;
    return self.renderToken(tokens, idx, options);
  };
  renderer.renderer.rules.th_open = renderAlignedCell;
  renderer.renderer.rules.td_open = renderAlignedCell;
  markdownRenderer = renderer;
  return renderer;
}

function getFenceLanguage(info: string | undefined): string {
  return (info || "").trim().split(/\s+/, 1)[0]?.toLowerCase() || "";
}

function renderFenceToken(token: any): string {
  const language = getFenceLanguage(token?.info ?? "");
  const classAttr = language ? ` class="language-${escapeHTML(language)}"` : "";
  return `<pre><code${classAttr}>${escapeHTML(token?.content ?? "")}</code></pre>\n`;
}

function createMermaidPlaceholderNonce(): string {
  if (typeof crypto !== "undefined") {
    if (typeof crypto.randomUUID === "function") {
      return crypto.randomUUID().replace(/-/g, "");
    }
    if (typeof crypto.getRandomValues === "function") {
      const bytes = crypto.getRandomValues(new Uint8Array(16));
      return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
    }
  }
  return `${Date.now().toString(16)}${Math.random().toString(16).slice(2)}`;
}

function buildMermaidPlaceholder(nonce: string, index: number): string {
  return `${MERMAID_PLACEHOLDER_PREFIX}${nonce}_${index}__`;
}

function stripUnsupportedMermaidDirectives(source: string): string {
  return source.replace(MERMAID_DIRECTIVE_BLOCK_RE, "").trim();
}

function getMermaidWarningMessage(
  blockIndex: number,
  displaySource: string,
  renderSource: string,
  totalCharsBeforeBlock: number,
): string | undefined {
  if (renderSource.trim() === "") {
    return previewText(
      "todo.markdownPreview.directivesOnly",
      "This Mermaid block contains only ignored Mermaid directives. Showing source instead.",
    );
  }
  if (/^---(?:\r?\n|$)/.test(renderSource)) {
    return previewText("todo.markdownPreview.renderFailed", "Could not render Mermaid diagram. Showing source instead.");
  }
  if (blockIndex >= MERMAID_MAX_BLOCKS_PER_PREVIEW) {
    return previewText(
      "todo.markdownPreview.tooManyDiagrams",
      `Only the first ${MERMAID_MAX_BLOCKS_PER_PREVIEW} Mermaid diagrams are rendered in note preview. Showing source instead.`,
      { count: MERMAID_MAX_BLOCKS_PER_PREVIEW },
    );
  }
  if (displaySource.length > MERMAID_MAX_CHARS_PER_BLOCK) {
    return previewText(
      "todo.markdownPreview.diagramTooLarge",
      `This Mermaid diagram exceeds the ${MERMAID_MAX_CHARS_PER_BLOCK}-character preview limit. Showing source instead.`,
      { count: MERMAID_MAX_CHARS_PER_BLOCK },
    );
  }
  if (totalCharsBeforeBlock + displaySource.length > MERMAID_MAX_TOTAL_CHARS_PER_PREVIEW) {
    return previewText(
      "todo.markdownPreview.budgetExceeded",
      `This note exceeds the ${MERMAID_MAX_TOTAL_CHARS_PER_PREVIEW}-character Mermaid preview budget. Showing source instead.`,
      { count: MERMAID_MAX_TOTAL_CHARS_PER_PREVIEW },
    );
  }
  return undefined;
}

function createMermaidBudget() {
  let index = 0;
  let total = 0;
  return (displaySource: string) => {
    const renderSource = stripUnsupportedMermaidDirectives(displaySource);
    const warningMessage = getMermaidWarningMessage(index++, displaySource, renderSource, total);
    if (!warningMessage) total += displaySource.length;
    return { displaySource, renderSource, warningMessage };
  };
}

export type MermaidFencePlan = { startLine: number; endLine: number; displaySource: string; renderSource: string; warningMessage?: string };

export function planMermaidFences(markdown: string): MermaidFencePlan[] {
  if (!/mermaid/i.test(markdown)) return [];
  const budget = createMermaidBudget();
  return getMarkdownRenderer().parse(markdown, {}).flatMap((token) => {
    if (token.type !== "fence" || getFenceLanguage(token.info) !== "mermaid" || !Array.isArray(token.map)) return [];
    return [{ startLine: token.map[0], endLine: token.map[1], ...budget(token.content ?? "") }];
  });
}

function renderMarkdownHtml(
  markdown: string,
  mermaidEnabled: boolean,
  inlineImagesEnabled = false,
  drawingsEnabled = false,
): { html: string; mermaidBlocks: MermaidBlock[]; images: PreviewImage[]; cellAlignments: (string | null)[] } {
  const renderer = getMarkdownRenderer();
  const images: PreviewImage[] = [];
  const cellAlignments: (string | null)[] = [];
  const env = { cellAlignments };
  if (!mermaidEnabled && !inlineImagesEnabled) {
    return { html: renderer.render(markdown || "", env), mermaidBlocks: [], images, cellAlignments };
  }

  const mermaidBlocks: MermaidBlock[] = [];
  const placeholderNonce = createMermaidPlaceholderNonce();
  const mermaidBudget = createMermaidBudget();
  const originalFence = renderer.renderer.rules.fence;
  const originalImage = renderer.renderer.rules.image;

  if (inlineImagesEnabled) {
    // Canonical asset images become nonce placeholders inside <code>; real <img> elements are
    // created by code after sanitization (materializeImagePlaceholders). Everything else keeps
    // the escaped-text rendering.
    renderer.renderer.rules.image = (tokens, idx) => {
      const token = tokens[idx];
      const src = token?.attrGet?.("src") ?? "";
      const standalone = drawingsEnabled ? parseDrawingPath(src) : null;
      if ((!CANONICAL_ASSET_SRC_RE.test(src) && !standalone) || images.length >= MAX_IMAGES_PER_PREVIEW) {
        return renderImageTokenAsText(token);
      }
      const { alt, width, drawingId } = parseImageAlt(String(token?.content ?? ""));
      if (standalone && drawingId && drawingId !== standalone.drawingId) {
        return renderImageTokenAsText(token);
      }
      const placeholder = `${IMAGE_PLACEHOLDER_PREFIX}${placeholderNonce}_${images.length}__`;
      images.push({
        placeholder,
        path: src,
        alt,
        title: String(token?.attrGet?.("title") ?? ""),
        width,
        drawingId: standalone ? standalone.drawingId : drawingsEnabled ? drawingId : null,
        kind: standalone ? "drawing" : "asset",
      });
      return `<code>${escapeHTML(placeholder)}</code>`;
    };
  }

  if (!mermaidEnabled) {
    try {
      return { html: renderer.render(markdown || "", env), mermaidBlocks, images, cellAlignments };
    } finally {
      renderer.renderer.rules.image = originalImage;
    }
  }

  renderer.renderer.rules.fence = (tokens, idx) => {
    const token = tokens[idx];
    if (getFenceLanguage(token?.info ?? "") !== "mermaid") {
      return renderFenceToken(token);
    }

    const placeholder = buildMermaidPlaceholder(placeholderNonce, mermaidBlocks.length);
    mermaidBlocks.push({ placeholder, ...mermaidBudget(token?.content ?? "") });
    return `<pre><code>${escapeHTML(placeholder)}</code></pre>\n`;
  };

  try {
    return {
      html: renderer.render(markdown || "", env),
      mermaidBlocks,
      images,
      cellAlignments,
    };
  } finally {
    renderer.renderer.rules.fence = originalFence;
    renderer.renderer.rules.image = originalImage;
  }
}

function isExternalHref(href: string): boolean {
  const value = href.trim().toLowerCase();
  return value.startsWith("http://") || value.startsWith("https://");
}

function sanitizeMarkdownHtml(markdownHtml: string, cellAlignments: readonly (string | null)[] = []): string {
  const sanitized = getDOMPurify().sanitize(markdownHtml, {
    ALLOWED_TAGS: SAFE_TAGS,
    ALLOWED_ATTR: SAFE_ATTRS,
    ALLOW_ARIA_ATTR: false,
    ALLOW_DATA_ATTR: false,
  });

  const template = document.createElement("template");
  template.innerHTML = sanitized;

  for (const element of Array.from(template.content.querySelectorAll("img, iframe, object, embed, script, svg"))) {
    element.remove();
  }

  const cells = template.content.querySelectorAll("th, td");
  if (cells.length === cellAlignments.length) {
    cells.forEach((cell, index) => {
      const alignment = cellAlignments[index];
      if (alignment && CELL_ALIGNMENTS.has(alignment)) cell.setAttribute("align", alignment);
    });
  }

  for (const item of Array.from(template.content.querySelectorAll("li"))) {
    const leading = Array.from(item.childNodes).find((node) => node.nodeType !== Node.TEXT_NODE || node.textContent?.trim());
    const first = leading?.nodeName === "P" ? leading.firstChild : leading;
    if (first?.nodeType !== Node.TEXT_NODE) continue;
    const match = TASK_PREFIX_RE.exec(first.textContent ?? "");
    if (!match) continue;
    first.textContent = `${match[1] === " " ? "☐" : "☑"} ${(first.textContent ?? "").slice(match[0].length)}`;
    item.classList.add("todo-markdown-task-item");
  }

  for (const link of Array.from(template.content.querySelectorAll("a"))) {
    const href = link.getAttribute("href") || "";
    if (!isSafeLinkHref(href)) {
      link.replaceWith(document.createTextNode(link.textContent || ""));
      continue;
    }

    if (isExternalHref(href)) {
      link.setAttribute("target", "_blank");
      link.setAttribute("rel", "noopener noreferrer");
    } else {
      link.removeAttribute("target");
      link.removeAttribute("rel");
    }
  }

  return template.innerHTML;
}

function beginRenderEpoch(container: HTMLElement): number {
  cancelPendingMermaidRender(container);
  const nextEpoch = (renderEpochByContainer.get(container) || 0) + 1;
  renderEpochByContainer.set(container, nextEpoch);
  return nextEpoch;
}

function isActiveRender(container: HTMLElement, epoch: number): boolean {
  return renderEpochByContainer.get(container) === epoch;
}

function replaceMermaidPlaceholders(container: HTMLElement, mermaidBlocks: MermaidBlock[]): MermaidHost[] {
  const blockByPlaceholder = new Map<string, MermaidBlock>();
  for (const block of mermaidBlocks) {
    blockByPlaceholder.set(block.placeholder, block);
  }

  const hosts: MermaidHost[] = [];
  for (const code of Array.from(container.querySelectorAll("pre > code"))) {
    const placeholder = code.textContent || "";
    const block = blockByPlaceholder.get(placeholder);
    if (!block) {
      continue;
    }

    const pre = code.parentElement;
    if (!pre) {
      continue;
    }

    const host = document.createElement("div");
    host.className = "todo-mermaid-host todo-mermaid-host--loading";

    const status = document.createElement("div");
    status.className = "todo-mermaid-status";
    status.textContent = previewText("todo.markdownPreview.rendering", "Rendering diagram...");

    const canvas = document.createElement("div");
    canvas.className = "mermaid todo-mermaid-canvas";
    canvas.textContent = block.displaySource;

    host.append(status, canvas);
    pre.replaceWith(host);
    hosts.push({ block, canvas, host });
  }

  return hosts;
}

function setMermaidFallbackState(
  host: HTMLElement,
  displaySource: string,
  statusText: string,
  statusTone: "warning" | "error",
): void {
  host.className = "todo-mermaid-host todo-mermaid-host--fallback";

  const status = document.createElement("div");
  status.className = `todo-mermaid-status todo-mermaid-status--${statusTone}`;
  status.textContent = statusText;

  const pre = document.createElement("pre");
  const code = document.createElement("code");
  code.textContent = displaySource;
  pre.append(code);

  host.replaceChildren(status, pre);
}

function setMermaidErrorState(host: HTMLElement, displaySource: string): void {
  setMermaidFallbackState(
    host,
    displaySource,
    previewText(
      "todo.markdownPreview.renderFailed",
      "Could not render Mermaid diagram. Showing source instead.",
    ),
    "error",
  );
}

function setMermaidSuccessState(host: HTMLElement): void {
  host.classList.remove("todo-mermaid-host--loading", "todo-mermaid-host--fallback");
  host.classList.add("todo-mermaid-host--ready");
  const status = host.querySelector(".todo-mermaid-status");
  status?.remove();
}

function getMermaidPreviewThemeKey(): MermaidPreviewThemeKey {
  if (typeof document === "undefined") {
    return "dark";
  }
  return document.documentElement.getAttribute("data-theme") === "light" ? "light" : "dark";
}

function readPreviewCssColor(variableName: string, fallback: string): string {
  if (typeof document === "undefined") {
    return fallback;
  }
  const value = getComputedStyle(document.documentElement).getPropertyValue(variableName).trim();
  return value || fallback;
}

function buildMermaidPreviewThemeConfig(themeKey: MermaidPreviewThemeKey): Pick<MermaidConfig, "theme" | "themeVariables"> {
  const isLight = themeKey === "light";
  const panel2 = readPreviewCssColor("--panel2", isLight ? "#e5dfd5" : "#0f172a");
  const text = readPreviewCssColor("--text", isLight ? "#111827" : "#e5e7eb");
  const accent = readPreviewCssColor("--accent", isLight ? "#3b82f6" : "#60a5fa");
  const border = readPreviewCssColor("--border", isLight ? "rgba(0, 0, 0, 0.12)" : "rgba(255, 255, 255, 0.08)");

  return {
    theme: "base",
    themeVariables: {
      darkMode: !isLight,
      background: panel2,
      mainBkg: panel2,
      secondBkg: panel2,
      tertiaryBkg: panel2,
      primaryTextColor: text,
      textColor: text,
      lineColor: text,
      primaryColor: accent,
      primaryBorderColor: border,
      edgeLabelBackground: "transparent",
    },
  };
}

function configureMermaidPreview(mermaid: MermaidInstance, themeKey: MermaidPreviewThemeKey): void {
  if (mermaidConfiguredThemeKey === themeKey) {
    return;
  }

  const themeConfig = buildMermaidPreviewThemeConfig(themeKey);
  mermaid.initialize({
    startOnLoad: false,
    securityLevel: "strict",
    maxTextSize: MERMAID_MAX_TEXT_SIZE,
    maxEdges: MERMAID_MAX_EDGES,
    suppressErrorRendering: true,
    ...themeConfig,
  });
  mermaidConfiguredThemeKey = themeKey;
}

function loadMermaid(): Promise<MermaidInstance> {
  if (typeof window === "undefined") {
    return Promise.reject(new Error("Markdown preview is unavailable outside the browser"));
  }
  if (window.mermaid) {
    return Promise.resolve(getMermaidGlobal());
  }
  if (mermaidLoadPromise) {
    return mermaidLoadPromise;
  }

  mermaidLoadPromise = new Promise<MermaidInstance>((resolve, reject) => {
    const existingScript = document.querySelector(`script[src="${MERMAID_SCRIPT_SRC}"]`) as HTMLScriptElement | null;
    const script = existingScript ?? document.createElement("script");
    let timeout = 0;
    const cleanup = () => {
      window.clearTimeout(timeout);
      script.removeEventListener("load", handleLoad);
      script.removeEventListener("error", handleError);
    };
    const handleError = () => {
      cleanup();
      mermaidLoadPromise = null;
      script.remove();
      reject(new Error("Markdown preview is unavailable: missing /vendor/mermaid.min.js"));
    };
    const handleLoad = () => {
      try {
        const mermaid = getMermaidGlobal();
        cleanup();
        resolve(mermaid);
      } catch {
        handleError();
      }
    };
    script.addEventListener("load", handleLoad, { once: true });
    script.addEventListener("error", handleError, { once: true });
    timeout = window.setTimeout(handleError, 30_000);
    if (!existingScript) {
      script.src = MERMAID_SCRIPT_SRC;
      script.async = true;
      document.head.appendChild(script);
    }
  });

  return mermaidLoadPromise;
}

/** Block tokens for note text, parsed exactly as the preview parses it. */
export function parseNoteMarkdownTokens(markdown: string): MarkdownBlockToken[] {
  return getMarkdownRenderer().parse(markdown, {});
}

export function renderMarkdownToSafeHtml(markdown: string): string {
  const { html, cellAlignments } = renderMarkdownHtml(markdown, false);
  return sanitizeMarkdownHtml(html, cellAlignments);
}

function safeRelease(resource: AcquiredServerResource): void {
  try {
    resource.release();
  } catch {
    // release() must be idempotent and best-effort; never let it break rendering.
  }
}

// releaseOwnedResources aborts pending acquisitions and releases every resource the container
// owns. It does not touch the DOM.
function releaseOwnedResources(container: HTMLElement): void {
  const owned = previewResourcesByContainer.get(container);
  if (!owned) {
    return;
  }
  previewResourcesByContainer.delete(container);
  owned.controller.abort();
  for (const resource of owned.owned) {
    safeRelease(resource);
  }
}

/**
 * Releases every server resource (for example native image files) acquired for a preview
 * container and cancels in-flight work for it. Call when the preview is hidden, replaced or its
 * dialog closes. Idempotent; safe on containers that never rendered.
 */
function detachPreviewDrawings(container: HTMLElement): void {
  for (const wrapper of Array.from(container.querySelectorAll<HTMLElement>("[data-drawing-id]"))) {
    detachImageOverlay(wrapper);
  }
}

export function releaseMarkdownPreviewResources(container: HTMLElement): void {
  beginRenderEpoch(container);
  releaseOwnedResources(container);
  detachPreviewDrawings(container);
  for (const img of Array.from(container.querySelectorAll("img.todo-notes-image__img"))) {
    img.removeAttribute("src");
  }
}

function imageUnavailableText(alt: string): string {
  const label = previewText("todo.markdownPreview.imageUnavailable", "Image unavailable");
  return alt ? `${label}: ${alt}` : label;
}

function setImageUnavailable(wrapper: HTMLElement, alt: string): void {
  wrapper.className = "todo-notes-image todo-notes-image--unavailable";
  wrapper.textContent = imageUnavailableText(alt);
}

// materializeImagePlaceholders replaces placeholder <code> elements (never inside <pre>) with
// code-built image elements. A user cannot forge a placeholder: the nonce is random per render.
function materializeImagePlaceholders(container: HTMLElement, images: PreviewImage[]): Map<string, HTMLImageElement[]> {
  const byPlaceholder = new Map<string, PreviewImage>();
  for (const image of images) {
    byPlaceholder.set(image.placeholder, image);
  }
  const byPath = new Map<string, HTMLImageElement[]>();
  for (const code of Array.from(container.querySelectorAll("code"))) {
    if (code.parentElement?.tagName === "PRE") {
      continue;
    }
    const image = byPlaceholder.get(code.textContent || "");
    if (!image) {
      continue;
    }
    byPlaceholder.delete(image.placeholder);
    if (image.kind === "drawing" && image.drawingId) {
      const host = document.createElement("span");
      host.className = "todo-notes-image todo-notes-drawing";
      host.dataset.drawingId = image.drawingId;
      host.dataset.standalone = "1";
      const svg = createStandaloneSvg(undefined, STANDALONE_DEFAULT_WIDTH, STANDALONE_DEFAULT_HEIGHT);
      svg.setAttribute("role", "img");
      svg.setAttribute("aria-label", image.alt || previewText("drawing.standaloneLabel", "Drawing"));
      if (image.width != null) {
        host.classList.add("todo-notes-image--sized");
        svg.style.width = `${image.width}px`;
      }
      host.append(svg);
      code.replaceWith(host);
      continue;
    }
    const wrapper = document.createElement("span");
    wrapper.className = "todo-notes-image todo-notes-image--loading";
    if (image.drawingId) wrapper.dataset.drawingId = image.drawingId;
    const img = document.createElement("img");
    img.className = "todo-notes-image__img";
    img.alt = image.alt;
    if (image.width != null) {
      // Stored widths are bounded by parseImageAlt; CSS still caps them at the container width.
      wrapper.classList.add("todo-notes-image--sized");
      img.style.width = `${image.width}px`;
    }
    if (image.title) {
      img.title = image.title;
    }
    img.decoding = "async";
    img.loading = "lazy";
    img.referrerPolicy = "no-referrer";
    img.draggable = false;
    wrapper.append(img);
    code.replaceWith(wrapper);
    const list = byPath.get(image.path) ?? [];
    list.push(img);
    byPath.set(image.path, list);
  }
  return byPath;
}

async function applyPreviewDrawings(container: HTMLElement, renderEpoch: number, resolve: PreviewDrawingResolver): Promise<void> {
  const wrappers = Array.from(container.querySelectorAll<HTMLElement>("[data-drawing-id]"));
  for (const wrapper of wrappers) {
    const id = wrapper.dataset.drawingId ?? "";
    let doc: DrawingDocument | null | undefined;
    try {
      doc = await resolve(id);
    } catch {
      doc = null;
    }
    if (!isActiveRender(container, renderEpoch) || !container.contains(wrapper)) return;
    if (wrapper.dataset.standalone === "1") {
      const svg = wrapper.querySelector<SVGSVGElement>("svg");
      if (!svg) continue;
      renderDocumentIntoSvg(svg, doc ?? undefined, { width: STANDALONE_DEFAULT_WIDTH, height: STANDALONE_DEFAULT_HEIGHT });
      svg.style.aspectRatio = `${doc?.width ?? STANDALONE_DEFAULT_WIDTH} / ${doc?.height ?? STANDALONE_DEFAULT_HEIGHT}`;
      if (!doc) wrapper.classList.add("todo-notes-drawing--missing");
      continue;
    }
    const img = wrapper.querySelector("img");
    if (img && doc) attachImageOverlay(wrapper, img, doc);
  }
}

// loadPreviewImages acquires each distinct image path once (bounded concurrency) through the
// platform transport, so browsers and Capacitor share one code path. Stale results are released.
async function loadPreviewImages(
  container: HTMLElement,
  renderEpoch: number,
  imagesByPath: Map<string, HTMLImageElement[]>,
): Promise<void> {
  if (imagesByPath.size === 0) {
    return;
  }
  const state: PreviewResources = { controller: new AbortController(), owned: [] };
  previewResourcesByContainer.set(container, state);
  const isCurrent = () => isActiveRender(container, renderEpoch) && previewResourcesByContainer.get(container) === state;
  const queue = Array.from(imagesByPath.entries());
  const transport = getAppRuntime().transport();

  const worker = async (): Promise<void> => {
    for (let next = queue.shift(); next; next = queue.shift()) {
      const [path, imgs] = next;
      let resource: AcquiredServerResource;
      try {
        resource = await transport.acquireResource(path, { signal: state.controller.signal });
      } catch {
        if (isCurrent() && !state.controller.signal.aborted) {
          for (const img of imgs) {
            const wrapper = img.parentElement;
            if (wrapper) {
              setImageUnavailable(wrapper, img.alt);
            }
          }
        }
        continue;
      }
      if (!isCurrent() || !imgs.some((img) => container.contains(img))) {
        safeRelease(resource);
        continue;
      }
      state.owned.push(resource);
      for (const img of imgs) {
        const wrapper = img.parentElement;
        img.addEventListener(
          "error",
          () => {
            if (wrapper && container.contains(img)) {
              setImageUnavailable(wrapper, img.alt);
            }
          },
          { once: true },
        );
        img.addEventListener(
          "load",
          () => {
            wrapper?.classList.remove("todo-notes-image--loading");
          },
          { once: true },
        );
        img.src = resource.url;
      }
    }
  };
  const workers: Promise<void>[] = [];
  const poolSize = Math.min(IMAGE_ACQUIRE_CONCURRENCY, queue.length);
  for (let i = 0; i < poolSize; i += 1) {
    workers.push(worker());
  }
  await Promise.all(workers);
}

export async function renderMarkdownPreviewInto(
  container: HTMLElement,
  markdown: string,
  options: MarkdownPreviewOptions = {},
): Promise<void> {
  releaseOwnedResources(container);
  detachPreviewDrawings(container);
  const renderEpoch = beginRenderEpoch(container);
  const isEmpty = markdown.trim() === "";
  container.classList.toggle("todo-markdown-preview--empty", isEmpty);
  if (isEmpty) {
    container.textContent = "";
    return;
  }

  const mermaidEnabled = !!options.mermaidEnabled;
  const inlineImagesEnabled = !!options.inlineImagesEnabled;
  const resolveDrawing = inlineImagesEnabled ? options.resolveDrawing : undefined;
  const { html, mermaidBlocks, images, cellAlignments } = renderMarkdownHtml(markdown, mermaidEnabled, inlineImagesEnabled, !!resolveDrawing);
  if (!isActiveRender(container, renderEpoch)) {
    return;
  }

  container.innerHTML = sanitizeMarkdownHtml(html, cellAlignments);
  const imageLoad =
    images.length > 0
      ? loadPreviewImages(container, renderEpoch, materializeImagePlaceholders(container, images))
      : Promise.resolve();
  const drawingLoad = resolveDrawing && images.some((image) => image.drawingId)
    ? applyPreviewDrawings(container, renderEpoch, resolveDrawing)
    : Promise.resolve();
  try {
    await renderMermaidHosts(container, renderEpoch, mermaidEnabled, mermaidBlocks);
  } finally {
    await imageLoad;
    await drawingLoad;
  }
}

async function renderMermaidHosts(
  container: HTMLElement,
  renderEpoch: number,
  mermaidEnabled: boolean,
  mermaidBlocks: MermaidBlock[],
): Promise<void> {
  if (!mermaidEnabled || mermaidBlocks.length === 0) {
    return;
  }

  const hosts = replaceMermaidPlaceholders(container, mermaidBlocks);
  if (hosts.length === 0) {
    return;
  }

  const renderableHosts = hosts.filter(({ block, host }) => {
    if (!block.warningMessage) {
      return true;
    }
    setMermaidFallbackState(host, block.displaySource, block.warningMessage, "warning");
    return false;
  });
  if (renderableHosts.length === 0) {
    return;
  }

  await scheduleMermaidRender(container, async () => {
    const active = () => isActiveRender(container, renderEpoch) && container.isConnected;
    if (!active()) return;
    let mermaid: MermaidInstance;
    let semanticEdgeConfig: Awaited<ReturnType<typeof loadMermaidSemanticEdgeConfig>>;
    try {
      semanticEdgeConfig = await loadMermaidSemanticEdgeConfig();
      if (!active()) return;
      mermaid = await loadMermaid();
      if (!active()) return;
      configureMermaidPreview(mermaid, getMermaidPreviewThemeKey());
    } catch {
      if (active()) {
        for (const { host, block } of renderableHosts) setMermaidErrorState(host, block.displaySource);
      }
      return;
    }

    for (const { block, canvas, host } of renderableHosts) {
      if (!active() || !host.isConnected) return;
      try {
        const labelColors = buildMermaidSemanticLabelColors(block.renderSource, semanticEdgeConfig);
        canvas.textContent = block.renderSource;
        await mermaid.run({ nodes: [canvas] });
        if (!active() || !host.isConnected) return;
        paintMermaidSemanticLabelBackgrounds(canvas, labelColors);
        setMermaidSuccessState(host);
      } catch {
        if (!active() || !host.isConnected) return;
        setMermaidErrorState(host, block.displaySource);
      }
    }
  });
}
