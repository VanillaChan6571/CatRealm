jest.mock('@/stores/authStore', () => ({ useAuthStore: { getState: () => mockAuth } }));
jest.mock('@/lib/api', () => ({
  AUTH_BASE: 'https://central.invalid',
  createAuthenticatedApi: () => ({
    get: (...args: unknown[]) => mockCentralGet(...args),
    post: (...args: unknown[]) => mockCentralPost(...args),
  }),
  setActiveServerGetter: jest.fn(),
  confirmOrExpireCentralSession: jest.fn(),
}));
jest.mock('@/lib/debugLog', () => ({ debugLog: jest.fn() }));
jest.mock('@react-native-async-storage/async-storage', () => ({ multiSet: jest.fn(async () => {}), getItem: jest.fn(async () => null), setItem: jest.fn(async () => {}) }));
jest.mock('@/lib/guardedServerSync', () => ({ syncGuardedServerList: (...args: unknown[]) => mockSync(...args), readServerList: (...args: unknown[]) => mockReadServerList(...args) }));
jest.mock('axios', () => {
  const api = {
    get: (...args: unknown[]) => mockGet(...args),
    post: (...args: unknown[]) => mockPost(...args),
    put: (...args: unknown[]) => mockPut(...args),
    isAxiosError: (error: { isAxiosError?: boolean }) => !!error?.isAxiosError,
  };
  return { __esModule: true, default: api, ...api };
});

import { cancelPendingServerSync, normalizeServerUrl, useServerStore } from '../serverStore';
import { invalidateAccountSession } from '@/lib/accountSession';
import { forgetRealmContentPrefsSync } from '@/lib/realmContentPrefs';

let mockAuth: { user: { id: string; accountType: string; avatar?: string | null; banner?: string | null } | null; token: string | null; syncKey: string | null };
const mockSync = jest.fn(async (..._args: unknown[]) => true);
const mockGet = jest.fn();
const mockPost = jest.fn();
const mockPut = jest.fn();
const mockCentralPost = jest.fn();
const mockCentralGet = jest.fn();
const mockReadServerList = jest.fn();
const httpError = (status: number | null, data?: unknown) => Object.assign(new Error('http'), { isAxiosError: true, response: status ? { status, data } : undefined });
const REALM = 'https://realm.invalid';

beforeEach(() => {
  jest.useFakeTimers();
  jest.clearAllMocks();
  cancelPendingServerSync();
  invalidateAccountSession();
  mockAuth = { user: { id: 'A', accountType: 'central', avatar: null, banner: null }, token: 'central-token', syncKey: 'key-A' };
  forgetRealmContentPrefsSync();
  useServerStore.setState({
    servers: [], rawSyncedServers: [{ name: 'Old', url: 'https://old.invalid', token: 't' }],
    serverLayout: [{ type: 'server', url: 'https://old.invalid' }], serverFolders: [], activeServerId: null,
    channels: {}, realmChannelSyncPending: null, realmChannelSyncFailed: null,
  });
  mockGet.mockImplementation(async (url: string) => {
    if (url === `${REALM}/api/server`) return { data: { name: 'Cozy Realm', serverIcon: '/uploads/icon.png', userCount: 12 } };
    if (url === `${REALM}/api/server/identity`) return { data: { realmInstanceId: 'r1', realmKeyFingerprint: 'fp' } };
    if (url === `${REALM}/api/profile/me`) return { data: {} };
    throw httpError(404);
  });
  mockPost.mockImplementation(async (url: string) => {
    if (url === `${REALM}/api/auth/central`) return { data: { token: 'realm-token' } };
    return { data: {} };
  });
  mockCentralPost.mockResolvedValue({ data: { token: 'realm-assertion', audience: REALM } });
  mockCentralGet.mockResolvedValue({ data: { allowNsfw: false, nsfwLewds: false, nsfwBlood: false, nsfwGore: false } });
  mockPut.mockResolvedValue({ data: {} });
  mockReadServerList.mockResolvedValue({ servers: [{ url: REALM, name: 'Cozy Realm', token: 'old-realm-token' }] });
});
afterEach(() => { cancelPendingServerSync(); jest.useRealTimers(); });

test('addresses are normalised the way desktop stores them', () => {
  expect(normalizeServerUrl(' realm.invalid/ ')).toBe('https://realm.invalid');
  expect(normalizeServerUrl('http://lan.invalid:3000//')).toBe('http://lan.invalid:3000');
  expect(normalizeServerUrl('   ')).toBe('');
});

