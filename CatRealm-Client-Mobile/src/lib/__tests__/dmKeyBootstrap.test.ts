const mockApi = { get: jest.fn(), post: jest.fn() };
const mockCanInitiateDMV3 = jest.fn(() => true);
const mockStoredPins = new Map<string, string>();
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
jest.mock('@/lib/dmV3Initiation', () => ({ canInitiateDMV3: () => mockCanInitiateDMV3() }));
jest.mock('@/lib/deviceIdentity', () => ({
  getLocalDeviceId: async () => mockDeviceId,
  getLocalDmPrivateKey: async () => new Uint8Array(32),
  getLocalDmPqSeed: async () => new Uint8Array(64),
  registerCurrentDevice: async () => mockDeviceId,
}));
jest.mock('@/lib/dmV3Crypto', () => ({
  wrapV3ConversationSecret: () => JSON.stringify({ v: 3, suite: 'x25519-ml-kem-1024' }),
}));
jest.mock('@/stores/authStore', () => ({ useAuthStore: { getState: () => ({ user: { id: 'alice', accountType: 'central' } }) } }));
jest.mock('@/lib/dmSecretStorage', () => ({
  getConversationSecret: (userId: string, deviceId: string, conversationId: string, version: number) =>
    mockReadSecret(userId, deviceId, conversationId, version),
  saveConversationSecret: (userId: string, deviceId: string, conversationId: string, version: number, secret: string) =>
    mockSaveSecret(userId, deviceId, conversationId, version, secret),
}));
jest.mock('@/lib/storage', () => ({ accountDeviceIdKey: () => 'device-id', secureStorage: {
  get: async (key: string) => key === 'device-id' ? mockDeviceId : mockStoredPins.get(key) ?? null,
  set: async (key: string, value: string) => { mockStoredPins.set(key, value); },
} }));
jest.mock('@/utils/dmCrypto', () => ({ utf8ToBytes: (value: string) => Buffer.from(value, 'utf8') }));
jest.mock('@/lib/accountSession', () => ({ captureAccountSession: () => ({ user: { id: 'alice', accountType: 'central' }, isCurrent: () => mockSessionCurrent }) }));
jest.mock('@/stores/dmKeyReverificationStore', () => ({ useDMKeyReverificationStore: { getState: () => ({ setAccountId: jest.fn(), clearForTargets: jest.fn() }) } }));

import { acceptV3Upgrade, canRequestPeerKeyRecovery, cancelV3Upgrade, deriveDMEncryptionState, ensureNewConversationSecret, fetchDMKeyManifest, getConversationSecretForSend, loadConversationSecretForCurrentDevice, proposeV3Upgrade, syncTrustedDeviceKeysForConversation, type DMKeyManifest } from '../dmKeyStore';

const device = (id: string, userId: string, hasKey = false) => ({
  id, userId, dmTrustState: 'trusted', dmPublicKey: mockPublicKey, dmPqPublicKey: 'pq-public-key',
  hasWrappedKeyVersions: hasKey ? [1] : [],
});
const pendingManifest = { conversationId: 'alice-bob', participantUserIds: ['alice', 'bob'], activeKeyVersion: null, activeSuite: null,
  devices: [device('alice-device', 'alice'), device('bob-device', 'bob')] };
const activeManifest = { ...pendingManifest, activeKeyVersion: 1, activeSuite: 'v2',
  devices: [device('alice-device', 'alice', true), device('bob-device', 'bob', true)] };

test('a device with an active key envelope is locked until Central trusts it', () => {
  expect(deriveDMEncryptionState(pendingManifest as DMKeyManifest, mockDeviceId)).toBe('pending');
  expect(deriveDMEncryptionState(activeManifest as DMKeyManifest, mockDeviceId)).toBe('synced');
  expect(deriveDMEncryptionState({ ...activeManifest, devices: [
    { ...activeManifest.devices[0], dmTrustState: 'untrusted' }, activeManifest.devices[1],
  ] } as DMKeyManifest, mockDeviceId)).toBe('locked');
  expect(deriveDMEncryptionState(activeManifest as DMKeyManifest, 'missing-device')).toBe('locked');
});

test('V3 key recovery waits until this trusted device registers its V3 key', () => {
  const manifest = { ...activeManifest, activeSuite: 'v3',
    devices: [{ ...device('alice-device', 'alice'), dmPqPublicKey: null }, device('bob-device', 'bob', true)] } as DMKeyManifest;
  expect(canRequestPeerKeyRecovery(manifest, 'alice', 'alice-device')).toBe(false);
  manifest.devices[0].dmPqPublicKey = 'pq-public-key';
  expect(canRequestPeerKeyRecovery(manifest, 'alice', 'alice-device')).toBe(true);
});

