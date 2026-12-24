// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NO_PRIORITY_FILTER_VALUE } from "../types.js";

const { state, apiFetchMock, floorBySlug, defaultCardsPerLane, bootstrapLoadedBoardViewMock, sprintsRefresher } = vi.hoisted(() => ({
  state: { board: null as any, slug: null as string | null },
  apiFetchMock: vi.fn(),
  floorBySlug: { value: {} as Record<string, number> },
  defaultCardsPerLane: { value: 20 },
  bootstrapLoadedBoardViewMock: vi.fn(),
  sprintsRefresher: { value: null as null | ((slug: string) => Promise<void>) },
}));

vi.mock("../state/selectors.js", () => ({
  getBoard: () => state.board,
  getSlug: () => state.slug,
  getMobileTab: vi.fn(),
  getTagsFromUrl: () => new URL(window.location.href).searchParams.getAll("tag"),
  getSearch: () => new URL(window.location.href).searchParams.get("search") || "",
  getSprintIdFromUrl: () => new URL(window.location.href).searchParams.get("sprintId"),
  getAssigneeFromUrl: () => new URL(window.location.href).searchParams.get("assignee"),
  getSortFromUrl: () => new URL(window.location.href).searchParams.get("sort"),
  getPriorityFromUrl: () => new URL(window.location.href).searchParams.get("priority"),
  getEditingTodo: vi.fn(() => null),
  getProjectId: vi.fn(() => null),
  getTagColors: vi.fn(() => ({})),
  getUser: vi.fn(() => null),
  getBoardLaneMeta: vi.fn(() => ({})),
  getLaneDisplayCount: vi.fn(() => 0),
  getBoardMembers: vi.fn(() => []),
  getWallEnabled: vi.fn(() => false),
}));
vi.mock("../state/mutations.js", () => ({
  setProjectId: vi.fn(),
  setBoard: (board: any) => {
    state.board = board;
  },
  setSlug: (slug: string | null) => {
    state.slug = slug;
  },
  setSearch: vi.fn(),
  setOpenTodoSegment: vi.fn(),
  setMobileTab: vi.fn(),
  setTagColors: vi.fn(),
  setSettingsActiveTab: vi.fn(),
  setBoardMembers: vi.fn(),
  setLaneLoading: vi.fn(),
  appendLaneTodos: vi.fn(),
}));