test('joining exchanges a realm assertion and never sends the Central session to the realm', async () => {
  const id = await useServerStore.getState().addServer('realm.invalid', { inviteCode: 'CODE1' });
  expect(id).toBe(REALM);
  expect(mockCentralPost).toHaveBeenCalledWith('/api/login/realm-assertion', { serverUrl: REALM });
  expect(mockPost).toHaveBeenCalledWith(`${REALM}/api/auth/central`, { token: 'realm-assertion', inviteCode: 'CODE1' }, expect.anything());
  const state = useServerStore.getState();
  // Same shape as realms loaded from Central: ServerIcon resolves the relative
  // icon against the realm URL; the synced entry carries the absolute one (desktop parity).
  expect(state.servers.find((s) => s.id === REALM)).toMatchObject({ name: 'Cozy Realm', token: 'realm-token', iconUrl: '/uploads/icon.png' });
  expect(state.rawSyncedServers.find((e) => e.url === REALM)?.icon).toBe(`${REALM}/uploads/icon.png`);
  expect(state.serverLayout).toEqual([{ type: 'server', url: 'https://old.invalid' }, { type: 'server', url: REALM }]);
  expect(state.activeServerId).toBe(REALM);
  // The new realm reaches Central with the existing ones, through the guarded sync.
  jest.advanceTimersByTime(2000);
  for (let i = 0; i < 5; i++) await Promise.resolve();
  expect(mockSync).toHaveBeenCalledTimes(1);
  const payload = mockSync.mock.calls[0][1] as { servers: { url: string; token: string }[] };
  expect(payload.servers.map((s) => s.url)).toEqual(['https://old.invalid', REALM]);
  expect(payload.servers[1].token).toBe('realm-token');
  // Realm identity is checked like any other synced realm.
  expect(mockGet).toHaveBeenCalledWith(`${REALM}/api/server/identity`, expect.anything());
});

test.each([true, false])('joining copies Central allowNsfw=%s before adding the Realm', async (allowNsfw) => {
  const preferences = { allowNsfw, nsfwLewds: true, nsfwBlood: false, nsfwGore: false, dmFilter: 'none' };
  mockCentralGet.mockResolvedValueOnce({ data: preferences });
  mockPut.mockImplementationOnce(async () => {
    expect(useServerStore.getState().servers).toEqual([]);
    return { data: preferences };
  });

  await useServerStore.getState().addServer(REALM);

  expect(mockCentralGet).toHaveBeenCalledWith('/api/profile/content-social-preferences');
  expect(mockPut).toHaveBeenCalledWith(
    `${REALM}/api/profile/content-social-preferences`,
    preferences,
    { headers: { Authorization: 'Bearer realm-token', 'X-CatRealm-Client': 'mobile' }, timeout: 10_000 },
  );
  expect(useServerStore.getState().activeServerId).toBe(REALM);
});

test('joining survives a Central access token refresh within the same session', async () => {
  const token = (version: number) => `header.${btoa(JSON.stringify({ sid: 'same-session', version }))}.signature`;
  mockAuth.token = token(1);
  mockGet.mockImplementation(async (url: string) => {
    if (url === `${REALM}/api/server`) {
      mockAuth.token = token(2);
      return { data: { name: 'Cozy Realm' } };
    }
    if (url === `${REALM}/api/server/identity`) return { data: { realmInstanceId: 'r1', realmKeyFingerprint: 'fp' } };
    if (url === `${REALM}/api/profile/me`) return { data: {} };
    if (url === `${REALM}/api/channels`) return { data: [] };
    throw httpError(404);
  });

  await expect(useServerStore.getState().addServer(REALM)).resolves.toBe(REALM);
  expect(mockPut).toHaveBeenCalledWith(`${REALM}/api/profile/content-social-preferences`, expect.anything(), expect.anything());
});

const flushAsync = async () => {
  for (let i = 0; i < 30; i += 1) await Promise.resolve();
};

