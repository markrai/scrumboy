import { spawn, execFileSync, type ChildProcessWithoutNullStreams } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { DatabaseSync } from "node:sqlite";
import { expect, test, type Page } from "@playwright/test";

const webDir = path.resolve(__dirname, "..");
const repoRoot = path.resolve(webDir, "..", "..", "..");
const OWNER = { email: "drawing-owner-e2e@example.com", password: "password123", name: "Drawing Owner" };
const VIEWER = { email: "drawing-viewer-e2e@example.com", password: "password123", name: "Drawing Viewer" };

type Cookie = { name: string; value: string; path?: string; httpOnly?: boolean };
type Instance = { proc: ChildProcessWithoutNullStreams; url: string; dataDir: string };

let binary = "";
let tmpRoot = "";
const instances: Instance[] = [];
let main: Instance;
let owner: ReturnType<typeof apiClient>;
let viewer: ReturnType<typeof apiClient>;
let slug = "";

function crc32(buf: Buffer): number {
  let c = ~0;
  for (const b of buf) {
    c ^= b;
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return ~c >>> 0;
}

function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}

function makePng(w: number, h: number, seed: number): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w * 3; x++) raw[y * (w * 3 + 1) + 1 + x] = (x * 7 + y * 13 + seed * 31) & 0xff;
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", zlib.deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

