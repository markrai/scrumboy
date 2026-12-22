import { execFileSync, spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import zlib from "node:zlib";
import { chromium } from "@playwright/test";

const USAGE = `Usage: node scripts/qualify-live-notes-performance.mjs [options]

  --target label=path   Checkout to measure. Repeat to interleave several; the first is the reference.
  --rounds n            Interleaved rounds per target (default 1).
  --only a,b            Run only the named workloads.
  --profile dir         Write one V8 CPU profile per interactive workload from an extra unpooled round.
  --output file         Write the JSON report to a file.
  --allow-stale-dist    Record, rather than reject, generated assets that differ from their source.

  --repo path, --label name and --commit sha remain available for a single target.`;

const OWNER = {
  email: "live-notes-performance@example.com",
  password: "password123",
  name: "Live Notes Performance",
};
const VIEWPORT = { width: 1280, height: 900 };
const BURST_CHARACTERS = 200;
const PACED_KEYS = 40;
const SETTLE_MS = 180;
const INK_STROKES = 60;
const DENSE_INK_STROKES = 700;

const EQUIVALENT = "equivalent";
const SAME_TASK = "same-task-different-presentation";
const FEATURE_ONLY = "feature-only";
const REFERENCE_ONLY = "legacy-only";

const WORKLOADS = {
  coldOpen: { comparability: SAME_TASK, description: "First dialog open after page load, short note" },
  warmOpenShort: { comparability: SAME_TASK, description: "Repeated dialog open, short note" },
  openLong: { comparability: SAME_TASK, description: "Dialog open, long note" },
  openImages: { comparability: SAME_TASK, description: "Dialog open until the first visible images have loaded" },
  openTables: { comparability: SAME_TASK, description: "Dialog open, long note with many tables" },
  typeShort: { comparability: SAME_TASK, description: "Typing in a short note without ink" },
  typeLong: { comparability: SAME_TASK, description: "Typing in the middle of a long note without ink" },
  typeImages: { comparability: SAME_TASK, description: "Typing in a note with inline images" },
  typeTables: { comparability: SAME_TASK, description: "Typing in prose between tables in a long note" },
  typeLegacyInk: { comparability: EQUIVALENT, description: "Typing under version 1 ink on the source layout" },
  typeLegacyInkLong: { comparability: EQUIVALENT, description: "Typing in a long note under version 1 ink using the configured editor" },
  typeAppendInk: { comparability: FEATURE_ONLY, description: "Appending prose below compatible version 2 ink; ink stays visible" },
  typeIncompatibleInk: { comparability: FEATURE_ONLY, description: "Editing text under version 2 ink; original strokes remain visible" },
  cursorShort: { comparability: SAME_TASK, description: "200 selection changes, short note" },
  cursorLong: { comparability: SAME_TASK, description: "200 selection changes, long note" },
  cursorTables: { comparability: SAME_TASK, description: "200 selection changes, long note with many tables" },
  cursorCompatibleInk: { comparability: FEATURE_ONLY, description: "200 selection changes over compatible version 2 ink" },
  liveToDraw: { comparability: FEATURE_ONLY, description: "Live to active Draw, short note" },
  drawToLive: { comparability: FEATURE_ONLY, description: "Active Draw to editable Live, short note" },
  liveToDrawLong: { comparability: FEATURE_ONLY, description: "Live to active Draw, long note" },
  drawToLiveLong: { comparability: FEATURE_ONLY, description: "Active Draw to editable Live, long note" },
  legacyInkToggleOn: { comparability: REFERENCE_ONLY, description: "Legacy ink toggle on; text layout does not change" },
  legacyPreviewOpen: { comparability: REFERENCE_ONLY, description: "Markdown to legacy Preview" },
  drawLegacyInk: { comparability: EQUIVALENT, description: "Drawing over existing version 1 ink" },
  drawDenseInk: { comparability: EQUIVALENT, description: "Drawing over dense version 1 ink" },
  drawInk: { comparability: FEATURE_ONLY, description: "Drawing over existing version 2 ink" },
  heapCycles: { comparability: SAME_TASK, description: "Collected heap across repeated opens and closes" },
};

function parseArguments(argv) {
  const options = { targets: [], rounds: 1, only: null, profile: "", output: "", allowStaleDist: false };
  let repo = "";
  let label = "";
  let commit = "";
  for (let index = 0; index < argv.length; index += 1) {
    const name = argv[index];
    if (name === "--help") {
      process.stdout.write(`${USAGE}\n`);
      process.exit(0);
    }
    if (name === "--allow-stale-dist") {
      options.allowStaleDist = true;
      continue;
    }
    const value = argv[index + 1];
    if (value === undefined) throw new Error(`missing value for ${name}\n${USAGE}`);
    index += 1;
    if (name === "--target") {
      const equals = value.indexOf("=");
      if (equals < 1) throw new Error("--target expects label=path");
      options.targets.push({ label: value.slice(0, equals), root: path.resolve(value.slice(equals + 1)), commit: "" });
    } else if (name === "--rounds") options.rounds = Math.max(1, Number.parseInt(value, 10) || 1);
    else if (name === "--only") options.only = new Set(value.split(",").map((item) => item.trim()).filter(Boolean));
    else if (name === "--profile") options.profile = path.resolve(value);
    else if (name === "--output") options.output = path.resolve(value);
    else if (name === "--repo") repo = value;
    else if (name === "--label") label = value;
    else if (name === "--commit") commit = value;
    else throw new Error(`unknown option ${name}\n${USAGE}`);
  }
  if (options.targets.length === 0) {
    const root = path.resolve(repo || path.resolve(import.meta.dirname, "..", "..", "..", ".."));
    options.targets.push({ label: label || path.basename(root), root, commit });
  }
  for (const name of options.only ?? []) {
    if (!(name in WORKLOADS)) throw new Error(`unknown workload ${name}`);
  }
  return options;
}

const round = (value, digits = 3) => Number(value.toFixed(digits));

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
    count: values.length,
    median: round(median(values)),
    p95: round(percentile(values, 0.95)),
    samples: values.map((value) => round(value)),
  };
}

