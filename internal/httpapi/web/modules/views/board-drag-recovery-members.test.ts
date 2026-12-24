// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Board } from "../types.js";

const apiFetchMock = vi.hoisted(() => vi.fn());
const dragState = vi.hoisted(() => ({ inProgress: false }));
const initDnDMock = vi.hoisted(() => vi.fn());
const setDnDColumnsMock = vi.hoisted(() => vi.fn());
const domElements = vi.hoisted(() => ({
  app: document.createElement("div"),
  settingsDialog: document.createElement("dialog"),
}));

vi.mock("../dom/elements.js", () => ({
  app: domElements.app,
  settingsDialog: domElements.settingsDialog,
}));

vi.mock("../api.js", () => ({
  apiFetch: apiFetchMock,
}));

vi.mock("../router.js", () => ({
  navigate: vi.fn(),
}));

vi.mock("../utils.js", () => ({
  escapeHTML: (s: string) =>
    String(s)
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;")
      .replaceAll("'", "&#039;"),
  showToast: vi.fn(),
  renderAvatarContent: vi.fn(() => ""),
  renderUserAvatar: vi.fn(() => ""),
  processImageFile: vi.fn(),
  confirmDelete: vi.fn(),
  showConfirmDialog: vi.fn(),
  showPromptDialog: vi.fn(),
  sanitizeHexColor: (color?: string, fallback?: string) =>
    typeof color === "string" && /^#[0-9a-fA-F]{6}$/.test(color) ? color : (fallback ?? null),
  isAnonymousBoard: (board: Board | null) => !!(board?.project?.expiresAt && board.project.creatorUserId == null),
  isTemporaryBoard: (board: Board | null) => !!board?.project?.expiresAt,
}));

vi.mock("../field-tooltips.js", () => ({
  FIELD_TOOLTIPS: {},
  titleAttr: () => "",
  fieldLabelHTML: (label: string) => `<div class="field__label">${label}</div>`,
}));

vi.mock("../dialogs/todo.js", () => ({
  openTodoDialog: vi.fn(),
}));

vi.mock("../dialogs/settings.js", () => ({
  renderSettingsModal: vi.fn(),
}));

vi.mock("../features/drag-drop.js", () => ({
  initDnD: initDnDMock,
  setDnDColumns: setDnDColumnsMock,
  columnsSpec: () => [
    { key: "backlog", title: "Backlog" },
    { key: "done", title: "Done" },
  ],
  get dragInProgress() {
    return dragState.inProgress;
  },
  dragJustEnded: false,
}));

vi.mock("../features/context-menu-button.js", () => ({
  setContextMenuStatus: vi.fn(),
  setContextMenuRole: vi.fn(),
}));

vi.mock("../events.js", () => ({
  on: vi.fn(),
  off: vi.fn(),
}));

vi.mock("../realtime/guard.js", () => ({
  recordLocalMutation: vi.fn(),
}));

vi.mock("../sprints.js", () => ({
  normalizeSprints: vi.fn(() => []),
  boardSprintsEnabled: vi.fn(() => false),
}));

vi.mock("./mobile-lane-tabs.js", () => ({
  applyMobileLaneTabStyles: vi.fn(),
  buildMobileTabsInnerHtml: vi.fn(() => ""),
  mobileLaneTabStyleAttrForHtml: vi.fn(() => ({ tab: "", drop: "" })),
}));

vi.mock("./board-realtime.js", () => ({
  attachBoardInteractionListeners: vi.fn(),
  clearPendingRealtimeRefresh: vi.fn(),
  connectBoardEvents: vi.fn(),
  debugLog: vi.fn(),
  disconnectBoardEvents: vi.fn(),
  markBoardLoadSucceeded: vi.fn(),
  refetchBoardFromRealtime: vi.fn(),
  runWhileTodoDialogOpening: vi.fn(async (fn: () => unknown) => fn()),
  setInitialBoardLoadInFlight: vi.fn(),
}));

vi.mock("./board-command-capabilities.js", () => ({
  canShowVoiceCommands: vi.fn(() => false),
}));

vi.mock("../core/voiceflow-preferences.js", () => ({
  getVoiceFlowEnabledPreference: vi.fn(() => false),
}));

vi.mock("../dialogs/bulk-edit.js", () => ({
  initBulkEditDialog: vi.fn(),
  openBulkEditDialog: vi.fn(),
}));

const enCatalog = {
  "board.actions.changeProjectImage": "Change project image",
  "board.actions.clearSearch": "Clear search",
  "board.actions.deleteProject": "Delete project",
  "board.actions.manageMembers": "Members",
  "board.actions.newTodo": "New Todo",
  "board.actions.openWall": "Open wall",
  "board.actions.renameProject": "Rename",
  "board.actions.settings": "Settings",
  "board.backToProjects": "\u2190 Projects",
  "board.filters.all": "All",
  "board.filters.allSprints": "All sprints",
  "board.filters.allAssignees": "All assignees",
  "board.filters.allPriorities": "All priorities",
  "board.filters.assignee": "Assignee",
  "board.filters.assignedToMe": "Assigned to me",
  "board.filters.clearTag": "Clear tag {name}",
  "board.filters.defaultOrder": "Default order",
  "board.filters.filteringOn": "Filtering: {value}",
  "board.filters.label": "Tags:",
  "board.filters.newestFirst": "Newest first",
  "board.filters.next": "Next tags",
  "board.filters.noPriority": "No priority",
  "board.filters.oldestFirst": "Oldest first",
  "board.filters.dueSoon": "Due soon",
  "board.filters.openFilters": "Filters",
  "board.filters.previous": "Previous tags",
  "board.filters.priority": "Priority",
  "board.filters.scheduled": "Scheduled",
  "board.filters.sprint": "Sprint",
  "board.filters.sort": "Sort",
  "board.filters.sortedBy": "Sorted: {value}",
  "board.filters.unassigned": "Unassigned",
  "board.filters.unscheduled": "Unscheduled",
  "board.loadMore": "Load more",
  "board.select.toggle": "Select",
  "board.select.done": "Done",
  "board.select.hint": "Select multiple cards",
  "board.noResults": "No todos found matching \"{search}\"",
  "board.search.placeholder.desktop": "Search todos...",
  "board.search.placeholder.mobile": "Search",
  "board.todo.dragCard": "Drag card",
};

const maintainer = { userId: 1, name: "Alex", email: "alex@example.com", role: "maintainer" };
const betaMaintainer = { userId: 1, name: "Alex", email: "alex@example.com", role: "contributor" };

function board(slug: string, projectId: number, title = "Recovered card"): Board {
  return {
    project: {
      id: projectId,
      name: slug === "alpha" ? "Alpha" : "Beta",
      slug,
      dominantColor: "#123456",
      creatorUserId: 1,
    },
    tags: [],
    columnOrder: [
      { key: "backlog", name: "Backlog", color: "#9ca3af", isDone: false },
      { key: "done", name: "Done", color: "#ef4444", isDone: true },
    ],
    columns: {
      backlog: [{
        id: projectId * 10,
        localId: 12,
        title,
        body: "",
        status: "BACKLOG",
        tags: [],
      }] as any,
      done: [],
    },
  };
}