beforeEach(() => {
  mockCanInitiateDMV3.mockReset().mockReturnValue(true);
  mockStoredPins.clear();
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

test('an unflagged older build activates V2 even when trusted devices lack PQ keys', async () => {
  mockCanInitiateDMV3.mockReturnValue(false);
  mockApi.get.mockResolvedValue({ data: { ...pendingManifest, activeSuite: undefined,
    devices: pendingManifest.devices.map((entry) => ({ ...entry, dmPqPublicKey: null })) } });
  mockApi.post.mockResolvedValue({ data: { success: true } });

  await expect(ensureNewConversationSecret('alice-bob')).resolves.toMatchObject({ keyVersion: 1 });
  expect(mockApi.post).toHaveBeenCalledWith('/api/dms/conversations/alice-bob/keys',
    expect.objectContaining({ suite: 'v2', keyVersion: 1 }));
  const wrapped = mockApi.post.mock.calls[0][1].wrappedKeys;
  expect(wrapped).toHaveLength(2);
  expect(wrapped.every((entry: { wrappedConversationSecret: string }) =>
    JSON.parse(entry.wrappedConversationSecret).v === 1)).toBe(true);
});

test('V3-enabled release builds activate new DMs with hybrid envelopes', async () => {
  mockApi.post.mockResolvedValue({ data: { success: true } });

  await expect(ensureNewConversationSecret('alice-bob')).resolves.toMatchObject({ keyVersion: 1 });
  expect(mockApi.post).toHaveBeenCalledWith('/api/dms/conversations/alice-bob/keys',
    expect.objectContaining({ suite: 'v3', keyVersion: 1 }));
  expect(mockApi.post.mock.calls[0][1].wrappedKeys.every((entry: { wrappedConversationSecret: string }) =>
    JSON.parse(entry.wrappedConversationSecret).v === 3)).toBe(true);
});

test('V3 first activation leaves trusted V2-only devices for later key sharing', async () => {
  mockApi.get.mockResolvedValue({ data: { ...pendingManifest,
    devices: [...pendingManifest.devices, { ...device('alice-v2', 'alice'), dmPqPublicKey: null }] } });
  mockApi.post.mockResolvedValue({ data: { success: true } });
  await expect(ensureNewConversationSecret('alice-bob')).resolves.toMatchObject({ keyVersion: 1 });
  const wrapped = mockApi.post.mock.calls[0][1].wrappedKeys;
  expect(wrapped.map((entry: { deviceId: string }) => entry.deviceId).sort()).toEqual(['alice-device', 'bob-device']);
});

test('an unflagged build cannot propose or accept a V3 upgrade', async () => {
  mockCanInitiateDMV3.mockReturnValue(false);

  await expect(proposeV3Upgrade('alice-bob')).rejects.toThrow('V3-capable build');
  await expect(acceptV3Upgrade('alice-bob', 'proposal')).rejects.toThrow('V3-capable build');
  expect(mockApi.get).not.toHaveBeenCalled();
  expect(mockApi.post).not.toHaveBeenCalled();
});

test('rejects a V2 to V3 suite switch at the same key epoch', async () => {
  mockStoredPins.set('catrealm.dm-highest-epoch.alice.alice-bob', JSON.stringify({ keyVersion: 1, suite: 'v2' }));
  mockApi.get.mockResolvedValue({ data: { ...activeManifest, activeSuite: 'v3', activeProposalId: null } });
  await expect(fetchDMKeyManifest('alice-bob')).rejects.toThrow('rolled back');
});

test('requires a committed proposal when a pinned V2 DM advances to V3', async () => {
  mockStoredPins.set('catrealm.dm-highest-epoch.alice.alice-bob', JSON.stringify({ keyVersion: 1, suite: 'v2' }));
  mockApi.get.mockResolvedValue({ data: { ...activeManifest, activeKeyVersion: 2, activeSuite: 'v3', activeProposalId: null } });
  await expect(fetchDMKeyManifest('alice-bob')).rejects.toThrow('committed proposal');
});

test('a fresh device rejects V3 epoch 2 without a committed proposal', async () => {
  mockApi.get.mockResolvedValue({ data: { ...activeManifest, activeKeyVersion: 2, activeSuite: 'v3', activeProposalId: null } });
  await expect(fetchDMKeyManifest('alice-bob')).rejects.toThrow('committed proposal');
});

test('allows a new V3 DM with no earlier V2 pin', async () => {
  const newManifest = { ...activeManifest, activeSuite: 'v3', activeProposalId: null };
  mockApi.get.mockResolvedValue({ data: newManifest });
  await expect(fetchDMKeyManifest('alice-bob')).resolves.toEqual(newManifest);
});

test('does not activate V3 when either participant has no trusted key-bearing device', async () => {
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

test('new V3 activation fails closed against an old Central manifest', async () => {
  mockApi.get.mockResolvedValue({ data: { ...pendingManifest, activeSuite: undefined } });
  await expect(ensureNewConversationSecret('alice-bob')).rejects.toThrow('Central must be updated');
  expect(mockApi.post).not.toHaveBeenCalled();
});

test('cancel includes the bound source device', async () => {
  mockCanInitiateDMV3.mockReturnValue(false);
  mockApi.post.mockResolvedValue({ data: {} });
  await cancelV3Upgrade('alice-bob', 'proposal');
  expect(mockApi.post).toHaveBeenCalledWith('/api/dms/conversations/alice-bob/v3-upgrade/proposal/cancel',
    { sourceDeviceId: mockDeviceId });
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
