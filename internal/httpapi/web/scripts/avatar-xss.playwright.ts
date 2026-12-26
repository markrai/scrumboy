/**
 * Stored-avatar XSS regression: persisted legacy values, rejected writes,
 * and safe rendering across board, wall, archive, topbar, and profile.
 *
 * Spawns a temporary full-mode Scrumboy server against a disposable DATA_DIR.
 */
import { execFileSync, spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, test, type Browser, type BrowserContext, type Page } from "@playwright/test";

const webDir = path.resolve(__dirname, "..");
const repoRoot = path.resolve(webDir, "..", "..", "..");

const OWNER = { email: "avatar-xss-owner@example.test", password: "password123", name: "Avatar Owner" };
const CONTRIBUTOR = { email: "avatar-xss-contributor@example.test", password: "password123", name: "Avatar Contributor" };

// Structurally valid 1x1 RGB PNGs with matching IHDR/IDAT/IEND CRCs.
const OWNER_PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGO4o6EBAAMQAS0ujiXaAAAAAElFTkSuQmCC";
const CONTRIBUTOR_PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGPQiLoDAAIMAV9Wszw4AAAAAElFTkSuQmCC";
const REPLACEMENT_PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGPQ2BIAAAI0AS1lNoRhAAAAAElFTkSuQmCC";
const OWNER_LEGACY = 'owner" data-avatar-regression="owner"><span data-avatar-breakout="owner">';
const CONTRIBUTOR_LEGACY = 'contrib" data-avatar-regression="contrib"><span data-avatar-breakout="contrib">';
const UNSAFE_SUBMISSION = 'x" data-avatar-regression="1';

type Cookie = { name: string; value: string; path?: string; httpOnly?: boolean };
type UserRecord = { id: number; email: string; name?: string; image?: string | null };
type ProjectRecord = { id: number; slug: string };
type TodoRecord = { localId: number };

