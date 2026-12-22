// @vitest-environment jsdom
// DOMPurify does not support happy-dom. Use jsdom for sanitizer tests.
import createDOMPurify from "dompurify";
import MarkdownIt from "markdown-it";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const originalShowModal = HTMLDialogElement.prototype.showModal;

function installTodoDom(): void {
  document.body.innerHTML = `
    <dialog id="todoDialog">
      <h2 id="todoDialogTitle"></h2>
      <form id="todoForm">
        <input id="todoTitle" />
        <div id="todoBodyToggle" hidden>
          <button id="todoBodyWriteTab" type="button"></button>
          <button id="todoBodyLiveTab" type="button"></button>
          <button id="todoBodyDrawTab" type="button"></button>
        </div>
        <button id="todoBodyPreviewButton" type="button" hidden></button>
        <textarea id="todoBody"></textarea>
        <div id="todoBodyPreview" hidden></div>
        <input id="todoTags" />
        <select id="todoStatus"></select>
        <select id="todoAssignee"></select>
        <select id="todoSprint"></select>
        <select id="todoEstimationPoints"></select>
        <div id="todoEstimationField"></div>
        <div id="todoAssigneeField"></div>
        <div id="todoSprintField"></div>
        <div id="todoLinksField"></div>
        <div id="todoDialogCreated"><span class="todo-dialog-datetime-value"></span></div>
        <div id="todoDialogUpdated"><span class="todo-dialog-datetime-value"></span></div>
        <button id="closeTodoBtn" type="button"></button>
        <button id="deleteTodoBtn" type="button"></button>
        <button id="shareTodoBtn" type="button"></button>
        <button id="addTagBtn" type="button"></button>
        <div id="tagsChips"></div>
        <button id="saveTodoBtn" type="button"></button>
      </form>
    </dialog>
  `;
}

function installMarkdownVendors(): void {
  (window as any).markdownit = (preset?: string, options?: Record<string, unknown>) =>
    new MarkdownIt(preset, options);
  (window as any).DOMPurify = createDOMPurify(window);
}

function installDialogStubs(): void {
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
    cb(0);
    return 1;
  });
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: vi.fn(),
    media: "",
    onchange: null,
  }));
  HTMLDialogElement.prototype.showModal = function showModalStub() {
    (this as HTMLDialogElement).open = true;
  };
}

function mockTodoModule(markdownNotesEnabled: boolean, mermaidNotesEnabled = false): void {
  vi.doMock("../api.js", () => ({ apiFetch: vi.fn().mockResolvedValue([]) }));
  vi.doMock("../state/selectors.js", () => ({
    getBoard: () => ({ columnOrder: [{ key: "backlog", name: "Backlog" }], project: { creatorUserId: 1 } }),
    getBoardMembers: () => [],
    getMarkdownNotesEnabled: () => markdownNotesEnabled,
    getMermaidNotesEnabled: () => mermaidNotesEnabled,
    getInlineImagesEnabled: () => false,
    getAttachmentsEnabled: () => false,
    getSlug: () => "",
    getTagColors: () => ({}),
    getUser: () => null,
  }));
  vi.doMock("../state/mutations.js", () => ({
    setAvailableTags: vi.fn(),
    setAvailableTagsMap: vi.fn(),
    setEditingTodo: vi.fn(),
    setTagColors: vi.fn(),
  }));
  vi.doMock("../utils.js", () => ({
    escapeHTML: (s: string) =>
      String(s)
        .replaceAll("&", "&amp;")
        .replaceAll("<", "&lt;")
        .replaceAll(">", "&gt;")
        .replaceAll('"', "&quot;")
        .replaceAll("'", "&#039;"),
    isAnonymousBoard: () => false,
    showToast: vi.fn(),
  }));
  vi.doMock("../sprints.js", () => ({ normalizeSprints: () => [] }));
  vi.doMock("./todo-links.js", () => ({
    bindShareTodoButton: vi.fn(),
    bindTodoDialogLinkLifecycle: vi.fn(),
    initializeTodoDialogLinks: vi.fn(),
    resetTodoDialogLinks: vi.fn(),
  }));
  vi.doMock("./todo-permissions.js", () => ({
    computeTodoDialogPermissions: () => ({
      canSubmitTodo: true,
      canDeleteTodo: false,
      canEditAssignment: true,
      canChangeEstimation: true,
      canEditTags: true,
      canEditNotes: true,
      canEditTitle: true,
      canEditStatus: true,
    }),
    setTodoFormPermissions: vi.fn(),
  }));
  vi.doMock("./todo-tags.js", () => ({
    getTagsFromChips: () => [],
    renderTagsChips: vi.fn(),
    resetTodoTagAutocompleteBindings: vi.fn(),
    setupTagAutocomplete: vi.fn(),
  }));
}