vi.mock("../dom/elements.js", () => ({
  app: document.createElement("div"),
  settingsDialog: document.createElement("dialog"),
}));
vi.mock("../api.js", () => ({ apiFetch: apiFetchMock }));
vi.mock("../core/notifications.js", () => ({ ingestProjectsFromApp: vi.fn() }));
vi.mock("../members-cache.js", () => ({
  fetchProjectMembers: vi.fn(),
  invalidateMembersCache: vi.fn(),
}));
vi.mock("../router.js", () => ({ navigate: vi.fn() }));
vi.mock("../utils.js", () => ({
  escapeHTML: (s: string) => s,
  showToast: vi.fn(),
  renderAvatarContent: vi.fn(() => ""),
  processImageFile: vi.fn(),
  confirmDelete: vi.fn(),
  showConfirmDialog: vi.fn(),
  showPromptDialog: vi.fn(),
  isAnonymousBoard: vi.fn(() => false),
  isTemporaryBoard: vi.fn(() => false),
  sanitizeHexColor: vi.fn((color?: string | null) => color && /^#[0-9a-f]{6}$/i.test(color) ? color : null),
}));
vi.mock("../field-tooltips.js", () => ({
  FIELD_TOOLTIPS: {},
  fieldLabelHTML: vi.fn(() => ""),
  titleAttr: vi.fn(() => ""),
}));
vi.mock("../i18n/index.js", () => ({
  apiErrorMessage: vi.fn(() => ""),
  I18N_LOCALE_CHANGED: "i18n:locale-changed",
  t: (k: string) => k,
}));
vi.mock("../dialogs/todo.js", () => ({ openTodoDialog: vi.fn() }));
vi.mock("../dialogs/settings.js", () => ({ renderSettingsModal: vi.fn() }));
vi.mock("../features/drag-drop.js", () => ({
  initDnD: vi.fn(),
  columnsSpec: vi.fn(() => []),
  setDnDColumns: vi.fn(),
  dragInProgress: false,
  dragJustEnded: false,
}));
vi.mock("../features/context-menu-button.js", () => ({
  setContextMenuStatus: vi.fn(),
  setContextMenuRole: vi.fn(),
}));
vi.mock("../orchestration/board-refresh.js", () => ({
  registerBoardRefresher: vi.fn(),
  registerSprintsRefresher: vi.fn((refresher: (slug: string) => Promise<void>) => {
    sprintsRefresher.value = refresher;
  }),
  invalidateBoard: vi.fn(),
  getDefaultCardsPerLane: () => defaultCardsPerLane.value,
  getBoardLimitPerLaneFloor: vi.fn((forSlug: string) => floorBySlug.value[forSlug] ?? defaultCardsPerLane.value),
  resetBoardLimitPerLaneFloor: vi.fn(),
  consumeForcePreferenceLimit: () => false,
}));
vi.mock("../sprints.js", () => ({
  normalizeSprints: vi.fn((r: any) => r?.sprints ?? []),
  boardSprintsEnabled: vi.fn((board: any) => board?.project?.sprintsEnabled !== false),
}));
vi.mock("../events.js", () => ({ on: vi.fn(), off: vi.fn() }));
vi.mock("../realtime/guard.js", () => ({ recordLocalMutation: vi.fn() }));
vi.mock("./board-rendering.js", () => ({
  buildPriorityTierMap: vi.fn(() => ({})),
  buildBoardColumnsHtml: vi.fn(() => ""),
  buildChipsHTML: vi.fn(() => ""),
  buildFiltersHtml: vi.fn(() => ""),
  buildNoResultsHtml: vi.fn(() => ""),
  buildSprintFilterSectionHtml: vi.fn(() => ""),
  buildTopbarHtml: vi.fn(() => ""),
  getCombinedChipData: vi.fn(() => []),
  getBoardColumns: vi.fn(() => []),
  isBoardFilterActive: vi.fn(() => false),
  visibleBoardLaneCount: vi.fn(() => 0),
  renderVoiceCommandTriggerHtml: vi.fn(() => ""),
  renderTodoCard: vi.fn(() => ""),
}));
vi.mock("./board-selection.js", () => ({
  clearTodoMultiSelection: vi.fn(),
  ensureBulkEditUi: vi.fn(),
  getSelectedTodoIds: vi.fn(() => new Set()),
  toggleTodoSelection: vi.fn(),
}));
vi.mock("./board-load-bootstrap.js", () => ({ bootstrapLoadedBoardView: bootstrapLoadedBoardViewMock }));
vi.mock("./board-filters.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./board-filters.js")>();
  return {
    ...actual,
    clearSprintChipData: vi.fn(),
    clearSprintChipDataIfSlugChanged: vi.fn(),
    computeBoardChipsRender: vi.fn(() => ({ chipsHTML: "", chipsUnchanged: true })),
    ensureSprintSubscription: vi.fn(),
    getSprintChipDataForSlug: vi.fn(() => null),
    hasSprintChipDataForSlug: vi.fn(() => false),
    setSprintChipDataForSlug: vi.fn(),
    updateChipsOnly: vi.fn(),
    updateOmniTagPills: vi.fn(),
    notifySprintStateChanged: vi.fn(),
  };
});
vi.mock("./board-realtime.js", () => ({
  attachBoardInteractionListeners: vi.fn(),
  clearPendingRealtimeRefresh: vi.fn(),
  connectBoardEvents: vi.fn(),
  debugLog: vi.fn(),
  disconnectBoardEvents: vi.fn(),
  markBoardLoadSucceeded: vi.fn(),
  refetchBoardFromRealtime: vi.fn(),
  runWhileTodoDialogOpening: vi.fn(async (task: () => Promise<void>) => task()),
  setInitialBoardLoadInFlight: vi.fn(),
}));
vi.mock("./board-command-capabilities.js", () => ({ canShowVoiceCommands: vi.fn(() => false) }));
vi.mock("../core/voiceflow-preferences.js", () => ({ getVoiceFlowEnabledPreference: vi.fn(() => false) }));