async function flushPromises(count = 8): Promise<void> {
  for (let i = 0; i < count; i += 1) {
    await Promise.resolve();
  }
}

describe("protected drag recovery member hydration", () => {
  const unhandled: unknown[] = [];
  const onUnhandled = (reason: unknown) => {
    unhandled.push(reason);
  };

  beforeEach(async () => {
    vi.resetModules();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date", "performance"] });
    unhandled.length = 0;
    process.on("unhandledRejection", onUnhandled);
    dragState.inProgress = false;
    document.body.innerHTML = "";
    domElements.app.id = "app";
    domElements.app.innerHTML = "";
    document.body.appendChild(domElements.app);
    localStorage.clear();
    window.history.replaceState({}, "", "/alpha");
    apiFetchMock.mockReset();
    initDnDMock.mockReset();
    setDnDColumnsMock.mockReset();
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 1024 });
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      value: vi.fn().mockImplementation((query: string) => ({
        matches: false,
        media: query,
        onchange: null,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(),
      })),
    });
    const i18n = await import("../i18n/index.js");
    await i18n.initI18n({
      locale: "en",
      loadLocale: vi.fn(async () => enCatalog),
    });
    const mutations = await import("../state/mutations.js");
    mutations.setAuthStatusAvailable(true);
    mutations.setUser({ id: 1, name: "Alex", email: "alex@example.com" } as any);
    mutations.setSlug("alpha");
    mutations.setProjectId(1);
  });

  afterEach(async () => {
    process.off("unhandledRejection", onUnhandled);
    const i18n = await import("../i18n/index.js");
    i18n.resetI18nForTests();
    const mutations = await import("../state/mutations.js");
    mutations.setUser(null);
    mutations.setAuthStatusAvailable(false);
    mutations.setSlug(null);
    mutations.setProjectId(null);
    mutations.setBoardMembers([]);
    document.body.innerHTML = "";
    localStorage.clear();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  async function seedLoadedBoard(slug = "alpha", projectId = 1): Promise<void> {
    apiFetchMock.mockImplementation(async (path: string) => {
      if (String(path).includes("/members")) return [maintainer];
      if (String(path).startsWith(`/api/board/${slug}`)) return board(slug, projectId, "Original card");
      return null;
    });
    const boardView = await import("./board.js");
    await boardView.loadBoardBySlug(slug, [], null, null, null, null, null, false);
    await flushPromises();
  }

  async function beginRecovery(slug = "alpha", uncertain = false): Promise<() => void> {
    const state = await import("../features/board-drag-state.js");
    const unlock = vi.fn();
    const move = state.beginBoardMove(slug, unlock);
    if (!move) throw new Error(`failed to begin move for ${slug}`);
    state.requireBoardMoveRecovery(move, uncertain);
    return unlock;
  }

  function hangMembers(): {
    resolve: (value: unknown) => void;
    reject: (reason?: unknown) => void;
    promise: Promise<unknown>;
  } {
    let resolve!: (value: unknown) => void;
    let reject!: (reason?: unknown) => void;
    const promise = new Promise((res, rej) => {
      resolve = res;
      reject = rej;
    });
    return { resolve, reject, promise };
  }

  it("completes protected recovery within a bounded interval when member hydration never resolves", async () => {
    await seedLoadedBoard();
    const membersCache = await import("../members-cache.js");
    const state = await import("../features/board-drag-state.js");
    const boardView = await import("./board.js");
    const selectors = await import("../state/selectors.js");
    membersCache.invalidateMembersCache(1);
    initDnDMock.mockClear();

    let moveSettled = false;
    apiFetchMock.mockImplementation((path: string) => {
      if (String(path).includes("/move")) {
        return new Promise(() => {});
      }
      if (String(path).includes("/members")) return new Promise(() => {});
      if (String(path).startsWith("/api/board/alpha")) return Promise.resolve(board("alpha", 1, "Authoritative card"));
      return Promise.resolve(null);
    });

    const unlock = await beginRecovery();
    const pendingMoveTimeout = state.withBoardRequestDeadline((signal) =>
      apiFetchMock("/api/board/alpha/todos/12/move", { method: "POST", signal }),
    ).then(() => {
      moveSettled = true;
    }, () => {
      moveSettled = true;
    });
    await vi.advanceTimersByTimeAsync(state.BOARD_MOVE_TIMEOUT_MS);
    await pendingMoveTimeout;
    expect(moveSettled).toBe(true);

    let recoverySettled = false;
    const pendingRecovery = boardView.loadBoardBySlug("alpha", [], null, null, null, null, null, true).then(() => {
      recoverySettled = true;
    });
    await flushPromises();
    expect(state.isBoardMoveLocked("alpha")).toBe(true);
    expect(recoverySettled).toBe(false);

    await vi.advanceTimersByTimeAsync(state.BOARD_MOVE_TIMEOUT_MS);
    await flushPromises();
    expect(recoverySettled).toBe(true);
    await pendingRecovery;
    expect(state.isBoardMoveLocked("alpha")).toBe(false);
    expect(unlock).toHaveBeenCalledTimes(1);
    expect(selectors.getBoard()?.columns.backlog?.[0]?.title).toBe("Authoritative card");
    expect(boardView.getVoiceCreateDryRunBoardPorts().getContext()?.role).toBe("maintainer");
    expect(initDnDMock).toHaveBeenCalled();
  });

  it("preserves the recovery lock and retry path when the authoritative board GET fails", async () => {
    await seedLoadedBoard();
    const membersCache = await import("../members-cache.js");
    const state = await import("../features/board-drag-state.js");
    const boardView = await import("./board.js");
    membersCache.invalidateMembersCache(1);
    const unlock = await beginRecovery();

    apiFetchMock.mockImplementation(async (path: string) => {
      if (String(path).includes("/members")) return [maintainer];
      if (String(path).startsWith("/api/board/alpha")) {
        const err = new Error("board unavailable") as Error & { status?: number };
        err.status = 503;
        throw err;
      }
      return null;
    });

    await expect(boardView.loadBoardBySlug("alpha", [], null, null, null, null, null, true)).rejects.toMatchObject({
      status: 503,
    });
    expect(state.isBoardMoveLocked("alpha")).toBe(true);
    expect(unlock).not.toHaveBeenCalled();

    apiFetchMock.mockImplementation(async (path: string) => {
      if (String(path).includes("/members")) return [maintainer];
      if (String(path).startsWith("/api/board/alpha")) return board("alpha", 1, "Retry card");
      return null;
    });
    await boardView.loadBoardBySlug("alpha", [], null, null, null, null, null, true);
    await flushPromises();
    expect(state.isBoardMoveLocked("alpha")).toBe(false);
    expect(unlock).toHaveBeenCalledTimes(1);
  });

  it("keeps existing recovery behavior when member hydration completes normally", async () => {
    await seedLoadedBoard();
    const membersCache = await import("../members-cache.js");
    const state = await import("../features/board-drag-state.js");
    const boardView = await import("./board.js");
    const selectors = await import("../state/selectors.js");
    membersCache.invalidateMembersCache(1);
    const unlock = await beginRecovery();
    initDnDMock.mockClear();

    apiFetchMock.mockImplementation(async (path: string) => {
      if (String(path).includes("/members")) return [maintainer];
      if (String(path).startsWith("/api/board/alpha")) return board("alpha", 1, "Normal card");
      return null;
    });

    let recoverySettled = false;
    const pendingRecovery = boardView.loadBoardBySlug("alpha", [], null, null, null, null, null, true).then(() => {
      recoverySettled = true;
    });
    await flushPromises();
    await pendingRecovery;
    expect(recoverySettled).toBe(true);
    expect(state.isBoardMoveLocked("alpha")).toBe(false);
    expect(unlock).toHaveBeenCalledTimes(1);
    expect(selectors.getBoardMembers()).toEqual([maintainer]);
    expect(selectors.getBoard()?.columns.backlog?.[0]?.title).toBe("Normal card");
    expect(initDnDMock).toHaveBeenCalled();
  });

  it("does not leave a permanent recovery lock or unhandled rejection when member hydration rejects", async () => {
    await seedLoadedBoard();
    const membersCache = await import("../members-cache.js");
    const state = await import("../features/board-drag-state.js");
    const boardView = await import("./board.js");
    membersCache.invalidateMembersCache(1);
    const unlock = await beginRecovery();

    apiFetchMock.mockImplementation(async (path: string) => {
      if (String(path).includes("/members")) throw new Error("members unavailable");
      if (String(path).startsWith("/api/board/alpha")) return board("alpha", 1, "Members failed");
      return null;
    });

    await boardView.loadBoardBySlug("alpha", [], null, null, null, null, null, true);
    await flushPromises();
    expect(state.isBoardMoveLocked("alpha")).toBe(false);
    expect(unlock).toHaveBeenCalledTimes(1);
    expect(unhandled).toEqual([]);
  });

  it("does not leave a permanent recovery lock or unhandled rejection when member hydration times out", async () => {
    await seedLoadedBoard();
    const membersCache = await import("../members-cache.js");
    const state = await import("../features/board-drag-state.js");
    const boardView = await import("./board.js");
    membersCache.invalidateMembersCache(1);
    const unlock = await beginRecovery();
    const hung = hangMembers();
    initDnDMock.mockClear();

    apiFetchMock.mockImplementation((path: string) => {
      if (String(path).includes("/members")) return hung.promise;
      if (String(path).startsWith("/api/board/alpha")) return Promise.resolve(board("alpha", 1, "Timeout card"));
      return Promise.resolve(null);
    });

    let recoverySettled = false;
    const pendingRecovery = boardView.loadBoardBySlug("alpha", [], null, null, null, null, null, true).then(() => {
      recoverySettled = true;
    });
    await flushPromises();
    await vi.advanceTimersByTimeAsync(state.BOARD_MOVE_TIMEOUT_MS);
    await flushPromises();
    expect(recoverySettled).toBe(true);
    await pendingRecovery;
    expect(state.isBoardMoveLocked("alpha")).toBe(false);
    expect(unlock).toHaveBeenCalledTimes(1);

    hung.reject(new Error("late members failure"));
    await flushPromises();
    expect(unhandled).toEqual([]);
    expect(state.isBoardMoveLocked("alpha")).toBe(false);
    expect(initDnDMock).toHaveBeenCalled();
  });

  it("keeps recovery isolated when the user navigates to another board", async () => {
    await seedLoadedBoard();
    const membersCache = await import("../members-cache.js");
    const mutations = await import("../state/mutations.js");
    const state = await import("../features/board-drag-state.js");
    const boardView = await import("./board.js");
    const selectors = await import("../state/selectors.js");
    membersCache.invalidateMembersCache(1);
    const unlock = await beginRecovery("alpha");
    const hung = hangMembers();
    let resolveBoard!: (value: unknown) => void;

    apiFetchMock.mockImplementation((path: string) => {
      if (String(path).includes("/api/projects/1/members")) return hung.promise;
      if (String(path).includes("/api/projects/2/members")) return Promise.resolve([betaMaintainer]);
      if (String(path).startsWith("/api/board/alpha")) {
        return new Promise((resolve) => {
          resolveBoard = resolve;
        });
      }
      if (String(path).startsWith("/api/board/beta")) return Promise.resolve(board("beta", 2, "Beta card"));
      return Promise.resolve(null);
    });

    const pendingRecovery = boardView.loadBoardBySlug("alpha", [], null, null, null, null, null, true);
    await flushPromises();
    mutations.setSlug("beta");
    mutations.setProjectId(2);
    window.history.replaceState({}, "", "/beta");
    resolveBoard(board("alpha", 1, "Stale alpha"));
    await pendingRecovery;
    await flushPromises();

    expect(state.isBoardMoveLocked("alpha")).toBe(true);
    expect(state.isBoardMoveLocked("beta")).toBe(false);
    expect(unlock).not.toHaveBeenCalled();
    expect(selectors.getSlug()).toBe("beta");

    await boardView.loadBoardBySlug("beta", [], null, null, null, null, null, false);
    await flushPromises();
    expect(selectors.getBoard()?.project.slug).toBe("beta");
    expect(selectors.getBoard()?.columns.backlog?.[0]?.title).toBe("Beta card");
    expect(selectors.getBoardMembers()).toEqual([betaMaintainer]);
    expect(state.isBoardMoveLocked("alpha")).toBe(true);
  });

  it("ignores a stalled member response that resolves after recovery", async () => {
    await seedLoadedBoard();
    const membersCache = await import("../members-cache.js");
    const state = await import("../features/board-drag-state.js");
    const boardView = await import("./board.js");
    const selectors = await import("../state/selectors.js");
    membersCache.invalidateMembersCache(1);
    await beginRecovery();
    const hung = hangMembers();

    apiFetchMock.mockImplementation((path: string) => {
      if (String(path).includes("/members")) return hung.promise;
      if (String(path).startsWith("/api/board/alpha")) return Promise.resolve(board("alpha", 1, "Recovered card"));
      return Promise.resolve(null);
    });

    const pendingRecovery = boardView.loadBoardBySlug("alpha", [], null, null, null, null, null, true);
    await flushPromises();
    await vi.advanceTimersByTimeAsync(state.BOARD_MOVE_TIMEOUT_MS);
    await pendingRecovery;
    expect(state.isBoardMoveLocked("alpha")).toBe(false);
    expect(selectors.getBoard()?.columns.backlog?.[0]?.title).toBe("Recovered card");

    const newer = state.beginBoardMove("alpha", vi.fn());
    expect(newer).not.toBeNull();
    hung.resolve([maintainer]);
    await flushPromises();
    expect(state.isBoardMoveLocked("alpha")).toBe(true);
    expect(state.isBoardMovePending("alpha")).toBe(true);
    expect(selectors.getBoard()?.columns.backlog?.[0]?.title).toBe("Recovered card");
    expect(unhandled).toEqual([]);
  });

  it("ignores a stalled member response that resolves after navigation to another project", async () => {
    await seedLoadedBoard();
    const membersCache = await import("../members-cache.js");
    const mutations = await import("../state/mutations.js");
    const state = await import("../features/board-drag-state.js");
    const boardView = await import("./board.js");
    const selectors = await import("../state/selectors.js");
    membersCache.invalidateMembersCache(1);
    await beginRecovery();
    const hung = hangMembers();

    apiFetchMock.mockImplementation((path: string) => {
      if (String(path).includes("/api/projects/1/members")) return hung.promise;
      if (String(path).includes("/api/projects/2/members")) return Promise.resolve([betaMaintainer]);
      if (String(path).startsWith("/api/board/alpha")) return Promise.resolve(board("alpha", 1, "Recovered card"));
      if (String(path).startsWith("/api/board/beta")) return Promise.resolve(board("beta", 2, "Beta card"));
      return Promise.resolve(null);
    });

    const pendingRecovery = boardView.loadBoardBySlug("alpha", [], null, null, null, null, null, true);
    await flushPromises();
    await vi.advanceTimersByTimeAsync(state.BOARD_MOVE_TIMEOUT_MS);
    await pendingRecovery;
    expect(state.isBoardMoveLocked("alpha")).toBe(false);

    mutations.setSlug("beta");
    mutations.setProjectId(2);
    window.history.replaceState({}, "", "/beta");
    await boardView.loadBoardBySlug("beta", [], null, null, null, null, null, false);
    await flushPromises();
    expect(selectors.getBoard()?.project.slug).toBe("beta");
    expect(selectors.getBoardMembers()).toEqual([betaMaintainer]);

    hung.resolve([{ userId: 99, name: "Stale", email: "stale@example.com", role: "maintainer" }]);
    await flushPromises();
    expect(selectors.getSlug()).toBe("beta");
    expect(selectors.getProjectId()).toBe(2);
    expect(selectors.getBoard()?.project.slug).toBe("beta");
    expect(selectors.getBoard()?.columns.backlog?.[0]?.title).toBe("Beta card");
    expect(selectors.getBoardMembers()).toEqual([betaMaintainer]);
    expect(state.isBoardMoveLocked("alpha")).toBe(false);
  });

  it("does not let late member hydration re-render during a newer active drag", async () => {
    await seedLoadedBoard();
    const membersCache = await import("../members-cache.js");
    const state = await import("../features/board-drag-state.js");
    const boardView = await import("./board.js");
    const selectors = await import("../state/selectors.js");
    membersCache.invalidateMembersCache(1);
    await beginRecovery();
    const hung = hangMembers();

    apiFetchMock.mockImplementation((path: string) => {
      if (String(path).includes("/members")) return hung.promise;
      if (String(path).startsWith("/api/board/alpha")) return Promise.resolve(board("alpha", 1, "Recovered card"));
      return Promise.resolve(null);
    });

    const pendingRecovery = boardView.loadBoardBySlug("alpha", [], null, null, null, null, null, true);
    await flushPromises();
    await vi.advanceTimersByTimeAsync(state.BOARD_MOVE_TIMEOUT_MS);
    await pendingRecovery;
    initDnDMock.mockClear();
    dragState.inProgress = true;
    hung.resolve([maintainer]);
    await flushPromises();
    expect(initDnDMock).not.toHaveBeenCalled();
    expect(selectors.getBoard()?.columns.backlog?.[0]?.title).toBe("Recovered card");
    expect(state.isBoardMoveLocked("alpha")).toBe(false);
  });

  it("does not let late member completion overwrite a newer completed drag", async () => {
    await seedLoadedBoard();
    const membersCache = await import("../members-cache.js");
    const mutations = await import("../state/mutations.js");
    const state = await import("../features/board-drag-state.js");
    const boardView = await import("./board.js");
    const selectors = await import("../state/selectors.js");
    membersCache.invalidateMembersCache(1);
    await beginRecovery();
    const hung = hangMembers();

    apiFetchMock.mockImplementation((path: string) => {
      if (String(path).includes("/members")) return hung.promise;
      if (String(path).startsWith("/api/board/alpha")) return Promise.resolve(board("alpha", 1, "Recovered card"));
      return Promise.resolve(null);
    });

    const pendingRecovery = boardView.loadBoardBySlug("alpha", [], null, null, null, null, null, true);
    await flushPromises();
    await vi.advanceTimersByTimeAsync(state.BOARD_MOVE_TIMEOUT_MS);
    await pendingRecovery;
    expect(state.isBoardMoveLocked("alpha")).toBe(false);

    const newer = state.beginBoardMove("alpha", vi.fn());
    expect(newer).not.toBeNull();
    mutations.setBoard(board("alpha", 1, "Moved card"));
    state.finishBoardMove(newer!);
    expect(state.isBoardMoveLocked("alpha")).toBe(false);
    initDnDMock.mockClear();

    hung.resolve([maintainer]);
    await flushPromises();
    expect(selectors.getBoard()?.columns.backlog?.[0]?.title).toBe("Moved card");
    expect(initDnDMock).not.toHaveBeenCalled();
    expect(unhandled).toEqual([]);
  });

  it("does not let late member completion discard newly paginated cards", async () => {
    await seedLoadedBoard();
    const membersCache = await import("../members-cache.js");
    const mutations = await import("../state/mutations.js");
    const state = await import("../features/board-drag-state.js");
    const boardView = await import("./board.js");
    const selectors = await import("../state/selectors.js");
    membersCache.invalidateMembersCache(1);
    await beginRecovery();
    const hung = hangMembers();

    apiFetchMock.mockImplementation((path: string) => {
      if (String(path).includes("/members")) return hung.promise;
      if (String(path).startsWith("/api/board/alpha")) return Promise.resolve(board("alpha", 1, "Recovered card"));
      return Promise.resolve(null);
    });

    const pendingRecovery = boardView.loadBoardBySlug("alpha", [], null, null, null, null, null, true);
    await flushPromises();
    await vi.advanceTimersByTimeAsync(state.BOARD_MOVE_TIMEOUT_MS);
    await pendingRecovery;

    mutations.appendLaneTodos("backlog", [{
      id: 99,
      localId: 99,
      title: "Paginated card",
      body: "",
      status: "BACKLOG",
      tags: [],
    }] as any, null, false);
    expect(selectors.getBoard()?.columns.backlog?.map((todo) => todo.title)).toEqual([
      "Recovered card",
      "Paginated card",
    ]);
    initDnDMock.mockClear();

    hung.resolve([maintainer]);
    await flushPromises();
    expect(selectors.getBoard()?.columns.backlog?.map((todo) => todo.title)).toEqual([
      "Recovered card",
      "Paginated card",
    ]);
    expect(initDnDMock).not.toHaveBeenCalled();
  });

  it("does not reuse an abandoned pending members cache entry on a subsequent load", async () => {
    await seedLoadedBoard();
    const membersCache = await import("../members-cache.js");
    const state = await import("../features/board-drag-state.js");
    const boardView = await import("./board.js");
    const selectors = await import("../state/selectors.js");
    membersCache.invalidateMembersCache(1);
    await beginRecovery();
    const hung = hangMembers();
    let memberFetches = 0;

    apiFetchMock.mockImplementation((path: string) => {
      if (String(path).includes("/members")) {
        memberFetches += 1;
        if (memberFetches === 1) return hung.promise;
        return Promise.resolve([maintainer]);
      }
      if (String(path).startsWith("/api/board/alpha")) return Promise.resolve(board("alpha", 1, "Recovered card"));
      return Promise.resolve(null);
    });

    const pendingRecovery = boardView.loadBoardBySlug("alpha", [], null, null, null, null, null, true);
    await flushPromises();
    await vi.advanceTimersByTimeAsync(state.BOARD_MOVE_TIMEOUT_MS);
    await pendingRecovery;
    expect(memberFetches).toBe(1);

    let reloadSettled = false;
    const pendingReload = boardView.loadBoardBySlug("alpha", [], null, null, null, null, null, false).then(() => {
      reloadSettled = true;
    });
    await flushPromises();
    expect(reloadSettled).toBe(true);
    await pendingReload;
    expect(memberFetches).toBe(2);
    expect(selectors.getBoardMembers()).toEqual([maintainer]);

    hung.resolve([{ userId: 99, name: "Stale", email: "stale@example.com", role: "viewer" }]);
    await flushPromises();
    expect(selectors.getBoardMembers()).toEqual([maintainer]);
    expect(unhandled).toEqual([]);
  });

  it("does not reuse another project's role when recovering after navigation", async () => {
    apiFetchMock.mockImplementation(async (path: string) => {
      if (String(path).includes("/api/projects/2/members")) return [betaMaintainer];
      if (String(path).startsWith("/api/board/beta")) return board("beta", 2, "Beta card");
      return null;
    });
    const mutations = await import("../state/mutations.js");
    const boardView = await import("./board.js");
    mutations.setSlug("beta");
    mutations.setProjectId(2);
    window.history.replaceState({}, "", "/beta");
    await boardView.loadBoardBySlug("beta", [], null, null, null, null, null, false);
    await flushPromises();
    expect(boardView.getVoiceCreateDryRunBoardPorts().getContext()?.role).toBe("contributor");

    mutations.setSlug("alpha");
    mutations.setProjectId(1);
    window.history.replaceState({}, "", "/alpha");
    const membersCache = await import("../members-cache.js");
    const state = await import("../features/board-drag-state.js");
    membersCache.invalidateMembersCache(1);
    await beginRecovery("alpha");
    const hung = hangMembers();
    apiFetchMock.mockImplementation((path: string) => {
      if (String(path).includes("/api/projects/1/members")) return hung.promise;
      if (String(path).startsWith("/api/board/alpha")) return Promise.resolve(board("alpha", 1, "Alpha recovered"));
      return Promise.resolve(null);
    });

    const pendingRecovery = boardView.loadBoardBySlug("alpha", [], null, null, null, null, null, true);
    await flushPromises();
    await vi.advanceTimersByTimeAsync(state.BOARD_MOVE_TIMEOUT_MS);
    await pendingRecovery;
    expect(state.isBoardMoveLocked("alpha")).toBe(false);
    expect(boardView.getVoiceCreateDryRunBoardPorts().getContext()?.role).toBeNull();
    expect(boardView.getVoiceCreateDryRunBoardPorts().getContext()?.projectId).toBe(1);
    expect((await import("../state/selectors.js")).getBoardMembers()).toEqual([]);

    hung.resolve([maintainer]);
    await flushPromises();
    expect(boardView.getVoiceCreateDryRunBoardPorts().getContext()?.role).toBeNull();
    expect(unhandled).toEqual([]);
  });

  it("retains the current user's role when member hydration stalls on the same project", async () => {
    await seedLoadedBoard();
    const membersCache = await import("../members-cache.js");
    const state = await import("../features/board-drag-state.js");
    const boardView = await import("./board.js");
    membersCache.invalidateMembersCache(1);
    const unlock = await beginRecovery();
    const hung = hangMembers();
    initDnDMock.mockClear();

    apiFetchMock.mockImplementation((path: string) => {
      if (String(path).includes("/members")) return hung.promise;
      if (String(path).startsWith("/api/board/alpha")) return Promise.resolve(board("alpha", 1, "Same user card"));
      return Promise.resolve(null);
    });

    const pendingRecovery = boardView.loadBoardBySlug("alpha", [], null, null, null, null, null, true);
    await flushPromises();
    await vi.advanceTimersByTimeAsync(state.BOARD_MOVE_TIMEOUT_MS);
    await pendingRecovery;
    expect(state.isBoardMoveLocked("alpha")).toBe(false);
    expect(unlock).toHaveBeenCalledTimes(1);
    expect(boardView.getVoiceCreateDryRunBoardPorts().getContext()?.role).toBe("maintainer");
    expect(boardView.getVoiceCreateDryRunBoardPorts().getContext()?.userId).toBe(1);
    expect(initDnDMock).toHaveBeenCalled();
  });

  it("does not retain a previous user's role after the authenticated identity changes", async () => {
    await seedLoadedBoard();
    const mutations = await import("../state/mutations.js");
    const membersCache = await import("../members-cache.js");
    const state = await import("../features/board-drag-state.js");
    const boardView = await import("./board.js");
    expect(boardView.getVoiceCreateDryRunBoardPorts().getContext()?.role).toBe("maintainer");

    mutations.resetUserScopedState();
    mutations.setUser({ id: 2, name: "Blair", email: "blair@example.com" } as any);
    mutations.setSlug("alpha");
    membersCache.invalidateMembersCache(1);
    await beginRecovery();
    const hung = hangMembers();
    initDnDMock.mockClear();

    apiFetchMock.mockImplementation((path: string) => {
      if (String(path).includes("/members")) return hung.promise;
      if (String(path).startsWith("/api/board/alpha")) return Promise.resolve(board("alpha", 1, "Other user card"));
      return Promise.resolve(null);
    });

    const pendingRecovery = boardView.loadBoardBySlug("alpha", [], null, null, null, null, null, true);
    await flushPromises();
    await vi.advanceTimersByTimeAsync(state.BOARD_MOVE_TIMEOUT_MS);
    await pendingRecovery;
    expect(state.isBoardMoveLocked("alpha")).toBe(false);
    expect(boardView.getVoiceCreateDryRunBoardPorts().getContext()?.userId).toBe(2);
    expect(boardView.getVoiceCreateDryRunBoardPorts().getContext()?.role).toBeNull();
    expect((await import("../state/selectors.js")).getBoardMembers()).toEqual([]);
    expect(initDnDMock).not.toHaveBeenCalled();
  });

  it("does not retain a stale role when member state is cleared or inconsistent", async () => {
    await seedLoadedBoard();
    const mutations = await import("../state/mutations.js");
    const membersCache = await import("../members-cache.js");
    const state = await import("../features/board-drag-state.js");
    const boardView = await import("./board.js");
    expect(boardView.getVoiceCreateDryRunBoardPorts().getContext()?.role).toBe("maintainer");

    mutations.setBoardMembers([]);
    membersCache.invalidateMembersCache(1);
    await beginRecovery();
    const hung = hangMembers();
    initDnDMock.mockClear();

    apiFetchMock.mockImplementation((path: string) => {
      if (String(path).includes("/members")) return hung.promise;
      if (String(path).startsWith("/api/board/alpha")) return Promise.resolve(board("alpha", 1, "Cleared members card"));
      return Promise.resolve(null);
    });

    const pendingRecovery = boardView.loadBoardBySlug("alpha", [], null, null, null, null, null, true);
    await flushPromises();
    await vi.advanceTimersByTimeAsync(state.BOARD_MOVE_TIMEOUT_MS);
    await pendingRecovery;
    expect(state.isBoardMoveLocked("alpha")).toBe(false);
    expect(boardView.getVoiceCreateDryRunBoardPorts().getContext()?.role).toBeNull();
    expect((await import("../state/selectors.js")).getBoardMembers()).toEqual([]);
    expect(initDnDMock).not.toHaveBeenCalled();
  });

  function boardWithMovedCard(lane: "backlog" | "done"): Board {
    const next = board("alpha", 1, "Moved card");
    const card = next.columns.backlog![0];
    if (lane === "done") {
      next.columns.backlog = [];
      next.columns.done = [{ ...card, status: "DONE" }] as any;
    }
    return next;
  }

  it("does not unlock dragging after the first recovery read of a timed-out dispatched move", async () => {
    await seedLoadedBoard();
    const state = await import("../features/board-drag-state.js");
    const boardView = await import("./board.js");
    const selectors = await import("../state/selectors.js");
    const unlock = await beginRecovery("alpha", true);

    let committed = false;
    let boardReads = 0;
    apiFetchMock.mockImplementation(async (path: string) => {
      if (String(path).includes("/members")) return [maintainer];
      if (String(path).startsWith("/api/board/alpha")) {
        boardReads += 1;
        return committed ? boardWithMovedCard("done") : boardWithMovedCard("backlog");
      }
      return null;
    });

    await boardView.loadBoardBySlug("alpha", [], null, null, null, null, null, true);
    await flushPromises();
    expect(boardReads).toBe(1);
    expect(selectors.getBoard()?.columns.backlog?.[0]?.title).toBe("Moved card");
    expect(state.isBoardMoveLocked("alpha")).toBe(true);
    expect(unlock).not.toHaveBeenCalled();

    // The original mutation is modeled as committing after the first recovery
    // read. No realtime notification is delivered.
    committed = true;
    await vi.advanceTimersByTimeAsync(state.BOARD_MOVE_RECOVERY_RETRY_MS);
    await boardView.loadBoardBySlug("alpha", [], null, null, null, null, null, true);
    await flushPromises();
    expect(boardReads).toBe(2);
    expect(selectors.getBoard()?.columns.done?.[0]?.title).toBe("Moved card");
    expect(state.isBoardMoveLocked("alpha")).toBe(false);
    expect(unlock).toHaveBeenCalledTimes(1);
  });

  it("does not unlock from a recovery GET initiated before the reconciliation deadline even if it resolves later", async () => {
    await seedLoadedBoard();
    const state = await import("../features/board-drag-state.js");
    const boardView = await import("./board.js");
    const selectors = await import("../state/selectors.js");
    const unlock = await beginRecovery("alpha", true);

    apiFetchMock.mockImplementation(async (path: string) => {
      if (String(path).includes("/members")) return [maintainer];
      if (String(path).startsWith("/api/board/alpha")) return boardWithMovedCard("backlog");
      return null;
    });
    await boardView.loadBoardBySlug("alpha", [], null, null, null, null, null, true);
    await flushPromises();
    expect(state.isBoardMoveLocked("alpha")).toBe(true);

    let resolveLateRead!: (value: unknown) => void;
    apiFetchMock.mockImplementation((path: string) => {
      if (String(path).includes("/members")) return Promise.resolve([maintainer]);
      if (String(path).startsWith("/api/board/alpha")) {
        return new Promise((resolve) => {
          resolveLateRead = resolve;
        });
      }
      return Promise.resolve(null);
    });

    await vi.advanceTimersByTimeAsync(1000);
    const pendingLateRead = boardView.loadBoardBySlug("alpha", [], null, null, null, null, null, true);
    await flushPromises();
    await vi.advanceTimersByTimeAsync(state.BOARD_MOVE_RECOVERY_RETRY_MS);
    resolveLateRead(boardWithMovedCard("backlog"));
    await pendingLateRead;
    await flushPromises();
    expect(selectors.getBoard()?.columns.backlog?.[0]?.title).toBe("Moved card");
    expect(state.isBoardMoveLocked("alpha")).toBe(true);
    expect(unlock).not.toHaveBeenCalled();

    apiFetchMock.mockImplementation(async (path: string) => {
      if (String(path).includes("/members")) return [maintainer];
      if (String(path).startsWith("/api/board/alpha")) return boardWithMovedCard("done");
      return null;
    });
    await boardView.loadBoardBySlug("alpha", [], null, null, null, null, null, true);
    await flushPromises();
    expect(selectors.getBoard()?.columns.done?.[0]?.title).toBe("Moved card");
    expect(state.isBoardMoveLocked("alpha")).toBe(false);
    expect(unlock).toHaveBeenCalledTimes(1);
  });

  it("does not unlock when a pre-deadline recovery GET finishes member hydration after the deadline", async () => {
    await seedLoadedBoard();
    const membersCache = await import("../members-cache.js");
    const state = await import("../features/board-drag-state.js");
    const boardView = await import("./board.js");
    const unlock = await beginRecovery("alpha", true);

    apiFetchMock.mockImplementation(async (path: string) => {
      if (String(path).includes("/members")) return [maintainer];
      if (String(path).startsWith("/api/board/alpha")) return board("alpha", 1, "First recovery");
      return null;
    });
    await boardView.loadBoardBySlug("alpha", [], null, null, null, null, null, true);
    await flushPromises();
    expect(state.isBoardMoveLocked("alpha")).toBe(true);

    membersCache.invalidateMembersCache(1);
    const hung = hangMembers();
    apiFetchMock.mockImplementation((path: string) => {
      if (String(path).includes("/members")) return hung.promise;
      if (String(path).startsWith("/api/board/alpha")) return Promise.resolve(board("alpha", 1, "Early hydration card"));
      return Promise.resolve(null);
    });

    await vi.advanceTimersByTimeAsync(1000);
    const pendingHydration = boardView.loadBoardBySlug("alpha", [], null, null, null, null, null, true);
    await flushPromises();
    await vi.advanceTimersByTimeAsync(state.BOARD_MOVE_RECOVERY_RETRY_MS);
    hung.resolve([maintainer]);
    await pendingHydration;
    await flushPromises();
    expect(state.isBoardMoveLocked("alpha")).toBe(true);
    expect(unlock).not.toHaveBeenCalled();
  });

  it("does not let a wall-clock jump satisfy the monotonic reconciliation interval", async () => {
    await seedLoadedBoard();
    const state = await import("../features/board-drag-state.js");
    const boardView = await import("./board.js");
    const unlock = await beginRecovery("alpha", true);

    apiFetchMock.mockImplementation(async (path: string) => {
      if (String(path).includes("/members")) return [maintainer];
      if (String(path).startsWith("/api/board/alpha")) return board("alpha", 1, "Clock card");
      return null;
    });
    await boardView.loadBoardBySlug("alpha", [], null, null, null, null, null, true);
    await flushPromises();
    expect(state.isBoardMoveLocked("alpha")).toBe(true);

    const monotonicNow = performance.now();
    const wallNow = Date.now();
    vi.spyOn(Date, "now").mockImplementation(() => wallNow + 60_000);
    expect(performance.now()).toBe(monotonicNow);

    await boardView.loadBoardBySlug("alpha", [], null, null, null, null, null, true);
    await flushPromises();
    expect(state.isBoardMoveLocked("alpha")).toBe(true);
    expect(unlock).not.toHaveBeenCalled();
  });

  it("does not unlock uncertain recovery when the read-start timestamp is missing", async () => {
    await seedLoadedBoard();
    const state = await import("../features/board-drag-state.js");
    const boardView = await import("./board.js");
    const unlock = await beginRecovery("alpha", true);

    apiFetchMock.mockImplementation(async (path: string) => {
      if (String(path).includes("/members")) return [maintainer];
      if (String(path).startsWith("/api/board/alpha")) return board("alpha", 1, "Missing timestamp");
      return null;
    });
    await boardView.loadBoardBySlug("alpha", [], null, null, null, null, null, true);
    await flushPromises();
    await vi.advanceTimersByTimeAsync(state.BOARD_MOVE_RECOVERY_RETRY_MS);
    state.completeBoardMoveRecovery("alpha", state.boardDragRevision());
    expect(state.isBoardMoveLocked("alpha")).toBe(true);
    expect(unlock).not.toHaveBeenCalled();
  });

  it("keeps the recovery lock when the delayed reconciliation read fails", async () => {
    await seedLoadedBoard();
    const state = await import("../features/board-drag-state.js");
    const boardView = await import("./board.js");
    const unlock = await beginRecovery("alpha", true);

    apiFetchMock.mockImplementation(async (path: string) => {
      if (String(path).includes("/members")) return [maintainer];
      if (String(path).startsWith("/api/board/alpha")) return board("alpha", 1, "First recovery");
      return null;
    });
    await boardView.loadBoardBySlug("alpha", [], null, null, null, null, null, true);
    await flushPromises();
    expect(state.isBoardMoveLocked("alpha")).toBe(true);

    await vi.advanceTimersByTimeAsync(state.BOARD_MOVE_RECOVERY_RETRY_MS);
    apiFetchMock.mockImplementation(async (path: string) => {
      if (String(path).includes("/members")) return [maintainer];
      if (String(path).startsWith("/api/board/alpha")) {
        const err = new Error("board unavailable") as Error & { status?: number };
        err.status = 503;
        throw err;
      }
      return null;
    });
    await expect(boardView.loadBoardBySlug("alpha", [], null, null, null, null, null, true)).rejects.toMatchObject({
      status: 503,
    });
    expect(state.isBoardMoveLocked("alpha")).toBe(true);
    expect(unlock).not.toHaveBeenCalled();

    apiFetchMock.mockImplementation(async (path: string) => {
      if (String(path).includes("/members")) return [maintainer];
      if (String(path).startsWith("/api/board/alpha")) return board("alpha", 1, "Reconciled card");
      return null;
    });
    await boardView.loadBoardBySlug("alpha", [], null, null, null, null, null, true);
    await flushPromises();
    expect(state.isBoardMoveLocked("alpha")).toBe(false);
    expect(unlock).toHaveBeenCalledTimes(1);
  });

  it("does not let realtime refreshes satisfy uncertain reconciliation before the delay", async () => {
    await seedLoadedBoard();
    const state = await import("../features/board-drag-state.js");
    const boardView = await import("./board.js");
    const selectors = await import("../state/selectors.js");
    const unlock = await beginRecovery("alpha", true);

    let committed = false;
    apiFetchMock.mockImplementation(async (path: string) => {
      if (String(path).includes("/members")) return [maintainer];
      if (String(path).startsWith("/api/board/alpha")) {
        return committed ? boardWithMovedCard("done") : boardWithMovedCard("backlog");
      }
      return null;
    });

    await boardView.loadBoardBySlug("alpha", [], null, null, null, null, null, true);
    await flushPromises();
    expect(state.isBoardMoveLocked("alpha")).toBe(true);

    committed = true;
    await boardView.loadBoardBySlug("alpha", [], null, null, null, null, null, true);
    await boardView.loadBoardBySlug("alpha", [], null, null, null, null, null, true);
    await flushPromises();
    expect(selectors.getBoard()?.columns.done?.[0]?.title).toBe("Moved card");
    expect(state.isBoardMoveLocked("alpha")).toBe(true);
    expect(unlock).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(state.BOARD_MOVE_RECOVERY_RETRY_MS);
    await boardView.loadBoardBySlug("alpha", [], null, null, null, null, null, true);
    await flushPromises();
    expect(state.isBoardMoveLocked("alpha")).toBe(false);
    expect(unlock).toHaveBeenCalledTimes(1);
  });

  it("keeps uncertain reconciliation isolated when navigating to another project", async () => {
    await seedLoadedBoard();
    const mutations = await import("../state/mutations.js");
    const state = await import("../features/board-drag-state.js");
    const boardView = await import("./board.js");
    const selectors = await import("../state/selectors.js");
    const unlock = await beginRecovery("alpha", true);

    apiFetchMock.mockImplementation(async (path: string) => {
      if (String(path).includes("/api/projects/1/members")) return [maintainer];
      if (String(path).includes("/api/projects/2/members")) return [betaMaintainer];
      if (String(path).startsWith("/api/board/alpha")) return boardWithMovedCard("backlog");
      if (String(path).startsWith("/api/board/beta")) return board("beta", 2, "Beta card");
      return null;
    });

    await boardView.loadBoardBySlug("alpha", [], null, null, null, null, null, true);
    await flushPromises();
    expect(state.isBoardMoveLocked("alpha")).toBe(true);

    mutations.setSlug("beta");
    mutations.setProjectId(2);
    window.history.replaceState({}, "", "/beta");
    await boardView.loadBoardBySlug("beta", [], null, null, null, null, null, false);
    await flushPromises();
    expect(selectors.getBoard()?.project.slug).toBe("beta");
    expect(state.isBoardMoveLocked("alpha")).toBe(true);
    expect(state.isBoardMoveLocked("beta")).toBe(false);
    expect(unlock).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(state.BOARD_MOVE_RECOVERY_RETRY_MS);
    await boardView.loadBoardBySlug("alpha", [], null, null, null, null, null, true);
    await flushPromises();
    expect(selectors.getSlug()).toBe("beta");
    expect(selectors.getBoard()?.project.slug).toBe("beta");
    expect(state.isBoardMoveLocked("alpha")).toBe(true);
    expect(unlock).not.toHaveBeenCalled();
  });

  it("does not unlock a recovered project on return until delayed reconciliation completes", async () => {
    await seedLoadedBoard();
    const mutations = await import("../state/mutations.js");
    const state = await import("../features/board-drag-state.js");
    const boardView = await import("./board.js");
    const selectors = await import("../state/selectors.js");
    const unlock = await beginRecovery("alpha", true);

    apiFetchMock.mockImplementation(async (path: string) => {
      if (String(path).includes("/api/projects/1/members")) return [maintainer];
      if (String(path).includes("/api/projects/2/members")) return [betaMaintainer];
      if (String(path).startsWith("/api/board/alpha")) return boardWithMovedCard("done");
      if (String(path).startsWith("/api/board/beta")) return board("beta", 2, "Beta card");
      return null;
    });

    await boardView.loadBoardBySlug("alpha", [], null, null, null, null, null, true);
    await flushPromises();
    expect(state.isBoardMoveLocked("alpha")).toBe(true);

    mutations.setSlug("beta");
    mutations.setProjectId(2);
    window.history.replaceState({}, "", "/beta");
    await boardView.loadBoardBySlug("beta", [], null, null, null, null, null, false);
    await flushPromises();

    mutations.setSlug("alpha");
    mutations.setProjectId(1);
    window.history.replaceState({}, "", "/alpha");
    await boardView.loadBoardBySlug("alpha", [], null, null, null, null, null, true);
    await flushPromises();
    expect(selectors.getBoard()?.columns.done?.[0]?.title).toBe("Moved card");
    expect(state.isBoardMoveLocked("alpha")).toBe(true);
    expect(unlock).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(state.BOARD_MOVE_RECOVERY_RETRY_MS);
    await boardView.loadBoardBySlug("alpha", [], null, null, null, null, null, true);
    await flushPromises();
    expect(state.isBoardMoveLocked("alpha")).toBe(false);
    expect(unlock).toHaveBeenCalledTimes(1);
  });

  it("prevents stale recovery completions from unlocking a newer operation", async () => {
    await seedLoadedBoard();
    const state = await import("../features/board-drag-state.js");
    const boardView = await import("./board.js");
    const firstUnlock = await beginRecovery("alpha", true);

    apiFetchMock.mockImplementation(async (path: string) => {
      if (String(path).includes("/members")) return [maintainer];
      if (String(path).startsWith("/api/board/alpha")) return board("alpha", 1, "First recovery");
      return null;
    });
    const staleRevision = state.boardDragRevision();
    await boardView.loadBoardBySlug("alpha", [], null, null, null, null, null, true);
    await flushPromises();
    expect(state.isBoardMoveLocked("alpha")).toBe(true);

    await vi.advanceTimersByTimeAsync(state.BOARD_MOVE_RECOVERY_RETRY_MS);
    await boardView.loadBoardBySlug("alpha", [], null, null, null, null, null, true);
    await flushPromises();
    expect(state.isBoardMoveLocked("alpha")).toBe(false);
    expect(firstUnlock).toHaveBeenCalledTimes(1);

    const secondUnlock = vi.fn();
    const nextMove = state.beginBoardMove("alpha", secondUnlock);
    expect(nextMove).not.toBeNull();
    state.requireBoardMoveRecovery(nextMove!, true);
    state.completeBoardMoveRecovery("alpha", staleRevision, performance.now());
    expect(state.isBoardMoveLocked("alpha")).toBe(true);
    expect(secondUnlock).not.toHaveBeenCalled();
  });

  it("keeps uncertain reconciliation bounded when member hydration stalls", async () => {
    await seedLoadedBoard();
    const membersCache = await import("../members-cache.js");
    const state = await import("../features/board-drag-state.js");
    const boardView = await import("./board.js");
    const selectors = await import("../state/selectors.js");
    membersCache.invalidateMembersCache(1);
    const unlock = await beginRecovery("alpha", true);
    const hung = hangMembers();

    apiFetchMock.mockImplementation((path: string) => {
      if (String(path).includes("/members")) return hung.promise;
      if (String(path).startsWith("/api/board/alpha")) return Promise.resolve(board("alpha", 1, "Bounded card"));
      return Promise.resolve(null);
    });

    const firstRecovery = boardView.loadBoardBySlug("alpha", [], null, null, null, null, null, true);
    await flushPromises();
    await vi.advanceTimersByTimeAsync(state.BOARD_MOVE_TIMEOUT_MS);
    await firstRecovery;
    expect(state.isBoardMoveLocked("alpha")).toBe(true);
    expect(selectors.getBoard()?.columns.backlog?.[0]?.title).toBe("Bounded card");
    expect(unlock).not.toHaveBeenCalled();

    membersCache.invalidateMembersCache(1);
    const hungAgain = hangMembers();
    apiFetchMock.mockImplementation((path: string) => {
      if (String(path).includes("/members")) return hungAgain.promise;
      if (String(path).startsWith("/api/board/alpha")) return Promise.resolve(board("alpha", 1, "Reconciled bounded card"));
      return Promise.resolve(null);
    });
    await vi.advanceTimersByTimeAsync(state.BOARD_MOVE_RECOVERY_RETRY_MS);
    const secondRecovery = boardView.loadBoardBySlug("alpha", [], null, null, null, null, null, true);
    await flushPromises();
    await vi.advanceTimersByTimeAsync(state.BOARD_MOVE_TIMEOUT_MS);
    await secondRecovery;
    expect(state.isBoardMoveLocked("alpha")).toBe(false);
    expect(unlock).toHaveBeenCalledTimes(1);
    expect(selectors.getBoard()?.columns.backlog?.[0]?.title).toBe("Reconciled bounded card");

    hung.resolve([maintainer]);
    hungAgain.resolve([maintainer]);
    await flushPromises();
    expect(unhandled).toEqual([]);
  });

  it("documents best-effort unlock when the mutation settles after the reconciliation interval", async () => {
    await seedLoadedBoard();
    const state = await import("../features/board-drag-state.js");
    const boardView = await import("./board.js");
    const selectors = await import("../state/selectors.js");
    const unlock = await beginRecovery("alpha", true);

    let committed = false;
    apiFetchMock.mockImplementation(async (path: string) => {
      if (String(path).includes("/members")) return [maintainer];
      if (String(path).startsWith("/api/board/alpha")) {
        return committed ? boardWithMovedCard("done") : boardWithMovedCard("backlog");
      }
      return null;
    });

    await boardView.loadBoardBySlug("alpha", [], null, null, null, null, null, true);
    await flushPromises();
    expect(state.isBoardMoveLocked("alpha")).toBe(true);

    await vi.advanceTimersByTimeAsync(state.BOARD_MOVE_RECOVERY_RETRY_MS);
    await boardView.loadBoardBySlug("alpha", [], null, null, null, null, null, true);
    await flushPromises();
    // The delayed second read is not proof of settlement. If the original
    // mutation has not committed yet, recovery still unlocks against the
    // pre-mutation board.
    expect(selectors.getBoard()?.columns.backlog?.[0]?.title).toBe("Moved card");
    expect(state.isBoardMoveLocked("alpha")).toBe(false);
    expect(unlock).toHaveBeenCalledTimes(1);

    committed = true;
    expect(selectors.getBoard()?.columns.backlog?.[0]?.title).toBe("Moved card");
    expect(selectors.getBoard()?.columns.done ?? []).toEqual([]);

    await boardView.loadBoardBySlug("alpha", [], null, null, null, null, null, false);
    await flushPromises();
    expect(selectors.getBoard()?.columns.done?.[0]?.title).toBe("Moved card");
  });
});
