/**
 * Isolated Chromium regression: logout return_to must not leave the app origin.
 * Spawns a disposable Full Mode binary and a second local origin as the attacker.
 */
import { execFileSync, spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";

const webDir = path.resolve(__dirname, "..");
const repoRoot = path.resolve(webDir, "..", "..", "..");

type Instance = {
  proc: ChildProcessWithoutNullStreams;
  url: string;
  dataDir: string;
  sqlitePath: string;
  stderr: () => string;
};

let binary = "";
let tmpRoot = "";
let instance: Instance | undefined;
let attacker: http.Server | null = null;
let attackerUrl = "";
let attackerHits = 0;
const startedInstances = new Set<Instance>();

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  test.setTimeout(300_000);
  tmpRoot = await fs.promises.mkdtemp(path.join(os.tmpdir(), "scrumboy-logout-origin-"));
  try {
    binary = path.join(tmpRoot, process.platform === "win32" ? "scrumboy.exe" : "scrumboy");
    assertWithin(tmpRoot, binary, "qualification binary");
    execFileSync("go", ["build", "-o", binary, "./cmd/scrumboy"], { cwd: repoRoot, stdio: "inherit" });

    const attackerPort = await freePort();
    attackerUrl = `http://127.0.0.1:${attackerPort}`;
    attacker = http.createServer((_req, res) => {
      attackerHits += 1;
      res.writeHead(200, { "Content-Type": "text/plain" });
      res.end("attacker");
    });
    await new Promise<void>((resolve, reject) => {
      attacker?.once("error", reject);
      attacker?.listen(attackerPort, "127.0.0.1", () => resolve());
    });

    instance = await startInstance();
  } catch (error) {
    const stopped = await Promise.allSettled([...startedInstances].map((started) => stopInstance(started)));
    const attackerClosed = await closeAttacker().then(() => null, (cleanupError: unknown) => cleanupError);
    const cleanupFailures = [
      ...stopped.filter((result) => result.status === "rejected").map((result) => String(result.reason)),
      ...(attackerClosed ? [String(attackerClosed)] : []),
    ];
    if (cleanupFailures.length) {
      throw new Error(`setup failed: ${error}; cleanup failed: ${cleanupFailures.join("; ")}`);
    }
    throw error;
  }
});

test.afterAll(async () => {
  const failures: string[] = [];
  const stopped = await Promise.allSettled([...startedInstances].map((started) => stopInstance(started)));
  for (const result of stopped) {
    if (result.status === "rejected") failures.push(String(result.reason));
  }
  try {
    await closeAttacker();
  } catch (error) {
    failures.push(String(error));
  }
  if (tmpRoot) {
    assertWithin(os.tmpdir(), tmpRoot, "qualification root");
    if (!path.basename(tmpRoot).startsWith("scrumboy-logout-origin-")) {
      throw new Error(`unexpected qualification root ${tmpRoot}`);
    }
    try {
      await fs.promises.rm(tmpRoot, { recursive: true, force: true });
    } catch (error) {
      failures.push(String(error));
    }
  }
  if (failures.length) throw new Error(`qualification cleanup failed: ${failures.join("; ")}`);
});

test("attacker origin counter records an intentional visit", async ({ page }) => {
  const hitsBefore = attackerHits;
  await page.goto(attackerUrl, { waitUntil: "domcontentloaded" });
  expect(attackerHits).toBeGreaterThan(hitsBefore);
  expect(new URL(page.url()).origin).toBe(new URL(attackerUrl).origin);
});