test('opening a Realm with an old NSFW setting copies Central\'s and reloads its channels', async () => {
  useServerStore.setState({ servers: [{ id: REALM, name: 'Cozy', url: REALM, token: 't', membersOnline: 0, unread: 0, mention: 0 }] });
  mockCentralGet.mockResolvedValue({ data: { allowNsfw: true, nsfwLewds: true, nsfwBlood: false, nsfwGore: false, dmFilter: 'none' } });
  mockGet.mockImplementation(async (url: string) => {
    if (url === `${REALM}/api/profile/content-social-preferences`) {
      return { data: { allowNsfw: false, nsfwLewds: false, nsfwBlood: false, nsfwGore: false, dmFilter: 'all' } };
    }
    if (url === `${REALM}/api/channels`) return { data: [{ id: 'nsfw-room', name: 'after-dark', nsfw: 1 }] };
    throw httpError(404);
  });

  await useServerStore.getState().setActiveServer(REALM);
  await flushAsync();

  // Only the NSFW values change; the Realm keeps its own DM setting.
  expect(mockPut).toHaveBeenCalledWith(
    `${REALM}/api/profile/content-social-preferences`,
    { allowNsfw: true, nsfwLewds: true, nsfwBlood: false, nsfwGore: false, dmFilter: 'all' },
    { headers: { Authorization: 'Bearer t', 'X-CatRealm-Client': 'mobile' }, timeout: 10_000 },
  );
  expect(useServerStore.getState().channels[REALM]).toEqual([{ id: 'nsfw-room', name: 'after-dark', nsfw: 1 }]);

  // Opening it again still checks the Realm, in case another device changed it.
  mockGet.mockClear();
  mockPut.mockClear();
  mockGet.mockImplementation(async (url: string) => {
    if (url === `${REALM}/api/profile/content-social-preferences`) {
      return { data: { allowNsfw: true, nsfwLewds: true, nsfwBlood: false, nsfwGore: false, dmFilter: 'all' } };
    }
    if (url === `${REALM}/api/channels`) return { data: [{ id: 'nsfw-room', name: 'after-dark', nsfw: 1 }] };
    throw httpError(404);
  });
  await useServerStore.getState().setActiveServer(REALM);
  await flushAsync();
  expect(mockGet).toHaveBeenCalledWith(`${REALM}/api/profile/content-social-preferences`, expect.anything());
  expect(mockGet).toHaveBeenCalledWith(`${REALM}/api/channels`, expect.anything());
  expect(mockPut).not.toHaveBeenCalled();
});

test('opening a Realm whose NSFW setting already matches Central changes nothing', async () => {
  useServerStore.setState({ servers: [{ id: REALM, name: 'Cozy', url: REALM, token: 't', membersOnline: 0, unread: 0, mention: 0 }] });
  mockGet.mockImplementation(async (url: string) => {
    if (url === `${REALM}/api/profile/content-social-preferences`) return { data: { allowNsfw: false, dmFilter: 'all' } };
    if (url === `${REALM}/api/channels`) return { data: [] };
    throw httpError(404);
  });

  await useServerStore.getState().setActiveServer(REALM);
  await flushAsync();

  expect(mockGet).toHaveBeenCalledWith(`${REALM}/api/profile/content-social-preferences`, expect.anything());
  expect(mockPut).not.toHaveBeenCalled();
  // The cached channel list may have been filtered before another device
  // repaired the Realm row, so refresh it even when the preferences match.
  expect(mockGet).toHaveBeenCalledWith(`${REALM}/api/channels`, expect.anything());
});

test('opening waits for NSFW repair before it loads channels', async () => {
  useServerStore.setState({ servers: [{ id: REALM, name: 'Cozy', url: REALM, token: 't', membersOnline: 0, unread: 0, mention: 0 }] });
  useServerStore.getState().setChannels(REALM, [{
    id: 'stale-room', name: 'stale', description: null, type: 'basic', position: 0, created_at: 0, nsfw: 0,
  }]);
  mockCentralGet.mockResolvedValue({ data: { allowNsfw: true, nsfwLewds: false, nsfwBlood: false, nsfwGore: false } });
  mockGet.mockImplementation(async (url: string) => {
    if (url === `${REALM}/api/profile/content-social-preferences`) return { data: { allowNsfw: false } };
    if (url === `${REALM}/api/channels`) return { data: [{ id: 'nsfw-room', name: 'after-dark', nsfw: 1 }] };
    throw httpError(404);
  });
  let finishPut: (value: { data: object }) => void = () => { throw new Error('Preference PUT was not started'); };
  mockPut.mockImplementationOnce(() => new Promise((resolve) => { finishPut = resolve; }));

  const opening = useServerStore.getState().setActiveServer(REALM);
  await flushAsync();
  expect(mockPut).toHaveBeenCalledWith(`${REALM}/api/profile/content-social-preferences`, expect.anything(), expect.anything());
  expect(mockGet).not.toHaveBeenCalledWith(`${REALM}/api/channels`, expect.anything());
  expect(useServerStore.getState().realmChannelSyncPending).toBe(REALM);
  expect(useServerStore.getState().channels[REALM]).toEqual([]);

  finishPut({ data: {} });
  await opening;
  expect(useServerStore.getState().realmChannelSyncPending).toBeNull();
  expect(mockGet).toHaveBeenCalledWith(`${REALM}/api/channels`, expect.anything());
  expect(useServerStore.getState().channels[REALM]).toEqual([{ id: 'nsfw-room', name: 'after-dark', nsfw: 1 }]);
});

