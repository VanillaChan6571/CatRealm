jest.mock('@/stores/authStore', () => ({ useAuthStore: { getState: () => mockAuth } }));
jest.mock('@/lib/api', () => ({
  createAuthenticatedApi: () => ({
    get: (...args: unknown[]) => mockGet(...args),
    put: (...args: unknown[]) => mockPut(...args),
  }),
  createApi: () => ({
    get: (...args: unknown[]) => mockGet(...args),
    put: (...args: unknown[]) => mockPut(...args),
  }),
}));
jest.mock('@/stores/serverStore', () => ({ useServerStore: { getState: () => mockServerState } }));
jest.mock('@/lib/realmContentPrefs', () => ({ forgetRealmContentPrefsSync: jest.fn() }));

import { invalidateAccountSession } from '@/lib/accountSession';
import { useContentSocialStore } from '../contentSocialStore';

const PATH = '/api/profile/content-social-preferences';
const aPrefs = { allowNsfw: true, nsfwLewds: true, nsfwBlood: true, nsfwGore: true, dmFilter: 'all', frEveryone: true };
const bPrefs = { allowNsfw: false, nsfwLewds: false, nsfwBlood: false, nsfwGore: false, dmFilter: 'none', frEveryone: false };

let mockAuth: { user: { id: string; accountType: string }; token: string; syncKey: string };
const mockGet = jest.fn();
const mockPut = jest.fn();
const mockSetActiveServer = jest.fn(async (_id: string) => {});
const mockServerState = {
  activeServerId: null as string | null,
  byId: (id: string) => id === 'https://realm.invalid'
    ? { id, url: id, token: 'realm-token' } : null,
  setActiveServer: (id: string) => mockSetActiveServer(id),
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

beforeEach(() => {
  jest.clearAllMocks();
  invalidateAccountSession();
  mockAuth = { user: { id: 'A', accountType: 'central' }, token: 'token-A', syncKey: 'key-A' };
  useContentSocialStore.getState().reset();
  mockServerState.activeServerId = null;
  mockPut.mockResolvedValue({ data: {} });
});

test('an old account load cannot replace the new account preferences or its full-record PUT', async () => {
  const oldLoad = deferred<{ data: typeof aPrefs }>();
  mockGet.mockImplementationOnce(() => oldLoad.promise).mockResolvedValueOnce({ data: bPrefs });

  const loadingA = useContentSocialStore.getState().loadPrefs();
  mockAuth = { user: { id: 'B', accountType: 'central' }, token: 'token-B', syncKey: 'key-B' };
  invalidateAccountSession();
  useContentSocialStore.getState().reset();
  await useContentSocialStore.getState().loadPrefs();
  oldLoad.resolve({ data: aPrefs });
  await loadingA;

  expect(useContentSocialStore.getState()).toMatchObject({ allowNsfw: false, serverPrefs: bPrefs, loaded: true });
  await useContentSocialStore.getState().savePrefs({ nsfwGore: true });
  expect(mockPut).toHaveBeenCalledWith(PATH, { ...bPrefs, nsfwGore: true });
});

test('a completed old-account save cannot write its response into the new account store', async () => {
  useContentSocialStore.setState({ ...aPrefs, serverPrefs: aPrefs, loaded: true });
  const oldSave = deferred<{ data: typeof aPrefs }>();
  mockPut.mockImplementationOnce(() => oldSave.promise);
  const savingA = useContentSocialStore.getState().savePrefs({ allowNsfw: false });

  mockAuth = { user: { id: 'B', accountType: 'central' }, token: 'token-B', syncKey: 'key-B' };
  invalidateAccountSession();
  useContentSocialStore.getState().reset();
  oldSave.resolve({ data: aPrefs });
  await savingA;

  expect(useContentSocialStore.getState()).toMatchObject({ allowNsfw: false, serverPrefs: {}, loaded: false });
});

test('saving a Central preference reopens the active Realm through its fail-closed verifier', async () => {
  mockServerState.activeServerId = 'https://realm.invalid';
  mockGet.mockResolvedValueOnce({ data: bPrefs });
  await useContentSocialStore.getState().loadPrefs();

  await useContentSocialStore.getState().savePrefs({ allowNsfw: true });

  expect(mockPut).toHaveBeenCalledTimes(1);
  expect(mockPut).toHaveBeenCalledWith(PATH, { ...bPrefs, allowNsfw: true });
  expect(mockSetActiveServer).toHaveBeenCalledWith('https://realm.invalid');
});