async function startInstance(env: Record<string, string>, dataDir?: string): Promise<Instance> {
  const dir = dataDir ?? (await fs.promises.mkdtemp(path.join(tmpRoot, "data-")));
  const port = await freePort();
  const url = `http://127.0.0.1:${port}`;
  const proc = spawn(binary, [], {
    cwd: repoRoot,
    env: {
      ...process.env,
      SCRUMBOY_MODE: "full",
      SCRUMBOY_PUBLIC_PROJECTS_ENABLED: "1",
      SCRUMBOY_MARKDOWN_NOTES_ENABLED: "",
      SCRUMBOY_MERMAID_NOTES_ENABLED: "",
      SCRUMBOY_INLINE_IMAGES_ENABLED: "",
      SCRUMBOY_DRAWING_ENABLED: "",
      SCRUMBOY_WALL_DRAWING_ENABLED: "",
      SCRUMBOY_TRUST_PROXY: "1",
      DATA_DIR: dir,
      BIND_ADDR: `127.0.0.1:${port}`,
      SCRUMBOY_TLS_CERT: path.join(dir, "no-cert"),
      SCRUMBOY_TLS_KEY: path.join(dir, "no-key"),
      ...env,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stderr = "";
  proc.stderr.on("data", (c) => (stderr += String(c)));
  proc.stdout.on("data", () => {});
  const inst = { proc, url, dataDir: dir };
  instances.push(inst);
  try {
    await waitForServer(url, 120_000);
  } catch (err) {
    throw new Error(`server failed to start: ${err}\n${stderr}`);
  }
  return inst;
}

async function stopInstance(inst: Instance): Promise<void> {
  if (inst.proc.exitCode !== null || inst.proc.signalCode !== null) return;
  inst.proc.kill("SIGTERM");
  await new Promise<void>((resolve) => {
    const t = setTimeout(() => {
      try {
        inst.proc.kill("SIGKILL");
      } catch {
        void 0;
      }
      resolve();
    }, 10_000);
    inst.proc.once("exit", () => {
      clearTimeout(t);
      resolve();
    });
  });
}

function query<T>(inst: Instance, sql: string, ...args: unknown[]): T[] {
  const db = new DatabaseSync(path.join(inst.dataDir, "app.db"));
  try {
    db.exec("PRAGMA busy_timeout = 5000");
    return db.prepare(sql).all(...(args as any[])) as T[];
  } finally {
    db.close();
  }
}

function setPublication(inst: Instance, projectSlug: string, enabled: boolean): void {
  const db = new DatabaseSync(path.join(inst.dataDir, "app.db"));
  try {
    db.exec("PRAGMA busy_timeout = 5000");
    db.prepare("UPDATE projects SET public_view_enabled = ? WHERE slug = ?").run(enabled ? 1 : 0, projectSlug);
  } finally {
    db.close();
  }
}

async function uploadImage(inst: Instance, name: string, bytes: Buffer): Promise<string> {
  const form = new FormData();
  form.append("file", new Blob([bytes], { type: "image/png" }), name);
  const res = await fetch(`${inst.url}/api/board/${slug}/assets`, {
    method: "POST",
    headers: { "X-Scrumboy": "1", Cookie: owner.cookieHeader() },
    body: form,
  });
  const body = (await res.json()) as { url: string };
  expect(res.status).toBe(201);
  return body.url;
}

async function signIn(page: Page): Promise<void> {
  await page.context().addCookies(toBrowserCookies(owner.cookies()));
}

async function openStory(page: Page, inst: Instance, title: string): Promise<void> {
  await page.goto(`${inst.url}/${slug}`);
  await page.locator(".card[data-todo-local-id]", { hasText: title }).first().click();
  await expect(page.locator("#todoDialog")).toBeVisible();
}

async function storyBody(title: string): Promise<string> {
  return query<{ body: string }>(main, "SELECT body FROM todos WHERE title = ?", title)[0]?.body ?? "";
}

async function drawStroke(page: Page, selector: string, from: [number, number], to: [number, number]): Promise<void> {
  const box = (await page.locator(selector).boundingBox())!;
  const x0 = box.x + box.width * from[0];
  const y0 = box.y + box.height * from[1];
  const x1 = box.x + box.width * to[0];
  const y1 = box.y + box.height * to[1];
  await page.mouse.move(x0, y0);
  await page.mouse.down();
  await page.mouse.move(x1, y1, { steps: 12 });
  await page.mouse.up();
}

async function saveStory(page: Page): Promise<void> {
  const responses: string[] = [];
  const record = (response: import("@playwright/test").Response) => {
    if (["POST", "PATCH"].includes(response.request().method()) && response.url().includes("/todos")) {
      responses.push(`${response.request().method()} ${response.status()}`);
    }
  };
  page.on("response", record);
  try {
    await page.locator("#saveTodoBtn").click();
    await expect(page.locator("#todoDialog")).toBeHidden();
  } catch (error) {
    const details = await page.evaluate(() => ({
      notice: document.querySelector(".notes-ink-notice")?.textContent,
      noticeHidden: (document.querySelector(".notes-ink-notice") as HTMLElement | null)?.hidden,
      alerts: Array.from(document.querySelectorAll('[role="alert"], .toast, #toast, #toastMessage')).map((node) => node.textContent),
      editor: (document.querySelector("#todoBodyEditor .cm-editor") as HTMLElement | null)?.dataset.notesInteraction,
      groupDisplay: document.querySelector("#todoBodyEditor g.drawing-strokes")
        ? getComputedStyle(document.querySelector("#todoBodyEditor g.drawing-strokes")!).display : null,
    })).catch(() => null);
    console.error("Drawing save diagnostics:", JSON.stringify({ responses, details }));
    throw error;
  } finally {
    page.off("response", record);
  }
}

test.describe.configure({ mode: "default" });

test.beforeAll(async () => {
  test.setTimeout(300_000);
  tmpRoot = await fs.promises.mkdtemp(path.join(os.tmpdir(), "scrumboy-drawing-"));
  binary = path.join(tmpRoot, process.platform === "win32" ? "scrumboy.exe" : "scrumboy");
  execFileSync("go", ["build", "-o", binary, "./cmd/scrumboy"], { cwd: repoRoot, stdio: "inherit" });
});

test.beforeEach(async ({ page }) => {
  page.on("pageerror", (error) => console.error("drawing browser error:", error.message));
  page.on("console", (message) => {
    if (message.type() === "error" || message.type() === "warning") console.error("drawing browser console:", message.text());
  });
  main = await startInstance({});
  owner = apiClient(main.url);
  await owner.json("POST", "/api/auth/bootstrap", OWNER);
  const project = await owner.json<{ slug: string; id: number }>("POST", "/api/projects", { name: "Drawing Board" });
  slug = project.slug;
  const viewerUser = await owner.json<{ id: number }>("POST", "/api/admin/users", VIEWER);
  await owner.json("POST", `/api/projects/${project.id}/members`, { user_id: viewerUser.id, role: "viewer" });
  viewer = apiClient(main.url);
  await viewer.json("POST", "/api/auth/login", { email: VIEWER.email, password: VIEWER.password });
});

test.afterEach(async ({ page }, info) => {
  try {
    if (info.status !== info.expectedStatus) {
      const dom = await page.evaluate(() => {
        const editor = document.querySelector("#todoBodyEditor .cm-editor") as HTMLElement | null;
        const scroller = editor?.querySelector(".cm-scroller") as HTMLElement | null;
        const content = editor?.querySelector(".cm-content") as HTMLElement | null;
        const svg = scroller?.querySelector("svg.notes-ink-layer");
        const group = svg?.querySelector("g.drawing-strokes");
        const CM = (window as any).ScrumboyCodeMirror;
        const view = editor && CM?.EditorView.findFromDOM(editor);
        const style = content ? getComputedStyle(content) : null;
        const note = document.querySelector(".notes-ink-notice") as HTMLElement | null;
        const button = document.querySelector("#todoBodyDrawTab") as HTMLButtonElement | null;
        return {
          title: (document.querySelector("#todoTitle") as HTMLInputElement | null)?.value,
          body: view?.state.doc.toString(),
          interaction: editor?.dataset.notesInteraction,
          syntax: editor?.dataset.notesSyntax,
          viewport: view?.viewport,
          viewContentHeight: view?.contentHeight,
          lines: view ? Array.from({ length: view.state.doc.lines }, (_, index) => {
            const line = view.state.doc.line(index + 1);
            const block = view.lineBlockAt(line.from);
            return { top: block.top, height: block.height };
          }) : [],
          scroller: scroller ? { width: scroller.clientWidth, height: scroller.clientHeight, scrollWidth: scroller.scrollWidth,
            scrollHeight: scroller.scrollHeight, scrollTop: scroller.scrollTop, scrollLeft: scroller.scrollLeft } : null,
          typography: style ? [style.fontFamily, style.fontSize, style.fontWeight, style.fontStyle, style.lineHeight,
            style.letterSpacing, style.direction, style.whiteSpace] : null,
          dpr: window.devicePixelRatio,
          viewportScale: window.visualViewport?.scale ?? 1,
          fonts: document.fonts?.status,
          groupDisplay: group ? getComputedStyle(group).display : null,
          notice: note ? { hidden: note.hidden, message: note.querySelector(".notes-ink-notice__message")?.textContent } : null,
          draw: button ? { disabled: button.disabled, title: button.title, pressed: button.getAttribute("aria-pressed") } : null,
          ink: svg ? { width: svg.getAttribute("width"), height: svg.getAttribute("height"), reflow: (svg as SVGSVGElement).dataset.reflow } : null,
        };
      }).catch((error) => ({ error: String(error) }));
      const stored = query<{ title: string; data: string }>(main,
        "SELECT t.title, i.data FROM todo_notes_ink i JOIN todos t ON t.id = i.todo_id")
        .map(({ title, data }) => {
          const doc = JSON.parse(data);
          return { title, version: doc.version, layout: doc.layout, strokeCount: doc.strokes?.length };
        });
      const report = JSON.stringify({ dom, stored }, null, 2);
      console.error("Drawing failure layout diagnostics:", report);
      await info.attach("drawing-layout", { body: report, contentType: "application/json" });
    }
  } finally {
    for (const inst of instances.splice(0)) await stopInstance(inst);
  }
});

test.afterAll(async () => {
  for (const inst of instances.splice(0)) await stopInstance(inst);
  if (tmpRoot) await fs.promises.rm(tmpRoot, { recursive: true, force: true }).catch(() => {});
});

const NOTES_SCROLLER = "#todoBodyEditor .cm-scroller";
const NOTES_INK = `${NOTES_SCROLLER} svg.notes-ink-layer`;
const BLUE: [number, number, number] = [37, 99, 235];

function inkPaths(page: Page) {
  return page.locator(`${NOTES_INK} g.drawing-strokes path`);
}

async function expectInkDisplayed(page: Page, count: number): Promise<void> {
  await expect(page.locator(NOTES_INK)).toBeVisible();
  await expect(inkPaths(page)).toHaveCount(count);
  await expect(page.locator(`${NOTES_INK} g.drawing-strokes`)).not.toHaveCSS("display", "none");
  await expect.poll(() => inkPaths(page).evaluateAll((paths) => paths.every((path) => {
    const style = getComputedStyle(path);
    return !!path.getAttribute("d") && style.display !== "none" && style.visibility === "visible" &&
      Number(style.opacity) > 0 && (style.fill !== "none" || (style.stroke !== "none" && parseFloat(style.strokeWidth) > 0));
  }))).toBe(true);
}

type InkAlignment = { x: number; y: number; textX: number; textY: number };

async function readInkAlignment(page: Page, target: { line: string } | { word: string }): Promise<InkAlignment | null> {
  return page.evaluate((target) => {
    const editor = document.querySelector("#todoBodyEditor .cm-editor");
    if (!editor) return null;
    let left: number;
    let top: number;
    if ("line" in target) {
      const line = Array.from(editor.querySelectorAll(".cm-line")).find((el) => el.textContent === target.line);
      if (!line || line.getClientRects().length === 0) return null;
      const bounds = line.getBoundingClientRect();
      left = bounds.left;
      top = bounds.top;
    } else {
      const view = (window as any).ScrumboyCodeMirror.EditorView.findFromDOM(editor);
      if (!view) return null;
      const start = view.state.doc.toString().indexOf(target.word);
      if (start < 0) return null;
      const rect = view.coordsAtPos(start, 1);
      if (!rect) return null;
      left = rect.left;
      top = rect.top + (rect.bottom - rect.top) * 0.8;
    }
    const svg = editor.querySelector("svg.notes-ink-layer");
    const group = svg?.querySelector("g.drawing-strokes");
    const paths = group?.querySelectorAll("path");
    const path = paths?.[0];
    if (!svg || !group || paths?.length !== 1 || !path || (svg as SVGSVGElement).dataset.layoutState !== "compatible" ||
      getComputedStyle(group).display === "none" || !path.getAttribute("d") ||
      path.getClientRects().length === 0) return null;
    const style = getComputedStyle(path);
    if (style.display === "none" || style.visibility !== "visible" || Number(style.opacity) <= 0 ||
      (style.fill === "none" && (style.stroke === "none" || !(parseFloat(style.strokeWidth) > 0)))) return null;
    const stroke = path.getBoundingClientRect();
    const origin = svg.getBoundingClientRect();
    const values = [left, top, stroke.left, stroke.top, origin.left, origin.top];
    if (!values.every(Number.isFinite) || origin.width <= 0 || origin.height <= 0) return null;
    return { x: stroke.left - left, y: stroke.top - top, textX: left - origin.left, textY: top - origin.top };
  }, target);
}

async function waitForInkAlignment(page: Page, target: { line: string } | { word: string }): Promise<InkAlignment> {
  let sample: InkAlignment | null = null;
  await expect.poll(async () => {
    sample = await readInkAlignment(page, target);
    return sample !== null;
  }).toBe(true);
  if (!sample) throw new Error("No measured visible ink alignment");
  return sample;
}

function decodePixel(png: Buffer): [number, number, number] {
  let off = 8;
  const idat: Buffer[] = [];
  while (off < png.length) {
    const len = png.readUInt32BE(off);
    const type = png.toString("ascii", off + 4, off + 8);
    if (type === "IDAT") idat.push(png.subarray(off + 8, off + 8 + len));
    off += 12 + len;
  }
  const raw = zlib.inflateSync(Buffer.concat(idat));
  return [raw[1], raw[2], raw[3]];
}

async function pixelAt(page: Page, x: number, y: number): Promise<[number, number, number]> {
  return decodePixel(await page.screenshot({ clip: { x: Math.round(x), y: Math.round(y), width: 1, height: 1 } }));
}

function isColor(px: [number, number, number], rgb: [number, number, number], tolerance = 30): boolean {
  return Math.abs(px[0] - rgb[0]) <= tolerance && Math.abs(px[1] - rgb[1]) <= tolerance && Math.abs(px[2] - rgb[2]) <= tolerance;
}

async function editorText(page: Page): Promise<string> {
  return page.evaluate(() => (window as any).ScrumboyCodeMirror.EditorView.findFromDOM(document.querySelector("#todoBodyEditor .cm-editor")).state.doc.toString());
}

async function enableNotesInk(page: Page): Promise<void> {
  const draw = page.locator("#todoBodyDrawTab");
  await expect(draw).toBeVisible();
  await expect(draw).toBeEnabled();
  if ((await draw.getAttribute("aria-pressed")) !== "true") await draw.click();
  await expect(page.locator(NOTES_INK)).toHaveClass(/notes-ink-layer--drawing/);
}

async function disableNotesInk(page: Page): Promise<void> {
  const live = page.locator("#todoBodyLiveTab");
	if ((await live.getAttribute("aria-pressed")) !== "true") await live.click();
  await expect(page.locator(NOTES_INK)).not.toHaveClass(/notes-ink-layer--drawing/);
}

async function chooseBlueThick(page: Page): Promise<void> {
  await page.locator('.notes-ink-tools__swatch[data-color="#2563eb"]').click();
  await page.locator('.notes-ink-tools__size[data-size="16"]').click();
  const sizes = page.locator(".notes-ink-tools__size");
  await expect.poll(() => sizes.evaluateAll((buttons) =>
    buttons.map((button) => getComputedStyle(button, "::before").backgroundColor),
  )).toEqual(["rgb(37, 99, 235)", "rgb(37, 99, 235)", "rgb(37, 99, 235)", "rgb(37, 99, 235)"]);
  await expect(page.locator('.notes-ink-tools__size[aria-pressed="true"]')).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
}

async function line(page: Page, x0: number, y0: number, x1: number, y1: number): Promise<void> {
  await page.mouse.move(x0, y0);
  await page.mouse.down();
  await page.mouse.move(x1, y1, { steps: 14 });
  await page.mouse.up();
}

function inkFor(title: string): { data: string } | undefined {
  return query<{ data: string }>(main, "SELECT i.data FROM todo_notes_ink i JOIN todos t ON t.id = i.todo_id WHERE t.title = ?", title)[0];
}

function inkStroke(points: number[][], id = "s1", color = "#2563eb", size = 6) {
  return { id, tool: "pen", color, size, opacity: 1, points: points.map((p) => [p[0], p[1], 0.5]), createdAt: 1 };
}

function fnvFingerprint(text: string): string {
  const bytes = new TextEncoder().encode(text.replace(/\r\n?/g, "\n"));
  let hash = 0xcbf29ce484222325n;
  for (const byte of bytes) {
    hash ^= BigInt(byte);
    hash = BigInt.asUintN(64, hash * 0x100000001b3n);
  }
  return `fnv1a64:${hash.toString(16).padStart(16, "0")}`;
}

test("0. Live and Draw share one persistent formatted editor and preserve text history", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await signIn(page);
  const body = "# Heading\n\n**bold** _italic_ ~~strike~~ `code` [link](https://example.test)\n\n- [x] task\n> quote";
  await owner.json("POST", `/api/board/${slug}/todos`, { title: "Live modes", body });
  await openStory(page, main, "Live modes");

  const editor = page.locator("#todoBodyEditor .cm-editor");
  await expect(page.locator("#todoBodyLiveTab")).toHaveAttribute("aria-pressed", "true");
  await expect(editor.locator(".cm-live-heading-1")).toBeVisible();
  await expect(editor.locator(".cm-live-strong")).toBeVisible();
  await expect(editor.locator(".cm-live-task-marker")).toContainText("☑");
  await page.evaluate(() => {
    (window as any).__liveNotesView = (window as any).ScrumboyCodeMirror.EditorView.findFromDOM(document.querySelector("#todoBodyEditor .cm-editor"));
  });

  await expect(page.locator("#todoBodyPreviewButton")).toHaveCount(0);
  await expect(page.locator("#todoBodyPreview")).toHaveCount(0);
  await editor.locator(".cm-line").first().click();
  await page.keyboard.press("Home");
  await expect(editor.locator(".cm-content")).toContainText("# Heading");
  await page.locator("#todoBodyDrawTab").click();
  await expect(page.locator(NOTES_INK)).toHaveClass(/notes-ink-layer--drawing/);
  await expect(page.locator("#todoBodyDrawTab")).toHaveAttribute("aria-pressed", "true");
	await expect(editor.locator(".cm-live-heading-1")).toBeVisible();
	await expect(editor.locator(".cm-content")).not.toContainText("# Heading");
  await expect(editor.locator(".cm-content")).toHaveAttribute("contenteditable", "false");
  await expect(page.locator(".notes-ink-tools")).toBeVisible();
  const originalTheme = await page.locator("html").getAttribute("data-theme");
  for (const theme of ["", "light"]) {
    await page.locator("html").evaluate((el, value) => el.setAttribute("data-theme", value), theme);
    for (const tool of ["pen", "highlighter", "eraser"] as const) {
      const button = page.locator(`.notes-ink-tools__tool--${tool}`);
      await button.click();
      const toolbarPaths = await button.locator("svg path").evaluateAll((paths) => paths.map((path) => path.getAttribute("d")));
      const cursor = await page.locator(NOTES_INK).evaluate((el) => getComputedStyle(el).cursor);
      const match = cursor.match(/url\("data:image\/svg\+xml,([^"]+)"\) (\d+) (\d+), crosshair/);
      expect(match).not.toBeNull();
      const image = await page.evaluate((encoded) => {
        const icon = new DOMParser().parseFromString(decodeURIComponent(encoded), "image/svg+xml").documentElement;
        return {
          paths: Array.from(icon.children).map((path) => path.getAttribute("d")),
          onlyPaths: Array.from(icon.children).every((path) => path.localName === "path"),
          fill: icon.getAttribute("fill"),
          stroke: icon.getAttribute("stroke"),
        };
      }, match![1]);
      expect(image.paths).toEqual(toolbarPaths);
      expect(image.onlyPaths).toBe(true);
      expect(image.fill).toBe("none");
      expect(image.stroke).toBe(theme === "light" ? "#111827" : "#e5e7eb");
      expect([Number(match![2]), Number(match![3])]).toEqual(tool === "pen" ? [2, 22] : tool === "highlighter" ? [3, 20] : [8, 21]);
    }
  }
  await page.locator("html").evaluate((el, value) => {
    if (value === null) el.removeAttribute("data-theme");
    else el.setAttribute("data-theme", value);
  }, originalTheme);
  await page.locator(".notes-ink-tools__tool--pen").click();
  // The SVG must own pointer input in Draw mode, so focus the underlying read-only
  // content without attempting to click through that intentional hit target.
  await editor.locator(".cm-content").focus();
  await page.keyboard.type("blocked");
  expect(await editorText(page)).toBe(body);

  for (let i = 0; i < 3; i += 1) {
    await page.locator("#todoBodyLiveTab").click();
    await page.locator("#todoBodyDrawTab").click();
    await expect(page.locator(NOTES_INK)).toHaveClass(/notes-ink-layer--drawing/);
    await expect(page.locator(".notes-ink-tools")).toBeVisible();
  }
  await page.locator("#todoBodyLiveTab").click();
  await editor.locator(".cm-line").last().click();
  await page.keyboard.press("End");
  await page.keyboard.type(" changed");
  expect(await editorText(page)).toBe(`${body} changed`);
  await page.keyboard.press(process.platform === "darwin" ? "Meta+z" : "Control+z");
  expect(await editorText(page)).toBe(body);
  expect(await page.evaluate(() =>
    (window as any).__liveNotesView === (window as any).ScrumboyCodeMirror.EditorView.findFromDOM(document.querySelector("#todoBodyEditor .cm-editor")),
  )).toBe(true);

  await page.evaluate(() => {
    document.documentElement.dataset.theme = "light";
    document.documentElement.dir = "rtl";
  });
	await page.locator("#todoBodyDrawTab").click();
	await page.locator("#todoBodyLiveTab").click();
  await expect(editor.locator(".cm-live-heading-1")).toBeVisible();
  await page.evaluate(() => {
    document.documentElement.dataset.theme = "dark";
    document.documentElement.dir = "ltr";
  });
  await page.locator("#closeTodoBtn").click();
  await expect(page.locator("#todoDialog")).toBeHidden();
});

test("1. empty Story Notes accept handwriting directly, with no drawing block, insert button, or full-screen editor", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await signIn(page);
  await owner.json("POST", `/api/board/${slug}/todos`, { title: "Blank sheet", body: "" });
  await openStory(page, main, "Blank sheet");
  await expect(page.locator("#todoInsertDrawingBtn")).toHaveCount(0);
  await enableNotesInk(page);
  await expect(page.locator(".notes-ink-tools")).toBeVisible();
  const scroller = (await page.locator(NOTES_SCROLLER).boundingBox())!;
  expect(scroller.height).toBeGreaterThan(250);
  await drawStroke(page, NOTES_SCROLLER, [0.2, 0.3], [0.7, 0.7]);
  await expect(inkPaths(page)).toHaveCount(1);
	await expect(page.locator("#todoBodyLiveTab")).toBeEnabled();
  expect(await editorText(page)).toBe("");
  await expect(page.locator(".drawing-modal")).toHaveCount(0);
  await expect(page.locator("#todoBodyEditor .todo-notes-drawing")).toHaveCount(0);
  await saveStory(page);
  expect(await storyBody("Blank sheet")).toBe("");
  const stored = JSON.parse(inkFor("Blank sheet")!.data);
	expect(stored.version).toBe(2);
	expect(stored.layout.kind).toBe("live-markdown");
  const first = stored.strokes[0].points[0];
  expect(Math.abs(first[0] - scroller.width * 0.2)).toBeLessThan(4);
  expect(Math.abs(first[1] - scroller.height * 0.3)).toBeLessThan(4);

  await page.reload();
  await openStory(page, main, "Blank sheet");
	await expect(page.locator("#todoBodyLiveTab")).toBeEnabled();
	await expect(page.locator("#todoBodyLiveTab")).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("#todoBodyDrawTab")).toBeEnabled();
	await expect(page.locator("#todoBodyWriteTab")).toHaveCount(0);
  await expect(inkPaths(page)).toHaveCount(1);
  const reopened = (await page.locator(NOTES_SCROLLER).boundingBox())!;
  const pathBox = (await inkPaths(page).first().boundingBox())!;
  expect(Math.abs(pathBox.x - (reopened.x + first[0] - stored.strokes[0].size / 2))).toBeLessThan(3);
  expect(Math.abs(pathBox.y - (reopened.y + first[1] - stored.strokes[0].size / 2))).toBeLessThan(3);
});

