import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import zlib from "node:zlib";
import { chromium } from "@playwright/test";

const OWNER = {
  email: "live-notes-performance@example.com",
  password: "password123",
  name: "Live Notes Performance",
};

function argument(name, fallback = "") {
  const index = process.argv.indexOf(name);
  return index >= 0 && process.argv[index + 1] ? process.argv[index + 1] : fallback;
}

const repoRoot = path.resolve(argument("--repo", path.resolve(import.meta.dirname, "..", "..", "..", "..")));
const label = argument("--label", path.basename(repoRoot));
const output = argument("--output");
const requestedCommit = argument("--commit");
const webRoot = path.join(repoRoot, "internal", "httpapi", "web");

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

function percentile(values, fraction) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * fraction) - 1)];
}

function summary(values) {
  return {
    medianMs: Number(median(values).toFixed(2)),
    p95Ms: Number(percentile(values, 0.95).toFixed(2)),
    samples: values.map((value) => Number(value.toFixed(2))),
  };
}

async function freePort() {
  return await new Promise((resolve, reject) => {
    const server = net.createServer();
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        server.close();
        reject(new Error("failed to allocate a local port"));
        return;
      }
      server.close((error) => (error ? reject(error) : resolve(address.port)));
    });
  });
}

async function waitForServer(url) {
  const deadline = Date.now() + 120_000;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`${url}/api/auth/status`, { headers: { "X-Scrumboy": "1" } });
      if (response.ok) return;
    } catch {
      // The process is still binding or applying migrations.
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(`timeout waiting for ${url}`);
}

