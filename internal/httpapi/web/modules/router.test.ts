// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WebPushStatus } from './types.js';

const {
  apiFetchMock,
  renderAuthMock,
  renderResetPasswordMock,
  renderProjectsMock,
  renderDashboardMock,
  renderBoardMock,
  renderArchiveMock,
  renderNotFoundMock,
  stopBoardEventsMock,
  stopArchiveEventsMock,
  resolvePublicBoardMock,
  applyPublicBoardRouteMock,
  isPublicBoardSessionForMock,
  stopPublicBoardMock,
  startGlobalRealtimeMock,
  stopGlobalRealtimeMock,
  initForegroundLifecycleMock,
  hydrateNotificationsForUserMock,
  initNotificationBadgeMock,
  unsubscribeFromPushMock,
  maybeAutoSubscribePushAfterLoginMock,
  loadUserThemeMock,
  applyWallpaperForAuthContextMock,
  loadUserWallpaperMock,
  hydrateVoiceFlowEnabledFromServerMock,
  hydrateVoiceFlowContinueConversationFromServerMock,
  hydrateVoiceFlowHandsFreeConfirmationFromServerMock,
  hydrateVoiceFlowModeFromServerMock,
} = vi.hoisted(() => ({
  apiFetchMock: vi.fn(),
  renderAuthMock: vi.fn(),
  renderResetPasswordMock: vi.fn(),
  renderProjectsMock: vi.fn(),
  renderDashboardMock: vi.fn(),
  renderBoardMock: vi.fn(),
  renderArchiveMock: vi.fn(),
  renderNotFoundMock: vi.fn(),
  stopBoardEventsMock: vi.fn(),
  stopArchiveEventsMock: vi.fn(),
  resolvePublicBoardMock: vi.fn(async () => 'not-public'),
  applyPublicBoardRouteMock: vi.fn(async () => undefined),
  isPublicBoardSessionForMock: vi.fn(() => false),
  stopPublicBoardMock: vi.fn(),
  startGlobalRealtimeMock: vi.fn(),
  stopGlobalRealtimeMock: vi.fn(),
  initForegroundLifecycleMock: vi.fn(),
  hydrateNotificationsForUserMock: vi.fn(),
  initNotificationBadgeMock: vi.fn(),
  unsubscribeFromPushMock: vi.fn().mockResolvedValue(undefined),
  maybeAutoSubscribePushAfterLoginMock: vi.fn(),
  loadUserThemeMock: vi.fn().mockResolvedValue(undefined),
  applyWallpaperForAuthContextMock: vi.fn(),
  loadUserWallpaperMock: vi.fn().mockResolvedValue(undefined),
  hydrateVoiceFlowEnabledFromServerMock: vi.fn(),
  hydrateVoiceFlowContinueConversationFromServerMock: vi.fn(),
  hydrateVoiceFlowHandsFreeConfirmationFromServerMock: vi.fn(),
  hydrateVoiceFlowModeFromServerMock: vi.fn(),
}));

vi.mock('./api.js', () => ({
  apiFetch: apiFetchMock,
}));

vi.mock('./views/index.js', () => ({
  renderAuth: renderAuthMock,
  renderResetPassword: renderResetPasswordMock,
  renderProjects: renderProjectsMock,
  renderDashboard: renderDashboardMock,
  renderBoard: renderBoardMock,
  renderArchive: renderArchiveMock,
  renderNotFound: renderNotFoundMock,
  stopBoardEvents: stopBoardEventsMock,
  stopArchiveEvents: stopArchiveEventsMock,
  resolvePublicBoard: resolvePublicBoardMock,
  applyPublicBoardRoute: applyPublicBoardRouteMock,
  isPublicBoardSessionFor: isPublicBoardSessionForMock,
  stopPublicBoard: stopPublicBoardMock,
}));

vi.mock('./core/realtime.js', () => ({
  startGlobalRealtime: startGlobalRealtimeMock,
  stopGlobalRealtime: stopGlobalRealtimeMock,
  initForegroundLifecycle: initForegroundLifecycleMock,
}));

vi.mock('./core/notifications.js', () => ({
  hydrateNotificationsForUser: hydrateNotificationsForUserMock,
  initNotificationBadge: initNotificationBadgeMock,
}));

vi.mock('./core/push.js', () => ({
  unsubscribeFromPush: unsubscribeFromPushMock,
  maybeAutoSubscribePushAfterLogin: maybeAutoSubscribePushAfterLoginMock,
}));

vi.mock('./theme.js', () => ({
  loadUserTheme: loadUserThemeMock,
}));

vi.mock('./wallpaper.js', () => ({
  applyWallpaperForAuthContext: applyWallpaperForAuthContextMock,
  loadUserWallpaper: loadUserWallpaperMock,
}));

vi.mock('./core/voiceflow-preferences.js', () => ({
  hydrateVoiceFlowEnabledFromServer: hydrateVoiceFlowEnabledFromServerMock,
  hydrateVoiceFlowContinueConversationFromServer: hydrateVoiceFlowContinueConversationFromServerMock,
  hydrateVoiceFlowHandsFreeConfirmationFromServer: hydrateVoiceFlowHandsFreeConfirmationFromServerMock,
  hydrateVoiceFlowModeFromServer: hydrateVoiceFlowModeFromServerMock,
  VOICE_FLOW_ENABLED_PREFERENCE_KEY: 'voiceflowEnabled',
  VOICE_FLOW_CONTINUE_CONVERSATION_PREFERENCE_KEY: 'voiceflowContinueConversation',
  VOICE_FLOW_HANDS_FREE_CONFIRMATION_PREFERENCE_KEY: 'voiceflowHandsFreeConfirmation',
  VOICE_FLOW_MODE_PREFERENCE_KEY: 'voiceflowMode',
}));

function userStatus() {
  return {
    id: 7,
    email: 'ada@example.com',
    name: 'Ada',
    isBootstrap: false,
    systemRole: 'user',
    twoFactorEnabled: false,
  };
}

async function loadRouterModule() {
  return import('./router.js');
}

function legacyPreferenceBatchError(): Error {
  return Object.assign(new Error('missing key parameter'), {
    status: 400,
    data: { error: { code: 'BAD_REQUEST', message: 'missing key parameter' } },
  });
}

describe('router repeated board tags', () => {
  afterEach(() => {
    window.history.replaceState({}, '', '/');
    vi.resetModules();
  });

  it('restores every ordered pin from a deep link or popstate URL', async () => {
    window.history.replaceState({}, '', '/alpha?tag=feature&tag=ux&tag=bug');
    const mod = await loadRouterModule();

    expect(mod.parseRoute()).toMatchObject({
      name: 'boardBySlug',
      slug: 'alpha',
      tags: ['feature', 'ux', 'bug'],
    });

    window.history.replaceState({}, '', '/alpha?tag=bug&tag=feature');
    expect(mod.parseRoute().tags).toEqual(['bug', 'feature']);
  });
});