describe("todo notes modes and cached preview controls", () => {
  beforeEach(() => {
    vi.resetModules();
    installTodoDom();
    installDialogStubs();
    installMarkdownVendors();
  });

  afterEach(() => {
    vi.doUnmock("../markdown-preview.js");
    vi.resetModules();
    HTMLDialogElement.prototype.showModal = originalShowModal;
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    document.body.innerHTML = "";
  });

  it.each([false, true])("keeps textarea fallback editable without a third mode (Markdown enabled: %s)", async (markdownEnabled) => {
    mockTodoModule(markdownEnabled);
    const { openTodoDialog } = await import("./todo.js");
    await openTodoDialog({ mode: "create", role: "maintainer" });
    expect((document.getElementById("todoBodyToggle") as HTMLElement).hidden).toBe(true);
    expect(document.getElementById("todoBodyLiveTab")?.hasAttribute("data-i18n-text")).toBe(false);
    expect((document.getElementById("todoBody") as HTMLTextAreaElement).hidden).toBe(false);
    expect(document.getElementById("todoBodyWriteTab")).toBeNull();
    expect(document.getElementById("todoBodyPreviewButton")).toBeNull();
    expect(document.getElementById("todoBodyPreview")).toBeNull();
  });

  it("normalizes pre-Live cached shells to exactly two controls without resurrecting Preview", async () => {
    const toggle = document.getElementById("todoBodyToggle")!;
    toggle.setAttribute("role", "tablist");
    toggle.innerHTML = '<button id="todoBodyWriteTab" role="tab">markdown</button><button id="todoBodyPreviewTab" role="tab">preview</button>';
    mockTodoModule(true);
    const { openTodoDialog } = await import("./todo.js");
    await openTodoDialog({ mode: "create", role: "maintainer" });
    expect(toggle.getAttribute("role")).toBe("group");
    expect(Array.from(toggle.querySelectorAll("button")).map((button) => button.id)).toEqual(["todoBodyLiveTab", "todoBodyDrawTab"]);
    expect(toggle.querySelector('[role="tab"]')).toBeNull();
    expect(toggle.hidden).toBe(true);
    expect(document.getElementById("todoBodyPreviewButton")).toBeNull();
    expect(document.getElementById("todoBodyPreview")).toBeNull();
    expect((document.getElementById("todoBody") as HTMLTextAreaElement).hidden).toBe(false);
    await openTodoDialog({ mode: "create", role: "maintainer" });
    expect(toggle.querySelectorAll("button")).toHaveLength(2);
  });

  it("retains exact title and Markdown source, including rich content, without CodeMirror", async () => {
    mockTodoModule(true, true);
    const { openTodoDialog, getTodoNotesValue } = await import("./todo.js");
    const rawTitle = "**plain title**";
    const rawBody = "# Heading\n\n| A | B |\n| --- | --- |\n| 1 | 2 |\n\n```mermaid\ngraph TD\nA-->B\n```";
    await openTodoDialog({ mode: "edit", role: "maintainer", todo: { title: rawTitle, body: rawBody, columnKey: "backlog", tags: [] } });
    expect((document.getElementById("todoTitle") as HTMLInputElement).value).toBe(rawTitle);
    expect(getTodoNotesValue()).toBe(rawBody);
    expect(document.getElementById("todoBodyPreviewButton")).toBeNull();
    expect(document.getElementById("todoBodyPreview")).toBeNull();
  });

  it("releases cached preview resources once and never recreates the preview surface", async () => {
    const releaseSpy = vi.fn();
    const renderSpy = vi.fn().mockResolvedValue(undefined);
    vi.doMock("../markdown-preview.js", () => ({
      releaseMarkdownPreviewResources: releaseSpy,
      renderMarkdownPreviewInto: renderSpy,
    }));
    mockTodoModule(true, true);
    const preview = document.getElementById("todoBodyPreview");
    const { openTodoDialog } = await import("./todo.js");
    await openTodoDialog({ mode: "create", role: "maintainer" });
    expect(releaseSpy).toHaveBeenCalledTimes(1);
    expect(releaseSpy).toHaveBeenCalledWith(preview);
    (document.getElementById("todoDialog") as HTMLDialogElement).dispatchEvent(new Event("close"));
    await openTodoDialog({ mode: "create", role: "maintainer" });
    expect(releaseSpy).toHaveBeenCalledTimes(1);
    expect(renderSpy).not.toHaveBeenCalled();
    expect(document.getElementById("todoBodyPreview")).toBeNull();
  });
});
