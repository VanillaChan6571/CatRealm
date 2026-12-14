const mockIo = jest.fn();
const mockApiGet = jest.fn();
const mockAuth = { user: { id: 'alice', accountType: 'central' }, token: 'central-token', serverUrl: 'https://central.invalid' };
const REALM = 'https://realm.invalid';
const mockRealmState = {
  activeServerId: REALM,
  realmChannelSyncPending: null as string | null,
  realmChannelSyncFailed: null as string | null,
  byId: (id: string) => id === REALM ? { id: REALM, url: REALM, token: 'realm-token' } : undefined,
};

jest.mock('socket.io-client', () => ({ io: (...args: unknown[]) => mockIo(...args) }));
jest.mock('@/lib/api', () => ({ AUTH_BASE: 'https://central.invalid', createApi: () => ({ get: (...args: unknown[]) => mockApiGet(...args) }) }));
jest.mock('@/lib/centralDeviceCredentials', () => ({ getCentralDeviceHeadersForUser: jest.fn(async () => ({})) }));
jest.mock('@/stores/authStore', () => ({ useAuthStore: { getState: () => mockAuth } }));
jest.mock('@/stores/serverStore', () => ({ useServerStore: { getState: () => mockRealmState } }));
jest.mock('@/lib/debugLog', () => ({ debugLog: jest.fn() }));

import { connectSocket, disconnectSocket, getSocket } from '@/lib/socket';
import { invalidateAccountSession } from '@/lib/accountSession';
import { useMessageStore } from '../messageStore';

function newSocket() {
  return { connected: true, auth: {}, emit: jest.fn(), connect: jest.fn(), disconnect: jest.fn() };
}

beforeEach(() => {
  disconnectSocket();
  jest.clearAllMocks();
  mockRealmState.realmChannelSyncPending = null;
  mockRealmState.realmChannelSyncFailed = null;
  useMessageStore.getState().reset();
});

test('a disconnected Realm never falls back to the remaining Central DM socket', () => {
  const central = newSocket();
  const realm = newSocket();
  mockIo.mockReturnValueOnce(central).mockReturnValueOnce(realm);
  connectSocket('https://central.invalid', 'central-token');
  connectSocket(REALM, 'realm-token');
  disconnectSocket(REALM);

  expect(getSocket(REALM)).toBeNull();
  expect(getSocket('https://central.invalid')).toBe(central);
  useMessageStore.getState().sendMessage('room', 'hello', [{ url: '/uploads/a', mime: 'image/png', size: 3 }], null, REALM);
  expect(central.emit).not.toHaveBeenCalled();
});

test('Realm sends remain blocked while preference verification is pending or failed', () => {
  const central = newSocket();
  const realm = newSocket();
  mockIo.mockReturnValueOnce(central).mockReturnValueOnce(realm);
  connectSocket('https://central.invalid', 'central-token');
  connectSocket(REALM, 'realm-token');

  mockRealmState.realmChannelSyncPending = REALM;
  useMessageStore.getState().sendMessage('room', 'pending', [], null, REALM);
  mockRealmState.realmChannelSyncPending = null;
  mockRealmState.realmChannelSyncFailed = REALM;
  useMessageStore.getState().sendMessage('room', 'failed', [], null, REALM);
  expect(realm.emit).not.toHaveBeenCalled();
  expect(central.emit).not.toHaveBeenCalled();

  mockRealmState.realmChannelSyncFailed = null;
  useMessageStore.getState().sendMessage('room', 'ready', [{ url: '/uploads/a', mime: 'image/png', size: 3 }], null, REALM);
  expect(realm.emit).toHaveBeenCalledWith('message:send', expect.objectContaining({
    channelId: 'room', content: 'ready', attachments: [{ url: '/uploads/a', mime: 'image/png', size: 3 }],
  }));
  expect(central.emit).not.toHaveBeenCalled();
});

test('a late Realm history response cannot restore the previous account’s messages', async () => {
  let release!: (value: { data: Array<{ id: string; created_at: number }> }) => void;
  mockApiGet.mockImplementationOnce(() => new Promise((resolve) => { release = resolve; }));
  const loading = useMessageStore.getState().fetchMessages('room', undefined, { serverUrl: REALM, token: 'realm-token' });
  invalidateAccountSession();
  useMessageStore.getState().reset();
  release({ data: [{ id: 'old-account-message', created_at: 1 }] });
  await loading;

  expect(useMessageStore.getState().byChannel.room).toBeUndefined();
});