test("2. text stays visible under ink, modes switch without losing ink, and typing works with drawing off", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await signIn(page);
  await owner.json("POST", `/api/board/${slug}/todos`, { title: "Text and ink", body: "Alpha line\nBeta line\nGamma line" });
  await openStory(page, main, "Text and ink");
  await expect(page.locator("#todoBodyLiveTab")).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("#todoBodyDrawTab")).toBeEnabled();
  const firstLine = page.locator("#todoBodyEditor .cm-line").first();
  const blur = () => page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await enableNotesInk(page);
  await chooseBlueThick(page);
  await page.waitForTimeout(200);
  const lineBox = (await firstLine.boundingBox())!;
  await blur();
  const before = await page.screenshot({ clip: lineBox });
  await expect(page.locator(NOTES_INK)).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  const scroller = (await page.locator(NOTES_SCROLLER).boundingBox())!;
  const secondLine = (await page.locator("#todoBodyEditor .cm-line").nth(1).boundingBox())!;
  const strokeY = secondLine.y + secondLine.height / 2;
  await line(page, scroller.x + 20, strokeY, scroller.x + 220, strokeY);
  await expect(inkPaths(page)).toHaveCount(1);
  await blur();
  const after = await page.screenshot({ clip: lineBox });
  expect(Buffer.compare(before, after)).toBe(0);
  await expect(page.locator("#todoBodyEditor .cm-line").nth(1)).toBeVisible();
  expect(isColor(await pixelAt(page, scroller.x + 120, strokeY), BLUE)).toBe(true);

  await disableNotesInk(page);
	await expect(page.locator("#todoBodyLiveTab")).toHaveAttribute("aria-pressed", "true");
	await expect(page.locator("#todoBodyLiveTab")).toBeEnabled();
  await expect(inkPaths(page)).toHaveCount(1);
  await enableNotesInk(page);
  await line(page, scroller.x + 40, scroller.y + scroller.height - 60, scroller.x + 300, scroller.y + scroller.height - 50);
  await expect(inkPaths(page)).toHaveCount(2);
  const originalPaths = await inkPaths(page).evaluateAll((paths) => paths.map((path) => path.getAttribute("d")));
  const sample = await inkPaths(page).first().evaluate((path: SVGPathElement) => {
    const point = path.getPointAtLength(path.getTotalLength() / 2);
    return { x: point.x, y: point.y };
  });
  const painted = async () => {
    const screen = await page.locator(NOTES_INK).evaluate((svg: SVGSVGElement, point) => {
      const mapped = new DOMPoint(point.x, point.y).matrixTransform(svg.getScreenCTM()!);
      return { x: mapped.x, y: mapped.y };
    }, sample);
    return isColor(await pixelAt(page, screen.x, screen.y), BLUE);
  };
  await disableNotesInk(page);
  await expectInkDisplayed(page, 2);
  await expect.poll(painted).toBe(true);
  const editorOffset = () => page.locator("#todoBodyEditor").evaluate((editor) => {
    const field = editor.closest(".todo-notes-field")!;
    return editor.getBoundingClientRect().top - field.getBoundingClientRect().top;
  });
  const initialOffset = await editorOffset();
  await firstLine.click({ position: { x: lineBox.width - 2, y: lineBox.height / 2 } });
  await page.keyboard.press("End");
  await page.keyboard.type(" **typed**");
  expect(await editorText(page)).toBe("Alpha line **typed**\nBeta line\nGamma line");
  await expect(inkPaths(page)).toHaveCount(2);
  await expect(page.locator(NOTES_INK)).toHaveAttribute("data-layout-state", "incompatible");
  await expect(page.locator(".notes-ink-notice")).toBeHidden();
  await expectInkDisplayed(page, 2);
  expect(await inkPaths(page).evaluateAll((paths) => paths.map((path) => path.getAttribute("d")))).toEqual(originalPaths);
  await expect.poll(painted).toBe(true);
  expect(Math.abs(await editorOffset() - initialOffset)).toBeLessThan(1);
  await expect(page.locator("#todoBodyDrawTab")).toBeEnabled();
  await page.keyboard.press(process.platform === "darwin" ? "Meta+z" : "Control+z");
  expect(await editorText(page)).toBe("Alpha line\nBeta line\nGamma line");
  await expect(page.locator("#todoBodyDrawTab")).toBeEnabled();
  await expect(page.locator(".notes-ink-notice")).toBeHidden();
  await expectInkDisplayed(page, 2);
  expect(await inkPaths(page).evaluateAll((paths) => paths.map((path) => path.getAttribute("d")))).toEqual(originalPaths);
  await expect.poll(painted).toBe(true);
  await saveStory(page);
	expect(await storyBody("Text and ink")).toBe("Alpha line\nBeta line\nGamma line");
  expect(JSON.parse(inkFor("Text and ink")!.data).strokes).toHaveLength(2);
});

test("2a. safe appended prose preserves saved strokes and rebinds the content identity", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await signIn(page);
  const title = "Append compatible ink";
  const body = "Alpha line\nBeta line\nGamma line\nDelta line\nLast line";
  await owner.json("POST", `/api/board/${slug}/todos`, { title, body });
  await openStory(page, main, title);
  await enableNotesInk(page);
  const first = (await page.locator("#todoBodyEditor .cm-line").first().boundingBox())!;
  const scroller = (await page.locator(NOTES_SCROLLER).boundingBox())!;
  const y = first.y + first.height / 2;
  await line(page, scroller.x + 30, y - 3, scroller.x + 180, y + 3);
  await expect(inkPaths(page)).toHaveCount(1);
  await saveStory(page);
  const original = JSON.parse(inkFor(title)!.data);

  await openStory(page, main, title);
  await expect(page.locator("#todoBodyDrawTab")).toBeEnabled();
  await expectInkDisplayed(page, 1);
  const originalPath = await inkPaths(page).first().getAttribute("d");
  await page.locator("#todoBodyEditor .cm-line").last().click();
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  await page.keyboard.type("More text");
  const appended = body + "\nMore text";
  expect(await editorText(page)).toBe(appended);
  await expect(page.locator("#todoBodyDrawTab")).toBeEnabled();
  await expectInkDisplayed(page, 1);
  expect(await inkPaths(page).first().getAttribute("d")).toBe(originalPath);

  await page.keyboard.press(process.platform === "darwin" ? "Meta+z" : "Control+z");
  if (await editorText(page) !== body) {
    await page.keyboard.press(process.platform === "darwin" ? "Meta+z" : "Control+z");
  }
  expect(await editorText(page)).toBe(body);
  await expectInkDisplayed(page, 1);
  await page.locator("#todoBodyEditor .cm-line").last().click();
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  await page.keyboard.type("More text");
  expect(await editorText(page)).toBe(appended);
  await expect(page.locator("#todoBodyDrawTab")).toBeEnabled();
  await saveStory(page);
  const saved = JSON.parse(inkFor(title)!.data);
  expect(await storyBody(title)).toBe(appended);
  expect(saved.strokes).toEqual(original.strokes);
  expect(saved.layout.contentFingerprint).toBe(fnvFingerprint(appended));
  expect(saved.layout.revision).toBe(original.layout.revision);
  await openStory(page, main, title);
  await expectInkDisplayed(page, 1);
  await expect(page.locator("#todoBodyDrawTab")).toBeEnabled();
  expect(await inkPaths(page).first().getAttribute("d")).toBe(originalPath);
});

test("2b. incompatible handwriting stays editable without clearing, and cancelled edits preserve stored ink", async ({ page }) => {
  await signIn(page);
  await owner.json("POST", `/api/board/${slug}/todos`, { title: "Recover retained ink", body: "Original geometry" });
  await openStory(page, main, "Recover retained ink");
  await enableNotesInk(page);
  await drawStroke(page, NOTES_SCROLLER, [0.2, 0.3], [0.65, 0.4]);
  await saveStory(page);
  const originalInk = inkFor("Recover retained ink")!.data;

  await openStory(page, main, "Recover retained ink");
  await disableNotesInk(page);
  await page.locator("#todoBodyEditor .cm-content").click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type(" changed");
  await saveStory(page);
  expect(await storyBody("Recover retained ink")).toBe("Original geometry changed");
  expect(inkFor("Recover retained ink")!.data).toBe(originalInk);

  await openStory(page, main, "Recover retained ink");
  await expect(page.locator(NOTES_INK)).toHaveAttribute("data-layout-state", "incompatible");
  await expect(page.locator(".notes-ink-notice")).toBeHidden();
  await expectInkDisplayed(page, 1);
  await expect(page.locator(".notes-ink-notice__clear")).toHaveCount(0);
  await enableNotesInk(page);
  await expect(page.locator(".notes-ink-tools")).toBeVisible();
  await expectInkDisplayed(page, 1);
  await page.locator(".notes-ink-tools__clear").click();
  await expect(inkPaths(page)).toHaveCount(0);
  await page.locator(".notes-ink-tools__undo").click();
  await expectInkDisplayed(page, 1);
  await drawStroke(page, NOTES_SCROLLER, [0.25, 0.35], [0.7, 0.45]);
  await expectInkDisplayed(page, 2);
  await page.locator("#closeTodoBtn").click();
  await page.locator("#confirmDialogConfirm").click();
  await expect(page.locator("#todoDialog")).toBeHidden();
  expect(inkFor("Recover retained ink")!.data).toBe(originalInk);

  await openStory(page, main, "Recover retained ink");
  await enableNotesInk(page);
  await drawStroke(page, NOTES_SCROLLER, [0.25, 0.35], [0.7, 0.45]);
  await expectInkDisplayed(page, 2);
  await saveStory(page);
  const replacement = JSON.parse(inkFor("Recover retained ink")!.data);
  expect(replacement.version).toBe(2);
  expect(replacement.strokes).toHaveLength(2);
  expect(replacement.strokes[0]).toEqual(JSON.parse(originalInk).strokes[0]);
  expect(replacement.layout.contentFingerprint).toBe(fnvFingerprint("Original geometry changed"));
});

test("3. long Notes scroll with ink attached to document coordinates", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await signIn(page);
  const body = Array.from({ length: 90 }, (_, i) => `Line ${i + 1}`).join("\n");
  await owner.json("POST", `/api/board/${slug}/todos`, { title: "Long scroll", body });
  await openStory(page, main, "Long scroll");
  await enableNotesInk(page);
  const scroller = page.locator(NOTES_SCROLLER);
  const box = (await scroller.boundingBox())!;
  await line(page, box.x + 40, box.y + 60, box.x + 260, box.y + 70);
  const top = (await inkPaths(page).first().boundingBox())!;
  await scroller.evaluate((el) => {
    el.scrollTop = 300;
  });
  await page.waitForTimeout(100);
  const scrolled = (await inkPaths(page).first().boundingBox())!;
  expect(Math.abs(top.y - scrolled.y - 300)).toBeLessThan(2);
  await line(page, box.x + 40, box.y + 100, box.x + 260, box.y + 110);
  await saveStory(page);
  const stored = JSON.parse(inkFor("Long scroll")!.data);
  expect(stored.strokes).toHaveLength(2);
  expect(stored.strokes[1].points[0][1]).toBeGreaterThan(380);
  expect(stored.strokes[0].points[0][1]).toBeLessThan(80);
	expect(stored.version).toBe(2);
	expect(stored.layout.reference.height).toBeGreaterThan(400);
});

test("4. handwriting draws over embedded images", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await signIn(page);
  const asset = await uploadImage(main, "sketch.png", makePng(320, 200, 3));
  await owner.json("POST", `/api/board/${slug}/todos`, { title: "Image sketch", body: `Before\n\n![shot](${asset})\n\nAfter` });
  await openStory(page, main, "Image sketch");
  const img = page.locator("#todoBodyEditor .todo-notes-image img").first();
  await expect.poll(() => img.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth > 0)).toBe(true);
  await enableNotesInk(page);
  await chooseBlueThick(page);
  await page.waitForTimeout(200);
  const imgBox = (await img.boundingBox())!;
  const y = imgBox.y + imgBox.height / 2;
  await line(page, imgBox.x - 6, y, imgBox.x + imgBox.width + 20, y);
  await expect(inkPaths(page)).toHaveCount(1);
  expect(isColor(await pixelAt(page, imgBox.x + imgBox.width / 2, y), BLUE)).toBe(true);
  await saveStory(page);
	const storedImageInk = JSON.parse(inkFor("Image sketch")!.data);
	expect(storedImageInk.version).toBe(2);
	expect(storedImageInk.layout.kind).toBe("live-markdown");
	expect(storedImageInk.strokes).toHaveLength(1);
  expect(await storyBody("Image sketch")).toBe(`Before\n\n![shot](${asset})\n\nAfter`);
});

test("5. cancelling a Story edit persists no ink", async ({ page }) => {
  await signIn(page);
  await owner.json("POST", `/api/board/${slug}/todos`, { title: "Cancel me", body: "draft" });
  await openStory(page, main, "Cancel me");
  await enableNotesInk(page);
  await drawStroke(page, NOTES_SCROLLER, [0.2, 0.5], [0.6, 0.6]);
  await expect(inkPaths(page)).toHaveCount(1);
  await page.locator("#closeTodoBtn").click();
  await page.locator("#confirmDialogConfirm").click();
  await expect(page.locator("#todoDialog")).toBeHidden();
  expect(inkFor("Cancel me")).toBeUndefined();
  await openStory(page, main, "Cancel me");
  await expect(page.locator("#todoBodyDrawTab")).toBeEnabled();
  await expect(inkPaths(page)).toHaveCount(0);
});

test("6. a failed Save leaves both the notes text and the ink unchanged", async ({ page }) => {
  await signIn(page);
  await owner.json("POST", `/api/board/${slug}/todos`, {
    title: "Failing save",
    body: "original",
    notesInk: { version: 1, width: 600, height: 200, strokes: [inkStroke([[20, 20], [200, 40]])] },
  });
  const beforeInk = inkFor("Failing save")!.data;
  await openStory(page, main, "Failing save");
  await expect(inkPaths(page)).toHaveCount(1);
  await enableNotesInk(page);
  await drawStroke(page, NOTES_SCROLLER, [0.2, 0.6], [0.7, 0.7]);
  await disableNotesInk(page);
  await page.locator("#todoBodyEditor .cm-line").first().click();
  await page.keyboard.press("End");
  await page.keyboard.type(" changed");
  await page.route(`**/api/board/${slug}/todos/*`, async (route) => {
    if (route.request().method() !== "PATCH") return route.continue();
    const payload = JSON.parse(route.request().postData() ?? "{}");
    payload.notesInk.replace.document.strokes[0].color = "url(#x)";
    await route.continue({ postData: JSON.stringify(payload) });
  });
  const [failed] = await Promise.all([
    page.waitForResponse((r) => r.request().method() === "PATCH" && r.url().includes("/todos/"), { timeout: 15_000 }),
    page.locator("#saveTodoBtn").click(),
  ]);
  expect(failed.status()).toBe(400);
  await expect(page.locator("#todoDialog")).toBeVisible();
  expect(await storyBody("Failing save")).toBe("original");
  expect(inkFor("Failing save")!.data).toBe(beforeInk);
  await page.unroute(`**/api/board/${slug}/todos/*`);
  await saveStory(page);
  expect(await storyBody("Failing save")).toBe("original changed");
  const saved = JSON.parse(inkFor("Failing save")!.data);
  expect(saved.version).toBe(2);
  expect(saved.layout.contentFingerprint).toBe(fnvFingerprint("original changed"));
  expect(saved.strokes).toHaveLength(2);
  expect(saved.strokes[0]).toEqual(JSON.parse(beforeInk).strokes[0]);
});