describe('router push autosubscribe gate', () => {
  beforeEach(() => {
    vi.resetModules();
    window.history.replaceState({}, '', '/');
    localStorage.clear();
    apiFetchMock.mockReset();
    renderAuthMock.mockReset();
    renderResetPasswordMock.mockReset();
    renderProjectsMock.mockReset();
    renderDashboardMock.mockReset();
    renderBoardMock.mockReset();
    renderArchiveMock.mockReset();
    renderNotFoundMock.mockReset();
    stopBoardEventsMock.mockReset();
    stopArchiveEventsMock.mockReset();
    startGlobalRealtimeMock.mockReset();
    stopGlobalRealtimeMock.mockReset();
    initForegroundLifecycleMock.mockReset();
    hydrateNotificationsForUserMock.mockReset();
    initNotificationBadgeMock.mockReset();
    unsubscribeFromPushMock.mockReset();
    unsubscribeFromPushMock.mockResolvedValue(undefined);
    maybeAutoSubscribePushAfterLoginMock.mockClear();
    loadUserThemeMock.mockClear();
    applyWallpaperForAuthContextMock.mockClear();
    loadUserWallpaperMock.mockClear();
    hydrateVoiceFlowEnabledFromServerMock.mockClear();
    hydrateVoiceFlowContinueConversationFromServerMock.mockClear();
    hydrateVoiceFlowHandsFreeConfirmationFromServerMock.mockClear();
    hydrateVoiceFlowModeFromServerMock.mockClear();
  });

  afterEach(() => {
    window.history.replaceState({}, '', '/');
    localStorage.clear();
    vi.restoreAllMocks();
  });

  function installAuthStatus(pushConfigured: boolean, push?: WebPushStatus): void {
    apiFetchMock.mockImplementation(async (url: string) => {
      if (url === '/api/auth/status') {
        return {
          user: userStatus(),
          bootstrapAvailable: false,
          mode: 'full',
          pushConfigured,
          push,
          selfServicePasswordResetEnabled: false,
          oidcEnabled: false,
          localAuthEnabled: true,
          wallEnabled: false,
          markdownNotesEnabled: false,
          mermaidNotesEnabled: false,
        };
      }
      if (url === '/api/me') {
        return userStatus();
      }
      if (url.startsWith('/api/user/preferences?key=')) {
        return {};
      }
      if (url.startsWith('/api/user/preferences?keys=')) throw legacyPreferenceBatchError();
      throw new Error(`unexpected apiFetch url: ${url}`);
    });
  }

  function installSignedOutAuthStatus(selfServicePasswordResetEnabled?: boolean): void {
    apiFetchMock.mockImplementation(async (url: string) => {
      if (url === '/api/auth/status') {
        const status: Record<string, unknown> = {
          user: null,
          bootstrapAvailable: false,
          mode: 'full',
          pushConfigured: false,
          oidcEnabled: false,
          localAuthEnabled: true,
          wallEnabled: false,
          markdownNotesEnabled: false,
          mermaidNotesEnabled: false,
        };
        if (selfServicePasswordResetEnabled !== undefined) {
          status.selfServicePasswordResetEnabled = selfServicePasswordResetEnabled;
        }
        return status;
      }
      throw new Error(`unexpected apiFetch url: ${url}`);
    });
  }

  it('skips auto-subscribe when auth status says push is not configured', async () => {
    installAuthStatus(false);
    const mod = await loadRouterModule();

    await mod.router();

    expect(maybeAutoSubscribePushAfterLoginMock).not.toHaveBeenCalled();
    expect(renderProjectsMock).toHaveBeenCalledTimes(1);
  });

  it('auto-subscribes after login when auth status says push is configured', async () => {
    installAuthStatus(true);
    const mod = await loadRouterModule();

    await mod.router();

    expect(maybeAutoSubscribePushAfterLoginMock).toHaveBeenCalledTimes(1);
    expect(maybeAutoSubscribePushAfterLoginMock).toHaveBeenCalledWith(7);
    expect(renderProjectsMock).toHaveBeenCalledTimes(1);
  });

  it('re-enters the normal auth, router, and realtime path after native OIDC success', async () => {
    installAuthStatus(false);
    const mod = await loadRouterModule();

    await mod.handleNativeOIDCResult({ returnTo: '/dashboard?view=mine' });

    expect(window.location.pathname + window.location.search).toBe('/dashboard?view=mine');
    expect(apiFetchMock).toHaveBeenCalledWith('/api/auth/status');
    expect(startGlobalRealtimeMock).toHaveBeenCalledOnce();
    expect(renderDashboardMock).toHaveBeenCalledOnce();
  });

  it('sanitizes native OIDC errors before returning to the signed-out auth UI', async () => {
    installSignedOutAuthStatus();
    const mod = await loadRouterModule();

    await mod.handleNativeOIDCResult({ error: 'attacker_text', code: 'must-not-cross' });

    expect(window.location.search).toBe('?oidc_error=generic');
    expect(renderAuthMock).toHaveBeenCalledWith(expect.objectContaining({ next: '/?oidc_error=generic' }));
  });

  it('hydrates structured Web Push status and clears it on logout', async () => {
    installAuthStatus(false, { state: 'invalid', reason: 'invalid_subscriber' });
    const mod = await loadRouterModule();

    await mod.router();

    const selectors = await import('./state/selectors.js');
    const mutations = await import('./state/mutations.js');
    expect(selectors.getPushStatus()).toEqual({ state: 'invalid', reason: 'invalid_subscriber' });

    mutations.setAuthStatusChecked(false);
    installSignedOutAuthStatus();
    await mod.router();

    expect(selectors.getPushStatus()).toBeNull();
  });

  it('passes the self-service password-reset capability to the signed-out auth view', async () => {
    installSignedOutAuthStatus(true);
    const mod = await loadRouterModule();

    await mod.router();

    expect(renderAuthMock).toHaveBeenCalledWith({
      next: '/',
      bootstrap: false,
      oidcEnabled: false,
      mobileOidcEnabled: false,
      localAuthEnabled: true,
      selfServicePasswordResetEnabled: true,
    });
  });

  it('fails closed when auth status omits the self-service password-reset capability', async () => {
    installSignedOutAuthStatus();
    const mod = await loadRouterModule();

    await mod.router();

    expect(renderAuthMock).toHaveBeenCalledWith(expect.objectContaining({
      selfServicePasswordResetEnabled: false,
    }));
  });

  it('passes the capability to the board-401 auth fallback', async () => {
    window.history.replaceState({}, '', '/sample-board');
    installSignedOutAuthStatus(true);
    renderBoardMock.mockRejectedValueOnce(Object.assign(new Error('unauthorized'), { status: 401 }));
    const mod = await loadRouterModule();

    await mod.router();

    expect(renderAuthMock).toHaveBeenCalledWith({
      next: '/sample-board',
      bootstrap: false,
      oidcEnabled: false,
      mobileOidcEnabled: false,
      localAuthEnabled: true,
      selfServicePasswordResetEnabled: true,
    });
  });

	it('does not render the direct local reset page when local authentication is disabled', async () => {
	  window.history.replaceState({}, '', '/auth/reset-password?token=secret');
	  apiFetchMock.mockImplementation(async (url: string) => {
	    if (url === '/api/auth/status') return { user: null, bootstrapAvailable: false, mode: 'full', oidcEnabled: true, mobileOidcEnabled: true, localAuthEnabled: false, selfServicePasswordResetEnabled: false };
	    throw new Error(`unexpected apiFetch url: ${url}`);
	  });
	  const mod = await loadRouterModule();
	  await mod.router();
	  expect(renderResetPasswordMock).not.toHaveBeenCalled();
	  expect(renderAuthMock).toHaveBeenCalledWith(expect.objectContaining({ oidcEnabled: true, mobileOidcEnabled: true, localAuthEnabled: false, selfServicePasswordResetEnabled: false }));
	});
  it('routes archive list and archived detail URLs without treating Archive as a board lane', async () => {
    installSignedOutAuthStatus();
    window.history.replaceState({}, '', '/alpha/archive');
    const mod = await loadRouterModule();

    expect(mod.parseRoute()).toMatchObject({ name: 'archiveBySlug', slug: 'alpha' });
    await mod.router();
    expect(renderArchiveMock).toHaveBeenCalledWith('alpha', null);

    window.history.replaceState({}, '', '/alpha/archive/t/42');
    expect(mod.parseRoute()).toMatchObject({ name: 'archiveBySlug', slug: 'alpha', openTodoSegment: '42' });
  });
});