function addLane(count: number): void {
  const list = document.createElement("div");
  list.className = "col__list";
  for (let i = 0; i < count; i++) {
    const card = document.createElement("div");
    card.setAttribute("data-todo-local-id", String(i + 1));
    list.appendChild(card);
  }
  document.body.appendChild(list);
}

function limitPerLaneFromFetchUrl(url: string): number {
  const qs = url.includes("?") ? url.slice(url.indexOf("?") + 1) : "";
  return Number(new URLSearchParams(qs).get("limitPerLane"));
}

describe("getRequestedBoardLimitPerLane", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
    state.board = null;
    state.slug = null;
    floorBySlug.value = {};
    defaultCardsPerLane.value = 20;
    apiFetchMock.mockReset();
    bootstrapLoadedBoardViewMock.mockReset();
    bootstrapLoadedBoardViewMock.mockResolvedValue(false);
    sprintsRefresher.value = null;
  });

  afterEach(() => {
    vi.resetModules();
  });

  it("discards an in-flight refresh after a drag starts and queues a fresh read", async () => {
    const board = await import("./board.js");
    const dragState = await import("../features/board-drag-state.js");
    const realtime = await import("./board-realtime.js");
    state.slug = "alpha";
    window.history.replaceState({}, "", "/alpha");
    let resolveRead!: (value: unknown) => void;
    apiFetchMock.mockReturnValueOnce(new Promise((resolve) => { resolveRead = resolve; }));
    const pending = board.loadBoardBySlug("alpha", [], null, null, null, null, null, true);
    dragState.recordDragStart();
    resolveRead({ project: { id: 1, slug: "alpha" }, tags: [], columns: {} });
    await pending;
    expect(bootstrapLoadedBoardViewMock).not.toHaveBeenCalled();
    expect(realtime.refetchBoardFromRealtime).toHaveBeenCalledWith("alpha", true);
  });

  it("discards a refresh if a move begins and settles while its read is in flight", async () => {
    const board = await import("./board.js");
    const dragState = await import("../features/board-drag-state.js");
    const realtime = await import("./board-realtime.js");
    state.slug = "alpha";
    window.history.replaceState({}, "", "/alpha");
    let resolveRead!: (value: unknown) => void;
    apiFetchMock.mockReturnValueOnce(new Promise((resolve) => { resolveRead = resolve; }));
    const pending = board.loadBoardBySlug("alpha", [], null, null, null, null, null, true);
    const move = dragState.beginBoardMove("alpha", vi.fn())!;
    dragState.finishBoardMove(move);
    resolveRead({ project: { id: 1, slug: "alpha" }, tags: [], columns: {} });
    await pending;
    expect(bootstrapLoadedBoardViewMock).not.toHaveBeenCalled();
    expect(realtime.refetchBoardFromRealtime).toHaveBeenCalledWith("alpha", true);
  });

  it("drops an already-started stale search response after a later tag selection load", async () => {
    const board = await import("./board.js");
    let resolveSearch!: (value: unknown) => void;
    let resolveTag!: (value: unknown) => void;
    apiFetchMock
      .mockReturnValueOnce(new Promise((resolve) => { resolveSearch = resolve; }))
      .mockReturnValueOnce(new Promise((resolve) => { resolveTag = resolve; }));

    window.history.replaceState({}, "", "/alpha?search=andr");
    const searchLoad = board.loadBoardBySlug("alpha", [], "andr");
    window.history.replaceState({}, "", "/alpha?tag=android");
    const tagLoad = board.loadBoardBySlug("alpha", ["android"], null);

    const currentBoard = { project: { id: 1, slug: "alpha" }, tags: [{ name: "android", count: 1 }], columns: {} };
    resolveTag(currentBoard);
    await tagLoad;
    expect(bootstrapLoadedBoardViewMock).toHaveBeenCalledTimes(1);
    expect(bootstrapLoadedBoardViewMock.mock.calls[0][0].board).toBe(currentBoard);

    resolveSearch({ project: { id: 1, slug: "alpha" }, tags: [], columns: {} });
    await searchLoad;
    expect(bootstrapLoadedBoardViewMock).toHaveBeenCalledTimes(1);
    expect(window.location.search).toBe("?tag=android");
  });

  it("keeps the newest sprint vocabulary when refreshes resolve out of order or after a project switch", async () => {
    await import("./board.js");
    const boardFilters = await import("./board-filters.js");
    state.slug = "alpha";
    state.board = { project: { id: 1, slug: "alpha", sprintsEnabled: true }, tags: [], columns: {} };
    const refresher = sprintsRefresher.value;
    if (!refresher) throw new Error("sprints refresher was not registered");
    const resolvers: Array<(value: unknown) => void> = [];
    apiFetchMock.mockImplementation(() => new Promise((resolve) => resolvers.push(resolve)));

    const first = refresher("alpha");
    const second = refresher("alpha");
    const latest = { sprints: [{ id: 22, number: 2, name: "Latest" }] };
    resolvers[1](latest);
    await second;
    expect(boardFilters.setSprintChipDataForSlug).toHaveBeenCalledTimes(1);
    expect(boardFilters.setSprintChipDataForSlug).toHaveBeenLastCalledWith("alpha", latest);

    resolvers[0]({ sprints: [{ id: 11, number: 1, name: "Stale" }] });
    await first;
    expect(boardFilters.setSprintChipDataForSlug).toHaveBeenCalledTimes(1);

    const switched = refresher("alpha");
    state.slug = "beta";
    resolvers[2]({ sprints: [{ id: 33, number: 3, name: "Wrong project" }] });
    await switched;
    expect(boardFilters.setSprintChipDataForSlug).toHaveBeenCalledTimes(1);
  });

  it("drops a response when the ordered tag list was shortened while it was in flight", async () => {
    const board = await import("./board.js");
    let resolveLoad!: (value: unknown) => void;
    apiFetchMock.mockReturnValueOnce(new Promise((resolve) => { resolveLoad = resolve; }));

    window.history.replaceState({}, "", "/alpha?tag=bug&tag=feature&tag=frontend");
    const load = board.loadBoardBySlug("alpha", ["bug", "feature", "frontend"], null);
    window.history.replaceState({}, "", "/alpha?tag=bug&tag=frontend");

    resolveLoad({ project: { id: 1, slug: "alpha" }, tags: [], columns: {} });
    await load;

    expect(bootstrapLoadedBoardViewMock).not.toHaveBeenCalled();
    expect(new URL(window.location.href).searchParams.getAll("tag")).toEqual(["bug", "frontend"]);
    expect(new URL(apiFetchMock.mock.calls[0][0], window.location.origin).searchParams.getAll("tag"))
      .toEqual(["bug", "feature", "frontend"]);
  });

  it("preserves on-screen lane size across an unfiltered same-board refresh", async () => {
    const board = await import("./board.js");
    state.slug = "alpha";
    state.board = { project: { slug: "alpha" }, tags: [], columns: {} };
    addLane(45);

    expect(board.getRequestedBoardLimitPerLane()).toBe(45);
  });

  it("preserves on-screen lane size across a filtered same-board refresh", async () => {
    const board = await import("./board.js");
    // Filter state (tag/search/sprint) doesn't factor into this calculation at all --
    // it only cares whether the DOM-derived lane sizes belong to the currently loaded board.
    state.slug = "alpha";
    state.board = { project: { slug: "alpha" }, tags: [], columns: {} };
    addLane(60);

    expect(board.getRequestedBoardLimitPerLane()).toBe(60);
  });

  it("uses the user preference baseline when navigating to a different board", async () => {
    defaultCardsPerLane.value = 50;
    const board = await import("./board.js");
    state.board = { project: { slug: "alpha" }, tags: [], columns: {} };
    state.slug = "beta";
    addLane(45);

    expect(board.getRequestedBoardLimitPerLane()).toBe(50);
  });

  it("defaults to the user preference on initial load with no existing board or DOM", async () => {
    defaultCardsPerLane.value = 50;
    const board = await import("./board.js");
    state.board = null;
    state.slug = "alpha";

    expect(board.getRequestedBoardLimitPerLane()).toBe(50);
  });

  it("ignores DOM size when forSlug does not match the currently loaded board", async () => {
    const board = await import("./board.js");
    // Stale invalidate for "alpha" while the UI has already moved to "beta".
    state.slug = "beta";
    state.board = { project: { slug: "beta" }, tags: [], columns: {} };
    addLane(45);

    expect(board.getRequestedBoardLimitPerLane("alpha")).toBe(20);
    expect(board.getRequestedBoardLimitPerLane("beta")).toBe(45);
  });
});