let server: ChildProcessWithoutNullStreams | null = null;
let tempRoot = "";
let dataDir = "";
let sqlitePath = "";
let baseUrl = "";
let serverStderr = "";
let ownerClient: ReturnType<typeof apiClient>;
let contributorClient: ReturnType<typeof apiClient>;
let contributorUser: UserRecord;
let ownerUser: UserRecord;
let project: ProjectRecord;
let activeTodo: TodoRecord;
let archivedTodo: TodoRecord;
let overflowTodo: TodoRecord;

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  test.setTimeout(300_000);
  tempRoot = await fs.promises.mkdtemp(path.join(os.tmpdir(), "scrumboy-avatar-xss-"));
  try {
    dataDir = path.join(tempRoot, "data");
    sqlitePath = path.join(dataDir, "app.db");
    assertWithin(tempRoot, dataDir, "disposable data directory");
    assertWithin(dataDir, sqlitePath, "disposable sqlite path");
    await fs.promises.mkdir(dataDir, { recursive: true });
    const instanceTemp = path.join(dataDir, "tmp");
    const instanceHome = path.join(dataDir, "home");
    await fs.promises.mkdir(instanceTemp, { recursive: true });
    await fs.promises.mkdir(instanceHome, { recursive: true });
    await assertAbsent(sqlitePath, "disposable sqlite path");

    const binary = path.join(tempRoot, process.platform === "win32" ? "scrumboy.exe" : "scrumboy");
    assertWithin(tempRoot, binary, "qualification binary");
    execFileSync("go", ["build", "-buildvcs=false", "-o", binary, "./cmd/scrumboy"], { cwd: repoRoot, stdio: "inherit" });
    const port = await freePort();
    baseUrl = `http://127.0.0.1:${port}`;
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
      DATA_DIR: dataDir,
      SQLITE_PATH: sqlitePath,
      BIND_ADDR: `127.0.0.1:${port}`,
      SCRUMBOY_TLS_CERT: path.join(dataDir, "no-cert"),
      SCRUMBOY_TLS_KEY: path.join(dataDir, "no-key"),
    };
    server = spawn(binary, [], {
      cwd: repoRoot,
      env: childEnv,
      stdio: ["ignore", "pipe", "pipe"],
    });
    serverStderr = "";
    server.stderr.on("data", (chunk) => {
      serverStderr += String(chunk);
    });
    server.stdout.on("data", () => {});
    try {
      await waitForServer(baseUrl, 120_000);
    } catch (error) {
      throw new Error(`server failed to start: ${error}\n${serverStderr}`);
    }

    const database = await fs.promises.stat(sqlitePath);
    if (!database.isFile()) throw new Error("disposable database was not created as a file");
    assertWithin(tempRoot, sqlitePath, "started sqlite path");

    ownerClient = apiClient(baseUrl);
    await ownerClient.json("POST", "/api/auth/bootstrap", OWNER);
    contributorUser = await ownerClient.json<UserRecord>("POST", "/api/admin/users", CONTRIBUTOR);
    const users = await ownerClient.json<UserRecord[]>("GET", "/api/admin/users");
    ownerUser = users.find((user) => user.email === OWNER.email)!;
    contributorClient = apiClient(baseUrl);
    await contributorClient.json("POST", "/api/auth/login", { email: CONTRIBUTOR.email, password: CONTRIBUTOR.password });

    project = await ownerClient.json<ProjectRecord>("POST", "/api/projects", { name: "Avatar XSS Board" });
    await ownerClient.json("POST", `/api/projects/${project.id}/members`, { user_id: contributorUser.id, role: "contributor" });
    await ownerClient.json("PATCH", "/api/me", { image: OWNER_PNG });
    await contributorClient.json("PATCH", "/api/me", { image: CONTRIBUTOR_PNG });
    await assertSharedDatabaseImages(OWNER_PNG, CONTRIBUTOR_PNG);

    activeTodo = await ownerClient.json<TodoRecord>("POST", `/api/board/${project.slug}/todos`, {
      title: "Avatar active story",
      assigneeUserId: contributorUser.id,
    });
    archivedTodo = await ownerClient.json<TodoRecord>("POST", `/api/board/${project.slug}/todos`, {
      title: "Avatar archived story",
      assigneeUserId: contributorUser.id,
    });
    for (let index = 1; index <= 19; index += 1) {
      await ownerClient.json("POST", `/api/board/${project.slug}/todos`, {
        title: `Avatar filler ${index}`,
        assigneeUserId: contributorUser.id,
      });
    }
    overflowTodo = await ownerClient.json<TodoRecord>("POST", `/api/board/${project.slug}/todos`, {
      title: "Avatar overflow story",
      assigneeUserId: contributorUser.id,
    });
    await ownerClient.json("POST", `/api/board/${project.slug}/wall/stories`, { localId: activeTodo.localId, x: 60, y: 60 });
    await ownerClient.json("POST", `/api/board/${project.slug}/todos/archive`, { localIds: [archivedTodo.localId] });
  } catch (error) {
    try {
      await cleanupQualification();
    } catch (cleanupError) {
      throw new Error(`setup failed: ${error}; cleanup failed: ${cleanupError}`);
    }
    throw error;
  }
});

test.afterAll(async () => {
  await cleanupQualification();
});

test("legitimate avatars load for both accounts before legacy overwrite", async ({ browser }) => {
  await assertSharedDatabaseImages(OWNER_PNG, CONTRIBUTOR_PNG);

  const ownerContext = await authenticatedContext(browser, ownerClient);
  try {
    const page = await ownerContext.newPage();
    await openBoard(page);
    await assertLoadedImage(page.locator("#userAvatarBtn img.user-avatar__img"), OWNER_PNG, CONTRIBUTOR_PNG);
    await assertLoadedImage(page.locator(`.card[data-todo-local-id="${activeTodo.localId}"] .todo-avatar img`), CONTRIBUTOR_PNG, OWNER_PNG);

    await page.locator("#wallBtn").click();
    await expect(page.locator("#wallDialog")).toBeVisible({ timeout: 30_000 });
    await assertLoadedImage(page.locator(`.wall-story[data-story-local-id="${activeTodo.localId}"] .todo-avatar img`), CONTRIBUTOR_PNG, OWNER_PNG);
    await page.locator("#wallDialog").evaluate((dialog) => (dialog as HTMLDialogElement).close());

    await page.goto(`${baseUrl}/${project.slug}/archive`, { waitUntil: "domcontentloaded" });
    await assertLoadedImage(page.locator(`[data-archive-local-id="${archivedTodo.localId}"] .archive-row__assignee img`), CONTRIBUTOR_PNG, OWNER_PNG);

    await openBoard(page);
    await openProfile(page);
    await assertLoadedImage(page.locator("#profileAvatarBtn img.user-avatar__img"), OWNER_PNG, CONTRIBUTOR_PNG);
  } finally {
    await ownerContext.close();
  }

  const contributorContext = await authenticatedContext(browser, contributorClient);
  try {
    const page = await contributorContext.newPage();
    await openBoard(page);
    await assertLoadedImage(page.locator("#userAvatarBtn img.user-avatar__img"), CONTRIBUTOR_PNG, OWNER_PNG);
    await openProfile(page);
    await assertLoadedImage(page.locator("#profileAvatarBtn img.user-avatar__img"), CONTRIBUTOR_PNG, OWNER_PNG);
  } finally {
    await contributorContext.close();
  }
});