test('a failed Central preference read blocks cached channels and retries before reconnecting', async () => {
  useServerStore.setState({ servers: [{ id: REALM, name: 'Cozy', url: REALM, token: 't', membersOnline: 0, unread: 0, mention: 0 }] });
  useServerStore.getState().setChannels(REALM, [{
    id: 'stale-room', name: 'stale', description: null, type: 'basic', position: 0, created_at: 0, nsfw: 1,
  }]);
  mockCentralGet.mockRejectedValueOnce(new Error('Central offline'));

  await useServerStore.getState().setActiveServer(REALM);

  expect(useServerStore.getState().channels[REALM]).toEqual([]);
  expect(useServerStore.getState().realmChannelSyncPending).toBeNull();
  expect(useServerStore.getState().realmChannelSyncFailed).toBe(REALM);
  expect(mockGet).not.toHaveBeenCalledWith(`${REALM}/api/channels`, expect.anything());
  useServerStore.getState().setChannels(REALM, [{
    id: 'socket-room', name: 'socket', description: null, type: 'basic', position: 0, created_at: 0, nsfw: 1,
  }]);
  expect(useServerStore.getState().channels[REALM]).toEqual([]);

  mockGet.mockImplementation(async (url: string) => {
    if (url === `${REALM}/api/profile/content-social-preferences`) return { data: { allowNsfw: false } };
    if (url === `${REALM}/api/channels`) return { data: [{ id: 'fresh-room', name: 'fresh', nsfw: 0 }] };
    throw httpError(404);
  });
  await useServerStore.getState().setActiveServer(REALM);
  expect(useServerStore.getState().realmChannelSyncFailed).toBeNull();
  expect(useServerStore.getState().channels[REALM]).toEqual([{ id: 'fresh-room', name: 'fresh', nsfw: 0 }]);
});

test('a slower old Realm selection cannot replace the newer channel list', async () => {
  const other = 'https://other.invalid';
  useServerStore.setState({ servers: [
    { id: REALM, name: 'Cozy', url: REALM, token: 't', membersOnline: 0, unread: 0, mention: 0 },
    { id: other, name: 'Other', url: other, token: 'u', membersOnline: 0, unread: 0, mention: 0 },
  ] });
  mockCentralGet.mockResolvedValue({ data: { allowNsfw: true } });
  mockGet.mockImplementation(async (url: string) => {
    if (url.endsWith('/api/profile/content-social-preferences')) return { data: { allowNsfw: false } };
    if (url === `${other}/api/channels`) return { data: [{ id: 'other-room', name: 'other', nsfw: 1 }] };
    if (url === `${REALM}/api/channels`) return { data: [{ id: 'old-room', name: 'old', nsfw: 1 }] };
    throw httpError(404);
  });
  let finishOldPut: (value: { data: object }) => void = () => { throw new Error('Old PUT was not started'); };
  mockPut.mockImplementation((url: string) => url.startsWith(REALM)
    ? new Promise((resolve) => { finishOldPut = resolve; })
    : Promise.resolve({ data: {} }));

  const oldOpening = useServerStore.getState().setActiveServer(REALM);
  await flushAsync();
  const newOpening = useServerStore.getState().setActiveServer(other);
  await newOpening;
  expect(useServerStore.getState().activeServerId).toBe(other);
  expect(useServerStore.getState().channels[other]).toEqual([{ id: 'other-room', name: 'other', nsfw: 1 }]);

  finishOldPut({ data: {} });
  await oldOpening;
  expect(useServerStore.getState().activeServerId).toBe(other);
  expect(useServerStore.getState().channels[REALM]).toEqual([]);
  expect(useServerStore.getState().realmChannelSyncPending).toBeNull();
});

