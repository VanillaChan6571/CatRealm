const mockApi = { get: jest.fn(), post: jest.fn() };
const mockSaveSecret = jest.fn(async (_userId: string, _deviceId: string, _conversationId: string, _version: number, _secret: string) => {});
const mockReadSecret = jest.fn(async (_userId: string, _deviceId: string, _conversationId: string, _version: number) => 'stale-local-secret');
let mockSessionCurrent = true;
const mockDeviceId = 'alice-device';
const mockWinnerSecret = Buffer.alloc(32, 2).toString('base64');
const mockPublicKey = Buffer.alloc(32, 3).toString('base64');
const mockWrappedWinner = JSON.stringify({
  v: 1,
  epk: mockPublicKey,
  iv: Buffer.alloc(12, 4).toString('base64'),
  ciphertext: mockWinnerSecret,
});

jest.mock('@stablelib/aes', () => ({ AES: class { clean() {} } }));
jest.mock('@stablelib/gcm', () => ({ GCM: class {
  seal(_iv: Uint8Array, bytes: Uint8Array) { return bytes; }
  open(_iv: Uint8Array, bytes: Uint8Array) { return bytes; }
  clean() {}
} }));
jest.mock('@stablelib/hmac', () => ({ hmac: () => new Uint8Array(32) }));
jest.mock('@stablelib/sha256', () => ({ SHA256: class {} }));
jest.mock('@noble/curves/ed25519.js', () => ({ x25519: {
  getPublicKey: () => new Uint8Array(32),
  getSharedSecret: () => new Uint8Array(32),
} }));
jest.mock('expo-crypto', () => ({ getRandomBytes: (length: number) => new Uint8Array(length).fill(1) }));
jest.mock('@/lib/api', () => ({ createAuthenticatedApi: () => mockApi }));
jest.mock('@/lib/deviceIdentity', () => ({
  getLocalDeviceId: async () => mockDeviceId,
  getLocalDmPrivateKey: async () => new Uint8Array(32),
  registerCurrentDevice: async () => mockDeviceId,
}));
jest.mock('@/stores/authStore', () => ({ useAuthStore: { getState: () => ({ user: { id: 'alice', accountType: 'central' } }) } }));
jest.mock('@/lib/dmSecretStorage', () => ({
  getConversationSecret: (userId: string, deviceId: string, conversationId: string, version: number) =>
    mockReadSecret(userId, deviceId, conversationId, version),
  saveConversationSecret: (userId: string, deviceId: string, conversationId: string, version: number, secret: string) =>
    mockSaveSecret(userId, deviceId, conversationId, version, secret),
}));
jest.mock('@/lib/storage', () => ({ accountDeviceIdKey: () => 'device-id', secureStorage: { get: async () => mockDeviceId } }));
jest.mock('@/utils/dmCrypto', () => ({ utf8ToBytes: (value: string) => Buffer.from(value, 'utf8') }));
jest.mock('@/lib/accountSession', () => ({ captureAccountSession: () => ({ user: { id: 'alice', accountType: 'central' }, isCurrent: () => mockSessionCurrent }) }));
jest.mock('@/stores/dmKeyReverificationStore', () => ({ useDMKeyReverificationStore: { getState: () => ({ setAccountId: jest.fn(), clearForTargets: jest.fn() }) } }));

import { ensureNewConversationSecret, getConversationSecretForSend, loadConversationSecretForCurrentDevice, syncTrustedDeviceKeysForConversation } from '../dmKeyStore';

const device = (id: string, userId: string, hasKey = false) => ({
  id, userId, dmTrustState: 'trusted', dmPublicKey: mockPublicKey,
  hasWrappedKeyVersions: hasKey ? [1] : [],
});
const pendingManifest = { conversationId: 'alice-bob', participantUserIds: ['alice', 'bob'], activeKeyVersion: null,
  devices: [device('alice-device', 'alice'), device('bob-device', 'bob')] };
