import { execFileSync, spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";

const webDir = path.resolve(__dirname, "..");
const repoRoot = path.resolve(webDir, "..", "..", "..");
const OWNER = { email: "attachments-browser@example.com", password: "qualification-password-123", name: "Attachment Qualification" };
const PDF = Buffer.from("%PDF-1.7\n1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n", "utf8");
const EMPTY_ZIP = Buffer.from("504b0506000000000000000000000000000000000000", "hex");
const HTML = Buffer.from("<!doctype html><meta charset=utf-8><title>inert fixture</title><p>harmless HTML fixture</p>", "utf8");
const SVG = Buffer.from("<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"8\" height=\"8\"><rect width=\"8\" height=\"8\" fill=\"#246\"/></svg>", "utf8");
const SCRIPT = Buffer.from("const attachmentQualificationFixture = 'inert';\n", "utf8");
const EXECUTABLE_SIGNATURE = Buffer.concat([Buffer.from("MZ", "ascii"), Buffer.alloc(62), Buffer.from("not an executable", "ascii")]);
const LONG_EXTENSION = "q".repeat(200);
const LONG_NAME = `long-extension.${LONG_EXTENSION}`;

type Cookie = { name: string; value: string; path?: string; httpOnly?: boolean };
type Instance = {
  proc: ChildProcessWithoutNullStreams;
  url: string;
  dataDir: string;
  port: number;
  stderr: () => string;
};
type Project = { id: number; slug: string; name: string };
type Todo = { localId: number; title: string; body?: string };
type Attachment = {
  id: string;
  filename: string;
  fileExtension: string;
  sizeBytes: number;
  detectedMediaType: string;
};
type AttachmentPage = {
  items: Attachment[];
  admissionPolicy?: unknown;
  supportedExtensions?: unknown;
};
type FilePayload = { name: string; mimeType: string; buffer: Buffer };

let binary = "";
let tmpRoot = "";
let restricted: Instance;
let policyInstance: Instance;
let restrictedClient: ReturnType<typeof apiClient>;
let policyClient: ReturnType<typeof apiClient>;
let restrictedProject: Project;
let policyProject: Project;
let restrictedTodo: Todo;
let policyTodo: Todo;
let policyAttachments = new Map<string, Attachment>();
const startedInstances = new Set<Instance>();

const opaqueFiles: FilePayload[] = [
  { name: "fixture.HTML", mimeType: "text/html", buffer: HTML },
  { name: "vector.SvG", mimeType: "image/svg+xml", buffer: SVG },
  { name: "harmless.PS1", mimeType: "text/plain", buffer: SCRIPT },
  { name: "signature.ExE", mimeType: "application/octet-stream", buffer: EXECUTABLE_SIGNATURE },
  { name: "unknown.scrumboyopaque", mimeType: "application/octet-stream", buffer: Buffer.from([0, 1, 2, 3, 255]) },
  { name: "README", mimeType: "application/octet-stream", buffer: Buffer.from("extensionless fixture", "utf8") },
  { name: "multi.part.Mixed.WeIrD", mimeType: "application/octet-stream", buffer: Buffer.from("multiple dot fixture", "utf8") },
  { name: LONG_NAME, mimeType: "application/octet-stream", buffer: Buffer.from("long extension fixture", "utf8") },
  { name: "photo.jpg", mimeType: "application/octet-stream", buffer: Buffer.from([0xff, 0xd8, 0, 1, 0xff, 0xd9]) },
  { name: "delete.opaque", mimeType: "application/octet-stream", buffer: Buffer.from("delete fixture", "utf8") },
];

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  test.setTimeout(300_000);
  tmpRoot = await fs.promises.mkdtemp(path.join(os.tmpdir(), "scrumboy-attachment-browser-"));
  try {
    binary = path.join(tmpRoot, process.platform === "win32" ? "scrumboy.exe" : "scrumboy");
    assertWithin(tmpRoot, binary, "qualification binary");
    execFileSync("go", ["build", "-o", binary, "./cmd/scrumboy"], { cwd: repoRoot, stdio: "inherit" });
    restricted = await startInstance({});
    policyInstance = await startInstance({ SCRUMBOY_ATTACHMENT_ALLOW_ALL_TYPES: "true" });
    restrictedClient = apiClient(restricted.url);
    policyClient = apiClient(policyInstance.url);
    await restrictedClient.json("POST", "/api/auth/bootstrap", OWNER);
    await policyClient.json("POST", "/api/auth/bootstrap", OWNER);
    restrictedProject = await restrictedClient.json<Project>("POST", "/api/projects", { name: "Restricted Attachment Qualification" });
    policyProject = await policyClient.json<Project>("POST", "/api/projects", { name: "Attachment Policy" });
    restrictedTodo = await restrictedClient.json<Todo>("POST", `/api/board/${restrictedProject.slug}/todos`, { title: "Restricted admission" });
    policyTodo = await policyClient.json<Todo>("POST", `/api/board/${policyProject.slug}/todos`, { title: "Unrestricted admission" });
  } catch (error) {
    await Promise.allSettled([...startedInstances].map((instance) => stopInstance(instance)));
    throw error;
  }
});