test("6b. failed drawing hydration locks Draw and prevents a text-only overwrite", async ({ page }) => {
  await signIn(page);
  await owner.json("POST", `/api/board/${slug}/todos`, {
    title: "Hydration lock",
    body: "protected",
    notesInk: { version: 1, width: 600, height: 200, strokes: [inkStroke([[20, 20], [200, 40]])] },
  });
  await page.route(`**/api/board/${slug}/todos/*/drawings`, (route) => route.abort("failed"));
  await openStory(page, main, "Hydration lock");
  await expect(page.locator("#todoBodyDrawTab")).toBeDisabled();
  await expect(page.locator(".notes-ink-tools")).toBeHidden();
  await page.locator("#todoTitle").fill("Hydration lock changed");
  await page.locator("#saveTodoBtn").click();
  await expect(page.locator("#todoDialog")).toBeVisible();
  expect(await storyBody("Hydration lock")).toBe("protected");
  await page.unroute(`**/api/board/${slug}/todos/*/drawings`);
  await page.locator("#closeTodoBtn").click();
  await page.locator("#confirmDialogConfirm").click();
  await expect(page.locator("#todoDialog")).toBeHidden();
});

test("7. read-only members and public visitors see the ink without drawing controls", async ({ page, browser }) => {
  await owner.json("POST", `/api/board/${slug}/todos`, {
    title: "Shared ink",
    body: "Public notes line",
    notesInk: { version: 1, width: 600, height: 200, strokes: [inkStroke([[20, 30], [260, 60]])] },
  });
  const viewerContext = await browser.newContext();
  await viewerContext.addCookies(toBrowserCookies(viewer.cookies()));
  const viewerPage = await viewerContext.newPage();
  await openStory(viewerPage, main, "Shared ink");
  await expect(viewerPage.locator(`${NOTES_INK} g.drawing-strokes path`)).toHaveCount(1);
  await expect(viewerPage.locator("#todoBodyDrawTab")).toBeDisabled();
  await expect(viewerPage.locator("#todoBodyToggle")).toBeHidden();
  await expect(viewerPage.locator(".notes-ink-tools")).toBeHidden();
  await expect(viewerPage.locator(".notes-ink-notice__clear").filter({ visible: true })).toHaveCount(0);
  await expect(viewerPage.locator(NOTES_INK)).not.toHaveClass(/notes-ink-layer--drawing/);
  await expect(viewerPage.locator("#todoBodyEditor .cm-content")).toHaveAttribute("contenteditable", "false");
  await viewerContext.close();

  setPublication(main, slug, true);
  const anon = await browser.newContext();
  const pub = await anon.newPage();
  await pub.goto(`${main.url}/${slug}`);
  await pub.locator("[data-public-local-id]", { hasText: "Shared ink" }).click();
  const surface = pub.locator("#publicTodoDialog .public-todo__notes--surface");
  await expect(surface.locator("svg.notes-ink-layer g.drawing-strokes path")).toHaveCount(1);
  await expect(surface.locator(".cm-content")).toContainText("Public notes line");
  await expect(pub.locator("#publicTodoDialog .notes-ink-tools")).toHaveCount(0);
  await expect(surface.locator("svg.notes-ink-layer")).not.toHaveClass(/notes-ink-layer--drawing/);
  await expect(surface.locator(".cm-content")).toHaveAttribute("contenteditable", "false");
  await anon.close();
  setPublication(main, slug, false);
});

test("8. archive export and import restore Notes ink on the imported stories", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await signIn(page);
  const textBody = "Alpha line\nBeta line\nGamma line";
  await owner.json("POST", `/api/board/${slug}/todos`, { title: "Text and ink", body: textBody });
  await openStory(page, main, "Text and ink");
  await enableNotesInk(page);
  await drawStroke(page, NOTES_SCROLLER, [0.15, 0.2], [0.5, 0.25]);
  await drawStroke(page, NOTES_SCROLLER, [0.2, 0.4], [0.6, 0.45]);
  await expect(inkPaths(page)).toHaveCount(2);
  await saveStory(page);
  expect(JSON.parse(inkFor("Text and ink")!.data).version).toBe(2);
  const asset = await uploadImage(main, "archive-sketch.png", makePng(320, 200, 3));
  await owner.json("POST", `/api/board/${slug}/todos`, { title: "Image sketch", body: `Before\n\n![shot](${asset})\n\nAfter` });
  await openStory(page, main, "Image sketch");
  const image = page.locator("#todoBodyEditor .todo-notes-image img").first();
  await expect.poll(() => image.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth > 0)).toBe(true);
  await enableNotesInk(page);
  await chooseBlueThick(page);
  const imageBox = (await image.boundingBox())!;
  await line(page, imageBox.x - 6, imageBox.y + imageBox.height / 2, imageBox.x + imageBox.width + 20, imageBox.y + imageBox.height / 2);
  await expect(inkPaths(page)).toHaveCount(1);
  await saveStory(page);
  const staleOriginalBody = "Archive identity before a text-only edit";
  const staleChangedBody = `${staleOriginalBody}\n\nAppended after handwriting was saved.`;
  const stale = await owner.json<{ localId: number }>("POST", `/api/board/${slug}/todos`, {
    title: "Stale archive ink",
    body: staleOriginalBody,
    notesInk: {
      version: 2,
      layout: {
        kind: "live-markdown",
        revision: 1,
        contentFingerprint: fnvFingerprint(staleOriginalBody),
        reference: { width: 640, height: 300, lineCount: 1, geometryFingerprint: "fnv1a64:0123456789abcdef" },
      },
      strokes: [inkStroke([[20, 30], [260, 60]])],
    },
  });
  await owner.json("PATCH", `/api/board/${slug}/todos/${stale.localId}`, {
    title: "Stale archive ink", body: staleChangedBody, tags: [], assigneeUserId: null,
  });
  const exported = await fetch(`${main.url}/api/backup/export`, { headers: { Cookie: owner.cookieHeader() } });
  expect(exported.status).toBe(200);
  expect(exported.headers.get("content-type")).toBe("application/zip");
  const archive = Buffer.from(await exported.arrayBuffer());
  const form = new FormData();
  form.append("importMode", "copy");
  form.append("archive", new Blob([archive], { type: "application/zip" }), "backup.sbz");
  const imported = await fetch(`${main.url}/api/backup/import`, { method: "POST", headers: { "X-Scrumboy": "1", Cookie: owner.cookieHeader() }, body: form });
  expect(imported.status).toBe(200);
  const rows = query<{ slug: string; data: string }>(main, "SELECT p.slug, i.data FROM todo_notes_ink i JOIN todos t ON t.id = i.todo_id JOIN projects p ON p.id = t.project_id WHERE t.title = 'Text and ink'");
  expect(rows.length).toBe(2);
  const copy = rows.find((r) => r.slug !== slug)!;
  expect(JSON.parse(copy.data).strokes).toHaveLength(2);
  const staleRows = query<{ slug: string; body: string; data: string }>(main,
    "SELECT p.slug, t.body, i.data FROM todo_notes_ink i JOIN todos t ON t.id = i.todo_id JOIN projects p ON p.id = t.project_id WHERE t.title = 'Stale archive ink' ORDER BY p.slug",
  );
  expect(staleRows).toHaveLength(2);
  for (const row of staleRows) {
    const restored = JSON.parse(row.data);
    expect(row.body).toBe(staleChangedBody);
    expect(restored.layout.contentFingerprint).toBe(fnvFingerprint(staleOriginalBody));
    expect(restored.layout.contentFingerprint).not.toBe(fnvFingerprint(row.body));
  }
  await page.goto(`${main.url}/${copy.slug}`);
  await page.locator(".card[data-todo-local-id]", { hasText: "Text and ink" }).first().click();
  await expect(page.locator(`${NOTES_INK} g.drawing-strokes path`)).toHaveCount(2);
	await page.goto(`${main.url}/${copy.slug}`);
	await page.locator(".card[data-todo-local-id]", { hasText: "Stale archive ink" }).first().click();
	await expect(page.locator(NOTES_INK)).toHaveAttribute("data-layout-state", "incompatible");
	await expectInkDisplayed(page, 1);
	await expect(page.locator(".notes-ink-notice")).toBeHidden();
	await expect(page.locator(".notes-ink-notice__clear")).toHaveCount(0);
	await expect(page.locator("#todoBodyDrawTab")).toBeEnabled();
	await page.goto(`${main.url}/${copy.slug}`);
	await page.locator(".card[data-todo-local-id]", { hasText: "Image sketch" }).first().click();
	const importedImage = page.locator("#todoBodyEditor .todo-notes-image img").first();
	await expect.poll(() => importedImage.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth > 0)).toBe(true);
	const importedImageRow = query<{ body: string; data: string }>(main,
	  "SELECT t.body, i.data FROM todo_notes_ink i JOIN todos t ON t.id = i.todo_id JOIN projects p ON p.id = t.project_id WHERE p.slug = ? AND t.title = 'Image sketch'",
	  copy.slug,
	)[0];
	const importedImageDoc = JSON.parse(importedImageRow.data);
	expect(importedImageDoc.layout.contentFingerprint).toBe(fnvFingerprint(importedImageRow.body));
	expect(importedImageDoc.layout.revision).toBe(5);
	expect(importedImageDoc.layout.reference.geometryFingerprint).toMatch(/^fnv1a64:[0-9a-f]{16}$/);
	await expectInkDisplayed(page, 1);
	await expect(page.locator(".notes-ink-notice")).toBeHidden();
	const importedInkGeometry = await page.evaluate(() => {
	  const svg = document.querySelector<SVGSVGElement>("#todoBodyEditor svg.notes-ink-layer")!;
	  const group = svg.querySelector<SVGGElement>("g.drawing-strokes")!;
	  const path = group.querySelector<SVGPathElement>("path")!;
	  const pathRect = path.getBoundingClientRect();
	  const svgRect = svg.getBoundingClientRect();
	  return {
		groupDisplay: group.style.display,
		svgHeight: Number(svg.getAttribute("height")),
		svgRect: { top: svgRect.top, bottom: svgRect.bottom, height: svgRect.height },
		pathRect: { left: pathRect.left, right: pathRect.right, top: pathRect.top, bottom: pathRect.bottom, width: pathRect.width, height: pathRect.height },
		notice: document.querySelector<HTMLElement>(".notes-ink-notice__message")?.textContent ?? "",
		noticeHidden: document.querySelector<HTMLElement>(".notes-ink-notice")?.hidden,
	  };
	});
	expect(importedInkGeometry.groupDisplay).not.toBe("none");
	expect(importedInkGeometry.notice).toBe("");
	expect(importedInkGeometry.noticeHidden).toBe(true);
	expect(importedInkGeometry.pathRect.width).toBeGreaterThan(300);
	expect(importedInkGeometry.pathRect.top).toBeGreaterThanOrEqual(importedInkGeometry.svgRect.top);
	expect(importedInkGeometry.pathRect.bottom).toBeLessThanOrEqual(importedInkGeometry.svgRect.bottom);
	const importedStrokePixel = await pixelAt(page,
	  (importedInkGeometry.pathRect.left + importedInkGeometry.pathRect.right) / 2,
	  (importedInkGeometry.pathRect.top + importedInkGeometry.pathRect.bottom) / 2,
	);
	expect(isColor(importedStrokePixel, BLUE)).toBe(true);
});

async function createAnnotatedStory(): Promise<void> {
  const asset = await uploadImage(main, "legacy.png", makePng(300, 200, 4));
  const a = "drw_legacyaaaa01";
  const b = "drw_legacybbbb02";
  const doc = (color: string) => ({ version: 1, width: 300, height: 200, strokes: [inkStroke([[10, 10], [200, 150]], "x1", color, 4)] });
  await owner.json("POST", `/api/board/${slug}/todos`, {
    title: "Annotated",
    body: `![shot|draw:${a}|300](${asset})\n\n![Sketch|draw:${b}](/api/board/${slug}/drawings/${b})`,
    drawings: { [a]: doc("#e11d48"), [b]: doc("#16a34a") },
    notesInk: { version: 1, width: 600, height: 300, strokes: [inkStroke([[30, 30], [300, 60]])] },
  });
}

test("9. stored image annotations and standalone drawings still render, with no editing entry points", async ({ page }) => {
  await signIn(page);
  await createAnnotatedStory();
  await openStory(page, main, "Annotated");
  await expect(page.locator("#todoBodyEditor svg.todo-notes-image__annotation-layer path")).toHaveCount(1);
  await expect(page.locator("#todoBodyEditor .todo-notes-drawing svg path")).toHaveCount(1);
  await expect(inkPaths(page)).toHaveCount(1);
  await expect(page.locator("#todoBodyEditor .todo-notes-image__btn--draw")).toHaveCount(0);
  await expect(page.locator("#todoInsertDrawingBtn")).toHaveCount(0);
  await page.locator("#todoBodyEditor .todo-notes-drawing").dblclick();
  await expect(page.locator(".drawing-modal")).toHaveCount(0);
});