test("persisted legacy avatars stay inside escaped attributes on privileged views", async ({ browser }) => {
  persistUserImage(ownerUser.id, OWNER_LEGACY);
  persistUserImage(contributorUser.id, CONTRIBUTOR_LEGACY);
  await assertSharedDatabaseImages(OWNER_LEGACY, CONTRIBUTOR_LEGACY);

  const members = await ownerClient.json<Array<{ userId: number; image?: string }>>("GET", `/api/projects/${project.id}/members`);
  expect(members.find((item) => item.userId === ownerUser.id)?.image).toBe(OWNER_LEGACY);
  expect(members.find((item) => item.userId === contributorUser.id)?.image).toBe(CONTRIBUTOR_LEGACY);

  const ownerContext = await authenticatedContext(browser, ownerClient);
  try {
    const page = await ownerContext.newPage();
    await openBoard(page);
    await assertSafeAvatar(page.locator("#userAvatarBtn img.user-avatar__img"), OWNER_LEGACY, CONTRIBUTOR_LEGACY);
    await assertSafeAvatar(page.locator(`.card[data-todo-local-id="${activeTodo.localId}"] .todo-avatar img`), CONTRIBUTOR_LEGACY, OWNER_LEGACY);
    await expect(page.locator("[data-avatar-regression], [data-avatar-breakout]")).toHaveCount(0);

    const loadMore = page.locator("[data-load-more]").first();
    await expect(loadMore).toBeVisible({ timeout: 15_000 });
    await loadMore.locator("button, [role='button']").first().click();
    await expect(page.locator(`.card[data-todo-local-id="${overflowTodo.localId}"]`)).toBeVisible({ timeout: 15_000 });
    await assertSafeAvatar(page.locator(`.card[data-todo-local-id="${overflowTodo.localId}"] .todo-avatar img`), CONTRIBUTOR_LEGACY, OWNER_LEGACY);
    await expect(page.locator("[data-avatar-regression], [data-avatar-breakout]")).toHaveCount(0);

    await page.locator("#wallBtn").click();
    await expect(page.locator("#wallDialog")).toBeVisible({ timeout: 30_000 });
    await assertSafeAvatar(page.locator(`.wall-story[data-story-local-id="${activeTodo.localId}"] .todo-avatar img`), CONTRIBUTOR_LEGACY, OWNER_LEGACY);
    await expect(page.locator("[data-avatar-regression], [data-avatar-breakout]")).toHaveCount(0);
    await page.locator("#wallDialog").evaluate((dialog) => (dialog as HTMLDialogElement).close());

    await page.goto(`${baseUrl}/${project.slug}/archive`, { waitUntil: "domcontentloaded" });
    await assertSafeAvatar(page.locator(`[data-archive-local-id="${archivedTodo.localId}"] .archive-row__assignee img`), CONTRIBUTOR_LEGACY, OWNER_LEGACY);
    await expect(page.locator("[data-avatar-regression], [data-avatar-breakout]")).toHaveCount(0);

    await openBoard(page);
    await openProfile(page);
    await assertSafeAvatar(page.locator("#profileAvatarBtn img.user-avatar__img"), OWNER_LEGACY, CONTRIBUTOR_LEGACY);
    await expect(page.locator("[data-avatar-regression], [data-avatar-breakout]")).toHaveCount(0);
  } finally {
    await ownerContext.close();
  }
});

test("contributor profile and topbar isolate the persisted legacy avatar", async ({ browser }) => {
  const contributorContext = await authenticatedContext(browser, contributorClient);
  try {
    const page = await contributorContext.newPage();
    await openBoard(page);
    await assertSafeAvatar(page.locator("#userAvatarBtn img.user-avatar__img"), CONTRIBUTOR_LEGACY, OWNER_LEGACY);
    await expect(page.locator("#userAvatarBtn img.user-avatar__img")).not.toHaveAttribute("src", CONTRIBUTOR_PNG);
    await openProfile(page);
    await assertSafeAvatar(page.locator("#profileAvatarBtn img.user-avatar__img"), CONTRIBUTOR_LEGACY, OWNER_LEGACY);
    await expect(page.locator("[data-avatar-regression], [data-avatar-breakout]")).toHaveCount(0);
  } finally {
    await contributorContext.close();
  }
});