test("logout HTTP responses collapse invalid return_to and preserve valid same-origin paths", async ({ request }) => {
  const appOrigin = new URL(instance!.url).origin;
  const attackerHost = new URL(attackerUrl).host;
  const hostiles = [
    `//${attackerHost}/`,
    `/\t//${attackerHost}/`,
    `/%09//${attackerHost}/`,
    `https://${attackerHost}/`,
  ];
  for (const returnTo of hostiles) {
    const res = await request.post(`${instance!.url}/api/auth/logout`, { form: { return_to: returnTo } });
    expect(res.status(), `HTTP status for ${JSON.stringify(returnTo)}`).toBe(200);
    const html = await res.text();
    const match = html.match(/content="0;url=([^"]+)"/i);
    expect(match, `meta refresh missing for return_to ${JSON.stringify(returnTo)}`).toBeTruthy();
    const refreshTarget = (match?.[1] || "/").replace(/&amp;/g, "&");
    expect(refreshTarget).toBe("/");
    expect(new URL(refreshTarget, instance!.url).origin).toBe(appOrigin);
  }

  const valid = await request.post(`${instance!.url}/api/auth/logout`, {
    form: { return_to: "/dashboard?view=mine" },
  });
  expect(valid.status()).toBe(200);
  const validHTML = await valid.text();
  const validMatch = validHTML.match(/content="0;url=([^"]+)"/i);
  expect(validMatch?.[1]?.replace(/&amp;/g, "&")).toBe("/dashboard?view=mine");
});

test("Chromium logout navigation stays on the application origin", async ({ page }) => {
  const appOrigin = new URL(instance!.url).origin;
  const attackerHost = new URL(attackerUrl).host;
  const hostiles = [
    `//${attackerHost}/`,
    `/\t//${attackerHost}/`,
    `/%09//${attackerHost}/`,
    `https://${attackerHost}/`,
  ];
  for (const returnTo of hostiles) {
    const hitsBefore = attackerHits;
    await submitLogoutAndWait(page, returnTo, "/", "");
    expect(new URL(page.url()).origin).toBe(appOrigin);
    expect(new URL(page.url()).pathname).toBe("/");
    expect(attackerHits).toBe(hitsBefore);
  }

  const hitsBeforeValid = attackerHits;
  await submitLogoutAndWait(page, "/dashboard?view=mine", "/dashboard", "?view=mine");
  const landed = new URL(page.url());
  expect(landed.origin).toBe(appOrigin);
  expect(landed.pathname).toBe("/dashboard");
  expect(landed.search).toBe("?view=mine");
  expect(attackerHits).toBe(hitsBeforeValid);
});

async function submitLogoutAndWait(page: Page, returnTo: string, expectedPath: string, expectedSearch: string): Promise<void> {
  const logoutURL = `${instance!.url}/api/auth/logout`;
  const appOrigin = new URL(instance!.url).origin;
  await page.goto(`${instance!.url}/`, { waitUntil: "domcontentloaded" });
  await page.evaluate(({ action, dest }) => {
    const form = document.createElement("form");
    form.method = "POST";
    form.action = action;
    const input = document.createElement("input");
    input.type = "hidden";
    input.name = "return_to";
    input.value = dest;
    form.appendChild(input);
    const button = document.createElement("button");
    button.type = "submit";
    button.id = "logout-return-to-submit";
    form.appendChild(button);
    document.body.appendChild(form);
  }, { action: logoutURL, dest: returnTo });

  await Promise.all([
    page.waitForResponse((res) => res.url().includes("/api/auth/logout") && res.request().method() === "POST"),
    page.locator("#logout-return-to-submit").click(),
  ]);

  await page.waitForFunction(
    ({ origin, path, search }) => location.origin === origin && location.pathname === path && location.search === search,
    { origin: appOrigin, path: expectedPath, search: expectedSearch },
    { timeout: 20_000 },
  );
}