test.afterAll(async () => {
  const stopped = await Promise.allSettled([...startedInstances].map((instance) => stopInstance(instance)));
  const failures = stopped.filter((result) => result.status === "rejected");
  if (failures.length) throw new Error(`failed to stop ${failures.length} qualification process(es)`);
  if (tmpRoot) {
    assertWithin(os.tmpdir(), tmpRoot, "qualification root");
    if (!path.basename(tmpRoot).startsWith("scrumboy-attachment-browser-")) throw new Error(`unexpected qualification root ${tmpRoot}`);
    await fs.promises.rm(tmpRoot, { recursive: true, force: true });
  }
});

test("restricted browser UI accepts PDF and ZIP, rejects HTML, and keeps a compact header", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("scrumboy.locale", "es"));
  await signInPage(page, restrictedClient);
  await openAttachments(page, restricted, restrictedProject.slug, restrictedTodo.title);
  const input = page.locator("#todoAttachmentUpload");
  await expect(input).toHaveAttribute("accept", ".png,.jpg,.jpeg,.gif,.txt,.md,.csv,.docx,.xlsx,.pptx,.pdf,.zip");
  await expect(page.locator("#todoAttachmentsFormats")).toHaveCount(0);
  const restrictedChooserPromise = page.waitForEvent("filechooser");
  await page.locator("#todoAttachmentUploadButton").click();
  const restrictedChooser = await restrictedChooserPromise;
  expect(restrictedChooser.isMultiple()).toBe(true);
  await restrictedChooser.setFiles([
    { name: "deterministic.pdf", mimeType: "application/pdf", buffer: PDF },
    { name: "empty.zip", mimeType: "application/zip", buffer: EMPTY_ZIP },
  ]);
  await expect(attachmentRow(page, "deterministic.pdf")).toBeVisible();
  await expect(attachmentRow(page, "empty.zip")).toBeVisible();
  await expect(page.locator("#todoAttachmentUploadButton")).toBeEnabled();
  await expect(page.locator(".todo-attachments__header details")).toHaveCount(0);
  await expect(page.locator("#todoAttachmentsHint")).toHaveCount(0);
  await expect(page.locator(".todo-attachments__title")).toBeVisible();
  const row = attachmentRow(page, "deterministic.pdf");
  const rowButton = row.locator(".todo-attachment__select");
  await expect(rowButton).toHaveAttribute("aria-expanded", "false");
  await rowButton.focus();
  await rowButton.press("Enter");
  await expect(rowButton).toBeFocused();
  await expect(rowButton).toHaveAttribute("aria-expanded", "true");
  const panel = row.locator(":scope > .todo-attachment__panel");
  await expect(panel).toHaveCount(1);
  const actions = panel.locator(".todo-attachment__actions > *");
  await expect(page.locator(".todo-attachment__actions")).toHaveCount(1);
  await expect(actions).toHaveCount(6);
  for (const width of [900, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await expect.poll(async () => actions.evaluateAll((elements) => {
      const boxes = elements.map((element) => element.getBoundingClientRect());
      return boxes[0].top === boxes[1].top && boxes[1].top === boxes[2].top
        && boxes[3].top === boxes[4].top && boxes[4].top === boxes[5].top
        && boxes[3].top >= boxes[0].bottom;
    })).toBe(true);
    expect(await row.evaluate((element) => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
  }
  await rowButton.press("Enter");
  await expect(rowButton).toBeFocused();
  await expect(rowButton).toHaveAttribute("aria-expanded", "false");
  await expect(panel).toHaveCount(0);
  await rowButton.click();
  await page.setViewportSize({ width: 900, height: 900 });
  await input.setInputFiles({ name: "rejected.html", mimeType: "text/html", buffer: HTML });
  await expect(page.locator("#toast")).toHaveText("Este tipo de archivo adjunto no se admite.");
  await expect(attachmentRow(page, "rejected.html")).toHaveCount(0);
  await expect(page.locator("#todoAttachmentUploadButton")).toBeEnabled();
  await input.setInputFiles({ name: "duplicate.pdf", mimeType: "application/pdf", buffer: PDF });
  await expect(page.locator("#toast")).toHaveText("Este archivo ya está adjunto como deterministic.pdf.");
  await expect(attachmentRow(page, "duplicate.pdf")).toHaveCount(0);
  await expect(page.locator("#todoAttachmentUploadButton")).toBeEnabled();
  await input.setInputFiles({ name: "DETERMINISTIC.PDF", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.7\n% distinct bytes\n%%EOF\n") });
  await expect(page.locator("#toast")).toHaveText("Ya existe un archivo adjunto llamado deterministic.pdf en este proyecto.");
  await expect(attachmentRow(page, "deterministic.pdf")).toHaveCount(1);
});

test("compact repository loads only on tab activation, scrolls, searches and copies selected details on desktop and mobile", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("scrumboy.locale", "en"));
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await signInPage(page, restrictedClient);
  const endpoint = `**/api/board/${restrictedProject.slug}/attachments*`;
  const requests: URLSearchParams[] = [];
  const items = Array.from({ length: 26 }, (_, index) => ({
    id: `00000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`,
    filename: `file-${index + 1}.txt`, sizeBytes: index + 1, fileExtension: "txt",
    detectedMediaType: "text/plain", uploadedAt: "2026-12-04T17:31:00Z",
    updatedAt: "2026-12-04T17:31:00Z", uploader: { publicId: "owner", name: "Uploader" },
  }));
  await page.route(endpoint, async (route) => {
    const params = new URL(route.request().url()).searchParams;
    requests.push(params);
    const filtered = items.filter((item) => item.filename.includes(params.get("search") || "") && params.get("type") !== "images");
    const ordered = params.get("sort") === "oldest" ? [...filtered].reverse() : filtered;
    const offset = params.has("cursor") ? 25 : 0;
    await route.fulfill({ json: { items: ordered.slice(offset, offset + 25), nextCursor: ordered.length > offset + 25 ? "next" : null,
      canManage: true, canUpload: true, admissionPolicy: "restricted", supportedExtensions: ["txt"] } });
  });
  await page.setViewportSize({ width: 900, height: 900 });
  await page.goto(`${restricted.url}/${restrictedProject.slug}`);
  await page.locator(".card[data-todo-local-id]", { hasText: restrictedTodo.title }).first().click();
  await expect(page.locator("#todoDialog")).toBeVisible();
  await expect(page.locator("#todoDialogTabs > [role=tab]")).toHaveText(["Details", "Attachments", "References"]);
  expect(requests).toHaveLength(0);
  await page.locator("#todoDetailsTab").focus();
  await page.locator("#todoDetailsTab").press("ArrowRight");
  await expect(page.locator("#todoAttachmentsTab")).toBeFocused();
  await expect(page.locator("#todoAttachmentsTab")).toHaveAttribute("aria-selected", "true");
  const list = page.locator("#todoAttachmentsScroll");
  await expect(list.locator(".todo-attachment")).toHaveCount(25);
  expect(requests).toHaveLength(1);
  await expect(page.locator(".todo-attachment__actions")).toHaveCount(0);
  await list.evaluate((element) => { element.scrollTop = element.scrollHeight; });
  await expect(list.locator(".todo-attachment")).toHaveCount(26);
  expect(requests).toHaveLength(2);
  expect(requests[1].get("cursor")).toBe("next");
  await page.locator("#todoAttachmentsSearch").fill("file-26.txt");
  await expect(list.locator(".todo-attachment")).toHaveCount(1);
  await expect(list.locator(".todo-attachment__name")).toHaveText("file-26.txt");
  expect(requests).toHaveLength(2);
  const row = list.locator(".todo-attachment");
  await expect(row.locator("time")).toHaveAttribute("title", /\b(AM|PM)\b/);
  await row.locator(".todo-attachment__select").click({ button: "right" });
  await expect(page.locator("#todoAttachmentsMenu")).toBeVisible();
  await page.locator("#todoAttachmentsCopyDetails").click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toMatch(/Filename: file-26\.txt\r?\nSize: 26 B\r?\nDate: .*\b(?:AM|PM)\b.*\r?\nUploaded by: Uploader/);
  await page.setViewportSize({ width: 390, height: 844 });
  await row.locator(".todo-attachment__menu-trigger").click();
  await expect(page.locator("#todoAttachmentsMenu")).toBeVisible();
  await page.locator("#todoAttachmentsCopyDetails").click();
  expect(await row.evaluate((element) => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
  expect(await list.evaluate((element) => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
  await page.locator("#todoAttachmentsType").selectOption("images");
  await expect(list.locator(".todo-attachment")).toHaveCount(0);
  await expect(list).toContainText("No matching attachments.");
  expect(requests).toHaveLength(2);
  await page.locator("#todoAttachmentsType").selectOption("");
  await expect(list.locator(".todo-attachment")).toHaveCount(1);
  await page.locator("#todoAttachmentsSort").selectOption("oldest");
  await expect(list.locator(".todo-attachment__name")).toHaveText("file-26.txt");
  expect(requests).toHaveLength(2);
});

test("deleting the only visible row continues pagination when the list is too short to scroll", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("scrumboy.locale", "en"));
  await signInPage(page, restrictedClient);
  const endpoint = `**/api/board/${restrictedProject.slug}/attachments*`;
  const first = {
    id: "00000000-0000-4000-8000-000000000101", filename: "delete-visible.txt", sizeBytes: 1,
    fileExtension: "txt", detectedMediaType: "text/plain", uploadedAt: "2026-12-04T17:31:00Z",
    updatedAt: "2026-12-04T17:31:00Z", uploader: { publicId: "owner", name: "Uploader" },
  };
  const second = { ...first, id: "00000000-0000-4000-8000-000000000102", filename: "remaining.txt" };
  const requests: URLSearchParams[] = [];
  await page.route(endpoint, async (route) => {
    const params = new URL(route.request().url()).searchParams;
    requests.push(params);
    await route.fulfill({ json: {
      items: params.get("cursor") === "next" ? [second] : [first],
      nextCursor: params.get("cursor") === "next" ? null : "next",
      canManage: true, canUpload: true, admissionPolicy: "restricted", supportedExtensions: ["txt"],
    } });
  });
  await page.route(`**/api/attachments/${first.id}`, async (route) => {
    if (route.request().method() === "DELETE") await route.fulfill({ status: 204, body: "" });
    else await route.continue();
  });
  await page.setViewportSize({ width: 900, height: 900 });
  await openAttachments(page, restricted, restrictedProject.slug, restrictedTodo.title);
  const firstRow = attachmentRow(page, first.filename);
  await expect(firstRow).toBeVisible();
  await expect.poll(() => page.locator("#todoAttachmentsScroll").evaluate((element) => element.scrollHeight <= element.clientHeight + 1)).toBe(true);
  await firstRow.locator(".todo-attachment__select").click();
  await firstRow.locator('[data-action="delete"]').click();
  await page.locator("#confirmDialogConfirm").click();

  await expect(attachmentRow(page, second.filename)).toBeVisible();
  await expect(firstRow).toHaveCount(0);
  expect(requests.some((params) => params.get("cursor") === "next")).toBe(true);
});

test("unrestricted browser UI accepts opaque fixtures without a picker restriction", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("scrumboy.locale", "en"));
  await signInPage(page, policyClient);
  await openAttachments(page, policyInstance, policyProject.slug, policyTodo.title);
  const input = page.locator("#todoAttachmentUpload");
  await expect(input).not.toHaveAttribute("accept", /.+/);
  await expect(page.locator("#todoAttachmentsFormats")).toHaveCount(0);
  const unrestrictedChooserPromise = page.waitForEvent("filechooser");
  await page.locator("#todoAttachmentUploadButton").click();
  const unrestrictedChooser = await unrestrictedChooserPromise;
  expect(unrestrictedChooser.isMultiple()).toBe(true);
  await unrestrictedChooser.setFiles(opaqueFiles);
  for (const fixture of opaqueFiles) {
    await expect(attachmentRow(page, fixture.name)).toBeVisible();
  }
  const pageData = await listAttachments(policyInstance, policyClient, policyProject.slug);
  expect(pageData.admissionPolicy).toBe("unrestricted");
  expect(pageData.supportedExtensions).toEqual([]);
  policyAttachments = new Map(pageData.items.map((item) => [item.filename, item]));
  expect(policyAttachments.get("README")?.fileExtension).toBe("");
  expect(policyAttachments.get("vector.SvG")?.fileExtension).toBe("svg");
  expect(policyAttachments.get("multi.part.Mixed.WeIrD")?.fileExtension).toBe("weird");
  expect(policyAttachments.get(LONG_NAME)?.fileExtension).toBe(LONG_EXTENSION);
});

test("controlled browser download is exact, forced, protected, and bypasses the service worker", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("enableServiceWorkerDev", "true"));
  await signInPage(page, policyClient);
  await page.goto(`${policyInstance.url}/${policyProject.slug}`);
  await expect.poll(() => page.evaluate(async () => Boolean(await navigator.serviceWorker.getRegistration()))).toBe(true);
  if (!await page.evaluate(() => Boolean(navigator.serviceWorker.controller))) await page.reload();
  await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true);
  const attachment = policyAttachments.get("fixture.HTML")!;
  const responsePromise = page.waitForResponse((response) => response.url().endsWith(`/api/attachments/${attachment.id}/download`));
  const fetched = await page.evaluate(async (url) => {
    const response = await fetch(url);
    return Array.from(new Uint8Array(await response.arrayBuffer()));
  }, `/api/attachments/${attachment.id}/download`);
  const response = await responsePromise;
  expect(response.fromServiceWorker()).toBe(false);
  expect(response.headers()["content-type"]).toBe("application/octet-stream");
  expect(response.headers()["content-disposition"]).toContain("attachment;");
  expect(response.headers()["x-content-type-options"]).toBe("nosniff");
  expect(response.headers()["content-security-policy"]).toContain("default-src 'none'");
  expect(response.headers()["cross-origin-resource-policy"]).toBe("same-origin");
  expect(response.headers()["referrer-policy"]).toBe("no-referrer");
  expect(response.headers()["cache-control"]).toContain("no-store");
  expect(Buffer.from(fetched)).toEqual(HTML);
  await openAttachments(page, policyInstance, policyProject.slug, policyTodo.title);
  const row = page.locator(`[data-attachment-id="${attachment.id}"]`);
  const downloadPromise = page.waitForEvent("download");
  await row.locator(".todo-attachment__select").click();
  await row.locator("a[download]").click();
  const download = await downloadPromise;
  const downloadPath = await download.path();
  expect(download.suggestedFilename()).toBe("fixture.HTML");
  expect(await fs.promises.readFile(downloadPath!)).toEqual(HTML);
});