test("9a. legacy handwriting opens in Live and upgrades only on an intentional drawing edit", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await signIn(page);
  const title = "Legacy live ink";
  const body = "## Heading\n\nOriginal **formatted** notes";
  await owner.json("POST", `/api/board/${slug}/todos`, {
    title, body, notesInk: { version: 1, width: 600, height: 300, strokes: [inkStroke([[30, 30], [300, 60]])] },
  });
  const stored = inkFor(title)!.data;
  await openStory(page, main, title);
  await expect(page.locator("#todoBodyLiveTab")).toHaveAttribute("data-i18n-text", "todo.notes.live");
  await expect(page.locator("#todoBodyDrawTab")).toBeEnabled();
  await expectInkDisplayed(page, 1);
  await saveStory(page);
  expect(inkFor(title)!.data).toBe(stored);
  await openStory(page, main, title);
  const content = page.locator("#todoBodyEditor .cm-content");
  await content.evaluate((el, b64) => {
    const bounds = el.getBoundingClientRect();
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const transfer = new DataTransfer();
    transfer.items.add(new File([bytes], "legacy-drop.png", { type: "image/png" }));
    el.dispatchEvent(new DragEvent("drop", {
      dataTransfer: transfer, bubbles: true, cancelable: true,
      clientX: bounds.left + 10, clientY: bounds.top + bounds.height / 2,
    }));
  }, makePng(40, 30, 3).toString("base64"));
  const image = page.locator("#todoBodyEditor .todo-notes-image img");
  await expect(image).toHaveCount(1);
  await expect.poll(() => image.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth > 0)).toBe(true);
  await expect(page.locator("#saveTodoBtn")).toBeEnabled();
  await saveStory(page);
  expect(inkFor(title)!.data).toBe(stored);
  const editedBody = await storyBody(title);
  expect(editedBody).toContain("![");
  await openStory(page, main, title);
  await enableNotesInk(page);
  await drawStroke(page, NOTES_SCROLLER, [0.15, 0.3], [0.5, 0.4]);
  await expectInkDisplayed(page, 2);
  await saveStory(page);
  const updated = JSON.parse(inkFor(title)!.data);
  expect(updated.version).toBe(2);
  expect(updated.layout.kind).toBe("live-markdown");
  expect(updated.layout.contentFingerprint).toBe(fnvFingerprint(editedBody));
  expect(updated.strokes[0]).toEqual(JSON.parse(stored).strokes[0]);
  await openStory(page, main, title);
  await expect(page.locator("#todoBodyLiveTab")).toHaveAttribute("data-i18n-text", "todo.notes.live");
  await expectInkDisplayed(page, 2);
  await expect(page.locator("#todoBodyDrawTab")).toBeEnabled();
  await page.locator("#closeTodoBtn").click();
});

test("10. mobile viewport (simulated touch): Notes handwriting works with touch-sized controls", async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  await context.addCookies(toBrowserCookies(owner.cookies()));
  const page = await context.newPage();
  await owner.json("POST", `/api/board/${slug}/todos`, {
    title: "Phone notes", body: "Short",
    notesInk: { version: 2, layout: {
      kind: "live-markdown", revision: 5, contentFingerprint: fnvFingerprint("Short"),
      reference: { width: 685, height: 300, lineCount: 1, geometryFingerprint: "fnv1a64:0123456789abcdef" },
    }, strokes: [inkStroke([[20, 20], [200, 40]])] },
  });
  const original = inkFor("Phone notes")!.data;
  await page.goto(`${main.url}/${slug}`);
  await page.locator(".card[data-todo-local-id]", { hasText: "Phone notes" }).first().click();
  await expect(page.locator("#todoDialog")).toBeVisible();
  const toggle = page.locator("#todoBodyDrawTab");
  await expect(toggle).toBeEnabled();
  const toggleBox = (await toggle.boundingBox())!;
  expect(toggleBox.width).toBeGreaterThanOrEqual(40);
  await expect(page.locator(NOTES_INK)).toHaveAttribute("data-layout-state", "incompatible");
  await expect(page.locator(".notes-ink-notice__clear")).toHaveCount(0);
  await expectInkDisplayed(page, 1);
  await toggle.tap();
  await expect(page.locator(NOTES_INK)).toHaveClass(/notes-ink-layer--drawing/);
  await expect(page.locator(NOTES_INK)).toHaveCSS("touch-action", "none");
  const toolbar = page.locator(".notes-ink-tools");
  await expect(toolbar).toHaveCSS("display", "grid");
  await expect(toolbar.locator(".notes-ink-tools__tool--pen")).toBeEnabled();
  await page.locator(NOTES_INK).evaluate((el) => {
    const r = el.getBoundingClientRect();
    const fire = (type: string, x: number, y: number) =>
      el.dispatchEvent(new PointerEvent(type, { pointerId: 21, pointerType: "touch", isPrimary: true, clientX: r.left + x, clientY: r.top + y, bubbles: true, cancelable: true }));
    fire("pointerdown", 30, 60);
    for (let i = 1; i <= 10; i += 1) fire("pointermove", 30 + i * 15, 60 + i * 6);
    fire("pointerup", 180, 120);
  });
  await expect(inkPaths(page)).toHaveCount(2);
  await saveStory(page);
  const stored = inkFor("Phone notes")!.data;
  const saved = JSON.parse(stored);
  expect(saved.strokes).toHaveLength(2);
  expect(saved.strokes[0]).toEqual(JSON.parse(original).strokes[0]);
  await openStory(page, main, "Phone notes");
  await enableNotesInk(page);
  const primary = ["pen", "highlighter", "eraser", "2", "4", "8", "16"];
  const secondary = ["#e11d48", "#f59e0b", "#16a34a", "#2563eb", "#7c3aed", "#111827", "#ffffff", "undo", "redo", "clear"];
  for (const width of [320, 360, 390, 430, 767]) {
    await page.setViewportSize({ width, height: 844 });
    await expect(toolbar).toHaveCSS("display", "grid");
    await expect.poll(() => toolbar.evaluate((el) => {
      const bounds = el.getBoundingClientRect();
      const controls = Array.from(el.querySelectorAll<HTMLButtonElement>(":scope > .notes-ink-tools__btn")).map((button) => {
        const rect = button.getBoundingClientRect();
        const name = button.dataset.color ?? button.dataset.size ??
          Array.from(button.classList).find((cls) => cls.startsWith("notes-ink-tools__tool--"))?.split("--")[1] ??
          (["undo", "redo", "clear"].find((action) => button.classList.contains("notes-ink-tools__" + action)) ?? "");
        return { name, left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom, width: rect.width, height: rect.height };
      });
      const rows: typeof controls[] = [];
      for (const control of controls.sort((a, b) => a.top - b.top || a.left - b.left)) {
        const row = rows.find((items) => Math.abs(items[0].top - control.top) < 1);
        if (row) row.push(control);
        else rows.push([control]);
      }
      for (const row of rows) row.sort((a, b) => a.left - b.left);
      return {
        rows: rows.map((row) => row.map((control) => control.name)),
        circular: controls.every((control) => control.width > 0 && Math.abs(control.width - control.height) < 1),
        withinToolbar: controls.every((control) => control.left >= bounds.left - 1 && control.right <= bounds.right + 1),
        noOverlap: rows.every((row, index) =>
          row.every((control, i) => i === 0 || control.left >= row[i - 1].right - 0.5) &&
          (index === 0 || row[0].top >= Math.max(...rows[index - 1].map((control) => control.bottom)) - 0.5)),
        smallerSecondRow: rows.length === 2 && Math.max(...rows[1].map((control) => control.width)) < Math.min(...rows[0].map((control) => control.width)),
      };
    }), { message: `Mobile Notes toolbar at ${width}px` }).toEqual({
      rows: [primary, secondary], circular: true, withinToolbar: true, noOverlap: true, smallerSecondRow: true,
    });
  }
  for (const width of [768, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    await expect(toolbar).toHaveCSS("display", "flex");
    await expect(toolbar.locator(".notes-ink-tools__tool--pen")).toHaveCSS("min-width", "40px");
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(toolbar).toHaveCSS("display", "grid");
  await expect(page.locator(NOTES_INK)).toHaveClass(/notes-ink-layer--drawing/);
  await expectInkDisplayed(page, 2);
  await page.locator("#closeTodoBtn").click();
  await expect(page.locator("#todoDialog")).toBeHidden();
  expect(inkFor("Phone notes")!.data).toBe(stored);
  await context.close();
});

test("11. Wall ink stays above every kind of card and connector", async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await signIn(page);
  const board = await owner.json<{ slug: string }>("POST", "/api/projects", { name: "Layer Board" });
  const story = await owner.json<{ localId: number }>("POST", `/api/board/${board.slug}/todos`, { title: "Pinned card" });
  const note = (x: number, text: string) => owner.json<{ id: string }>("POST", `/api/board/${board.slug}/wall/notes`, { x, y: 120, width: 180, height: 140, color: "#ffd966", text });
  const plain = await note(60, "plain");
  const selected = await note(320, "selected");
  const dragged = await note(900, "dragged");
  await owner.json("POST", `/api/board/${board.slug}/wall/stories`, { localId: story.localId, x: 580, y: 120 });
  await owner.json("POST", `/api/board/${board.slug}/wall/edges`, { from: plain.id, to: selected.id });
  await page.goto(`${main.url}/${board.slug}`);
  await page.locator("#wallBtn").click();
  await expect(page.locator("#wallDialog")).toBeVisible();
  const noteEl = (id: string) => page.locator(`.wall-note[data-note-id="${id}"]`);
  await expect(noteEl(plain.id)).toBeVisible();
  await noteEl(selected.id).click({ modifiers: ["Control"] });
  await expect(noteEl(selected.id)).toHaveClass(/wall-note--selected/);
  await page.locator(".wall-story").first().focus();
  await noteEl(dragged.id).evaluate((el) => el.classList.add("wall-note--dragging"));
  await page.locator(".wall-draw-toggle-btn").click();
  await page.locator('.wall-draw-palette__swatch[data-color="#2563eb"]').click();
  await page.locator('.wall-draw-palette__size[data-size="16"]').click();
  const plainBox = (await noteEl(plain.id).boundingBox())!;
  const y = plainBox.y + plainBox.height / 2;
  const draggedBox = (await noteEl(dragged.id).boundingBox())!;
  const commit = page.waitForResponse((r) => r.url().endsWith(`/api/board/${board.slug}/wall/drawings`) && r.request().method() === "POST");
  await line(page, plainBox.x - 30, y, draggedBox.x + draggedBox.width + 30, y);
  expect((await commit).status()).toBe(200);
  const selectedBox = (await noteEl(selected.id).boundingBox())!;
  const storyBox = (await page.locator(".wall-story").first().boundingBox())!;
  const samples: Array<[string, number]> = [
    ["plain note", plainBox.x + plainBox.width / 2],
    ["connector between notes", (plainBox.x + plainBox.width + selectedBox.x) / 2],
    ["selected note", selectedBox.x + selectedBox.width / 2],
    ["focused story card", storyBox.x + storyBox.width / 2],
    ["dragged note", draggedBox.x + draggedBox.width / 2],
  ];
  for (const [name, x] of samples) {
    const px = await pixelAt(page, x, y);
    expect(isColor(px, BLUE), `${name} pixel ${px.join(",")}`).toBe(true);
  }
  const before = await pixelAt(page, storyBox.x + storyBox.width / 2, y);
  await page.locator(".wall-draw-toggle-btn").click();
  await page.mouse.move(storyBox.x + storyBox.width / 2, y);
  expect(await pixelAt(page, storyBox.x + storyBox.width / 2, y)).toEqual(before);
  const closeBox = (await page.locator("#closeWallBtn").boundingBox())!;
  const topAtClose = await page.evaluate(([cx, cy]) => document.elementFromPoint(cx, cy)?.id ?? "", [closeBox.x + closeBox.width / 2, closeBox.y + closeBox.height / 2]);
  expect(topAtClose).toBe("closeWallBtn");
});

test("12. Wall: draw, keep alignment through zoom, erase, and keep note interactions", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await signIn(page);
  await page.goto(`${main.url}/${slug}`);
  await page.locator("#wallBtn").click();
  await expect(page.locator("#wallDialog")).toBeVisible();
  await page.locator(".wall-draw-toggle-btn").click();
  await expect(page.locator(".wall-draw-capture")).toBeVisible();
  const originalTheme = await page.locator("html").getAttribute("data-theme");
  try {
    for (const theme of ["", "light"]) {
      await page.locator("html").evaluate((el, value) => el.setAttribute("data-theme", value), theme);
      for (const [tool, x, y] of [["pen", 2, 22], ["highlighter", 3, 20], ["eraser", 8, 21]] as const) {
        const button = page.locator(".wall-draw-palette__tool--" + tool);
        await button.click();
        const toolbarPaths = await button.locator("svg path").evaluateAll((paths) => paths.map((path) => path.getAttribute("d")));
        const cursor = await page.locator(".wall-draw-capture").evaluate((el) => getComputedStyle(el).cursor);
        const match = cursor.match(/url\("data:image\/svg\+xml,([^"]+)"\) (\d+) (\d+), crosshair/);
        expect(match).not.toBeNull();
        const image = await page.evaluate((encoded) => {
          const icon = new DOMParser().parseFromString(decodeURIComponent(encoded), "image/svg+xml").documentElement;
          return {
            paths: Array.from(icon.children).map((path) => path.getAttribute("d")),
            stroke: icon.getAttribute("stroke"),
            fill: icon.getAttribute("fill"),
          };
        }, match![1]);
        expect(image.paths).toEqual(toolbarPaths);
        expect(image.stroke).toBe("#e5e7eb");
        expect(image.fill).toBe("none");
        expect([Number(match![2]), Number(match![3])]).toEqual([x, y]);
      }
    }
  } finally {
    await page.locator("html").evaluate((el, value) => {
      if (value === null) el.removeAttribute("data-theme");
      else el.setAttribute("data-theme", value);
    }, originalTheme);
  }
  await page.locator(".wall-draw-palette__tool--pen").click();
  const commit = page.waitForResponse((r) => r.url().endsWith("/wall/drawings") && r.request().method() === "POST");
  await drawStroke(page, ".wall-draw-capture", [0.3, 0.4], [0.5, 0.45]);
  expect((await commit).status()).toBe(200);
  const path = page.locator("#wallDrawingOverlay .wall-drawing-layer path");
  await expect(path).toHaveCount(1);
  const surface = (await page.locator("#wallSurface").boundingBox())!;
  const before = (await path.boundingBox())!;
  await page.mouse.move(surface.x + surface.width / 2, surface.y + surface.height / 2);
  await page.mouse.wheel(0, 120);
  await page.waitForTimeout(200);
  const panned = (await path.boundingBox())!;
  expect(Math.abs(panned.y - (before.y - 120))).toBeLessThan(1);
  expect(Math.abs(panned.width - before.width)).toBeLessThan(0.5);
  await page.keyboard.down("Control");
  for (let i = 0; i < 4; i += 1) await page.mouse.wheel(0, -100);
  await page.keyboard.up("Control");
  await page.waitForTimeout(200);
  const after = (await path.boundingBox())!;
  expect(after.width).toBeGreaterThan(before.width * 1.2);
  const matrix = await page.locator(".wall-content").evaluate((el) => new DOMMatrixReadOnly(getComputedStyle(el).transform).a);
  const stored = query<{ drawings: string }>(main, "SELECT pw.drawings FROM project_walls pw JOIN projects p ON p.id = pw.project_id WHERE p.slug = ?", slug)[0].drawings;
  const stroke = JSON.parse(stored).find((s: any) => !s.deleted);
  const xs = stroke.points.map((p: number[]) => p[0]);
  const worldSpan = Math.max(...xs) - Math.min(...xs) + stroke.size;
  expect(Math.abs(after.width - worldSpan * matrix)).toBeLessThan(4);

  await page.reload();
  await page.locator("#wallBtn").click();
  await expect(page.locator("#wallDrawingOverlay .wall-drawing-layer path")).toHaveCount(1);
  await page.locator(".wall-draw-toggle-btn").click();
  await page.locator(".wall-draw-palette__tool--eraser").click();
  const box = (await page.locator("#wallDrawingOverlay .wall-drawing-layer path").boundingBox())!;
  const erase = page.waitForResponse((r) => r.url().endsWith("/wall/drawings") && r.request().method() === "POST");
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  expect((await erase).status()).toBe(200);
  await expect(page.locator("#wallDrawingOverlay .wall-drawing-layer path")).toHaveCount(0);

  await page.locator(".wall-draw-toggle-btn").click();
  await expect(page.locator(".wall-draw-capture")).toBeHidden();
  const created = page.waitForResponse((r) => r.url().endsWith("/wall/notes") && r.request().method() === "POST");
  await page.mouse.click(surface.x + surface.width * 0.6, surface.y + surface.height * 0.6, { button: "right" });
  expect((await created).status()).toBe(201);
});