async function startInstance(): Promise<Instance> {
  const instanceDataDir = path.resolve(await fs.promises.mkdtemp(path.join(tmpRoot, "data-")));
  const sqlitePath = path.join(instanceDataDir, "app.db");
  assertWithin(tmpRoot, instanceDataDir, "instance data directory");
  assertWithin(instanceDataDir, sqlitePath, "sqlite path");
  await assertAbsent(sqlitePath, "disposable sqlite path");

  const instancePort = await freePort();
  const url = `http://127.0.0.1:${instancePort}`;
  const instanceTemp = path.join(instanceDataDir, "tmp");
  const instanceHome = path.join(instanceDataDir, "home");
  await fs.promises.mkdir(instanceTemp, { recursive: true });
  await fs.promises.mkdir(instanceHome, { recursive: true });

  const childEnv: NodeJS.ProcessEnv = {
    PATH: process.env.PATH,
    SYSTEMROOT: process.env.SystemRoot || process.env.SYSTEMROOT,
    WINDIR: process.env.WINDIR,
    COMSPEC: process.env.ComSpec || process.env.COMSPEC,
    PATHEXT: process.env.PATHEXT,
    LANG: "C",
    TZ: "UTC",
    HOME: instanceHome,
    USERPROFILE: instanceHome,
    APPDATA: path.join(instanceHome, "AppData", "Roaming"),
    LOCALAPPDATA: path.join(instanceHome, "AppData", "Local"),
    TEMP: instanceTemp,
    TMP: instanceTemp,
    TMPDIR: instanceTemp,
    NO_PROXY: "127.0.0.1,localhost",
    SCRUMBOY_MODE: "full",
    DATA_DIR: instanceDataDir,
    SQLITE_PATH: sqlitePath,
    BIND_ADDR: `127.0.0.1:${instancePort}`,
    SCRUMBOY_TLS_CERT: path.join(instanceDataDir, "no-cert"),
    SCRUMBOY_TLS_KEY: path.join(instanceDataDir, "no-key"),
  };

  let stderr = "";
  const proc = spawn(binary, [], { cwd: repoRoot, env: childEnv, stdio: ["ignore", "pipe", "pipe"] });
  proc.stderr.on("data", (chunk) => { stderr += String(chunk); });
  proc.stdout.on("data", () => {});
  const inst: Instance = { proc, url, dataDir: instanceDataDir, sqlitePath, stderr: () => stderr };
  startedInstances.add(inst);
  try {
    await waitForServer(url, 120_000);
    const database = await fs.promises.stat(sqlitePath);
    if (!database.isFile()) throw new Error("disposable database was not created as a file");
    assertWithin(tmpRoot, sqlitePath, "started sqlite path");
    assertWithin(tmpRoot, instanceDataDir, "started data directory");
  } catch (error) {
    await stopInstance(inst);
    throw new Error(`server failed to start: ${error}\n${stderr}`);
  }
  return inst;
}

async function stopInstance(inst: Instance | undefined): Promise<void> {
  if (!inst) return;
  if (inst.proc.exitCode === null && inst.proc.signalCode === null) {
    inst.proc.kill("SIGTERM");
    if (!await waitForExit(inst.proc, 10_000)) {
      inst.proc.kill("SIGKILL");
      if (!await waitForExit(inst.proc, 10_000)) throw new Error(`server process ${inst.proc.pid} did not exit`);
    }
  }
  startedInstances.delete(inst);
}

async function closeAttacker(): Promise<void> {
  const server = attacker;
  attacker = null;
  if (!server) return;
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
}

async function waitForExit(proc: ChildProcessWithoutNullStreams, timeoutMs: number): Promise<boolean> {
  if (proc.exitCode !== null || proc.signalCode !== null) return true;
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      proc.removeListener("exit", onExit);
      resolve(false);
    }, timeoutMs);
    const onExit = () => {
      clearTimeout(timer);
      resolve(true);
    };
    proc.once("exit", onExit);
  });
}

function assertWithin(root: string, target: string, label: string): void {
  const relative = path.relative(path.resolve(root), path.resolve(target));
  if (relative === "" || (!relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative))) return;
  throw new Error(`${label} is outside the disposable qualification root: ${target}`);
}

async function assertAbsent(target: string, label: string): Promise<void> {
  try {
    await fs.promises.stat(target);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
  throw new Error(`${label} already exists: ${target}`);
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
      /* retry */
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`timeout waiting for ${url}`);
}