describe('router cold-start boardData handoff', () => {
  const staleBoard = {
    project: { id: 1, slug: 'alpha', name: 'Alpha' },
    columns: { backlog: [] },
    columnsMeta: {},
    tags: [],
    workflow: [],
  };

  beforeEach(() => {
    vi.resetModules();
    window.history.replaceState({}, '', '/');
    localStorage.clear();
    apiFetchMock.mockReset();
    renderAuthMock.mockReset();
    renderResetPasswordMock.mockReset();
    renderProjectsMock.mockReset();
    renderDashboardMock.mockReset();
    renderBoardMock.mockReset();
    renderBoardMock.mockResolvedValue(undefined);
    renderNotFoundMock.mockReset();
    stopBoardEventsMock.mockReset();
    startGlobalRealtimeMock.mockReset();
    stopGlobalRealtimeMock.mockReset();
    initForegroundLifecycleMock.mockReset();
    hydrateNotificationsForUserMock.mockReset();
    initNotificationBadgeMock.mockReset();
    unsubscribeFromPushMock.mockReset();
    unsubscribeFromPushMock.mockResolvedValue(undefined);
    maybeAutoSubscribePushAfterLoginMock.mockClear();
    loadUserThemeMock.mockClear();
    applyWallpaperForAuthContextMock.mockClear();
    loadUserWallpaperMock.mockClear();
    hydrateVoiceFlowEnabledFromServerMock.mockClear();
    hydrateVoiceFlowContinueConversationFromServerMock.mockClear();
    hydrateVoiceFlowHandsFreeConfirmationFromServerMock.mockClear();
    hydrateVoiceFlowModeFromServerMock.mockClear();
    apiFetchMock.mockImplementation(async (url: string) => {
      if (url === '/api/auth/status') {
        return {
          user: userStatus(),
          bootstrapAvailable: false,
          mode: 'full',
          pushConfigured: false,
          selfServicePasswordResetEnabled: false,
          oidcEnabled: false,
          localAuthEnabled: true,
          wallEnabled: false,
          markdownNotesEnabled: false,
          mermaidNotesEnabled: false,
        };
      }
      if (url === '/api/me') {
        return userStatus();
      }
      if (url.startsWith('/api/user/preferences?key=')) {
        return {};
      }
      if (url.startsWith('/api/user/preferences?keys=')) throw legacyPreferenceBatchError();
      throw new Error(`unexpected apiFetch url: ${url}`);
    });
  });

  afterEach(() => {
    window.history.replaceState({}, '', '/');
    localStorage.clear();
    vi.restoreAllMocks();
  });

  it('ignores stale history.state.boardData on cold document load (F5)', async () => {
    window.history.replaceState({ boardData: staleBoard }, '', '/alpha');
    const mod = await loadRouterModule();

    await mod.router();

    expect(renderBoardMock).toHaveBeenCalledTimes(1);
    const opts = renderBoardMock.mock.calls[0][9];
    expect(opts?.prefetchedBoard).toBeUndefined();
    expect((window.history.state as { boardData?: unknown } | null)?.boardData).toBeUndefined();
  });

  it('still uses history.state.boardData for same-session navigations after cold start', async () => {
    window.history.replaceState({}, '', '/');
    const mod = await loadRouterModule();
    await mod.router();
    expect(renderProjectsMock).toHaveBeenCalledTimes(1);

    window.history.pushState({ boardData: staleBoard }, '', '/alpha');
    await mod.router();

    expect(renderBoardMock).toHaveBeenCalledTimes(1);
    const opts = renderBoardMock.mock.calls[0][9];
    expect(opts?.prefetchedBoard).toEqual(staleBoard);
  });
});

describe('router wrap lanes hydration', () => {
  function userBob() {
    return {
      id: 8,
      email: 'bob@example.com',
      name: 'Bob',
      isBootstrap: false,
      systemRole: 'user',
      twoFactorEnabled: false,
    };
  }

  function installSignedInAuth(user: ReturnType<typeof userStatus>, wrapLanesValue: string, boardFilterLayoutValue = ''): void {
    apiFetchMock.mockImplementation(async (url: string) => {
      if (url === '/api/auth/status') {
        return {
          user,
          bootstrapAvailable: false,
          mode: 'full',
          pushConfigured: false,
          selfServicePasswordResetEnabled: false,
          oidcEnabled: false,
          localAuthEnabled: true,
          wallEnabled: false,
          markdownNotesEnabled: false,
          mermaidNotesEnabled: false,
        };
      }
      if (url === '/api/me') {
        return user;
      }
      if (url.includes('key=wrapLanes')) {
        return { value: wrapLanesValue };
      }
      if (url.includes('key=boardFilterLayout')) {
        return { value: boardFilterLayoutValue };
      }
      if (url.startsWith('/api/user/preferences?key=')) {
        return { value: '' };
      }
      if (url.startsWith('/api/user/preferences?keys=')) throw legacyPreferenceBatchError();
      throw new Error(`unexpected apiFetch url: ${url}`);
    });
  }

  beforeEach(() => {
    vi.resetModules();
    window.history.replaceState({}, '', '/');
    localStorage.clear();
    apiFetchMock.mockReset();
    renderProjectsMock.mockReset();
    renderProjectsMock.mockResolvedValue(undefined);
    loadUserThemeMock.mockClear();
    applyWallpaperForAuthContextMock.mockClear();
    loadUserWallpaperMock.mockClear();
  });

  afterEach(() => {
    window.history.replaceState({}, '', '/');
    localStorage.clear();
    vi.restoreAllMocks();
  });

  it('hydrates from one batch without individual preference reads', async () => {
    const prefs = await import('./core/wrap-lanes-preferences.js');
    installSignedInAuth(userBob(), '');
    const legacy = apiFetchMock.getMockImplementation()!;
    apiFetchMock.mockImplementation(async (url: string) => {
      if (url.startsWith('/api/user/preferences?keys=')) {
        const keys = new URL(url, window.location.origin).searchParams.getAll('keys');
        return { userId: userBob().id, values: Object.fromEntries(keys.map(key => [key, key === 'wrapLanes' ? 'true' : key === 'boardFilterLayout' ? 'legacy' : ''])) };
      }
      return legacy(url);
    });
    const mod = await loadRouterModule();
    await mod.router();
    expect(prefs.getWrapLanesPreference()).toBe(true);
    expect(apiFetchMock.mock.calls.filter(call => call[0].startsWith('/api/user/preferences?keys='))).toHaveLength(1);
    expect(apiFetchMock.mock.calls.filter(call => call[0].startsWith('/api/user/preferences?key='))).toHaveLength(0);
  });

  it.each([403, 429, 500])('does not start compatibility reads after batch HTTP %d', async (status) => {
    installSignedInAuth(userBob(), 'true');
    const legacy = apiFetchMock.getMockImplementation()!;
    apiFetchMock.mockImplementation(async (url: string) => {
      if (url.startsWith('/api/user/preferences?keys=')) throw Object.assign(new Error('batch failed'), { status });
      return legacy(url);
    });
    await (await loadRouterModule()).router();
    expect(apiFetchMock.mock.calls.filter(call => call[0].startsWith('/api/user/preferences?key='))).toHaveLength(0);
    expect(renderProjectsMock).toHaveBeenCalledOnce();
  });

  it.each(['unauthorized', 'different user'])('rechecks auth after a batch responds %s', async (failure) => {
    installSignedInAuth(userBob(), 'true');
    const legacy = apiFetchMock.getMockImplementation()!;
    let expired = false;
    apiFetchMock.mockImplementation(async (url: string) => {
      if (url.startsWith('/api/user/preferences?keys=')) {
        expired = true;
        if (failure === 'unauthorized') throw Object.assign(new Error('expired'), { status: 401 });
        return { userId: userStatus().id, values: { theme: 'light' } };
      }
      const response = await legacy(url);
      return url === '/api/auth/status' && expired ? { ...response, user: null } : response;
    });
    await (await loadRouterModule()).router();
    const { getUser } = await import('./state/selectors.js');
    expect(getUser()).toBeNull();
    expect(apiFetchMock.mock.calls.filter(call => call[0] === '/api/auth/status')).toHaveLength(2);
    expect(apiFetchMock.mock.calls.filter(call => call[0].startsWith('/api/user/preferences?key='))).toHaveLength(0);
    expect(renderProjectsMock).not.toHaveBeenCalled();
  });

  it('stops hydration when the local session changes while the batch is pending', async () => {
    installSignedInAuth(userBob(), 'true');
    const legacy = apiFetchMock.getMockImplementation()!;
    const { setUser } = await import('./state/mutations.js');
    apiFetchMock.mockImplementation(async (url: string) => {
      if (url.startsWith('/api/user/preferences?keys=')) {
        setUser(null);
        return { userId: userBob().id, values: { theme: 'light' } };
      }
      return legacy(url);
    });
    await (await loadRouterModule()).router();
    expect(loadUserThemeMock).not.toHaveBeenCalled();
    expect(loadUserWallpaperMock).not.toHaveBeenCalled();
    expect(renderProjectsMock).not.toHaveBeenCalled();
  });

  it('resets stale local true when signed-in server preference is missing', async () => {
    const prefs = await import('./core/wrap-lanes-preferences.js');
    localStorage.setItem(prefs.WRAP_LANES_STORAGE_KEY, 'true');
    installSignedInAuth(userBob(), '');
    const mod = await loadRouterModule();

    await mod.router();

    expect(prefs.getWrapLanesPreference()).toBe(false);
  });

  it('does not carry wrap lanes from user A to user B on login', async () => {
    const prefs = await import('./core/wrap-lanes-preferences.js');
    localStorage.setItem(prefs.WRAP_LANES_STORAGE_KEY, 'true');
    installSignedInAuth(userStatus(), 'true');
    const mod = await loadRouterModule();
    await mod.router();
    expect(prefs.getWrapLanesPreference()).toBe(true);

    const mutations = await import('./state/mutations.js');
    mutations.setAuthStatusChecked(false);
    installSignedInAuth(userBob(), '');
    await mod.router();

    expect(prefs.getWrapLanesPreference()).toBe(false);
  });

  it('hydrates the signed-in board filter layout and defaults invalid server values to Omni', async () => {
    const prefs = await import('./core/board-filter-layout-preferences.js');
    installSignedInAuth(userBob(), '', 'legacy');
    const mod = await loadRouterModule();

    await mod.router();
    expect(prefs.getBoardFilterLayoutPreference()).toBe('legacy');

    const mutations = await import('./state/mutations.js');
    mutations.setAuthStatusChecked(false);
    installSignedInAuth(userStatus(), '', 'not-a-layout');
    await mod.router();
    expect(prefs.getBoardFilterLayoutPreference()).toBe('omni');
  });
});

