import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SidebarSyncDocument } from '../sidebarLayoutSync';

const api = { get: vi.fn(), put: vi.fn() };
let authUser: { id: string; accountType: string } | null = null;

vi.mock('../authApi', () => ({ createAuthenticatedApi: () => api }));
vi.mock('../../stores/authStore', () => ({
  useAuthStore: {
    getState: () => ({
      user: authUser,
      isAuthenticated: authUser !== null,
      syncKey: authUser ? `${authUser.id}-sync-key` : null,
      token: authUser ? `${authUser.id}-token` : null,
    }),
  },
}));
// Cryptography has its own tests. Here the payload is readable so that sync
// orchestration, merging, and revision handling can be asserted directly.
vi.mock('../../utils/serverSyncCrypto', () => ({
  encryptSyncJson: vi.fn(async (value: unknown) => ({ payload: JSON.stringify(value), iv: 'test-iv' })),
  decryptSyncJson: vi.fn(async (payload: string) => {
    try { return JSON.parse(payload); } catch { return null; }
  }),
}));

type SyncModule = typeof import('../sidebarLayoutSync');
type SidebarModule = typeof import('../../stores/sidebarLayoutStore');
type PinnedModule = typeof import('../../stores/pinnedStore');

async function load(): Promise<SyncModule & SidebarModule & PinnedModule> {
  vi.resetModules();
  const [sync, sidebar, pinned] = await Promise.all([
    import('../sidebarLayoutSync'),
    import('../../stores/sidebarLayoutStore'),
    import('../../stores/pinnedStore'),
  ]);
  return { ...sync, ...sidebar, ...pinned };
}

function document(overrides: Partial<SidebarSyncDocument> = {}): SidebarSyncDocument {
  return {
    collapsed: {}, categoryPins: {}, taskbarPins: [],
    dock: { side: 'bottom', locked: false, rotated: false },
    ...overrides,
  };
}

function encrypted(doc: SidebarSyncDocument, revision = 1) {
  return { data: { payload: JSON.stringify(doc), iv: 'test-iv', revision } };
}

function writtenDocument(index = 0): SidebarSyncDocument {
  return JSON.parse(api.put.mock.calls[index][1].payload) as SidebarSyncDocument;
}

const channelPin = {
  type: 'channel' as const,
  serverUrl: 'https://r.test', channelId: 'ch1', name: 'chat',
  channelType: 'basic' as const, serverIcon: null, serverName: 'Realm',
};
const groupPin = { type: 'group' as const, groupId: 'g1', name: 'Group', avatar: null };

beforeEach(() => {
  localStorage.clear();
  api.get.mockReset();
  api.put.mockReset().mockResolvedValue({ data: { revision: 1 } });
  authUser = { id: 'u1', accountType: 'central' };
});

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
});