test("opaque files persist after a restricted restart and remain manageable", async ({ page }) => {
  await stopInstance(policyInstance);
  policyInstance = await startInstance({}, policyInstance.dataDir, policyInstance.port);
  await signInPage(page, policyClient);
  const photo = policyAttachments.get("photo.jpg")!;
  const equivalentExtensionRename = await policyClient.json<Attachment>("PATCH", `/api/attachments/${photo.id}`, { filename: "photo.JPEG" });
  expect(equivalentExtensionRename).toMatchObject({ filename: "photo.JPEG", fileExtension: "jpg" });
  await openAttachments(page, policyInstance, policyProject.slug, policyTodo.title);
  await expect(page.locator("#todoAttachmentUpload")).toHaveAttribute("accept", ".png,.jpg,.jpeg,.gif,.txt,.md,.csv,.docx,.xlsx,.pptx,.pdf,.zip");
  await expect(page.locator("#todoAttachmentsFormats")).toHaveCount(0);
  for (const fixture of opaqueFiles) {
    await expect(attachmentRow(page, fixture.name === "photo.jpg" ? "photo.JPEG" : fixture.name)).toBeVisible();
  }
  const photoRow = page.locator(`[data-attachment-id="${photo.id}"]`);
  await photoRow.locator(".todo-attachment__select").click();
  await photoRow.locator('[data-action="rename"]').click();
  const renameInput = page.locator("#promptDialogInput");
  const renameConfirm = page.locator("#promptDialogConfirm");
  await expect(renameInput).toHaveValue("photo");
  await expect(page.locator("#promptDialogSuffix")).toHaveText(".JPEG");
  await expect(renameConfirm).toBeDisabled();
  await expect.poll(() => renameInput.evaluate((input: HTMLInputElement) => [input.selectionStart, input.selectionEnd])).toEqual([0, 5]);
  await renameInput.fill("renamed-photo");
  await expect(renameConfirm).toBeEnabled();
  const renameRequestPromise = page.waitForRequest((request) => request.method() === "PATCH" && request.url().endsWith(`/api/attachments/${photo.id}`));
  await page.locator("#promptDialogConfirm").click();
  const renameRequest = await renameRequestPromise;
  expect(renameRequest.postDataJSON()).toEqual({ filename: "renamed-photo.JPEG" });
  await expect(page.locator(`[data-attachment-id="${photo.id}"] .todo-attachment__name`)).toHaveText("renamed-photo.JPEG");
  const deleted = policyAttachments.get("delete.opaque")!;
  const deletedRow = page.locator(`[data-attachment-id="${deleted.id}"]`);
  await deletedRow.locator(".todo-attachment__select").click();
  await deletedRow.locator('[data-action="delete"]').click();
  await page.locator("#confirmDialogConfirm").click();
  await expect(page.locator(`[data-attachment-id="${deleted.id}"]`)).toHaveCount(0);
  const pageData = await listAttachments(policyInstance, policyClient, policyProject.slug);
  expect(pageData.admissionPolicy).toBe("restricted");
  expect(pageData.items.find((item) => item.id === photo.id)).toMatchObject({ filename: "renamed-photo.JPEG", fileExtension: "jpg" });
  expect(pageData.items.find((item) => item.id === deleted.id)).toBeUndefined();
  policyAttachments = new Map(pageData.items.map((item) => [item.filename, item]));
});

