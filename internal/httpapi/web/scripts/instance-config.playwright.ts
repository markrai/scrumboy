import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

const endpoint = "/api/admin/instance/config";
const tab = '.settings-tab[data-tab="instance"]';
const rows = "[data-instance-row]";
const dialog = "#settingsDialog";
const owner = { name: "Fixture Owner", email: "owner@instance.test", password: "fixture-password-01" };
const user = { name: "Fixture User", email: "user@instance.test", password: "fixture-password-02" };
const repoRoot = path.resolve(__dirname, "../../../..");

let fixture: Awaited<ReturnType<typeof startInstance>>;
let userCookies: Awaited<ReturnType<APIRequestContext["storageState"]>>["cookies"];

test.use({
  serviceWorkers: "block",
  launchOptions: { args: ["--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost"] },
});

test.beforeAll(async ({ playwright }) => {
  test.setTimeout(180_000);
  fixture = await startInstance();
  const ownerClient = await playwright.request.newContext({ baseURL: fixture.origin });
  const userClient = await playwright.request.newContext({ baseURL: fixture.origin });
  try {
    const bootstrap = await ownerClient.post("/api/auth/bootstrap", { data: owner, headers: { "X-Scrumboy": "1" } });
    expect(bootstrap.ok()).toBe(true);
    await signIn(ownerClient, fixture.origin, owner);
    const create = await ownerClient.post("/api/admin/users", { data: user, headers: { "X-Scrumboy": "1" } });
    expect(create.status()).toBe(201);
    await signIn(userClient, fixture.origin, user);
    userCookies = (await userClient.storageState()).cookies;
  } finally {
    await ownerClient.dispose();
    await userClient.dispose();
  }
});

test.afterAll(async () => {
  await fixture?.stop();
});

async function signIn(api: APIRequestContext, origin: string, account: typeof owner): Promise<void> {
  const { email, password } = account;
  const result = await api.post(origin + "/api/auth/login", {
    data: { email, password },
    headers: { "X-Scrumboy": "1" },
  });
  expect(result.status()).toBe(200);
}

async function showSettings(page: Page): Promise<void> {
  await page.locator("#userAvatarBtn").click();
  await expect(page.locator(dialog)).toBeVisible();
}

// Apply the authoritative profile response through the same client state
// mutation used by auth refresh. Browser cookies alone cannot notify the view.
async function refreshClientIdentity(page: Page): Promise<{ role: string; rows: number }> {
  return page.evaluate(async () => {
    const response = await fetch("/api/me", { cache: "no-store" });
    if (!response.ok) throw new Error("Unable to refresh fixture profile");
    const profile = await response.json();
    const mutations = "/dist/state/mutations.js";
    const { setUser } = await import(mutations);
    setUser(profile);
    return { role: profile.systemRole, rows: document.querySelectorAll("[data-instance-row]").length };
  });
}

test("removes rendered Owner data as soon as the client learns the current identity", async ({ page, context }) => {
  await signIn(context.request, fixture.origin, owner);
  await page.goto(fixture.origin + "/projects");
  await showSettings(page);
  await page.locator(tab).click();
  await expect(page.locator(rows).first()).toBeVisible();

  await context.clearCookies();
  await context.addCookies(userCookies);
  expect((await context.request.get(fixture.origin + endpoint)).status()).toBe(403);
  expect(await refreshClientIdentity(page)).toEqual({ role: "user", rows: 0 });
  await expect(page.locator(dialog)).toBeHidden();

  await showSettings(page);
  await expect(page.locator(tab)).toHaveCount(0);
  await expect(page.locator(rows)).toHaveCount(0);
});

test("cancels an Owner request on identity change before a late response can render", async ({ page, context }) => {
  await signIn(context.request, fixture.origin, owner);
  const response = await context.request.get(fixture.origin + endpoint);
  expect(response.status()).toBe(200);
  const ownerInventory = await response.json();

  let release = () => {};
  const responseHeld = new Promise<void>(resolve => { release = resolve; });
  await page.route(fixture.origin + endpoint, async route => {
    await responseHeld;
    await route.fulfill({ json: ownerInventory }).catch(() => {});
  });

  await page.goto(fixture.origin + "/projects");
  await showSettings(page);
  const requested = page.waitForRequest(request => request.url() === fixture.origin + endpoint);
  await page.locator(tab).click();
  const loading = await requested;
  const cancelled = page.waitForEvent("requestfailed", request => request === loading);
  try {
    await context.clearCookies();
    await context.addCookies(userCookies);
    expect(await refreshClientIdentity(page)).toEqual({ role: "user", rows: 0 });
    await cancelled;
  } finally {
    release();
  }
  await page.unrouteAll({ behavior: "wait" });
  await expect(page.locator(dialog)).toBeHidden();
  await expect(page.locator(rows)).toHaveCount(0);
});