describe('router agenda start of day hydration', () => {
  function userBob() {
    return {
      id: 8,
      email: 'bob@example.com',
      name: 'Bob',
      isBootstrap: false,
      systemRole: 'user',
      twoFactorEnabled: false,
    };
  }

  function installSignedInAuth(user: ReturnType<typeof userStatus>, agendaStartOfDayValue: string): void {
    apiFetchMock.mockImplementation(async (url: string) => {
      if (url === '/api/auth/status') {
        return {
          user,
          bootstrapAvailable: false,
          mode: 'full',
          pushConfigured: false,
          selfServicePasswordResetEnabled: false,
          oidcEnabled: false,
          localAuthEnabled: true,
          wallEnabled: false,
          markdownNotesEnabled: false,
          mermaidNotesEnabled: false,
        };
      }
      if (url === '/api/me') {
        return user;
      }
      if (url.includes('key=agendaStartOfDay')) {
        return { value: agendaStartOfDayValue };
      }
      if (url.startsWith('/api/user/preferences?key=')) {
        return { value: '' };
      }
      if (url.startsWith('/api/user/preferences?keys=')) throw legacyPreferenceBatchError();
      throw new Error(`unexpected apiFetch url: ${url}`);
    });
  }

  beforeEach(() => {
    vi.resetModules();
    window.history.replaceState({}, '', '/');
    localStorage.clear();
    apiFetchMock.mockReset();
    renderProjectsMock.mockReset();
    renderProjectsMock.mockResolvedValue(undefined);
    loadUserThemeMock.mockClear();
    applyWallpaperForAuthContextMock.mockClear();
    loadUserWallpaperMock.mockClear();
  });

  afterEach(() => {
    window.history.replaceState({}, '', '/');
    localStorage.clear();
    vi.restoreAllMocks();
  });

  it('defaults missing server preference to 08:00', async () => {
    const prefs = await import('./core/agenda-start-of-day-preferences.js');
    localStorage.setItem(prefs.AGENDA_START_OF_DAY_STORAGE_KEY, '06:00');
    installSignedInAuth(userBob(), '');
    const mod = await loadRouterModule();

    await mod.router();

    expect(prefs.getAgendaStartOfDayPreference()).toBe('08:00');
  });

  it('does not carry start of day from user A to user B on login', async () => {
    const prefs = await import('./core/agenda-start-of-day-preferences.js');
    localStorage.setItem(prefs.AGENDA_START_OF_DAY_STORAGE_KEY, '06:00');
    installSignedInAuth(userStatus(), '06:00');
    const mod = await loadRouterModule();
    await mod.router();
    expect(prefs.getAgendaStartOfDayPreference()).toBe('06:00');

    const mutations = await import('./state/mutations.js');
    mutations.setAuthStatusChecked(false);
    installSignedInAuth(userBob(), '');
    await mod.router();

    expect(prefs.getAgendaStartOfDayPreference()).toBe('08:00');
  });

  it('keeps the same user start of day when preference hydration fails', async () => {
    const prefs = await import('./core/agenda-start-of-day-preferences.js');
    installSignedInAuth(userStatus(), '06:00');
    const mod = await loadRouterModule();
    await mod.router();
    expect(prefs.getAgendaStartOfDayPreference()).toBe('06:00');

    const mutations = await import('./state/mutations.js');
    mutations.setAuthStatusChecked(false);
    apiFetchMock.mockImplementation(async (url: string) => {
      if (url === '/api/auth/status') {
        return {
          user: userStatus(),
          bootstrapAvailable: false,
          mode: 'full',
          pushConfigured: false,
          selfServicePasswordResetEnabled: false,
          oidcEnabled: false,
          localAuthEnabled: true,
          wallEnabled: false,
          markdownNotesEnabled: false,
          mermaidNotesEnabled: false,
        };
      }
      if (url === '/api/me') {
        return userStatus();
      }
      if (url.includes('key=agendaStartOfDay')) {
        throw new Error('network');
      }
      if (url.startsWith('/api/user/preferences?key=')) {
        return { value: '' };
      }
      if (url.startsWith('/api/user/preferences?keys=')) throw legacyPreferenceBatchError();
      throw new Error(`unexpected apiFetch url: ${url}`);
    });
    await mod.router();

    expect(prefs.getAgendaStartOfDayPreference()).toBe('06:00');
  });

  it('preserves same-user start of day on cold reload when hydration fails', async () => {
    const prefs = await import('./core/agenda-start-of-day-preferences.js');
    const user = userStatus();
    localStorage.setItem(prefs.AGENDA_START_OF_DAY_STORAGE_KEY, '06:00');
    localStorage.setItem(prefs.AGENDA_START_OF_DAY_OWNER_KEY, String(user.id));
    apiFetchMock.mockImplementation(async (url: string) => {
      if (url === '/api/auth/status') {
        return {
          user,
          bootstrapAvailable: false,
          mode: 'full',
          pushConfigured: false,
          selfServicePasswordResetEnabled: false,
          oidcEnabled: false,
          localAuthEnabled: true,
          wallEnabled: false,
          markdownNotesEnabled: false,
          mermaidNotesEnabled: false,
        };
      }
      if (url === '/api/me') {
        return user;
      }
      if (url.includes('key=agendaStartOfDay')) {
        throw new Error('network');
      }
      if (url.startsWith('/api/user/preferences?key=')) {
        return { value: '' };
      }
      if (url.startsWith('/api/user/preferences?keys=')) throw legacyPreferenceBatchError();
      throw new Error(`unexpected apiFetch url: ${url}`);
    });
    const mod = await loadRouterModule();

    await mod.router();

    expect(prefs.getAgendaStartOfDayPreference()).toBe('06:00');
    expect(localStorage.getItem(prefs.AGENDA_START_OF_DAY_STORAGE_KEY)).toBe('06:00');
    expect(localStorage.getItem(prefs.AGENDA_START_OF_DAY_OWNER_KEY)).toBe(String(user.id));
  });

  it('does not leak start of day to another user when their hydration fails', async () => {
    const prefs = await import('./core/agenda-start-of-day-preferences.js');
    installSignedInAuth(userStatus(), '06:00');
    const mod = await loadRouterModule();
    await mod.router();
    expect(prefs.getAgendaStartOfDayPreference()).toBe('06:00');

    const mutations = await import('./state/mutations.js');
    mutations.setAuthStatusChecked(false);
    apiFetchMock.mockImplementation(async (url: string) => {
      if (url === '/api/auth/status') {
        return {
          user: userBob(),
          bootstrapAvailable: false,
          mode: 'full',
          pushConfigured: false,
          selfServicePasswordResetEnabled: false,
          oidcEnabled: false,
          localAuthEnabled: true,
          wallEnabled: false,
          markdownNotesEnabled: false,
          mermaidNotesEnabled: false,
        };
      }
      if (url === '/api/me') {
        return userBob();
      }
      if (url.includes('key=agendaStartOfDay')) {
        throw new Error('network');
      }
      if (url.startsWith('/api/user/preferences?key=')) {
        return { value: '' };
      }
      if (url.startsWith('/api/user/preferences?keys=')) throw legacyPreferenceBatchError();
      throw new Error(`unexpected apiFetch url: ${url}`);
    });
    await mod.router();

    expect(prefs.getAgendaStartOfDayPreference()).toBe('08:00');
  });
});