const sha256 = (bytes) => crypto.createHash("sha256").update(bytes).digest("hex");
const normalized = (file) => Buffer.from(fs.readFileSync(file, "utf8").replace(/\r\n/g, "\n"));

function listFiles(root, accept) {
  const found = [];
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    const full = path.join(root, entry.name);
    if (entry.isDirectory()) found.push(...listFiles(full, accept));
    else if (accept(full)) found.push(full);
  }
  return found.sort();
}

function treeHash(root, accept) {
  const hash = crypto.createHash("sha256");
  for (const file of listFiles(root, accept)) {
    hash.update(path.relative(root, file).replaceAll("\\", "/"));
    hash.update(normalized(file));
  }
  return hash.digest("hex");
}

function compressedSizes(bytes) {
  return {
    rawBytes: bytes.length,
    gzipBytes: zlib.gzipSync(bytes, { level: 9 }).length,
    brotliBytes: zlib.brotliCompressSync(bytes, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 11 } }).length,
  };
}

function footprint(webRoot) {
  const scripts = listFiles(path.join(webRoot, "dist"), (file) => file.endsWith(".js"));
  const notes = scripts.filter((file) => /[\\/](?:dialogs[\\/]todo[^\\/]*|dialogs[\\/]public-todo|drawing[\\/][^\\/]+)\.js$/.test(file));
  return {
    codemirrorVendor: compressedSizes(normalized(path.join(webRoot, "vendor", "codemirror.min.js"))),
    distScripts: compressedSizes(Buffer.concat(scripts.map(normalized))),
    notesDistScripts: compressedSizes(Buffer.concat(notes.map(normalized))),
    stylesheet: compressedSizes(normalized(path.join(webRoot, "styles.css"))),
  };
}

function git(root, ...args) {
  return execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
}

function verifyGeneratedAssets(target, tempRoot) {
  const webRoot = path.join(target.root, "internal", "httpapi", "web");
  const compiler = path.resolve(import.meta.dirname, "..", "node_modules", "typescript", "bin", "tsc");
  const outDir = path.join(tempRoot, "compiled");
  try {
    execFileSync(process.execPath, [compiler, "-p", path.join(webRoot, "tsconfig.json"), "--outDir", outDir], { stdio: "ignore" });
  } catch {
    if (!fs.existsSync(outDir)) throw new Error(`TypeScript emitted nothing for ${target.label}`);
  }
  const stale = [];
  const compiled = listFiles(outDir, (file) => file.endsWith(".js"));
  for (const file of compiled) {
    const relative = path.relative(outDir, file);
    const generated = path.join(webRoot, "dist", relative);
    if (!fs.existsSync(generated) || !normalized(file).equals(normalized(generated))) stale.push(relative.replaceAll("\\", "/"));
  }
  return {
    compiler: execFileSync(process.execPath, [compiler, "-v"], { encoding: "utf8" }).trim(),
    compiledModules: compiled.length,
    staleModules: stale,
    sourceHash: treeHash(path.join(webRoot, "modules"), (file) => file.endsWith(".ts") && !file.includes(".test.")),
    distHash: treeHash(path.join(webRoot, "dist"), (file) => file.endsWith(".js")),
  };
}

function prepareTarget(target, workRoot, options) {
  const tempRoot = path.join(workRoot, target.label.replace(/[^\w.-]/g, "_"));
  fs.mkdirSync(tempRoot, { recursive: true });
  const assets = verifyGeneratedAssets(target, tempRoot);
  if (assets.staleModules.length > 0 && !options.allowStaleDist) {
    throw new Error(`${target.label}: generated assets do not match their source: ${assets.staleModules.join(", ")}`);
  }
  const binary = path.join(tempRoot, process.platform === "win32" ? "scrumboy.exe" : "scrumboy");
  execFileSync("go", ["build", "-o", binary, "./cmd/scrumboy"], { cwd: target.root, stdio: "inherit" });
  const webRoot = path.join(target.root, "internal", "httpapi", "web");
  return {
    ...target,
    webRoot,
    tempRoot,
    binary,
    provenance: {
      commit: target.commit || git(target.root, "rev-parse", "HEAD"),
      modifiedFiles: git(target.root, "diff", "--name-only", "HEAD").split("\n").filter(Boolean),
      ...assets,
    },
    footprint: footprint(webRoot),
    collected: {},
  };
}