test('a failed preference copy leaves the new Realm unopened so its channels cannot use stale settings', async () => {
  mockPut.mockRejectedValueOnce(new Error('Realm temporarily unavailable'));

  await expect(useServerStore.getState().addServer(REALM))
    .rejects.toThrow('Could not save Content & Social preferences to this Realm. Try joining again.');
  expect(useServerStore.getState().servers).toEqual([]);
  expect(useServerStore.getState().activeServerId).toBeNull();
  expect(useServerStore.getState().rawSyncedServers.map((entry) => entry.url)).toEqual(['https://old.invalid']);
});

test('Central accounts reject insecure realm addresses before exchanging credentials', async () => {
  mockGet.mockResolvedValueOnce({ data: { name: 'Insecure Realm' } });
  await expect(useServerStore.getState().addServer('http://realm.invalid')).rejects.toThrow('public HTTPS address');
  expect(mockCentralPost).not.toHaveBeenCalled();
  expect(mockPost).not.toHaveBeenCalled();
});

test('a mismatched Central assertion never reaches a realm', async () => {
  mockCentralPost.mockResolvedValueOnce({ data: { token: 'wrong-audience', audience: 'https://other.invalid' } });
  await expect(useServerStore.getState().addServer(REALM)).rejects.toThrow('Invalid realm authorization response');
  expect(mockPost).not.toHaveBeenCalled();
});

test('synced realms refresh with audience-bound assertions instead of the Central session', async () => {
  await useServerStore.getState().fetchServersForCentral();
  expect(mockCentralPost).toHaveBeenCalledWith('/api/login/realm-assertion', { serverUrl: REALM });
  expect(mockPost).toHaveBeenCalledWith(`${REALM}/api/auth/central`, { token: 'realm-assertion' }, expect.anything());
  expect(useServerStore.getState().servers[0].token).toBe('realm-token');
});

test('startup repairs NSFW preferences when the saved active Realm is unchanged', async () => {
  useServerStore.setState({ activeServerId: REALM });
  mockCentralGet.mockResolvedValue({ data: { allowNsfw: true, nsfwLewds: false, nsfwBlood: false, nsfwGore: false } });
  mockGet.mockImplementation(async (url: string) => {
    if (url === `${REALM}/api/profile/content-social-preferences`) return { data: { allowNsfw: false } };
    if (url === `${REALM}/api/channels`) return { data: [{ id: 'nsfw-room', name: 'after-dark', nsfw: 1 }] };
    if (url === `${REALM}/api/server/identity`) return { data: { realmInstanceId: 'r1', realmKeyFingerprint: 'fp' } };
    throw httpError(404);
  });

  await useServerStore.getState().fetchServersForCentral();

  expect(mockPut).toHaveBeenCalledWith(`${REALM}/api/profile/content-social-preferences`, expect.objectContaining({ allowNsfw: true }), expect.anything());
  expect(useServerStore.getState().channels[REALM]).toEqual([{ id: 'nsfw-room', name: 'after-dark', nsfw: 1 }]);
});

test('an expired Realm credential is replaced using a fresh scoped Central assertion', async () => {
  useServerStore.setState({
    servers: [{ id: REALM, name: 'Cozy', url: REALM, token: 'expired-realm-token', membersOnline: 0, unread: 0, mention: 0 }],
    rawSyncedServers: [{ url: `${REALM}/`, name: 'Cozy', token: 'expired-realm-token' }],
  });
  mockPost.mockResolvedValueOnce({ data: { token: 'fresh-realm-token' } });
  const refreshed = await useServerStore.getState().refreshCentralRealmToken(REALM);
  expect(refreshed).toBe('fresh-realm-token');
  expect(mockCentralPost).toHaveBeenCalledWith('/api/login/realm-assertion', { serverUrl: REALM });
  expect(mockPost).toHaveBeenCalledWith(`${REALM}/api/auth/central`, { token: 'realm-assertion' }, expect.anything());
  expect(useServerStore.getState().servers[0].token).toBe('fresh-realm-token');
  expect(useServerStore.getState().rawSyncedServers[0].token).toBe('fresh-realm-token');
});