describe('router agenda now-line hydration', () => {
  function userBob() {
    return {
      id: 8,
      email: 'bob@example.com',
      name: 'Bob',
      isBootstrap: false,
      systemRole: 'user',
      twoFactorEnabled: false,
    };
  }

  function installSignedInAuth(user: ReturnType<typeof userStatus>, agendaNowLineValue: string): void {
    apiFetchMock.mockImplementation(async (url: string) => {
      if (url === '/api/auth/status') {
        return {
          user,
          bootstrapAvailable: false,
          mode: 'full',
          pushConfigured: false,
          selfServicePasswordResetEnabled: false,
          oidcEnabled: false,
          localAuthEnabled: true,
          wallEnabled: false,
          markdownNotesEnabled: false,
          mermaidNotesEnabled: false,
        };
      }
      if (url === '/api/me') {
        return user;
      }
      if (url.includes('key=agendaNowLine')) {
        return { value: agendaNowLineValue };
      }
      if (url.startsWith('/api/user/preferences?key=')) {
        return { value: '' };
      }
      if (url.startsWith('/api/user/preferences?keys=')) throw legacyPreferenceBatchError();
      throw new Error(`unexpected apiFetch url: ${url}`);
    });
  }

  beforeEach(() => {
    vi.resetModules();
    window.history.replaceState({}, '', '/');
    localStorage.clear();
    apiFetchMock.mockReset();
    renderProjectsMock.mockReset();
    renderProjectsMock.mockResolvedValue(undefined);
    loadUserThemeMock.mockClear();
    applyWallpaperForAuthContextMock.mockClear();
    loadUserWallpaperMock.mockClear();
  });

  afterEach(() => {
    window.history.replaceState({}, '', '/');
    localStorage.clear();
    vi.restoreAllMocks();
  });

  it('defaults missing server preference to subtle', async () => {
    const prefs = await import('./core/agenda-now-line-preferences.js');
    localStorage.setItem(prefs.AGENDA_NOW_LINE_STORAGE_KEY, 'prominent');
    installSignedInAuth(userBob(), '');
    const mod = await loadRouterModule();

    await mod.router();

    expect(prefs.getAgendaNowLinePreference()).toBe('subtle');
  });

  it('does not carry prominent now line from user A to user B on login', async () => {
    const prefs = await import('./core/agenda-now-line-preferences.js');
    localStorage.setItem(prefs.AGENDA_NOW_LINE_STORAGE_KEY, 'prominent');
    installSignedInAuth(userStatus(), 'prominent');
    const mod = await loadRouterModule();
    await mod.router();
    expect(prefs.getAgendaNowLinePreference()).toBe('prominent');

    const mutations = await import('./state/mutations.js');
    mutations.setAuthStatusChecked(false);
    installSignedInAuth(userBob(), '');
    await mod.router();

    expect(prefs.getAgendaNowLinePreference()).toBe('subtle');
  });
});

describe('router board todo sort hydration', () => {
  function userBob() {
    return {
      id: 8,
      email: 'bob@example.com',
      name: 'Bob',
      isBootstrap: false,
      systemRole: 'user',
      twoFactorEnabled: false,
    };
  }

  function installSignedInAuth(user: ReturnType<typeof userStatus>, boardTodoSortValue: string): void {
    apiFetchMock.mockImplementation(async (url: string) => {
      if (url === '/api/auth/status') {
        return {
          user,
          bootstrapAvailable: false,
          mode: 'full',
          pushConfigured: false,
          selfServicePasswordResetEnabled: false,
          oidcEnabled: false,
          localAuthEnabled: true,
          wallEnabled: false,
          markdownNotesEnabled: false,
          mermaidNotesEnabled: false,
        };
      }
      if (url === '/api/me') {
        return user;
      }
      if (url.includes('key=boardTodoSort')) {
        return { value: boardTodoSortValue };
      }
      if (url.startsWith('/api/user/preferences?key=')) {
        return { value: '' };
      }
      if (url.startsWith('/api/user/preferences?keys=')) throw legacyPreferenceBatchError();
      throw new Error(`unexpected apiFetch url: ${url}`);
    });
  }

  function installAnonymousAuth(): void {
    apiFetchMock.mockImplementation(async (url: string) => {
      if (url === '/api/auth/status') {
        return {
          user: null,
          bootstrapAvailable: false,
          mode: 'anonymous',
          pushConfigured: false,
          selfServicePasswordResetEnabled: false,
          oidcEnabled: false,
          localAuthEnabled: true,
          wallEnabled: false,
          markdownNotesEnabled: false,
          mermaidNotesEnabled: false,
        };
      }
      throw new Error(`unexpected apiFetch url: ${url}`);
    });
  }

  beforeEach(() => {
    vi.resetModules();
    window.history.replaceState({}, '', '/');
    localStorage.clear();
    apiFetchMock.mockReset();
    renderProjectsMock.mockReset();
    renderProjectsMock.mockResolvedValue(undefined);
    renderBoardMock.mockReset();
    renderBoardMock.mockResolvedValue(undefined);
    loadUserThemeMock.mockClear();
    applyWallpaperForAuthContextMock.mockClear();
    loadUserWallpaperMock.mockClear();
  });

  afterEach(() => {
    window.history.replaceState({}, '', '/');
    localStorage.clear();
    vi.restoreAllMocks();
  });

  it('applies saved newest to a board URL with no sort before render', async () => {
    window.history.replaceState({}, '', '/alpha');
    installSignedInAuth(userStatus(), 'newest');
    const mod = await loadRouterModule();

    await mod.router();

    expect(new URL(window.location.href).searchParams.get('sort')).toBe('newest');
    expect(renderBoardMock).toHaveBeenCalledTimes(1);
    expect(renderBoardMock.mock.calls[0][5]).toBe('newest');
  });

  it('applies saved oldest to a board URL with no sort before render', async () => {
    window.history.replaceState({}, '', '/alpha');
    installSignedInAuth(userStatus(), 'oldest');
    const mod = await loadRouterModule();

    await mod.router();

    expect(new URL(window.location.href).searchParams.get('sort')).toBe('oldest');
    expect(renderBoardMock.mock.calls[0][5]).toBe('oldest');
  });

  it('leaves a board URL without sort when the saved preference is default', async () => {
    window.history.replaceState({}, '', '/alpha');
    installSignedInAuth(userStatus(), 'default');
    const mod = await loadRouterModule();

    await mod.router();

    expect(new URL(window.location.href).searchParams.get('sort')).toBeNull();
    expect(renderBoardMock.mock.calls[0][5]).toBeNull();
  });

  it('lets an explicit sort=oldest override a saved newest without overwriting the preference', async () => {
    window.history.replaceState({}, '', '/alpha?sort=oldest');
    installSignedInAuth(userStatus(), 'newest');
    const mod = await loadRouterModule();

    await mod.router();

    const prefs = await import('./core/board-sort-preferences.js');
    expect(new URL(window.location.href).searchParams.get('sort')).toBe('oldest');
    expect(renderBoardMock.mock.calls[0][5]).toBe('oldest');
    expect(prefs.getBoardTodoSortPreference()).toBe('newest');
    expect(apiFetchMock.mock.calls.some((call) => call[0] === '/api/user/preferences' && call[1]?.method === 'PUT')).toBe(false);
  });

  it('does not let an invalid sort query override a saved newest preference', async () => {
    window.history.replaceState({}, '', '/alpha?sort=bogus');
    installSignedInAuth(userStatus(), 'newest');
    const mod = await loadRouterModule();

    await mod.router();

    const prefs = await import('./core/board-sort-preferences.js');
    expect(new URL(window.location.href).searchParams.get('sort')).toBe('newest');
    expect(renderBoardMock.mock.calls[0][5]).toBe('newest');
    expect(prefs.getBoardTodoSortPreference()).toBe('newest');
    expect(apiFetchMock.mock.calls.some((call) => call[0] === '/api/user/preferences' && call[1]?.method === 'PUT')).toBe(false);
  });

  it('leaves an invalid sort query alone when the saved preference is default', async () => {
    window.history.replaceState({}, '', '/alpha?sort=bogus');
    installSignedInAuth(userStatus(), 'default');
    const mod = await loadRouterModule();

    await mod.router();

    const prefs = await import('./core/board-sort-preferences.js');
    expect(new URL(window.location.href).searchParams.get('sort')).toBe('bogus');
    expect(renderBoardMock.mock.calls[0][5]).toBe('bogus');
    expect(prefs.getBoardTodoSortPreference()).toBe('default');
    expect(apiFetchMock.mock.calls.some((call) => call[0] === '/api/user/preferences' && call[1]?.method === 'PUT')).toBe(false);
  });

  it('keeps URL-only sort behavior when there is no authenticated user', async () => {
    const prefs = await import('./core/board-sort-preferences.js');
    localStorage.setItem(prefs.BOARD_TODO_SORT_STORAGE_KEY, 'newest');
    window.history.replaceState({}, '', '/alpha');
    installAnonymousAuth();
    const mod = await loadRouterModule();

    await mod.router();

    expect(new URL(window.location.href).searchParams.get('sort')).toBeNull();
    expect(renderBoardMock.mock.calls[0][5]).toBeNull();
    expect(apiFetchMock.mock.calls.some((call) => typeof call[0] === 'string' && call[0].includes('key=boardTodoSort'))).toBe(false);
  });

  it('does not carry board todo sort from user A to user B on login', async () => {
    const prefs = await import('./core/board-sort-preferences.js');
    localStorage.setItem(prefs.BOARD_TODO_SORT_STORAGE_KEY, 'newest');
    installSignedInAuth(userStatus(), 'newest');
    const mod = await loadRouterModule();
    await mod.router();
    expect(prefs.getBoardTodoSortPreference()).toBe('newest');

    const mutations = await import('./state/mutations.js');
    mutations.setAuthStatusChecked(false);
    installSignedInAuth(userBob(), '');
    window.history.replaceState({}, '', '/alpha');
    await mod.router();

    expect(prefs.getBoardTodoSortPreference()).toBe('default');
    expect(new URL(window.location.href).searchParams.get('sort')).toBeNull();
    expect(renderBoardMock.mock.calls.at(-1)?.[5]).toBeNull();
  });
});