test("13. Wall durability: failed saves keep strokes, close is guarded, and a late Board A response never touches Board B", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await signIn(page);
  const other = await owner.json<{ slug: string }>("POST", "/api/projects", { name: "Second Board" });
  const drawingsUrl = (s: string) => `**/api/board/${s}/wall/drawings`;
  let releaseFirst: () => void = () => undefined;
  const firstHeld = new Promise<void>((resolve) => {
    releaseFirst = resolve;
  });
  let intercepted = 0;
  await page.route(drawingsUrl(slug), async (route) => {
    intercepted += 1;
    if (intercepted === 1) await firstHeld;
    await route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: { message: "boom" } }) });
  });
  await page.goto(`${main.url}/${slug}`);
  await page.locator("#wallBtn").click();
  await page.locator(".wall-draw-toggle-btn").click();
  await expect(page.locator(".wall-draw-toggle-btn svg.lucide-pencil")).toBeVisible();
  await drawStroke(page, ".wall-draw-capture", [0.3, 0.6], [0.45, 0.62]);
  await expect.poll(() => intercepted).toBe(1);
  await page.locator("#closeWallBtn").click();
  await expect(page.locator("#confirmDialogConfirm")).toBeVisible();
  await page.locator("#confirmDialogCancel").click();
  await expect(page.locator("#wallDialog")).toBeVisible();
  releaseFirst();
  await expect(page.locator(".wall-draw-status")).toBeVisible({ timeout: 15_000 });
  expect(intercepted).toBe(3);
  await expect(page.locator("#wallDrawingOverlay .wall-drawing-active path[data-stroke-id]")).toHaveCount(1);
  await page.unroute(drawingsUrl(slug));
  const saved = page.waitForResponse((r) => r.url().endsWith(`/api/board/${slug}/wall/drawings`) && r.request().method() === "POST");
  await page.locator(".wall-draw-status__retry").click();
  expect((await saved).status()).toBe(200);
  await expect(page.locator(".wall-draw-status")).toBeHidden();
  await expect(page.locator("#wallDrawingOverlay .wall-drawing-active path[data-stroke-id]")).toHaveCount(0);
  const savedCount = await page.locator("#wallDrawingOverlay .wall-drawing-layer path").count();
  expect(savedCount).toBeGreaterThan(0);

  let releaseLate: () => void = () => undefined;
  const lateHeld = new Promise<void>((resolve) => {
    releaseLate = resolve;
  });
  let lateSeen = false;
  let lateDone = false;
  await page.route(drawingsUrl(slug), async (route) => {
    lateSeen = true;
    await lateHeld;
    await route.fulfill({ status: 409, contentType: "application/json", body: JSON.stringify({ error: { message: "stale" } }) });
    lateDone = true;
  });
  const boardBWrites: string[] = [];
  const boardAWallReads: string[] = [];
  page.on("request", (req) => {
    if (req.url().includes(`/api/board/${other.slug}/wall/drawings`)) boardBWrites.push(req.method());
    if (req.method() === "GET" && req.url().endsWith(`/api/board/${slug}/wall`)) boardAWallReads.push(req.url());
  });
  await drawStroke(page, ".wall-draw-capture", [0.6, 0.3], [0.7, 0.35]);
  await expect.poll(() => lateSeen).toBe(true);
  await page.locator("#closeWallBtn").click();
  await page.locator("#confirmDialogConfirm").click();
  await expect(page.locator("#wallDialog")).toBeHidden();
  await page.evaluate((s) => {
    window.history.pushState({}, "", `/${s}`);
    window.dispatchEvent(new PopStateEvent("popstate"));
  }, other.slug);
  await expect(page.locator("#wallBtn")).toBeVisible();
  await page.locator("#wallBtn").click();
  await expect(page.locator("#wallDialog")).toBeVisible();
  const readsBeforeRelease = boardAWallReads.length;
  releaseLate();
  await expect.poll(() => lateDone).toBe(true);
  await page.waitForTimeout(1500);
  expect(boardBWrites).toEqual([]);
  expect(boardAWallReads.length).toBe(readsBeforeRelease);
  await expect(page.locator("#wallDrawingOverlay .wall-drawing-layer path")).toHaveCount(0);
  await expect(page.locator("#wallDrawingOverlay .wall-drawing-active path")).toHaveCount(0);
  await expect(page.locator(".wall-draw-status")).toBeHidden();
  const otherWall = query<{ drawings: string }>(main, "SELECT pw.drawings FROM project_walls pw JOIN projects p ON p.id = pw.project_id WHERE p.slug = ?", other.slug);
  expect(otherWall.length === 0 || JSON.parse(otherWall[0].drawings).length === 0).toBe(true);
  await page.unroute(drawingsUrl(slug));
});

test("14. mobile viewport (simulated touch): the Wall is reachable and touch strokes persist", async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  await context.addCookies(toBrowserCookies(owner.cookies()));
  const page = await context.newPage();
  await page.goto(`${main.url}/${slug}`);
  await page.locator("#wallBtn").click();
  await expect(page.locator("#wallDialog")).toBeVisible();
  await page.locator(".wall-draw-toggle-btn").click();
  await page.waitForTimeout(300);
  const before = await page.locator("#wallDrawingOverlay .wall-drawing-layer path").count();
  const commit = page.waitForResponse((r) => r.url().endsWith("/wall/drawings") && r.request().method() === "POST");
  await page.locator(".wall-draw-capture").evaluate((el) => {
    const r = el.getBoundingClientRect();
    const fire = (type: string, x: number, y: number) =>
      el.dispatchEvent(new PointerEvent(type, { pointerId: 11, pointerType: "touch", isPrimary: true, clientX: r.left + x, clientY: r.top + y, bubbles: true, cancelable: true }));
    fire("pointerdown", 80, 200);
    for (let i = 1; i <= 10; i += 1) fire("pointermove", 80 + i * 12, 200 + i * 4);
    fire("pointerup", 200, 240);
  });
  expect((await commit).status()).toBe(200);
  await expect(page.locator("#wallDrawingOverlay .wall-drawing-layer path")).toHaveCount(before + 1);
  await context.close();
});

test("14e. verified line movement translates saved ink without drift", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await signIn(page);
  const title = "Line anchor movement";
  const body = "First line\nAnnotated line\nLast line";
  await owner.json("POST", `/api/board/${slug}/todos`, { title, body });
  await openStory(page, main, title);
  await enableNotesInk(page);
  const annotated = page.locator("#todoBodyEditor .cm-line", { hasText: "Annotated line" });
  const box = (await annotated.boundingBox())!;
  await line(page, box.x + 10, box.y + box.height / 2, box.x + 80, box.y + box.height / 2);
  await expect(inkPaths(page)).toHaveCount(1);
  await saveStory(page);
  const original = JSON.parse(inkFor(title)!.data);
  await openStory(page, main, title);
  await expect(page.locator(".notes-ink-notice")).toBeHidden();
  await expectInkDisplayed(page, 1);
  const target = { line: "Annotated line" };
  const before = await waitForInkAlignment(page, target);
  const checkAlignment = async () => {
    await expect.poll(async () => {
      const current = await readInkAlignment(page, target);
      return current ? Math.max(Math.abs(current.x - before.x), Math.abs(current.y - before.y)) : Infinity;
    }).toBeLessThan(1);
  };
  const edit = async (value: string) => {
    await page.evaluate((body) => {
      const view = (window as any).ScrumboyCodeMirror.EditorView.findFromDOM(document.querySelector("#todoBodyEditor .cm-editor"));
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: body } });
    }, value);
    await expect(page.locator(".notes-ink-notice")).toBeHidden();
    await expectInkDisplayed(page, 1);
    await checkAlignment();
  };
  await edit("Inserted line\n" + body);
  await edit("Another line\nInserted line\n" + body);
  await edit(body);
  await edit("Inserted line\n" + body);
  const deltaY = (await waitForInkAlignment(page, target)).textY - before.textY;
  expect(deltaY).toBeGreaterThan(0);
  await saveStory(page);
  const moved = JSON.parse(inkFor(title)!.data);
  expect(moved.layout.contentFingerprint).toBe(fnvFingerprint("Inserted line\n" + body));
  expect(moved.strokes[0].id).toBe(original.strokes[0].id);
  expect(moved.strokes[0].points).toHaveLength(original.strokes[0].points.length);
  for (let i = 0; i < moved.strokes[0].points.length; i++) {
    const [x, y, pressure] = original.strokes[0].points[i];
    expect(moved.strokes[0].points[i][0]).toBe(x);
    expect(moved.strokes[0].points[i][2]).toBe(pressure);
    expect(Math.abs(moved.strokes[0].points[i][1] - y - deltaY)).toBeLessThan(1);
  }
  await openStory(page, main, title);
  await expect(page.locator(".notes-ink-notice")).toBeHidden();
  await expectInkDisplayed(page, 1);
  await checkAlignment();
  await page.locator("#closeTodoBtn").click();
});

test("14f. verified character ranges move underlines horizontally after prose edits", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await signIn(page);
  const title = "Character anchor movement";
  const body = "Keep this important word safe";
  const word = "important";
  await owner.json("POST", `/api/board/${slug}/todos`, { title, body });
  await openStory(page, main, title);
  await enableNotesInk(page);
  const coords = () => page.evaluate((word) => {
    const view = (window as any).ScrumboyCodeMirror.EditorView.findFromDOM(document.querySelector("#todoBodyEditor .cm-editor"));
    const start = view.state.doc.toString().indexOf(word);
    const a = view.coordsAtPos(start, 1);
    const b = view.coordsAtPos(start + word.length, -1);
    return { left: a.left, right: b.left, y: a.top + (a.bottom - a.top) * 0.8 };
  }, word);
  const first = await coords();
  await line(page, first.left, first.y, first.right, first.y);
  await expect(inkPaths(page)).toHaveCount(1);
  await saveStory(page);
  const original = JSON.parse(inkFor(title)!.data);
  await openStory(page, main, title);
  await expect(page.locator(".notes-ink-notice")).toBeHidden();
  await expectInkDisplayed(page, 1);
  const target = { word };
  const before = await waitForInkAlignment(page, target);
  const checkAlignment = async () => {
    await expect.poll(async () => {
      const current = await readInkAlignment(page, target);
      return current ? Math.max(Math.abs(current.x - before.x), Math.abs(current.y - before.y)) : Infinity;
    }).toBeLessThan(1);
  };
  const edit = async (text: string) => {
    await page.evaluate((text) => {
      const view = (window as any).ScrumboyCodeMirror.EditorView.findFromDOM(document.querySelector("#todoBodyEditor .cm-editor"));
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } });
    }, text);
    await expect(page.locator(".notes-ink-notice")).toBeHidden();
    await expectInkDisplayed(page, 1);
    await checkAlignment();
  };
  await edit("Please " + body);
  await edit(body);
  await edit("Please " + body);
  const dx = (await waitForInkAlignment(page, target)).textX - before.textX;
  expect(dx).toBeGreaterThan(0);
  await saveStory(page);
  const moved = JSON.parse(inkFor(title)!.data);
  expect(moved.layout.contentFingerprint).toBe(fnvFingerprint("Please " + body));
  expect(moved.strokes[0].id).toBe(original.strokes[0].id);
  expect(moved.strokes[0].points).toHaveLength(original.strokes[0].points.length);
  for (let i = 0; i < moved.strokes[0].points.length; i++) {
    const [x, y, pressure] = original.strokes[0].points[i];
    expect(Math.abs(moved.strokes[0].points[i][0] - x - dx)).toBeLessThan(1);
    expect(moved.strokes[0].points[i][1]).toBe(y);
    expect(moved.strokes[0].points[i][2]).toBe(pressure);
  }
  await openStory(page, main, title);
  await expect(page.locator(".notes-ink-notice")).toBeHidden();
  await expectInkDisplayed(page, 1);
  await checkAlignment();
  await page.locator("#closeTodoBtn").click();
});