async function freePort() {
  return await new Promise((resolve, reject) => {
    const server = net.createServer();
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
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
      void 0;
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(`timeout waiting for ${url}`);
}

function apiClient(url) {
  const jar = new Map();
  const remember = (headers) => {
    for (const header of headers.getSetCookie()) {
      const [nameValue, ...attributes] = header.split(";").map((value) => value.trim());
      const equals = nameValue.indexOf("=");
      if (equals < 0) continue;
      const cookie = { name: nameValue.slice(0, equals), value: nameValue.slice(equals + 1), path: "/" };
      for (const attribute of attributes) {
        if (attribute.toLowerCase().startsWith("path=")) cookie.path = attribute.slice(5);
      }
      jar.set(cookie.name, cookie);
    }
  };
  const send = async (method, pathname, body, headers) => {
    const response = await fetch(`${url}${pathname}`, {
      method,
      headers: { ...headers, "X-Scrumboy": "1", Cookie: [...jar.values()].map((cookie) => `${cookie.name}=${cookie.value}`).join("; ") },
      body,
    });
    remember(response.headers);
    const data = response.status === 204 ? null : await response.json().catch(() => null);
    if (!response.ok) throw new Error(`${method} ${pathname} -> ${response.status} ${JSON.stringify(data)}`);
    return data;
  };
  return {
    cookies: () => [...jar.values()],
    json: (method, pathname, body) => send(method, pathname, body === undefined ? undefined : JSON.stringify(body), { "Content-Type": "application/json" }),
    upload: (pathname, name, bytes) => {
      const form = new FormData();
      form.append("file", new Blob([bytes], { type: "image/png" }), name);
      return send("POST", pathname, form, {});
    },
  };
}

function crc32(bytes) {
  let value = ~0;
  for (const byte of bytes) {
    value ^= byte;
    for (let bit = 0; bit < 8; bit += 1) value = (value >>> 1) ^ (0xedb88320 & -(value & 1));
  }
  return ~value >>> 0;
}

function pngChunk(type, data) {
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const checksum = Buffer.alloc(4);
  checksum.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, checksum]);
}

function png(width, height, seedValue) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width * 3; x += 1) raw[y * (width * 3 + 1) + 1 + x] = (x * 7 + y * 13 + seedValue * 31) & 0xff;
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", header),
    pngChunk("IDAT", zlib.deflateSync(raw)),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

function inkStrokes(template, count, maxX, maxY) {
  return Array.from({ length: count }, (_, index) => ({
    ...template,
    id: `${template.id.slice(0, 4)}perf${String(index).padStart(6, "0")}`,
    points: Array.from({ length: 24 }, (_, step) => [
      round(12 + ((index * 17 + step * 6) % (maxX - 24)), 2),
      round(8 + ((index * 5 + step) % (maxY - 16)), 2),
      0.5,
    ]),
  }));
}

const STROKE_TEMPLATE = { id: "stk_perf", tool: "pen", color: "#111827", size: 3, opacity: 1, createdAt: 1_760_000_000_000 };

const PROSE_LINES = [
  "The team agreed on the first milestone",
  "Everyone reviews the notes before the call",
  "Follow up with design about the empty state",
  "Keep the rollout small and easy to revert",
  "Write down what we learned at the end",
];