test('Central revocation or an account switch cannot refresh a Realm credential', async () => {
  useServerStore.setState({
    servers: [{ id: REALM, name: 'Cozy', url: REALM, token: 'bounded-token', membersOnline: 0, unread: 0, mention: 0 }],
  });
  mockCentralPost.mockRejectedValueOnce(httpError(401));
  expect(await useServerStore.getState().refreshCentralRealmToken(REALM)).toBeNull();
  expect(mockPost).not.toHaveBeenCalled();
  expect(useServerStore.getState().servers[0].token).toBe('bounded-token');

  mockCentralPost.mockImplementationOnce(async () => {
    mockAuth = { user: { id: 'B', accountType: 'central' }, token: 'token-B', syncKey: 'key-B' };
    return { data: { token: 'realm-assertion', audience: REALM } };
  });
  expect(await useServerStore.getState().refreshCentralRealmToken(REALM)).toBeNull();
  expect(mockPost).not.toHaveBeenCalled();
  expect(useServerStore.getState().servers[0].token).toBe('bounded-token');
});

test('a stale refresh cannot block a new session for the same Central account', async () => {
  useServerStore.setState({
    servers: [{ id: REALM, name: 'Cozy', url: REALM, token: 'old-token', membersOnline: 0, unread: 0, mention: 0 }],
  });
  let finishOldAssertion!: (value: { data: { token: string; audience: string } }) => void;
  mockCentralPost.mockImplementationOnce(() => new Promise((resolve) => { finishOldAssertion = resolve; }));
  const stale = useServerStore.getState().refreshCentralRealmToken(REALM);

  invalidateAccountSession();
  mockCentralPost.mockResolvedValueOnce({ data: { token: 'new-assertion', audience: REALM } });
  mockPost.mockResolvedValueOnce({ data: { token: 'new-session-realm-token' } });
  const fresh = useServerStore.getState().refreshCentralRealmToken(REALM);
  finishOldAssertion({ data: { token: 'old-assertion', audience: REALM } });

  expect(await stale).toBeNull();
  expect(await fresh).toBe('new-session-realm-token');
  expect(mockCentralPost).toHaveBeenCalledTimes(2);
  expect(mockPost).toHaveBeenCalledTimes(1);
  expect(useServerStore.getState().servers[0].token).toBe('new-session-realm-token');
});

test('a realm already in the list is just opened', async () => {
  useServerStore.setState({ servers: [{ id: REALM, name: 'Cozy', url: REALM, token: 't', membersOnline: 0, unread: 0, mention: 0 }] });
  await useServerStore.getState().addServer(`${REALM}/`);
  expect(mockGet).not.toHaveBeenCalledWith(`${REALM}/api/server`, expect.anything());
  expect(mockPost).not.toHaveBeenCalled();
  expect(useServerStore.getState().activeServerId).toBe(REALM);
});

test.each([
  ['a removal', { error: 'You were removed from this server' }, 'You were removed from this server.'],
  ['a decentralized-only realm', {}, 'This server is decentralized only. Sign in to it directly with a local account.'],
  ['a custom refusal', { error: 'Invite required' }, 'Invite required'],
])('a 403 from %s is explained and nothing is added', async (_label, data, message) => {
  mockPost.mockRejectedValueOnce(httpError(403, data));
  await expect(useServerStore.getState().addServer(REALM)).rejects.toThrow(message);
  expect(useServerStore.getState().servers).toEqual([]);
  expect(useServerStore.getState().rawSyncedServers).toHaveLength(1);
});

test('an unreachable address says so, and plain http is called out on iOS', async () => {
  mockGet.mockRejectedValue(httpError(null));
  await expect(useServerStore.getState().addServer('https://down.invalid')).rejects.toThrow('Could not reach this server');
  await expect(useServerStore.getState().addServer('http://lan.invalid')).rejects.toThrow('secure (https)');
});

test('local accounts cannot add servers', async () => {
  mockAuth = { user: { id: 'L', accountType: 'local' }, token: 'x', syncKey: null };
  await expect(useServerStore.getState().addServer(REALM)).rejects.toThrow('Central account');
  expect(mockGet).not.toHaveBeenCalled();
});

test('switching accounts mid-join adds nothing', async () => {
  mockPost.mockImplementationOnce(async () => {
    mockAuth = { user: { id: 'B', accountType: 'central' }, token: 'token-B', syncKey: 'key-B' };
    return { data: { token: 'realm-token' } };
  });
  await expect(useServerStore.getState().addServer(REALM)).rejects.toThrow('account changed');
  expect(useServerStore.getState().servers).toEqual([]);
});