test("14g. persisted responsive geometry follows a measured prose line across viewports without rewriting ink", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await signIn(page);
  const title = "Responsive anchor movement";
  const body = "This first line contains enough ordinary words to wrap at a narrow viewport and move the line below it\nImportant word\nLast line";
  const word = "Important";
  await owner.json("POST", `/api/board/${slug}/todos`, { title, body });
  await openStory(page, main, title);
  await enableNotesInk(page);
  const coords = () => page.evaluate((word) => {
    const view = (window as any).ScrumboyCodeMirror.EditorView.findFromDOM(document.querySelector("#todoBodyEditor .cm-editor"));
    const start = view.state.doc.toString().indexOf(word);
    const a = view.coordsAtPos(start, 1);
    const b = view.coordsAtPos(start + word.length, -1);
    return { left: a.left, right: b.left, y: a.top + (a.bottom - a.top) * 0.8 };
  }, word);
  const first = await coords();
  await line(page, first.left + 2, first.y, first.right - 2, first.y);
  await expect(inkPaths(page)).toHaveCount(1);
  await saveStory(page);
  const stored = inkFor(title)!.data;
  const document = JSON.parse(stored);
  expect(document.layout.responsive?.version).toBe(1);
  await openStory(page, main, title);
  await expect(page.locator(".notes-ink-notice")).toBeHidden();
  await expectInkDisplayed(page, 1);
  const target = { word };
  const before = await waitForInkAlignment(page, target);
  const originalWidth = await page.locator("#todoBodyEditor .cm-scroller").evaluate((el) => el.clientWidth);
  const checkAlignment = async () => {
    await expect(page.locator(".notes-ink-notice")).toBeHidden();
    await expectInkDisplayed(page, 1);
    await expect.poll(async () => {
      const position = await readInkAlignment(page, target);
      return position ? Math.max(Math.abs(position.x - before.x), Math.abs(position.y - before.y)) : Infinity;
    }).toBeLessThan(1);
  };
  await page.setViewportSize({ width: 520, height: 900 });
  await expect.poll(() => page.locator("#todoBodyEditor .cm-scroller").evaluate((el) => el.clientWidth)).toBeLessThan(originalWidth);
  await checkAlignment();
  await page.locator("#closeTodoBtn").click();
  expect(inkFor(title)!.data).toBe(stored);
  await openStory(page, main, title);
  await checkAlignment();
  await page.setViewportSize({ width: 1280, height: 900 });
  await checkAlignment();
  await page.locator("#closeTodoBtn").click();
  expect(inkFor(title)!.data).toBe(stored);
});

test("14a. Live tables render as rows and columns, edit as exact source, and keep handwriting geometry", async ({ page, browser }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await signIn(page);
  const table = "| Name | Qty |\n|:--|--:|\n| Apples | 3 |\n| Pears | 12 |";
  const body = `Intro\n\n${table}\n\nAfter`;
  await owner.json("POST", `/api/board/${slug}/todos`, { title: "Live table", body });
  await openStory(page, main, "Live table");
  const editor = page.locator("#todoBodyEditor .cm-editor");
  const rendered = editor.locator(".cm-live-table table");
  await expect(rendered).toBeVisible();
  await expect(rendered.locator("tr")).toHaveCount(3);
  await expect(rendered.locator("th")).toHaveText(["Name", "Qty"]);
  await expect(rendered.locator("tbody td").nth(1)).toHaveAttribute("align", "right");
  await expect(rendered.locator("tbody td").nth(1)).toHaveCSS("text-align", "end");
  expect(await editorText(page)).toBe(body);

  await page.locator("#todoBodyEditor .cm-line", { hasText: "Intro" }).click();
  await page.keyboard.press("End");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await expect(editor.locator(".cm-live-table")).toHaveCount(0);
  await expect(editor.locator(".cm-line.cm-live-table-source-line")).toHaveCount(4);
  expect(await page.evaluate(() => (window as any).ScrumboyCodeMirror.EditorView.findFromDOM(document.querySelector("#todoBodyEditor .cm-editor")).state.selection.main.head)).toBe(body.indexOf("| Name"));
  await page.locator("#todoBodyEditor .cm-line", { hasText: "After" }).click();
  await expect(rendered).toBeVisible();
  await page.keyboard.press("Home");
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("ArrowUp");
  await expect(editor.locator(".cm-live-table")).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).ScrumboyCodeMirror.EditorView.findFromDOM(document.querySelector("#todoBodyEditor .cm-editor")).state.selection.main.head)).toBe(body.indexOf("| Pears"));
  await page.locator("#todoBodyEditor .cm-line", { hasText: "After" }).click();
  await expect(rendered).toBeVisible();

  await rendered.locator("td", { hasText: "Pears" }).click();
  await expect(editor.locator(".cm-live-table")).toHaveCount(0);
  await page.keyboard.type("Big ");
  const edited = body.replace("| Pears |", "| Big Pears |");
  expect(await editorText(page)).toBe(edited);
  await page.keyboard.press(process.platform === "darwin" ? "Meta+z" : "Control+z");
  expect(await editorText(page)).toBe(body);
  await page.keyboard.press(process.platform === "darwin" ? "Meta+Shift+z" : "Control+y");
  expect(await editorText(page)).toBe(edited);
  await page.keyboard.press(process.platform === "darwin" ? "Meta+z" : "Control+z");
  expect(await editorText(page)).toBe(body);
  await page.locator("#todoBodyEditor .cm-line", { hasText: "After" }).click();
  await expect(rendered).toBeVisible();

  const tableGeometry = () => page.evaluate(() => {
    const table = document.querySelector("#todoBodyEditor .cm-live-table")!.getBoundingClientRect();
    const content = document.querySelector("#todoBodyEditor .cm-content")!.getBoundingClientRect();
    return { left: table.left - content.left, top: table.top - content.top, width: table.width, height: table.height };
  });
  const liveGeometry = await tableGeometry();
  await enableNotesInk(page);
  await expect(rendered).toBeVisible();
  expect(await tableGeometry()).toEqual(liveGeometry);
  const drawBox = (await editor.locator(".cm-live-table").boundingBox())!;
  await line(page, drawBox.x + 20, drawBox.y + drawBox.height / 2, drawBox.x + drawBox.width - 20, drawBox.y + drawBox.height / 2);
  await expect(inkPaths(page)).toHaveCount(1);
  await saveStory(page);
  expect(await storyBody("Live table")).toBe(body);
  const storedRaw = inkFor("Live table")!.data;
  const stored = JSON.parse(storedRaw);
  expect(stored.version).toBe(2);
  expect(stored.layout).toMatchObject({ kind: "live-markdown", revision: 5, contentFingerprint: fnvFingerprint(body) });

  await openStory(page, main, "Live table");
  await expect(rendered).toBeVisible();
  await expect(inkPaths(page)).toHaveCount(1);
  await expect(page.locator("#todoBodyDrawTab")).toBeEnabled();
  await expect(page.locator(".notes-ink-notice")).toBeHidden();
  expect(await tableGeometry()).toEqual(liveGeometry);
  await rendered.locator("td", { hasText: "Pears" }).click();
  await expect(rendered).toBeVisible();
  expect(await editorText(page)).toBe(body);

  await page.setViewportSize({ width: 760, height: 900 });
  await expect(page.locator(NOTES_INK)).toHaveAttribute("data-layout-state", "incompatible");
  await expect(page.locator(".notes-ink-notice")).toBeHidden();
  await expectInkDisplayed(page, 1);
  await expect(page.locator("#todoBodyDrawTab")).toBeEnabled();
  await page.setViewportSize({ width: 1280, height: 900 });
  await expect(page.locator(".notes-ink-notice")).toBeHidden();
  await expect(page.locator("#todoBodyDrawTab")).toBeEnabled();
  expect(await tableGeometry()).toEqual(liveGeometry);
  await page.locator("#closeTodoBtn").click();
  await expect(page.locator("#todoDialog")).toBeHidden();
  expect(inkFor("Live table")!.data).toBe(storedRaw);

  setPublication(main, slug, true);
  const anon = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const pub = await anon.newPage();
  await pub.goto(`${main.url}/${slug}`);
  await pub.locator("[data-public-local-id]", { hasText: "Live table" }).click();
  const surface = pub.locator("#publicTodoDialog .public-todo__notes--surface");
  await expect(surface.locator(".cm-live-table table tr")).toHaveCount(3);
  await expect(surface.locator("svg.notes-ink-layer g.drawing-strokes path")).toHaveCount(1);
  await anon.close();
  setPublication(main, slug, false);
});

test("14b. revision 3 handwriting over a table remains visible and is never rewritten", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await signIn(page);
  const body = "| a | b |\n| - | - |\n| 1 | 2 |";
  await owner.json("POST", `/api/board/${slug}/todos`, {
    title: "Revision 3 table ink",
    body,
    notesInk: {
      version: 2,
      layout: {
        kind: "live-markdown",
        revision: 3,
        contentFingerprint: fnvFingerprint(body),
        reference: { width: 640, height: 300, lineCount: 3, geometryFingerprint: "fnv1a64:0123456789abcdef" },
      },
      strokes: [inkStroke([[20, 30], [260, 60]])],
    },
  });
  const original = inkFor("Revision 3 table ink")!.data;
  await openStory(page, main, "Revision 3 table ink");
  await expect(page.locator("#todoBodyEditor .cm-live-table table")).toBeVisible();
  await expect(page.locator(NOTES_INK)).toHaveAttribute("data-layout-state", "incompatible");
  await expect(page.locator(".notes-ink-notice")).toBeHidden();
  await expectInkDisplayed(page, 1);
  await expect(page.locator("#todoBodyDrawTab")).toBeEnabled();
  await saveStory(page);
  expect(inkFor("Revision 3 table ink")!.data).toBe(original);
  expect(await storyBody("Revision 3 table ink")).toBe(body);
});

test("14c. narrow displays wrap wide Live tables without widening the Notes modal", async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  await context.addCookies(toBrowserCookies(owner.cookies()));
  const page = await context.newPage();
  const header = "| " + Array.from({ length: 7 }, (_, i) => `Column${i + 1}Heading`).join(" | ") + " |";
  const delimiter = "|" + Array.from({ length: 7 }, () => "---").join("|") + "|";
  const row = "| " + Array.from({ length: 7 }, (_, i) => `averyveryverylongunbrokenvalue${i}`).join(" | ") + " |";
  const body = `Wide table\n\n${header}\n${delimiter}\n${row}`;
  await owner.json("POST", `/api/board/${slug}/todos`, { title: "Narrow table", body });
  await page.goto(`${main.url}/${slug}`);
  await page.locator(".card[data-todo-local-id]", { hasText: "Narrow table" }).first().click();
  await expect(page.locator("#todoDialog")).toBeVisible();
  const table = page.locator("#todoBodyEditor .cm-live-table table");
  await expect(table).toBeVisible();
  const overflow = () => page.evaluate(() => {
    const scroller = document.querySelector<HTMLElement>("#todoBodyEditor .cm-scroller")!;
    const content = document.querySelector<HTMLElement>("#todoBodyEditor .cm-content")!;
    const widest = Array.from(document.querySelectorAll<HTMLElement>("#todoBodyEditor .cm-live-table table, #todoBodyEditor .cm-line"))
      .reduce((right, element) => Math.max(right, element.getBoundingClientRect().right), 0);
    const dialog = document.querySelector<HTMLElement>("#todoDialog")!;
    return [
      scroller.scrollWidth - scroller.clientWidth,
      widest - content.getBoundingClientRect().right,
      dialog.scrollWidth - dialog.clientWidth,
      document.documentElement.scrollWidth - window.innerWidth,
    ];
  });
  for (const value of await overflow()) expect(value).toBeLessThanOrEqual(1);
  await table.locator("td").first().tap();
  await expect(page.locator("#todoBodyEditor .cm-live-table")).toHaveCount(0);
  for (const value of await overflow()) expect(value).toBeLessThanOrEqual(1);
  expect(await page.evaluate(() => (window as any).ScrumboyCodeMirror.EditorView.findFromDOM(document.querySelector("#todoBodyEditor .cm-editor")).state.doc.toString())).toBe(body);
  await context.close();
});