function apiClient(url) {
  const jar = new Map();
  const store = (header) => {
    if (!header) return;
    for (const part of header.split(/,(?=\s*[^;=]+=[^;]+)/)) {
      const [nameValue, ...attributes] = part.split(";").map((value) => value.trim());
      const equals = nameValue.indexOf("=");
      if (equals < 0) continue;
      const cookie = { name: nameValue.slice(0, equals), value: nameValue.slice(equals + 1), path: "/" };
      for (const attribute of attributes) {
        if (attribute.toLowerCase().startsWith("path=")) cookie.path = attribute.slice(5);
      }
      jar.set(cookie.name, cookie);
    }
  };
  const cookieHeader = () => [...jar.values()].map((cookie) => `${cookie.name}=${cookie.value}`).join("; ");
  return {
    cookies: () => [...jar.values()],
    async json(method, pathname, body) {
      const response = await fetch(`${url}${pathname}`, {
        method,
        headers: { "Content-Type": "application/json", "X-Scrumboy": "1", Cookie: cookieHeader() },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const headers = response.headers;
      if (typeof headers.getSetCookie === "function") {
        for (const cookie of headers.getSetCookie()) store(cookie);
      } else {
        store(headers.get("set-cookie"));
      }
      const data = response.status === 204 ? null : await response.json().catch(() => null);
      if (!response.ok) throw new Error(`${method} ${pathname} -> ${response.status} ${JSON.stringify(data)}`);
      return data;
    },
  };
}

function vendorSizes() {
  const bytes = fs.readFileSync(path.join(webRoot, "vendor", "codemirror.min.js"));
  return {
    rawBytes: bytes.length,
    gzipBytes: zlib.gzipSync(bytes, { level: 9 }).length,
    brotliBytes: zlib.brotliCompressSync(bytes, {
      params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 11 },
    }).length,
  };
}

async function twoFrames(page) {
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}

async function measure() {
  const tempRoot = await fs.promises.mkdtemp(path.join(os.tmpdir(), "scrumboy-live-notes-perf-"));
  const binary = path.join(tempRoot, process.platform === "win32" ? "scrumboy.exe" : "scrumboy");
  const dataDir = path.join(tempRoot, "data");
  await fs.promises.mkdir(dataDir);
  const buildStarted = performance.now();
  execFileSync("go", ["build", "-o", binary, "./cmd/scrumboy"], { cwd: repoRoot, stdio: "inherit" });
  const buildMs = performance.now() - buildStarted;
  const port = await freePort();
  const url = `http://127.0.0.1:${port}`;
  const server = spawn(binary, [], {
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
      DATA_DIR: dataDir,
      BIND_ADDR: `127.0.0.1:${port}`,
      SCRUMBOY_TLS_CERT: path.join(dataDir, "no-cert"),
      SCRUMBOY_TLS_KEY: path.join(dataDir, "no-key"),
    },
    stdio: ["ignore", "ignore", "pipe"],
  });
  let stderr = "";
  server.stderr.on("data", (chunk) => (stderr += String(chunk)));
  let browser;
  try {
    await waitForServer(url);
    const client = apiClient(url);
    await client.json("POST", "/api/auth/bootstrap", OWNER);
    const project = await client.json("POST", "/api/projects", { name: "Live Notes Performance" });
    const shortBody = [
      "# Heading",
      "",
      "**bold** _italic_ ~~strike~~ `code` [link](https://example.test)",
      "",
      "- [x] task",
      "1. ordered",
      "> quote",
      "",
      "```js",
      "const value = 1;",
      "```",
    ].join("\n");
    const longUnit = `${shortBody}\n\n- nested **content** with Unicode Ω 🧪\n`;
    const longBody = longUnit.repeat(Math.floor(19_000 / longUnit.length)).slice(0, 19_000);
    await client.json("POST", `/api/board/${project.slug}/todos`, { title: "Short performance note", body: shortBody });
    await client.json("POST", `/api/board/${project.slug}/todos`, { title: "Annotated performance note", body: shortBody });
    await client.json("POST", `/api/board/${project.slug}/todos`, { title: "Long performance note", body: longBody });

    browser = await chromium.launch({ headless: true });
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    await context.addCookies(client.cookies().map((cookie) => ({
      name: cookie.name,
      value: cookie.value,
      domain: "127.0.0.1",
      path: cookie.path,
      sameSite: "Lax",
      secure: false,
    })));
    const page = await context.newPage();
    await page.goto(`${url}/${project.slug}`);

    const open = async (title) => {
      const started = performance.now();
      await page.locator(".card[data-todo-local-id]", { hasText: title }).first().click();
      await page.locator("#todoDialog").waitFor({ state: "visible" });
      await page.locator("#todoBodyEditor .cm-editor").waitFor({ state: "visible" });
      await twoFrames(page);
      return performance.now() - started;
    };
    const close = async () => {
      await page.locator("#closeTodoBtn").click();
      await page.locator("#todoDialog").waitFor({ state: "hidden" });
    };

    const coldEditorInitializationMs = await open("Short performance note");
    await close();
    const warmModal = [];
    for (let index = 0; index < 8; index += 1) {
      warmModal.push(await open("Short performance note"));
      await close();
    }

    await open("Short performance note");
    const liveButton = page.locator("#todoBodyLiveTab");
    const isFeature = await liveButton.count() > 0;
    if (isFeature) {
      if (!(await liveButton.isEnabled())) throw new Error("Live mode unexpectedly unavailable in performance fixture");
      await liveButton.click();
    }
    const content = page.locator("#todoBodyEditor .cm-content");
    await content.click();
    await page.keyboard.press("End");
    const typingSamples = [];
    for (let index = 0; index < 5; index += 1) {
      const text = ` performance-${index}-` + "x".repeat(184);
      const started = performance.now();
      await page.keyboard.type(text);
      await twoFrames(page);
      typingSamples.push(performance.now() - started);
    }

    const cursorMovementSamples = [];
    for (let sample = 0; sample < 5; sample += 1) {
      cursorMovementSamples.push(await page.evaluate(async () => {
        const api = window.ScrumboyCodeMirror;
        const view = api.EditorView.findFromDOM(document.querySelector("#todoBodyEditor .cm-editor"));
        const started = performance.now();
        for (let index = 0; index < 200; index += 1) {
          view.dispatch({ selection: api.EditorSelection.cursor(index % Math.max(1, view.state.doc.length)) });
        }
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        return performance.now() - started;
      }));
    }

    const transitionSamples = [];
    if (isFeature) {
	  const drawButton = page.locator("#todoBodyDrawTab");
	  const writeButton = page.locator("#todoBodyWriteTab");
      for (let index = 0; index < 10; index += 1) {
		if (await drawButton.count()) await drawButton.click();
		else await writeButton.click();
        const started = performance.now();
        await liveButton.click();
        await page.locator("#todoBodyLiveTab[aria-pressed='true']").waitFor();
        await twoFrames(page);
        transitionSamples.push(performance.now() - started);
      }
    } else {
      const preview = page.locator("#todoBodyPreviewTab");
      for (let index = 0; index < 10; index += 1) {
        await page.locator("#todoBodyWriteTab").click();
        const started = performance.now();
        await preview.click();
        await page.locator("#todoBodyPreview").waitFor({ state: "visible" });
        await twoFrames(page);
        transitionSamples.push(performance.now() - started);
      }
    }
	const transitionName = isFeature
	  ? (await page.locator("#todoBodyDrawTab").count() ? "Draw to Live" : "Markdown to Live")
	  : "Markdown to legacy Preview";
    await page.locator("#saveTodoBtn").click();
    await page.locator("#todoDialog").waitFor({ state: "hidden" });

    await open("Annotated performance note");
    const annotatedDraw = page.locator("#todoBodyDrawTab");
    await annotatedDraw.click();
    const inkSurface = page.locator("#todoBodyEditor svg.notes-ink-layer");
    await inkSurface.waitFor({ state: "visible" });
    const inkBox = await inkSurface.boundingBox();
    if (!inkBox) throw new Error("annotated performance ink surface has no geometry");
    await page.mouse.move(inkBox.x + 40, inkBox.y + 60);
    await page.mouse.down();
    await page.mouse.move(inkBox.x + 240, inkBox.y + 70, { steps: 12 });
    await page.mouse.up();
    await page.locator("#saveTodoBtn").click();
    await page.locator("#todoDialog").waitFor({ state: "hidden" });
    await open("Annotated performance note");
    await page.locator("#todoBodyLiveTab").click();
    await content.click();
    await page.keyboard.press("End");
    const annotatedTypingSamples = [];
    for (let index = 0; index < 5; index += 1) {
      const text = ` annotated-${index}-` + "y".repeat(87);
      const started = performance.now();
      await page.keyboard.type(text);
      await twoFrames(page);
      annotatedTypingSamples.push(performance.now() - started);
    }
    await page.locator("#closeTodoBtn").click();
    const discard = page.locator("#confirmDialogConfirm");
    if (await discard.count()) await discard.click();
    await page.locator("#todoDialog").waitFor({ state: "hidden" });

    const cdp = await context.newCDPSession(page);
    await cdp.send("Performance.enable");
    const longNoteRenderSamples = [];
    const heapSamples = [];
    for (let index = 0; index < 5; index += 1) {
      longNoteRenderSamples.push(await open("Long performance note"));
      const metrics = await cdp.send("Performance.getMetrics");
      heapSamples.push(metrics.metrics.find((metric) => metric.name === "JSHeapUsedSize")?.value ?? null);
      await close();
    }
    await context.close();

    return {
      label,
      commit: requestedCommit || execFileSync("git", ["rev-parse", "HEAD"], { cwd: repoRoot, encoding: "utf8" }).trim(),
      workload: {
        browser: "Playwright Chromium, headless, 1280x900",
        shortCharacters: shortBody.length,
        longCharacters: longBody.length,
        warmModalSamples: warmModal.length,
        typingSamples: typingSamples.length,
        charactersPerTypingSample: 200,
        cursorMovementSamples: cursorMovementSamples.length,
        cursorMovesPerSample: 200,
        annotatedTypingSamples: annotatedTypingSamples.length,
        charactersPerAnnotatedTypingSample: 100,
        transitionSamples: transitionSamples.length,
		transition: transitionName,
		longNoteSamples: longNoteRenderSamples.length,
		heapSamples: heapSamples.length,
      },
      vendor: vendorSizes(),
      goBuildMs: Number(buildMs.toFixed(2)),
      coldEditorInitializationMs: Number(coldEditorInitializationMs.toFixed(2)),
      warmTodoModal: summary(warmModal),
      typing200Characters: summary(typingSamples),
      cursorMovement200: summary(cursorMovementSamples),
      annotatedTyping100Characters: summary(annotatedTypingSamples),
      formattedModeTransition: summary(transitionSamples),
      longNoteRender: summary(longNoteRenderSamples),
      jsHeapUsedBytesAfterLongNote: {
        median: median(heapSamples.filter((value) => value != null)),
        samples: heapSamples,
      },
    };
  } catch (error) {
    if (stderr) console.error(stderr);
    throw error;
  } finally {
    if (browser) await browser.close().catch(() => {});
    server.kill("SIGTERM");
    await new Promise((resolve) => {
      const timeout = setTimeout(resolve, 5_000);
      server.once("exit", () => {
        clearTimeout(timeout);
        resolve();
      });
    });
    await fs.promises.rm(tempRoot, { recursive: true, force: true }).catch(() => {});
  }
}

const result = await measure();
const json = `${JSON.stringify(result, null, 2)}\n`;
if (output) await fs.promises.writeFile(path.resolve(output), json, "utf8");
process.stdout.write(json);
