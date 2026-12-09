/** Focused Chromium qualification for the real Settings service-account auto-join flow. */
import { execFileSync, spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { expect, test } from "@playwright/test";

const webDir = path.resolve(__dirname, "..");
const repoRoot = path.resolve(webDir, "..", "..", "..");
const OWNER = { email: "service-auto-join-owner@example.test", password: "password123", name: "Auto Join Owner" };

type Instance = {
  proc: ChildProcessWithoutNullStreams;
  url: string;
  dataDir: string;
  stderr: () => string;
};

let binary = "";
let tmpRoot = "";
let instance: Instance | undefined;
let baseUrl = "";

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  test.setTimeout(360_000);
  tmpRoot = await fs.promises.mkdtemp(path.join(os.tmpdir(), "scrumboy-service-auto-join-browser-"));
  try {
    binary = path.join(tmpRoot, process.platform === "win32" ? "scrumboy.exe" : "scrumboy");
    assertWithin(tmpRoot, binary, "qualification binary");
    execFileSync("go", ["build", "-o", binary, "./cmd/scrumboy"], { cwd: repoRoot, stdio: "inherit" });
    instance = await startInstance();
    baseUrl = instance.url;
    const api = apiClient(baseUrl);
    await api.json("POST", "/api/auth/bootstrap", OWNER);
  } catch (error) {
    await stopInstance(instance).catch(() => {});
    throw error;
  }
});