describe("pending board search integration", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    document.body.innerHTML = `
      <div id="tagChips"></div>
      <div class="search-input-wrapper"><input id="searchInput" type="text" /></div>
      <div class="filters filters--omni">
        <div class="omni-bar">
          <div id="omniPinnedTags"></div>
          <div id="omniCandidateRegion">
            <button id="omniCandidatePrev" type="button"></button>
            <div id="omniCandidateViewport"></div>
            <button id="omniCandidateNext" type="button"></button>
          </div>
          <div id="omniMobileTagPills"></div>
        </div>
      </div>
    `;
    localStorage.setItem("scrumboy.boardFilterLayout", "omni");
    floorBySlug.value = {};
    defaultCardsPerLane.value = 20;
    state.slug = "alpha";
    state.board = {
      project: { id: 1, slug: "alpha", name: "Alpha" },
      tags: [{ name: "android", count: 1 }],
      columns: {},
    };
    apiFetchMock.mockReset().mockResolvedValue(state.board);
    bootstrapLoadedBoardViewMock.mockReset().mockResolvedValue(false);
  });

  afterEach(async () => {
    const boardFilters = await import("./board-filters.js");
    boardFilters.cancelPendingSearchReload();
    vi.clearAllTimers();
    vi.useRealTimers();
    localStorage.clear();
    vi.restoreAllMocks();
    vi.resetModules();
  });

  it("keeps the real board-load debounce alive when the applied Omni tag is cleared", async () => {
    window.history.replaceState({}, "", "/alpha?tag=android");
    const [board, boardFilters] = await Promise.all([
      import("./board.js"),
      import("./board-filters.js"),
    ]);
    boardFilters.bindBoardFilterUi({ reloadBoard: board.loadBoardBySlug, showError: vi.fn() });

    const input = document.getElementById("searchInput") as HTMLInputElement;
    input.value = "crash";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    (document.querySelector("[data-omni-clear-tag]") as HTMLButtonElement).click();

    expect(input.value).toBe("crash");
    expect(new URL(window.location.href).searchParams.get("tag")).toBeNull();
    expect(new URL(window.location.href).searchParams.get("search")).toBeNull();
    expect(apiFetchMock).toHaveBeenCalledTimes(1);
    expect(apiFetchMock).toHaveBeenLastCalledWith("/api/board/alpha?limitPerLane=20");

    await vi.advanceTimersByTimeAsync(300);

    const params = new URL(window.location.href).searchParams;
    expect(params.get("tag")).toBeNull();
    expect(params.get("search")).toBe("crash");
    expect(input.value).toBe("crash");
    expect(apiFetchMock).toHaveBeenCalledTimes(2);
    expect(apiFetchMock).toHaveBeenLastCalledWith("/api/board/alpha?limitPerLane=20&search=crash");
  });

  it("keeps the real board-load debounce alive when a sprint filter is selected", async () => {
    window.history.replaceState({}, "", "/alpha");
    document.getElementById("tagChips")!.innerHTML = '<button type="button" data-sprint-id="3">Sprint 3</button>';
    const [board, boardFilters] = await Promise.all([
      import("./board.js"),
      import("./board-filters.js"),
    ]);
    boardFilters.bindBoardFilterUi({ reloadBoard: board.loadBoardBySlug, showError: vi.fn() });

    const input = document.getElementById("searchInput") as HTMLInputElement;
    input.value = "crash";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    (document.querySelector("[data-sprint-id=\"3\"]") as HTMLButtonElement).click();

    expect(new URL(window.location.href).searchParams.get("sprintId")).toBe("3");
    expect(new URL(window.location.href).searchParams.get("search")).toBeNull();
    expect(apiFetchMock).toHaveBeenCalledTimes(1);
    expect(apiFetchMock).toHaveBeenLastCalledWith("/api/board/alpha?limitPerLane=20&sprintId=3");

    await vi.advanceTimersByTimeAsync(300);

    const params = new URL(window.location.href).searchParams;
    expect(params.get("sprintId")).toBe("3");
    expect(params.get("search")).toBe("crash");
    expect(apiFetchMock).toHaveBeenCalledTimes(2);
    expect(apiFetchMock).toHaveBeenLastCalledWith("/api/board/alpha?limitPerLane=20&search=crash&sprintId=3");
  });
});