test("preserves the mobile filters and search feedback in Instance Settings", async ({ page, context }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await signIn(context.request, fixture.origin, owner);
  await page.goto(fixture.origin + "/projects");
  await showSettings(page);
  await page.locator(tab).click();

  const buttons = page.locator("[data-instance-filter]");
  await expect(buttons).toHaveCount(3);
  expect(await buttons.evaluateAll(elements => elements.map(el => el.getAttribute("data-instance-filter"))))
    .toEqual(["active", "inactive", "all"]);
  await expect(buttons.nth(1)).toHaveAttribute("aria-pressed", "true");
  const topPositions = await buttons.evaluateAll(elements => elements.map(el => el.getBoundingClientRect().top));
  expect(Math.max(...topPositions) - Math.min(...topPositions)).toBeLessThan(1);

  const search = page.locator("[data-instance-search]");
  await search.fill("SCRUMBOY_SMTP_TLS_MODE");
  await expect(page.locator('[data-instance-count="all"]')).toHaveText("(1)");
  await buttons.nth(2).click();
  await expect(page.locator('[data-instance-count="all"]')).toHaveText("(1)");
  await expect(search).not.toBeFocused();
  await expect(search).toHaveAttribute("data-instance-search-active", "");
  await expect(search).toHaveCSS("animation-name", "settings-instance-search-pulse");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect(search).toHaveCSS("animation-name", "none");
  await expect(search).toHaveAttribute("data-instance-search-active", "");
  await expect(page.locator(".settings-instance__fallback")).toBeVisible();
  await search.clear();
  await expect(search).not.toHaveAttribute("data-instance-search-active", "");
  await expect(page.locator('[data-instance-count="all"]')).toHaveText("(52)");
});

async function startInstance() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "scrumboy-instance-config-"));
  const binary = path.join(dir, process.platform === "win32" ? "scrumboy.exe" : "scrumboy");
  let child: ReturnType<typeof spawn> | undefined;

  async function stop(): Promise<void> {
    if (child && child.pid && child.exitCode === null && child.signalCode === null) {
      const exited = new Promise<void>(resolve => child!.once("close", () => resolve()));
      child.kill();
      await exited;
    }
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 3 });
  }

  try {
    execFileSync("go", ["build", "-o", binary, "./cmd/scrumboy"], { cwd: repoRoot, stdio: "inherit" });
    const listener = net.createServer();
    const port = await new Promise<number>((resolve, reject) => {
      listener.once("error", reject);
      listener.listen(0, "127.0.0.1", () => {
        const address = listener.address() as net.AddressInfo;
        listener.close(err => err ? reject(err) : resolve(address.port));
      });
    });
    const origin = "http://127.0.0.1:" + port;
    child = spawn(binary, [], {
      cwd: dir,
      env: {
        SystemRoot: process.env.SystemRoot,
        WINDIR: process.env.WINDIR,
        PATH: process.env.PATH,
        TEMP: dir,
        TMP: dir,
        DATA_DIR: path.join(dir, "data"),
        BIND_ADDR: "127.0.0.1:" + port,
        SCRUMBOY_MODE: "full",
        SCRUMBOY_MARKDOWN_NOTES_ENABLED: "0",
        SCRUMBOY_SMTP_TLS_MODE: "unsupported",
      },
      stdio: "ignore",
      windowsHide: true,
    });
    await expect.poll(async () => fetch(origin + "/healthz").then(res => res.status, () => 0), {
      timeout: 15_000,
      message: "wait for loopback Instance fixture",
    }).toBe(200);
    return { origin, stop };
  } catch (err) {
    await stop();
    throw err;
  }
}
