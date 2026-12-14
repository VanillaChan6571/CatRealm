jest.mock('@/lib/api', () => ({
  createAuthenticatedApi: () => ({
    get: (...args: unknown[]) => mockCentralGet(...args),
    put: (...args: unknown[]) => mockCentralPut(...args),
  }),
  createApi: (...args: unknown[]) => {
    mockCreateApi(...args);
    return {
      get: (...request: unknown[]) => mockRealmGet(...request),
      put: (...request: unknown[]) => mockRealmPut(...request),
    };
  },
}));
jest.mock('@/stores/authStore', () => ({ useAuthStore: { getState: () => mockAuth } }));
jest.mock('@/stores/serverStore', () => ({ useServerStore: { getState: () => mockServerStore } }));
jest.mock('@/lib/accountSession', () => ({
  captureAccountSession: () => ({ ...mockAuth, isCurrent: () => mockSessionCurrent, isSameSession: () => mockSessionCurrent }),
}));

import { useContentSocialStore } from '../contentSocialStore';

const mockCentralGet = jest.fn();
const mockCentralPut = jest.fn();
const mockRealmGet = jest.fn();
const mockRealmPut = jest.fn();
const mockCreateApi = jest.fn();
const mockSetChannels = jest.fn();
const mockSetActiveServer = jest.fn();
let mockAuth: { user: { accountType: string }; serverUrl: string };
let mockSessionCurrent: boolean;
let mockServerStore: {
  activeServerId: string;
  byId: (id: string) => { id: string; url: string; token: string };
  setChannels: typeof mockSetChannels;
  setActiveServer: typeof mockSetActiveServer;
  realmChannelSyncFailed: string | null;
};

beforeEach(() => {
  jest.clearAllMocks();
  mockAuth = { user: { accountType: 'central' }, serverUrl: 'https://realm.invalid' };
  mockSessionCurrent = true;
  mockServerStore = {
    activeServerId: 'https://realm.invalid',
    byId: () => ({ id: 'https://realm.invalid', url: 'https://realm.invalid', token: 'realm-token' }),
    setChannels: mockSetChannels,
    setActiveServer: mockSetActiveServer,
    realmChannelSyncFailed: null,
  };
  useContentSocialStore.setState({
    allowNsfw: false, nsfwLewds: false, nsfwBlood: false, nsfwGore: false,
    serverPrefs: { allowNsfw: false, dmFilter: 'none' }, loaded: true,
  });
  mockCentralPut.mockResolvedValue({ data: { allowNsfw: true, dmFilter: 'none' } });
  mockRealmPut.mockResolvedValue({ data: {} });
  mockRealmGet.mockResolvedValue({ data: [{ id: 'nsfw-channel', name: 'NSFW', nsfw: 1 }] });
  mockSetActiveServer.mockResolvedValue(undefined);
});

test('Central saves invoke the active Realm verifier before the save completes', async () => {
  let finishVerification!: () => void;
  mockSetActiveServer.mockImplementationOnce(() => new Promise<void>((resolve) => { finishVerification = resolve; }));

  const saving = useContentSocialStore.getState().savePrefs({ allowNsfw: true });
  await Promise.resolve();
  await Promise.resolve();
  expect(mockCentralPut).toHaveBeenCalledWith('/api/profile/content-social-preferences', expect.objectContaining({ allowNsfw: true }));
  expect(mockSetActiveServer).toHaveBeenCalledWith('https://realm.invalid');
  expect(mockRealmPut).not.toHaveBeenCalled();
  expect(mockRealmGet).not.toHaveBeenCalled();

  finishVerification();
  await saving;
  expect(mockCreateApi).not.toHaveBeenCalled();
});

test('a failed Realm verification does not roll back a preference already saved on Central', async () => {
  mockSetActiveServer.mockImplementationOnce(async (id: string) => { mockServerStore.realmChannelSyncFailed = id; });

  await useContentSocialStore.getState().savePrefs({ allowNsfw: true });

  expect(useContentSocialStore.getState().allowNsfw).toBe(true);
  expect(useContentSocialStore.getState().serverPrefs.allowNsfw).toBe(true);
  expect(mockServerStore.realmChannelSyncFailed).toBe('https://realm.invalid');
  expect(mockRealmGet).not.toHaveBeenCalled();
  expect(mockSetChannels).not.toHaveBeenCalled();
});

test('local accounts refresh channels after their direct Realm preference save', async () => {
  mockAuth = { user: { accountType: 'local' }, serverUrl: 'https://realm.invalid' };
  mockServerStore.byId = () => ({ id: 'https://realm.invalid', url: 'https://realm.invalid', token: '' });

  await useContentSocialStore.getState().savePrefs({ allowNsfw: true });

  expect(mockCentralPut).not.toHaveBeenCalled();
  expect(mockRealmPut).toHaveBeenCalledTimes(1);
  expect(mockRealmGet).toHaveBeenCalledWith('/api/channels');
  expect(mockSetChannels).toHaveBeenCalledTimes(1);
});

test('a completed channel fetch from an old session cannot replace the new account channel list', async () => {
  mockAuth = { user: { accountType: 'local' }, serverUrl: 'https://realm.invalid' };
  let finishChannels!: (value: { data: object[] }) => void;
  mockRealmGet.mockImplementationOnce(() => new Promise((resolve) => { finishChannels = resolve; }));

  const saving = useContentSocialStore.getState().savePrefs({ allowNsfw: true });
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
  mockSessionCurrent = false;
  finishChannels({ data: [{ id: 'old-account-channel' }] });
  await saving;

  expect(mockSetChannels).not.toHaveBeenCalled();
});