test("unsafe avatar submissions are rejected and omitted fields keep the stored value", async () => {
  const rejected = await contributorClient.raw("PATCH", "/api/me", { image: UNSAFE_SUBMISSION });
  expect(rejected.status).toBe(400);
  const profile = await contributorClient.json<UserRecord>("GET", "/api/me");
  expect(profile.image).toBe(CONTRIBUTOR_LEGACY);
  expect(readUserImage(contributorUser.id)).toBe(CONTRIBUTOR_LEGACY);
  expect(readUserImage(ownerUser.id)).toBe(OWNER_LEGACY);

  const omitted = await contributorClient.json<UserRecord>("PATCH", "/api/me", {});
  expect(omitted.image).toBe(CONTRIBUTOR_LEGACY);
  await assertSharedDatabaseImages(OWNER_LEGACY, CONTRIBUTOR_LEGACY);
});

test("legitimate replacement, omitted-field retention, and removal restore safe rendering", async ({ browser }) => {
  const replaced = await contributorClient.json<UserRecord>("PATCH", "/api/me", { image: REPLACEMENT_PNG });
  expect(replaced.image).toBe(REPLACEMENT_PNG);
  const omitted = await contributorClient.json<UserRecord>("PATCH", "/api/me", {});
  expect(omitted.image).toBe(REPLACEMENT_PNG);
  await assertSharedDatabaseImages(OWNER_LEGACY, REPLACEMENT_PNG);

  const ownerContext = await authenticatedContext(browser, ownerClient);
  try {
    const page = await ownerContext.newPage();
    await openBoard(page);
    await assertLoadedImage(page.locator(`.card[data-todo-local-id="${activeTodo.localId}"] .todo-avatar img`), REPLACEMENT_PNG, OWNER_PNG);
    await assertSafeAvatar(page.locator("#userAvatarBtn img.user-avatar__img"), OWNER_LEGACY, CONTRIBUTOR_LEGACY);
    await page.locator("#wallBtn").click();
    await expect(page.locator("#wallDialog")).toBeVisible({ timeout: 30_000 });
    await assertLoadedImage(page.locator(`.wall-story[data-story-local-id="${activeTodo.localId}"] .todo-avatar img`), REPLACEMENT_PNG, OWNER_PNG);
    await page.locator("#wallDialog").evaluate((dialog) => (dialog as HTMLDialogElement).close());
    await page.goto(`${baseUrl}/${project.slug}/archive`, { waitUntil: "domcontentloaded" });
    await assertLoadedImage(page.locator(`[data-archive-local-id="${archivedTodo.localId}"] .archive-row__assignee img`), REPLACEMENT_PNG, OWNER_PNG);
    await openBoard(page);
    await openProfile(page);
    await assertSafeAvatar(page.locator("#profileAvatarBtn img.user-avatar__img"), OWNER_LEGACY, CONTRIBUTOR_LEGACY);
  } finally {
    await ownerContext.close();
  }

  const contributorContext = await authenticatedContext(browser, contributorClient);
  try {
    const page = await contributorContext.newPage();
    await openBoard(page);
    await assertLoadedImage(page.locator("#userAvatarBtn img.user-avatar__img"), REPLACEMENT_PNG, OWNER_PNG);
    await openProfile(page);
    await assertLoadedImage(page.locator("#profileAvatarBtn img.user-avatar__img"), REPLACEMENT_PNG, OWNER_PNG);
    await page.locator("#removeAvatarBtn").click();
    await expect(page.locator("#profileAvatarBtn .user-avatar__initials")).toBeVisible({ timeout: 15_000 });
    await expect(page.locator("#profileAvatarBtn img")).toHaveCount(0);
    await expect(page.locator("#userAvatarBtn img")).toHaveCount(0);
    await expect(page.locator("#userAvatarBtn .user-avatar__initials")).toBeVisible();
  } finally {
    await contributorContext.close();
  }

  const cleared = await contributorClient.json<UserRecord>("GET", "/api/me");
  expect(cleared.image ?? null).toBeNull();
  const ownerProfile = await ownerClient.json<UserRecord>("GET", "/api/me");
  expect(ownerProfile.image).toBe(OWNER_LEGACY);
  expect(readUserImage(contributorUser.id)).toBeNull();
  expect(readUserImage(ownerUser.id)).toBe(OWNER_LEGACY);

  const ownerAfter = await authenticatedContext(browser, ownerClient);
  try {
    const page = await ownerAfter.newPage();
    await openBoard(page);
    await expect(page.locator(`.card[data-todo-local-id="${activeTodo.localId}"] .todo-avatar img`)).toHaveCount(0);
    await expect(page.locator(`.card[data-todo-local-id="${activeTodo.localId}"] .todo-avatar .user-avatar__initials`)).toBeVisible();
    await assertSafeAvatar(page.locator("#userAvatarBtn img.user-avatar__img"), OWNER_LEGACY, CONTRIBUTOR_LEGACY);
    await openProfile(page);
    await assertSafeAvatar(page.locator("#profileAvatarBtn img.user-avatar__img"), OWNER_LEGACY, CONTRIBUTOR_LEGACY);
  } finally {
    await ownerAfter.close();
  }
});