const activeManifest = { ...pendingManifest, activeKeyVersion: 1,
  devices: [device('alice-device', 'alice', true), device('bob-device', 'bob', true)] };

beforeEach(() => {
  mockSessionCurrent = true;
  mockApi.get.mockReset();
  mockApi.post.mockReset();
  mockReadSecret.mockClear();
  mockSaveSecret.mockClear();
  mockApi.get.mockImplementation(async (url: string) => {
    if (url.endsWith('/key-manifest')) return { data: pendingManifest };
    if (url.endsWith('/keys/me')) return { data: { keys: [{ keyVersion: 1, wrappedConversationSecret: mockWrappedWinner }] } };
    throw new Error(`Unexpected request: ${url}`);
  });
});

test('does not activate V2 when either participant has no trusted key-bearing device', async () => {
  mockApi.get.mockResolvedValue({ data: { ...pendingManifest, devices: [device('alice-device', 'alice')] } });
  await expect(ensureNewConversationSecret('alice-bob')).resolves.toBeNull();
  expect(mockApi.post).not.toHaveBeenCalled();
  expect(mockSaveSecret).not.toHaveBeenCalled();
});

test('a server participant-unready response remains pending', async () => {
  mockApi.post.mockRejectedValue({ response: { status: 409, data: { code: 'DM_V2_PARTICIPANT_UNREADY' } } });
  await expect(ensureNewConversationSecret('alice-bob')).resolves.toBeNull();
  expect(mockSaveSecret).not.toHaveBeenCalled();
});

test('uses the winning server key after an exact first-activation conflict', async () => {
  let manifestCalls = 0;
  mockApi.get.mockImplementation(async (url: string) => {
    if (url.endsWith('/key-manifest')) return { data: manifestCalls++ === 0 ? pendingManifest : activeManifest };
    if (url.endsWith('/keys/me')) return { data: { keys: [{ keyVersion: 1, wrappedConversationSecret: mockWrappedWinner }] } };
    throw new Error(`Unexpected request: ${url}`);
  });
  mockApi.post.mockRejectedValue({ response: { status: 409, data: { code: 'DM_KEY_ALREADY_ACTIVE', activeKeyVersion: 1 } } });
  await expect(ensureNewConversationSecret('alice-bob')).resolves.toEqual({ secret: mockWinnerSecret, keyVersion: 1 });
  expect(mockApi.get).toHaveBeenCalledWith('/api/dms/conversations/alice-bob/keys/me', { params: { deviceId: mockDeviceId } });
  expect(mockReadSecret).not.toHaveBeenCalled();
  expect(mockSaveSecret).toHaveBeenCalledWith('alice', mockDeviceId, 'alice-bob', 1, mockWinnerSecret);
});

test('does not use a losing or local secret when the winner has no envelope for this device', async () => {
  let manifestCalls = 0;
  mockApi.get.mockImplementation(async (url: string) => {
    if (url.endsWith('/key-manifest')) return { data: manifestCalls++ === 0 ? pendingManifest : activeManifest };
    if (url.endsWith('/keys/me')) return { data: { keys: [] } };
    throw new Error(`Unexpected request: ${url}`);
  });
  mockApi.post.mockRejectedValue({ response: { status: 409, data: { code: 'DM_KEY_ALREADY_ACTIVE' } } });
  await expect(ensureNewConversationSecret('alice-bob')).rejects.toThrow('active DM key');
  expect(mockReadSecret).not.toHaveBeenCalled();
  expect(mockSaveSecret).not.toHaveBeenCalled();
});

test('ordinary recovery rejection is not treated as an activation race', async () => {
  const rejection = { response: { status: 403, data: { code: 'DM_RECOVERY_REQUIRED' } } };
  mockApi.post.mockRejectedValue(rejection);
  await expect(ensureNewConversationSecret('alice-bob')).rejects.toBe(rejection);
  expect(mockApi.get).toHaveBeenCalledTimes(1);
  expect(mockSaveSecret).not.toHaveBeenCalled();
});