test.afterAll(async () => {
  let stopFailure: unknown;
  try {
    await stopInstance(instance);
  } catch (error) {
    stopFailure = error;
  }
  if (tmpRoot) {
    assertWithin(os.tmpdir(), tmpRoot, "qualification root");
    if (!path.basename(tmpRoot).startsWith("scrumboy-service-auto-join-browser-")) {
      throw new Error(`unexpected qualification root ${tmpRoot}`);
    }
    await fs.promises.rm(tmpRoot, { recursive: true, force: true });
    try {
      await fs.promises.access(tmpRoot);
      throw new Error(`qualification root was not removed: ${tmpRoot}`);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  if (stopFailure) throw stopFailure;
});

test("future policy and one-time backfill remain distinct through actual Settings interactions", async ({ page, context }) => {
  test.setTimeout(360_000);
  const api = apiClient(baseUrl);
  await api.json("POST", "/api/auth/login", { email: OWNER.email, password: OWNER.password });
  const existing = await api.json<{ id: number; slug: string }>("POST", "/api/projects", { name: "Existing Backfill Board" });
  const account = await api.json<{ userId: number }>("POST", "/api/admin/service-accounts", { name: "Browser Bot" });

  await context.addCookies(api.cookies().map((cookie) => ({
    name: cookie.name,
    value: cookie.value,
    domain: "127.0.0.1",
    path: cookie.path || "/",
    httpOnly: cookie.httpOnly,
    secure: false,
    sameSite: "Lax" as const,
  })));

  const policyRequests: Record<string, unknown>[] = [];
  const backfillRequests: Record<string, unknown>[] = [];
  page.on("request", (request) => {
    const pathname = new URL(request.url()).pathname;
    if (request.method() === "PATCH" && pathname.endsWith(`/${account.userId}/auto-join`)) {
      policyRequests.push(request.postDataJSON());
    }
    if (request.method() === "POST" && pathname.endsWith(`/${account.userId}/project-memberships/backfill`)) {
      backfillRequests.push(request.postDataJSON());
    }
  });

  await page.goto(`${baseUrl}/${existing.slug}`);
  await expect(page.locator(".col__list").first()).toBeVisible({ timeout: 30_000 });
  await page.keyboard.press("Shift+KeyS");
  await expect(page.locator("#settingsDialog")).toBeVisible({ timeout: 30_000 });
  await page.locator('.settings-tab[data-tab="users"]').click();
  const status = page.locator(`[data-sa-auto-join-status][data-sa-id="${account.userId}"]`);
  await expect(status).toContainText("Off");
  await page.locator(`[data-action="sa-auto-join-manage"][data-sa-id="${account.userId}"]`).click();

  const dialog = page.locator(`[data-sa-auto-join-dialog][data-sa-id="${account.userId}"]`);
  await expect(dialog).toBeVisible();
  const titleId = `saAutoJoinTitle-${account.userId}`;
  await expect(dialog).toHaveAttribute("aria-labelledby", titleId);
  await expect(dialog.locator(`#${titleId}`)).toHaveText("Project access for Browser Bot");
  await expect(dialog.locator('[data-action="sa-auto-join-policy-role"]')).toHaveValue("viewer");
  await expect(dialog.locator('[data-action="sa-auto-join-backfill-role"]')).toHaveValue("viewer");
  await expect(dialog).toContainText("Future-project policy");
  await expect(dialog).toContainText("One-time existing-project grant");
  await expect(dialog).toContainText("Maintainer grants project administration");

  await dialog.locator('[data-action="sa-auto-join-policy-role"]').selectOption("maintainer");
  const saved = page.waitForResponse((response) => response.request().method() === "PATCH"
    && new URL(response.url()).pathname.endsWith(`/${account.userId}/auto-join`));
  await dialog.locator('[data-action="sa-auto-join-save"]').click();
  expect((await saved).status()).toBe(200);
  await expect(status).toContainText("Maintainer");
  expect(policyRequests).toEqual([{ role: "maintainer" }]);

  await dialog.locator('[data-action="sa-auto-join-backfill-role"]').selectOption("contributor");
  await dialog.locator('[data-action="sa-auto-join-backfill"]').click();
  const confirmation = page.locator("#confirmDialogConfirm");
  await expect(confirmation).toBeVisible();
  await expect(page.locator("dialog", { has: confirmation })).toContainText("Contributor");
  const granted = page.waitForResponse((response) => response.request().method() === "POST"
    && new URL(response.url()).pathname.endsWith(`/${account.userId}/project-memberships/backfill`));
  await confirmation.click();
  expect((await granted).status()).toBe(200);
  await expect.poll(() => backfillRequests.length).toBe(1);
  expect(backfillRequests[0]).toEqual({ role: "contributor" });

  const listed = await api.json<{ items: Array<{ userId: number; autoJoinRole?: string }> }>("GET", "/api/admin/service-accounts");
  expect(listed.items.find((item) => item.userId === account.userId)?.autoJoinRole).toBe("maintainer");
  await expectMembership(api, existing.id, account.userId, "contributor");

  const future = await api.json<{ id: number }>("POST", "/api/projects", { name: "Future Policy Board" });
  await expectMembership(api, future.id, account.userId, "maintainer");

  const disabled = page.waitForResponse((response) => response.request().method() === "PATCH"
    && new URL(response.url()).pathname.endsWith(`/${account.userId}/auto-join`));
  await dialog.locator('[data-action="sa-auto-join-disable"]').click();
  expect((await disabled).status()).toBe(200);
  await expect(status).toContainText("Off");
  expect(policyRequests).toEqual([{ role: "maintainer" }, { role: null }]);
  await expectMembership(api, existing.id, account.userId, "contributor");
  await expectMembership(api, future.id, account.userId, "maintainer");

  const manage = page.locator(`[data-action="sa-auto-join-manage"][data-sa-id="${account.userId}"]`);
  await dialog.locator('[data-action="sa-auto-join-close"]').last().click();
  await expect(dialog).toHaveCount(0);
  await expect(manage).toBeFocused();
});

async function expectMembership(client: ReturnType<typeof apiClient>, projectID: number, userID: number, role: string): Promise<void> {
  const members = await client.json<Array<{ id?: number; userId?: number; role: string }>>("GET", `/api/projects/${projectID}/members`);
  expect(members.find((member) => (member.userId ?? member.id) === userID)?.role).toBe(role);
}

async function startInstance(): Promise<Instance> {
  const dataDir = path.resolve(await fs.promises.mkdtemp(path.join(tmpRoot, "data-")));
  assertWithin(tmpRoot, dataDir, "instance data directory");
  const port = await freePort();
  const url = `http://127.0.0.1:${port}`;
  const instanceTemp = path.join(dataDir, "tmp");
  const instanceHome = path.join(dataDir, "home");
  const databasePath = path.join(dataDir, "app.db");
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
    GOMAXPROCS: "2",
    SCRUMBOY_MODE: "full",
    DATA_DIR: dataDir,
    SQLITE_PATH: databasePath,
    BIND_ADDR: `127.0.0.1:${port}`,
    SCRUMBOY_TLS_CERT: path.join(dataDir, "no-cert"),
    SCRUMBOY_TLS_KEY: path.join(dataDir, "no-key"),
  };
  let stderr = "";
  const proc = spawn(binary, [], { cwd: repoRoot, env: childEnv, stdio: ["ignore", "pipe", "pipe"] });
  proc.stderr.on("data", (chunk) => { stderr += String(chunk); });
  proc.stdout.on("data", () => {});
  const started = { proc, url, dataDir, stderr: () => stderr };
  try {
    await waitForServer(url, 120_000);
    const database = await fs.promises.stat(databasePath);
    if (!database.isFile()) throw new Error("disposable database was not created as a file");
    assertWithin(tmpRoot, databasePath, "disposable database");
  } catch (error) {
    await stopInstance(started).catch(() => {});
    throw new Error(`server failed to start: ${error}\n${stderr}`);
  }
  return started;
}

async function stopInstance(inst: Instance | undefined): Promise<void> {
  if (!inst || inst.proc.exitCode !== null || inst.proc.signalCode !== null) return;
  if (process.platform === "win32" && inst.proc.pid) {
    try {
      execFileSync("taskkill", ["/PID", String(inst.proc.pid), "/T", "/F"], { stdio: "ignore" });
    } catch {
      if (inst.proc.exitCode === null && inst.proc.signalCode === null) {
        throw new Error(`failed to terminate server process tree ${inst.proc.pid}: ${inst.stderr()}`);
      }
    }
  } else {
    inst.proc.kill("SIGTERM");
    if (!await waitForExit(inst.proc, 10_000)) inst.proc.kill("SIGKILL");
  }
  if (!await waitForExit(inst.proc, 10_000)) {
    throw new Error(`server process ${inst.proc.pid} did not exit: ${inst.stderr()}`);
  }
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

async function freePort(): Promise<number> {
  return await new Promise((resolve, reject) => {
    const socket = net.createServer();
    socket.listen(0, "127.0.0.1", () => {
      const address = socket.address();
      if (!address || typeof address === "string") {
        socket.close();
        reject(new Error("failed to allocate port"));
        return;
      }
      socket.close((error) => error ? reject(error) : resolve(address.port));
    });
  });
}

async function waitForServer(url: string, timeoutMs: number): Promise<void> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      const response = await fetch(`${url}/api/auth/status`, { headers: { "X-Scrumboy": "1" } });
      if (response.ok) return;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`timeout waiting for ${url}`);
}