describe('router invalid URL redirect', () => {
  beforeEach(() => {
    vi.resetModules();
    window.history.replaceState({}, '', '/');
    localStorage.clear();
    apiFetchMock.mockReset();
    renderAuthMock.mockReset();
    renderResetPasswordMock.mockReset();
    renderProjectsMock.mockReset();
    renderProjectsMock.mockResolvedValue(undefined);
    renderDashboardMock.mockReset();
    renderBoardMock.mockReset();
    renderBoardMock.mockResolvedValue(undefined);
    renderArchiveMock.mockReset();
    renderNotFoundMock.mockReset();
    stopBoardEventsMock.mockReset();
    stopArchiveEventsMock.mockReset();
    startGlobalRealtimeMock.mockReset();
    stopGlobalRealtimeMock.mockReset();
    initForegroundLifecycleMock.mockReset();
    hydrateNotificationsForUserMock.mockReset();
    initNotificationBadgeMock.mockReset();
    unsubscribeFromPushMock.mockReset();
    unsubscribeFromPushMock.mockResolvedValue(undefined);
    maybeAutoSubscribePushAfterLoginMock.mockClear();
    loadUserThemeMock.mockClear();
    applyWallpaperForAuthContextMock.mockClear();
    loadUserWallpaperMock.mockClear();
    hydrateVoiceFlowEnabledFromServerMock.mockClear();
    hydrateVoiceFlowContinueConversationFromServerMock.mockClear();
    hydrateVoiceFlowHandsFreeConfirmationFromServerMock.mockClear();
    hydrateVoiceFlowModeFromServerMock.mockClear();
  });

  afterEach(() => {
    window.history.replaceState({}, '', '/');
    localStorage.clear();
    vi.restoreAllMocks();
  });

  function installSignedOutFullMode(): void {
    apiFetchMock.mockImplementation(async (url: string) => {
      if (url === '/api/auth/status') {
        return {
          user: null,
          bootstrapAvailable: false,
          mode: 'full',
          pushConfigured: false,
          selfServicePasswordResetEnabled: false,
          oidcEnabled: false,
          localAuthEnabled: true,
          wallEnabled: false,
          markdownNotesEnabled: false,
          mermaidNotesEnabled: false,
        };
      }
      throw new Error(`unexpected apiFetch url: ${url}`);
    });
  }

  function installSignedInFullMode(): void {
    apiFetchMock.mockImplementation(async (url: string) => {
      if (url === '/api/auth/status') {
        return {
          user: userStatus(),
          bootstrapAvailable: false,
          mode: 'full',
          pushConfigured: false,
          selfServicePasswordResetEnabled: false,
          oidcEnabled: false,
          localAuthEnabled: true,
          wallEnabled: false,
          markdownNotesEnabled: false,
          mermaidNotesEnabled: false,
        };
      }
      if (url === '/api/me') {
        return userStatus();
      }
      if (url.startsWith('/api/user/preferences?key=')) {
        return {};
      }
      if (url.startsWith('/api/user/preferences?keys=')) throw legacyPreferenceBatchError();
      throw new Error(`unexpected apiFetch url: ${url}`);
    });
  }

  function installAnonymousMode(): void {
    apiFetchMock.mockImplementation(async (url: string) => {
      if (url === '/api/auth/status') {
        return {
          user: null,
          bootstrapAvailable: false,
          mode: 'anonymous',
          pushConfigured: false,
          selfServicePasswordResetEnabled: false,
          oidcEnabled: false,
          localAuthEnabled: true,
          wallEnabled: false,
          markdownNotesEnabled: false,
          mermaidNotesEnabled: false,
        };
      }
      throw new Error(`unexpected apiFetch url: ${url}`);
    });
  }

  it('rewrites an invalid path to / and shows auth when signed out', async () => {
    window.history.replaceState({}, '', '/this/is/invalid');
    installSignedOutFullMode();
    const mod = await loadRouterModule();

    await mod.router();

    expect(window.location.pathname).toBe('/');
    expect(renderAuthMock).toHaveBeenCalledTimes(1);
    expect(renderNotFoundMock).not.toHaveBeenCalled();
    expect(renderProjectsMock).not.toHaveBeenCalled();
  });

  it('rewrites an invalid path to / and shows projects when signed in', async () => {
    window.history.replaceState({}, '', '/this/is/invalid');
    installSignedInFullMode();
    const mod = await loadRouterModule();

    await mod.router();

    expect(window.location.pathname).toBe('/');
    expect(renderProjectsMock).toHaveBeenCalledTimes(1);
    expect(renderNotFoundMock).not.toHaveBeenCalled();
    expect(renderAuthMock).not.toHaveBeenCalled();
  });

  it('parses slug-shaped paths as boardBySlug', async () => {
    window.history.replaceState({}, '', '/no-such-board');
    const mod = await loadRouterModule();

    expect(mod.parseRoute()).toMatchObject({ name: 'boardBySlug', slug: 'no-such-board' });
  });

  it('rewrites a missing board slug to / and shows auth when signed out', async () => {
    window.history.replaceState({}, '', '/nonsense');
    installSignedOutFullMode();
    renderBoardMock.mockRejectedValueOnce(Object.assign(new Error('not found'), { status: 404 }));
    const mod = await loadRouterModule();

    await mod.router();

    expect(window.location.pathname).toBe('/');
    expect(renderBoardMock).toHaveBeenCalledTimes(1);
    expect(renderAuthMock).toHaveBeenCalledWith(expect.objectContaining({ next: '/nonsense' }));
    expect(renderNotFoundMock).not.toHaveBeenCalled();
    expect(renderProjectsMock).not.toHaveBeenCalled();
  });

  it('rewrites a missing board slug to / and shows projects when signed in', async () => {
    window.history.replaceState({}, '', '/nonsense');
    installSignedInFullMode();
    renderBoardMock.mockRejectedValueOnce(Object.assign(new Error('not found'), { status: 404 }));
    const mod = await loadRouterModule();

    await mod.router();

    expect(window.location.pathname).toBe('/');
    expect(renderBoardMock).toHaveBeenCalledTimes(1);
    expect(renderProjectsMock).toHaveBeenCalledTimes(1);
    expect(renderNotFoundMock).not.toHaveBeenCalled();
    expect(renderAuthMock).not.toHaveBeenCalled();
  });

  it('does not console.error for handled board 404', async () => {
    window.history.replaceState({}, '', '/nonsense');
    installSignedOutFullMode();
    renderBoardMock.mockRejectedValueOnce(Object.assign(new Error('not found'), { status: 404 }));
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const mod = await loadRouterModule();

    await mod.router();

    expect(errorSpy.mock.calls.some((call) => String(call[0]).includes('error rendering board'))).toBe(false);
  });

  it('rewrites a missing archive destination to / with preserved next when signed out', async () => {
    window.history.replaceState({}, '', '/nonsense/archive');
    installSignedOutFullMode();
    renderArchiveMock.mockRejectedValueOnce(Object.assign(new Error('not found'), { status: 404 }));
    const mod = await loadRouterModule();

    await mod.router();

    expect(window.location.pathname).toBe('/');
    expect(renderArchiveMock).toHaveBeenCalledTimes(1);
    expect(renderAuthMock).toHaveBeenCalledWith(expect.objectContaining({ next: '/nonsense/archive' }));
    expect(renderNotFoundMock).not.toHaveBeenCalled();
  });

  it('assigns / for invalid paths in anonymous server mode', async () => {
    window.history.replaceState({}, '', '/this/is/invalid');
    installAnonymousMode();
    const assignSpy = vi.spyOn(window.location, 'assign').mockImplementation(() => {});
    const mod = await loadRouterModule();

    await mod.router();

    expect(assignSpy).toHaveBeenCalledWith('/');
    expect(renderNotFoundMock).not.toHaveBeenCalled();
    expect(renderAuthMock).not.toHaveBeenCalled();
    expect(renderProjectsMock).not.toHaveBeenCalled();
  });

  describe('public board fallback', () => {
    beforeEach(() => {
      resolvePublicBoardMock.mockClear();
      resolvePublicBoardMock.mockImplementation(async () => 'not-public');
      applyPublicBoardRouteMock.mockClear();
      isPublicBoardSessionForMock.mockClear();
      isPublicBoardSessionForMock.mockImplementation(() => false);
      stopPublicBoardMock.mockClear();
    });

    it('renders the public board for a signed-out visitor instead of the sign-in wall', async () => {
      window.history.replaceState({}, '', '/ignite');
      installSignedOutFullMode();
      renderBoardMock.mockRejectedValueOnce(Object.assign(new Error('unauthorized'), { status: 401 }));
      resolvePublicBoardMock.mockResolvedValueOnce('rendered');
      const mod = await loadRouterModule();

      await mod.router();

      expect(resolvePublicBoardMock).toHaveBeenCalledWith({ slug: 'ignite', openTodoSegment: null });
      expect(stopBoardEventsMock).toHaveBeenCalled();
      expect(window.location.pathname).toBe('/ignite');
      expect(renderAuthMock).not.toHaveBeenCalled();
      expect(renderProjectsMock).not.toHaveBeenCalled();
    });

    it('renders the public board for a signed-in nonmember and keeps story deep links', async () => {
      window.history.replaceState({}, '', '/ignite/t/5');
      installSignedInFullMode();
      renderBoardMock.mockRejectedValueOnce(Object.assign(new Error('not found'), { status: 404 }));
      resolvePublicBoardMock.mockResolvedValueOnce('rendered');
      const mod = await loadRouterModule();

      await mod.router();

      expect(renderBoardMock).toHaveBeenCalledTimes(1);
      expect(resolvePublicBoardMock).toHaveBeenCalledWith({ slug: 'ignite', openTodoSegment: '5' });
      expect(window.location.pathname).toBe('/ignite/t/5');
      expect(renderProjectsMock).not.toHaveBeenCalled();
    });

    it('keeps the existing not-found behavior when the board is not public', async () => {
      window.history.replaceState({}, '', '/private-board');
      installSignedInFullMode();
      renderBoardMock.mockRejectedValueOnce(Object.assign(new Error('not found'), { status: 404 }));
      const mod = await loadRouterModule();

      await mod.router();

      expect(resolvePublicBoardMock).toHaveBeenCalledTimes(1);
      expect(window.location.pathname).toBe('/');
    });

    it('does not fall back on server or network errors', async () => {
      window.history.replaceState({}, '', '/ignite');
      installSignedInFullMode();
      renderBoardMock.mockRejectedValueOnce(Object.assign(new Error('boom'), { status: 500 }));
      vi.spyOn(console, 'error').mockImplementation(() => {});
      const mod = await loadRouterModule();

      await expect(mod.router()).rejects.toThrow('boom');
      expect(resolvePublicBoardMock).not.toHaveBeenCalled();
    });

    it('never attempts public access in Anonymous Mode', async () => {
      window.history.replaceState({}, '', '/ignite');
      installAnonymousMode();
      renderBoardMock.mockRejectedValueOnce(Object.assign(new Error('not found'), { status: 404 }));
      vi.spyOn(window.location, 'assign').mockImplementation(() => {});
      const mod = await loadRouterModule();

      await mod.router();

      expect(resolvePublicBoardMock).not.toHaveBeenCalled();
    });

    it('a member board is used directly; no public request is made', async () => {
      window.history.replaceState({}, '', '/ignite');
      installSignedInFullMode();
      renderBoardMock.mockResolvedValueOnce(undefined);
      const mod = await loadRouterModule();

      await mod.router();

      expect(renderBoardMock).toHaveBeenCalledTimes(1);
      expect(resolvePublicBoardMock).not.toHaveBeenCalled();
      expect(stopPublicBoardMock).toHaveBeenCalled();
    });

    it('routes in-board navigation on a resolved public board without retrying the member route', async () => {
      window.history.replaceState({}, '', '/ignite/t/9');
      installSignedOutFullMode();
      isPublicBoardSessionForMock.mockImplementation((slug: string) => slug === 'ignite');
      const mod = await loadRouterModule();

      await mod.router();

      expect(applyPublicBoardRouteMock).toHaveBeenCalledWith({ slug: 'ignite', openTodoSegment: '9' });
      expect(renderBoardMock).not.toHaveBeenCalled();
      expect(resolvePublicBoardMock).not.toHaveBeenCalled();
    });

    it('tears down public board state when navigating away from the board', async () => {
      window.history.replaceState({}, '', '/dashboard');
      installSignedInFullMode();
      const mod = await loadRouterModule();

      await mod.router();

      expect(stopPublicBoardMock).toHaveBeenCalled();
    });
  });

  describe('workspace entry and sign-in routing', () => {
    function withLanding(enabled: boolean): void {
      const inner = apiFetchMock.getMockImplementation()!;
      apiFetchMock.mockImplementation(async (url: string, ...rest: unknown[]) => {
        const result = await (inner as (...args: unknown[]) => Promise<any>)(url, ...rest);
        return url === '/api/auth/status' ? { ...result, landingPageEnabled: enabled } : result;
      });
    }

    beforeEach(() => {
      resolvePublicBoardMock.mockClear();
      resolvePublicBoardMock.mockImplementation(async () => 'not-public');
      isPublicBoardSessionForMock.mockImplementation(() => false);
      stopPublicBoardMock.mockClear();
    });

    it('with the landing override, the SPA root canonicalizes to /_app and renders the workspace', async () => {
      window.history.replaceState({}, '', '/?copied=1');
      installSignedInFullMode();
      withLanding(true);
      const mod = await loadRouterModule();
      await mod.router();
      expect(window.location.pathname).toBe('/_app');
      expect(window.location.search).toBe('?copied=1');
      expect(renderProjectsMock).toHaveBeenCalledTimes(1);
    });

    it('with the landing override, /_app is the workspace and stays put', async () => {
      window.history.replaceState({}, '', '/_app');
      installSignedInFullMode();
      withLanding(true);
      const mod = await loadRouterModule();
      await mod.router();
      expect(window.location.pathname).toBe('/_app');
      expect(renderProjectsMock).toHaveBeenCalledTimes(1);
      expect(renderBoardMock).not.toHaveBeenCalled();
    });

    it('signed out at /_app shows the existing sign-in UI returning to /_app', async () => {
      window.history.replaceState({}, '', '/_app');
      installSignedOutFullMode();
      withLanding(true);
      const mod = await loadRouterModule();
      await mod.router();
      expect(renderAuthMock).toHaveBeenCalledWith(expect.objectContaining({ next: '/_app' }));
    });

    it('without the landing override, /_app aliases to the existing root workspace', async () => {
      window.history.replaceState({}, '', '/_app');
      installSignedInFullMode();
      const mod = await loadRouterModule();
      await mod.router();
      expect(window.location.pathname).toBe('/');
      expect(renderProjectsMock).toHaveBeenCalledTimes(1);
    });

    it('Anonymous Mode keeps its previous handling of /_app', async () => {
      window.history.replaceState({}, '', '/_app');
      installAnonymousMode();
      const assignSpy = vi.spyOn(window.location, 'assign').mockImplementation(() => {});
      const mod = await loadRouterModule();
      await mod.router();
      expect(assignSpy).toHaveBeenCalledWith('/');
      expect(renderProjectsMock).not.toHaveBeenCalled();
    });

    it('a missing board redirects to /_app when the landing override is active', async () => {
      window.history.replaceState({}, '', '/missing-board');
      installSignedInFullMode();
      withLanding(true);
      renderBoardMock.mockRejectedValueOnce(Object.assign(new Error('not found'), { status: 404 }));
      const mod = await loadRouterModule();
      await mod.router();
      expect(window.location.pathname).toBe('/_app');
      expect(renderProjectsMock).toHaveBeenCalled();
    });

    it('/auth/login renders the existing sign-in UI with the exact board deep link and filters', async () => {
      window.history.replaceState({}, '', '/auth/login?next=' + encodeURIComponent('/ignite/t/3?tag=api&priority=high'));
      installSignedOutFullMode();
      const mod = await loadRouterModule();
      await mod.router();
      expect(renderAuthMock).toHaveBeenCalledWith(expect.objectContaining({ next: '/ignite/t/3?tag=api&priority=high' }));
      expect(stopPublicBoardMock).toHaveBeenCalled();
      expect(renderBoardMock).not.toHaveBeenCalled();
    });

    it.each([
      ['protocol-relative', '//evil.example/x'],
      ['absolute', 'https://evil.example/'],
      ['backslash', '/' + String.fromCharCode(92) + 'evil.example'],
      ['javascript', 'javascript:alert(1)'],
      ['double-encoded', '/%252F%252Fevil.example'],
      ['encoded slash', '%2F%2Fevil.example'],
    ])('/auth/login rejects an unsafe %s destination', async (_label, next) => {
      window.history.replaceState({}, '', '/auth/login?next=' + encodeURIComponent(next));
      installSignedOutFullMode();
      withLanding(true);
      const mod = await loadRouterModule();
      await mod.router();
      const options = renderAuthMock.mock.calls.at(-1)?.[0] as { next: string };
      // The security property: the destination always resolves same-origin.
      expect(options.next.startsWith('/')).toBe(true);
      expect(options.next.startsWith('//')).toBe(false);
      expect(options.next).not.toContain(String.fromCharCode(92));
      expect(new URL(options.next, 'https://app.test').origin).toBe('https://app.test');
      expect(options.next).not.toMatch(/^\/?(?:javascript|https?):/i);
    });

    it('/auth/login for an already signed-in user continues through ordinary board resolution', async () => {
      window.history.replaceState({}, '', '/auth/login?next=' + encodeURIComponent('/ignite/t/3'));
      installSignedInFullMode();
      renderBoardMock.mockResolvedValueOnce(undefined);
      const mod = await loadRouterModule();
      await mod.router();
      expect(window.location.pathname).toBe('/ignite/t/3');
      expect(renderAuthMock).not.toHaveBeenCalled();
      expect(renderBoardMock).toHaveBeenCalledTimes(1);
      const call = renderBoardMock.mock.calls[0];
      expect(call[0]).toBe('ignite');
      expect(call[8]).toBe('3');
    });

    it('/auth/login for an already signed-in user performs a document navigation for an attachment', async () => {
      const id = '11111111-1111-4111-8111-111111111111';
      window.history.replaceState({}, '', '/auth/login?next=' + encodeURIComponent('/attachments/' + id));
      installSignedInFullMode();
      const replaceSpy = vi.spyOn(window.location, 'replace').mockImplementation(() => {});
      const mod = await loadRouterModule();
      await mod.router();
      expect(replaceSpy).toHaveBeenCalledWith(expect.stringMatching(
        /^\/attachments\/11111111-1111-4111-8111-111111111111\?_=\d+$/,
      ));
      expect(renderAuthMock).not.toHaveBeenCalled();
      expect(renderBoardMock).not.toHaveBeenCalled();
      replaceSpy.mockRestore();
    });
  });
});