const SHORT_BODY = [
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

const LONG_UNIT = `${SHORT_BODY}\n\n- nested **content** with Unicode Ω 🧪\n`;
const LONG_BODY = LONG_UNIT.repeat(Math.floor(19_000 / LONG_UNIT.length)).slice(0, 19_000);
const TABLE_UNIT = "Section paragraph with **bold** text\n\n| Item | Qty | Note |\n|:--|--:|:-:|\n| Apples | 3 | *fresh* |\n| Pears | 12 | `code` |\n\n";
const TABLES_BODY = TABLE_UNIT.repeat(Math.floor(12_000 / TABLE_UNIT.length));

async function seed(client) {
  const project = await client.json("POST", "/api/projects", { name: "Live Notes Performance" });
  const base = `/api/board/${project.slug}`;
  const legacyInk = { version: 1, width: 460, height: 400, strokes: inkStrokes(STROKE_TEMPLATE, INK_STROKES, 420, 120) };
  const images = [];
  for (let index = 0; index < 6; index += 1) {
    const asset = await client.upload(`${base}/assets`, `image-${index}.png`, png(320 + index, 180 + index, index));
    const id = /[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/.exec(JSON.stringify(asset))?.[0];
    if (!id) throw new Error(`upload returned no asset id: ${JSON.stringify(asset)}`);
    images.push(`Paragraph ${index} about the picture below\n![image ${index}|160](/api/assets/${id})`);
  }
  const denseInk = { ...legacyInk, strokes: inkStrokes(STROKE_TEMPLATE, DENSE_INK_STROKES, 420, 120) };
  const notes = {
    "Perf short": { body: SHORT_BODY },
    "Perf long": { body: LONG_BODY },
    "Perf tables": { body: TABLES_BODY },
    "Perf images": { body: `${images.join("\n")}\nClosing paragraph` },
    "Perf legacy ink": { body: SHORT_BODY, notesInk: legacyInk },
    "Perf legacy extended ink": { body: LONG_BODY, notesInk: legacyInk },
    "Perf dense ink": { body: SHORT_BODY, notesInk: denseInk },
    "Perf append ink": { body: PROSE_LINES.join("\n") },
    "Perf formatted ink": { body: SHORT_BODY },
  };
  for (const [title, note] of Object.entries(notes)) await client.json("POST", `${base}/todos`, { title, ...note });
  return project;
}

function installPageHelpers() {
  const frame = () => new Promise((resolve) => requestAnimationFrame(() => resolve()));
  const ink = () => document.querySelector("#todoBodyEditor svg.notes-ink-layer");
  const view = () => window.ScrumboyCodeMirror.EditorView.findFromDOM(document.querySelector("#todoBodyEditor .cm-editor"));
  const visible = (element) => !!element && element.getClientRects().length > 0;
  const until = async (condition, label, timeout = 15_000) => {
    const deadline = performance.now() + timeout;
    while (!condition()) {
      if (performance.now() > deadline) throw new Error(`timeout: ${label}`);
      await frame();
    }
  };
  const inkState = () => {
    const svg = ink();
    const group = svg?.querySelector(".drawing-strokes");
    return {
      active: !!svg?.classList.contains("notes-ink-layer--drawing"),
      strokes: group?.childElementCount ?? 0,
      strokesVisible: !!group && group.childElementCount > 0 && group.style.display !== "none",
    };
  };
  window.__notesPerf = {
    frame,
    inkState,
    drawingActive: () => inkState().active && getComputedStyle(ink()).pointerEvents !== "none",
    editable: () => view().contentDOM.isContentEditable && !view().state.readOnly,
    text: () => view().state.doc.toString(),
    presentation: () => view().dom.dataset.notesPresentation ?? "source",
    async open(title, expectation) {
      const card = [...document.querySelectorAll(".card[data-todo-local-id]")].find((element) => element.textContent.includes(title));
      if (!card) throw new Error(`missing card ${title}`);
      const started = performance.now();
      card.click();
      await until(() => document.querySelector("#todoDialog")?.open && visible(document.querySelector("#todoBodyEditor .cm-editor")), "editor visible");
      await until(() => view().state.doc.length > 0, "note loaded");
      if (expectation.strokes) await until(() => inkState().strokes >= expectation.strokes, "ink loaded");
      if (expectation.images) {
        await until(() => {
          const images = [...document.querySelectorAll("#todoBodyEditor img.todo-notes-image__img")];
          return images.length > 0 && images.every((image) => image.complete && image.naturalWidth > 0);
        }, "images loaded");
      }
      await frame();
      return performance.now() - started;
    },
    async activate(selector, condition, label) {
      const button = document.querySelector(selector);
      if (!button || button.disabled) throw new Error(`${selector} is unavailable`);
      const started = performance.now();
      button.click();
      await until(condition, label);
      await frame();
      return performance.now() - started;
    },
    placeCursor(position) {
      const editor = view();
      const target = Math.min(position, editor.state.doc.length);
      editor.focus();
      editor.dispatch({ selection: { anchor: target }, scrollIntoView: true });
      return target;
    },
    replaceRange(from, to, insert) {
      view().dispatch({ changes: { from, to, insert }, selection: { anchor: from + insert.length } });
    },
    async moveCursor(count) {
      const editor = view();
      const length = Math.max(1, editor.state.doc.length);
      const step = Math.max(1, Math.floor(length / count));
      const started = performance.now();
      for (let index = 0; index < count; index += 1) editor.dispatch({ selection: { anchor: (index * step) % length } });
      await frame();
      return performance.now() - started;
    },
    watchKeys() {
      const samples = [];
      const listener = () => {
        const started = performance.now();
        requestAnimationFrame(() => {
          const channel = new MessageChannel();
          channel.port1.onmessage = () => samples.push(performance.now() - started);
          channel.port2.postMessage(0);
        });
      };
      window.addEventListener("keydown", listener, true);
      return { samples, stop: () => window.removeEventListener("keydown", listener, true) };
    },
    watchStrokes() {
      const commits = [];
      let started = 0;
      const before = () => {
        started = performance.now();
      };
      const after = () => commits.push(performance.now() - started);
      window.addEventListener("pointerup", before, true);
      window.addEventListener("pointerup", after, false);
      return {
        commits,
        stop: () => {
          window.removeEventListener("pointerup", before, true);
          window.removeEventListener("pointerup", after, false);
        },
      };
    },
  };
}

const LEGACY_TOGGLE = ".notes-ink-toggle";

class Session {
  constructor(page, cdp, target, options, profiling) {
    this.page = page;
    this.cdp = cdp;
    this.target = target;
    this.options = options;
    this.profiling = profiling;
    this.isFeature = false;
  }

  wants(name) {
    return !this.options.only || this.options.only.has(name);
  }

  record(name, metric, values) {
    if (this.profiling) return;
    const workload = (this.target.collected[name] ??= {});
    (workload[metric] ??= []).push(...values);
  }

  note(name, key, value) {
    if (this.profiling) return;
    ((this.target.collected[name] ??= {}).notes ??= {})[key] = value;
  }

  call(method, ...args) {
    return this.page.evaluate(([name, values]) => window.__notesPerf[name](...values), [method, args]);
  }

  async settle() {
    await this.page.waitForTimeout(SETTLE_MS);
    await this.call("frame");
  }

  async metrics() {
    const { metrics } = await this.cdp.send("Performance.getMetrics");
    return Object.fromEntries(metrics.map(({ name, value }) => [name, value]));
  }

  async cpu(task) {
    const before = await this.metrics();
    const result = await task();
    const after = await this.metrics();
    const delta = (name) => (after[name] - before[name]) * 1000;
    return {
      result,
      taskMs: delta("TaskDuration"),
      scriptMs: delta("ScriptDuration"),
      layoutMs: delta("LayoutDuration") + delta("RecalcStyleDuration"),
    };
  }

  async open(title, expectation = {}) {
    const elapsed = await this.call("open", title, expectation);
    await this.settle();
    return elapsed;
  }

  async close() {
    await this.page.locator("#closeTodoBtn").click();
    const discard = this.page.locator("#confirmDialogConfirm");
    const dialog = this.page.locator("#todoDialog");
    for (let attempt = 0; attempt < 200 && (await dialog.isVisible()); attempt += 1) {
      if (await discard.isVisible().catch(() => false)) await discard.click();
      await this.page.waitForTimeout(10);
    }
    await dialog.waitFor({ state: "hidden" });
    await this.call("frame");
    await this.call("frame");
  }

  async enterDraw() {
    return await this.page.evaluate(
      (selector) => window.__notesPerf.activate(selector, () => window.__notesPerf.drawingActive(), "drawing active"),
      this.isFeature ? "#todoBodyDrawTab" : LEGACY_TOGGLE,
    );
  }

  async enterLive() {
    return await this.page.evaluate(
      (selector) => window.__notesPerf.activate(selector, () => !window.__notesPerf.inkState().active && window.__notesPerf.editable(), "editing active"),
      this.isFeature ? "#todoBodyLiveTab" : LEGACY_TOGGLE,
    );
  }

  async profile(name, task) {
    if (!this.profiling) return await task();
    await this.cdp.send("Profiler.enable");
    await this.cdp.send("Profiler.setSamplingInterval", { interval: 100 });
    await this.cdp.send("Profiler.start");
    try {
      return await task();
    } finally {
      const { profile } = await this.cdp.send("Profiler.stop");
      fs.mkdirSync(this.options.profile, { recursive: true });
      fs.writeFileSync(path.join(this.options.profile, `${this.target.label}-${name}.cpuprofile`), JSON.stringify(profile));
    }
  }

  async type(name, { position, prefix = "", ink }) {
    const { page } = this;
    const phrase = "steady typing keeps every sample alike ";
    const burst = phrase.repeat(Math.ceil(BURST_CHARACTERS / phrase.length)).slice(0, BURST_CHARACTERS);
    const paced = phrase.repeat(Math.ceil(PACED_KEYS / phrase.length)).slice(0, PACED_KEYS);
    const original = await this.call("text");
    const start = await this.call("placeCursor", position);
    const prepare = async () => {
      await this.call("placeCursor", start);
      if (prefix) await this.call("replaceRange", start, start, prefix);
      await this.settle();
    };
    const verify = async (typed) => {
      const current = await this.call("text");
      if (current !== original.slice(0, start) + prefix + typed + original.slice(start)) {
        throw new Error(`${name}: typed text did not reach the note intact`);
      }
      if (!ink) return;
      const state = await this.call("inkState");
      if (state.strokes < ink.strokes) throw new Error(`${name}: ink was not retained`);
      if (state.strokesVisible !== ink.visible) throw new Error(`${name}: ink visible=${state.strokesVisible}, expected ${ink.visible}`);
    };
    const restore = async (typed) => {
      await this.call("replaceRange", start, start + prefix.length + typed.length, "");
      await this.settle();
    };

    await prepare();
    await page.keyboard.type(burst);
    await this.settle();
    await verify(burst);
    await restore(burst);
    this.note(name, "presentation", await this.call("presentation"));

    for (let index = 0; index < 5; index += 1) {
      await prepare();
      const run = async () => await this.cpu(async () => {
        const started = performance.now();
        await page.keyboard.type(burst);
        await this.call("frame");
        return performance.now() - started;
      });
      const measured = index === 0 ? await this.profile(name, run) : await run();
      this.record(name, "burstWallMs", [measured.result]);
      this.record(name, "burstMainThreadMsPerKey", [measured.taskMs / BURST_CHARACTERS]);
      await this.settle();
      await verify(burst);
      await restore(burst);
    }

    for (let index = 0; index < 5; index += 1) {
      await prepare();
      await page.evaluate(() => {
        window.__keyWatch = window.__notesPerf.watchKeys();
      });
      const run = async () => await this.cpu(async () => {
        for (const key of paced) {
          await page.keyboard.type(key);
          await this.call("frame");
          await this.call("frame");
        }
      });
      const measured = index === 0 ? await this.profile(`${name}-paced`, run) : await run();
      const latency = await page.evaluate(() => {
        window.__keyWatch.stop();
        return window.__keyWatch.samples;
      });
      this.record(name, "pacedKeyToFrameMs", latency);
      this.record(name, "pacedMainThreadMsPerKey", [measured.taskMs / PACED_KEYS]);
      this.record(name, "pacedScriptMsPerKey", [measured.scriptMs / PACED_KEYS]);
      this.record(name, "pacedStyleLayoutMsPerKey", [measured.layoutMs / PACED_KEYS]);
      await this.settle();
      await verify(paced);
      await restore(paced);
    }
  }

  async cursor(name) {
    this.note(name, "presentation", await this.call("presentation"));
    await this.call("moveCursor", 200);
    await this.settle();
    for (let index = 0; index < 5; index += 1) {
      const run = async () => await this.cpu(async () => await this.call("moveCursor", 200));
      const measured = index === 0 ? await this.profile(name, run) : await run();
      this.record(name, "wallMs", [measured.result]);
      this.record(name, "mainThreadMs", [measured.taskMs]);
      await this.settle();
    }
  }

  async transitions(toDraw, toLive) {
    const draw = async () => await this.cpu(async () => {
      const elapsed = await this.enterDraw();
      await this.settle();
      return elapsed;
    });
    const live = async () => await this.cpu(async () => {
      const elapsed = await this.enterLive();
      await this.settle();
      return elapsed;
    });
    await draw();
    await live();
    const run = async () => {
      for (let index = 0; index < 8; index += 1) {
        const started = await draw();
        this.record(toDraw, "wallMs", [started.result]);
        this.record(toDraw, "mainThreadMs", [started.taskMs]);
        const ended = await live();
        if (!toLive) continue;
        this.record(toLive, "wallMs", [ended.result]);
        this.record(toLive, "mainThreadMs", [ended.taskMs]);
      }
    };
    await this.profile(toDraw, run);
  }

  async stroke(index, steps = 40) {
    const box = await this.page.locator("#todoBodyEditor .cm-scroller").boundingBox();
    if (!box) throw new Error("drawing surface has no geometry");
    const y = box.y + 14 + (index % 6) * 9;
    await this.page.mouse.move(box.x + 24, y);
    await this.page.mouse.down();
    await this.page.mouse.move(box.x + 24 + 260, y + 6, { steps });
    await this.page.mouse.up();
  }

  async draw(name) {
    const count = 8;
    this.note(name, "presentation", await this.call("presentation"));
    await this.enterDraw();
    await this.settle();
    const initial = (await this.call("inkState")).strokes;
    await this.stroke(0);
    await this.settle();
    await this.page.evaluate(() => {
      window.__strokeWatch = window.__notesPerf.watchStrokes();
    });
    await this.profile(name, async () => {
      for (let index = 0; index < count; index += 1) {
        const measured = await this.cpu(async () => {
          await this.stroke(index + 1);
          await this.settle();
        });
        this.record(name, "mainThreadMsPerStroke", [measured.taskMs]);
      }
    });
    this.record(name, "strokeCommitMs", await this.page.evaluate(() => {
      window.__strokeWatch.stop();
      return window.__strokeWatch.commits;
    }));
    const final = await this.call("inkState");
    if (final.strokes !== initial + count + 1) throw new Error(`${name}: expected ${initial + count + 1} strokes, found ${final.strokes}`);
    this.note(name, "initialStrokes", initial);
    await this.enterLive();
  }

  async seedLayoutInk(title) {
    await this.open(title);
    await this.enterDraw();
    await this.stroke(0, 12);
    await this.settle();
    const pattern = "**/api/board/*/todos/*";
    await this.page.route(pattern, async (route) => {
      const request = route.request();
      if (request.method() !== "PATCH") return await route.fallback();
      const payload = request.postDataJSON();
      const { layout, strokes } = payload.notesInk;
      payload.notesInk.strokes = inkStrokes(strokes[0], INK_STROKES, Math.min(420, layout.reference.width), 60);
      return await route.continue({ postData: JSON.stringify(payload) });
    });
    await this.page.locator("#saveTodoBtn").click();
    await this.page.locator("#todoDialog").waitFor({ state: "hidden" });
    await this.call("frame");
    await this.call("frame");
    await this.page.unroute(pattern);
    await this.open(title, { strokes: INK_STROKES });
    if (!(await this.call("inkState")).strokesVisible) throw new Error(`${title}: seeded handwriting is not compatible after reload`);
    await this.close();
  }

  async heap() {
    const collect = async () => {
      await this.cdp.send("HeapProfiler.collectGarbage");
      await this.cdp.send("HeapProfiler.collectGarbage");
      const metrics = await this.metrics();
      return { heap: metrics.JSHeapUsedSize, nodes: metrics.Nodes, listeners: metrics.JSEventListeners };
    };
    const titles = ["Perf long", "Perf legacy ink", "Perf images"];
    for (const title of titles) {
      await this.open(title);
      await this.close();
    }
    const samples = [await collect()];
    const blocks = 5;
    const cycles = 6;
    for (let block = 0; block < blocks; block += 1) {
      for (let cycle = 0; cycle < cycles; cycle += 1) {
        await this.open(titles[cycle % titles.length]);
        await this.close();
      }
      samples.push(await collect());
    }
    const growth = (key) => (samples.at(-1)[key] - samples[0][key]) / (blocks * cycles);
    this.record("heapCycles", "collectedHeapBytes", samples.map((sample) => sample.heap));
    this.record("heapCycles", "heapGrowthBytesPerCycle", [growth("heap")]);
    this.record("heapCycles", "nodeGrowthPerCycle", [growth("nodes")]);
    this.record("heapCycles", "listenerGrowthPerCycle", [growth("listeners")]);
  }

  async run() {
    const any = (...names) => names.some((name) => this.wants(name));
    const cold = await this.open("Perf short");
    this.isFeature = (await this.page.locator("#todoBodyDrawTab").count()) > 0;
    if (this.wants("coldOpen")) this.record("coldOpen", "wallMs", [cold]);
    await this.close();

    for (const [name, title, expectation, count] of [
      ["warmOpenShort", "Perf short", {}, 8],
      ["openLong", "Perf long", {}, 6],
      ["openImages", "Perf images", { images: true }, 6],
      ["openTables", "Perf tables", {}, 6],
    ]) {
      if (!this.wants(name)) continue;
      for (let index = 0; index < count; index += 1) {
        const measured = await this.cpu(async () => await this.open(title, expectation));
        this.record(name, "wallMs", [measured.result]);
        this.record(name, "mainThreadMs", [measured.taskMs]);
        await this.close();
      }
    }

    const inline = SHORT_BODY.indexOf("\n\n- [x]");
    const middle = LONG_BODY.indexOf("\n", Math.floor(LONG_BODY.length / 2));
    if (any("typeShort", "cursorShort")) {
      await this.open("Perf short");
      if (this.wants("typeShort")) await this.type("typeShort", { position: inline });
      if (this.wants("cursorShort")) await this.cursor("cursorShort");
      await this.close();
    }
    if (any("typeLong", "cursorLong")) {
      await this.open("Perf long");
      if (this.wants("typeLong")) await this.type("typeLong", { position: middle });
      if (this.wants("cursorLong")) await this.cursor("cursorLong");
      await this.close();
    }
    if (any("typeTables", "cursorTables")) {
      const tablesMiddle = TABLES_BODY.indexOf("Section paragraph", Math.floor(TABLES_BODY.length / 2)) + "Section paragraph".length;
      await this.open("Perf tables");
      if (this.wants("typeTables")) await this.type("typeTables", { position: tablesMiddle });
      if (this.wants("cursorTables")) await this.cursor("cursorTables");
      await this.close();
    }
    if (this.wants("typeImages")) {
      await this.open("Perf images", { images: true });
      await this.type("typeImages", { position: "Paragraph 0 about the picture below".length });
      await this.close();
    }
    for (const [name, title, position] of [
      ["typeLegacyInk", "Perf legacy ink", inline],
      ["typeLegacyInkLong", "Perf legacy extended ink", middle],
    ]) {
      if (!this.wants(name)) continue;
      await this.open(title, { strokes: INK_STROKES });
      await this.type(name, { position, ink: { visible: true, strokes: INK_STROKES } });
      await this.close();
    }
    for (const [name, title, strokes] of [
      ["drawLegacyInk", "Perf legacy ink", INK_STROKES],
      ["drawDenseInk", "Perf dense ink", DENSE_INK_STROKES],
    ]) {
      if (!this.wants(name)) continue;
      await this.open(title, { strokes });
      await this.draw(name);
      await this.close();
    }

    if (this.isFeature) await this.runLayoutInk(any, inline);
    else await this.runLegacyModes();
    if (this.wants("heapCycles") && !this.profiling) await this.heap();
  }

  async runLayoutInk(any, inline) {
    for (const [title, toDraw, toLive] of [
      ["Perf short", "liveToDraw", "drawToLive"],
      ["Perf long", "liveToDrawLong", "drawToLiveLong"],
    ]) {
      if (!any(toDraw, toLive)) continue;
      await this.open(title);
      await this.transitions(toDraw, toLive);
      await this.close();
    }
    if (this.wants("typeAppendInk")) {
      await this.seedLayoutInk("Perf append ink");
      await this.open("Perf append ink", { strokes: INK_STROKES });
      await this.type("typeAppendInk", { position: Number.MAX_SAFE_INTEGER, prefix: "\n", ink: { visible: true, strokes: INK_STROKES } });
      await this.close();
    }
    if (!any("typeIncompatibleInk", "cursorCompatibleInk", "drawInk")) return;
    const title = "Perf formatted ink";
    await this.seedLayoutInk(title);
    if (this.wants("cursorCompatibleInk")) {
      await this.open(title, { strokes: INK_STROKES });
      await this.cursor("cursorCompatibleInk");
      if (!(await this.call("inkState")).strokesVisible) throw new Error("cursor movement hid compatible ink");
      await this.close();
    }
    if (this.wants("typeIncompatibleInk")) {
      await this.open(title, { strokes: INK_STROKES });
      await this.type("typeIncompatibleInk", { position: inline, ink: { visible: true, strokes: INK_STROKES } });
      await this.close();
    }
    if (this.wants("drawInk")) {
      await this.open(title, { strokes: INK_STROKES });
      await this.draw("drawInk");
      await this.close();
    }
  }

  async runLegacyModes() {
    if (this.wants("legacyInkToggleOn")) {
      await this.open("Perf short");
      await this.transitions("legacyInkToggleOn", null);
      await this.close();
    }
    if (!this.wants("legacyPreviewOpen")) return;
    await this.open("Perf short");
    for (let index = 0; index < 8; index += 1) {
      const elapsed = await this.page.evaluate(() => window.__notesPerf.activate("#todoBodyPreviewTab", () => {
        const preview = document.querySelector("#todoBodyPreview");
        return !preview.hidden && preview.childElementCount > 0;
      }, "preview rendered"));
      this.record("legacyPreviewOpen", "wallMs", [elapsed]);
      await this.page.locator("#todoBodyWriteTab").click();
      await this.settle();
    }
    await this.close();
  }
}

async function verifyServedAssets(url, target) {
  const compared = ["dist/dialogs/todo.js", "dist/dialogs/todo-notes-editor.js", "dist/drawing/notes-ink.js", "vendor/codemirror.min.js", "styles.css"];
  if (fs.existsSync(path.join(target.webRoot, "dist", "dialogs", "todo-live-markdown.js"))) compared.push("dist/dialogs/todo-live-markdown.js");
  for (const relative of compared) {
    const response = await fetch(`${url}/${relative}`);
    const served = Buffer.from(await response.arrayBuffer());
    if (!response.ok || sha256(served) !== sha256(fs.readFileSync(path.join(target.webRoot, relative)))) {
      throw new Error(`${target.label}: served ${relative} differs from the checkout`);
    }
  }
  return compared;
}

async function runRound(target, options, profiling) {
  const dataDir = await fs.promises.mkdtemp(path.join(target.tempRoot, "data-"));
  const port = await freePort();
  const url = `http://127.0.0.1:${port}`;
  const server = spawn(target.binary, [], {
    cwd: target.tempRoot,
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
  server.stderr.on("data", (chunk) => (stderr = (stderr + String(chunk)).slice(-20_000)));
  let browser;
  try {
    await waitForServer(url);
    target.provenance.servedAssetsVerified = await verifyServedAssets(url, target);
    const client = apiClient(url);
    await client.json("POST", "/api/auth/bootstrap", OWNER);
    const project = await seed(client);
    browser = await chromium.launch({ headless: true });
    target.provenance.browser = `Chromium ${browser.version()}`;
    const context = await browser.newContext({ viewport: VIEWPORT, serviceWorkers: "block" });
    await context.addCookies(client.cookies().map((cookie) => ({ ...cookie, domain: "127.0.0.1", sameSite: "Lax", secure: false })));
    await context.addInitScript(installPageHelpers);
    const page = await context.newPage();
    const failures = [];
    page.on("pageerror", (error) => failures.push(error.message));
    const cdp = await context.newCDPSession(page);
    await cdp.send("Performance.enable");
    await page.goto(`${url}/${project.slug}`);
    await page.locator(".card[data-todo-local-id]", { hasText: "Perf formatted ink" }).waitFor();
    await new Session(page, cdp, target, options, profiling).run();
    if (failures.length > 0) throw new Error(`page errors: ${failures.join("; ")}`);
    await context.close();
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
    await fs.promises.rm(dataDir, { recursive: true, force: true }).catch(() => {});
  }
}

function targetReport(target) {
  const workloads = {};
  for (const [name, definition] of Object.entries(WORKLOADS)) {
    const collected = target.collected[name];
    if (!collected) continue;
    const { notes, ...metrics } = collected;
    workloads[name] = {
      ...definition,
      ...(notes ? { notes } : {}),
      metrics: Object.fromEntries(Object.entries(metrics).map(([metric, values]) => [metric, summary(values)])),
    };
  }
  return { label: target.label, provenance: target.provenance, footprint: target.footprint, workloads };
}

function compare(reference, candidate) {
  const rows = [];
  for (const [name, workload] of Object.entries(candidate.workloads)) {
    const base = reference.workloads[name];
    if (!base) {
      rows.push({ workload: name, comparable: false, reason: `${workload.comparability}: not present in ${reference.label}` });
      continue;
    }
    const samePresentation = !!base.notes?.presentation && base.notes.presentation === workload.notes?.presentation;
    for (const [metric, value] of Object.entries(workload.metrics)) {
      const before = base.metrics[metric];
      if (!before) continue;
      rows.push({
        workload: name,
        metric,
        comparable: true,
        comparability: samePresentation ? EQUIVALENT : workload.comparability,
        reference: before.median,
        candidate: value.median,
        changePercent: before.median === 0 ? null : round((value.median / before.median - 1) * 100, 1),
        referenceP95: before.p95,
        candidateP95: value.p95,
      });
    }
  }
  return { reference: reference.label, candidate: candidate.label, rows };
}

const options = parseArguments(process.argv.slice(2));
const workRoot = await fs.promises.mkdtemp(path.join(os.tmpdir(), "scrumboy-live-notes-perf-"));
try {
  const targets = options.targets.map((target) => prepareTarget(target, workRoot, options));
  for (let index = 0; index < options.rounds; index += 1) {
    for (const target of index % 2 === 0 ? targets : [...targets].reverse()) {
      process.stderr.write(`round ${index + 1}/${options.rounds}: ${target.label}\n`);
      await runRound(target, options, false);
    }
  }
  if (options.profile) {
    for (const target of targets) {
      process.stderr.write(`profile: ${target.label}\n`);
      await runRound(target, options, true);
    }
  }
  const reports = targets.map(targetReport);
  const result = {
    schema: 2,
    recordedAt: new Date().toISOString(),
    environment: {
      platform: `${os.type()} ${os.release()} ${os.arch()}`,
      cpu: os.cpus()[0]?.model.trim(),
      logicalCpus: os.cpus().length,
      node: process.version,
      viewport: VIEWPORT,
    },
    parameters: {
      rounds: options.rounds,
      burstCharacters: BURST_CHARACTERS,
      pacedKeys: PACED_KEYS,
      shortCharacters: SHORT_BODY.length,
      longCharacters: LONG_BODY.length,
      inkStrokes: INK_STROKES,
      denseInkStrokes: DENSE_INK_STROKES,
    },
    targets: reports,
    comparisons: reports.slice(1).map((report) => compare(reports[0], report)),
  };
  const json = `${JSON.stringify(result, null, 2)}\n`;
  if (options.output) await fs.promises.writeFile(options.output, json, "utf8");
  else process.stdout.write(json);
} finally {
  await fs.promises.rm(workRoot, { recursive: true, force: true }).catch(() => {});
}