type Cookie = { name: string; value: string; path?: string; httpOnly?: boolean };

function apiClient(url: string) {
  const jar = new Map<string, Cookie>();
  const storeSetCookie = (header: string | null) => {
    if (!header) return;
    for (const part of header.split(/,(?=\s*[^;=]+=[^;]+)/)) {
      const [nameValue, ...attributes] = part.split(";").map((value) => value.trim());
      const separator = nameValue.indexOf("=");
      if (separator < 0) continue;
      const cookie: Cookie = { name: nameValue.slice(0, separator), value: nameValue.slice(separator + 1), path: "/", httpOnly: false };
      for (const attribute of attributes) {
        const lower = attribute.toLowerCase();
        if (lower.startsWith("path=")) cookie.path = attribute.slice(5);
        if (lower === "httponly") cookie.httpOnly = true;
      }
      jar.set(cookie.name, cookie);
    }
  };
  return {
    cookies: () => [...jar.values()],
    async json<T = unknown>(method: string, pathname: string, body?: unknown): Promise<T> {
      const response = await fetch(`${url}${pathname}`, {
        method,
        headers: { "Content-Type": "application/json", "X-Scrumboy": "1", Cookie: [...jar.values()].map((cookie) => `${cookie.name}=${cookie.value}`).join("; ") },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const headers = response.headers as Headers & { getSetCookie?: () => string[] };
      if (typeof headers.getSetCookie === "function") {
        for (const cookie of headers.getSetCookie()) storeSetCookie(cookie);
      } else {
        storeSetCookie(response.headers.get("set-cookie"));
      }
      if (response.status === 204) return null as T;
      const data = await response.json().catch(() => null);
      if (!response.ok) throw new Error(`${method} ${pathname} -> ${response.status} ${JSON.stringify(data)}`);
      return data as T;
    },
  };
}