test("14d. Mermaid renders in Live, gates pending Draw, and preserves qualified handwriting", async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, serviceWorkers: "block" });
  const page = await context.newPage();
  page.on("pageerror", (error) => console.error("Mermaid browser error:", error.message));
  page.on("console", (message) => {
    if (message.type() === "error" || message.type() === "warning") console.error("Mermaid browser console:", message.text());
  });
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  let requested = false;
  await page.route("**/vendor/mermaid.min.js", async (route) => {
    requested = true;
    await gate;
    await route.continue();
  });
  const captureGeometry = () => page.evaluate(() => {
      const CM = (window as any).ScrumboyCodeMirror;
      const editor = document.querySelector("#todoBodyEditor .cm-editor");
      const view = editor && CM?.EditorView.findFromDOM(editor);
      const wrapper = document.querySelector(".cm-live-mermaid");
      if (!wrapper) return null;
      const bounds = wrapper.getBoundingClientRect();
      const svg = wrapper.querySelector("svg");
      if (!svg) return null;
      const parts = Array.from(svg.querySelectorAll("g, path, rect, circle, ellipse, line, polyline, polygon, text, foreignObject, image")).filter((el) => !el.closest("defs"));
      return {
        contentHeight: view?.contentHeight,
        editorWidth: view?.scrollDOM.clientWidth,
        lineBlocks: view ? Array.from({ length: view.state.doc.lines }, (_, i) => {
          const line = view.state.doc.line(i + 1);
          const block = view.lineBlockAt(line.from);
          return [block.top, block.height];
        }) : [],
        wrapper: { left: bounds.left, top: bounds.top, width: bounds.width, height: bounds.height },
        viewBox: svg.getAttribute("viewBox"),
        parts: parts.map((el) => {
          const box = el.getBoundingClientRect();
          return { tag: el.localName, layoutBoxes: el.getClientRects().length, display: getComputedStyle(el).display,
            x: box.left - bounds.left, y: box.top - bounds.top, width: box.width, height: box.height,
            transform: el.getAttribute("transform"), path: el.getAttribute("d") };
        }),
        notice: document.querySelector(".notes-ink-notice")?.textContent,
      };
    }).catch(() => null);
  let beforeStroke: Awaited<ReturnType<typeof captureGeometry>> = null;
  let afterStroke: Awaited<ReturnType<typeof captureGeometry>> = null;
  try {
    await signIn(page);
    const body = "Intro\n\n```mermaid\ngraph TD\nA-->B\n```\n\nAfter";
    const title = "Live Mermaid ink";
    await owner.json("POST", `/api/board/${slug}/todos`, { title, body });
    await openStory(page, main, title);
    await expect.poll(() => requested, { timeout: 15_000 }).toBe(true);
    const diagram = page.locator("#todoBodyEditor .cm-live-mermaid");
    await expect(diagram).toHaveAttribute("data-mermaid-state", "pending");
    await page.locator("#todoBodyDrawTab").click();
    await expect(page.locator(NOTES_INK)).not.toHaveClass(/notes-ink-layer--drawing/);
    await expect(page.locator(".notes-ink-tools")).toBeVisible();
    release();
    await expect(diagram.locator(".todo-mermaid-host--ready svg")).toBeVisible({ timeout: 30_000 });
    await expect(page.locator(NOTES_INK)).toHaveClass(/notes-ink-layer--drawing/, { timeout: 30_000 });
    await page.locator("#todoBodyLiveTab").click();
    await diagram.click();
    await expect(diagram).toHaveCount(0);
    expect(await editorText(page)).toBe(body);
    await page.locator("#todoBodyEditor .cm-line", { hasText: "After" }).click();
    await expect(diagram.locator(".todo-mermaid-host--ready svg")).toBeVisible({ timeout: 30_000 });
    await page.locator("#todoBodyDrawTab").click();
    await expect(page.locator(NOTES_INK)).toHaveClass(/notes-ink-layer--drawing/, { timeout: 30_000 });
    beforeStroke = await captureGeometry();
    const box = (await diagram.boundingBox())!;
    await line(page, box.x + 12, box.y + 12, box.x + 80, box.y + 30);
    afterStroke = await captureGeometry();
    await expectInkDisplayed(page, 1);
    await expect(page.locator(".notes-ink-notice")).toBeHidden();
    await page.locator("#todoBodyLiveTab").click();
    await expectInkDisplayed(page, 1);
    await expect(page.locator(".notes-ink-notice")).toBeHidden();
    await page.locator("#todoBodyDrawTab").click();
    await expect(page.locator(NOTES_INK)).toHaveClass(/notes-ink-layer--drawing/, { timeout: 30_000 });
    await expectInkDisplayed(page, 1);
    await saveStory(page);
    expect(await storyBody(title)).toBe(body);
    const stored = inkFor(title)!.data;
    expect(JSON.parse(stored).layout.revision).toBe(5);
    await openStory(page, main, title);
    await expect(diagram.locator(".todo-mermaid-host--ready svg")).toBeVisible({ timeout: 30_000 });
    await expect(page.locator(".notes-ink-notice")).toBeHidden({ timeout: 30_000 });
    await expectInkDisplayed(page, 1);
    await expect(page.locator("#todoBodyDrawTab")).toBeEnabled();
    await expect(inkPaths(page)).toHaveCount(1);
    await page.locator("#closeTodoBtn").click();
    expect(inkFor(title)!.data).toBe(stored);
  } catch (error) {
    const geometry = await captureGeometry();
    console.error("Mermaid failure geometry:", JSON.stringify({ beforeStroke, afterStroke, atFailure: geometry }));
    throw error;
  } finally {
    release();
    await context.close();
  }
});

test("15. disabling drawing hides the UI but preserves every stored drawing and Notes ink", async ({ page }) => {
  await createAnnotatedStory();
  await signIn(page);
  await page.goto(`${main.url}/${slug}`);
  await page.locator("#wallBtn").click();
  await page.locator(".wall-draw-toggle-btn").click();
  await expect(page.locator(".wall-draw-capture")).toBeVisible();
  const savedWall = page.waitForResponse((r) => r.url().endsWith("/wall/drawings") && r.request().method() === "POST");
  await drawStroke(page, ".wall-draw-capture", [0.3, 0.4], [0.5, 0.45]);
  expect((await savedWall).status()).toBe(200);
  await expect(page.locator("#wallDrawingOverlay .wall-drawing-layer path")).toHaveCount(1);
  const storyRows = query<{ n: number }>(main, "SELECT COUNT(*) AS n FROM todo_drawings")[0].n;
  const inkBefore = query<{ todo_id: number; data: string }>(main, "SELECT todo_id, data FROM todo_notes_ink ORDER BY todo_id");
  expect(inkBefore.length).toBeGreaterThan(0);
  const wallBefore = query<{ drawings: string }>(main, "SELECT drawings FROM project_walls")[0].drawings;
  expect(storyRows).toBeGreaterThan(0);
  const dataDir = main.dataDir;
  await stopInstance(main);
  instances.splice(instances.indexOf(main), 1);
  const off = await startInstance({ SCRUMBOY_DRAWING_ENABLED: "0", SCRUMBOY_WALL_DRAWING_ENABLED: "0" }, dataDir);
  main = off;
  owner = apiClient(off.url);
  await owner.json("POST", "/api/auth/login", { email: OWNER.email, password: OWNER.password });
  await signIn(page);
  await openStory(page, off, "Annotated");
  const widget = page.locator("#todoBodyEditor .todo-notes-image[data-path]").first();
  await expect(widget.locator("img")).toBeVisible();
  await expect(widget.locator("svg")).toHaveCount(0);
  await expect(page.locator("#todoBodyEditor svg.notes-ink-layer g.drawing-strokes path")).toHaveCount(0);
  await expect(page.locator("#todoBodyDrawTab")).toBeDisabled();
  await expect(page.locator("#todoBodyToggle")).toBeHidden();
  await expect(page.locator(".notes-ink-tools:visible")).toHaveCount(0);
  await expect(page.locator("#todoInsertDrawingBtn")).toHaveCount(0);
  await page.locator("#todoTitle").fill("Annotated renamed");
  await saveStory(page);
  expect(query<{ n: number }>(off, "SELECT COUNT(*) AS n FROM todo_drawings")[0].n).toBe(storyRows);
  expect(query<{ todo_id: number; data: string }>(off, "SELECT todo_id, data FROM todo_notes_ink ORDER BY todo_id")).toEqual(inkBefore);
  expect(query<{ drawings: string }>(off, "SELECT drawings FROM project_walls")[0].drawings).toBe(wallBefore);
  const wallPost = await fetch(`${off.url}/api/board/${slug}/wall/drawings`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Scrumboy": "1", Cookie: owner.cookieHeader() },
    body: JSON.stringify({ baseVersion: 0, erase: ["x"] }),
  });
  expect(wallPost.status).toBe(404);
});

test("16. drawing remains available with Markdown and inline images disabled", async ({ page }) => {
  const dataDir = main.dataDir;
  await stopInstance(main);
  instances.splice(instances.indexOf(main), 1);
  main = await startInstance({ SCRUMBOY_MARKDOWN_NOTES_ENABLED: "0", SCRUMBOY_INLINE_IMAGES_ENABLED: "0", SCRUMBOY_DRAWING_ENABLED: "1" }, dataDir);
  owner = apiClient(main.url);
  await owner.json("POST", "/api/auth/login", { email: OWNER.email, password: OWNER.password });
  await owner.json("POST", `/api/board/${slug}/todos`, { title: "Plain text and ink", body: "**literal**" });
  await signIn(page);
  await openStory(page, main, "Plain text and ink");
	await expect(page.locator("#todoBodyLiveTab")).toBeVisible();
	await expect(page.locator("#todoBodyLiveTab")).toHaveText("text");
	await expect(page.locator("#todoBodyLiveTab")).toHaveAttribute("aria-pressed", "true");
	await expect(page.locator("#todoBodyWriteTab")).toHaveCount(0);
  await expect(page.locator("#todoBodyPreviewButton")).toHaveCount(0);
  await expect(page.locator("#todoBodyEditor .cm-content")).toContainText("**literal**");
  await enableNotesInk(page);
  await expect(page.locator("#todoBodyEditor .cm-content")).toHaveAttribute("contenteditable", "false");
  await page.locator("#todoBodyEditor .cm-content").focus();
  await page.keyboard.type("blocked");
  await page.keyboard.press(process.platform === "darwin" ? "Meta+z" : "Control+z");
  expect(await editorText(page)).toBe("**literal**");
  await drawStroke(page, NOTES_SCROLLER, [0.2, 0.3], [0.7, 0.7]);
  await expect(inkPaths(page)).toHaveCount(1);
	await page.locator("#todoBodyLiveTab").click();
  await expect(page.locator(NOTES_INK)).not.toHaveClass(/notes-ink-layer--drawing/);
  await expect(page.locator("#todoBodyEditor .cm-content")).toHaveAttribute("contenteditable", "true");
  await saveStory(page);
	const plainInk = JSON.parse(inkFor("Plain text and ink")!.data);
	expect(plainInk.version).toBe(2);
	expect(plainInk.layout.kind).toBe("plain-text");
  await openStory(page, main, "Plain text and ink");
  await expect(inkPaths(page)).toHaveCount(1);
  expect(await editorText(page)).toBe("**literal**");
});

test("17. disabling both Markdown and drawing leaves only the editable textarea", async ({ page }) => {
  await owner.json("POST", `/api/board/${slug}/todos`, {
    title: "Plain text and ink", body: "**literal**",
    notesInk: { version: 2, layout: {
      kind: "plain-text", revision: 5, contentFingerprint: fnvFingerprint("**literal**"),
      reference: { width: 640, height: 300, lineCount: 1, geometryFingerprint: "fnv1a64:0123456789abcdef" },
    }, strokes: [inkStroke([[20, 30], [260, 60]])] },
  });
  const dataDir = main.dataDir;
  const inkBefore = query<{ todo_id: number; data: string }>(main, "SELECT todo_id, data FROM todo_notes_ink ORDER BY todo_id");
  expect(inkBefore).toHaveLength(1);
  await stopInstance(main);
  instances.splice(instances.indexOf(main), 1);
  main = await startInstance({ SCRUMBOY_MARKDOWN_NOTES_ENABLED: "0", SCRUMBOY_DRAWING_ENABLED: "0", SCRUMBOY_INLINE_IMAGES_ENABLED: "0" }, dataDir);
  owner = apiClient(main.url);
  await owner.json("POST", "/api/auth/login", { email: OWNER.email, password: OWNER.password });
  await signIn(page);
  await openStory(page, main, "Plain text and ink");
  await expect(page.locator("#todoBodyToggle")).toBeHidden();
  await expect(page.locator("#todoBodyEditor")).toBeHidden();
  await expect(page.locator("#todoBody")).toBeVisible();
  await expect(page.locator("#todoBody")).toBeEditable();
  await expect(page.locator("#todoBody")).toHaveValue("**literal**");
  await expect(page.locator("#todoBodyPreviewButton, #todoBodyPreviewTab, #todoBodyPreview")).toHaveCount(0);
  await page.locator("#todoBody").fill("**literal**\nPlain addition");
  await saveStory(page);
  expect(await storyBody("Plain text and ink")).toBe("**literal**\nPlain addition");
  expect(query<{ todo_id: number; data: string }>(main, "SELECT todo_id, data FROM todo_notes_ink ORDER BY todo_id")).toEqual(inkBefore);
});

function toBrowserCookies(cookies: Cookie[]) {
  return cookies.map((c) => ({
    name: c.name,
    value: c.value,
    domain: "127.0.0.1",
    path: c.path || "/",
    httpOnly: c.httpOnly,
    secure: false,
    sameSite: "Lax" as const,
  }));
}

async function freePort(): Promise<number> {
  return await new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      if (!addr || typeof addr === "string") {
        srv.close();
        reject(new Error("failed to allocate port"));
        return;
      }
      const { port } = addr;
      srv.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}

async function waitForServer(url: string, timeoutMs: number): Promise<void> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      const res = await fetch(`${url}/api/auth/status`, { headers: { "X-Scrumboy": "1" } });
      if (res.ok) return;
    } catch {
      void 0;
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`timeout waiting for ${url}`);
}

function apiClient(url: string) {
  const jar = new Map<string, Cookie>();
  function storeSetCookie(header: string | null) {
    if (!header) return;
    const parts = header.split(/,(?=\s*[^;=]+=[^;]+)/);
    for (const part of parts) {
      const [nv, ...attrs] = part.split(";").map((s) => s.trim());
      const eq = nv.indexOf("=");
      if (eq < 0) continue;
      const cookie: Cookie = { name: nv.slice(0, eq), value: nv.slice(eq + 1), path: "/", httpOnly: false };
      for (const a of attrs) {
        const lower = a.toLowerCase();
        if (lower.startsWith("path=")) cookie.path = a.slice(5);
        if (lower === "httponly") cookie.httpOnly = true;
      }
      jar.set(cookie.name, cookie);
    }
  }
  const cookieHeader = () => [...jar.values()].map((c) => `${c.name}=${c.value}`).join("; ");
  return {
    cookies: () => [...jar.values()],
    cookieHeader,
    async json<T = unknown>(method: string, pathname: string, body?: unknown): Promise<T> {
      const res = await fetch(`${url}${pathname}`, {
        method,
        headers: { "Content-Type": "application/json", "X-Scrumboy": "1", Cookie: cookieHeader() },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const anyHeaders = res.headers as Headers & { getSetCookie?: () => string[] };
      if (typeof anyHeaders.getSetCookie === "function") {
        for (const c of anyHeaders.getSetCookie()) storeSetCookie(c);
      } else {
        storeSetCookie(res.headers.get("set-cookie"));
      }
      if (res.status === 204) return null as T;
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(`${method} ${pathname} -> ${res.status} ${JSON.stringify(data)}`);
      return data as T;
    },
  };
}