test('an active send checks Central’s envelope rather than using a stale cached key', async () => {
  mockApi.get.mockImplementation(async (url: string) => {
    if (url.endsWith('/key-manifest')) return { data: activeManifest };
    if (url.endsWith('/keys/me')) return { data: { keys: [{ keyVersion: 1, wrappedConversationSecret: mockWrappedWinner }] } };
    throw new Error(`Unexpected request: ${url}`);
  });
  await expect(getConversationSecretForSend('alice-bob')).resolves.toEqual({ secret: mockWinnerSecret, keyVersion: 1 });
  expect(mockReadSecret).not.toHaveBeenCalled();
  expect(mockApi.get).toHaveBeenCalledWith('/api/dms/conversations/alice-bob/keys/me', { params: { deviceId: mockDeviceId } });
  expect(mockSaveSecret).toHaveBeenCalledWith('alice', mockDeviceId, 'alice-bob', 1, mockWinnerSecret);
});

test('an active send fails closed when this device has no current server envelope', async () => {
  mockApi.get.mockImplementation(async (url: string) => url.endsWith('/key-manifest')
    ? { data: activeManifest }
    : { data: { keys: [] } });
  await expect(getConversationSecretForSend('alice-bob')).rejects.toThrow('active DM key');
  expect(mockReadSecret).not.toHaveBeenCalled();
  expect(mockSaveSecret).not.toHaveBeenCalled();
});

test('background key sharing rejects a cached secret that differs from Central', async () => {
  mockApi.get.mockImplementation(async (url: string) => url.endsWith('/key-manifest')
    ? { data: activeManifest }
    : { data: { keys: [{ keyVersion: 1, wrappedConversationSecret: mockWrappedWinner }] } });
  await expect(syncTrustedDeviceKeysForConversation('alice-bob', 1, 'stale-local-secret'))
    .rejects.toThrow('different DM key');
  expect(mockApi.post).not.toHaveBeenCalled();
});

test('a session switch during server-envelope retrieval cannot save the old session key', async () => {
  mockApi.get.mockImplementation(async (url: string) => {
    if (url.endsWith('/keys/me')) {
      mockSessionCurrent = false;
      return { data: { keys: [{ keyVersion: 1, wrappedConversationSecret: mockWrappedWinner }] } };
    }
    throw new Error(`Unexpected request: ${url}`);
  });
  await expect(loadConversationSecretForCurrentDevice('alice-bob', 1, true)).rejects.toThrow('Account changed');
  expect(mockSaveSecret).not.toHaveBeenCalled();
});

test('a session switch during the send manifest fetch cannot use that manifest', async () => {
  mockApi.get.mockImplementation(async (url: string) => {
    if (url.endsWith('/key-manifest')) {
      mockSessionCurrent = false;
      return { data: activeManifest };
    }
    throw new Error(`Unexpected request: ${url}`);
  });
  await expect(getConversationSecretForSend('alice-bob')).rejects.toThrow('Account changed');
  expect(mockApi.get).toHaveBeenCalledTimes(1);
  expect(mockSaveSecret).not.toHaveBeenCalled();
  expect(mockApi.post).not.toHaveBeenCalled();
});

test('a session switch during activation discovery cannot publish a new key', async () => {
  mockApi.get.mockImplementation(async (url: string) => {
    if (url.endsWith('/key-manifest')) {
      mockSessionCurrent = false;
      return { data: pendingManifest };
    }
    throw new Error(`Unexpected request: ${url}`);
  });
  await expect(ensureNewConversationSecret('alice-bob')).rejects.toThrow('Account changed');
  expect(mockSaveSecret).not.toHaveBeenCalled();
  expect(mockApi.post).not.toHaveBeenCalled();
});