test("SBZ copy restoration preserves bytes and metadata, regenerates UUIDs, and remaps Markdown", async () => {
  const linked = policyAttachments.get("fixture.HTML")!;
  await policyClient.json("POST", `/api/board/${policyProject.slug}/todos`, {
    title: "Linked opaque attachment",
    body: `[fixture](/attachments/${linked.id})`,
  });
  const beforeProjects = await policyClient.json<Project[]>("GET", "/api/projects");
  const beforeIDs = new Set(beforeProjects.map((project) => project.id));
  const exportResponse = await policyClient.raw("GET", `/api/backup/export?projectSlug=${encodeURIComponent(policyProject.slug)}`);
  expect(exportResponse.status).toBe(200);
  expect(exportResponse.headers.get("content-type")).toBe("application/zip");
  const archive = Buffer.from(await exportResponse.arrayBuffer());
  const form = new FormData();
  form.append("importMode", "copy");
  form.append("archive", new Blob([archive], { type: "application/zip" }), "qualification.sbz");
  const importResponse = await policyClient.raw("POST", "/api/backup/import", form);
  expect(importResponse.status, await importResponse.text()).toBe(200);
  const projects = await policyClient.json<Project[]>("GET", "/api/projects");
  const copiedProject = projects.find((project) => !beforeIDs.has(project.id));
  expect(copiedProject).toBeTruthy();
  const originalPage = await listAttachments(policyInstance, policyClient, policyProject.slug);
  const copiedPage = await listAttachments(policyInstance, policyClient, copiedProject!.slug);
  const originalIDs = new Set(originalPage.items.map((item) => item.id));
  expect(copiedPage.items).toHaveLength(originalPage.items.length);
  for (const copied of copiedPage.items) {
    const original = originalPage.items.find((item) => item.filename === copied.filename)!;
    expect(originalIDs.has(copied.id)).toBe(false);
    expect(copied).toMatchObject({
      filename: original.filename,
      fileExtension: original.fileExtension,
      sizeBytes: original.sizeBytes,
      detectedMediaType: original.detectedMediaType,
    });
    const response = await policyClient.raw("GET", `/api/attachments/${copied.id}/download`);
    expect(response.status).toBe(200);
    const expectedFixture = fixtureBytes(original.filename);
    expect(Buffer.from(await response.arrayBuffer())).toEqual(expectedFixture);
  }
  const copiedBoard = await policyClient.json<any>("GET", `/api/board/${copiedProject!.slug}`);
  const copiedTodos = Object.values(copiedBoard.columns as Record<string, any[]>).flat() as Todo[];
  const copiedLinkedTodo = copiedTodos.find((todo) => todo.title === "Linked opaque attachment")!;
  const copiedLinkedAttachment = copiedPage.items.find((item) => item.filename === "fixture.HTML")!;
  expect(copiedLinkedTodo.body).toBe(`[fixture](/attachments/${copiedLinkedAttachment.id})`);
  expect(copiedLinkedTodo.body).not.toContain(linked.id);
});