describe('router notes feature capabilities', () => {
  beforeEach(() => {
    vi.resetModules();
    window.history.replaceState({}, '', '/');
    localStorage.clear();
    apiFetchMock.mockReset();
    renderAuthMock.mockReset();
    renderProjectsMock.mockReset();
    renderProjectsMock.mockResolvedValue(undefined);
  });

  afterEach(() => {
    window.history.replaceState({}, '', '/');
    localStorage.clear();
  });

  const cases: Array<{ name: string; status: Record<string, unknown>; want: [boolean, boolean, boolean, boolean] }> = [
    { name: 'server capabilities enabled', status: { mode: 'full', markdownNotesEnabled: true, mermaidNotesEnabled: true, inlineImagesEnabled: true, attachmentsEnabled: true }, want: [true, true, true, true] },
    { name: 'mermaid opted out', status: { mode: 'full', markdownNotesEnabled: true, mermaidNotesEnabled: false, inlineImagesEnabled: true, attachmentsEnabled: true }, want: [true, false, true, true] },
    { name: 'images opted out', status: { mode: 'full', markdownNotesEnabled: true, mermaidNotesEnabled: true, inlineImagesEnabled: false, attachmentsEnabled: true }, want: [true, true, false, true] },
    { name: 'attachments opted out', status: { mode: 'full', markdownNotesEnabled: true, mermaidNotesEnabled: true, inlineImagesEnabled: true, attachmentsEnabled: false }, want: [true, true, true, false] },
    { name: 'markdown opted out', status: { mode: 'full', markdownNotesEnabled: false, mermaidNotesEnabled: false, inlineImagesEnabled: false, attachmentsEnabled: true }, want: [false, false, false, true] },
    { name: 'fields absent (older server)', status: { mode: 'full' }, want: [false, false, false, false] },
    { name: 'anonymous never enables file capabilities', status: { mode: 'anonymous', markdownNotesEnabled: true, mermaidNotesEnabled: true, inlineImagesEnabled: true, attachmentsEnabled: true }, want: [true, true, false, false] },
  ];

  for (const c of cases) {
    it(`follows /api/auth/status: ${c.name}`, async () => {
      apiFetchMock.mockImplementation(async (url: string) => {
        if (url === '/api/auth/status') {
          return { user: null, bootstrapAvailable: false, pushConfigured: false, localAuthEnabled: true, ...c.status };
        }
        throw new Error(`unexpected apiFetch url: ${url}`);
      });
      const mod = await loadRouterModule();
      await mod.router();
      const sel = await import('./state/selectors.js');
      expect([sel.getMarkdownNotesEnabled(), sel.getMermaidNotesEnabled(), sel.getInlineImagesEnabled(), sel.getAttachmentsEnabled()]).toEqual(c.want);
    });
  }
});
