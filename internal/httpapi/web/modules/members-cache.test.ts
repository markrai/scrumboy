import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const apiFetchMock = vi.hoisted(() => vi.fn());

vi.mock("./api.js", () => ({
  apiFetch: apiFetchMock,
}));

describe("members-cache", () => {
  beforeEach(() => {
    vi.resetModules();
    apiFetchMock.mockReset();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("deduplicates in-flight member requests for the same project", async () => {
    let resolveMembers!: (value: unknown) => void;
    apiFetchMock.mockReturnValue(new Promise((resolve) => {
      resolveMembers = resolve;
    }));
    const cache = await import("./members-cache.js");
    const first = cache.fetchProjectMembers(1);
    const second = cache.fetchProjectMembers(1);
    expect(first).toBe(second);
    expect(apiFetchMock).toHaveBeenCalledTimes(1);
    resolveMembers([{ userId: 1, role: "maintainer" }]);
    await expect(first).resolves.toEqual([{ userId: 1, role: "maintainer" }]);
  });

  it("evicts only the exact timed-out members request", async () => {
    const pending: Array<(value: unknown) => void> = [];
    apiFetchMock.mockImplementation(() => new Promise((resolve) => {
      pending.push(resolve);
    }));
    const cache = await import("./members-cache.js");
    const timedOut = cache.fetchProjectMembers(1);
    cache.evictProjectMembersRequest(1, timedOut);
    const newer = cache.fetchProjectMembers(1);
    expect(newer).not.toBe(timedOut);
    expect(apiFetchMock).toHaveBeenCalledTimes(2);

    cache.evictProjectMembersRequest(1, timedOut);
    expect(cache.fetchProjectMembers(1)).toBe(newer);
    expect(apiFetchMock).toHaveBeenCalledTimes(2);

    pending[1]([{ userId: 2, role: "viewer" }]);
    await expect(newer).resolves.toEqual([{ userId: 2, role: "viewer" }]);
  });

  it("does not treat invalidation as a substitute for identity-safe eviction", async () => {
    apiFetchMock.mockResolvedValue([]);
    const cache = await import("./members-cache.js");
    const first = cache.fetchProjectMembers(7);
    cache.invalidateMembersCache(7);
    const second = cache.fetchProjectMembers(7);
    expect(second).not.toBe(first);
    cache.evictProjectMembersRequest(7, first);
    expect(cache.fetchProjectMembers(7)).toBe(second);
  });
});