describe('sidebarLayoutSync', () => {
  it('groups realm|id keys by realm and back', async () => {
    const { toSynced, fromSynced } = await load();
    const flat = { 'https://a.example|c1': true, 'https://a.example|c2': true, 'http://b:4000|c3': true } as const;
    const grouped = toSynced(flat);
    expect(grouped).toEqual({ 'http://b:4000': ['c3'], 'https://a.example': ['c1', 'c2'] });
    expect(fromSynced(grouped)).toEqual(flat);
  });

  it('seeds a new Central document from local folds, category pins, and taskbar pins', async () => {
    const m = await load();
    vi.useFakeTimers();
    m.useSidebarLayoutStore.getState().toggleCollapsed('https://r.test', 'cat1');
    m.useSidebarLayoutStore.getState().setCategoryPinned('https://r.test', 'ch1', true);
    m.usePinnedStore.getState().addPin(channelPin);
    api.get.mockResolvedValue({ data: { payload: null, iv: null, revision: 0 } });

    await m.hydrateSidebarLayoutFromCentral();
    expect(api.put).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(0);

    expect(api.put).toHaveBeenCalledWith('/api/sidebar-layout-sync', expect.objectContaining({
      iv: 'test-iv', expectedRevision: 0,
    }));
    expect(writtenDocument()).toEqual(document({
      collapsed: { 'https://r.test': ['cat1'] },
      categoryPins: { 'https://r.test': ['ch1'] },
      taskbarPins: [channelPin],
    }));
    expect(m.useSidebarLayoutStore.getState().ownerId).toBe('u1');
  });

  it('migrates an existing plaintext Central layout without dropping local taskbar pins', async () => {
    const m = await load();
    vi.useFakeTimers();
    m.usePinnedStore.getState().addPin(groupPin);
    api.get.mockResolvedValue({ data: {
      payload: null, iv: null, revision: 0,
      legacyLayout: {
        collapsed: { 'https://r.test': ['rules'] },
        categoryPins: { 'https://r.test': ['ch1'] },
      },
    } });

    await m.hydrateSidebarLayoutFromCentral();
    await vi.advanceTimersByTimeAsync(0);

    expect(m.useSidebarLayoutStore.getState().collapsedCategories).toEqual({ 'https://r.test|rules': true });
    expect(writtenDocument()).toEqual(document({
      collapsed: { 'https://r.test': ['rules'] },
      categoryPins: { 'https://r.test': ['ch1'] },
      taskbarPins: [groupPin],
    }));
  });

  it('hydrates account folds, category pins, channel/group pins, and dock settings while preserving DM pins', async () => {
    const m = await load();
    vi.useFakeTimers();
    m.usePinnedStore.getState().addPin({ type: 'dm', otherUserId: 'friend', username: 'Friend', avatar: null });
    const remote = document({
      collapsed: { 'https://r.test': ['cat1'] },
      categoryPins: { 'https://r.test': ['ch1'] },
      taskbarPins: [channelPin, groupPin],
      dock: { side: 'left', locked: true, rotated: true },
    });
    api.get.mockResolvedValue(encrypted(remote));

    await m.hydrateSidebarLayoutFromCentral();

    expect(m.useSidebarLayoutStore.getState().isCollapsed('https://r.test', 'cat1')).toBe(true);
    expect(m.useSidebarLayoutStore.getState().isCategoryPinned('https://r.test', 'ch1')).toBe(true);
    expect(m.usePinnedStore.getState().pinnedItems).toEqual([
      { type: 'dm', otherUserId: 'friend', username: 'Friend', avatar: null }, channelPin, groupPin,
    ]);
    expect(m.usePinnedStore.getState()).toMatchObject({ dockSide: 'left', locked: true, rotated: true });
    expect(api.put).not.toHaveBeenCalled();

    m.initSidebarLayoutSync();
    m.useSidebarLayoutStore.getState().toggleCollapsed('https://r.test', 'cat2');
    m.useSidebarLayoutStore.getState().setCategoryPinned('https://r.test', 'ch2', true);
    m.usePinnedStore.getState().setDockSide('right');
    await vi.advanceTimersByTimeAsync(1000);

    expect(writtenDocument()).toEqual(document({
      ...remote,
      collapsed: { 'https://r.test': ['cat1', 'cat2'] },
      categoryPins: { 'https://r.test': ['ch1', 'ch2'] },
      dock: { side: 'right', locked: true, rotated: true },
    }));
    expect(m.usePinnedStore.getState().pinnedItems.some(pin => pin.type === 'dm')).toBe(true);
  });

  it('retries a revision conflict and merges another device’s edit with the local edit', async () => {
    const m = await load();
    vi.useFakeTimers();
    let remote = document({ categoryPins: { 'https://r.test': ['ch1'] } });
    let revision = 1;
    api.get.mockImplementation(async () => encrypted(remote, revision));
    api.put.mockImplementationOnce(async () => {
      remote = document({ categoryPins: { 'https://r.test': ['ch1', 'ch-remote'] } });
      revision = 2;
      throw Object.assign(new Error('Conflict'), {
        isAxiosError: true,
        response: { status: 409, data: { code: 'SIDEBAR_LAYOUT_CONFLICT' } },
      });
    }).mockImplementationOnce(async (_path: string, body: { payload: string; expectedRevision: number }) => {
      remote = JSON.parse(body.payload) as SidebarSyncDocument;
      revision = body.expectedRevision + 1;
      return { data: { revision } };
    });

    await m.hydrateSidebarLayoutFromCentral();
    m.initSidebarLayoutSync();
    m.useSidebarLayoutStore.getState().setCategoryPinned('https://r.test', 'ch-local', true);
    await vi.advanceTimersByTimeAsync(1000);

    expect(api.put).toHaveBeenCalledTimes(2);
    expect(api.put.mock.calls[1][1].expectedRevision).toBe(2);
    expect(remote.categoryPins['https://r.test']).toEqual(['ch-local', 'ch-remote', 'ch1']);
    expect(m.useSidebarLayoutStore.getState().isCategoryPinned('https://r.test', 'ch-remote')).toBe(true);
  });

  it('keeps a failed local edit and retries its PUT', async () => {
    const m = await load();
    vi.useFakeTimers();
    api.get.mockResolvedValue(encrypted(document()));
    api.put.mockRejectedValueOnce(new Error('offline')).mockResolvedValue({ data: { revision: 2 } });

    await m.hydrateSidebarLayoutFromCentral();
    m.initSidebarLayoutSync();
    m.useSidebarLayoutStore.getState().toggleCollapsed('https://r.test', 'cat1');
    await vi.advanceTimersByTimeAsync(1000);
    expect(api.put).toHaveBeenCalledTimes(1);
    expect(m.useSidebarLayoutStore.getState().isCollapsed('https://r.test', 'cat1')).toBe(true);

    await vi.advanceTimersByTimeAsync(5000);
    expect(api.put).toHaveBeenCalledTimes(2);
    expect(writtenDocument(1).collapsed).toEqual({ 'https://r.test': ['cat1'] });
  });

  it('preserves edits after a failed first GET without importing stale pre-upgrade settings', async () => {
    const m = await load();
    vi.useFakeTimers();
    // These were on the device before the first encrypted sync attempt. Central
    // already has an authoritative layout, so they must not come back.
    m.useSidebarLayoutStore.getState().toggleCollapsed('https://r.test', 'stale-fold');
    m.useSidebarLayoutStore.getState().setCategoryPinned('https://r.test', 'stale-pin', true);
    m.usePinnedStore.getState().addPin(channelPin);
    const remote = document({
      collapsed: { 'https://r.test': ['remote-fold'] },
      categoryPins: { 'https://r.test': ['remote-pin'] },
      taskbarPins: [groupPin],
    });
    api.get.mockRejectedValueOnce(new Error('offline')).mockResolvedValue(encrypted(remote));

    await m.hydrateSidebarLayoutFromCentral();
    expect(m.useSidebarLayoutStore.getState().ownerId).toBe('u1');
    m.useSidebarLayoutStore.getState().toggleCollapsed('https://r.test', 'new-fold');
    m.useSidebarLayoutStore.getState().setCategoryPinned('https://r.test', 'new-pin', true);
    await m.hydrateSidebarLayoutFromCentral();

    expect(m.useSidebarLayoutStore.getState().collapsedCategories).toEqual({
      'https://r.test|new-fold': true, 'https://r.test|remote-fold': true,
    });
    expect(m.useSidebarLayoutStore.getState().categoryPins).toEqual({
      'https://r.test|new-pin': true, 'https://r.test|remote-pin': true,
    });
    expect(m.usePinnedStore.getState().pinnedItems).toEqual([groupPin]);
    await vi.advanceTimersByTimeAsync(0);
    expect(writtenDocument()).toEqual(document({
      collapsed: { 'https://r.test': ['new-fold', 'remote-fold'] },
      categoryPins: { 'https://r.test': ['new-pin', 'remote-pin'] },
      taskbarPins: [groupPin],
    }));
  });

  it('does not adopt account B edits on account C after B’s first GET fails', async () => {
    authUser = { id: 'account-b', accountType: 'central' };
    const m = await load();
    vi.useFakeTimers();
    api.get.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(encrypted(document({
      collapsed: { 'https://r.test': ['for-c'] },
    })));

    await m.hydrateSidebarLayoutFromCentral();
    expect(m.useSidebarLayoutStore.getState().ownerId).toBe('account-b');
    m.useSidebarLayoutStore.getState().toggleCollapsed('https://r.test', 'for-b');
    m.useSidebarLayoutStore.getState().setCategoryPinned('https://r.test', 'b-pin', true);
    m.usePinnedStore.getState().addPin(channelPin);
    authUser = { id: 'account-c', accountType: 'central' };
    await m.hydrateSidebarLayoutFromCentral();

    expect(m.useSidebarLayoutStore.getState().ownerId).toBe('account-c');
    expect(m.useSidebarLayoutStore.getState().collapsedCategories).toEqual({ 'https://r.test|for-c': true });
    expect(m.useSidebarLayoutStore.getState().categoryPins).toEqual({});
    expect(m.usePinnedStore.getState().pinnedItems).toEqual([]);
    expect(api.put).not.toHaveBeenCalled();
  });

  it('ignores a stale GET from the previous account', async () => {
    const m = await load();
    let resolveFirst!: (value: ReturnType<typeof encrypted>) => void;
    const firstGet = new Promise<ReturnType<typeof encrypted>>(resolve => { resolveFirst = resolve; });
    api.get.mockImplementationOnce(() => firstGet).mockResolvedValueOnce(encrypted(document({
      collapsed: { 'https://r.test': ['for-b'] },
    }), 1));

    const hydrateA = m.hydrateSidebarLayoutFromCentral();
    authUser = { id: 'u2', accountType: 'central' };
    await m.hydrateSidebarLayoutFromCentral();
    resolveFirst(encrypted(document({ collapsed: { 'https://r.test': ['for-a'] } }), 1));
    await hydrateA;

    expect(m.useSidebarLayoutStore.getState().ownerId).toBe('u2');
    expect(m.useSidebarLayoutStore.getState().collapsedCategories).toEqual({ 'https://r.test|for-b': true });
    expect(api.put).not.toHaveBeenCalled();
  });

  it('does not contact Central for a local account', async () => {
    authUser = { id: 'local1', accountType: 'local' };
    const m = await load();
    await m.hydrateSidebarLayoutFromCentral();
    expect(api.get).not.toHaveBeenCalled();
  });
});