for (const capabilityCase of [
  { name: "missing", mutate: (body: any) => { delete body.admissionPolicy; delete body.supportedExtensions; } },
  { name: "malformed", mutate: (body: any) => { body.admissionPolicy = "unrestricted"; body.supportedExtensions = ["exe"]; } },
]) {
  test(`cached browser hides ${capabilityCase.name} admission capability metadata`, async ({ page }) => {
    await signInPage(page, policyClient);
    await page.route(`**/api/board/${policyProject.slug}/attachments*`, async (route) => {
      const response = await route.fetch();
      const body = await response.json();
      capabilityCase.mutate(body);
      await route.fulfill({ response, json: body });
    });
    await openAttachments(page, policyInstance, policyProject.slug, policyTodo.title);
    await expect(page.locator("#todoAttachmentUpload")).not.toHaveAttribute("accept", /.+/);
    await expect(page.locator("#todoAttachmentsFormats")).toHaveCount(0);
    await expect(page.locator("#todoAttachmentUploadButton")).toBeHidden();
    await expect(page.locator("#todoAttachmentUpload")).toBeDisabled();
    await expect(attachmentRow(page, "fixture.HTML")).toBeVisible();
  });
}

test("cached PWA disables every interactive attachment surface and re-enables preserved data", async ({ page }) => {
  test.setTimeout(180_000);
  await page.addInitScript(() => localStorage.setItem("enableServiceWorkerDev", "true"));
  await signInPage(page, policyClient);
  await openAttachments(page, policyInstance, policyProject.slug, policyTodo.title);
  await expect.poll(() => page.evaluate(async () => Boolean(await navigator.serviceWorker.getRegistration()))).toBe(true);
  if (!await page.evaluate(() => Boolean(navigator.serviceWorker.controller))) await page.reload();
  await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true);
  const before = await attachmentBlobSnapshot(policyInstance.dataDir);
  const attachment = policyAttachments.get("fixture.HTML")!;

  await stopInstance(policyInstance);
  policyInstance = await startInstance({
    SCRUMBOY_ATTACHMENTS_ENABLED: "false",
    SCRUMBOY_ATTACHMENT_ALLOW_ALL_TYPES: "true",
  }, policyInstance.dataDir, policyInstance.port);
  const status = await policyClient.json<any>("GET", "/api/auth/status");
  expect(status.attachmentsEnabled).toBe(false);
  const requests: string[] = [];
  page.on("request", (request) => {
    const pathname = new URL(request.url()).pathname;
    if (/^\/api\/(?:board\/[^/]+\/attachments|attachments\/)/.test(pathname)) requests.push(pathname);
  });
  await page.goto(`${policyInstance.url}/${policyProject.slug}`);
  await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true);
  await page.locator(".card[data-todo-local-id]", { hasText: policyTodo.title }).first().click();
  await expect(page.locator("#todoDialog")).toBeVisible();
  await expect(page.locator("#todoAttachmentsTab")).toBeHidden();
  await expect(page.locator("#todoDetailsTab")).toHaveAttribute("aria-selected", "true");
  await page.waitForTimeout(250);
  expect(requests).toEqual([]);
  expect((await policyClient.raw("GET", `/api/board/${policyProject.slug}/attachments`)).status).toBe(404);
  expect((await policyClient.raw("GET", `/api/attachments/${attachment.id}/download`)).status).toBe(404);
  expect((await policyClient.raw("GET", `/attachments/${attachment.id}`)).status).toBe(404);
  expect(await attachmentBlobSnapshot(policyInstance.dataDir)).toEqual(before);

  await stopInstance(policyInstance);
  policyInstance = await startInstance({}, policyInstance.dataDir, policyInstance.port);
  await page.reload();
  await openAttachments(page, policyInstance, policyProject.slug, policyTodo.title);
  await expect(attachmentRow(page, "fixture.HTML")).toBeVisible();
  expect(await attachmentBlobSnapshot(policyInstance.dataDir)).toEqual(before);
});