async function openBoard(page: Page): Promise<void> {
  await page.goto(`${baseUrl}/${project.slug}`, { waitUntil: "domcontentloaded" });
  await expect(page.locator("#userAvatarBtn")).toBeVisible({ timeout: 30_000 });
  await expect(page.locator(`.card[data-todo-local-id="${activeTodo.localId}"]`)).toBeVisible({ timeout: 30_000 });
}

async function openProfile(page: Page): Promise<void> {
  await page.locator("#userAvatarBtn").click();
  await expect(page.locator("#settingsDialog")).toBeVisible({ timeout: 15_000 });
  const profileTab = page.locator('#settingsDialog [data-tab="profile"]');
  if (await profileTab.count()) await profileTab.click();
  await expect(page.locator("#profileAvatarBtn")).toBeVisible({ timeout: 15_000 });
}

async function assertSafeAvatar(locator: ReturnType<Page["locator"]>, image: string, otherImage: string): Promise<void> {
  await expect(locator).toHaveAttribute("src", image);
  await expect(locator).not.toHaveAttribute("src", otherImage);
  await expect(locator).toHaveAttribute("class", "user-avatar__img");
  const names = await locator.evaluate((el) => el.getAttributeNames().sort());
  expect(names).toEqual(["alt", "class", "src"]);
}

async function assertLoadedImage(locator: ReturnType<Page["locator"]>, image: string, otherImage: string): Promise<void> {
  await expect(locator).toBeVisible({ timeout: 15_000 });
  await expect(locator).toHaveAttribute("src", image);
  await expect(locator).not.toHaveAttribute("src", otherImage);
  await expect(locator).toHaveJSProperty("complete", true);
  const naturalWidth = await locator.evaluate((img: HTMLImageElement) => img.naturalWidth);
  expect(naturalWidth).toBeGreaterThan(0);
}

async function assertSharedDatabaseImages(ownerImage: string, contributorImage: string): Promise<void> {
  const ownerProfile = await ownerClient.json<UserRecord>("GET", "/api/me");
  const contributorProfile = await contributorClient.json<UserRecord>("GET", "/api/me");
  expect(ownerProfile.image).toBe(ownerImage);
  expect(contributorProfile.image).toBe(contributorImage);
  expect(readUserImage(ownerUser.id)).toBe(ownerImage);
  expect(readUserImage(contributorUser.id)).toBe(contributorImage);
}

function persistUserImage(userId: number, image: string): void {
  const database = openDisposableDatabase();
  try {
    database.exec("PRAGMA busy_timeout = 5000");
    const result = database.prepare("UPDATE users SET image = ? WHERE id = ?").run(image, userId);
    if (Number(result.changes) !== 1) {
      throw new Error(`expected to persist avatar for user ${userId} in ${sqlitePath}, changed ${result.changes}`);
    }
  } finally {
    database.close();
  }
}

function readUserImage(userId: number): string | null {
  const database = openDisposableDatabase();
  try {
    database.exec("PRAGMA busy_timeout = 5000");
    const row = database.prepare("SELECT image FROM users WHERE id = ?").get(userId) as { image: string | null } | undefined;
    if (!row) throw new Error(`user ${userId} missing from disposable database ${sqlitePath}`);
    return row.image ?? null;
  } finally {
    database.close();
  }
}