describe("lane continuation tag serialization", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
    state.slug = "alpha";
    state.board = { project: { id: 1, slug: "alpha" }, tags: [], columns: {} };
    apiFetchMock.mockReset().mockResolvedValue({ items: [], nextCursor: null, hasMore: false });
    window.history.replaceState({}, "", "/alpha?tag=bug&tag=feature&tag=frontend&search=needle");
  });

  afterEach(() => {
    state.slug = null;
    window.history.replaceState({}, "", "/");
    vi.restoreAllMocks();
    vi.resetModules();
  });

  it("sends every ordered tag on load more", async () => {
    const selectors = await import("../state/selectors.js");
    vi.mocked(selectors.getBoardLaneMeta).mockReturnValue({
      backlog: { hasMore: true, nextCursor: "next-page", loading: false },
    } as any);
    const board = await import("./board.js");

    await board.handleLoadMore("backlog");

    const request = new URL(apiFetchMock.mock.calls[0][0], window.location.origin);
    expect(request.searchParams.getAll("tag")).toEqual(["bug", "feature", "frontend"]);
    expect(request.searchParams.get("afterCursor")).toBe("next-page");
    expect(request.searchParams.get("search")).toBe("needle");
  });
});

describe("loadBoardBySlug limitPerLane query", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
    state.board = null;
    state.slug = null;
    floorBySlug.value = {};
    defaultCardsPerLane.value = 20;
    apiFetchMock.mockReset();
    // Resolve with a minimal board; pathname mismatch below aborts before bootstrap.
    apiFetchMock.mockResolvedValue({ project: { id: 1, slug: "unused" }, tags: [], columns: {} });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.resetModules();
  });

  it("requests the DOM-derived limit on a same-board refresh", async () => {
    const board = await import("./board.js");
    state.slug = "alpha";
    state.board = { project: { slug: "alpha" }, tags: [], columns: {} };
    addLane(45);
    window.history.replaceState({}, "", "/other");

    await board.loadBoardBySlug("alpha", [], null, null);

    expect(apiFetchMock).toHaveBeenCalledTimes(1);
    expect(limitPerLaneFromFetchUrl(apiFetchMock.mock.calls[0][0])).toBe(45);
  });

  it("requests max(DOM, floor) when the filtered-drag floor is elevated", async () => {
    const board = await import("./board.js");
    state.slug = "alpha";
    state.board = { project: { slug: "alpha" }, tags: [], columns: {} };
    addLane(45);
    floorBySlug.value = { alpha: 60 };
    window.history.replaceState({}, "", "/other");

    await board.loadBoardBySlug("alpha", [], null, null);

    expect(limitPerLaneFromFetchUrl(apiFetchMock.mock.calls[0][0])).toBe(60);
  });

  it("requests the user preference when navigating to a different board even if a prior floor is elevated", async () => {
    defaultCardsPerLane.value = 50;
    const board = await import("./board.js");
    state.board = { project: { slug: "alpha" }, tags: [], columns: {} };
    state.slug = "beta";
    addLane(45);
    floorBySlug.value = { alpha: 60 };
    window.history.replaceState({}, "", "/other");

    await board.loadBoardBySlug("beta", [], null, null);

    expect(limitPerLaneFromFetchUrl(apiFetchMock.mock.calls[0][0])).toBe(50);
  });

  it("keeps a selected priority tier that still exists", async () => {
    const board = await import("./board.js");
    apiFetchMock.mockResolvedValue({
      project: { id: 1, slug: "alpha" },
      priorityOrder: [{ key: "high", name: "High", color: "#ff0000", position: 0 }],
      tags: [],
      columns: {},
    });
    window.history.replaceState({}, "", "/alpha?priority=high");
    const replaceState = vi.spyOn(window.history, "replaceState");

    await board.loadBoardBySlug("alpha", [], null, null, null, null, "high");

    expect(apiFetchMock).toHaveBeenCalledTimes(1);
    expect(new URL(apiFetchMock.mock.calls[0][0], window.location.origin).searchParams.get("priority")).toBe("high");
    expect(new URL(window.location.href).searchParams.get("priority")).toBe("high");
    expect(replaceState).not.toHaveBeenCalled();
  });

  it("keeps the no-priority sentinel without reloading", async () => {
    const board = await import("./board.js");
    apiFetchMock.mockResolvedValue({
      project: { id: 1, slug: "alpha" },
      priorityOrder: [],
      tags: [],
      columns: {},
    });
    window.history.replaceState({}, "", `/alpha?priority=${encodeURIComponent(NO_PRIORITY_FILTER_VALUE)}`);
    const replaceState = vi.spyOn(window.history, "replaceState");

    await board.loadBoardBySlug("alpha", [], null, null, null, null, NO_PRIORITY_FILTER_VALUE);

    expect(apiFetchMock).toHaveBeenCalledTimes(1);
    expect(new URL(apiFetchMock.mock.calls[0][0], window.location.origin).searchParams.get("priority")).toBe(NO_PRIORITY_FILTER_VALUE);
    expect(new URL(window.location.href).searchParams.get("priority")).toBe(NO_PRIORITY_FILTER_VALUE);
    expect(replaceState).not.toHaveBeenCalled();
  });

  it("clears a nonexistent priority tier, preserves other query state, and reloads once", async () => {
    const board = await import("./board.js");
    apiFetchMock.mockResolvedValue({
      project: { id: 1, slug: "alpha" },
      priorityOrder: [{ key: "high", name: "High", color: "#ff0000", position: 0 }],
      tags: [],
      columns: {},
    });
    window.history.replaceState({}, "", "/alpha/t/9?tag=bug&search=needle&sprintId=7&assignee=me&sort=newest&columnKey=doing&priority=deleted#card");
    const replaceState = vi.spyOn(window.history, "replaceState");

    await board.loadBoardBySlug("alpha", ["bug"], "needle", "7", "me", "newest", "deleted");

    expect(apiFetchMock).toHaveBeenCalledTimes(2);
    const firstParams = new URL(apiFetchMock.mock.calls[0][0], window.location.origin).searchParams;
    const secondParams = new URL(apiFetchMock.mock.calls[1][0], window.location.origin).searchParams;
    expect(firstParams.get("priority")).toBe("deleted");
    expect(secondParams.get("priority")).toBeNull();
    expect(replaceState).toHaveBeenCalledTimes(1);
    expect(window.location.pathname).toBe("/alpha/t/9");
    expect(window.location.hash).toBe("#card");
    expect(Object.fromEntries(new URL(window.location.href).searchParams)).toEqual({
      tag: "bug",
      search: "needle",
      sprintId: "7",
      assignee: "me",
      sort: "newest",
      columnKey: "doing",
    });
  });

  it("keeps a real tier whose key is the old none sentinel", async () => {
    const board = await import("./board.js");
    apiFetchMock.mockResolvedValue({
      project: { id: 1, slug: "alpha" },
      priorityOrder: [{ key: "none", name: "None", color: "#0000ff", position: 0 }],
      tags: [],
      columns: {},
    });
    window.history.replaceState({}, "", "/alpha?priority=none");

    await board.loadBoardBySlug("alpha", [], null, null, null, null, "none");

    expect(apiFetchMock).toHaveBeenCalledTimes(1);
    expect(new URL(window.location.href).searchParams.get("priority")).toBe("none");
  });
});