test("logged-out attachment continuation authenticates by password and downloads", async ({ page }) => {
  const attachment = policyAttachments.get("fixture.HTML")!;
  await page.goto(`${policyInstance.url}/attachments/${attachment.id}`);
  await expect(page.locator("#authEmail")).toBeVisible();
  await page.locator("#authEmail").fill(OWNER.email);
  await page.locator("#authPassword").fill(OWNER.password);
  const downloadPromise = page.waitForEvent("download");
  await page.locator("#loginBtn").click();
  const download = await downloadPromise;
  const downloadPath = await download.path();
  expect(download.suggestedFilename()).toBe("fixture.HTML");
  expect(await fs.promises.readFile(downloadPath!)).toEqual(HTML);
  const authStatus = await policyClient.json<any>("GET", "/api/auth/status");
  expect(authStatus.oidcEnabled).not.toBe(true);
});

function fixtureBytes(filename: string): Buffer {
  if (filename === "renamed-photo.JPEG") return opaqueFiles.find((fixture) => fixture.name === "photo.jpg")!.buffer;
  const fixture = opaqueFiles.find((candidate) => candidate.name === filename);
  if (!fixture) throw new Error(`no fixture bytes for ${filename}`);
  return fixture.buffer;
}

function attachmentRow(page: Page, filename: string) {
  return page.locator(".todo-attachment").filter({ hasText: filename });
}