function openDisposableDatabase(): DatabaseSync {
  if (!sqlitePath) throw new Error("disposable sqlite path is not configured");
  assertWithin(tempRoot, sqlitePath, "fixture sqlite path");
  if (!fs.existsSync(sqlitePath) || !fs.statSync(sqlitePath).isFile()) {
    throw new Error(`disposable sqlite fixture is missing: ${sqlitePath}`);
  }
  return new DatabaseSync(sqlitePath);
}

async function authenticatedContext(browser: Browser, client: ReturnType<typeof apiClient>): Promise<BrowserContext> {
  const context = await browser.newContext({ serviceWorkers: "block" });
  await context.addCookies(toBrowserCookies(client.cookies()));
  return context;
}

function toBrowserCookies(cookies: Cookie[]) {
  return cookies.map((cookie) => ({
    name: cookie.name,
    value: cookie.value,
    domain: "127.0.0.1",
    path: cookie.path || "/",
    httpOnly: cookie.httpOnly,
    secure: false,
    sameSite: "Lax" as const,
  }));
}

async function cleanupQualification(): Promise<void> {
  const failures: string[] = [];
  try {
    await stopServer();
  } catch (error) {
    failures.push(String(error));
  }
  if (tempRoot) {
    assertWithin(os.tmpdir(), tempRoot, "qualification root");
    if (!path.basename(tempRoot).startsWith("scrumboy-avatar-xss-")) {
      failures.push(`unexpected qualification root ${tempRoot}`);
    } else {
      try {
        await fs.promises.rm(tempRoot, { recursive: true, force: true });
      } catch (error) {
        failures.push(String(error));
      }
      try {
        await fs.promises.access(tempRoot);
        failures.push(`qualification root was not removed: ${tempRoot}`);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") failures.push(String(error));
      }
    }
  }
  if (failures.length) throw new Error(`qualification cleanup failed: ${failures.join("; ")}`);
}

async function stopServer(): Promise<void> {
  if (!server) return;
  const proc = server;
  if (proc.exitCode === null && proc.signalCode === null) {
    if (process.platform === "win32" && proc.pid) {
      try {
        execFileSync("taskkill", ["/PID", String(proc.pid), "/T", "/F"], { stdio: "ignore" });
      } catch {
        if (proc.exitCode === null && proc.signalCode === null) {
          throw new Error(`failed to terminate server process tree ${proc.pid}: ${serverStderr}`);
        }
      }
    } else {
      proc.kill("SIGTERM");
      if (!await waitForExit(proc, 10_000)) proc.kill("SIGKILL");
    }
    if (!await waitForExit(proc, 10_000)) {
      throw new Error(`server process ${proc.pid} did not exit: ${serverStderr}`);
    }
  }
  server = null;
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
    await new Promise((resolve) => setTimeout(resolve, 250));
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
      for (const attr of attrs) {
        const lower = attr.toLowerCase();
        if (lower.startsWith("path=")) cookie.path = attr.slice(5);
        if (lower === "httponly") cookie.httpOnly = true;
      }
      jar.set(cookie.name, cookie);
    }
  }

  async function request(method: string, pathname: string, body?: unknown) {
    const res = await fetch(`${url}${pathname}`, {
      method,
      headers: {
        "Content-Type": "application/json",
        "X-Scrumboy": "1",
        Cookie: [...jar.values()].map((cookie) => `${cookie.name}=${cookie.value}`).join("; "),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const anyHeaders = res.headers as Headers & { getSetCookie?: () => string[] };
    if (typeof anyHeaders.getSetCookie === "function") {
      for (const cookie of anyHeaders.getSetCookie()) storeSetCookie(cookie);
    } else {
      storeSetCookie(res.headers.get("set-cookie"));
    }
    const data = res.status === 204 ? null : await res.json().catch(() => null);
    return { res, data };
  }

  return {
    cookies: () => [...jar.values()],
    async raw(method: string, pathname: string, body?: unknown) {
      const { res, data } = await request(method, pathname, body);
      return { status: res.status, data };
    },
    async json<T = unknown>(method: string, pathname: string, body?: unknown): Promise<T> {
      const { res, data } = await request(method, pathname, body);
      if (!res.ok) throw new Error(`${method} ${pathname} -> ${res.status} ${JSON.stringify(data)}`);
      return data as T;
    },
  };
}