async function signInPage(page: Page, client: ReturnType<typeof apiClient>): Promise<void> {
  await page.context().addCookies(client.cookies().map((cookie) => ({
    name: cookie.name,
    value: cookie.value,
    domain: "127.0.0.1",
    path: cookie.path || "/",
    httpOnly: cookie.httpOnly,
    secure: false,
    sameSite: "Lax" as const,
  })));
}

async function openAttachments(page: Page, inst: Instance, slug: string, title: string): Promise<void> {
  await page.goto(`${inst.url}/${slug}`);
  await page.locator(".card[data-todo-local-id]", { hasText: title }).first().click();
  await expect(page.locator("#todoDialog")).toBeVisible();
  await page.locator("#todoAttachmentsTab").click();
  await expect(page.locator("#todoAttachmentsPanel")).toBeVisible();
  await expect(page.locator("#todoAttachmentsStatus")).not.toHaveText("Loading attachments…");
}

async function listAttachments(inst: Instance, client: ReturnType<typeof apiClient>, slug: string): Promise<AttachmentPage> {
  return client.json<AttachmentPage>("GET", `/api/board/${slug}/attachments?limit=100`);
}

async function startInstance(env: Record<string, string>, dataDir?: string, port?: number): Promise<Instance> {
  const allowedOverrides = new Set(["SCRUMBOY_ATTACHMENTS_ENABLED", "SCRUMBOY_ATTACHMENT_ALLOW_ALL_TYPES"]);
  for (const key of Object.keys(env)) {
    if (!allowedOverrides.has(key)) throw new Error(`unsupported qualification environment override ${key}`);
  }
  const instanceDataDir = path.resolve(dataDir || await fs.promises.mkdtemp(path.join(tmpRoot, "data-")));
  assertWithin(tmpRoot, instanceDataDir, "instance data directory");
  const instancePort = port || await freePort();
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
    SCRUMBOY_MARKDOWN_NOTES_ENABLED: "1",
    SCRUMBOY_INLINE_IMAGES_ENABLED: "0",
    DATA_DIR: instanceDataDir,
    SQLITE_PATH: path.join(instanceDataDir, "app.db"),
    BIND_ADDR: `127.0.0.1:${instancePort}`,
    SCRUMBOY_TLS_CERT: path.join(instanceDataDir, "no-cert"),
    SCRUMBOY_TLS_KEY: path.join(instanceDataDir, "no-key"),
    ...env,
  };
  let stderr = "";
  const proc = spawn(binary, [], { cwd: repoRoot, env: childEnv, stdio: ["ignore", "pipe", "pipe"] });
  proc.stderr.on("data", (chunk) => { stderr += String(chunk); });
  proc.stdout.on("data", () => {});
  const inst = { proc, url, dataDir: instanceDataDir, port: instancePort, stderr: () => stderr };
  startedInstances.add(inst);
  try {
    await waitForServer(url, 120_000);
    const database = await fs.promises.stat(path.join(instanceDataDir, "app.db"));
    if (!database.isFile()) throw new Error("disposable database was not created as a file");
    assertWithin(tmpRoot, path.join(instanceDataDir, "attachments"), "attachment blob root");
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

async function attachmentBlobSnapshot(dataDir: string): Promise<Record<string, string>> {
  const root = path.join(dataDir, "attachments");
  assertWithin(tmpRoot, root, "attachment blob snapshot root");
  const files: string[] = [];
  async function walk(directory: string): Promise<void> {
    let entries: fs.Dirent[];
    try {
      entries = await fs.promises.readdir(directory, { withFileTypes: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
      throw error;
    }
    for (const entry of entries) {
      const fullPath = path.join(directory, entry.name);
      if (entry.isDirectory()) await walk(fullPath);
      else if (entry.isFile()) files.push(fullPath);
    }
  }
  await walk(root);
  const snapshot: Record<string, string> = {};
  for (const file of files.sort()) {
    const relative = path.relative(root, file).split(path.sep).join("/");
    snapshot[relative] = createHash("sha256").update(await fs.promises.readFile(file)).digest("hex");
  }
  return snapshot;
}

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        server.close();
        reject(new Error("failed to allocate port"));
        return;
      }
      server.close((error) => error ? reject(error) : resolve(address.port));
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

function apiClient(url: string) {
  const jar = new Map<string, Cookie>();
  const cookieHeader = () => [...jar.values()].map((cookie) => `${cookie.name}=${cookie.value}`).join("; ");
  function storeSetCookie(header: string | null): void {
    if (!header) return;
    for (const part of header.split(/,(?=\s*[^;=]+=[^;]+)/)) {
      const [nameValue, ...attributes] = part.split(";").map((value) => value.trim());
      const equals = nameValue.indexOf("=");
      if (equals < 0) continue;
      const cookie: Cookie = { name: nameValue.slice(0, equals), value: nameValue.slice(equals + 1), path: "/", httpOnly: false };
      for (const attribute of attributes) {
        const lower = attribute.toLowerCase();
        if (lower.startsWith("path=")) cookie.path = attribute.slice(5);
        if (lower === "httponly") cookie.httpOnly = true;
      }
      jar.set(cookie.name, cookie);
    }
  }
  return {
    cookies: () => [...jar.values()],
    async raw(method: string, pathname: string, body?: BodyInit): Promise<Response> {
      const response = await fetch(`${url}${pathname}`, {
        method,
        headers: { "X-Scrumboy": "1", Cookie: cookieHeader() },
        body,
      });
      const responseHeaders = response.headers as Headers & { getSetCookie?: () => string[] };
      if (typeof responseHeaders.getSetCookie === "function") {
        for (const cookie of responseHeaders.getSetCookie()) storeSetCookie(cookie);
      } else {
        storeSetCookie(response.headers.get("set-cookie"));
      }
      return response;
    },
    async json<T = unknown>(method: string, pathname: string, body?: unknown): Promise<T> {
      const response = await fetch(`${url}${pathname}`, {
        method,
        headers: { "Content-Type": "application/json", "X-Scrumboy": "1", Cookie: cookieHeader() },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const responseHeaders = response.headers as Headers & { getSetCookie?: () => string[] };
      if (typeof responseHeaders.getSetCookie === "function") {
        for (const cookie of responseHeaders.getSetCookie()) storeSetCookie(cookie);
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
